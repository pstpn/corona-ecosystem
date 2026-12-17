# Run Corona as a Linux service

With systemd, Corona stays up after logout and starts at boot. Use HTTPS for a group or a private SSH tunnel for yourself. For Docker Compose, see [Run a server](server.md).

To stop hosting or remove an existing service, see [Uninstall Corona](uninstall.md).

## Connect and check the host

On your computer, replace `your-server` with an SSH alias or `user@server-address`.

```sh
ssh your-server
```

Continue **on the server** as a user with sudo access. This guide covers Ubuntu and Debian with systemd on `amd64` (x86-64) and `arm64` (AArch64).

```sh
systemctl --version
dpkg --print-architecture
sudo apt-get update && sudo apt-get install -y ca-certificates curl unzip dnsutils
```

## Download and verify Corona

Stay in the same shell. These commands download the matching ZIP, verify its SHA-256 checksum and enter the extracted folder.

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

Look for the ZIP name followed by `OK` and the version `0.8.0`. If a command fails, stop here. On another distribution, install the equivalent tools and set `pkg=corona-linux-amd64` or `pkg=corona-linux-arm64` in place of the `dpkg` line.

**SSH only?** Skip to **Private service over SSH**. The steps below set up a group on the internet.

## Choose a public address

**IP only.** Replace `192.0.2.10` with the server’s fixed public IPv4 address. Skip DNS and continue at **Configure the group address**.

Use HTTP only on the private side of the proxy or inside the SSH tunnel. Plain HTTP on a public IP exposes passwords and messages. The service uses secure session cookies. Browsers require a secure context for the camera, microphone and screen sharing.

### With a domain

Replace `chat.example.org` throughout with a hostname you control. In the DNS zone for `example.org`, add an **A** record named `chat` pointing to the server’s public IPv4 address. Leave the root website in place. Add **AAAA** only if this server also accepts IPv6 traffic.

```sh
dig +short A chat.example.org
dig +short AAAA chat.example.org
getent ahostsv4 chat.example.org
```

Check that the A record and the server’s own lookup return the intended IP. If the name is missing, fix DNS first. Editing a Caddyfile does not create a DNS record.

## Configure the group address

For either address, allow inbound TCP ports 80 and 443 in the hosting provider’s firewall and on the server. Keep 7474 private. If another proxy already handles web traffic, keep it and follow **Use an existing proxy** in [Run a server](server.md).

On Ubuntu, check [UFW](https://documentation.ubuntu.com/server/how-to/security/firewalls/) if installed.

```sh
sudo ufw status verbose
```

Only if UFW is active and the web ports are blocked, add the following rules. Leave the SSH rule in place. You do not need to enable or reset UFW.

```sh
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
```

For a fresh install, check for a listener on port 7474 and an existing unit. If either exists, identify it before continuing. For an existing Corona deployment, use **Back up and upgrade** below.

```sh
ss -ltn 'sport = :7474'
systemctl list-unit-files corona.service
```

Create the settings directory and open the service’s environment file.

```sh
sudo install -d -m 0755 /etc/corona &&
sudoedit /etc/corona/server.env
```

Save one HTTPS address without a path. For IP access use `CORONA_PUBLIC_URL=https://192.0.2.10` with your own IP. For a domain use your hostname.

```env
CORONA_PUBLIC_URL=https://chat.example.org
```

This optional setting fixes the address used in invitations. Otherwise the web app uses its HTTPS address. After editing a running service’s settings, run `sudo systemctl restart corona.service`.

## Install the daemon

Run **one** installation method in the extracted folder. The supplied unit uses a temporary service identity, keeps data in `/var/lib/corona` and restarts on failure. It listens on `127.0.0.1:7474` with `-proxy` for HTTPS sessions.

The **packaged installer** checks for an existing installation, installs the binary and unit, enables startup at boot and waits for readiness.

```sh
sudo ./deploy/install.sh
```

### Manual installation

To install without the script, run these commands **instead of** the installer. The first three checks stop the command chain if a binary, data directory or unit already exists.

```sh
test ! -e /usr/local/bin/corona &&
sudo test ! -e /var/lib/corona &&
sudo test ! -e /etc/systemd/system/corona.service &&
sudo install -Dm755 ./corona /usr/local/bin/corona &&
sudo install -Dm644 deploy/corona.service /etc/systemd/system/corona.service &&
sudo systemctl daemon-reload &&
sudo systemctl enable --now corona.service
```

### Check the service

Allow a few seconds for the database to open.

```sh
systemctl is-enabled corona.service
systemctl is-active corona.service
/usr/local/bin/corona check
```

Expect `enabled`, `active` and a `Connect` line. Running `corona check` in your shell tests the local listener. The shell does not inherit `server.env` from systemd, so a loopback URL here is normal. Share only the verified HTTPS address.

## HTTPS with a domain

Skip this section for IP-only access. On a new host, install [Caddy](https://caddyserver.com/docs/install) on the same machine as Corona. If your distribution has no Caddy package, use the linked instructions.

```sh
sudo apt-get install -y caddy
```

```sh
sudoedit /etc/caddy/Caddyfile
```

Add a separate block with the hostname from `server.env`. Keep unrelated sites.

```caddy
chat.example.org {
	reverse_proxy 127.0.0.1:7474 {
		flush_interval -1
	}
}
```

```sh
sudo caddy validate --config /etc/caddy/Caddyfile &&
sudo systemctl enable --now caddy &&
sudo systemctl reload caddy
```

[Automatic HTTPS](https://caddyserver.com/docs/automatic-https) can take a moment. Check the public address.

```sh
/usr/local/bin/corona check https://chat.example.org/readyz
```

Expect `Connect: https://chat.example.org/` with your hostname. Continue at **Setup code and first account**.

## HTTPS with a public IP

Older Caddy versions normally use a local certificate for an IP. Other devices will not trust it. [Let’s Encrypt IP certificates](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability) last about six days. Keep Caddy running and the ports open for renewal.

Check `caddy version`. **Caddy 2.6.2 cannot parse `profile shortlived`.** The following example uses [Caddy 2.11.9](https://github.com/caddyserver/caddy/releases/tag/v2.11.9) on Debian or Ubuntu. If you have this version or a newer compatible build, skip the package step.

### Install or update Caddy

Back up any existing Caddyfile first. The package can restart Caddy. Review the impact on other sites and keep the existing configuration if prompted. The Caddy release uses SHA-512 checksums.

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

For this standalone package, plan to install future security updates. You can also use [Caddy’s package repository](https://caddyserver.com/docs/install) to track stable releases.

### Configure the IP certificate

```sh
sudoedit /etc/caddy/Caddyfile
```

Replace only the block for this Corona server. Substitute the server’s own public IPv4 address in both the Caddyfile and `server.env`. Leave the upstream on loopback. Keep the [ACME issuer and profile](https://caddyserver.com/docs/caddyfile/directives/tls) as shown.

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

Validate first. Restart after a binary upgrade so the running service uses the new version. This briefly affects all sites served by Caddy.

```sh
sudo /usr/bin/caddy validate --config /etc/caddy/Caddyfile &&
sudo systemctl enable caddy &&
sudo systemctl restart caddy
```

After the certificate is issued, test the exact IP from the Caddyfile.

```sh
/usr/local/bin/corona check https://192.0.2.10/readyz
```

The expected link is `https://192.0.2.10/` with your IP. Verify it from another device before sending invitations. Never accept a certificate warning. If a cloud provider translates the public address to a private one, see [Caddy’s default SNI option](https://caddyserver.com/docs/caddyfile/options#default-sni).

## Setup code and first account

Anyone can see **Create a space** on a fresh server. Only someone with the private setup code can register the first account. If you set `CORONA_SETUP_FILE`, use the value in that file.

Check `/usr/local/bin/corona -h`. If it lists `setup-code`, run the command below on the host.

```sh
sudo /usr/local/bin/corona setup-code
```

On older builds, including the **v0.7.0** archive, use the current service journal instead. Copy only the value after `One-time setup code:`.

```sh
run=$(systemctl show -p InvocationID --value corona.service) &&
test -n "$run" &&
sudo journalctl -o cat --no-pager "_SYSTEMD_INVOCATION_ID=$run" \
  --grep='^One-time setup code:' -n 1
```

Open the HTTPS link, choose **Create a space**, enter the code and create your account. Restarting before registration replaces a generated code. Once an owner exists, sign in with that account. Never post the code or unredacted logs.

New accounts now require an invitation. Every signed-in user can create a separate space and invite people to it. Only the owner can invite people to your space. See [Spaces](spaces.md) and [Call setup](relay.md).

## Manage the service

Check the service and its latest messages. The journal may contain the setup code.

```sh
systemctl status corona.service --no-pager -n 0
sudo journalctl -u corona.service -b -n 40 --no-pager
```

| Task | Command |
| --- | --- |
| Restart after a settings change | `sudo systemctl restart corona.service` |
| Stop until the next start or reboot | `sudo systemctl stop corona.service` |
| Start now | `sudo systemctl start corona.service` |
| Stop and turn off boot startup | `sudo systemctl disable --now corona.service` |
| Restore boot startup and start now | `sudo systemctl enable --now corona.service` |
| Follow the log until Ctrl+C | `sudo journalctl -fu corona.service` |

Changes to the unit file require `sudo systemctl daemon-reload` followed by a restart. Disabling the service keeps the database, files and configuration.

## Back up and upgrade

Save the printed path. This backup stops Corona briefly. If it fails, run `sudo systemctl start corona.service` and resolve the error before upgrading.

```sh
backup=$(sudo mktemp -d /var/backups/corona.XXXXXXXX) &&
echo "$backup" &&
sudo cp -a /usr/local/bin/corona /etc/systemd/system/corona.service "$backup/" &&
sudo systemctl stop corona.service &&
sudo tar -C /var/lib/corona -czf "$backup/state.tar.gz" . &&
sudo tar -tzf "$backup/state.tar.gz" | grep -Fx './corona.db' &&
sudo systemctl start corona.service
```

Keep a private copy off the server, including `/etc/corona/server.env` and your proxy configuration. With [DynamicUser](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html), `/var/lib/corona` can be a symlink. The command above archives the files inside.

Repeat **Download and verify Corona** with the target release tag. Read the [release notes](release.md) and check for unit changes. For a binary-only update, run this from the new extracted folder.

```sh
./corona version &&
sudo systemctl stop corona.service &&
sudo install -m 0755 ./corona /usr/local/bin/corona &&
sudo systemctl start corona.service
```

Repeat both readiness checks. Sign in and open a saved file. If you need to roll back, stop the service, preserve the current data separately and restore the previous executable with its [matching backup](sharing.md) into an empty data directory. Keep the original permissions.

## Private service over SSH

Use this option after **Download and verify Corona** if only your SSH account needs access. It runs a separate user service with a private Unix socket. It does not use Caddy, `-proxy` or `/etc/corona/server.env`.

From the extracted folder, install the binary and create the user unit. If either destination exists, review it first. Run these commands as your SSH user.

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

### Start at boot without a login

[Enable lingering](https://manpages.debian.org/trixie/systemd/loginctl.1.en.html) for this account so its user services can start at boot and stay up after logout. This affects all user services for this account. Run `systemctl --user` as yourself.

```sh
sudo loginctl enable-linger "$(id -un)" &&
systemctl --user daemon-reload &&
systemctl --user enable --now corona-ssh.service
```

Wait a moment, then check for `enabled`, `active` and `ok`.

```sh
systemctl --user is-enabled corona-ssh.service
systemctl --user is-active corona-ssh.service
curl -fsS --unix-socket "$XDG_RUNTIME_DIR/corona-ssh/http.sock" \
  http://127.0.0.1/readyz
```

Read the current setup code privately and print the socket path.

```sh
run=$(systemctl --user show -p InvocationID --value corona-ssh.service) &&
sudo journalctl -o cat --no-pager "_SYSTEMD_INVOCATION_ID=$run" \
  --grep='^One-time setup code:' -n 1
```

```sh
printf '%s\n' "$XDG_RUNTIME_DIR/corona-ssh/http.sock"
```

### Connect from your computer

In a terminal **on your computer**, replace the socket path below with the path printed above. Use the same SSH destination as before.

```sh
ssh -NT -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:17474:/run/user/1000/corona-ssh/http.sock your-server
```

Keep this terminal open and visit [127.0.0.1:17474](http://127.0.0.1:17474/start). Choose **Create a space** and enter the setup code. Ctrl+C closes the tunnel. Corona keeps running. Next time, open the tunnel again and sign in.

On the server, use `systemctl --user status corona-ssh.service` to check it, `systemctl --user restart corona-ssh.service` to restart it, or `systemctl --user disable --now corona-ssh.service` to stop it and disable startup. Back up `~/.local/share/corona-ssh` with the user service stopped. Leave lingering enabled if other services use it.

## Troubleshooting

On the server, check the listeners and recent Caddy events. Keep log contents private. Caddy should accept external connections on 80 and 443. Corona should listen only on `127.0.0.1:7474`.

```sh
sudo ss -ltnp '( sport = :80 or sport = :443 or sport = :7474 )'
```

```sh
sudo journalctl -u caddy.service -b -n 40 --no-pager
```

On a different network, substitute your IP or domain. Expect an HTTP redirect, then `ok` over HTTPS.

```sh
curl -I --connect-timeout 5 http://192.0.2.10/readyz
curl -fsS --connect-timeout 5 https://192.0.2.10/readyz
```

| Symptom | What to check |
| --- | --- |
| `lookup … no such host` | Run `dig A chat.example.org`. `NXDOMAIN` means the name is missing. Check the DNS provider for the parent domain and allow cached answers to expire. |
| `unrecognized ACME issuer property: profile` | Check `/usr/bin/caddy version`. Upgrade Caddy, validate the file, then restart. A failed reload can leave the old configuration running. |
| `tls: internal error` and `Timeout during connect` | Check both firewalls and public reachability. [Certificate validation](https://letsencrypt.org/docs/challenge-types/) needs port 80 for HTTP-01 or 443 for TLS-ALPN-01. |
| `429 … too many failed authorizations` | Fix reachability first. Leave Caddy running. Wait until the [retry time](https://letsencrypt.org/docs/rate-limits/) in UTC. Caddy retries automatically. |
| `address already in use` | Run `sudo ss -ltnp 'sport = :7474'`. Check for an earlier foreground or Docker instance before starting another copy. |
| Local check succeeds, HTTPS fails | For a domain, check A and AAAA. For either setup check TCP ports 80 and 443, and `sudo journalctl -u caddy -b -n 40 --no-pager`. A 502 response usually means the proxy cannot reach the upstream. |
| No setup code | Check the service name and current run. If an account already exists, sign in. For the private service use the user-unit command above. |
| `Failed to connect to bus` | Log in directly over SSH as the intended user. Check that the host provides a systemd user session. |
