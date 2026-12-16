# <img src="web/assets/mark.svg" width="32" height="32" alt=""> Corona

Corona объединяет переписку, файлы, встречи и звонки небольшой группы на вашем сервере. Можно пользоваться браузером или приложением для Mac, iPhone, iPad и Android.

[Обзор](https://pstpn.github.io/corona-ecosystem/#tour/ru/chat) · **[Скачать](https://github.com/pstpn/corona-ecosystem/releases/latest)** · [Руководство](https://pstpn.github.io/corona-ecosystem/#ru/start) · [Установка](docs/ru/Server.md) · [Схемы](https://pstpn.github.io/corona-ecosystem/#ru/trace/message) · [API](https://pstpn.github.io/corona-ecosystem/#ru/api/sendMessage) · [English](README.md)

![Группа фотографов в Corona с каналами, встречами и файлами](docs/screens/spaces.ru.jpg)

## Попробовать на компьютере

Распакуйте архив с сервером и откройте терминал в папке с программой. Команда ниже запустит демоверсию с группой фотографов. Когда вы остановите сервер, изменения исчезнут.

```sh
./corona -demo -demo-lang ru -open
```

В PowerShell на Windows выполните `.\corona.exe -demo -demo-lang ru -open`. Для постоянной группы выполните `.\corona.exe -open` в Windows или `./corona -open` в macOS и Linux.

## Пригласить друзей

Для доступа из разных сетей направьте домен на свой сервер. В корне репозитория замените адрес из примера и запустите сервисы.

```sh
export CORONA_DOMAIN=chat.example.org
docker compose up -d --build --wait
docker compose logs corona
```

Откройте адрес по HTTPS. Создайте первый аккаунт с помощью кода из журнала. Не публикуйте код. Нажмите **Пригласить** в группе. Ссылка действует семь дней и только один раз. Новым участникам доступна история группы.

## Разделы приложения

| Раздел | Что в нём можно сделать |
| --- | --- |
| [Группы](docs/ru/Spaces.md) | Пригласить друзей, посмотреть участников и начать личную переписку |
| [Чат](docs/ru/Chat.md) | Ответить на сообщение, поставить реакцию или создать встречу из переписки |
| [Диск](docs/ru/Drive.md) | Загрузить, просмотреть и скачать файлы группы |
| [События](docs/ru/Events.md) | Договориться о встрече и добавить её в календарь |
| [Звонки](docs/ru/Calls.md) | Созвониться с группой до шести человек и показать экран |

Из [поиска](docs/ru/Search.md) можно сразу перейти к нужному сообщению, файлу или встрече. В настройках [аккаунта](docs/ru/Account.md) меняются язык и уведомления. Владелец группы может [подключить календарь, GitHub и MCP](docs/ru/Integrations.md).

Администратор сервера может читать сохранённые сообщения и вложения. Сквозного шифрования этих данных нет. Выбирайте доверенный сервер и изучите [заметки по безопасности](SECURITY.md).

## Сборка и тесты

Go 1.26 собирает сервер со встроенным веб-клиентом, поиском и справкой. Откройте `/docs` на сервере или [скачайте автономное руководство](https://github.com/pstpn/corona-ecosystem/releases/latest/download/Corona-Guide.html).

```sh
go build -trimpath -o corona .
go test ./...
```

[macOS](docs/Build.md) · [iOS](ios/README.md) · [Android](android/README.md) · [Архитектура](docs/ru/Architecture.md) · [OpenAPI](manual/openapi.json) · [Методика замеров](bench/README.md) · [Проверки](docs/ru/Checks.md) · [Что нового](docs/ru/Release.md)

[Участие в проекте](CONTRIBUTING.md) · [Apache-2.0](LICENSE) · [Сторонние лицензии](docs/NOTICE.txt)
