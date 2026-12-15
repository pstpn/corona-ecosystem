# Calls

Open a channel and choose audio or video. For a call with one person, start in a direct chat.

## Join a call

Up to six people can join, each from one device. Choose **Listen only** to keep your camera and microphone off.

Keep the mobile app open during a call. Incoming calls do not ring in the background.

## Share your screen

In a desktop browser, select **Share screen** and choose a window or display. The screen replaces your camera.

Expand a tile to see the full frame. Minimize the call to open a file while you talk.

## Reduce data use

Select the signal bars to switch on **Data saver**.

| Camera mode | Target | Limit per stream |
| --- | --- | --- |
| Automatic, two people | 720p · 24 fps | 1.35 Mbit/s |
| Data saver | 270p · 14 fps | 300 kbit/s |

The browser may send less. Screen sharing uses a separate quality setting.

## Understand quality changes

Each participant sends media to every other participant. Upload traffic grows with the group.

Corona samples each video connection every four seconds. Two poor samples lower its video budget. Three good ones restore it. For speech, Corona requests echo cancellation and noise reduction.

## Enable the built-in relay

Direct WebRTC can reveal network addresses to peers. Use TURN when a direct route fails. The relay forwards encrypted media without recording or transcoding it.

Set your hostname and reachable IPv4 address. Allow UDP and TCP on port 3478.

```sh
export CORONA_DOMAIN=chat.example.org
export CORONA_RELAY_IP=192.0.2.10
docker compose -f compose.yaml -f compose.relay.yaml up -d --build --wait
```

On a standalone server, set `-relay-ip`. Force relayed connections with `-relay-only`. Nearby starts a relay automatically unless you set `-no-nearby-relay`.

## Use external TURN

Set `CORONA_ICE_SERVERS` to a JSON array with a `urls` field per entry. For expiring credentials, use `CORONA_TURN_SECRET` with a compatible service.

Clients receive any static credentials you configure. TURN over TLS requires an external provider.
