# System architecture

One Go process serves the web app, HTTP API and guide. SQLite and the upload directory live on the same volume. Devices exchange call media over WebRTC.

![Clients, HTTPS, the Go server, database, uploads, search, integrations and media routes](architecture.svg)

## Entry points

Browsers, the Mac launcher and the mobile clients use the same [HTTP API](protocol.md). For public access, terminate TLS at [Caddy or another proxy](server.md), or at Corona itself. The proxy forwards the entire site to the private HTTP listener.

A portable server listens on `127.0.0.1:7474` by default. [Nearby](sharing.md) adds an HTTPS listener on one local interface. The recipient’s app checks the host identity carried in the invitation.

## From send to delivery

1. A client submits text and a retry key. The server verifies the session, space membership and channel.
2. SQLite commits the message. A retry in the same channel with that sender and key returns the saved message.
3. The web client receives an ID over `GET /api/v1/watch` and retrieves the message through the API. A reconnect refreshes the current view.

## Files on disk

| Path | Contents |
| --- | --- |
| `corona.db` | Accounts, messages, file metadata, invitations, calendar data and integration grants |
| `objects/` | Original uploads, stored under server-generated identifiers |
| `search/` | Optional training phrases for individual spaces |

The default [Mac app](install.md), [Compose and systemd](server.md) installations use different data paths. Stop the service and [back up](sharing.md) the **whole directory**, including SQLite side files and any local pairing material.

## Database schema

The [interactive table reference](https://ecorona.space/#en/structure/database/messages) comes from [schema.sql](https://github.com/pstpn/corona-ecosystem/blob/main/schema.sql). Start with `messages`. A message belongs to a room and can refer to an uploaded file, an event or another message. The `members` table determines who can read the space.

In schema 5, `voice_notes` links a recorded message to its file by ID. The original audio stays in `objects/` with the other attachments. Deleting the file also removes this marker. Transcripts are computed on the device and stay out of the database and space export.

## Search and temporary state

The server runs the [Rust search module](index.md) in WebAssembly through wazero. Each group has an isolated index. The cache size is configurable. Two indexes can be built at once. Content changes invalidate that group’s index. Search rebuilds it on demand. With [multilingual search](index.md) enabled, Corona also keeps vectors for recent content in that same group’s memory cache. Text reaches the local encoder through a private Unix socket.

Live event subscriptions, call participants, negotiation messages and temporary relay credentials are held in memory. Restarting disconnects calls. Saved conversations stay on disk.

## Audio and video

The server checks access to the channel and relays session descriptions and ICE candidates. Devices exchange encrypted media directly or through a [TURN relay](relay.md). In a six-person call, each participant connects to the other five. The built-in relay forwards packets within the same call. Each modern connection reserves separate tracks for audio, camera and screen. Showing a window leaves the camera running.

The server keeps active calls, pending invitations and recent missed calls in memory. A targeted update tells the recipient to refresh the authorized roster. Optional [push delivery](notifications.md) runs outside the media path and stores device subscriptions in `push_devices`. Signing out removes them from that session.

## Integrations

GitHub sends signed webhook deliveries to one channel. Calendar clients fetch an iCalendar feed. The local `corona mcp` process reads requests over standard input and forwards allowed queries to the server. Each [integration](integrations.md) has its own revocable grant.

## Operating limits

Run one active server per data directory. Replicas would need coordination for notifications, signaling and index invalidation. The server operator can access stored messages and uploads. Choose the host accordingly.
