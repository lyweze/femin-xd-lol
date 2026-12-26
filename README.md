# FeminXDlol

Веб-плеер и студия управления музыкальным каталогом в эстетике **Matte Obsidian & Smoked Glass**: тёмный низкоконтрастный интерфейс с динамическим цветовым акцентом под обложку трека, полноценной интеграцией **React SPA** и **Go API** (`/api/v1/*` + `/admin/v1/*`) и автономным Demo-режимом для статического хостинга.

---

## Оглавление

- [Текущий статус проекта](#текущий-статус-проекта)
- [Архитектура и структура репозитория](#архитектура-и-структура-репозитория)
- [Быстрый старт через Docker Compose](#быстрый-старт-через-docker-compose)
- [Мониторинг](#мониторинг)
- [Гайд по разработке (Dev-режим)](#гайд-по-разработке-dev-режим)
- [Переменные окружения](#переменные-окружения)
- [Тестирование, линтер и кодогенерация](#тестирование-линтер-и-кодогенерация)
- [Прод-развёртывание (Same-Origin)](#прод-развёртывание-same-origin)
- [Дорожная карта](#дорожная-карта)

---

## Текущий статус проекта

Фронтенд и бэкенд объединены общим OpenAPI-контрактом (`backend/docs/openapi/`) и единой системой сессий (`HttpOnly` cookie `femin_session`). В проект также встроена **Admin Studio** на `/admin` для полного цикла выпуска релизов.

| Подсистема | Статус | Детали реализации |
| :--- | :---: | :--- |
| **Аутентификация и роли** | Готово | Единая сессия для `/` и `/admin`, разделение `401` (сброс сессии) и `403` (запрет входа в админку без выбивания слушателя), защита от снятия роли `admin` с самого себя (`409`). |
| **Admin Studio (`/admin`)** | Готово | CRUD артистов, альбомов и треков; загрузка аватаров/обложек (PNG/JPEG/WebP с автонарезкой `96`/`300`/`640` px); загрузка аудио (`FLAC`/`MP3`/`WAV`/`M4A`) и фоновый FFmpeg-воркер (`draft -> processing -> ready/failed`); мультидисковый drag-and-drop порядка треков; редактор текстов по языкам (LRC + сохранение karaoke `words`); публикация и планирование (`published_at`). |
| **Публичный каталог (`/api/v1`)** | Готово | Витрина опубликованных релизов с cursor-пагинацией, карточки альбомов и артистов, поиск по трекам/альбомам/артистам, ленивая подгрузка текстов. Черновики, скрытые и будущие релизы отфильтровываются на сервере. |
| **Аудиостриминг и история** | Готово | Потоковая выдача MP3 (`200` и `206 Partial Content` по `Range`), прерывание/очистка очереди при снятии релиза с публикации (`404`), отправка прослушиваний (`POST /api/v1/tracks/{id}/plays`, включая `keepalive` при закрытии вкладки) и лента истории (`GET /api/v1/me/history`). |
| **Синхронизация Studio ↔ Player** | Готово | Шина [`catalogSync.js`](src/services/catalogSync.js) (внутри вкладки + `BroadcastChannel` между вкладками): публикация, обновление текстов или удаление релиза в `/admin` сразу обновляют витрину, поиск и очередь плеера. |
| **Локальный режим и PWA** | Готово | Импорт локальных треков в `IndexedDB` + `virtual:local-tracks` (из папки `public/temp`), парсинг ID3/FLAC/MP4/WAV тегов и `.lrc`, офлайн-режим с моками (`VITE_USE_MOCK_API=true` для GitHub Pages). |
| **Лайки и серверные плейлисты** | Локально | В Live-режиме лайки и пользовательские плейлисты изолированы в `localStorage` / `IndexedDB` по `user.id`, пока теги `library` и `playlists` не подключены на бэкенде. |

---

## Архитектура и структура репозитория

### Поток запросов в системе

```mermaid
flowchart LR
    Browser["React SPA (/) & Admin Studio (/admin)"]
    Sync["catalogSync (BroadcastChannel)"]
    Proxy["Nginx (:80) или Vite Dev Proxy"]
    API["Go API (:8000)"]
    Worker["FFmpeg Audio Worker"]
    PG[("PostgreSQL 17 (Master / Replica)")]
    Valkey[("Valkey 8 (Sessions & Rate Limit)")]
    Media[("Media Volume (/data/audio, /data/images)")]

    Browser -- "fetch (credentials: include) + audio stream" --> Proxy
    Browser <-- "Live-обновления каталога" --> Sync
    Proxy -- "/api/v1/*, /admin/v1/*" --> API
    API --> PG
    API --> Valkey
    API --> Media
    Worker -- "Очередь jobs (SKIP LOCKED)" --> PG
    Worker -- "Транскодирование MP3 192 kbps" --> Media
```

### Ключевые каталоги

```text
femin-xd-lol/
├── src/
│   ├── api/                        # HTTP-транспорт, OpenAPI-клиенты и Demo-моки
│   │   ├── apiConfig.js            # Режим Live/Mock, API_ORIGIN, buildQuery, resolveApiUrl
│   │   ├── httpClient.js           # credentials:"include", magic-byte MIME, 401/403 события
│   │   ├── authApi.js              # /api/v1/auth/* и /api/v1/me
│   │   ├── playerApi.js            # Каталог, поиск, lyrics, plays, history + мапперы DTO
│   │   ├── adminApi.js             # Клиент /admin/v1/* с emitCatalogChanged
│   │   ├── adminMockAdapter.js     # Автономные моки админки (GitHub Pages / mock mode)
│   │   └── musicApi.js             # Фасад каталога (Live API + локальные загрузки / Demo)
│   ├── admin/                      # Admin Studio (/admin/*, lazy-чанк)
│   │   ├── components/             # Загрузчики обложек/аудио, LRC/Karaoke редактор, ConfirmActionButton
│   │   ├── hooks/                  # useAlbumStudio, useCursorList, useTracks, useTrackLyrics и др.
│   │   ├── pages/                  # ArtistsPage, AlbumsListPage, AlbumEditorPage, TracksQueuePage, UsersPage
│   │   └── utils/                  # Хэлперы статусов, треклиста, сохранения words
│   ├── context/                    # Split-контексты плеера и единый AuthProvider
│   │   ├── AuthContext.jsx         # Cookie-сессия в Live-режиме / локальный профиль в Demo
│   │   ├── PlayerContext.jsx       # Очередь, аудиодвижок, OS-интеграция, время и UI
│   │   ├── useLiveCatalog.js       # Гидратация Live-витрины, пагинация, lyrics, 404 recovery
│   │   ├── playerServerSync.js     # PlayReporter (1 отчёт на эпизод) и синхронизация очереди
│   │   └── playerSession.js / playerPlaylists.js / playerQueue.js
│   ├── components/                 # Страницы (/ , /search, /library, /album/:id, /artist/:id) и UI
│   ├── hooks/                      # useAudioEngine, useLiveResource, useCoverAppearance, скролл/OS
│   ├── services/                   # catalogSync, IndexedDB (localMediaDb), localTracksStorage, lrc
│   └── utils/                      # Обложки (CORS + доминантный цвет), LRC, форматы, storage
├── backend/                        # Go-сервис (serve + worker + admin CLI)
│   ├── cmd/                        # Cobra CLI (serve, worker, admin create)
│   ├── internal/packages/          # Домены: auth, users, catalog, library, lyrics, playback
│   ├── docs/openapi/               # swagger.yaml и swagger-admin-v1.yaml + codegen/*.yaml
│   ├── build/app/migrations/       # SQL-миграции PostgreSQL
│   └── gen/                        # Сгенерированные Go OpenAPI-интерфейсы
├── deploy/                         # web.Dockerfile и nginx.conf для Docker Compose
├── scripts/                        # Vite-плагин virtual:local-tracks
├── tests/                          # Юнит- и OpenAPI-контрактные E2E-тесты (node --test)
└── compose.yaml                    # Полный стек: postgres, valkey, migrate, api, worker, web
```

---

## Быстрый старт через Docker Compose

Самый простой способ поднять весь проект целиком — использовать **Docker + Compose v2**. На хосте не нужно устанавливать Go, Node.js, PostgreSQL, Valkey или FFmpeg:

### 1. Запуск стека

```sh
docker compose up -d --build
```

Если порт `8080` уже занят другим приложением:

```sh
STUDIO_PORT=8081 docker compose up -d --build
```

### 2. Создание первого администратора

Публичная регистрация (`POST /api/v1/auth/register`) создаёт только слушателя (`role: user`). На чистой базе один раз создайте первого администратора (пароль от 8 до 128 символов вводится интерактивно или через stdin):

```sh
docker compose exec api /app/femin admin create --email admin@example.com --username admin
```

### 3. Проверка полного цикла в интерфейсе

1. Откройте [Admin Studio](http://127.0.0.1:8080/admin) и войдите под созданным администратором.
2. В разделе **Artists** создайте артиста и загрузите аватар (`JPEG` / `PNG` / `WebP`).
3. В разделе **Albums → + New Album** создайте релиз, откройте студию (**Create & Open Studio**) и загрузите обложку альбома.
4. Добавьте треки через **+ Add Track** и загрузите аудио (`FLAC`, `MP3`, `WAV`, `M4A` до `512 MiB` — формат проверяется по сигнатуре байт).
5. Дождитесь статуса **READY** (воркер транскодирует аудио в фоне, студия автоматически опрашивает статус раз в ~3 сек). При необходимости откройте **Lyrics** и сохраните построчный или LRC-текст.
6. Нажмите **Publish Now** (или задайте дату отложенной публикации).
7. Перейдите в плеер на [`/`](http://127.0.0.1:8080/): релиз сразу появится на витрине, в поиске `/search`, на странице альбома `/album/:id` и будет воспроизводиться с перемоткой (`Range 206`) и записью в историю прослушиваний.

> Примечание: в опубликованный альбом нельзя добавлять новые черновики треков или удалять последний трек, а для замены аудио нужно сначала нажать **Unpublish Album**.

### Полезные команды Compose

```sh
docker compose ps                   # Статус контейнеров и healthcheck
docker compose logs -f api worker   # Логи HTTP API и FFmpeg-воркера
docker compose down                 # Остановить контейнеры (БД и медиа-тома сохраняются)
docker compose down -v              # Остановить и полностью удалить БД и загруженные файлы
```

---

## Мониторинг

После `docker compose up -d --build` откройте [Grafana](http://127.0.0.1:3000/). Источник Prometheus и пять дашбордов подключаются автоматически. На первый сбор нужно до минуты.

| Дашборд | Что посмотреть |
| --- | --- |
| [Обзор](http://127.0.0.1:3000/d/femin-overview) | Доступность API, воркера и зависимостей, ошибки, задержки, очередь, активные тревоги |
| [Аудитория](http://127.0.0.1:3000/d/femin-audience) | Регистрации, уникальные слушатели за 24 часа, 7 и 30 дней, DAU/MAU, время прослушивания, поиск и входы |
| [Каталог и аудио](http://127.0.0.1:3000/d/femin-catalog) | Статусы релизов, тексты, файлы, очередь и длительность обработки |
| [HTTP API](http://127.0.0.1:3000/d/femin-api) | Коды ответов, p50/p95/p99, медленные маршруты, Range-запросы и трафик |
| [Инфраструктура](http://127.0.0.1:3000/d/femin-system) | CPU и память Go-процессов, GC, пулы PostgreSQL, Valkey, сбор метрик |

### Как читать показатели

- Prometheus опрашивает API и воркер каждые 15 секунд. В метках HTTP используется шаблон маршрута из ServeMux. Длительность включает передачу ответа. В общих перцентилях исключены маршруты, заканчивающиеся на `stream`, `audio`, `cover` и `avatar`. Ошибки самого nginx и ресурсы дочернего FFmpeg в метрики Go не входят.
- Раз в минуту API выполняет [один запрос](backend/internal/debugserver/business.sql) на реплике с таймаутом 5 секунд. В локальном Compose реплика и основная БД совпадают. При росте истории следите за временем опроса `business`. Если запрос приближается к лимиту, стоит перейти на предварительную агрегацию.
- Слушатель — уникальный пользователь с записью в `listening_history` за интервал. Время берётся из переданного клиентом `ms_listened`, включая нулевые значения. Запросы к MP3 считаются отдельно. Локальные плейлисты, лайки и деморежим серверу недоступны.
- Окна 24 ч, 7 и 30 дней отсчитываются назад от каждой точки графика. Выбор периода в Grafana меняет видимый отрезок истории. Счётчики HTTP за период используют оценку `increase`. До появления запросов или завершённых задач графики задержек могут быть пустыми. При нулевом знаменателе доля не определена.
- [Цели опроса](http://127.0.0.1:9090/targets) и [семь правил тревог](http://127.0.0.1:9090/alerts) доступны в Prometheus. Пороги заданы в [alerts.yml](deploy/monitoring/alerts.yml). Внешняя доставка уведомлений не настроена.

### Настройка и проверка

Порты `GRAFANA_PORT` (3000) и `PROMETHEUS_PORT` (9090) привязаны к 127.0.0.1. Локальная Grafana разрешает анонимный просмотр. Для первого входа администратора используются `admin` и `GRAFANA_ADMIN_PASSWORD` (локально по умолчанию `admin`). Переменная задаёт пароль при создании базы Grafana. Перед публикацией отключите анонимный доступ, смените пароль и закройте доступ к Prometheus. Служебные порты API 8001 и воркера 8002 остаются внутри Docker-сети. История Prometheus ограничена 30 днями или 3 ГБ.

Редактируйте [генератор](deploy/monitoring/generate.py) и сохраняйте обновлённый JSON вместе с ним. Grafana перечитывает файлы автоматически. Для проверки запущенного стека достаточно Python 3.

```sh
python3 deploy/monitoring/generate.py
python3 deploy/monitoring/check.py
docker compose exec prometheus promtool check config /etc/prometheus/prometheus.yml
```

---

## Гайд по разработке (Dev-режим)

### Вариант A: Vite dev-сервер поверх запущенного Compose

Удобен при доработке UI, когда БД, API и воркер работают в Docker, а фронтенд крутится с HMR:

```sh
npm ci
FEMIN_API_TARGET=http://127.0.0.1:8080 npm run dev
```

### Вариант B: Отдельный запуск Go API + Worker без веб-контейнера

Подробные инструкции для Go описаны в [`backend/README.md`](backend/README.md). Базовый цикл:

```sh
# Терминал 1 — БД и Valkey + старт API (:8000)
cd backend
make up
cp build/local/template.env build/local/.env   # один раз
make run

# Терминал 2 — фоновый аудио-воркер (нужен ffmpeg с libmp3lame в PATH)
cd backend
make worker

# Создание первого администратора (один раз)
cd backend
make admin-create EMAIL=admin@example.com USERNAME=admin

# Терминал 3 — фронтенд с автопроксированием на localhost:8000
npm ci
npm run dev
```

### Вариант C: Автономный Demo-режим (без бэкенда)

Используется для разработки UI без запущенного Go-сервера и при сборке на GitHub Pages:

```sh
VITE_USE_MOCK_API=true npm run dev
```

Тестовые медиафайлы можно складывать в `public/temp` — плагин [`vite-plugin-local-tracks.mjs`](scripts/vite-plugin-local-tracks.mjs) автоматически подхватывает их в Demo-каталог (`virtual:local-tracks`).

### Доступные npm-скрипты

| Команда | Назначение |
| :--- | :--- |
| `npm run dev` | Запуск Vite dev-сервера (Live API по умолчанию, прокси `/api/v1` и `/admin/v1` на `FEMIN_API_TARGET`) |
| `npm run build` | Продакшен-сборка в `dist/` |
| `npm run preview` | Локальный предпросмотр собранного `dist/` |
| `npm run lint` | Проверка ESLint (`src/`, `tests/`, `scripts/`, `public/sw.js`) |
| `npm test` | Запуск всех тестов `node --test tests/*.test.mjs` |
| `npm run test:all` | Последовательный прогон `lint` + `build` + `test` |
| `npm run deploy` | Сборка и публикация `dist/` в ветку `gh-pages` |

---

## Переменные окружения

### Фронтенд и сборка

| Переменная | По умолчанию | Описание |
| :--- | :--- | :--- |
| `FEMIN_API_TARGET` | `http://127.0.0.1:8000` | Адрес бэкенда для proxy в `vite dev` и `vite preview` |
| `VITE_USE_MOCK_API` | `false` (dev) / `true` (prod build) | Принудительное включение Demo-режима с моками |
| `VITE_USE_MOCK_ADMIN` | — | Legacy-алиас для `VITE_USE_MOCK_API` (в [`deploy/web.Dockerfile`](deploy/web.Dockerfile) задан `false`) |
| `VITE_API_ORIGIN` | `""` (relative same-origin) | Базовый URL API, если запросы идут напрямую на другой origin |
| `VITE_BASE` | `/` (dev) / `/femin-xd-lol/` (build) | Базовый префикс маршрутизации при сборке (`/` в Docker) |
| `VITE_OUT_DIR` | `dist` | Папка вывода Vite-сборки |
| `STUDIO_PORT` | `8080` | Внешний порт `nginx` в `compose.yaml` (биндится на `127.0.0.1`) |

### Ключевые переменные Go-бэкенда (`FEMIN_*`)

Полный список описан в [`backend/internal/config/config.go`](backend/internal/config/config.go):

| Переменная | По умолчанию | Описание |
| :--- | :--- | :--- |
| `FEMIN_DB_MASTER_DSN` / `FEMIN_DB_REPLICA_DSN` | *(required)* | DSN подключения к PostgreSQL (master/replica) |
| `FEMIN_VALKEY_ADDRESS` | *(required)* | Адрес Valkey для сессий и rate limiter |
| `FEMIN_HTTP_SERVER_PORT` | `8000` | Порт HTTP-сервера API |
| `FEMIN_HTTP_SERVER_CLIENT_IP_HEADER` | `""` | Заголовок реального IP от доверенного прокси (`X-Real-IP` в Compose) |
| `FEMIN_SESSION_COOKIE_SECURE` | `true` | Флаг `Secure` на cookie `femin_session` (`false` только для локального HTTP) |
| `FEMIN_SESSION_TTL` | `2160h` | Время жизни cookie-сессии (90 дней) |
| `FEMIN_AUDIO_DIR` / `FEMIN_IMAGE_DIR` | `data/audio`, `data/images` | Общие директории хранения файлов для `api` и `worker` |
| `FEMIN_AUDIO_MAX_BYTES` / `FEMIN_IMAGE_MAX_BYTES` | `536870912` / `16777216` | Лимиты загружаемого аудио (512 MiB) и изображений (16 MiB) |

---

## Тестирование, линтер и кодогенерация

### Фронтенд и E2E-проверка контракта

```sh
# Полная проверка перед коммитом (ESLint + Vite Build + 34 теста)
npm run test:all

# Строгий прогон линтера с нулём предупреждений
npx eslint . --max-warnings=0
```

Набор тестов в [`tests/`](tests) запускается через встроенный `node:test`:
- [`frontBackContract.test.mjs`](tests/frontBackContract.test.mjs) — поднимает реальный HTTP-сервер с cookie-сессиями (`femin_session`), Range-стримингом и проверяет весь контракт `Auth -> Admin Studio -> Worker -> Public Catalog -> Plays/History -> Unpublish (404)` + `catalogSync`, `PlayReporter`, magic-byte MIME и изоляцию ключей `localStorage`.
- [`playerCore.test.mjs`](tests/playerCore.test.mjs) — очередь воспроизведения (`shuffle`/`repeat`/`manual`-слоты), парсинг и сериализация LRC, LRU-кэш обложек/URL и восстановление сессии плеера.
- [`localTracks.test.mjs`](tests/localTracks.test.mjs) — сканер локальных аудиофайлов, ID3v2/FLAC/MP4/WAV теги, cp1251-декодирование и расчёт длительности.

### Бэкенд (в директории `backend/`, требует Go 1.26+ и Docker)

```sh
cd backend
make test            # Поднимает тестовые Postgres/Valkey и запускает go test -tags=tests --race ./...
make down-test       # Останавливает тестовые контейнеры
make lint            # golangci-lint run ./...
make gen             # Перегенерация OpenAPI серверного кода в backend/gen/
make gen-mocks       # Перегенерация моков в backend/tests/mocks/
```

---

## Прод-развёртывание (Same-Origin)

Текущая сборка готова к хостингу по схеме **единого домена (`same-origin`)** за обратным прокси (Nginx / Caddy / Docker Compose):

1. **TLS и куки**: при работе по HTTPS обязательно включите `FEMIN_SESSION_COOKIE_SECURE="true"` (дефолт в конфиге Go, в [`compose.yaml`](compose.yaml#L10) переопределён на `"false"` только для локального теста по HTTP).
2. **Same-Origin**: в бэкенде намеренно не настроен CORS, а кука выставляется с `SameSite=Lax`. Раздавайте фронт и проксируйте `/api/v1/*`, `/admin/v1/*` с одного домена (для загрузок аудио в Nginx включены `client_max_body_size 512m` и `proxy_request_buffering off`).
3. **Trusted Proxy IP**: внешний TLS-прокси на сервере должен выставлять честный `X-Real-IP` клиента перед передачей трафика в контейнер `web`, чтобы rate-limiting логинов/регистраций считался отдельно по каждому пользователю.
4. **Безопасность и хранилище**: замените дефолтные креды PostgreSQL в `compose.yaml`, подключите резервное копирование томов `database` и `media`, а после старта создайте первого админа через `/app/femin admin create`.

---

## Дорожная карта

Дальнейшие этапы зафиксированы в [`backend/PLAN.md`](backend/PLAN.md):

- [ ] **Серверная медиатека (`library`)**: лайки треков/альбомов, подписки на артистов и списки `/api/v1/me/liked/*`, `/api/v1/me/following/artists`.
- [ ] **Серверные плейлисты (`playlists`)**: CRUD плейлистов пользователя, синхронизация позиций и обложек с бэкендом.
- [ ] **Обработка аудио (v2)**: сохранение lossless/high-bitrate без лишнего перекодирования, LUFS-нормализация, несколько битрейтов стриминга, генерация waveform и BPM.
- [ ] **Эксплуатация**: мониторинг очереди воркера, алерты и очистка осиротевших медиафайлов после прерванных загрузок.
