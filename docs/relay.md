# Call setup

During a call, tap the channel name and open **Network details** to see the route, delay and loss. The server administrator configures TURN.

## When to use a relay

WebRTC tries to connect participants directly. That can expose network addresses to peers. Some VPNs and firewalls block the direct route.

A TURN relay forwards the encrypted streams between participants. Corona’s built-in relay accepts traffic only between allocations in the same live call. It does not record or transcode media.

## Enable the built-in relay

Use the host’s reachable IPv4 address. Allow inbound TCP and UDP on port 3478, in addition to the HTTPS ports in [Deployment](server.md).

When running the executable yourself, set `-relay-ip`. Add `-relay-only` to require TURN. Nearby starts its own relay unless you pass `-no-nearby-relay`.

### Linux service

1. For the packaged systemd unit, replace `192.0.2.10` with your server’s public IPv4 address. Keep existing custom flags if you changed the unit. This creates a drop-in for a fresh relay setup. Check for an existing `relay.conf` before writing it.

```sh
sudo install -d /etc/systemd/system/corona.service.d &&
printf '%s\n' '[Service]' 'ExecStart=' \
  'ExecStart=/usr/local/bin/corona -listen 127.0.0.1:7474 -data /var/lib/corona -proxy -relay-ip 192.0.2.10' |
  sudo tee /etc/systemd/system/corona.service.d/relay.conf >/dev/null
```

2. If UFW is active, allow `sudo ufw allow 3478/udp` and `sudo ufw allow 3478/tcp`. Check the provider firewall too. Restarting ends active calls.

```sh
sudo systemctl daemon-reload &&
sudo systemctl restart corona.service
systemctl show -p DropInPaths corona.service
ss -ltnu 'sport = :3478'
/usr/local/bin/corona check
```

3. Check that `DropInPaths` lists `relay.conf` and both TCP and UDP are listening. If the setting is missing, verify the path. With `systemctl edit`, only lines above the cut marker are saved. In nano, press Ctrl+O, Enter and Ctrl+X.

4. Both people must leave and rejoin. The call details show the selected route. If a browser stays on the join screen, check site and device permissions for the microphone and camera. If both people are listed but the status stays on **Connecting**, check the relay.

### Docker Compose

1. Open the directory containing `compose.yaml`. Substitute your domain and public IPv4 address. Recreating the service interrupts active calls.

```sh
export CORONA_DOMAIN=chat.example.org
export CORONA_RELAY_IP=192.0.2.10
docker compose -f compose.yaml -f compose.relay.yaml up -d --build --wait
```

2. Check that the services are running with `docker compose -f compose.yaml -f compose.relay.yaml ps`.
3. Rejoin the call on both devices. Tap the channel name to see **Direct link** or **Via TURN**. A working direct connection can stay direct.

## Use external TURN

Set `CORONA_ICE_SERVERS` to a JSON array with a `urls` field per entry. Any static credentials in this array reach the clients. Use `CORONA_TURN_SECRET` with a compatible provider for temporary credentials.

TURN over TLS requires an external service.

## Budget for video

Each sender has a separate connection to every other participant. Six people create 15 connections. A TURN relay changes the route and leaves the number of media streams unchanged.

| Mode | Camera target | Limit per recipient |
| --- | --- | --- |
| Two people | 720p at 24 fps | 1.35 Mbit/s |
| Three | 540p at 24 fps | 900 kbit/s |
| Four to six | 360p at 18 fps | Up to 540 kbit/s |
| Data saver | 270p at 14 fps | Up to 300 kbit/s |

Corona requests a combined video limit of 2.3 Mbit/s per sender in automatic mode or 950 kbit/s in Data saver. On a connection carrying both tracks, the screen gets 75% of the video budget and the camera gets 25%. Audio and transport overhead are extra. Browsers can apply their own encoder limits.

In rooms of four to six, compatible clients target 540p for each of two or more side-by-side screens. Expanding one asks that presenter for 720p on your connection. The other screen stays small.

## Check quality changes

A sender checks each camera or screen link once per second at full quality and every two seconds at reduced quality. It uses packet loss for both speech and video, delay, estimated outgoing bandwidth and encoder load. If the browser supports sender priorities, audio gets priority over video.

Two poor samples reduce the video budget. Severe congestion can trigger an immediate reduction. Three healthy samples restore one level. Recovery looks for headroom above the current rate so the browser can gradually increase its estimate.

The browser may send less than the requested budget. See [measurements](checks.md) for what the test clients actually received.
