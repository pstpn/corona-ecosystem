# Voice and video

## Make a call

From a channel, select audio or video. In **Calls**, choose the channel and open a call. Participants can also open a call from an event. Everyone who can read the channel can join. For two people, start a direct conversation first. A room has up to six participants and a person can use one device in a call at a time.

Choose **Listen only** to join without a microphone or camera. Participants can enable media later. On supported desktop browsers the screen control shares a selected display, window or tab. Sharing replaces the camera. Stop sharing and turn the camera back on when you want to be seen again. Minimize to stay on a web call while using other tools. Leave with the red handset.

On a portrait phone two participants stack vertically. Use the expand button in the upper corner of any video or shared screen to see the entire frame. Everyone stays connected. Select **Return to grid** or press Escape to return. The grid also comes back when the selected person leaves or stops sending video.

Keep the mobile app open during a call. Incoming calls appear in the app while connected. There is no system background ringing service. Web camera access requires localhost or a secure HTTPS origin and user permission. See [MediaDevices.getUserMedia](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia) and [browser screen capture](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia).

## Network choices

Calls prefer direct WebRTC connections. The default configuration uses no outside signaling or relay provider. This works best on one network. Direct connections may reveal network addresses to other participants. Live membership and negotiation messages use the server. Audio and video travel over WebRTC. The server does not store a recording or transcript. These properties are separate from stored chats and files, which the operator can access.

**Nearby on a Mac or a local server.** Corona automatically starts a private relay on the selected interface. The host chooses available TCP and UDP ports independently and advertises both to active participants. It helps clients that cannot establish a direct connection. It stops with the host. Supplying `-relay-ip` or an explicit ICE configuration takes precedence. Choose `-no-nearby-relay` to disable the automatic relay on the command line.

On different networks a direct route may fail. WebRTC’s [TURN guide](https://webrtc.org/getting-started/turn-server) explains the relay role. A reachable HTTPS origin is still required. Choose one of these options.

### Integrated relay

Use the server flag `-relay-ip` to supply a reachable IPv4 address. The optional switch uses the [Pion TURN library](https://pkg.go.dev/github.com/pion/turn/v5). Its external listener defaults to TCP and UDP port 3478. Add `-relay-only` to keep clients on the relay. The example assumes a trusted HTTPS proxy forwarding to the local HTTP port. Replace the documentation address with your actual reachable server IP.

```sh
./corona -proxy -data /srv/corona -relay-ip 192.0.2.10 -relay-bind 0.0.0.0:3478 -relay-only
```

Enable the mapped port for both transports on the intended host. The signaling HTTP port must remain private. The built-in relay allocates short-lived credentials for active participants. It only forwards between allocations in the same live call. The virtual media ports never open separate network sockets. The built-in relay does not provide TURN over TLS. Use a properly configured external TURN service for networks requiring that transport.

For a Docker host, use the relay overlay from the full source. Set both variables to your own values first. This attaches Corona to the edge network as well as the internal network and publishes TCP and UDP port 3478. The base Compose file alone publishes only the HTTPS proxy’s web ports.

```sh
export CORONA_DOMAIN=group.example.com
export CORONA_RELAY_IP=192.0.2.10
docker compose -f compose.yaml -f compose.relay.yaml up -d --build
```

### Existing STUN or TURN service

Set `CORONA_ICE_SERVERS` to a JSON array with a `urls` array on each entry. An external TURN service can use a `username` and `credential` per entry or a compatible shared-secret service configured with `CORONA_TURN_SECRET`. With the latter, the server derives expiring credentials for each signed-in caller. The shared secret stays on the server. Statically configured credentials are delivered to clients. Use a dedicated credential and do not commit secrets. Example URL format follows.

```json
[{"urls":["stun:relay.example.com:3478"]},{"urls":["turns:relay.example.com:5349?transport=tcp"]}]
```

Allow for media bandwidth in both directions. Each participant connects to the others individually. The relay forwards media packets and does not mix or transcode them. If a browser cannot connect, confirm that everyone is on the intended server, that the server permits streaming, and that your network can reach the configured relay.
