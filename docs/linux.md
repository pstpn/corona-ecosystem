# Run Corona as a Linux service

Choose a public address for a group or a private SSH tunnel for yourself. For Docker, see [Run a server](server.md).

[Remove a service and keep its data](uninstall.md)

## Connect and check the host

1. On your computer, replace `your-server` with an SSH alias or `user@server-address`.

```sh
ssh your-server
```

2. On the server, check systemd and the processor type, then install the tools below. These commands are for Ubuntu or Debian with sudo access.

```sh
systemctl --version
dpkg --print-architecture
sudo apt-get update && sudo apt-get install -y ca-certificates curl unzip dnsutils
```

3. Continue if you see `amd64` or `arm64`. Keep this SSH session open.

## Download and verify Corona

Stay in the same shell. These commands download the matching ZIP, verify its SHA-256 checksum and enter the extracted folder.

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

Continue only after the checksum reports `OK` and `./corona version` prints the expected version. Stay in this directory.

## Choose a public address

Use a fixed public IPv4 address. Replace `192.0.2.10` in the examples with your own IP. You can skip DNS. Use HTTPS for sign-in and calls.

### With a domain

Replace `chat.example.org` throughout with a hostname you control. In the DNS zone for `example.org`, add an **A** record named `chat` pointing to the server’s public IPv4 address. Leave the root website in place. Add **AAAA** only if this server also accepts IPv6 traffic.

```sh
dig +short A chat.example.org
dig +short AAAA chat.example.org
getent ahostsv4 chat.example.org
```

Check that the A record and the server’s own lookup return the intended IP. If the name is missing, fix DNS first. Editing a Caddyfile does not create a DNS record.

## Configure the group address

1. For either address, allow inbound TCP ports 80 and 443 in the hosting provider’s firewall and on the server. Keep 7474 private. If another proxy already handles web traffic, keep it and follow **Use an existing proxy** in [Run a server](server.md).

On Ubuntu, check [UFW](https://documentation.ubuntu.com/server/how-to/security/firewalls/) if installed.

```sh
sudo ufw status verbose
```

2. Only if UFW is active and the web ports are blocked, add the following rules. Leave the SSH rule in place. You do not need to enable or reset UFW.

```sh
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
```

3. For a fresh install, check for a listener on port 7474 and an existing unit. If either exists, identify it before continuing. For an existing Corona deployment, use **Back up and upgrade** below.

```sh
ss -ltn 'sport = :7474'
systemctl list-unit-files corona.service
```

4. Create the settings directory and open the service’s environment file.

```sh
sudo install -d -m 0755 /etc/corona &&
sudoedit /etc/corona/server.env
```

5. Save a single HTTPS address without a path. Replace the example hostname or IP with your own. For IP-only access, use `CORONA_PUBLIC_URL=https://192.0.2.10` with your IP.

```env
CORONA_PUBLIC_URL=https://chat.example.org
```

This optional setting fixes the address used in invitations. Otherwise the web app uses its HTTPS address. After editing a running service’s settings, run `sudo systemctl restart corona.service`.

## Install the daemon

For a new host, run the installer in the extracted folder. It installs the service, enables startup at boot and checks readiness. The service listens on `127.0.0.1:7474` and stores data in `/var/lib/corona`. For manual installation, skip this command.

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

1. **On the server**, get the setup code for the first account. If you set `CORONA_SETUP_FILE`, use that file instead. Existing users can sign in directly.

```sh
sudo /usr/local/bin/corona setup-code
```

2. **In the browser**, open the verified HTTPS address. Choose **Create a space**, enter the code and create the first account. Keep the code private.
3. **Invite your group** from [Spaces](spaces.md). Send each person their own link. The first account can also open **Account → Server usage**.
4. **Test a call** from a second network. If it stays on Connecting, check [TURN](relay.md).

**Only for 0.7.0 and older.** If `setup-code` is missing, use the current service log and copy only the value after `One-time setup code:`.

```sh
run=$(systemctl show -p InvocationID --value corona.service) &&
test -n "$run" &&
sudo journalctl -o cat --no-pager "_SYSTEMD_INVOCATION_ID=$run" \
  --grep='^One-time setup code:' -n 1
```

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

1. **Check the installed version.** If it matches the verified download, stop here. Otherwise read the [release notes](release.md) and wait for calls to finish.

```sh
/usr/local/bin/corona version
```

2. **Back up the service.** Save the printed directory name. If the backup fails, restart the old service with `sudo systemctl start corona.service` and fix the error before continuing.

```sh
backup=$(sudo mktemp -d /var/backups/corona.XXXXXXXX) &&
echo "$backup" &&
sudo cp -a /usr/local/bin/corona /etc/systemd/system/corona.service "$backup/" &&
sudo systemctl stop corona.service &&
sudo tar -C /var/lib/corona -czf "$backup/state.tar.gz" . &&
sudo tar -tzf "$backup/state.tar.gz" | grep -Fx './corona.db' &&
sudo systemctl start corona.service
```

Keep a private copy of the backup, your proxy configuration, and any `server.env` or `corona.service.d` overrides off the server.

3. **Replace only the executable.** In the folder from the download step, run these commands if the release requires no unit changes. Keep your service and TURN settings.

```sh
./corona version &&
sudo systemctl stop corona.service &&
sudo install -m 0755 ./corona /usr/local/bin/corona &&
sudo systemctl start corona.service
```

4. **Verify the upgrade.** Wait for the service to start, then check the version and local listener.

```sh
/usr/local/bin/corona version &&
/usr/local/bin/corona check
```

Open `/readyz` at your public HTTPS address. Expect `ok`. Sign in and open a saved file. To roll back, stop the service, preserve its current data separately and restore the old executable with its [matching backup](sharing.md) into an empty data directory. Keep the original permissions.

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
