# Call setup

Start with two devices on different networks. Open **Calls** and select the channel name during a call. **Call details** shows whether each connection is direct or uses TURN.

## When to use a relay

WebRTC tries to connect participants directly. That can expose network addresses to peers. Some VPNs and firewalls block the direct route.

A TURN relay forwards the encrypted streams between participants. Corona’s built-in relay accepts traffic only between allocations in the same live call. It does not record or transcode media.

## Enable the built-in relay

Use the host’s reachable IPv4 address. Allow inbound TCP and UDP on port 3478, in addition to the HTTPS ports in [Deployment](server.md).

```sh
export CORONA_DOMAIN=chat.example.org
export CORONA_RELAY_IP=192.0.2.10
docker compose -f compose.yaml -f compose.relay.yaml up -d --build --wait
```

For the standalone executable, pass `-relay-ip`. Add `-relay-only` to require the relay. Nearby starts a relay automatically unless you pass `-no-nearby-relay`.

Rejoin from both devices. In relay-only mode, check that **Via TURN** appears for the other participant.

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

## Check quality changes

A sender checks each camera or screen link once per second at full quality and every two seconds at reduced quality. It uses packet loss for both speech and video, delay, estimated outgoing bandwidth and encoder load. If the browser supports sender priorities, audio gets priority over video.

Two poor samples reduce the video budget. Severe congestion can trigger an immediate reduction. Three healthy samples restore one level. Recovery looks for headroom above the current rate so the browser can gradually increase its estimate.

The browser may send less than the requested budget. See [measurements](checks.md) for what the test clients actually received.
