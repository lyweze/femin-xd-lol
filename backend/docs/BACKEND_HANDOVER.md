# FeminXDlol · Технический паспорт бэкенда

**Передача в разработку и эксплуатацию** · ветка `backend` · исходный срез `1b665348e463` · API v1.0

Система управляет музыкальными релизами от создания карточки артиста до выдачи MP3 по HTTP Range и регистрации прослушивания. **Единица публикации — альбом. Единица фоновой обработки — исходный файл трека.** Эти два жизненных цикла связаны через статус трека, но управляются разными командами.

**Ключевые факты для передачи**

- Один Go-модуль, два постоянно работающих процесса и административная CLI-команда. Состояние распределено между PostgreSQL, Valkey и общим томом медиафайлов.
- На прикладном порту зарегистрировано 46 операций. Ещё 18 операций медиатеки и плейлистов описаны только в OpenAPI. Серверный каталог доступен через API, главный экран плеера пока использует локальные данные.
- До внешнего развёртывания требуют решения анонимный доступ к учебным маршрутам, доверие к адресу прокси, отзыв сессий и совместное восстановление БД и медиафайлов.

| Вопрос принимающей команды | Раздел |
|---|---|
| Что разворачивать и какие зависимости нужны? | [Топология](#topology) · [Стек и версии](#stack) · [Конфигурация](#config) |
| Где менять код и как проходит запрос? | [Модули и DI](#modules) · [HTTP-контракты](#api) · [Доступ](#access) |
| Где находятся данные и кто отвечает за консистентность? | [PostgreSQL](#data) · [Редактирование и публикация](#catalog) |
| Как отлаживать загрузку, обработку и выдачу? | [Медиафайлы и очередь](#media) · [Плеер и тексты](#player) · [Диагностика](#ops) |
| Как поднять стенд и принять изменения? | [Запуск и проверка релиза](#runbook) · [Тесты и генерация](#quality) · [Открытые вопросы](#risks) |

**Основание для сверки.** Состав работающего API определяется [маршрутизатором](../internal/httpserver/handlers.go) и двумя сгенерированными обработчиками. Структуру данных задают [SQL-миграции](../build/app/migrations/). Ограничения операций проверяются в прикладном коде и [интеграционных сценариях](../internal/httpserver/). [План развития](../PLAN.md) учитывается отдельно. Описание относится к репозиторию. Состав внешней промышленной инфраструктуры, фактические объёмы трафика и целевые SLO в нём не зафиксированы.

<a id="topology"></a>

## 1. Архитектура и границы системы

Бэкенд реализован как **модульный монолит на Go**. Один бинарный артефакт `femin` запускается в трёх режимах. HTTP-сервер и обработчик аудио работают в отдельных процессах. Для координации они используют таблицу `jobs` и общее файловое хранилище. Прямых RPC-вызовов между ними нет.

| Режим | Точка композиции | Ресурсы и результат |
|---|---|---|
| `femin serve` | [provideServe, runE](../cmd/commands/serve.go) | Два HTTP-сервера, пулы PostgreSQL, Valkey, каталоги изображений и аудио. Принимает команды, читает каталог, отдаёт файлы |
| `femin worker` | [runWorker](../cmd/commands/worker.go) | Загружает пакет `catalog`, проверяет наличие `ffmpeg` в `PATH`, забирает по одной задаче из PostgreSQL. Читает исходник и пишет MP3. HTTP-порт отсутствует |
| `femin admin create` | [runAdminCreate](../cmd/commands/admin.go) | Одноразовый вызов `UsersUsecases.CreateUser` с ролью `admin`. Пишет в PostgreSQL, не создаёт пользовательскую сессию |

### 1.1. Топология локального стенда

`femin-studio` в [корневом Compose](../../compose.yaml) объединяет шесть сервисов. На хост опубликован только порт nginx. Стрелки чтения и записи на схеме показывают логические зависимости.

```mermaid
flowchart LR
    B["Браузер · Admin Studio"] -->|"127.0.0.1:8080"| N["web · nginx:80"]
    N -->|"JSON, бинарные PUT, Range"| H["api · femin serve :8000"]
    D["Внутренняя проверка"] -->|"GET /alive или /ready"| S["api · debug :8001"]
    H -->|"пулы master и replica"| P[("PostgreSQL 17")]
    S -->|"Ping master"| P
    S -->|"PING"| V[("Valkey 8")]
    H -->|"сессии и счётчики"| V
    M["migrate up"] -->|"DDL"| P
    H <-->|"исходники, JPEG, MP3"| F[("Том media · /data")]
    W["worker · femin worker"] <-->|"jobs, tracks, track_files"| P
    W -->|"дочерний процесс"| X["FFmpeg · libmp3lame"]
    X <-->|"чтение source, запись stream"| F
```

1. `postgres` проходит `pg_isready`. Сервис `migrate` выполняет `up` из подключённого только для чтения каталога миграций.
2. `api` и `worker` ожидают успешного завершения `migrate` и положительного `valkey-cli ping`. Зависимость воркера от готовности Valkey задана общим блоком `x-backend`. Код обработки заданий к Valkey не обращается.
3. `api` собирает образ `femin-studio-backend:local`. `worker` использует тот же тег с `pull_policy: never` и другой командой запуска. У обоих подключён `media:/data`.
4. `web` зависит от запуска обоих процессов. Compose не вызывает `/ready` перед приёмом трафика. [nginx](../../deploy/nginx.conf) проксирует `^/(api|admin)/v1/` по HTTP/1.1 на `api:8000` с отключённой буферизацией запроса и ответа. Остальные пути обслуживаются как статика с возвратом `index.html` для маршрутов SPA.

**Персистентность.** Именованный том `database` хранит PostgreSQL, `media` хранит `/data/audio` и `/data/images`. В корневом Compose для Valkey нет явно закреплённого именованного тома. При утрате его данных пользователям потребуется повторный вход, счётчики ограничений будут потеряны. Каталог, учётные записи, история и задания останутся в PostgreSQL.

### 1.2. Граница с веб-клиентом

| Компонент | Фактический режим интеграции |
|---|---|
| [Admin Studio](../../src/api/adminApi.js) | `fetch` с `credentials: "include"`. Вход, выход и `/me` идут на `/api/v1`, CRUD — на `/admin/v1`. Для файлов отправляется `Blob` с MIME-типом. На административные 401/403 клиент генерирует `femin:admin-session-invalid`, который обрабатывает [RequireAdmin](../../src/components/auth/RequireAdmin.jsx) |
| [Редактор альбома](../../src/admin/hooks/useAlbumStudio.js) | Пока есть `processing`, раз в 3 с читает альбом, пропуская опрос во время локальных изменений. [Экран очереди](../../src/admin/hooks/useTracks.js) раз в 3,5 с параллельно запрашивает карточки обрабатываемых треков. Контракт push-уведомлений отсутствует |
| [Прослушивание релиза в студии](../../src/admin/components/AlbumTracklistCard.jsx) | В live-режиме для уже опубликованного релиза и трека `ready` создаётся `<audio>` с URL `/api/v1/tracks/{track_id}/stream`. Браузер самостоятельно запрашивает диапазоны байтов |
| [Основной плеер](../../src/api/musicApi.js) | На `/` объединяет демонстрационные данные и локальные записи пользователя. [Vite-плагин](../../scripts/vite-plugin-local-tracks.mjs) и [клиентское хранилище](../../src/services/localTracksStorage.js) не наполняют таблицы Go-сервиса. Публикацию проверяют через API и студию |

[Сборка веб-образа](../../deploy/web.Dockerfile) задаёт `VITE_BASE=/` и `VITE_USE_MOCK_ADMIN=false`. Обычная статическая сборка по умолчанию использует [мок-адаптер](../../src/api/adminMockAdapter.js), режим разработки — реальный API. Переменная `VITE_API_ORIGIN` задаёт префикс URL в клиенте. Базовый сценарий рассчитан на общий origin для SPA, cookie, картинок и аудио. Отдельный CORS-слой в Go не подключён.

<a id="stack"></a>

## 2. Технологический стек и версии

### 2.1. Сборка и инфраструктура

| Уровень | Технология | Назначение и ограничения |
|---|---|---|
| Модуль | `github.com/lyweze/femin-xd-lol/backend`, `go 1.26.0` | Версия языка задана в [go.mod](../go.mod). Код использует дженерики, `new(expr)`, `os.OpenInRoot` и маршруты стандартного ServeMux с HTTP-методами |
| Сборка сервера | `golang:1.26-bookworm`, BuildKit, `CGO_ENABLED=0` | [Многостадийный Dockerfile](../build/app/Dockerfile) загружает зависимости по `go.mod` и `go.sum`, компилирует `./main.go` с кэшем Go |
| Исполняемый образ | `debian:bookworm-slim` | `/app/femin`, `/bin/migrate`, `/migrations`, `ffmpeg` и `ca-certificates`. Команда по умолчанию — `serve`. Версия FFmpeg определяется пакетом Debian при сборке |
| СУБД | `postgres:17`, расширение `pg_trgm` | Транзакции, JSONB для разметки текстов и параметров заданий, триграммные GIN-индексы, частичные индексы, блокировки строк и очередь задач |
| Состояние сессий | `valkey/valkey:8` | Строковые ключи с TTL, множества сессий и счётчики запросов. Зависимость критична для защищённых маршрутов |
| Миграции | `migrate/migrate:v4.18.3` | Самостоятельный процесс в Compose и бинарник внутри образа. Версия Go-библиотеки интеграционных тестов отличается |
| Внешний HTTP и статика | `nginx:alpine`, `node:24-bookworm-slim` на этапе сборки | `npm ci` по lock-файлу. В [package.json](../../package.json) объявлены React и React DOM `^19.3.1`, React Router DOM `^7.18.7`, Vite `^8.3.5` |
| Оркестрация разработки | Docker Compose v2, GNU Make или совместимый `make` | Три конфигурации для студии, локальных зависимостей и изолированных тестов. Образы заданы тегами, без фиксации digest |

### 2.2. Все прямые зависимости Go

Версии соответствуют блоку `require` в [go.mod](../go.mod). Контрольные суммы модулей находятся в [go.sum](../go.sum). Прямые тестовые зависимости включены в ту же ведомость.

| Модуль | Версия | Зона применения |
|---|---|---|
| `github.com/spf13/cobra` | `v1.10.2` | Дерево команд, обязательные флаги, возврат ошибок CLI |
| `github.com/kelseyhightower/envconfig` | `v1.4.0` | Декодирование переменных окружения в типизированный `Config` |
| `github.com/samber/do` | `v1.6.0` | Ленивое разрешение зависимостей, именованные пулы, завершение сервисов |
| `github.com/samber/lo` | `v1.53.0` | Операции над значениями и указателями, асинхронный вызов shutdown |
| `go.uber.org/zap` | `v1.28.0` | Структурированное логирование и проверка логов в тестах |
| `github.com/oapi-codegen/runtime` | `v1.8.0` | Привязка параметров, JSON, типы OpenAPI и strict HTTP middleware |
| `github.com/go-ozzo/ozzo-validation/v4` | `v4.5.0` | Валидация входных структур, полей, UUID и диапазонов |
| `github.com/google/uuid` | `v1.6.0` | Идентификаторы UUIDv7, разбор UUID из HTTP и курсоров |
| `github.com/jackc/pgx/v5` | `v5.11.0` | `pgxpool`, транзакции, SQL-параметры, маппинг результатов, ошибки PostgreSQL |
| `github.com/huandu/go-sqlbuilder` | `v1.44.1` | Конструирование параметризованных SQL-запросов в диалекте PostgreSQL |
| `github.com/valkey-io/valkey-go` | `v1.0.65` | Клиент сессий, ограничителей частоты и readiness-проверки |
| `golang.org/x/crypto` | `v0.58.0` | `argon2.IDKey` для паролей |
| `golang.org/x/image` | `v0.40.0` | Декодирование WebP, интерполяция Catmull–Rom |
| `golang.org/x/term` | `v0.47.0` | Чтение пароля без отображения в терминале |
| `github.com/golang-migrate/migrate/v4` | `v4.20.1` | Применение миграций и удаление тестовой схемы в HTTP suite |
| `github.com/stretchr/testify` | `v1.12.1` | Assertions, suite и сгенерированные моки |
| `github.com/brianvoe/gofakeit/v7` | `v7.18.1` | Генерация тестовых данных |

[Makefile](../Makefile) дополнительно фиксирует исполняемые через `go run` инструменты `oapi-codegen/v2@v2.8.1`, `mockery/v3@v3.9.0` и `golangci-lint/v2@v2.15.0`. HTTP, маршрутизация, JSON, запуск дочерних процессов, сигналы ОС и отдача файлов реализованы стандартной библиотекой Go.

<a id="modules"></a>

## 3. Структура кода, инверсия зависимостей и жизненный цикл

На указанном срезе в `backend/` 214 отслеживаемых Go-файлов. Из них 148 относятся к приложению и библиотекам, 47 — к `*_test.go`, 2 — к HTTP-кодогенерации, 16 — к мокам и 1 — к транзакционной заглушке тестов.

### 3.1. Карта репозитория

| Путь относительно `backend/` | Ответственность и точки изменения |
|---|---|
| [main.go](../main.go), [cmd/](../cmd/) | Импорт `cmd/commands` регистрирует подкоманды через `init`. `cobra.CheckErr(cmd.RootCMD.Execute())` запускает выбранный режим |
| [internal/config](../internal/config/), [internal/di](../internal/di/) | Схема переменных, фабрики конфигурации и логгера, координация остановки |
| [internal/db](../internal/db/), [internal/valkey](../internal/valkey/) | Именованные пулы `db_master` и `db_replica`, клиент Valkey, адаптеры `Shutdown() error` |
| [internal/httpserver](../internal/httpserver/), [internal/debugserver](../internal/debugserver/) | Композиция обработчиков, политика доступа, маршруты API, диагностика и сетевые тайм-ауты |
| [internal/entities](../internal/entities/) | Представления SQL-строк с `db`-тегами, списки колонок и `sql.Null[T]`. Для ряда запросов используются прямые проекции в DTO |
| [internal/packages/common](../internal/packages/common/) | `RepoHandler[R]`, интерфейс `DBTX`, фабрики UUID и времени, контекст запроса, курсоры, экранирование LIKE |
| [users](../internal/packages/users/) | Учётная запись, проверка пароля, административный список и изменение ролей. Внешняя точка входа для `auth` и CLI — `UsersUsecases` |
| [auth](../internal/packages/auth/) | Аутентификация, регистрация, cookie, сессии, лимиты и middleware доступа. Потребляет интерфейс `Users`, реализованный предыдущим модулем |
| [catalog](../internal/packages/catalog/) | Запись и административное чтение каталога, публикация, обработка изображений, загрузка аудио, исполнение `track_audio` |
| [library](../internal/packages/library/) | Пользовательская проекция каталога, поиск и признаки персонализации. В OpenAPI этот код реализует тег `catalog` |
| [lyrics](../internal/packages/lyrics/) | Единый `LyricsHandlers` для двух контрактов. Запись языковых версий в админке и ограниченная публичная проекция |
| [playback](../internal/packages/playback/) | Выбор потока, HTTP Range, запись событий и постраничная история. Встраивает `library.PgxRepo` для загрузки карточек |
| [example](../internal/packages/example/) | Действующий учебный модуль `items` с ручным HTTP-транспортом и отдельной миграцией |
| [pkg/](../pkg/) | `opt.Optional[T]` различает незаполненное поле и значение по умолчанию. `MustGet` паникует при чтении незаполненного поля. `ozzoext` проверяет ненулевой UUID и диапазон `*int`. `errreason` извлекает причину доменной ошибки |
| [docs/openapi](openapi/), [gen](../gen/) | Версионируемые спецификации, фильтры тегов и сгенерированные модели, роуты и интерфейсы |
| [tests](../tests/), [build](../build/) | Моки и заглушки, Dockerfile, миграции, локальные Compose-манифесты и шаблон окружения |

### 3.2. Прохождение команды по слоям

На примере `POST /admin/v1/tracks` видно, где находится ответственность за каждое преобразование.

1. [serveradminhttp](../gen/serveradminhttp/serveradminhttp.gen.go) связывает параметры с типами OpenAPI и вызывает `AdminCreateTrack` через `StrictServerInterface`. [Фасад](../internal/httpserver/handlers.go) проверяет реализацию интерфейса при компиляции.
2. [Транспорт](../internal/packages/catalog/admin_handlers/tracks.go) преобразует `AdminCreateTrackRequestObject` в `CreateTrackIn`, устанавливает `disc_no=1` при пропуске и передаёт контекст.
3. [Прикладная операция](../internal/packages/catalog/usecases/track_create.go) нормализует название, проверяет вход, определяет границы транзакции, блокировки и последовательность вызовов интерфейса [Repo](../internal/packages/catalog/usecases/usecases.go).
4. [Репозиторий](../internal/packages/catalog/repo/track.go) получает команду [DTO](../internal/packages/catalog/dto/dto.go), записывает строки, читает их через pgx, собирает [доменную модель](../internal/packages/catalog/models/track.go).
5. [Presenter](../internal/packages/catalog/usecases/presenter.go) формирует `view_models.Track`. [trackToHttp](../internal/packages/catalog/admin_handlers/admin_handlers.go) конвертирует её в `AdminTrack`. Метод `Visit…Response` записывает типизированный ответ `201`.

В `users`, `catalog` и `example` разделены SQL-сущность, доменная модель и модель ответа. В `library` запросы сразу проецируются в `view_models`, в `lyrics` используются DTO. Интерфейсы хранилищ объявлены на стороне потребителя. Реализации репозиториев зависят от типов и ошибок use case, конкретные адаптеры подставляются при сборке.

**Связи между модулями.** [Публичный presenter](../internal/packages/library/http_handlers/presenter.go) вызывает `catalog.ImageURLs`. [Тексты](../internal/packages/lyrics/repo/lyrics.go) и [воспроизведение](../internal/packages/playback/repo/playback.go) включают SQL-фрагмент `library.VisibleTrack`, рассчитанный на алиасы `t` и `a`. История использует `library.TrackToHTTP`. Изменение правил видимости или формы карточки требует регрессии всех трёх модулей.

### 3.3. DI и остановка

- `do.Provide` регистрирует фабрики, `do.MustInvoke` разрешает зависимости при первом обращении. Для неименованных регистраций ключ формируется через `%T`, например `*usecases.UsersUsecases`. В нём есть имя пакета, но нет полного import path. Два типа `*usecases.Usecases` из разных директорий конфликтуют. [TestProvideServeHasNoDuplicateServices](../cmd/commands/serve_test.go) проверяет регистрацию без открытия реальных подключений.
- [runE](../cmd/commands/serve.go) заменяет глобальный логгер Zap, запускает диагностический и прикладной HTTP-серверы в отдельных горутинах. Оба слушают `:<port>` на всех интерфейсах, `ReadHeaderTimeout=5s`. Явные `ReadTimeout`, `WriteTimeout` и `IdleTimeout` не установлены.
- При `SIGINT` или `SIGTERM` [di.Shutdown](../internal/di/di.go) ожидает `Injector.Shutdown` до завершения внешнего контекста. По умолчанию бюджет `serve` и CLI — 30 с. Серверные `Shutdown` используют `context.Background()`. Истечение внешнего бюджета прекращает ожидание. Если `Serve` вернул неожиданную ошибку, ветка чтения канала сразу возвращает её.
- Воркер отменяет контекст текущей обработки по сигналу. Для завершения DI используется `context.Background()`. Если завершить запись результата не удалось, задание может остаться в `running` до повторного захвата.

<a id="api"></a>

## 4. Реестр HTTP-интерфейсов

Обе спецификации имеют формат OpenAPI 3.0.3. При подсчёте операция — одна явно зарегистрированная пара HTTP-метода и шаблона пути. Автоматический `HEAD` для `GET` отдельно не учитывается.

| Источник | Объявлено | Установлено в прикладном ServeMux |
|---|---:|---:|
| [Public API](openapi/swagger.yaml) · [фильтр тегов](openapi/codegen/public.yaml) | 33 | 15 |
| [Admin API](openapi/swagger-admin-v1.yaml) · [фильтр тегов](openapi/codegen/admin.yaml) | 28 | 28 |
| [Ручная регистрация](../internal/httpserver/handlers.go) | Вне OpenAPI | 3 |
| **Итого на порту API** | **61 в YAML** | **46 операций** |

Два дополнительных обработчика на диагностическом порту описаны в [разделе 12](#ops). Ниже HTTP-коды в таблицах соответствуют успешному результату. В колонке входов знак `?` означает необязательное поле, `page` — пару параметров `limit` и `cursor`.

### 4.1. Плеер и общая аутентификация

Открыты только первые две из **сгенерированных** операций. Остальные строки таблицы требуют валидную `femin_session` любой роли.

| Метод и путь | operationId | Вход или условие | Результат |
|---|---|---|---|
| `POST /api/v1/auth/register` | `Register` | `email, username, password` | 201 · `user` и Set-Cookie |
| `POST /api/v1/auth/login` | `Login` | `email, password` | 200 · `user` и Set-Cookie |
| `POST /api/v1/auth/logout` | `Logout` | Текущая сессия | 204 · сброс cookie |
| `POST /api/v1/auth/logout-all` | `LogoutAll` | Все сессии владельца | 204 · сброс cookie |
| `GET /api/v1/me` | `GetMe` | Пользователь из контекста | 200 · `user` |
| `GET /api/v1/search` | `Search` | `q, limit?` | 200 · `artists, albums, tracks` |
| `GET /api/v1/artists/{artist_id}` | `GetArtist` | UUID | 200 · `artist` |
| `GET /api/v1/artists/{artist_id}/albums` | `ListArtistAlbums` | `page` | 200 · страница альбомов |
| `GET /api/v1/albums` | `ListAlbums` | `page` | 200 · страница релизов |
| `GET /api/v1/albums/{album_id}` | `GetAlbum` | UUID | 200 · `album, tracks` |
| `GET /api/v1/tracks/{track_id}` | `GetTrack` | UUID | 200 · `track` |
| `GET /api/v1/tracks/{track_id}/stream` | `StreamTrack` | Заголовок `Range` опционален | 200 или 206 · MP3 |
| `GET /api/v1/tracks/{track_id}/lyrics` | `GetTrackLyrics` | `language?` | 200 · `lyrics` |
| `POST /api/v1/tracks/{track_id}/plays` | `RecordPlay` | `ms_listened` | 204 |
| `GET /api/v1/me/history` | `ListHistory` | `page` | 200 · страница `played_at, track` |

### 4.2. Административный API

Для всех 28 операций проверяются сессия и текущая роль `admin`. Обработчики сосредоточены в [users/admin_handlers](../internal/packages/users/admin_handlers/), [catalog/admin_handlers](../internal/packages/catalog/admin_handlers/) и [lyrics/http_handlers](../internal/packages/lyrics/http_handlers/).

| Метод и путь | operationId | Вход или условие | Результат |
|---|---|---|---|
| `GET /admin/v1/users` | `AdminListUsers` | `q?, role?, page` | 200 · страница пользователей |
| `POST /admin/v1/users` | `AdminCreateUser` | `email, username, password, role` | 201 · `user` |
| `PUT /admin/v1/users/{user_id}/role` | `AdminSetUserRole` | `role` | 200 · `user` |
| `GET /admin/v1/artists` | `AdminListArtists` | `q?, page` | 200 · страница артистов |
| `POST /admin/v1/artists` | `AdminCreateArtist` | `name, bio?` | 201 · `artist` |
| `GET /admin/v1/artists/{artist_id}` | `AdminGetArtist` | UUID | 200 · `artist` |
| `PATCH /admin/v1/artists/{artist_id}` | `AdminUpdateArtist` | `name?, bio?` | 200 · `artist` |
| `DELETE /admin/v1/artists/{artist_id}` | `AdminDeleteArtist` | Нет активных привязок | 204 |
| `PUT /admin/v1/artists/{artist_id}/avatar` | `AdminUploadArtistAvatar` | Бинарное изображение | 200 · `artist` |
| `GET /admin/v1/albums` | `AdminListAlbums` | `q?, artist_id?, page` | 200 · страница альбомов |
| `POST /admin/v1/albums` | `AdminCreateAlbum` | `title, type, artist_ids, release_date?` | 201 · `album` |
| `GET /admin/v1/albums/{album_id}` | `AdminGetAlbum` | UUID | 200 · `album, tracks` |
| `PATCH /admin/v1/albums/{album_id}` | `AdminUpdateAlbum` | `title?, type?, artist_ids?, release_date?` | 200 · `album` |
| `DELETE /admin/v1/albums/{album_id}` | `AdminDeleteAlbum` | Вместе с треками | 204 |
| `PUT /admin/v1/albums/{album_id}/cover` | `AdminUploadAlbumCover` | Бинарное изображение | 200 · `album` |
| `PUT /admin/v1/albums/{album_id}/track-order` | `AdminSetAlbumTrackOrder` | `items[]` с `track_id, disc_no, track_no` | 200 · `album, tracks` |
| `POST /admin/v1/albums/{album_id}/publish` | `AdminPublishAlbum` | Тело опционально, `published_at?` | 200 · `album` |
| `POST /admin/v1/albums/{album_id}/unpublish` | `AdminUnpublishAlbum` | Снять публикацию или отменить отложенную | 200 · `album` |
| `GET /admin/v1/tracks` | `AdminListTracks` | `q?, album_id?, status?, page` | 200 · страница треков |
| `POST /admin/v1/tracks` | `AdminCreateTrack` | `album_id, title, track_no, artists, disc_no?, explicit?` | 201 · `track` |
| `GET /admin/v1/tracks/{track_id}` | `AdminGetTrack` | UUID | 200 · `track` |
| `PATCH /admin/v1/tracks/{track_id}` | `AdminUpdateTrack` | `title?, explicit?, artists?` | 200 · `track` |
| `DELETE /admin/v1/tracks/{track_id}` | `AdminDeleteTrack` | Мягкое удаление | 204 |
| `PUT /admin/v1/tracks/{track_id}/audio` | `AdminUploadTrackAudio` | Бинарный исходник | 202 · `track` в обработке |
| `POST /admin/v1/tracks/{track_id}/reprocess` | `AdminReprocessTrack` | Сохранённый исходник | 202 · `track` в обработке |
| `GET /admin/v1/tracks/{track_id}/lyrics` | `AdminListTrackLyrics` | Все языковые версии | 200 · `items` |
| `PUT /admin/v1/tracks/{track_id}/lyrics/{language}` | `AdminPutTrackLyrics` | `synced, lines, offset_ms?, source?` | 200 · `lyrics` |
| `DELETE /admin/v1/tracks/{track_id}/lyrics/{language}` | `AdminDeleteTrackLyrics` | Конкретная языковая версия | 204 |

### 4.3. Ручные маршруты и исключённые операции

| Метод и путь | Обработчик | Политика и поведение |
|---|---|---|
| `GET /api/v1/images/{key}/{size}` | [ServeImage](../internal/packages/catalog/admin_handlers/images.go) | Требуется сессия. UUID и один из трёх размеров. 200 · JPEG |
| `POST /api/v1/items` | [CreateItem](../internal/packages/example/http_handlers/item_create.go) | **Анонимная запись**. `title` длиной 1–255 рун и `description` до 4096 рун. 201 · `item`. Повреждённый JSON возвращает 400 |
| `GET /api/v1/items/{id}` | [GetItem](../internal/packages/example/http_handlers/item_get.go) | **Анонимное чтение** по UUID. 200 · `item`, 404 при отсутствии |

> **Исключение из модели доступа.** Оба маршрута `items` подключены через `mux.HandleFunc` напрямую, минуя `RequireSession` и `limitBody`. Они доступны и через nginx. Проверка длины полей выполняется уже после разбора тела. [Test_Access](../internal/httpserver/access_test.go) проверяет список защищённых маршрутов, куда `items` не входят. Перед открытием внешнего доступа следует убрать учебные маршруты из боевой сборки либо определить для них политику доступа, лимит тела и тесты.

В [спецификации плеера](openapi/swagger.yaml) ещё **18 операций** отсутствуют в [сгенерированном обработчике](../gen/serverhttp/serverhttp.gen.go). Поддержка на уровне таблиц и наличие локального аналога в UI не означают доступность HTTP-метода.

| Тег | Семейство путей, префикс `/api/v1` опущен | Исключённые operationId |
|---|---|---|
| `library` | `/me/liked/tracks` и `/{track_id}` | `ListLikedTracks`, `LikeTrack`, `UnlikeTrack` |
| `library` | `/me/liked/albums` и `/{album_id}` | `ListLikedAlbums`, `LikeAlbum`, `UnlikeAlbum` |
| `library` | `/me/followed/artists` и `/{artist_id}` | `ListFollowedArtists`, `FollowArtist`, `UnfollowArtist` |
| `playlists` | `/me/playlists`, `/playlists` и `/playlists/{playlist_id}` | `ListMyPlaylists`, `CreatePlaylist`, `GetPlaylist`, `UpdatePlaylist`, `DeletePlaylist` |
| `playlists` | `/playlists/{playlist_id}/tracks`, `/{item_id}` и `/{item_id}/move` внутри списка | `ListPlaylistTracks`, `AddPlaylistTrack`, `RemovePlaylistTrack`, `MovePlaylistTrack` |

### 4.4. Порядок исполнения и ошибки

`ClientIP → ServeMux → ServerInterfaceWrapper → RequireSession → [RequireAdmin] → limitBody → strictHandler → [WithStreamRequest] → прикладной обработчик → Visit…Response`.

- [ServerInterfaceWrapper](../gen/serverhttp/serverhttp.gen.go) связывает параметры пути, query и заголовки до вызова middleware маршрута. Ошибка формата UUID или отсутствие обязательного `q` может вернуть 422 до проверки cookie. JSON-тело декодируется позже. `StrictServerInterface` обеспечивает типы Go и допустимые формы ответа, полный валидатор схем OpenAPI в цепочку не включён.
- В [handlersFacade.routes](../internal/httpserver/handlers.go) последний элемент `Middlewares` оказывается внешним. Перед чтением обычного тела применяется `http.MaxBytesHandler` на 1 МиБ. Три бинарных `PUT` для `audio`, `cover` и `avatar` ограничены на уровне хранилищ. У nginx собственный предел `512m` для обоих префиксов.
- Успешные JSON-ответы используют именованную обёртку ресурса или `items` с опциональным `next_cursor`. Для `204` тело отсутствует. Ошибки приложения обычно содержат `{"code":"VALIDATION_ERROR","message":"…"}`. Для ветвления клиента используется `code`, поле `message` необязательно.
- `errors.Is` распознаёт доменную ошибку сквозь `fmt.Errorf("%w", …)` и `errors.Join`. [errreason.Of](../pkg/errreason/errreason.go) извлекает сопутствующую причину из дерева ошибок. Необработанная ошибка логируется с путём запроса, клиент получает `INTERNAL_ERROR` без деталей.

| HTTP | Код приложения или источник ответа | Типовой сценарий |
|---|---|---|
| 401 | `UNAUTHORIZED` | Неверные учётные данные, отсутствующая или истёкшая сессия |
| 403 | `FORBIDDEN` | Роль не допускает операцию, в том числе при повторной проверке инициатора смены роли |
| 404 | `NOT_FOUND` | Ресурс отсутствует, удалён либо скрыт правилами каталога |
| 409 | `CONFLICT` | Занятый email или username, самопонижение роли, используемый артист, неподготовленный релиз, конфликт обработки аудио |
| 413 / 415 | `PAYLOAD_TOO_LARGE` / `UNSUPPORTED_MEDIA_TYPE` | Превышение лимита при загрузке, недопустимый формат или сигнатура |
| 416 | `http.ServeContent` | Неудовлетворимый байтовый диапазон |
| 422 | `VALIDATION_ERROR` | Ошибка связывания параметров, разбора JSON, включая обнаруженное при чтении превышение лимита, или валидации use case |
| 429 | `TOO_MANY_REQUESTS` | Исчерпано окно попыток входа или регистрации |
| 500 | `INTERNAL_ERROR` | Ошибка БД, Valkey, файловой системы либо другая необработанная ошибка |

Для неизвестных путей и методов стандартный ServeMux, для диапазонов `ServeContent`, для изображений ручной обработчик и для запросов на границе nginx могут вернуть текст, HTML или пустое тело. Клиенту следует учитывать HTTP-статус до попытки разобрать JSON.

<a id="access"></a>

## 5. Идентификация, сессии и управление доступом

### 5.1. Учётные записи и роли

[CreateUser](../internal/packages/users/usecases/user_create.go) удаляет пробелы по краям email и имени. Для email проверяются формат и длина до 320 рун, для имени — 3–32 руны, для пароля — 8–128 рун без обрезки пробелов. Допустимые роли — `user` и `admin`. Уникальность активных пользователей обеспечивает PostgreSQL по `lower(email)` и `lower(username)`. [Репозиторий](../internal/packages/users/repo/user_create.go) преобразует SQLSTATE `23505` в `ErrUserAlreadyExists`.

[PasswordHasher](../internal/packages/users/password_hasher/password_hasher.go) использует Argon2id с `m=65536` КиБ, `t=3`, `p=2`, случайной солью 16 байт и результатом 32 байта. Версия и параметры записаны в строке хеша. Проверка восстанавливает параметры из неё и применяет `subtle.ConstantTimeCompare`. [VerifyCredentials](../internal/packages/users/usecases/credentials_verify.go) выполняет вычисление хеша и для неизвестного адреса. Оба отказа возвращают одинаковый 401. При оценке потребления памяти учитывается около 64 МиБ на одновременно выполняемое вычисление с текущими параметрами.

| Сценарий | Последовательность и инвариант |
|---|---|
| [Регистрация](../internal/packages/auth/usecases/register.go) | Проверка лимита IP → создание с ролью `user` → создание сессии → Set-Cookie. Между INSERT в PostgreSQL и записью в Valkey нет общей транзакции. При 500 после INSERT повторная регистрация может дать 409. После восстановления Valkey следует проверить вход |
| [Вход](../internal/packages/auth/usecases/login.go) | Лимит email → лимит IP → проверка пароля на master → сброс счётчика email → новая независимая сессия. Предыдущие сессии остаются активными |
| [Получение профиля и проверка роли](../internal/packages/auth/usecases/authenticate.go) | `Authenticate` получает UUID из Valkey. `GetMe` и `RequireAdmin` дополнительно читают активную запись на master. Удалённая запись даёт 401, действующий пользователь без роли admin — 403 на административном API |
| [Создание через админку](../internal/packages/users/admin_handlers/user_create.go) | Администратор явно задаёт роль новой записи. Cookie инициатора не меняется |
| [Смена роли](../internal/packages/users/usecases/user_role_set.go) | Самопонижение даёт 409. В RW-транзакции [LockAdmins](../internal/packages/users/repo/user_role.go) выбирает активных администраторов в порядке ID с `FOR UPDATE`. Повторная проверка инициатора под блокировкой предотвращает взаимное понижение двух последних администраторов. Отсутствие цели даёт 404. При следующем запросе действует новая роль |

**Граница отзыва доступа.** Обычный `RequireSession` проверяет существование токена в Valkey. Маршруты плеера без дополнительного `GetUser` сами не проверяют `users.deleted_at`. При ручном мягком удалении пользователя в БД действующая сессия может сохраниться на таких маршрутах. При реализации деактивации учётных записей требуется явная стратегия отзыва сессий.

### 5.2. Структуры Valkey и протокол cookie

[Хранилище сессий](../internal/packages/auth/sessions/sessions.go) генерирует 32 случайных байта через `crypto/rand` и кодирует их в Base64 URL без заполнения. В [cookie](../internal/packages/auth/http_handlers/http_handlers.go) помещается исходный токен. Атрибуты по умолчанию — `femin_session`, `Path=/`, `HttpOnly`, `SameSite=Lax`, `Secure`, `Max-Age=7776000`. Локальные HTTP-профили выключают `Secure`. Срок жизни фиксированный, чтение не продлевает его.

| Ключ | Тип и значение | Управление временем жизни |
|---|---|---|
| `session:<hex(SHA256(token))>` | String с UUID владельца | `SET … EX` на 2160 часов |
| `user_sessions:<user_id>` | Set из хешей токенов | `SADD` и `EXPIRE` при открытии новой сессии. У индекса общий TTL, возможны хеши истёкших сессий |
| `rate_limit:login:email:<digest>` | Счётчик по SHA-256 от `lower(trim(email))` в hex | 10 попыток за 15 минут. Успешная проверка пароля сбрасывает ключ |
| `rate_limit:login:ip:<ip>` | Счётчик входов | 50 за 15 минут, успешный вход учитывается |
| `rate_limit:register:ip:<ip>` | Счётчик регистраций | 10 за 15 минут |

[Limiter](../internal/packages/auth/rate_limiter/rate_limiter.go) реализует фиксированное окно от первого запроса через `DoMulti` с `SET … 0 NX EX` и `INCR`. Запрос допускается при `count <= limit`. На операцию Valkey отводится по умолчанию 2 с. Потеря связи при обращении к хранилищу даёт 500. Отсутствующий ключ сессии при успешном чтении даёт 401.

`Logout` выполняет `DEL` ключа токена и `SREM` из индекса. `LogoutAll` читает `SMEMBERS` и затем удаляет найденные ключи вместе с индексом. Оба обработчика очищают cookie. Чтение множества и последующее удаление не образуют атомарную операцию с конкурентным входом. Нагрузку `LogoutAll` определяет размер множества.

[ClientIP](../internal/packages/auth/middleware/middleware.go) берёт адрес из `RemoteAddr` либо целиком использует непустое значение настроенного заголовка после `TrimSpace`. В поставляемом nginx клиентский адрес специально не перезаписывается, в Go имя заголовка пустое. В результате разные пользователи за прокси могут делить лимит. При изменении схемы доверия прокси должен сам формировать значение, а прямое обращение к порту API следует ограничить.

<a id="data"></a>

## 6. PostgreSQL, модель данных и согласованность

### 6.1. Версии схемы

| Миграция | Эффект применения | Эффект отката |
|---|---|---|
| [20261029000000_init.up.sql](../build/app/migrations/20261029000000_init.up.sql) | Учебная таблица `items` | [Удаляет таблицу](../build/app/migrations/20261029000000_init.down.sql) |
| [20261030000000_music.up.sql](../build/app/migrations/20261030000000_music.up.sql) | `CREATE EXTENSION IF NOT EXISTS pg_trgm`, 15 прикладных таблиц и 20 явно созданных индексов | [Удаляет все 15 таблиц и расширение](../build/app/migrations/20261030000000_music.down.sql), в том числе если оно существовало до миграции |

Обе пары скриптов используют `BEGIN/COMMIT`. Всего определено 16 таблиц без учёта служебной `schema_migrations`. Для применения DDL нужны доступность и права на создание `pg_trgm`. Двоичный файл приложения не применяет миграции при старте. Откат `music` уничтожает прикладные данные, а медиатома остаются на диске. Откат бинарника и откат схемы требуют разных процедур.

```mermaid
erDiagram
    USERS ||--o{ LISTENING_HISTORY : user_id
    TRACKS ||--o{ LISTENING_HISTORY : track_id
    ALBUMS ||--o{ TRACKS : album_id
    ALBUMS ||--o{ ALBUM_ARTISTS : album_id
    ARTISTS ||--o{ ALBUM_ARTISTS : artist_id
    TRACKS ||--o{ TRACK_ARTISTS : track_id
    ARTISTS ||--o{ TRACK_ARTISTS : artist_id
    TRACKS ||--o{ TRACK_FILES : track_id
    TRACKS ||--o{ LYRICS : track_id
    USERS ||--o{ LIKED_TRACKS : user_id
    TRACKS ||--o{ LIKED_TRACKS : track_id
    USERS ||--o{ LIKED_ALBUMS : user_id
    ALBUMS ||--o{ LIKED_ALBUMS : album_id
    USERS ||--o{ FOLLOWED_ARTISTS : user_id
    ARTISTS ||--o{ FOLLOWED_ARTISTS : artist_id
    USERS ||--o{ PLAYLISTS : owner_id
    PLAYLISTS ||--o{ PLAYLIST_TRACKS : playlist_id
    TRACKS ||--o{ PLAYLIST_TRACKS : track_id
```

Схема показывает физические внешние ключи. `items` изолирована. В `jobs` ссылка на трек находится внутри JSONB, и СУБД не контролирует её внешним ключом.

### 6.2. Словарь отношений

| Отношение | Идентичность и содержимое | Ограничения и пути доступа |
|---|---|---|
| `items` | UUID `id`, `title`, `description` | Учебный CRUD представлен созданием и чтением. Поля времени и `deleted_at` |
| `users` | UUID `id`, `email`, `username`, `password_hash`, `role` | Два частичных уникальных индекса по нормализованным значениям для `deleted_at IS NULL`, CHECK на роль |
| `artists` | UUID `id`, `name`, `bio`, `avatar_key` | Триграммный GIN по имени активного артиста. Имя не уникально |
| `albums` | UUID `id`, `title`, `type`, `release_date DATE`, `cover_key`, `published_at TIMESTAMPTZ` | CHECK типа, GIN по названию, частичный индекс `(published_at DESC, id DESC)` |
| `album_artists` | PK `(album_id, artist_id)`, `position SMALLINT` | FK на альбом с каскадом физического удаления, обратный индекс по артисту |
| `tracks` | UUID `id`, `album_id`, `title`, `disc_no`, `track_no`, `duration_ms`, `explicit`, `status`, `processing_error` | Индексы по `(album_id, disc_no, track_no)`, статусу и названию активных записей. CHECK статуса. Номера позиций без UNIQUE |
| `track_artists` | PK `(track_id, artist_id)`, `role`, `position SMALLINT` | CHECK `main` или `feat`. Один артист не может одновременно занимать две роли на треке |
| `track_files` | UUID `id`, `track_id`, `kind`, `format`, `bitrate_kbps`, `object_key`, `size_bytes BIGINT`, `created_at` | `UNIQUE NULLS NOT DISTINCT (track_id, kind, format, bitrate_kbps)`. Включает случаи с NULL-битрейтом. Байты лежат в файловой системе |
| `lyrics` | PK `(track_id, language)`, `synced`, `offset_ms`, `lines JSONB`, `plain_text`, `source`, метки времени | Версия на каждый язык. Физический DELETE по составному ключу |
| `listening_history` | PK `(user_id, played_at, track_id)`, `ms_listened INTEGER` | Разрешены повторные события с разным временем. Дополнительный индекс `(track_id, played_at DESC)` |
| `jobs` | UUID `id`, `kind`, `payload JSONB`, `status`, `attempts`, `run_at`, `last_error`, метки времени | CHECK четырёх состояний. Частичный индекс по `run_at` для `pending`. Для просроченных `running` отдельного индекса нет |
| `liked_tracks` | PK `(user_id, track_id)`, `liked_at` | Читается при формировании `is_liked`. Индексы для списка по времени и обратной связи |
| `liked_albums` | PK `(user_id, album_id)`, `liked_at` | Источник `is_liked` альбома. Аналогичные индексы |
| `followed_artists` | PK `(user_id, artist_id)`, `followed_at` | Источник `is_followed`. Индексы для сортировки подписок и поиска по артисту |
| `playlists` | UUID `id`, `owner_id`, `title`, `description`, `is_public`, метки времени | Частичный индекс `(owner_id, created_at DESC, id DESC)` для активных списков. Обработчики ещё не подключены |
| `playlist_tracks` | UUID позиции `id`, `playlist_id`, `track_id`, `position BIGINT`, `added_at` | UNIQUE `(playlist_id, position)`. Один трек может встречаться многократно, идентификация по ID позиции |

`deleted_at` — прикладной признак мягкого удаления. При `UPDATE … SET deleted_at = …` внешние ключи с `ON DELETE CASCADE` не срабатывают. После удаления релиза могут сохраняться авторские связи, тексты, файлы, история, признаки медиатеки и задачи. Реестр `track_files` допускает несколько форматов и битрейтов. Правило одного текущего исходника поддерживает `QueueAudio`, одна только уникальность в DDL его не обеспечивает.

### 6.3. Маршрутизация запросов между пулами

[RepoHandler[R]](../internal/packages/common/interfaces/repo_handler.go) отделяет прикладную транзакцию от pgx. [Реализация](../internal/packages/common/repositories/repo_handler.go) передаёт фабрике репозитория `DBTX` поверх пула или транзакции. `GetRepoRW/RO` работают через пул без явной транзакции. `WithTxRW/RO` вызывают `Begin(ctx)`, ставят отложенный `Rollback`, выполняют callback и делают `Commit` при успехе.

| Подключение | Нагрузка |
|---|---|
| `db_master`, RW | Все изменения. Также чтение учётной записи при входе, `/me` и проверке роли, поиск файла стрима, проверка перед приёмом аудио, захват и завершение заданий |
| `db_replica`, RO | Списки и обычные карточки административного каталога, список пользователей, учебный GET, каталог плеера, поиск, чтение текстов и истории |
| [library.NewHandlers](../internal/packages/library/library.go) | Оба аргумента фабрики указывают на replica. При добавлении записи в медиатеку понадобится явное подключение master |

**Семантика RO.** Маркер выбирает пул. Реализация не задаёт `READ ONLY`, уровень изоляции и автоматические повторы транзакций. При типовом `READ COMMITTED` разные SELECT внутри одной транзакции могут видеть разные зафиксированные изменения. Гарантию единого снимка данных для составных ответов код не устанавливает.

В обеих локальных конфигурациях master и replica указывают на один PostgreSQL. При разнесении по узлам появится задержка репликации. Сразу после снятия публикации карточка на реплике может ещё существовать, а новый запрос потока на master уже получит 404. При замене изображения устаревшая карточка может указывать на удалённый каталог предыдущей версии.

### 6.4. Идентификаторы, время и выборки

[UUIDProvider](../internal/packages/common/uuid_provider/uuid_provider.go) вызывает `uuid.NewV7`. [TimeProvider](../internal/packages/common/time_provider/time_provider.go) возвращает UTC с усечением до миллисекунд. Проверки публикации используют `now()` PostgreSQL, время прослушивания — `clock_timestamp()`. Назначение срока публикации и времени аренды задач зависит от часов процессов, поэтому рассинхронизация узлов влияет на видимость и перехват заданий.

| Выборка | Сортировка и предикат следующей страницы | Представление курсора |
|---|---|---|
| Пользователи, артисты, альбомы и треки в админке | `id DESC`, `id < last_id` | Строковое значение UUID последней выданной записи |
| Публичные альбомы, включая релизы артиста | `published_at DESC, id DESC`, сравнение пары по `<` | [timecursor](../internal/packages/common/timecursor/timecursor.go) с датой публикации и UUID альбома |
| История | `played_at DESC, track_id DESC`, сравнение пары по `<` внутри пользователя | `timecursor` с датой события и UUID трека |

Для этих списков `limit` по умолчанию 20, диапазон 1–100. Запрос читает `limit + 1` строку. Наличие лишней строки определяет, возвращать ли `next_cursor`. Протокол не использует `OFFSET`. Клиент передаёт полученный курсор без преобразований и сохраняет исходные фильтры. Ошибка разбора даёт 422.

Временной курсор содержит 8 байт Unix-микросекунд в Big Endian и 16 байт UUID. После `base64.RawURLEncoding` получается 32 символа. Декодер проверяет размер, год 1–9999 и ненулевой UUID. Курсор не подписан и не привязан к запросу. Ограничения видимости и принадлежности данных применяются заново в SQL.

<a id="catalog"></a>

## 7. Административный каталог и жизненный цикл релиза

### 7.1. Правила записи

| Операция | Инварианты и механизм сериализации |
|---|---|
| Создать или изменить артиста | `name` после `TrimSpace` содержит 1–255 рун. `bio` по умолчанию пустая строка. Аватар загружается отдельно |
| Привязать артистов | [lockArtists](../internal/packages/catalog/usecases/common.go) выбирает активные ID в устойчивом порядке с `FOR SHARE`. Повтор ID или ссылка на неизвестного артиста в теле даёт 422. Порядок в массиве записывается через `unnest … WITH ORDINALITY`, позиция с нуля |
| Удалить артиста | [DeleteArtist](../internal/packages/catalog/usecases/artist_delete.go) получает `FOR UPDATE` и проверяет `CountArtistUsage`. Достаточно связи с одним неудалённым альбомом или треком для 409, включая черновики |
| Создать или изменить альбом | [CreateAlbum](../internal/packages/catalog/usecases/album_create.go) требует непустой список `artist_ids`, `title` длиной 1–255 рун после обрезки и `type` из `album`, `ep`, `single`, `compilation`. `release_date` — календарная дата в формате `YYYY-MM-DD` |
| Создать трек | [CreateTrack](../internal/packages/catalog/usecases/track_create.go) блокирует альбом `FOR UPDATE` и проверяет свободную пару `(disc_no, track_no)` среди живых треков. Оба номера от 1 до 32767. `disc_no` по умолчанию 1, `explicit` — false. Название 1–255 рун. В `artists[]` нужны `artist_id` и `role`, хотя бы один `main`. Начальный статус `draft` |
| Сменить порядок | [SetAlbumTrackOrder](../internal/packages/catalog/usecases/album_track_order.go) под `FOR UPDATE` альбома сверяет полное множество ID, запрещает повторы ID и позиций. Пропуски в нумерации допустимы. [SetTrackPositions](../internal/packages/catalog/repo/track.go) выполняет один `UPDATE … FROM unnest` |
| Удалить альбом или трек | [Удаление альбома](../internal/packages/catalog/usecases/album_delete.go) ставит `deleted_at` альбому и всем живым трекам в одной RW-транзакции. [Удаление трека](../internal/packages/catalog/usecases/track_delete.go) выполняет отдельный UPDATE, без захвата блокировки родительского альбома |

При `PATCH` переданные массивы исполнителей заменяют прежний состав целиком. `PATCH` трека изменяет название, маркировку и артистов. Перемещение между альбомами не представлено. В [UpdateAlbum](../internal/packages/catalog/usecases/album_update.go) поле `release_date` передаётся указателем, пропуск и JSON `null` приводят к отсутствию обновления этой колонки. Снять уже заданную дату таким PATCH нельзя.

### 7.2. Публикация и видимость

[PublishAlbum](../internal/packages/catalog/usecases/album_publish.go) берёт строку альбома `FOR UPDATE`, читает состав, проверяет ненулевой `cover_key`, наличие хотя бы одного неудалённого трека и статус `ready` каждого. Несоблюдение условий даёт 409 с причиной. Операция доверяет метаданным и не открывает физические файлы. Успешная команда устанавливает `published_at`.

| Значение `published_at` | Состояние | Доступность альбома в плеере | Загрузка и переобработка аудио |
|---|---|---|---|
| `NULL` | Черновик или снятый релиз | Скрыт | Допустимы при выполнении условий трека |
| Позже `now()` | Запланирован | Скрыт до указанного времени | Заблокированы |
| Равно или раньше `now()` | Опубликован | Виден, пока `deleted_at IS NULL` | Заблокированы |

Без тела или даты используется текущее время приложения. Явное значение `published_at` передаётся как `date-time` с часовым поясом. Повторный `publish` заново проверяет состав и перезаписывает время. `unpublish` возвращает поле в `NULL`. Для отложенной публикации отдельный планировщик не нужен, доступность вычисляется при чтении.

**Ограничение целостности релиза.** Проверка состава действует в момент выполнения `publish`. `CreateTrack` допускает добавление черновика после публикации, а `DeleteTrack` позволяет удалить последний доступный трек. Метаданные, порядок, обложка и тексты также могут изменяться. Альбом останется видимым даже при нулевом числе готовых треков. Для изменения звукового материала предусмотрена последовательность `unpublish → upload/reprocess → ready → publish`.

### 7.3. Стоимость чтения

[Административная выборка альбомов](../internal/packages/catalog/repo/album.go) выполняет основной SELECT и два групповых запроса для артистов и числа треков. [Выборка треков](../internal/packages/catalog/repo/track.go) для непустой пачки добавляет три запроса по `ANY($1)` за артистами, файлами и языками текстов. Стоимость по числу SQL-вызовов не растёт на один запрос с каждой строкой. Полная карточка альбома загружает весь треклист.

`track_count` админки учитывает все неудалённые треки, у плеера считаются только готовые. Поля файлов в `AdminTrack` содержат тип, формат, битрейт и размер. Абсолютный путь и `object_key` исходника через этот DTO не выдаются.

<a id="media"></a>

## 8. Файловое хранилище и асинхронная обработка аудио

У прикладного сервера и воркера общая файловая система с одинаковой интерпретацией относительных ключей. Для всех экземпляров API требуется общий каталог изображений. Бинарные загрузки передаются в теле `PUT` с явным `Content-Type`, без оболочки `multipart/form-data` и без Base64.

| Объект | Размещение на диске | Ссылка в БД |
|---|---|---|
| Оригинал аудио | `<AUDIO_DIR>/<uuid>.<ext>`, где `ext` — `flac`, `wav`, `mp3` или `m4a` | `track_files.kind='source'`, `object_key` содержит имя файла |
| Производный поток | `<AUDIO_DIR>/<новый uuid>.mp3` | `track_files.kind='stream'`, `format='mp3'`, `bitrate_kbps=192` |
| Обложка или аватар | `<IMAGE_DIR>/<uuid>/96.jpg`, `300.jpg`, `640.jpg` в том же каталоге | `albums.cover_key` или `artists.avatar_key` содержит UUID каталога |

Код создаёт каталоги с режимом `0700`, исходники аудио и JPEG — `0600` с `O_EXCL`. Права выходного MP3 зависят от FFmpeg и umask. При запуске процессов под разными UID следует отдельно проверить чтение, создание и удаление файлов на общем томе.

### 8.1. Загрузка и постановка задания

```mermaid
sequenceDiagram
    participant A as Admin Studio
    participant H as API
    participant P as PostgreSQL
    participant F as Том media
    participant W as Worker
    A->>H: PUT audio, сырые байты
    H->>P: Проверить трек и альбом на master
    H->>F: Записать новый source
    H->>P: TX 1 · повторная проверка, track_files, jobs pending, track processing
    P-->>H: COMMIT
    H->>F: Удалить устаревшие версии
    H-->>A: 202 с карточкой processing
    W->>P: UPDATE с SKIP LOCKED, получить id и attempts
    P-->>W: running, track_id, source_key
    W->>F: FFmpeg читает source и пишет MP3 вне транзакции
    W->>P: TX 2 · проверить attempts, завершить job и обновить трек
    alt Кодирование успешно и результат принят
        P-->>W: COMMIT done, ready, stream
    else Ошибка кодирования при активной попытке
        P-->>W: COMMIT failed, failed
    end
    A->>H: GET карточки трека или альбома
    H-->>A: Текущее состояние из пула чтения
```

1. [HTTP-адаптер](../internal/packages/catalog/admin_handlers/audio.go) разбирает MIME и требует семейство `audio/*`. [checkAudio](../internal/packages/catalog/usecases/audio.go) до записи проверяет существование трека и альбома на master. Статус `processing` или непустой `published_at` даёт 409.
2. [Storage.Save](../internal/packages/catalog/audio/storage.go) смотрит первые 12 байт. Поддержаны `fLaC`, `RIFF…WAVE`, `ftyp` с брендом `M4A `, `ID3` или подходящий заголовок MP3-кадра. Расширение берётся из сигнатуры, совпадение конкретного аудиоподтипа с ней не проверяется. Файл копируется поточно через `io.LimitReader(max+1)`. Лимит по умолчанию 512 МиБ. Валидность декодирования выясняется позднее.
3. [queueAudio](../internal/packages/catalog/usecases/audio.go) начинает RW-транзакцию, получает `FOR SHARE` альбома, затем `FOR UPDATE` трека и проверяет условия повторно. Во время приёма большого файла эти блокировки не удерживаются.
4. [QueueAudio](../internal/packages/catalog/repo/audio.go) при новой загрузке заменяет все файловые записи трека. При `reprocess` удаляет только записи `stream`, повторно использует `source` и возвращает 409 при его отсутствии. Старый поток становится недоступным до завершения новой обработки.
5. В той же транзакции создаётся `jobs(kind='track_audio', status='pending')` с `payload={"track_id":"…","source_key":"…"}`. В `tracks` устанавливается `processing`, обнуляются `duration_ms` и `processing_error`. После COMMIT удаляются старые файлы. **Ответ 202 подтверждает постановку задания. Готовность к воспроизведению проверяется отдельно.**

### 8.2. Захват, тайм-ауты и защита от устаревшего результата

[Цикл воркера](../cmd/commands/worker.go) последовательно вызывает [ProcessAudio](../internal/packages/catalog/usecases/audio.go). После успешно обработанной задачи сразу проверяет следующую. При отсутствии задач или ошибке делает паузу 1 с. Параллелизм увеличивается числом процессов, каждый должен видеть те же исходники и выходные файлы.

| Переход | Точная семантика |
|---|---|
| `pending → running` | [ClaimAudio](../internal/packages/catalog/repo/audio.go) выполняет один `UPDATE … RETURNING` с подзапросом `ORDER BY run_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`. Допустим `track_audio` с `run_at <= now`. Увеличивается `attempts`, обновляется `updated_at` |
| `running → running` | Если `updated_at < now − 16 минут`, тот же job можно захватить повторно. Используется время приложения. Срок вычислен как 15 минут на кодирование плюс минута запаса. Периодического продления и верхней границы числа таких захватов нет |
| `running → done` | В отдельной транзакции `FinishAudio` обновляет job только при совпадении `id`, `status='running'` и номера попытки. Существующий неудалённый трек в `processing` получает `ready`, длительность и запись потока |
| `running → failed` | При ошибке кодирования текущая попытка записывает `audio processing failed` в `jobs.last_error` и `tracks.processing_error`, активный трек становится `failed`. Техническая ошибка возвращается в цикл логирования |
| `failed → новая задача` | Автоматического захвата `failed` нет. Администратор запускает `reprocess` для сохранённого источника либо заменяет исходник. В обоих случаях создаётся новая строка `jobs` |

Захват не удерживает транзакцию на весь запуск FFmpeg. После остановки процесса работу можно выполнить повторно. Сравнение `attempts` исключает запись результата предыдущего владельца после перехвата. Если трек удалён во время кодирования, возможен `jobs.status='done'` без новой строки `stream`. Невостребованный выходной файл удаляется. При потере связи с БД во время завершения окончательный статус нужно сверять с PostgreSQL.

### 8.3. Параметры транскодирования

[Storage.Encode](../internal/packages/catalog/audio/storage.go) проверяет `filepath.IsLocal`, запускает `exec.CommandContext` с тайм-аутом 15 минут и передаёт аргументы напрямую процессу. Ниже шаблон команды, в котором переменные обозначают вычисленные пути и формат.

```sh
ffmpeg -nostdin -n -v error -xerror -progress pipe:1 \
  -protocol_whitelist file -f "$DEMUXER" -i "$SOURCE_PATH" \
  -map 0:a:0 -map_metadata -1 -ac 2 -ar 44100 \
  -c:a libmp3lame -b:a 192k "$OUTPUT_PATH"
```

Демультиплексор определяется по расширению сохранённого исходника, для M4A используется `mov`. Выбирается первая аудиодорожка, перенос метаданных отключён. Результат — стерео MP3, 44,1 кГц, 192 кбит/с. Даже входной MP3 кодируется повторно. Длительность вычисляется из последнего корректного `out_time_us`, делённого на 1000. Принимается непустой файл с длительностью от 1 до 2 147 483 647 мс.

Формируется один поток. Нормализация громкости, автоматическое извлечение BPM, встроенной обложки, тегов и формы волны в текущей команде отсутствуют. Для грубой оценки диска при 192 кбит/с требуется около 86,4 МБ на час выходного звука плюс исходники, изображения и место для параллельно создаваемых версий.

### 8.4. Изображения и граница атомарности

[Storage.Save](../internal/packages/catalog/images/storage.go) читает не более лимита плюс один байт в память. До полного декодирования `image.DecodeConfig` проверяет тип и размер. Допустимы `image/jpeg`, `image/png`, `image/webp` со строгим совпадением заявленного и распознанного формата. Пределы по умолчанию — 16 МиБ входных данных и 25 000 000 пикселей. Пиксельный предел зафиксирован в коде.

Из центра вырезается квадрат по меньшей стороне. Масштабирование `draw.CatmullRom` с наложением на белый фон формирует JPEG качества 90, размером 96, 300 и 640 пикселей. Исходное изображение не сохраняется. [ImageURLs](../internal/packages/catalog/usecases/presenter.go) возвращает клиенту `small_url`, `medium_url` и `large_url`.

[replaceImage](../internal/packages/catalog/usecases/images.go) создаёт комплект файлов до блокировки. Затем в транзакции блокирует артиста или альбом `FOR UPDATE` и подменяет UUID. После успешного COMMIT удаляет предыдущую версию. При известном сбое до обновления удаляет новую. При потере подтверждения COMMIT сохраняет обе версии, поскольку неизвестно, какая из них закреплена в БД.

**Файловая система не участвует в транзакции PostgreSQL.** Этот же принцип применён к аудио. Возможны осиротевшие файлы при падении между записью и привязкой, неопределённом результате COMMIT или ошибке очистки. Удаление файла только по отсутствию в текущем снимке `track_files` небезопасно во время загрузки или транскодирования.

[Маршрутизатор](../internal/httpserver/handlers.go) оборачивает выдачу картинки в `RequireSession(neverPublic)`. Сам [ServeImage](../internal/packages/catalog/admin_handlers/images.go) проверяет UUID и размер, после чего читает вариант непосредственно с диска, без JOIN с каталогом. По известному URL файл может быть доступен до публикации и после мягкого удаления владельца. Возвращаются `Content-Type: image/jpeg`, `Cache-Control: private, max-age=86400`, `X-Content-Type-Options: nosniff` и длина. Для `HEAD` тело пропускается. Замена ключа не отзывает уже закэшированную копию.

<a id="player"></a>

## 9. Пользовательский каталог, поиск, тексты и воспроизведение

### 9.1. SQL-проекция доступного контента

Базовые условия [library/repo](../internal/packages/library/repo/repo.go) повторно используются в выдаче карточек, текстов, потока и истории. Для трека таблицы соединены по `a.id = t.album_id`.

```sql
-- Условие видимости трека, включая проверку альбома
t.deleted_at IS NULL
AND t.status = 'ready'
AND a.deleted_at IS NULL
AND a.published_at <= now()
```

- **Альбом** проходит две последние проверки. `release_date` не участвует в ограничении доступа. [GetAlbum](../internal/packages/library/usecases/usecases.go) читает альбом и треки двумя запросами в `WithTxRO`. Треки отсортированы по `disc_no, track_no, id`.
- **Артист** активен и связан через `album_artists` с видимым альбомом либо через `track_artists` с видимым треком, в том числе в роли `feat`. [Дискография](../internal/packages/library/repo/album.go) после проверки артиста учитывает только связи `album_artists`. У приглашённого исполнителя может существовать [публичная карточка](../internal/packages/library/repo/artist.go) и пустая дискография.
- **Трек** содержит ссылку на альбом, длительность, порядок, `explicit`, артистов с ролями и упорядоченный список `lyrics_languages`. Артисты агрегируются через `jsonb_agg` по `position`. Технические состояния обработки и пути к файлам из публичной проекции исключены.
- **Персонализация** вычисляется предикатами `EXISTS` с UUID текущего пользователя для `liked_tracks`, `liked_albums` и `followed_artists`. Для двух пользователей один и тот же URL может возвращать разные значения `is_liked` и `is_followed`.

[Search](../internal/packages/library/repo/search.go) выполняет три последовательных параметризованных запроса, отдельно по названию трека, названию альбома и имени артиста. `q` после `TrimSpace` должен содержать 1–255 рун корректного UTF-8 без NUL. `limit` по умолчанию 5, допустимо 1–20 **на каждую группу**. При `limit=5` ответ включает до 15 объектов. Курсора нет.

[ContainsPattern](../internal/packages/common/repositories/like.go) экранирует `\`, `%` и `_`, затем добавляет внешние `%` для `ILIKE`. Ранжирование внутри группы — регистронезависимое точное совпадение, позиция первого вхождения через `strpos`, длина поля, ID. Поиск по текстам песен в запрос не входит. В админке `q` фильтрует соответствующее имя или название, а в [списке пользователей](../internal/packages/users/repo/user_list.go) — email или username. Сортировка админки остаётся по ID.

### 9.2. Языковые версии текста

[HTTP-адаптер](../internal/packages/lyrics/http_handlers/lyrics.go) различает пропущенное поле и явные `false` или `0`. [PutIn.Validate](../internal/packages/lyrics/usecases/lyrics.go) контролирует содержимое. Пример тела `PUT /admin/v1/tracks/{track_id}/lyrics/ru` с пословными таймкодами приведён для проверки сериализации.

```json
{
  "synced": true,
  "offset_ms": -50,
  "source": "manual",
  "lines": [
    {
      "start_ms": 1000,
      "end_ms": 2000,
      "text": "Первая строка",
      "words": [
        {"start_ms": 1000, "end_ms": 1450, "text": "Первая"},
        {"start_ms": 1500, "end_ms": 2000, "text": "строка"}
      ]
    }
  ]
}
```

| Элемент | Проверки и семантика |
|---|---|
| Язык и метаданные | `language` длиной 2–8 рун без внешних пробелов, регистр сохраняется. Проверки по справочнику языков нет. `offset_ms` — знаковый int32, `source` до 255 рун |
| Строки | `synced` обязателен, `lines` непустой. У каждой строки обязательны `start_ms >= 0` и `text`. Для обычного текста `synced=false` и все `start_ms=0`. Переданный `end_ms` должен быть не меньше начала |
| Слова | Если переданы, нужны `start_ms`, `end_ms` и `text`. Начало неотрицательно, конец не раньше начала. Общая монотонность, попадание слова в интервал строки и соответствие длительности записи не проверяются |
| Запись и удаление | [Репозиторий](../internal/packages/lyrics/repo/lyrics.go) проверяет живые трек и альбом через CTE с `FOR SHARE`. Статус публикации не ограничивает администратора. `ON CONFLICT (track_id, language) DO UPDATE` заменяет версию, сохраняя `created_at`. `plain_text` формируется объединением строк через LF. Повторный DELETE отсутствующей версии даёт 404 |
| Чтение | Администратор получает все версии с `source` и `updated_at`, для трека без текста — `items: []`. Плеер получает одну версию видимого трека без служебных полей. Явный язык выбирается точно, при отсутствии параметра используется `ORDER BY language LIMIT 1`. Отсутствие результата даёт 404 |

> **Сохранность данных при редактировании.** [Преобразование модели](../../src/admin/utils/albumHelpers.js) и [форма студии](../../src/admin/components/LyricsEditorForm.jsx) передают при сохранении `start_ms`, `end_ms` и `text`, пропускают пустые строки и приводят язык к нижнему регистру. Повторный PUT может стереть `words`, которые другой клиент записал через API. До доработки формы пословную разметку следует редактировать клиентом, сохраняющим весь объект.

### 9.3. Доставка потока

1. [StreamTrack](../internal/packages/playback/usecases/playback.go) обращается к master, чтобы новый запрос учитывал уже зафиксированное снятие релиза с публикации.
2. [StreamKey](../internal/packages/playback/repo/playback.go) требует `VisibleTrack`, `kind='stream'`, `format='mp3'` и выбирает строку по `bitrate_kbps DESC NULLS LAST LIMIT 1`. Оригинал `source` в выборку не попадает.
3. [Обработчик](../internal/packages/playback/http_handlers/playback.go) открывает файл через `os.OpenInRoot` в `AudioDir`. Отсутствие SQL-строки и отсутствие файла на диске дают одинаковый 404. Прочие ошибки открытия попадают в обработчик 500.
4. `WithStreamRequest` передаёт исходный `*http.Request` объекту `streamResponse`, сохраняя метод и заголовки для `http.ServeContent`. Ответ содержит `Content-Type: audio/mpeg` и `Cache-Control: private, no-store`. После передачи дескриптор закрывается. Для `HEAD` возвращаются заголовки без тела.

| Запрос к доступному файлу длиной N байт | Поведение |
|---|---|
| GET без диапазона | 200, `Accept-Ranges: bytes`, длина полного файла |
| `Range: bytes=0-1023` при N ≥ 1024 | 206, `Content-Range: bytes 0-1023/N`, тело 1024 байта |
| Начало диапазона за концом файла | 416, `Content-Range: bytes */N` |

Спецификация допускает 302 на временный URL хранилища. Текущий код отдаёт файл через Go. Уже открытое соединение при `unpublish` принудительно не закрывается. Политика применяется заново при следующем запросе, включая перемотку.

### 9.4. Регистрация и выдача истории

`GET …/stream` не создаёт событие. Клиент отдельно отправляет `POST …/plays` с `{"ms_listened":1000}`. [RecordPlay](../internal/packages/playback/usecases/playback.go) принимает целое число от 0 до 2 147 483 647. Контроль факта скачивания или сравнение с `duration_ms` не предусмотрены. На master выполняется `INSERT … SELECT` с повторной проверкой видимости и временем `clock_timestamp()`. Если строка не вставлена из-за отсутствия видимого трека, возвращается 404.

**Команда записи события неидемпотентна.** Повтор запроса после потери подтверждения способен создать второе прослушивание. При анализе статистики необходимо учитывать, что значение длительности сообщает клиент. Предпрослушивание в текущей студии отдельный POST не отправляет.

`ListHistory` на replica сначала выбирает позиции текущего пользователя, затем получает карточки через [Tracks](../internal/packages/library/repo/track.go) одним запросом `ANY(@ids)` и восстанавливает входной порядок с повторениями. Скрытые релизы исключаются при чтении, сами события сохраняются. Ответ включает `played_at` и текущую карточку `track`, без `ms_listened`. Между двумя SELECT видимость может измениться, поэтому фактическая страница может оказаться короче лимита.

<a id="config"></a>

## 10. Конфигурационный контракт

[config.GetConfig](../internal/config/config.go) вызывает `envconfig.Process("FEMIN", …)`. В таблицах указаны канонические имена и значения **из кода**, до наложения [локального шаблона](../build/local/template.env) или [Compose](../../compose.yaml). Продолжительности задаются в формате `time.Duration`, байтовые лимиты — целыми числами. Go-процесс сам не загружает файлы `.env`, это делает оболочка в целях Makefile.

Все три команды разбирают один `Config`. Необходимо задать оба DSN и адрес Valkey даже для `worker` и `admin create`, хотя эти режимы не создают клиент Valkey. Вложенные поля `envconfig` при отсутствии полного имени также допускают резервное имя из тега, например `DSN` или `PORT`. Для воспроизводимости следует явно передавать полные имена с префиксом.

| Переменная | Значение по умолчанию | Интерпретация |
|---|---|---|
| `FEMIN_ENVIRONMENT` | `local` | Значение поля `environment` логгера |
| `FEMIN_SERVICE_NAME` | `femin` | Поле `service` |
| `FEMIN_DEBUG` | `false` | Включает `zap.NewDevelopment`. Диагностический сервер запускается независимо |
| `FEMIN_LOGGER_MIN_LEVEL` | `info` | Минимальный уровень stdout производственного логгера |
| `FEMIN_LOGGER_MIN_LEVEL_STACKTRACE` | `none` | Начиная с какого уровня добавляется stack trace |
| `FEMIN_SHUTDOWN_TIMEOUT` | `30s` | Бюджет ожидания завершения DI в `serve` и CLI |
| `FEMIN_HTTP_SERVER_PORT` | `8000` | Прикладной HTTP-сервер |
| `FEMIN_HTTP_SERVER_CLIENT_IP_HEADER` | Пусто | Имя заголовка от доверенного прокси для определения IP |
| `FEMIN_DEBUG_SERVER_LISTEN_PORT` | `8001` | Диагностический HTTP-сервер |
| `FEMIN_DB_MASTER_DSN` | Обязательно | PostgreSQL для RW и критичных чтений |
| `FEMIN_DB_REPLICA_DSN` | Обязательно | PostgreSQL для RO |
| `FEMIN_VALKEY_ADDRESS` | Обязательно | Адрес `host:port` |
| `FEMIN_VALKEY_PASSWORD` | Пусто | Пароль клиента Valkey |
| `FEMIN_VALKEY_DB` | `0` | Номер логической базы |
| `FEMIN_VALKEY_TIMEOUT` | `2s` | Операции хранилища сессий и лимитера |
| `FEMIN_SESSION_TTL` | `2160h` | 90 суток, фиксированный TTL |
| `FEMIN_SESSION_COOKIE_SECURE` | `true` | Атрибут Secure у cookie |
| `FEMIN_AUTH_LIMITS_LOGIN_PER_EMAIL` | `10` | Входы на нормализованный email за окно |
| `FEMIN_AUTH_LIMITS_LOGIN_PER_IP` | `50` | Входы с одного IP за окно |
| `FEMIN_AUTH_LIMITS_REGISTER_PER_IP` | `10` | Регистрации с одного IP за окно |
| `FEMIN_AUTH_LIMITS_WINDOW` | `15m` | Фиксированное окно счётчиков |
| `FEMIN_AUDIO_DIR` | `data/audio` | Исходники и готовые потоки |
| `FEMIN_AUDIO_MAX_BYTES` | `536870912` | 512 МиБ исходного аудио |
| `FEMIN_IMAGE_DIR` | `data/images` | Каталоги с вариантами JPEG |
| `FEMIN_IMAGE_MAX_BYTES` | `16777216` | 16 МиБ входного изображения |

[Пулы pgx](../internal/db/db.go) настраиваются независимо. Параметры присваиваются после `pgxpool.ParseConfig`, поэтому приведённые значения переопределяют одноимённые параметры пула из DSN.

| Master | Replica | Значение на пул |
|---|---|---|
| `FEMIN_SERVE_PGX_POOL_MAX_CONNS` | `FEMIN_SERVE_PGX_POOL_REPLICA_MAX_CONNS` | `10` |
| `FEMIN_SERVE_PGX_POOL_MIN_CONNS` | `FEMIN_SERVE_PGX_POOL_REPLICA_MIN_CONNS` | `1` |
| `FEMIN_SERVE_PGX_POOL_MAX_CONN_LIFETIME` | `FEMIN_SERVE_PGX_POOL_REPLICA_MAX_CONN_LIFETIME` | `30m` |
| `FEMIN_SERVE_PGX_POOL_MAX_CONN_IDLE_TIME` | `FEMIN_SERVE_PGX_POOL_REPLICA_MAX_CONN_IDLE_TIME` | `15m` |
| `FEMIN_SERVE_PGX_POOL_HEALTH_CHECK_PERIOD` | `FEMIN_SERVE_PGX_POOL_REPLICA_HEALTH_CHECK_PERIOD` | `30s` |

При совпадении DSN два пула всё равно независимы. В конфигурации по умолчанию один экземпляр `serve` и один `worker` создают четыре пула с суммарным верхним пределом 40 соединений к одному экземпляру PostgreSQL. Это расчётная ёмкость, фактическое число зависит от нагрузки. Отдельно учитываются мигратор, административные команды и внешние клиенты.

<a id="runbook"></a>

## 11. Развёртывание и приёмка релиза

### 11.1. Профиль A · полный стенд с Admin Studio

Достаточно Docker с Compose v2 и поддержкой BuildKit. Команды выполняются из корня репозитория.

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps -a
docker compose logs --tail=80 migrate api worker
curl -i http://127.0.0.1:8080/api/v1/me
```

Ожидается завершение `migrate` с кодом 0, работающие `api`, `worker` и `web`, готовые `postgres` и `valkey`. Проверка маршрута без cookie после старта должна вернуть 401 с `UNAUTHORIZED`. Если получен HTML с кодом 200, нужно проверить адрес и проксирование.

На новой базе создаётся администратор. [CLI](../cmd/commands/admin.go) требует оба флага. В терминале пароль вводится дважды без отображения. Для неинтерактивного ввода читается первая строка stdin без завершающих CR/LF. Флага пароля нет. Команда доступна и для последующих администраторов, повтор с занятым email или username завершится ошибкой.

```sh
docker compose exec api /app/femin admin create --email admin@example.com --username admin
```

Студия доступна по [http://127.0.0.1:8080/admin](http://127.0.0.1:8080/admin) при стандартном порте. После входа проверить режим `LIVE API`. Для смены порта при старте использовать `STUDIO_PORT=8081 docker compose up -d --build`. Диагностический порт 8001 через nginx не опубликован. `docker compose down` останавливает стенд с сохранением именованных томов. Опция `-v` удалит базу и медиафайлы.

### 11.2. Профиль B · зависимости в контейнерах, Go на хосте

Требуются Go с поддержкой версии модуля, Make, Docker Compose и доступный из `PATH` FFmpeg с `libmp3lame`. Рабочий каталог для всех команд этого профиля — `backend/`. При первом запуске подготовить окружение, не перезаписывая уже существующий файл.

```sh
test -f build/local/.env || cp build/local/template.env build/local/.env
make up
docker compose -f build/local/docker-compose.yml ps -a
docker compose -f build/local/docker-compose.yml logs --tail=50 migrate
ffmpeg -hide_banner -encoders 2>&1 | grep libmp3lame
```

[Локальный Compose](../build/local/docker-compose.yml) публикует PostgreSQL на 5432 и Valkey на 6379 без явной привязки к loopback. Valkey запущен с `--appendonly yes`. Именованные постоянные тома в этом профиле не объявлены. `make up` запускает сервисы в фоне, мигратор повторяется при сбое. Перед работой нужно дождаться завершения `migrate` с кодом 0.

```sh
# Один раз на новой БД
make admin-create EMAIL=admin@example.com USERNAME=admin

# Терминал 1
make run
```

```sh
# Терминал 2, также из backend/
make worker
```

```sh
# Терминал 3
curl -fsS http://127.0.0.1:8001/alive
curl -fsS http://127.0.0.1:8001/ready
curl -i http://127.0.0.1:8000/api/v1/me
```

По шаблону `FEMIN_DEBUG=true`, `FEMIN_SESSION_COOKIE_SECURE=false`. Относительные `data/audio` и `data/images` разрешаются от текущего рабочего каталога. Смена каталога запуска только одного процесса разрывает доступ к общим аудиофайлам. `make build` собирает `backend/bin/femin`, сам бинарник ожидает уже экспортированные переменные. Остановка инфраструктуры — `make down`.

Для разработки SPA из корня проекта нужны `npm ci` и `npm run dev`. [Vite](../../vite.config.js) по умолчанию проксирует оба API на `http://127.0.0.1:8000`. Для работы через nginx профиля A используется `FEMIN_API_TARGET=http://127.0.0.1:8080 npm run dev`. `FEMIN_API_TARGET` читает Vite, в схему Go эта переменная не входит.

### 11.3. Сквозная проверка

Использовать отдельные тестовые записи и материалы, разрешённые для проверки. Студия принимает файлы с компьютера. Папка `public/temp` [исключена из контекста сборки web](../../deploy/web.Dockerfile.dockerignore).

| Шаг | Действие | Контрольный результат |
|---|---|---|
| 1 | Войти администратором, создать артиста и альбом с этим артистом | 201 на оба POST, у альбома ещё нет `published_at` |
| 2 | Загрузить обложку, создать трек № 1 с исполнителем `main` | В ответе три URL обложки, трек имеет статус `draft` |
| 3 | Загрузить исходник. Пока трек обрабатывается, публикация должна быть недоступна | 202, `processing`. При попытке публикации до готовности сервер вернёт 409 |
| 4 | Дождаться обновления карточки, при необходимости добавить текст | `ready`, положительная `duration_ms`, обе записи `source` и `stream`, нужный язык в `lyrics_languages` |
| 5 | Нажать Publish Now и открыть трек от лица обычного пользователя | Публичная карточка возвращает 200, административная для обычного пользователя — 403. Изображения доступны по URL из карточки |
| 6 | Запросить диапазон MP3, записать прослушивание и прочитать историю | 206 и корректный `Content-Range`, затем 204 и событие в `items` текущего пользователя |
| 7 | Снять с публикации именно тестовый альбом и повторить запрос | Новый GET потока и POST прослушивания дают 404. При актуальной реплике запись скрывается в истории |

Пример для шагов 5–6 выполняется в Bash с `curl` и `jq` на локальном стенде A. Требуется созданный в студии тестовый пользователь с ролью `user`. Для профиля B заменить порт 8080 на 8000. При выполнении добавляется одно прослушивание. Пароль читается интерактивно, временный cookie-файл удаляется при выходе из подоболочки.

```bash
(
  set -euo pipefail
  base=http://127.0.0.1:8080
  read -r -p 'Email слушателя > ' email
  read -r -p 'UUID опубликованного трека > ' track_id
  read -r -s -p 'Пароль > ' password
  printf '\n'
  jar=$(mktemp)
  trap 'rm -f "$jar"' EXIT
  printf '%s' "$password" | jq -Rs --arg email "$email" '{email:$email,password:.}' |
    curl -fsS -c "$jar" -H 'Content-Type: application/json' --data-binary @- \
      "$base/api/v1/auth/login" | jq -e '.user.role == "user"'
  unset password
  track="$base/api/v1/tracks/$track_id"
  curl -fsS -b "$jar" "$track" | jq '.track'
  curl -sS -b "$jar" -o /dev/null -w 'Admin HTTP %{http_code}\n' \
    "$base/admin/v1/tracks/$track_id"
  curl -fsS -b "$jar" -r 0-1023 -D - -o /dev/null "$track/stream"
  curl -fsS -b "$jar" -H 'Content-Type: application/json' \
    -d '{"ms_listened":1000}' -w 'Play HTTP %{http_code}\n' "$track/plays"
  curl -fsS -b "$jar" "$base/api/v1/me/history?limit=20" |
    jq -e --arg id "$track_id" 'any(.items[]; .track.id == $id)'
  curl -fsS -b "$jar" -X POST "$base/api/v1/auth/logout"
)
```

Для административного запроса ожидается 403, для диапазона — 206, для записи — 204, для проверки истории — `true`. При разделении БД чтение истории сразу после POST может потребовать ожидания репликации.

<a id="ops"></a>

## 12. Эксплуатация и локализация отказов

### 12.1. Сигналы работоспособности

| Источник | Что подтверждает | Что остаётся вне проверки |
|---|---|---|
| [`GET /alive`](../internal/debugserver/server.go) | 200 и текст `OK`, если обработчик отвечает | Доступность зависимостей, API, worker |
| [`GET /ready`](../internal/debugserver/di.go) | В общем контексте 3 с последовательно вызываются `Ping` master и `PING` Valkey. 200 с `{"postgres":"OK","valkey":"OK"}` либо 500 с ошибкой соответствующей зависимости | Replica, актуальность миграций, права и место на диске, запуск воркера, наличие кодека |
| [Логгер Zap](../internal/di/providers.go) | При `DEBUG=false` — JSON, время ISO 8601, `service` и `environment`. Сообщения ниже error с учётом порога направляются в stdout, error и выше — в stderr. При `DEBUG=true` используется development-логгер | Централизованный аудит действий администраторов, метрики длительности по маршруту и трассировка в конфигурации отсутствуют |

Диагностические маршруты не требуют аутентификации. Текст ошибки `/ready` может содержать сведения о подключении. Порт следует оставлять во внутренней сети. У воркера нет собственной HTTP-пробы, полезный сигнал его работы — изменение возраста и статуса заданий.

### 12.2. Диагностические запросы

Для стенда A открыть psql из корня командой `docker compose exec postgres psql -U femin -d femin`. Запросы ниже только читают данные. Для первого запроса после применения обеих миграций ожидаются `version=20261030000000` и `dirty=false`.

```sql
SELECT version, dirty FROM schema_migrations;

SELECT status, count(*) AS jobs,
       min(run_at) FILTER (WHERE status = 'pending') AS first_scheduled_at,
       count(*) FILTER (WHERE status = 'running'
                         AND updated_at < now() - interval '16 minutes') AS reclaimable,
       max(attempts) AS max_attempts
FROM jobs
WHERE kind = 'track_audio'
GROUP BY status
ORDER BY status;

SELECT id, payload->>'track_id' AS track_id, status, attempts,
       run_at, updated_at, last_error
FROM jobs
WHERE kind = 'track_audio' AND status IN ('failed', 'running', 'pending')
ORDER BY updated_at DESC
LIMIT 30;
```

Следующая проверка ищет рассогласование метаданных активных треков и реестра файлов. Наличие физического объекта этим запросом не подтверждается.

```sql
SELECT t.id, t.status, t.duration_ms,
       count(*) FILTER (WHERE f.kind = 'source') AS sources,
       count(*) FILTER (WHERE f.kind = 'stream' AND f.format = 'mp3') AS streams
FROM tracks t
LEFT JOIN track_files f ON f.track_id = t.id
WHERE t.deleted_at IS NULL AND t.status IN ('ready', 'processing', 'failed')
GROUP BY t.id, t.status, t.duration_ms
HAVING count(*) FILTER (WHERE f.kind = 'source') <> 1
    OR (t.status = 'ready' AND
        (coalesce(t.duration_ms, 0) <= 0
         OR count(*) FILTER (WHERE f.kind = 'stream' AND f.format = 'mp3') = 0));
```

Для проверки релизов, состав которых изменился после публикации, учитываются и запланированные альбомы.

```sql
SELECT a.id, a.published_at, count(t.id) AS active_tracks,
       count(t.id) FILTER (WHERE t.status = 'ready') AS ready_tracks
FROM albums a
LEFT JOIN tracks t ON t.album_id = a.id AND t.deleted_at IS NULL
WHERE a.deleted_at IS NULL AND a.published_at IS NOT NULL
GROUP BY a.id, a.published_at, a.cover_key
HAVING a.cover_key IS NULL OR count(t.id) = 0
    OR count(t.id) FILTER (WHERE t.status <> 'ready') > 0;
```

### 12.3. Матрица отказов

| Симптом | Последовательность проверки |
|---|---|
| Вход успешен, следующий запрос даёт 401 | Сопоставить host, схему HTTP/HTTPS, `Secure` и отправку cookie. Проверить TTL и сохранность Valkey. Для админки проверить активность пользователя и роль на master |
| Массовые 429 за прокси | Сопоставить адрес, полученный `ClientIP`, с настройками доверенного заголовка. Учесть, что успешный вход тоже расходует лимит IP |
| 500 при входе и на защищённых маршрутах | Проверить `/ready`, доступность Valkey и PostgreSQL, затем логи `api`. Отсутствие сессии и недоступность её хранилища дают разные статусы |
| 413 или 415 при загрузке | Установить источник ответа, сверить лимиты nginx и API, заголовок, сигнатуру и фактические размеры. Для изображения дополнительно проверить площадь в пикселях |
| Трек долго в `processing` | Проверить `jobs.status`, `run_at`, `updated_at`, `attempts`, логи `worker` и факт запуска FFmpeg. Для прерванного `running` учесть 16-минутный порог перехвата |
| Трек `failed` | Сверить общий том, права, свободное место, доступность исходника, декодера и `libmp3lame`. Устранить причину, затем запустить `reprocess` или заменить исходник |
| 409 при `publish` или `/audio` | Проверить `cover_key`, число активных треков, статусы и `published_at`. Будущая дата уже блокирует изменение звука |
| Трек `ready`, но поток даёт 404 | Проверить видимость альбома и трека на master, наличие MP3 в `track_files`, соответствие `object_key` файлу в `FEMIN_AUDIO_DIR` сервера. Для карточки, читаемой с replica, учесть задержку |
| Релиз есть в студии, но отсутствует на главной | Проверить `GET /api/v1/albums` с cookie. Главный экран использует локальную модель данных |

### 12.4. Резервное копирование и восстановление

Рекомендуемая процедура для отдельного стенда восстановления. Автоматизация резервного копирования и подтверждённые RPO/RTO в проекте отсутствуют.

1. Ограничить новые изменяющие запросы, дождаться завершения активных загрузок и кодирования, остановить захват новых задач. Зафиксировать версию схемы и момент снимка.
2. Согласованно сохранить PostgreSQL и обе ветви тома `media`. Снимок одной БД не содержит медиабайтов. Варианты JPEG из исходника на сервере восстановить нельзя, поскольку исходное изображение не сохраняется.
3. В изолированной среде восстановить БД и файлы с исходной структурой ключей и доступом нужных UID. Проверить миграции, список незавершённых заданий и соответствие файлов метаданным до старта воркера.
4. Определить политику восстановления сессий отдельно. Возврат старого снимка Valkey способен восстановить ранее отозванные токены. Для проверочного стенда использовать отдельный пустой экземпляр.
5. Запустить API и worker, проверить `/ready`, JPEG всех размеров, диапазон MP3 и завершение новой задачи. Зафиксировать фактическое время восстановления и расхождения с исходным снимком.

<a id="quality"></a>

## 13. Инженерный цикл и контроль качества

### 13.1. Генерация и расширение

Все команды выполняются из `backend/`.

| Команда | Действие и артефакты |
|---|---|
| `make build` | Сборка `bin/femin` из `main.go` с локальными настройками Go |
| `make gen` | [public.yaml](openapi/codegen/public.yaml) и [admin.yaml](openapi/codegen/admin.yaml) включают `models`, `std-http-server` и `strict-server`. Перезаписываются два файла `gen/*/*.gen.go` |
| `make gen-mocks` | [Mockery](../.mockery.yml) рекурсивно обходит интерфейсы `auth`, `users`, `example`, `catalog` и создаёт моки Testify под тегом `tests`. Для новых пакетов потребуется расширить конфигурацию |
| `make lint` | [golangci-lint](../.golangci.yml) с тегом `tests`. К стандартному набору добавлены в том числе `bodyclose`, `errorlint`, `gosec`, `wrapcheck` и `lll` с пределом 150 символов. Для генерации и тестов есть исключения |
| `go vet -tags=tests ./...` | Статическая проверка приложения, тестов и сгенерированных типов |
| `go test -count=1 -tags=tests -race -skip '^TestHttpHandlers$' ./...` | Локальный прогон без HTTP suite с реальными PostgreSQL и Valkey |
| `make test` | Подъём изолированных сервисов через `make up-test`, затем `go test -test.fullpath=true -timeout 300s -tags=tests --race ./...` |
| `make down-test` | Остановка окружения `femin-test`. После `make test` оно остаётся запущенным |

**Порядок внесения изменения в API**

1. Изменить схему и `operationId` в нужной спецификации. Для нового тега проверить `include-tags`. Подключение тега делает обязательными все его операции в `StrictServerInterface`.
2. Если меняется хранение, добавить следующую пару SQL-миграций, определить обратимость и совместимость со старой версией приложения. Актуализировать SQL-проекции, доменные типы и DTO.
3. Реализовать инварианты в use case, выбрать пул, транзакционную границу и порядок блокировок. Интерфейс репозитория объявить у потребителя. Для операций записи в `library` пересмотреть её текущую привязку только к replica.
4. Выполнить `make gen`, реализовать HTTP-преобразование и ошибки, подключить обработчик к [фасаду и DI](../internal/httpserver/di.go). Для нового модуля зарегистрировать `Provide` в нужной команде. Ручной маршрут требует явной политики сессий и ограничения тела.
5. При изменении интерфейсов регенерировать моки. Проверить diff генерации и добавить сквозной сценарий с проверкой доступа, валидных ответов и отказов. Изменения `gen/` и `tests/mocks/` вносятся через генераторы.
6. Пройти статические проверки и тесты. Для изменения миграций, образа, путей или FFmpeg дополнительно проверить запуск отдельных процессов по [профилю A](#runbook).

### 13.2. Тестовая изоляция

> **Только выделенные тестовые ресурсы.** [HttpHandlersTestSuite](../internal/httpserver/handlers_test.go) выполняет `TRUNCATE … CASCADE` перед тестами и подтестами, `FLUSHALL` для всего экземпляра Valkey и `migrator.Drop()` при завершении. Отдельный номер логической БД Valkey не обеспечивает изоляцию от `FLUSHALL`. Нельзя подставлять в тестовые переменные адреса рабочей среды или общего стенда.

[Тестовый Compose](../build/local/docker-compose.test.yml) использует проект `femin-test`. PostgreSQL 17 с БД `femin_test` и `tmpfs` опубликован на `127.0.0.1:55432`, Valkey 8 — на `127.0.0.1:56379`. В [Makefile](../Makefile) переопределяемые переменные называются `TEST_DATABASE_HTTP_DSN`, `TEST_VALKEY_ADDRESS` и `TEST_SHOW_LOGS`. Последняя по умолчанию равна `0`. Для тестов с аудио нужен доступный процессу `go test` FFmpeg.

У всех 47 файлов `*_test.go` установлен build tag `tests`. Обычный `go test ./...` без него не выполняет этот набор. Юнит-тесты применяют моки и [RepoHandlerStub](../tests/stubs/repo_handler.go), вызывающий callback без BEGIN/COMMIT. Транзакционные и конкурентные гарантии проверяются на реальных хранилищах. HTTP suite использует `httptest` и маршрутизатор в памяти, общий пул для RO и RW, временные каталоги и собственные тестовые лимиты.

| Сценарий | На что смотреть в коде |
|---|---|
| [Доступ](../internal/httpserver/access_test.go) · [сессии](../internal/httpserver/auth_session_storage_test.go) · [обрыв Valkey](../internal/httpserver/valkey_outage_test.go) | Отсутствие и подмена cookie, роль пользователя, TTL, 500 при сетевом сбое и отсутствие пароля и токена в проверяемых логах |
| [Взаимное понижение ролей](../internal/httpserver/admin_user_role_set_test.go) | Конкурентные команды двух администраторов, повторная авторизация под блокировкой, сохранение администратора |
| [Альбомы](../internal/httpserver/admin_album_test.go) · [треки](../internal/httpserver/admin_track_test.go) · [артисты](../internal/httpserver/admin_artist_test.go) | Привязки, перестановка, мягкое удаление, публикация и ограничения ссылочной целостности |
| [TestAudioProcessing, TestAudioErrors, TestConcurrentAudioUpload](../internal/httpserver/admin_audio_test.go) | Четыре входных формата, защита от двойной постановки, компенсация при сбое БД, невалидный источник, повторная обработка |
| [TestReleaseWithCover](../internal/httpserver/admin_images_test.go) · [checkPlayback](../internal/httpserver/playback_test.go) | Обложка, исходник, обработка, публикация, проверка байтов MP3 и диапазонов, запись истории и 404 после снятия публикации |
| [Каталог и поиск](../internal/httpserver/player_catalog_test.go) · [история](../internal/httpserver/playback_test.go) · [тексты](../internal/httpserver/lyrics_test.go) | Видимость, сортировка, совпадение времён у курсоров, персонализация, повторные прослушивания и языковые версии |
| [Диагностика](../internal/debugserver/server_test.go) | Успех, отказ зависимости, истечение общего бюджета проверки готовности |

`TestReleaseWithCover` вызывает `ProcessAudio` в процессе теста. Он не проверяет запуск отдельного бинарника `worker` в контейнере, конфигурацию nginx или общий том двух контейнеров. Для этих границ нужен отдельный прогон стенда.

### 13.3. Фактически выполненная проверка среза

| Проверка при подготовке документа | Результат |
|---|---|
| Локальная сборка Go 1.27.3 с `CGO_ENABLED=0` и `go vet -tags=tests ./...` | Успешно |
| `go test -count=1 -tags=tests -race -skip '^TestHttpHandlers$' ./...` | Успешно. HTTP suite исключён явно |
| `make gen` и `make gen-mocks` во временной копии | Содержимое сгенерированных файлов совпало с репозиторием |
| `docker compose config --quiet` для трёх манифестов | Конфигурации разбираются без ошибок |
| SQL обеих пар миграций и диагностические SELECT из раздела 12 | Выполнены в одноразовой БД PostgreSQL 18.7 в однопользовательском режиме. Для проверки SELECT по `schema_migrations` использована тестовая строка. Запуск самого мигратора этим не проверялся |
| `make test`, сборка контейнеров, проверка через nginx с отдельным worker | Не выполнялись, Docker-демон был недоступен. Полный интеграционный результат на целевом PostgreSQL 17 и Valkey 8 не подтверждён |

<a id="risks"></a>

## 14. Реестр решений для принимающей команды

Ниже приведены рекомендации по результатам разбора кода. Приоритеты относятся к сценарию внешнего развёртывания. Владельцы, сроки и критерии промышленной нагрузки требуют согласования в принимающем подразделении.

| Этап | Наблюдение | Проверяемый результат работ |
|---|---|---|
| До внешнего доступа | Учебный `items` допускает анонимную запись, порт диагностики раскрывает сообщения зависимостей | Утверждён список доступных извне маршрутов, контроль доступа проверяется и для ручных обработчиков. Диагностика доступна только из внутреннего сегмента |
| До внешнего доступа | Профиль студии рассчитан на локальный HTTP, статические реквизиты подключения и общий адрес прокси | Настроены TLS, Secure-cookie, внешняя передача секретов и доверенная передача IP. Проверены ограничения запросов из разных клиентских сетей |
| До работы с реальными пользователями | Состояние сессии отделено от активной записи пользователя. `LogoutAll` пересекается с конкурентным созданием сессии | Согласованы правила деактивации и отзыва, есть тесты доступа к плееру и параллельного входа при завершении сессий |
| До размещения каталога | БД и медиафайлы восстанавливаются совместно, автоматической сверки и очистки нет | Проведено пробное восстановление. Утверждены сроки хранения и безопасная сверка без удаления незавершённых загрузок |
| До промышленной нагрузки | Длительные потоки, Argon2id и декодирование изображений используют ресурсы одного API-процесса. Время чтения тела и записи ответа явно не ограничено | Измерены память, CPU, число файловых дескрипторов, задержки API, нагрузка пулов и диска при конкурентных загрузках и Range-запросах. Политика тайм-аутов испытана на длинных потоках |
| До масштабирования worker | Зависшие задачи перехватываются через 16 минут, завершённые остаются в БД | Проверены аварийный рестарт, обработка несколькими процессами и отсечение устаревшей попытки. Введён мониторинг возраста очереди, доли ошибок, свободного места и размера `jobs` |
| До расширения редактора | Публикация допускает последующие изменения состава, изображения отдаются по ключу, редактор текста теряет `words` | Согласованы правила пустого релиза, доступности черновой графики и сохранения пословных меток. Поведение закреплено тестами |
| Интеграция плеера | Основной клиент хранит собственный каталог и профиль, 18 операций OpenAPI не подключены | Согласованы переход к серверной сессии и источнику каталога, запись прослушиваний, перенос персональных данных и включение тегов по готовности |

**Последующие функциональные этапы** по [PLAN.md](../PLAN.md) — операции медиатеки и плейлистов. Для медиатеки существенны идемпотентность PUT/DELETE, изоляция пользователей и фильтрация скрытого контента. Для плейлистов — владение, приватность, перемещение по `item_id`, сохранение повторяющихся треков и сериализация перестановок. Текущие SQL-отношения и OpenAPI дают основу для этих изменений. Их готовность подтверждается подключёнными маршрутами и интеграционными сценариями.
