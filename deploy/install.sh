#!/bin/sh
# Install a new Linux service from an unpacked Corona server archive.
set -eu

if [ "$#" -ne 0 ]; then
  echo "Usage: sudo ./deploy/install.sh" >&2
  exit 2
fi
if [ "$(uname -s)" != Linux ] || [ ! -d /run/systemd/system ]; then
  echo "This installer needs Linux with systemd. For a portable server, use ./start.sh." >&2
  exit 1
fi
if [ "$(id -u)" -ne 0 ]; then
  echo "Run sudo ./deploy/install.sh from the extracted server folder." >&2
  exit 1
fi

cd "$(dirname "$0")/.."
binary=/usr/local/bin/corona
unit=/etc/systemd/system/corona.service
if [ ! -x ./corona ] || [ ! -f deploy/corona.service ]; then
  echo "Extract the complete Linux archive before installing." >&2
  exit 1
fi
if [ -e "$binary" ] || [ -e "$unit" ] || [ -e /var/lib/corona ] || systemctl cat corona.service >/dev/null 2>&1; then
  echo "Corona is already installed or has existing data. Follow the upgrade guide." >&2
  exit 1
fi

# Check the host architecture before copying any file.
./corona version
install -D -m 0755 ./corona "$binary"
install -D -m 0644 deploy/corona.service "$unit"
systemctl daemon-reload
systemctl enable --now corona.service
for delay in 1 1 1 2 3; do
  if systemctl is-active --quiet corona && "$binary" check >/dev/null 2>&1; then
    echo "Local service: http://127.0.0.1:7474/"
    echo "After configuring HTTPS, run corona check https://YOUR-DOMAIN/readyz for the connection link."
    echo "For the first account, run sudo /usr/local/bin/corona setup-code privately."
    exit 0
  fi
  sleep "$delay"
done
echo "Check service status and logs with sudo systemctl status corona." >&2
exit 1
