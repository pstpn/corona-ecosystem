# Run a server

To invite people over the internet, choose Linux or Docker. For a private test, use SSH.

## Try a private server over SSH

1. Sign in to a Linux host. The example uses an x86-64 server and a new folder. For Arm, replace `amd64` with `arm64` throughout.

```sh
ssh your-server
```

2. On the server, download and verify the archive.

```sh
mkdir -m 700 ~/corona-test &&
cd ~/corona-test &&
curl -fLO https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-linux-amd64.zip &&
curl -fLO https://github.com/pstpn/corona-ecosystem/releases/latest/download/sha256sums.txt &&
sha256sum --check --ignore-missing sha256sums.txt
```

3. Check for `corona-linux-amd64.zip: OK` before extracting. Run the server as your own user.

```sh
unzip -q corona-linux-amd64.zip &&
./corona-linux-amd64/corona -listen "unix:$PWD/http.sock" -data ./data
```

4. Keep the terminal open. Corona prints a setup code and an SSH forwarding argument. In a **second terminal on your computer**, use that argument and your own SSH host.

```sh
ssh -N -L 127.0.0.1:17474:/home/you/corona-test/http.sock your-server
```

5. Open [Corona](http://127.0.0.1:17474/start) on your computer. Enter the setup code from the first terminal and choose a password. The group is private to users with access to the tunnel. There is no public web port.

Press **Ctrl+C** in each terminal to stop. Keep the `data` folder for the next run. For a persistent installation, follow the [Linux service guide](linux.md).

## Before going public

1. Choose a domain you control. Replace `chat.example.org` in the commands with that name. For an IP without a domain, follow the [Linux service guide](linux.md).
2. Point its DNS A record to your server’s public IPv4 address. Add AAAA only if the server accepts IPv6 traffic.
3. Allow inbound TCP ports 80 and 443. Keep port 7474 private.
4. On the host, install Git and [Docker Engine with Compose](https://docs.docker.com/engine/install/). For a new installation, prepare the project once.

```sh
release=$(curl -fsSL -o /dev/null -w '%{url_effective}' https://github.com/pstpn/corona-ecosystem/releases/latest) &&
git clone --branch "${release##*/}" --depth 1 https://github.com/pstpn/corona-ecosystem.git &&
cd corona-ecosystem &&
printf '%s\n' 'CORONA_DOMAIN=chat.example.org' > .env
```

## Docker Compose with HTTPS

1. From the project directory, start Corona and [Caddy](https://caddyserver.com/docs/automatic-https). The first run builds the server.

```sh
docker compose up -d --build --wait &&
docker compose exec -T corona /corona check
```

2. Open the HTTPS address next to **Connect**. Allow a minute for Caddy to obtain the certificate.
3. Get the setup code and create the first account. Keep the `workspace` volume and project directory name for upgrades.

## Install the Linux service

The [Linux service guide](linux.md) starts from a fresh SSH session. It covers both processor architectures, checksum verification, manual installation, first sign-in and backups.

If you already extracted and verified the ZIP, run these commands from its directory on a **new host** with systemd.

```sh
sudo ./deploy/install.sh &&
systemctl is-enabled corona.service &&
systemctl is-active corona.service &&
/usr/local/bin/corona check
```

The service starts at boot, stores data in `/var/lib/corona` and listens on `127.0.0.1:7474`. Configure [HTTPS with a domain or IP](linux.md) before sharing a link. The local check alone does not test external access.

## Use an existing proxy

1. If you already terminate HTTPS on this host, forward the whole site to `127.0.0.1:7474`. Preserve the Host header, allow streaming responses and accept request bodies up to 64 MiB.

2. From the project directory prepared above, start only Corona. Keep your existing HTTPS proxy.

```sh
docker compose -f compose.origin.yaml up -d --build --wait &&
docker compose -f compose.origin.yaml exec -T corona /corona check
```

3. Open your public HTTPS address and check that Corona loads before creating the first account.

## Find the setup code

For a Linux service, use `sudo /usr/local/bin/corona setup-code`. For a foreground process, read the code in its terminal. If you set `CORONA_SETUP_FILE`, open that file.

1. For Docker, open the project directory.
2. Run the command below. With your own proxy, include `-f compose.origin.yaml` after `docker compose`.

```sh
docker compose logs --no-log-prefix corona | grep '^One-time setup code:' | tail -1
```

3. Copy only the value after `One-time setup code:`. Keep it private. A restart replaces the generated code until the first account exists.

## Create the first account

1. Open the verified HTTPS address. Choose **Create a space** and enter the value in **Setup code**.
2. Choose a username, password and group name. The first account owns this group.
3. Choose **Spaces → Invite** and send an invitation privately. Returning members use the server address and their account credentials.

The operator can read stored content. Choose a host you trust.

## Operate the server

`/healthz` reports whether the process responds. `/readyz` also checks the database. Use `corona check` on a systemd host or `docker compose exec corona /corona check` with Compose.

For direct HTTPS without a proxy, run the executable with `-listen :443 -cert CERT_FILE -key KEY_FILE` and a writable `-data` directory. The process needs permission to bind port 443 and read your certificate files.

Keep [backups](sharing.md) of the entire data directory. If calls fail on restrictive networks, configure a [TURN relay](relay.md).

To retire the host, follow the steps for your installation in [Uninstall Corona](uninstall.md).

## Video services through the server

Optional HTTPS listener for official YouTube, Vimeo, VK Video and RUTUBE players. It is off by default. Ordinary browsers use their own connection. Support in Corona Desktop, iOS and Android depends on the system and player version.

1. Check that the server can reach the provider over IPv4. Choose an available TCP port such as 8443 and a valid certificate for the same host that members use to sign in.
2. Set `CORONA_VIDEO_RELAY_ADDR=:8443`, `CORONA_VIDEO_RELAY_CERT` to the PEM certificate chain path and `CORONA_VIDEO_RELAY_KEY` to the private key path. Restrict key access. This listener terminates TLS itself. Corona checks for renewed certificates on new connections at most once a minute.
3. Allow members to reach that port. Restart the service, enter a new call and try an embeddable clip. Remove the variables and restart to disable the listener.

Joining a call issues a separate connection ticket. The server checks the current watch and service domain and can see destination hosts and traffic volumes. The official player still loads media from the provider. Account, advertising and embedding rules still apply. Budget for each viewer's traffic.
