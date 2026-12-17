# Corona как служба в Linux

Служба systemd работает после выхода из SSH и запускается при загрузке сервера. Для группы настройте HTTPS, для себя можно оставить только SSH. Для Docker Compose см. [Запуск сервера](server.md).

Если вы хотите отключить службу или удалить программу, см. [Удаление Corona](uninstall.md).

## Подключение к серверу

На своём компьютере замените `your-server` на имя из настроек SSH или на `пользователь@адрес-сервера`.

```sh
ssh your-server
```

Продолжайте **на сервере** от имени пользователя с правом `sudo`. Примеры рассчитаны на Ubuntu и Debian с systemd для `amd64` (x86-64) и `arm64` (AArch64).

```sh
systemctl --version
dpkg --print-architecture
sudo apt-get update && sudo apt-get install -y ca-certificates curl unzip dnsutils
```

## Загрузка и проверка архива

В том же терминале скачайте сборку для своего процессора. Команды сверят сумму SHA-256 и откроют папку с программой.

```sh
work=$(mktemp -d "$HOME/corona.XXXXXXXX") &&
cd "$work" &&
base=https://github.com/pstpn/corona-ecosystem/releases/download/v0.8.0 &&
pkg="corona-linux-$(dpkg --print-architecture)" &&
curl -fSLO "$base/$pkg.zip" &&
curl -fSLO "$base/sha256sums.txt" &&
sha256sum --check --ignore-missing sha256sums.txt &&
unzip -q "$pkg.zip" &&
cd "$pkg" &&
./corona version
```

Проверьте, что напротив имени архива появилось `OK`, а затем программа вывела `0.8.0`. Если команда завершилась с ошибкой, остановитесь. В других дистрибутивах установите аналогичные пакеты, а строку с `dpkg` замените на `pkg=corona-linux-amd64` или `pkg=corona-linux-arm64`.

**Нужен только SSH?** Перейдите к разделу **Служба с доступом по SSH**. Следующие шаги предназначены для группы с доступом через интернет.

## Адрес для участников

**Без домена.** Замените `192.0.2.10` на постоянный публичный IPv4-адрес сервера. Пропустите проверку DNS и перейдите к разделу **Порты и настройки Corona**.

Используйте HTTP только за прокси или внутри туннеля SSH. При доступе по публичному IP через HTTP пароли и сообщения передаются открытым текстом. Для входа служба использует защищённые cookie, а для камеры, микрофона и демонстрации экрана браузеру нужен HTTPS.

### С доменом

Замените `chat.example.org` на свой адрес. Например, в зоне `example.org` добавьте запись **A** с именем `chat` и публичным IPv4-адресом сервера. Запись основного сайта менять не нужно. Добавляйте **AAAA**, только если сервер принимает подключения по IPv6.

```sh
dig +short A chat.example.org
dig +short AAAA chat.example.org
getent ahostsv4 chat.example.org
```

Проверьте, что запись A и команда `getent` показывают нужный IP. Если имя не найдено, сначала исправьте DNS. Запись в Caddyfile сама по себе не создаёт поддомен.

## Порты и настройки Corona

Разрешите входящие подключения к TCP-портам 80 и 443 у провайдера и на самом сервере. Порт 7474 оставьте закрытым для внешних подключений. Если на сервере уже работает другой прокси, используйте его. См. раздел **Если у вас уже есть обратный прокси** в [инструкции по запуску](server.md).

В Ubuntu проверьте состояние [UFW](https://documentation.ubuntu.com/server/how-to/security/firewalls/), если он установлен.

```sh
sudo ufw status verbose
```

Если UFW активен и нужные порты закрыты, добавьте два правила. Сохраните правило для SSH. Включать UFW или сбрасывать его настройки не нужно.

```sh
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
```

Перед первой установкой проверьте, свободен ли порт 7474 и нет ли уже службы Corona. Если порт занят или служба существует, выясните, что запущено. Для обновления перейдите к разделу **Резервная копия и обновление**.

```sh
ss -ltn 'sport = :7474'
systemctl list-unit-files corona.service
```

Создайте папку для настроек и откройте файл службы.

```sh
sudo install -d -m 0755 /etc/corona &&
sudoedit /etc/corona/server.env
```

Укажите в файле один адрес с `https://` без пути. Если домена нет, используйте `CORONA_PUBLIC_URL=https://192.0.2.10` со своим IP. Пример для домена приведён ниже.

```env
CORONA_PUBLIC_URL=https://chat.example.org
```

Без этой настройки веб-приложение берёт адрес для приглашений из строки браузера. После изменения настроек работающей службы выполните `sudo systemctl restart corona.service`.

## Установка службы

Выберите **один** способ установки. Команды выполняйте в папке с распакованной программой. Служба работает под временной системной учётной записью, хранит данные в `/var/lib/corona` и перезапускается при сбое. Она принимает запросы на `127.0.0.1:7474` с параметром `-proxy` для работы через HTTPS.

**Установщик из архива** проверит, не установлена ли уже Corona, скопирует программу и файл службы, включит автозапуск и дождётся ответа сервера.

```sh
sudo ./deploy/install.sh
```

### Установка вручную

Если хотите обойтись без скрипта, выполните следующие команды **вместо** запуска установщика. Если уже есть программа, папка данных или файл службы, цепочка команд прервётся до копирования.

```sh
test ! -e /usr/local/bin/corona &&
sudo test ! -e /var/lib/corona &&
sudo test ! -e /etc/systemd/system/corona.service &&
sudo install -Dm755 ./corona /usr/local/bin/corona &&
sudo install -Dm644 deploy/corona.service /etc/systemd/system/corona.service &&
sudo systemctl daemon-reload &&
sudo systemctl enable --now corona.service
```

### Проверка службы

После установки дайте серверу несколько секунд на открытие базы данных.

```sh
systemctl is-enabled corona.service
systemctl is-active corona.service
/usr/local/bin/corona check
```

Ожидаемый результат — `enabled`, `active` и строка `Connect`. Команда `corona check` без аргументов проверяет локальный адрес. Оболочка SSH не получает переменные из файла службы `server.env`, поэтому здесь может появиться `127.0.0.1`. Участникам отправляйте только проверенную ссылку с HTTPS.

## HTTPS для домена

Если используете IP, перейдите к следующему разделу. На сервере без прокси установите [Caddy](https://caddyserver.com/docs/install) рядом с Corona. Если в вашем дистрибутиве нет пакета Caddy, следуйте инструкции по ссылке.

```sh
sudo apt-get install -y caddy
```

```sh
sudoedit /etc/caddy/Caddyfile
```

Добавьте отдельный блок с доменом из `server.env`. Сохраните настройки других сайтов.

```caddy
chat.example.org {
	reverse_proxy 127.0.0.1:7474 {
		flush_interval -1
	}
}
```

Проверьте файл перед применением настроек.

```sh
sudo caddy validate --config /etc/caddy/Caddyfile &&
sudo systemctl enable --now caddy &&
sudo systemctl reload caddy
```

[Выпуск сертификата](https://caddyserver.com/docs/automatic-https) может занять некоторое время. Проверьте подключение через прокси.

```sh
/usr/local/bin/corona check https://chat.example.org/readyz
```

В строке `Connect: https://chat.example.org/` должен появиться ваш домен. Переходите к разделу **Код настройки и первый аккаунт**.

## HTTPS для публичного IP

Для IP старые версии Caddy обычно создают локальный сертификат, которому другие устройства не доверяют. [Сертификат Let’s Encrypt для IP](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability) действует около шести дней. Для продления оставьте Caddy включённым, а порты открытыми.

Проверьте версию командой `caddy version`. **Caddy 2.6.2 не поддерживает параметр `profile shortlived`.** Пример ниже рассчитан на [Caddy 2.11.9](https://github.com/caddyserver/caddy/releases/tag/v2.11.9) в Debian или Ubuntu. Если эта или более новая совместимая версия уже установлена, пропустите установку пакета.

### Установка или обновление Caddy

Сохраните копию текущего Caddyfile, если он есть. При установке пакета Caddy может перезапуститься. Учитывайте это, если он обслуживает другие сайты. Если установщик предложит заменить файл настроек, оставьте свой. Для пакета Caddy используется контрольная сумма SHA-512.

```sh
work=$(mktemp -d "$HOME/caddy.XXXXXXXX") &&
cd "$work" &&
deb="caddy_2.11.9_linux_$(dpkg --print-architecture).deb" &&
url=https://github.com/caddyserver/caddy/releases/download/v2.11.9 &&
curl -fSLO "$url/$deb" &&
curl -fSLO "$url/caddy_2.11.9_checksums.txt" &&
sha512sum --check --ignore-missing caddy_2.11.9_checksums.txt &&
sudo apt-get install "./$deb" &&
/usr/bin/caddy version
```

Отдельно установленный пакет нужно своевременно обновлять. Для получения стабильных версий через пакетный менеджер можно подключить [репозиторий Caddy](https://caddyserver.com/docs/install).

### Сертификат для IP

```sh
sudoedit /etc/caddy/Caddyfile
```

Замените только блок, относящийся к Corona. Укажите свой публичный IPv4-адрес в Caddyfile и в `server.env`. В строке `reverse_proxy` оставьте локальный адрес. Сохраните [профиль и адрес центра сертификации](https://caddyserver.com/docs/caddyfile/directives/tls) из примера.

```caddy
https://192.0.2.10 {
	tls {
		issuer acme https://acme-v02.api.letsencrypt.org/directory {
			profile shortlived
		}
	}
	reverse_proxy 127.0.0.1:7474 {
		flush_interval -1
	}
}
```

Сначала проверьте файл. После обновления пакета перезапустите службу, чтобы запустилась новая версия. Во время перезапуска все сайты на этом экземпляре Caddy будут кратковременно недоступны.

```sh
sudo /usr/bin/caddy validate --config /etc/caddy/Caddyfile &&
sudo systemctl enable caddy &&
sudo systemctl restart caddy
```

Когда Caddy получит сертификат, проверьте IP из Caddyfile.

```sh
/usr/local/bin/corona check https://192.0.2.10/readyz
```

Вместо `https://192.0.2.10/` вы должны увидеть ссылку со своим IP. Перед отправкой приглашений откройте её с другого устройства. Не игнорируйте предупреждения о сертификате. Если провайдер перенаправляет трафик с публичного IP на внутренний, проверьте [настройку default_sni](https://caddyserver.com/docs/caddyfile/options#default-sni).

## Код настройки и первый аккаунт

На новом сервере все видят кнопку **Создать группу**, но зарегистрировать первый аккаунт можно только с кодом. Если задана переменная `CORONA_SETUP_FILE`, используйте значение из указанного файла.

Проверьте `/usr/local/bin/corona -h`. Если в справке есть команда `setup-code`, получите код на сервере.

```sh
sudo /usr/local/bin/corona setup-code
```

Если этой команды нет, как в архиве **v0.7.0**, прочитайте журнал текущего запуска. Скопируйте значение после `One-time setup code:`.

```sh
run=$(systemctl show -p InvocationID --value corona.service) &&
test -n "$run" &&
sudo journalctl -o cat --no-pager "_SYSTEMD_INVOCATION_ID=$run" \
  --grep='^One-time setup code:' -n 1
```

Откройте ссылку с HTTPS, нажмите **Создать группу**, введите код и зарегистрируйтесь. До регистрации при каждом перезапуске сервер создаёт новый код, если вы не задали его в файле. Если владелец уже зарегистрирован, войдите под его учётной записью. Не публикуйте код или журнал службы.

Для новых аккаунтов потребуется приглашение. Любой вошедший пользователь может создать отдельную группу и пригласить туда людей. В вашу группу приглашает только её владелец. См. [Группы](spaces.md) и [Настройка звонков](relay.md).

## Управление службой

Проверьте состояние службы и последние сообщения. Журнал может содержать код настройки.

```sh
systemctl status corona.service --no-pager -n 0
sudo journalctl -u corona.service -b -n 40 --no-pager
```

| Задача | Команда |
| --- | --- |
| Перезапустить после изменения настроек | `sudo systemctl restart corona.service` |
| Остановить до следующего запуска или перезагрузки | `sudo systemctl stop corona.service` |
| Запустить сейчас | `sudo systemctl start corona.service` |
| Остановить и отключить автозапуск | `sudo systemctl disable --now corona.service` |
| Включить автозапуск и запустить сейчас | `sudo systemctl enable --now corona.service` |
| Следить за журналом до нажатия Ctrl+C | `sudo journalctl -fu corona.service` |

После изменения файла службы выполните `sudo systemctl daemon-reload` и перезапустите службу. Отключение автозапуска не удаляет базу, файлы и настройки.

## Резервная копия и обновление

Сохраните путь к копии. На время копирования служба остановится. При ошибке запустите её командой `sudo systemctl start corona.service` и устраните причину до обновления.

```sh
backup=$(sudo mktemp -d /var/backups/corona.XXXXXXXX) &&
echo "$backup" &&
sudo cp -a /usr/local/bin/corona /etc/systemd/system/corona.service "$backup/" &&
sudo systemctl stop corona.service &&
sudo tar -C /var/lib/corona -czf "$backup/state.tar.gz" . &&
sudo tar -tzf "$backup/state.tar.gz" | grep -Fx './corona.db' &&
sudo systemctl start corona.service
```

Храните копию отдельно от сервера в защищённом месте. Сохраните также `/etc/corona/server.env` и настройки прокси. При использовании [DynamicUser](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html) путь `/var/lib/corona` может быть символической ссылкой. Команда выше копирует содержимое папки.

Повторите шаг **Загрузка и проверка архива** с тегом нужной версии. Прочитайте [заметки о выпуске](release.md) и проверьте, изменился ли файл службы. Если достаточно заменить программу, выполните команды из новой распакованной папки.

```sh
./corona version &&
sudo systemctl stop corona.service &&
sudo install -m 0755 ./corona /usr/local/bin/corona &&
sudo systemctl start corona.service
```

Проверьте локальный адрес и HTTPS. Войдите в аккаунт и откройте сохранённый файл. Для отката остановите службу, сохраните текущие данные отдельно и верните прежнюю программу. В пустую папку данных [восстановите копию](sharing.md) для этой версии с исходными правами доступа.

## Служба с доступом по SSH

Если доступ нужен только вам, после шага **Загрузка и проверка архива** создайте пользовательскую службу с закрытым Unix-сокетом. Для неё не нужны Caddy, `-proxy` и `/etc/corona/server.env`.

В распакованной папке выполните команды от имени своего пользователя SSH. Если программа или файл службы уже существуют, сначала проверьте их.

```sh
test ! -e "$HOME/.local/lib/corona-ssh/corona" &&
install -Dm755 ./corona "$HOME/.local/lib/corona-ssh/corona" &&
mkdir -p "$HOME/.config/systemd/user" &&
test ! -e "$HOME/.config/systemd/user/corona-ssh.service" &&
cat > "$HOME/.config/systemd/user/corona-ssh.service" <<'UNIT'
[Unit]
Description=Corona over SSH

[Service]
RuntimeDirectory=corona-ssh
RuntimeDirectoryMode=0700
UMask=0077
ExecStart=%h/.local/lib/corona-ssh/corona -listen unix:%t/corona-ssh/http.sock -data %h/.local/share/corona-ssh
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
UNIT
```

### Автозапуск без входа в систему

[Включите режим linger](https://manpages.debian.org/trixie/systemd/loginctl.1.en.html) для своей учётной записи. Тогда пользовательские службы запустятся при загрузке сервера и продолжат работать после выхода из SSH. Режим действует на все службы этой учётной записи. Выполняйте `systemctl --user` от своего имени.

```sh
sudo loginctl enable-linger "$(id -un)" &&
systemctl --user daemon-reload &&
systemctl --user enable --now corona-ssh.service
```

Подождите несколько секунд. Проверьте, что команды выводят `enabled`, `active` и `ok`.

```sh
systemctl --user is-enabled corona-ssh.service
systemctl --user is-active corona-ssh.service
curl -fsS --unix-socket "$XDG_RUNTIME_DIR/corona-ssh/http.sock" \
  http://127.0.0.1/readyz
```

Посмотрите код настройки и путь к сокету. Не передавайте код другим людям.

```sh
run=$(systemctl --user show -p InvocationID --value corona-ssh.service) &&
sudo journalctl -o cat --no-pager "_SYSTEMD_INVOCATION_ID=$run" \
  --grep='^One-time setup code:' -n 1
```

```sh
printf '%s\n' "$XDG_RUNTIME_DIR/corona-ssh/http.sock"
```

### Подключение с компьютера

Откройте терминал **на своём компьютере**. Подставьте путь к сокету из предыдущего шага и укажите тот же адрес SSH, что при первом подключении.

```sh
ssh -NT -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:17474:/run/user/1000/corona-ssh/http.sock your-server
```

Оставьте этот терминал открытым и перейдите на [127.0.0.1:17474](http://127.0.0.1:17474/start). Нажмите **Создать группу** и введите код. Ctrl+C закроет туннель. Служба продолжит работать. Для следующего входа снова откройте туннель.

На сервере проверяйте состояние командой `systemctl --user status corona-ssh.service`. Для перезапуска используйте `systemctl --user restart corona-ssh.service`. Чтобы остановить службу и отключить автозапуск, выполните `systemctl --user disable --now corona-ssh.service`. Перед резервным копированием `~/.local/share/corona-ssh` остановите пользовательскую службу. Оставьте linger включённым, если он нужен другим службам.

## Диагностика

На сервере проверьте порты и журнал Caddy. Не публикуйте содержимое журнала. Caddy должен принимать внешние подключения на портах 80 и 443, а Corona — только на `127.0.0.1:7474`.

```sh
sudo ss -ltnp '( sport = :80 or sport = :443 or sport = :7474 )'
```

```sh
sudo journalctl -u caddy.service -b -n 40 --no-pager
```

Из другой сети проверьте подключение к своему домену или IP. Первый запрос должен вернуть перенаправление, второй — `ok`.

```sh
curl -I --connect-timeout 5 http://192.0.2.10/readyz
curl -fsS --connect-timeout 5 https://192.0.2.10/readyz
```

| Симптом | Что проверить |
| --- | --- |
| `lookup … no such host` | Выполните `dig A chat.example.org`. Если получен `NXDOMAIN`, проверьте запись у провайдера DNS и дождитесь обновления кеша. |
| `unrecognized ACME issuer property: profile` | Проверьте `/usr/bin/caddy version`. Обновите Caddy, проверьте файл и перезапустите службу. После неудачного применения настроек Caddy может продолжать работу со старой конфигурацией. |
| `tls: internal error` и `Timeout during connect` | Проверьте сетевые правила на сервере и у провайдера. Для [проверки сертификата](https://letsencrypt.org/docs/challenge-types/) HTTP-01 нужен порт 80, а для TLS-ALPN-01 — порт 443. |
| `429 … too many failed authorizations` | Сначала проверьте доступ извне. Оставьте Caddy включённым. Указанное [время следующей попытки](https://letsencrypt.org/docs/rate-limits/) дано в UTC. Caddy повторит запрос автоматически. |
| `address already in use` | Проверьте `sudo ss -ltnp 'sport = :7474'`. Возможно, на том же порту уже работает Corona в терминале или Docker. |
| Локальная проверка проходит, HTTPS не работает | Если используете домен, проверьте A и AAAA. Проверьте порты 80 и 443 и журнал `sudo journalctl -u caddy -b -n 40 --no-pager`. Ответ 502 обычно означает, что прокси не может подключиться к серверу приложения. |
| `Failed to connect to bus` | Войдите по SSH под нужной учётной записью. Проверьте, что сервер создаёт пользовательский сеанс systemd. |
