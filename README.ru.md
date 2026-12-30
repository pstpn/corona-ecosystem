# <picture><source media="(prefers-color-scheme: dark)" srcset="web/assets/mark.svg"><img src="web/assets/mark-light.svg" width="32" height="32" alt=""></picture> Corona

Чат, общие файлы, встречи и звонки на вашем сервере. Corona бесплатна, исходный код открыт. На одном сервере можно создать несколько групп. У каждой будет свой состав участников и своя история переписки.

**[Попробовать в браузере](https://ecorona.space/#tour/ru/chat)** · [Скачать](https://github.com/pstpn/corona-ecosystem/releases/latest) · [Руководство](https://ecorona.space/ru/docs/#ru/start) · [English](README.md)

![Группа фотоклуба с каналами, ближайшими встречами и общими файлами](docs/screens/spaces.ru.jpg)

## С чего начать

| Задача | Как это сделать |
| --- | --- |
| Вступить в группу | [Откройте приглашение в браузере](docs/ru/start.md#вступить-по-приглашению). Свой сервер не нужен. |
| Установить Corona на Mac | [Скачайте архив](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-mac.zip), распакуйте его и перенесите Corona в папку «Программы». [Требования к Mac](docs/ru/install.md#установить-приложение-на-mac) |
| Запустить Corona Desktop | [Скачайте приложение для macOS, Windows или Linux](docs/ru/install.md#установить-corona-desktop). Подключитесь к серверу или создайте группу на компьютере. [Сборка из исходников](desktop/readme.ru.md) |
| Войти с телефона | [Откройте ссылку на группу](docs/ru/install.md#открыть-corona-на-телефоне-или-планшете) в Safari или Chrome. [Скачать APK для Android](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-android.apk) · [Собрать для iOS](ios/readme.md) |
| Проверить сервер в Linux | [Подключитесь по SSH](docs/ru/server.md#закрытый-тест-через-ssh). Достаточно готовой программы из архива. |
| Оставить Corona работать после выхода из SSH | [Установите службу в Linux](docs/ru/linux.md). Настройте доступ [по домену](docs/ru/linux.md#https-для-домена), [по IP](docs/ru/linux.md#https-для-публичного-ip) или [только по SSH](docs/ru/linux.md#служба-с-доступом-по-ssh). |
| Запустить в Docker | [Настройте Docker Compose с HTTPS](docs/ru/server.md#docker-compose-и-https). |

[Резервная копия](docs/ru/sharing.md#резервная-копия-сервера) · [Удаление Corona](docs/ru/uninstall.md)

## Попробовать на компьютере

[Выберите архив с сервером](docs/ru/install.md#запустить-сервер-из-архива) для Windows, Linux или macOS. Распакуйте его, откройте терминал в папке с программой и выполните команду.

```sh
./corona -demo -demo-lang ru -open
```

В Windows выполните `.\corona.exe -demo -demo-lang ru -open` в PowerShell. В браузере нажмите **Открыть демо**. Когда вы остановите сервер сочетанием клавиш **Ctrl+C**, демогруппа и изменения в ней исчезнут.

Чтобы продолжить работу на этом компьютере с сохранением данных, запустите `./start.sh` или `start.bat`. Переписка и файлы сохранятся в папке `runtime/`. Для доступа через интернет [настройте HTTPS](docs/ru/server.md).

## Что есть в группе

[Запишите голосовое](docs/ru/chat.md#как-записать-голосовое) и прослушайте его перед отправкой. Нажмите на облачко у аудио или видео, чтобы [прочитать расшифровку](docs/ru/chat.md#как-прочитать-речь-из-аудио-или-видео). После загрузки языкового пакета речь распознаётся на вашем устройстве. [Как выглядит плеер в чате](docs/screens/chat.ru.jpg).

Прикрепите файл в [чате](docs/ru/chat.md), и он появится на [диске](docs/ru/drive.md). Из сообщения можно создать [встречу](docs/ru/events.md), а в канале — начать [звонок](docs/ru/calls.md) на шесть человек. Несколько участников могут показывать свои экраны одновременно и видеть друг друга. [Поиск](docs/ru/search.md) откроет найденное сообщение прямо в переписке.

Можно позвонить лично или пригласить участника в разговор. Остальные увидят звонок в канале без звукового сигнала. Для телефонов и браузеров можно [настроить push-уведомления](docs/ru/notifications.md).

В звонке нажмите **Вместе**, чтобы [посмотреть видео](docs/ru/calls.md#смотреть-вместе) или [сравнить два варианта](docs/ru/calls.md#выбрать-вместе). Фильм можно показать с одного устройства без загрузки на Диск. Для телевизора и сервисов со своим плеером есть общий таймер.

Приглашения выдаёт [владелец группы](docs/ru/spaces.md). Новым участникам доступна история переписки. Администратор сервера может читать сохранённые сообщения и открывать файлы. Учитывайте это при выборе [сервера](docs/ru/server.md).

## Сборка из исходного кода

Понадобится Go 1.26 или новее. При сборке Go включит в программу файлы веб-приложения, руководство и поисковый модуль. Выполните команды в корне репозитория.

```sh
mkdir -p build
go build -trimpath -o build/corona .
go test ./...
```

[Где менять код](docs/ru/build.md#где-менять-код) · [Архитектура](docs/ru/architecture.md) · [Примеры API](https://ecorona.space/#ru/api/sendMessage) · [Интеграции](docs/ru/integrations.md) · [Сборка и тесты](docs/ru/build.md) · [Участие в проекте](CONTRIBUTING.md) · [Публикация](docs/ru/publishing.md)

[Что нового](docs/ru/release.md) · [Справка для чтения без интернета](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-guide.html) · [Apache-2.0](LICENSE) · [Сторонние лицензии](docs/notice.txt)
