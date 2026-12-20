# Corona как служба в Linux

Для группы нужен публичный адрес. Для личного доступа подойдёт туннель SSH. Если вы используете Docker, откройте [инструкцию по запуску](server.md).

[Удалить службу и сохранить данные](uninstall.md)

## Подключение к серверу

1. На своём компьютере замените `your-server` на имя из настроек SSH или на `пользователь@адрес-сервера`.

```sh
ssh your-server
```

2. На сервере проверьте версию systemd и архитектуру процессора, затем установите нужные пакеты. Команды рассчитаны на Ubuntu или Debian с доступом к sudo.

```sh
systemctl --version
dpkg --print-architecture
sudo apt-get update && sudo apt-get install -y ca-certificates curl unzip dnsutils
```

3. Если видите `amd64` или `arm64`, продолжайте в этом же сеансе SSH.

## Загрузка и проверка архива

В том же терминале скачайте сборку для своего процессора. Команды сверят сумму SHA-256 и откроют папку с программой.

```sh
work=$(mktemp -d "$HOME/corona.XXXXXXXX") &&
cd "$work" &&
base=https://github.com/pstpn/corona-ecosystem/releases/latest/download &&
pkg="corona-linux-$(dpkg --print-architecture)" &&
curl -fSLO "$base/$pkg.zip" &&
curl -fSLO "$base/sha256sums.txt" &&
sha256sum --check --ignore-missing sha256sums.txt &&
unzip -q "$pkg.zip" &&
cd "$pkg" &&
./corona version
```

Продолжайте, если команда проверки вывела `OK`, а `./corona version` показала номер скачанной версии. Оставайтесь в этой папке.

## Адрес для участников

Вместо `192.0.2.10` в примерах укажите постоянный публичный IPv4-адрес сервера. Настраивать DNS не нужно. Для входа и звонков используйте HTTPS.

### С доменом

Замените `chat.example.org` на свой адрес. Например, в зоне `example.org` добавьте запись **A** с именем `chat` и публичным IPv4-адресом сервера. Запись основного сайта менять не нужно. Добавляйте **AAAA**, только если сервер принимает подключения по IPv6.

```sh
dig +short A chat.example.org
dig +short AAAA chat.example.org
getent ahostsv4 chat.example.org
```

Проверьте, что запись A и команда `getent` показывают нужный IP. Если имя не найдено, сначала исправьте DNS. Запись в Caddyfile сама по себе не создаёт поддомен.

## Порты и настройки Corona

1. Разрешите входящие подключения к TCP-портам 80 и 443 у провайдера и на самом сервере. Порт 7474 оставьте закрытым для внешних подключений. Если на сервере уже работает другой прокси, используйте его. См. раздел **Если у вас уже есть обратный прокси** в [инструкции по запуску](server.md).

В Ubuntu проверьте состояние [UFW](https://documentation.ubuntu.com/server/how-to/security/firewalls/), если он установлен.

```sh
sudo ufw status verbose
```

2. Если UFW активен и нужные порты закрыты, добавьте два правила. Сохраните правило для SSH. Включать UFW или сбрасывать его настройки не нужно.

```sh
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
```

3. Перед первой установкой проверьте, свободен ли порт 7474 и нет ли уже службы Corona. Если порт занят или служба существует, выясните, что запущено. Для обновления перейдите к разделу **Резервная копия и обновление**.

```sh
ss -ltn 'sport = :7474'
systemctl list-unit-files corona.service
```

4. Создайте папку для настроек и откройте файл службы.

```sh
sudo install -d -m 0755 /etc/corona &&
sudoedit /etc/corona/server.env
```

5. Сохраните один адрес с HTTPS без пути. Подставьте свой домен или IP. Если домена нет, замените IP в строке `CORONA_PUBLIC_URL=https://192.0.2.10` на свой.

```env
CORONA_PUBLIC_URL=https://chat.example.org
```

Без этой настройки веб-приложение берёт адрес для приглашений из строки браузера. После изменения настроек работающей службы выполните `sudo systemctl restart corona.service`.

## Установка службы

На новом сервере запустите установщик из распакованной папки. Он включит автозапуск и проверит готовность службы. Адрес службы — `127.0.0.1:7474`, папка данных — `/var/lib/corona`. При ручной установке пропустите эту команду.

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

1. **На сервере** получите код для первого аккаунта. Если вы задали `CORONA_SETUP_FILE`, откройте указанный файл. Если аккаунт уже есть, сразу войдите в него.

```sh
sudo /usr/local/bin/corona setup-code
```

2. **В браузере** откройте проверенный адрес по HTTPS. Нажмите **Создать группу**, введите код и зарегистрируйтесь. Никому не передавайте код.
3. **Пригласите участников** через [Группы](spaces.md). Каждому нужна отдельная ссылка. Владельцу первого аккаунта доступен раздел **Аккаунт → Нагрузка на сервер**.
4. **Проверьте звонок** из другой сети. Если на экране остаётся «Подключение», проверьте [настройки TURN](relay.md).

**Только для версии 0.7.0 и более ранних.** Если команды `setup-code` нет, откройте журнал текущего запуска. Скопируйте только значение после `One-time setup code:`.

```sh
run=$(systemctl show -p InvocationID --value corona.service) &&
test -n "$run" &&
sudo journalctl -o cat --no-pager "_SYSTEMD_INVOCATION_ID=$run" \
  --grep='^One-time setup code:' -n 1
```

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

1. **Проверьте установленную версию.** Если она совпадает со скачанной, обновление не требуется. Иначе прочитайте [заметки о выпуске](release.md) и дождитесь завершения звонков.

```sh
/usr/local/bin/corona version
```

2. **Сделайте резервную копию.** Сохраните путь, который выведет команда. При ошибке запустите прежнюю службу командой `sudo systemctl start corona.service` и устраните причину сбоя.

```sh
backup=$(sudo mktemp -d /var/backups/corona.XXXXXXXX) &&
echo "$backup" &&
sudo cp -a /usr/local/bin/corona /etc/systemd/system/corona.service "$backup/" &&
sudo systemctl stop corona.service &&
sudo tar -C /var/lib/corona -czf "$backup/state.tar.gz" . &&
sudo tar -tzf "$backup/state.tar.gz" | grep -Fx './corona.db' &&
sudo systemctl start corona.service
```

Храните копию данных, настройки прокси, файл `server.env` и каталог `corona.service.d` в защищённом месте вне сервера.

3. **Замените только программу.** Если файл службы менять не требуется, выполните команды в папке со скачанной версией. Настройки службы и TURN сохранятся.

```sh
./corona version &&
sudo systemctl stop corona.service &&
sudo install -m 0755 ./corona /usr/local/bin/corona &&
sudo systemctl start corona.service
```

4. **Проверьте результат.** Дождитесь запуска службы и проверьте установленную версию и локальный адрес.

```sh
/usr/local/bin/corona version &&
/usr/local/bin/corona check
```

Откройте `/readyz` по публичному адресу HTTPS. Дождитесь ответа `ok`, войдите в группу и откройте сохранённый файл. Для отката остановите службу, сохраните текущие данные отдельно и верните прежнюю программу. В пустую папку данных [восстановите копию](sharing.md) для этой версии с исходными правами доступа.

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
