# femin backend

[Запуск вместе с Admin Studio](../README.md#локальная-admin-studio) · [План реализации](PLAN.md)

## Структура

```
main.go                          точка входа (cobra)
cmd/
  root.go                        корневая команда
  commands/serve.go              `femin serve`: собирает DI-контейнер, стартует серверы, graceful shutdown
  commands/worker.go             `femin worker` обрабатывает очередь аудио
  commands/admin.go              `femin admin create`: создаёт администратора
internal/
  config/                        конфиг из env (префикс FEMIN_)
  di/                            базовые провайдеры: config, logger, shutdown
  db/                            pgxpool master/replica
  valkey/                        клиент Valkey
  debugserver/                   /alive, /ready
  httpserver/                    HTTP-сервер + фасад, собирающий роуты всех пакетов
  entities/                      структуры таблиц БД (db-теги, имена колонок)
  packages/
    common/
      interfaces/                RepoHandler — транзакции без знания о pgx
      repositories/              реализация RepoHandler на pgx
      time_provider/             реализация TimeProvider
      uuid_provider/             реализация UUIDProvider
      requestctx/                сессия и IP клиента в контексте запроса
    users/                       пользователи и роли, тот же набор слоёв + password_hasher (argon2id), admin_handlers
    auth/                        вход, сессии в Valkey (sessions), лимит попыток (rate_limiter), middleware
    catalog/                     артисты, альбомы, треки; admin_handlers для админки
    library/                     каталог плеера, поиск и признаки лайков и подписок
    lyrics/                      админские операции с текстами и чтение в плеере
    playback/                    стриминг и история прослушиваний
    example/                     доменный пакет (заглушка, переименовать под себя)
      example.go                 Provide/Invoke — wiring пакета в DI
      http_handlers/             транспорт: HTTP <-> usecases.*In/*Out
      usecases/                  бизнес-логика; объявляет интерфейсы Repo, TimeProvider, UUIDProvider
      repo/                      реализация Repo на pgx + sqlbuilder, entities -> models
      dto/                       Query/Command/Result — контракт usecases <-> repo
      models/                    доменные модели (приватные поля + геттеры/сеттеры)
      view_models/               то, что usecase отдаёт наружу
pkg/                             переиспользуемые утилиты без доменной логики
gen/                             код из OpenAPI (make gen), руками не менять
tests/
  mocks/                         моки из интерфейсов (make gen-mocks), руками не менять
  stubs/                         RepoHandler без транзакций для unit-тестов
docs/openapi/
  swagger.yaml                   контракт плеера (/api/v1)
  swagger-admin-v1.yaml          контракт админки (/admin/v1), нужна роль admin
  codegen/                       настройки генерации, включённые теги
build/
  app/Dockerfile
  app/migrations/                golang-migrate
  local/                         docker-compose с postgres, template.env
```

Зависимости идут только внутрь: `http_handlers -> usecases <- repo`.
Usecases не импортируют ни pgx, ни net/http.

## Запуск

```bash
make up
cp build/local/template.env build/local/.env
make run
```

```bash
curl -X POST localhost:8000/api/v1/items -d '{"title":"xd","description":"lol"}'
curl localhost:8000/api/v1/items/<id>
curl localhost:8001/ready
```

## Первый администратор

Без него в админку некому войти. Пароль спрашивается в терминале или читается из stdin, флага для него нет намеренно.

```bash
make admin-create EMAIL=admin@example.com USERNAME=admin
```

Следующих администраторов добавляют из админки: `AdminCreateUser` и `AdminSetUserRole` в `docs/openapi/swagger-admin-v1.yaml`.

## Авторизация

Сессия это случайный токен в HttpOnly cookie `femin_session`, в Valkey лежит его sha256 и `user_id`. Живёт 90 дней (`FEMIN_SESSION_TTL`), срок не продлевается.

Все маршруты закрыты по умолчанию. Публичны только те, что перечислены в `publicRoutes` в `internal/httpserver/handlers.go`. Роль администратора проверяется по Postgres на каждый запрос, поэтому снятие роли действует сразу.

За reverse proxy задай `FEMIN_HTTP_SERVER_CLIENT_IP_HEADER`, иначе лимит по IP будет один на всех. Только если прокси сам перезаписывает этот заголовок.

## Загрузка аудио

Запусти `make run` и `make worker` в отдельных терминалах. Для воркера и интеграционных тестов нужен `ffmpeg` с libmp3lame в PATH. В Docker-образе он устанавливается при сборке. При раздельном запуске контейнеров подключи общий постоянный том в `FEMIN_AUDIO_DIR` (по умолчанию `data/audio` относительно рабочего каталога). Оба процесса должны иметь права на запись.

После создания карточки трека отправь файл с администраторской сессией.

```bash
curl -b cookies.txt -X PUT -H 'Content-Type: audio/flac' --data-binary @song.flac \
  "http://localhost:8000/admin/v1/tracks/$TRACK_ID/audio"
curl -b cookies.txt "http://localhost:8000/admin/v1/tracks/$TRACK_ID"
curl -b cookies.txt -X POST "http://localhost:8000/admin/v1/tracks/$TRACK_ID/reprocess"
```

Принимаются FLAC, WAV, MP3 и M4A. Лимит `FEMIN_AUDIO_MAX_BYTES` по умолчанию 512 МиБ. Сервер проверяет сигнатуру, сохраняет исходник на диске и в одной транзакции записывает метаданные в `track_files`, ставит задачу в `jobs` и переводит трек в `processing`. Ответ 202 означает, что задача поставлена в очередь.

Воркер декодирует исходник, сохраняет MP3 192 кбит/с и длительность. Результат виден в GET по статусу `ready` или `failed`. Повторная обработка сохраняет исходник. Загрузка и переобработка запрещены во время обработки и после назначения даты публикации. После аварийной остановки воркера задача снова доступна через 16 минут с момента захвата.

## Изображения и публикация

Сервер принимает JPEG, PNG и WebP. Укажи соответствующий `Content-Type` и отправь файл в теле PUT. По умолчанию `FEMIN_IMAGE_MAX_BYTES` ограничивает размер 16 МиБ. До декодирования проверяется лимит 25 млн пикселей. Сервер вырезает квадрат по центру, заменяет прозрачный фон белым и сохраняет три JPEG размером 96, 300 и 640 px в `FEMIN_IMAGE_DIR` (по умолчанию `data/images`). Для нескольких экземпляров сервера нужен общий каталог.

```bash
curl -b cookies.txt -X PUT -H 'Content-Type: image/png' --data-binary @avatar.png \
  "http://localhost:8000/admin/v1/artists/$ARTIST_ID/avatar"
curl -b cookies.txt -X PUT -H 'Content-Type: image/jpeg' --data-binary @cover.jpg \
  "http://localhost:8000/admin/v1/albums/$ALBUM_ID/cover"
curl -b cookies.txt -X POST "http://localhost:8000/admin/v1/albums/$ALBUM_ID/publish"
```

Для публикации нужны обложка и хотя бы один трек. Все треки альбома должны быть в статусе `ready`. Для отложенного релиза передай `published_at` в JSON. Клиент использует ссылки на миниатюры из ответа API. Они требуют сессии и доступны по прямому URL до замены изображения.

## Каталог и воспроизведение

Каталог доступен после входа. В нём видны опубликованные альбомы и готовые треки. Артист появляется с первым доступным релизом или треком, в котором он указан. В поиске сначала идут точные совпадения, затем совпадения по началу названия и другие вхождения.

```bash
curl -b cookies.txt -G --data-urlencode 'q=музыка' http://localhost:8000/api/v1/search
curl -b cookies.txt "http://localhost:8000/api/v1/albums/$ALBUM_ID"
curl -b cookies.txt -r 0-1023 -D - -o /dev/null "http://localhost:8000/api/v1/tracks/$TRACK_ID/stream"
curl -b cookies.txt -X POST -H 'Content-Type: application/json' -d '{"ms_listened":1000}' \
  "http://localhost:8000/api/v1/tracks/$TRACK_ID/plays"
curl -b cookies.txt 'http://localhost:8000/api/v1/me/history?limit=20'
```

Стрим отдаёт MP3 целиком (200) или запрошенные байты (206). Недоступный диапазон возвращает 416. История пополняется отдельным POST при завершении или переключении трека. Для следующей страницы истории и альбомов передавай полученный `next_cursor` как параметр `cursor`. Скрытые релизы в истории не выводятся.

Администратор добавляет или заменяет текст через PUT `/admin/v1/tracks/{track_id}/lyrics/{language}`. Обязательны `synced` и непустой список `lines`, у каждой строки — `start_ms` и `text`. Для обычного текста передай `synced=false` и нулевые времена начала. GET `/api/v1/tracks/{track_id}/lyrics?language=ru` возвращает текст без служебных полей. Без указания языка используется первый из `lyrics_languages`.

## Тесты

```bash
make test
```

Команда поднимает `build/local/docker-compose.test.yml` (нужен запущенный Docker) и запускает всё с `--race`. Тесты под тегом `tests`, поэтому обычный `go test ./...` их не видит, а в IDE тег надо включить в настройках сборки. Окружение остаётся работать, останавливает его `make down-test`.

- **`internal/httpserver`:** suite на настоящих Postgres и Valkey, запросы идут через весь роутер. Один файл на хендлер: `auth_login_test.go`, `admin_user_list_test.go` и так далее.
- **`usecases`, `middleware`:** тест лежит рядом с кодом, зависимости заменены моками.
- **Моки:** `tests/mocks` генерируется из интерфейсов командой `make gen-mocks`, руками не правится. Изменил интерфейс, запусти её снова.

База для тестов своя и живёт в памяти, потому что suite чистит таблицы перед каждым подтестом и удаляет схему в конце.

## Контракт и генерация

`make gen` пересобирает `gen/` из `docs/openapi`. Новый тег подключается в `docs/openapi/codegen/*.yaml`, его методы становятся обязательными: хендлеры встраиваются в `publicHandlers` или `adminHandlers` в `internal/httpserver/handlers.go`.

В админке подключены все теги. В API плеера доступны `auth`, `catalog` и `playback`. Теги `library` и `playlists` запланированы на следующие этапы.

## Новый домен

Имена типов в DI должны быть уникальны на весь проект: `samber/do` различает сервисы по короткому имени без пакета, поэтому `usecases.ExampleUsecases`, а не `usecases.Usecases`. Конфликт ловит `TestProvideServeHasNoDuplicateServices`.

1. Скопировать `internal/packages/example` в `internal/packages/<name>`.
2. Добавить entity в `internal/entities` и миграцию в `build/app/migrations`.
3. Вызвать `<name>.Provide(container)` в `cmd/commands/serve.go`.
4. Зарегистрировать роуты в `internal/httpserver/handlers.go`.
