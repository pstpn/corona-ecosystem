# Run a server

Use SSH for a private test. For a public group, choose Docker Compose or a Linux service with an HTTPS proxy. To run Corona on the computer in front of you, use the [portable server](install.md).

## Try a private server over SSH

Sign in to a Linux host. The example uses an x86-64 server and a new folder. For Arm, replace `amd64` with `arm64` throughout.

```sh
ssh your-server
```

```sh
mkdir -m 700 ~/corona-test
cd ~/corona-test
curl -fLO https://github.com/pstpn/corona-ecosystem/releases/download/v0.7.0/corona-linux-amd64.zip
curl -fLO https://github.com/pstpn/corona-ecosystem/releases/download/v0.7.0/sha256sums.txt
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

Press **Ctrl+C** in each terminal to stop. Keep the `data` folder for the next run. For your first public deployment, continue below.

## Before going public

- Choose a hostname such as `chat.example.org`. Replace it in every example with a domain you control.
- Set its DNS A record to your server’s public IPv4 address. Add an AAAA record only if the server accepts IPv6 traffic.
- Allow incoming TCP connections on ports 80 and 443. Keep port 7474 private.

The examples use [Caddy](https://caddyserver.com/docs/automatic-https) to obtain and renew the TLS certificate. The public website runs on a separate host. Your group’s messages and files stay on your server.

## Docker Compose with HTTPS

Install Git and [Docker Engine with Compose](https://docs.docker.com/engine/install/) on the server. In a new directory, run the following commands. The first run compiles Corona from the release source.

```sh
git clone --branch v0.7.0 --depth 1 https://github.com/pstpn/corona-ecosystem.git
cd corona-ecosystem
printf '%s\n' 'CORONA_DOMAIN=chat.example.org' > .env
docker compose up -d --build --wait
docker compose exec -T corona /corona check
docker compose logs --tail=20 corona
```

The check prints the server link next to **Connect**. The first run may need another minute for Caddy to obtain its certificate. Only Caddy can reach Corona on the private Compose network. Keep the `workspace` volume and the project directory name when updating. Skip to **Create the first account**.

## Install the Linux service

[Download the Linux archive](install.md) for your processor. Extract it on a Linux host running systemd. In the extracted folder, run the following commands.

```sh
sudo ./deploy/install.sh
corona check
sudo journalctl -u corona -n 20
```

The installer places the executable in `/usr/local/bin`, enables `corona.service` at boot and stores the group in `/var/lib/corona`. It stops if it finds an existing installation. To update, follow the [upgrade instructions](release.md).

Configure HTTPS before inviting anyone. With Caddy installed on this host, add the following site to `/etc/caddy/Caddyfile` and reload Caddy.

```caddy
chat.example.org {
    reverse_proxy 127.0.0.1:7474
}
```

```sh
sudo systemctl reload caddy
corona check https://chat.example.org/readyz
```

The second check tests the public HTTPS address. Open the **Connect** link in a browser or paste the address into the app. To show that address in the service log at startup, set `CORONA_PUBLIC_URL=https://chat.example.org` in `/etc/corona/server.env` and restart Corona.

## Use an existing proxy

If you already terminate HTTPS on this host, forward the whole site to `127.0.0.1:7474`. Preserve the Host header, allow streaming responses and accept request bodies up to 64 MiB.

For Compose, use these commands **instead of** the default Compose startup, after creating `.env`. The systemd service already listens on loopback.

```sh
docker compose -f compose.origin.yaml up -d --build --wait
docker compose -f compose.origin.yaml exec -T corona /corona check
docker compose -f compose.origin.yaml logs --tail=20 corona
```

## Create the first account

1. Visit `https://chat.example.org/readyz`. You should see `ok`. If the browser warns about the certificate, check DNS and the proxy before continuing.
2. Open `https://chat.example.org` and choose **Create a space**. Enter the private setup code from the latest server log. Restarting before setup generates a new code.
3. Choose a username, password and group name. Select **Spaces → Invite** and send an invitation privately.

The first account owns this group. A server operator can read the stored messages and uploads. Choose a host you trust.

## Operate the server

`/healthz` reports whether the process responds. `/readyz` also checks the database. Use `corona check` on a systemd host or `docker compose exec corona /corona check` with Compose.

For direct HTTPS without a proxy, run the executable with `-listen :443 -cert CERT_FILE -key KEY_FILE` and a writable `-data` directory. The process needs permission to bind port 443 and read your certificate files.

Keep [backups](sharing.md) of the entire data directory. If calls fail on restrictive networks, configure a [TURN relay](relay.md).
