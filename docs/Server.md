# Run a server

Use a hostname you control for people on different networks. One instance serves a group from a persistent directory. A single instance can host many spaces.

## Docker Compose with HTTPS

Point DNS at the server. Allow inbound TCP ports 80 and 443. From the repository root, set your real hostname in place of the example.

```sh
export CORONA_DOMAIN=chat.example.org
docker compose up -d --build --wait
docker compose logs corona
```

Open the HTTPS address and enter the one-time setup code in the log. Treat that code as private. Caddy handles certificates. Corona listens only on the private Docker network. Keep the `workspace` volume through upgrades.

## Existing reverse proxy

Use this profile if another service already handles TLS. Proxy the entire origin to `127.0.0.1:7474`. Preserve the Host header, allow streaming responses and accept 64 MiB request bodies. Keep the upstream port private.

```sh
export CORONA_DOMAIN=chat.example.org
docker compose -f compose.origin.yaml up -d --build --wait
docker compose -f compose.origin.yaml logs corona
```

## Linux with systemd

Extract the Linux archive for the host CPU. From the extracted directory, install the executable and unit. This setup expects a reverse proxy on the same host.

```sh
sudo install -m 0755 corona /usr/local/bin/corona
sudo install -m 0644 deploy/corona.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now corona
sudo journalctl -u corona -n 20
corona check
```

The unit stores data in `/var/lib/corona`. To fix the advertised address, set `CORONA_PUBLIC_URL=https://chat.example.org` in `/etc/corona/server.env` and restart the service. Make the file readable only by the operator.

## Portable executable

```sh
./corona -data ./runtime -open
```

The default endpoint is `http://127.0.0.1:7474`. For direct HTTPS, set `-listen`, `-cert` and `-key`. With an existing trusted proxy, set `-proxy` and bind the upstream to loopback. Keep setup logs private. To avoid printing a generated code, set `CORONA_SETUP_FILE` to a readable private file containing one random line of 16–128 bytes before first start.

## Operations

| Check | Expected result |
| --- | --- |
| `corona version` | The installed version |
| `GET /healthz` | The process answers |
| `GET /readyz` | SQLite is reachable and the server is accepting work |
| `corona check` | Exit 0 for a ready local server. An explicit readiness URL is optional |

The supplied Compose profiles and unit set a soft Go memory target of 512 MiB. Use `CORONA_MEMORY_TARGET` with Compose to adjust it. Plan disk space for attachments and backups. For restricted networks add the [call relay](Calls.md). Stop the host and [back up](Sharing.md) before upgrading.
