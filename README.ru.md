# <img src="web/assets/mark.svg" width="32" height="32" alt=""> Corona

Чаты, файлы, события и звонки для небольшой группы на вашем сервере. Вход через браузер или приложение для Mac, iPhone, iPad и Android.

**[Скачать](https://github.com/pstpn/corona-ecosystem/releases/latest)** · [Руководство](https://pstpn.github.io/corona-ecosystem/#ru/start) · [Установка](docs/ru/Server.md) · [Схемы](https://pstpn.github.io/corona-ecosystem/#ru/trace/message) · [API](https://pstpn.github.io/corona-ecosystem/#ru/api/sendMessage) · [English](README.md)

![Группа фотографов в Corona с каналами, встречами и файлами](docs/screens/spaces.ru.jpg)

## Попробовать на компьютере

Скачайте архив для своей системы, распакуйте и выполните команду. Временная группа фотографов удалится после штатного завершения программы.

```sh
./corona -demo -open
```

В PowerShell на Windows выполните `.\corona.exe -demo -open`. Для постоянной группы запустите программу без `-demo`.

## Пригласить друзей

Для доступа из разных сетей направьте домен на свой сервер. В корне репозитория замените адрес из примера и запустите сервисы.

```sh
export CORONA_DOMAIN=chat.example.org
docker compose up -d --build --wait
docker compose logs corona
```

Откройте адрес по HTTPS. Создайте первый аккаунт с помощью кода из журнала. Не публикуйте код. Нажмите **Пригласить** в группе. Ссылка действует семь дней и только один раз. Новым участникам доступна история группы.

## Возможности

| Задача | Раздел |
| --- | --- |
| Поделиться файлом или создать событие из сообщения | [Чат и диск](docs/ru/Start.md) |
| Собрать до шести участников и показать экран | [Звонки и TURN](docs/ru/Calls.md) |
| Найти сообщение, событие или файл через ⌘ K или Ctrl K | [Поиск на Rust](docs/ru/Search.md) |
| Подключить календарь, GitHub или клиент MCP | [Интеграции](docs/ru/Integrations.md) |
| Скачать архив или перенести сервер | [Данные и приглашения](docs/ru/Sharing.md) |

Администратор сервера может читать сохранённые сообщения и вложения. Сквозного шифрования этих данных нет. Выбирайте доверенный сервер и изучите [заметки по безопасности](SECURITY.md).

## Сборка и тесты

Go 1.26 собирает сервер со встроенным веб-клиентом, поиском и справкой. Откройте `/docs` на сервере или [скачайте автономное руководство](https://github.com/pstpn/corona-ecosystem/releases/latest/download/Corona-Guide.html).

```sh
go build -trimpath -o corona .
go test ./...
```

[macOS](docs/Build.md) · [iOS](ios/README.md) · [Android](android/README.md) · [Архитектура](docs/ru/Architecture.md) · [OpenAPI](manual/openapi.json) · [Проверки](docs/ru/Checks.md) · [Что нового](docs/ru/Release.md)

[Участие в проекте](CONTRIBUTING.md) · [Apache-2.0](LICENSE) · [Сторонние лицензии](docs/NOTICE.txt)
