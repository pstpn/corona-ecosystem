# Установка сервера

Для работы из разных сетей нужен свой домен. Один процесс обслуживает несколько групп и хранит данные в постоянной папке.

## Docker Compose и HTTPS

Настройте DNS на адрес сервера и откройте входящие порты TCP 80 и 443. В корне репозитория выполните команды, заменив пример своим доменом.

```sh
export CORONA_DOMAIN=chat.example.org
docker compose up -d --build --wait
docker compose logs corona
```

Откройте адрес по HTTPS. Введите одноразовый код настройки из журнала. Не публикуйте его. Сертификатами управляет Caddy. Сервис Corona доступен только во внутренней сети Docker. При обновлении сохраняйте том `workspace`.

## Готовый обратный прокси

Если TLS уже настроен, используйте отдельную конфигурацию. Передавайте все запросы домена на `127.0.0.1:7474`. Сохраняйте заголовок Host, разрешите потоковые ответы и запросы до 64 МиБ. Не открывайте внутренний порт в интернет.

```sh
export CORONA_DOMAIN=chat.example.org
docker compose -f compose.origin.yaml up -d --build --wait
docker compose -f compose.origin.yaml logs corona
```

## Linux и systemd

Распакуйте архив Linux для архитектуры сервера. Выполните команды из папки с программой. Для этого варианта нужен обратный прокси на том же сервере.

```sh
sudo install -m 0755 corona /usr/local/bin/corona
sudo install -m 0644 deploy/corona.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now corona
sudo journalctl -u corona -n 20
corona check
```

Данные хранятся в `/var/lib/corona`. Чтобы задать адрес ссылок, укажите `CORONA_PUBLIC_URL=https://chat.example.org` в `/etc/corona/server.env` и перезапустите сервис. Ограничьте доступ к файлу.

## Запуск без контейнера

```sh
./corona -data ./runtime -open
```

Адрес по умолчанию — `http://127.0.0.1:7474`. Для прямого HTTPS задайте `-listen`, `-cert` и `-key`. За доверенным прокси используйте `-proxy` и локальный адрес. Если код настройки не должен появляться в журнале, до первого запуска задайте `CORONA_SETUP_FILE`. Файл должен содержать случайную строку длиной 16–128 байт.

## Состояние сервера

| Проверка | Результат |
| --- | --- |
| `corona version` | Установленная версия |
| `GET /healthz` | Процесс отвечает |
| `GET /readyz` | База доступна и сервер принимает запросы |
| `corona check` | Код 0 для готового сервера. Можно передать адрес проверки |

В Compose и systemd целевой объём памяти Go равен 512 МиБ. Для изменения в Compose используйте `CORONA_MEMORY_TARGET`. Планируйте место для файлов и копий. Для сложных сетей добавьте [ретранслятор звонков](Calls.md). Перед обновлением остановите сервер и [сохраните данные](Sharing.md).
