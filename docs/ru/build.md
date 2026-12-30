# Сборка Corona

Если нужна готовая программа, перейдите к [установке](install.md). Для сборки сервера понадобится Go 1.26 или новее. Выполните команды в корне репозитория.

```sh
mkdir -p build
go build -trimpath -o build/corona .
./build/corona -demo -demo-lang ru -open
```

Директива `//go:embed` указывает компилятору, какие файлы включить в программу. В [main.go](../../main.go) перечислены веб-приложение и схема базы данных, в [manual.go](../../manual.go) — руководство и описание API, в [search.go](../../search.go) — готовый поисковый модуль на Rust. Сервер отдаёт эти файлы из памяти. Данные группы он хранит отдельно, в папке, указанной через `-data`.

## Где менять код

Рассмотрим отправку сообщения. [Чат в браузере](../../web/src/chat.js) отправляет запрос. Сервер выбирает [обработчик](../../main.go), [проверяет доступ](../../http.go) и [сохраняет сообщение](../../chat.go). Остальные клиенты получают уведомление через [поток событий](../../chat.go#L45).

| Что меняем | С чего начать |
| --- | --- |
| Сервер | [Команды и параметры](../../cli.go) · [Запуск и остановка](../../startup.go) · [SQLite](../../database.go) · [Схема базы](../../schema.sql) |
| Аккаунты | [Вход](../../auth.go) · [Код настройки](../../setup_code.go) · [Нагрузка на сервер](../../usage.go) |
| Веб-приложение | [Страница входа](../../web/index.html) · [Навигация](../../web/src/app.js) · [Приглашения](../../web/src/invite.js) · [Статистика сервера](../../web/src/usage.js) |
| iOS | [Сеанс](../../ios/Corona/Hub.swift) · [Переписка](../../ios/Corona/Chat.swift) · [Поле ввода и черновики](../../ios/Corona/MessageComposer.swift) |
| Android | [Навигация](../../android/app/src/main/java/org/pstpn/corona/Workspace.kt) · [История сообщений](../../android/app/src/main/java/org/pstpn/corona/ChatHistory.kt) · [Черновики](../../android/app/src/main/java/org/pstpn/corona/MessageDraft.kt) |
| Mac | [Окно и меню](../../mac/HostView.swift) · [Локальный сервер](../../mac/Host.swift) · [Проверки приложения](../../mac/HostVerification.swift) |
| Corona Desktop | [Запуск и сборка](../../desktop/readme.ru.md) · [Разрешения](../../desktop/main.cjs) |
| Уведомления | [Приглашения в звонок](../../ring.go) · [Доставка](../../notifications.go) · [Настройка](notifications.md) |
| Голос в текст | [Плеер](../../web/src/audio-player.js) · [Распознавание](../../web/speech/worker.js) · [iOS](../../ios/Corona/VoiceNote.swift) · [Android](../../android/app/src/main/java/org/pstpn/corona/VoiceNotes.kt) |
| Видео в сообщениях | [Браузер и Desktop](../../web/src/video-player.js) · [iOS](../../ios/Corona/MediaPreview.swift) · [Android](../../android/app/src/main/java/org/pstpn/corona/InlineVideo.kt) · [Предпросмотр на сервере](../../drive.go) |
| Звонки | [Установка соединения](../../calls.go) · [Звук и видео](../../web/src/rtc.js) · [Связь с мобильным приложением](../../mobile/entry.js) · [TURN](../../relay.go) |
| Поиск и интеграции | [Индекс на Rust](../../search/lib.rs) · [Ранжирование](../../search.go) · [Векторный поиск](../../vectors.go) · [MCP](../../mcp.go) |
| Сайт и справка | [Главная страница](../../site/index.html) · [Демонстрация](../../site/product.js) · [Список глав](../../internal/guide/render.go) · [Ссылки на разделы](../../manual/tools.js) |

Добавляйте главу сразу на двух языках. Порядок заголовков должен совпадать с порядком идентификаторов разделов. Проверить ссылки можно командой `node scripts/docs.mjs`.

## Когда нужно обновить файлы проекта

| Что изменилось | Что выполнить до сборки |
| --- | --- |
| Перевод в `locales/ru.json` | `node scripts/locales.mjs`, затем `node scripts/room.mjs` |
| Схема SQLite | `python3 scripts/schema.py` |
| Маршруты или описание API | `node scripts/api.mjs` |
| Экран звонка или общий перевод | `node scripts/room.mjs` |
| Схема архитектуры | `node scripts/architecture.mjs` |
| Фото для демонстрации | `node scripts/previews.mjs` с установленным `cwebp` |
| Значки | `node scripts/identity.mjs` с установленным `rsvg-convert` |
| Отрисовка кольца | `node scripts/guide-art.cjs` и `node scripts/artwork.cjs` с установленным Chromium |
| Поисковый модуль | `bash scripts/index.sh` с Rust 1.89.0 и целевой платформой `wasm32-unknown-unknown` |

После изменений в справке, веб-приложении или встроенных файлах заново соберите сервер. Rust нужен только для пересборки поискового модуля.

## Тесты

Установите Node.js 24 LTS. Команда `npm ci` возьмёт версии пакетов из файла `package-lock.json`. Тесты используют временные серверы и тестовые аккаунты.

```sh
npm ci --ignore-scripts
npm run lint
npm test
```

Для проверки интерфейса и звонков установите браузеры Playwright. Для проверки гонок данных в Go понадобится компилятор C.

```sh
npx playwright install chromium firefox webkit
RACE=1 npm run test:browsers
```

Чтобы [проверить обновление](../../tests/upgrade.cjs), укажите в `PREVIOUS_CORONA_BINARY` путь к программе предыдущей версии. Остальные проверки описаны в [правилах работы с кодом](../../CONTRIBUTING.md).

Тесты [аудиозаписей](../../tests/transcription.cjs) и [мобильных клиентов](../../tests/speech-bridge.cjs) не скачивают модели из интернета. Для проверки распознавания укажите в `CORONA_SPEECH_MODELS` папку с тремя сжатыми файлами из [списка моделей](../../web/speech/worker.js) и двумя синтетическими записями. В `sample-ru.wav` должны звучать слова «северного входа», в `sample-en.wav` — «train leaves tomorrow». Храните записи и пакет за пределами репозитория.

Для [проверки совместного просмотра](../../tests/shared-movie.cjs) втроём и вшестером подготовьте тестовый ролик без звука длиннее 24 секунд. Два показа экрана, камеры и микрофоны имитируются. Проверка идёт на одном компьютере.

```sh
CORONA_BINARY=build/corona FULL_CALL=1 ALL_CAMERAS=1 MOVING_SHARES=1 \
SHARE_SECONDS=75 WATCH_MOVIE_FIXTURE=/путь/к/ролику.mp4 node tests/calls.cjs
```

## Сайт и автономная справка

Для сборки сайта нужны Go и Node.js. [Генератор руководства](../../internal/guide/render.go) читает главы и иллюстрации из текущей папки проекта. Сервер использует тот же генератор для страницы `/docs`.

```sh
node scripts/kit.mjs dist
node scripts/site.mjs dist/offline
npm run site
```

Первая команда сохраняет руководство и описание API в `dist/corona-guide.html` и `dist/openapi.json`. Файл `dist/offline/index.html` можно открыть с диска. Для публикации используйте только содержимое `dist/site/`. Если публикуете свою копию проекта, укажите её домен в `site/index.html` и в [настройках Pages](publishing.md#домен-и-https). Демогруппа работает в браузере без подключения к вашему серверу.

## Архивы с сервером

В системе с оболочкой POSIX, утилитой `zip` и Python 3.10 или новее выполните две команды. Первая создаёт шесть архивов, вторая проверяет содержимое каждого.

```sh
bash release/servers.sh dist
python3 release/packages.py dist
```

Контрольные суммы сохранятся в `dist/sha256sums.txt`. Если вы также собрали `dist/corona-mac.zip`, добавьте ко второй команде параметр `--mac`. Схема архитектуры входит в автономное руководство.

## Приложение для Mac

Установите Xcode. Убедитесь, что в папке `dist` ещё нет `Corona.app`.

```sh
bash release/mac-app.sh dist
codesign --verify --deep --strict dist/Corona.app
ditto -c -k --norsrc --keepParent dist/Corona.app dist/corona-mac.zip
```

По умолчанию скрипт собирает приложение для запуска на этом Mac. Если у вас есть сертификат Developer ID Application и профиль для `notarytool` в связке ключей, [отдельный скрипт](../../release/notarize-mac.sh) может подписать сборку для распространения и отправить её на проверку в Apple.

Инструкции для мобильных приложений находятся в разделах [iOS](../../ios/readme.md) и [Android](../../android/readme.md).
