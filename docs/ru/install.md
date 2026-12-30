# Установка Corona

Ссылку из приглашения можно открыть в браузере. Если вы создаёте группу, выберите, где будет работать сервер.

[Удалить Corona и сохранить данные](uninstall.md)

## Войти в существующую группу

1. Откройте ссылку с HTTPS из приглашения владельца группы.
2. **Впервые на сервере?** [Вступите в группу](start.md). **Уже есть аккаунт?** Введите логин и пароль.
3. Сохраните адрес сервера в закладках. Приглашение действует один раз.

## Установить Corona Desktop

1. Выберите процессор. Для Intel и AMD подойдёт **x86-64**, для чипов Apple и компьютеров с процессором Arm — **ARM64**.

| Система | x86-64 | ARM64 |
| --- | --- | --- |
| macOS | [Intel](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-desktop-darwin-amd64.zip) | [Чип Apple](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-desktop-darwin-arm64.zip) |
| Windows | [Intel / AMD](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-desktop-windows-amd64.zip) | [Windows на Arm](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-desktop-windows-arm64.zip) |
| Linux | [Intel / AMD](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-desktop-linux-amd64.tar.gz) | [Linux на Arm](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-desktop-linux-arm64.tar.gz) |

2. Распакуйте архив. На Mac перенесите **Corona Desktop** в «Программы». На Windows и Linux сохраните всю папку и запустите в ней **Corona Desktop.exe** или `./corona-desktop`.
3. Вставьте приглашение или адрес сервера. Чтобы осмотреться, нажмите **Попробовать демоверсию**. Чтобы сохранить группу на компьютере, нажмите **Открыть локальную группу**.

У версии для Mac локальная подпись без нотариального заверения Apple. Версия для Windows без подписи издателя. Если система блокирует запуск, откройте приглашение в браузере.

## Установить приложение на Mac

Приложение **Corona** позволяет управлять сервером из строки меню Mac. Если здесь уже есть группа, при обновлении сохраните её папку с данными.

1. Скачайте [corona-mac.zip](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-mac.zip). Приложение работает на Mac с процессорами Apple и Intel под управлением macOS 14 или новее.
2. Распакуйте архив и перетащите **Corona** в папку **Программы**.
3. Запустите Corona. Чтобы подключиться к серверу группы, нажмите **Войти**. Чтобы создать группу на этом Mac, нажмите **Открыть Corona**.

При первом запуске macOS может сообщить, что не удалось проверить разработчика. В этом случае откройте приглашение в браузере или [соберите приложение из исходного кода](https://github.com/pstpn/corona-ecosystem/blob/main/docs/ru/build.md#приложение-для-mac). Подробнее о предупреждении читайте [на сайте Apple](https://support.apple.com/ru-ru/102445).

Данные групп, созданных на этом Mac, хранятся в папке `~/Library/Application Support/Corona/Server`. Сохраните её при обновлении приложения.

## Открыть Corona на телефоне или планшете

1. **Выберите приложение.** На iPhone и iPad откройте Safari. На Android используйте Chrome или [установите APK](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-android.apk) для Android 8 и новее.
2. **Войдите в группу.** Откройте приглашение в браузере или отсканируйте QR-код в приложении. Если уже вступили в группу, введите адрес сервера, логин и пароль.
3. **Проверьте звонок.** Откройте «Звонки», нажмите **Позвонить** и разрешите доступ к микрофону. Камеру можно включить во время разговора.

Для быстрого доступа добавьте сайт на главный экран через меню браузера. Приложение для iOS можно [собрать в Xcode](https://github.com/pstpn/corona-ecosystem/tree/main/ios).

## Запустить сервер из архива

1. Выберите систему и процессор компьютера, на котором будет работать сервер. Для большинства компьютеров с процессорами Intel и AMD подходит x86-64, для Mac с чипом Apple и других устройств на Arm — ARM64.

| Система | x86-64 | ARM64 |
| --- | --- | --- |
| Windows | [Windows x64](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-windows-amd64.zip) | [Windows Arm](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-windows-arm64.zip) |
| macOS | [Intel](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-darwin-amd64.zip) | [Чип Apple](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-darwin-arm64.zip) |
| Linux | [Linux x64](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-linux-amd64.zip) | [Linux Arm](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-linux-arm64.zip) |

2. Распакуйте архив в папку, куда у вас есть доступ на запись. В Windows дважды щёлкните по файлу `start.bat`. В Linux и macOS откройте терминал в этой папке и выполните команду.

```sh
./start.sh
```

3. Если браузер не открылся, перейдите на [127.0.0.1:7474](http://127.0.0.1:7474). Чтобы остановить сервер, нажмите **Ctrl+C** в терминале. При следующем запуске откроется та же группа.

Сервер сохраняет переписку и файлы в папке `runtime/` рядом с программой. В таком режиме войти в группу можно только с этого компьютера. Чтобы подключаться через интернет, [настройте сервер с HTTPS](server.md).

## Проверить архив

1. Скачайте [sha256sums.txt](https://github.com/pstpn/corona-ecosystem/releases/latest/download/sha256sums.txt) из того же выпуска, что и ваш файл.

2. Выполните команду для своей системы, подставив имя скачанного файла.

В macOS или Linux откройте терминал.

```sh
shasum -a 256 corona-mac.zip
```

В Windows откройте PowerShell.

```ps1
Get-FileHash .\corona-windows-amd64.zip -Algorithm SHA256
```

3. Сравните результат со строкой для вашего файла. Если суммы различаются, удалите скачанный файл.
