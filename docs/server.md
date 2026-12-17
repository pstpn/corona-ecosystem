# Run a server

Use SSH for a private test. For a server that stays up after logout, follow the [Linux service guide](linux.md). It covers systemd with a domain, a public IP or a private SSH tunnel. The Docker Compose example below uses a domain. To run Corona on the computer in front of you, use the [portable server](install.md).

## Try a private server over SSH

Sign in to a Linux host. The example uses an x86-64 server and a new folder. For Arm, replace `amd64` with `arm64` throughout.

```sh
ssh your-server
```

```sh
mkdir -m 700 ~/corona-test
cd ~/corona-test
curl -fLO https://github.com/pstpn/corona-ecosystem/releases/download/v0.8.0/corona-linux-amd64.zip
curl -fLO https://github.com/pstpn/corona-ecosystem/releases/download/v0.8.0/sha256sums.txt
sha256sum --check --ignore-missing sha256sums.txt
```

Check for `corona-linux-amd64.zip: OK` before extracting. Run the server as your own user.

```sh
unzip -q corona-linux-amd64.zip
./corona-linux-amd64/corona -listen "unix:$PWD/http.sock" -data ./data
```

Keep the terminal open. Corona prints a setup code and an SSH forwarding argument. In a **second terminal on your computer**, use that argument and your own SSH host.

```sh
ssh -N -L 127.0.0.1:17474:/home/you/corona-test/http.sock your-server
```

Open [Corona](http://127.0.0.1:17474/start) on your computer. Enter the setup code from the first terminal and choose a password. The group is private to users with access to the tunnel. There is no public web port.

Press **Ctrl+C** in each terminal to stop. Keep the `data` folder for the next run. For a persistent installation, follow the [Linux service guide](linux.md).

## Before going public

- For IP-only HTTPS, follow [Linux service](linux.md). For Compose, choose a hostname such as `chat.example.org`. Replace it in every example with a domain you control.
- Set its DNS A record to your server’s public IPv4 address. Add an AAAA record only if the server accepts IPv6 traffic.
- Allow incoming TCP connections on ports 80 and 443. Keep port 7474 private.

The examples use [Caddy](https://caddyserver.com/docs/automatic-https) to obtain and renew the TLS certificate. The public website runs on a separate host. Your group’s messages and files stay on your server.

## Docker Compose with HTTPS

Install Git and [Docker Engine with Compose](https://docs.docker.com/engine/install/) on the server. In a new directory, run the following commands. The first run compiles Corona from the release source.

```sh
git clone --branch v0.8.0 --depth 1 https://github.com/pstpn/corona-ecosystem.git
cd corona-ecosystem
printf '%s\n' 'CORONA_DOMAIN=chat.example.org' > .env
docker compose up -d --build --wait
docker compose exec -T corona /corona check
docker compose logs --tail=20 corona
```

The check prints the server link next to **Connect**. The first run may need another minute for Caddy to obtain its certificate. Only Caddy can reach Corona on the private Compose network. Keep the `workspace` volume and the project directory name when updating. Skip to **Create the first account**.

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

If you already terminate HTTPS on this host, forward the whole site to `127.0.0.1:7474`. Preserve the Host header, allow streaming responses and accept request bodies up to 64 MiB.

For Compose, use these commands **instead of** the default Compose startup, after creating `.env`. The systemd service already listens on loopback.

```sh
docker compose -f compose.origin.yaml up -d --build --wait
docker compose -f compose.origin.yaml exec -T corona /corona check
docker compose -f compose.origin.yaml logs --tail=20 corona
```

## Find the setup code

Only the first account needs a setup code. If you set `CORONA_SETUP_FILE`, read the code from that file. Otherwise run the command for your installation privately on the host.

**Linux service.** Check `/usr/local/bin/corona -h`. If it lists `setup-code`, run `sudo /usr/local/bin/corona setup-code`. On builds without that command, read the journal for the current service run.

```sh
run=$(systemctl show -p InvocationID --value corona.service) &&
test -n "$run" &&
sudo journalctl -o cat --no-pager "_SYSTEMD_INVOCATION_ID=$run" \
  --grep='^One-time setup code:' -n 1
```

**Docker Compose.** Run this in the deployment directory. For a custom Compose file, use the same `-f` options as at startup.

```sh
docker compose logs --no-log-prefix corona | grep '^One-time setup code:' | tail -1
```

**Foreground process.** Read the code in the terminal where Corona started. For a private user service, see [Linux service](linux.md).

Copy only the value after `One-time setup code:`. Do not send it to other people. Restarting an unconfigured server replaces an automatically generated code.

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
