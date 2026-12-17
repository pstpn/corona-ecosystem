# Установка Corona

Откройте приглашение в браузере. Скачивать сервер нужно только администратору. Чтобы Corona работала в Linux после выхода из SSH, [установите службу systemd](linux.md).

Чтобы убрать программу и сохранить переписку, следуйте [инструкции по удалению](uninstall.md).

## Войти в существующую группу

Откройте ссылку с адресом HTTPS от владельца группы. После [вступления](start.md) добавьте адрес сервера в закладки. На другом устройстве откройте тот же адрес и введите логин и пароль.

## Установить приложение на Mac

1. Скачайте [corona-mac.zip](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-mac.zip). Приложение работает на Mac с процессорами Apple и Intel под управлением macOS 14 или новее.
2. Распакуйте архив и перетащите **Corona** в папку **Программы**.
3. Запустите Corona. Чтобы подключиться к серверу группы, нажмите **Войти**. Чтобы создать группу на этом Mac, нажмите **Открыть Corona**.

При первом запуске macOS может сообщить, что не удалось проверить разработчика. В этом случае откройте приглашение в браузере или [соберите приложение из исходного кода](https://github.com/pstpn/corona-ecosystem/blob/main/docs/ru/build.md#приложение-для-mac). Подробнее о предупреждении читайте [на сайте Apple](https://support.apple.com/ru-ru/102445).

Данные групп, созданных на этом Mac, хранятся в папке `~/Library/Application Support/Corona/Server`. Сохраните её при обновлении приложения.

## Открыть Corona на телефоне или планшете

Перейдите по ссылке в Safari или Chrome. Через меню браузера можно добавить значок Corona на главный экран. Для звонков разрешите доступ к микрофону и камере, когда браузер попросит.

На Android 8 и новее скачайте [corona-android.apk](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-android.apk) и откройте файл на телефоне. На iPhone и iPad используйте Safari или [соберите приложение в Xcode](https://github.com/pstpn/corona-ecosystem/tree/main/ios).

## Запустить сервер из архива

Выберите систему и процессор компьютера, на котором будет работать сервер. Для большинства компьютеров с процессорами Intel и AMD подходит x86-64, для Mac с чипом Apple и других устройств на Arm — ARM64.

| Система | x86-64 | ARM64 |
| --- | --- | --- |
| Windows | [Windows x64](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-windows-amd64.zip) | [Windows Arm](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-windows-arm64.zip) |
| macOS | [Intel](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-darwin-amd64.zip) | [Чип Apple](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-darwin-arm64.zip) |
| Linux | [Linux x64](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-linux-amd64.zip) | [Linux Arm](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-linux-arm64.zip) |

Распакуйте архив в папку, куда у вас есть доступ на запись. В Windows дважды щёлкните по файлу `start.bat`. В Linux и macOS откройте терминал в этой папке и выполните команду.

```sh
./start.sh
```

Если браузер не открылся, перейдите на [127.0.0.1:7474](http://127.0.0.1:7474). Чтобы остановить сервер, нажмите **Ctrl+C** в терминале. При следующем запуске откроется та же группа.

Сервер сохраняет переписку и файлы в папке `runtime/` рядом с программой. В таком режиме войти в группу можно только с этого компьютера. Чтобы подключаться через интернет, [настройте сервер с HTTPS](server.md).

## Проверить архив

Скачайте [sha256sums.txt](https://github.com/pstpn/corona-ecosystem/releases/latest/download/sha256sums.txt) из того же выпуска. Сравните контрольную сумму напротив имени архива с результатом команды. Если вы выбрали другой архив, подставьте его имя.

В macOS или Linux откройте терминал.

```sh
shasum -a 256 corona-mac.zip
```

В Windows откройте PowerShell.

```ps1
Get-FileHash .\corona-windows-amd64.zip -Algorithm SHA256
```
