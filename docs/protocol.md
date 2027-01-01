# HTTP protocol

Corona uses `/api/v1` for web and native clients. Open the [OpenAPI document](../manual/openapi.json) for all operations or export it with `corona openapi`.

## Read the server state

Call `GET /status` first. The response includes the version, public URL, setup state and file size limit.

Use UTF-8 JSON except for raw uploads, downloads and event streams. IDs belong to one server. Timestamps are Unix milliseconds.

A successful write normally returns HTTP 200. Errors include the status code and an `error` string.

## Sign in

Browsers receive an HTTP-only session cookie. Native apps send `X-Corona-Client: native` when calling `POST /login` or `POST /register`.

Send the returned token as `Authorization: Bearer <token>`. Use HTTPS beyond localhost. Sign out with `POST /logout`.

## Open a space

1. Call `GET /me` to list your spaces.
2. Fetch `GET /spaces/{space}` for members, channels, files and events.
3. Read `GET /spaces/{space}/rooms/{room}/messages` for up to 60 messages in chronological order.

Use `before` for older messages and `after` to catch up.

## Retry a message

Post to the same messages URL. Include `text` and a unique `client` string of at most 80 bytes.

If you lose the response, resend the same request with the same key. The server returns the saved message without sending another notification. Use a new key for every new message.

History returns the retry key only to the author. A client can match an update to a pending message even if the notification arrives before the POST response.

For `PATCH /spaces/{space}/messages/{message}`, send `previousEdit` with the last known `edited` timestamp or `0` for the original. On HTTP 409, fetch the latest text before saving again. To retry a reaction safely, send `emoji` and an explicit `selected` boolean to the message’s `/react` endpoint. Omitting `selected` toggles the reaction.

**Audio attachments**

Send the original filename and bytes to `POST /spaces/{space}/files`. Add `voice=1` for a voice message. Its file entry carries `voice: true`. A regular attachment with the same name has no marker.

To reply with a file or voice message, use `POST /spaces/{space}/messages/{message}/files?room={room}&name={name}` with the same body and options. Provide the original channel explicitly. The server verifies the parent when saving. A missing parent or a different channel returns `400` without storing a file. Never retry as an unquoted upload automatically.

The sender can measure either kind of audio locally and include these optional request headers. Keep the measurements out of the URL.

| Header | File field | Value |
| --- | --- | --- |
| `X-Corona-Audio-Duration-Ms` | `durationMs` | Integer from 1 to 2147483647 milliseconds |
| `X-Corona-Audio-Waveform` | `waveform` | 64 normalized levels (0–255) for equal intervals in time order, encoded as standard Base64 with padding. Requires duration. |

The server ignores invalid hints and accepts measurements only for files it recognizes as `audio/*`. A bad waveform leaves a valid duration intact. For a plain PCM16 WAV upload without a usable waveform, the server can measure both while saving the file.

Read these optional fields from `files` in `GET /spaces/{space}`. They let recipients draw a preview without fetching the audio. Older files may have neither field. Use the actual recording for playback and limit checks. Keep transcripts on the device.

## Follow changes

Open one `GET /watch` stream per active client. Each data line carries a JSON event.

| Event | Client action |
| --- | --- |
| `ready` | Refresh the current view |
| `message` | Fetch rows after the last known ID |
| `change` | Reload edits, removals or reactions |
| `call` | Refresh the roster |
| `removed` | Refresh membership and close inaccessible views |

On reconnect, reload membership and the space snapshot. The stream has no replay cursor.

## Search

Post `query`, optional `kind` and Boolean `related` to `/spaces/{space}/search`. A query can contain up to 180 characters.

The response includes the matches, shard coverage and elapsed time. If a simultaneous edit returns HTTP 409, repeat the query. See [search](search.md).

## Exchange call signals

Send actions to `/spaces/{space}/rooms/{room}/call`. Join with a per-attempt `device` ID and the three media flags. Keep the returned `peer` and `key` private.

Reuse `device` only when retrying the same join. The same session, channel and device ID return the original connection even when the call is full. A new tab or device gets its own connection. Identify each media stream by its peer ID because several peers can share a user ID.

Set `splitVideo: true` at join if the client supports separate displays. When both peers advertise it, negotiate audio, camera and screen in that order. Otherwise use audio and one video track.

When both devices advertise `screenDetail: true`, the viewer can request a sharper presentation for that connection. Send `signal` with `data.screenDetail` set to `full` on expand and `grid` on return. Use `data.cameraDetail` for the camera if both devices advertise `cameraDetail: true`. Send one request per source. The sender chooses the resolution within its existing budget. A request never turns on a camera or starts a presentation.

If `join` includes `mediaRevision`, start at the returned value. Increment it for each new media state and reuse the same number on retries. The server ignores older or duplicate updates for that peer. If the field is absent, send updates in order and wait for each response.

| Action | Send with the peer and key |
| --- | --- |
| `poll` | Roster `version` and highest processed sequence `after`, starting at zero |
| `signal` | Destination `to` and `data` containing `description`, `candidate`, `restart`, `screenDetail` or `cameraDetail` |
| `media` | Boolean `mic`, `camera` and `screen` flags and the negotiated `mediaRevision` |
| `contacts` | Get members who can be invited |
| `ring` | Target member ID in `user` |
| `hand` | Boolean `raised` |
| `route` | Boolean `preferRelay`. Advertise `switchRoute` when joining. |
| `leave` | No additional fields |

When the roster reports `ringEnabled`, direct calls and individual invites can ring. A join that returns `keepalive: true` accepts `keepalive` with the same peer and key to renew a background call without consuming signals. On older servers a poll with `version: -1` and `after: 0` leaves the queue intact.

Poll continuously. A poll waits up to 12 seconds. HTTP 410 ends the session. Stop all capture tracks on leave.

A `ring` update on the account stream means the client should refresh `GET /calls`. Only the recipient sees `incoming`. Submit its ID as `invite` with `join` or `decline` on that room. An expired answer returns 410. Use `dismiss` with a missed call ID to remove it. Decline and dismiss do not require a peer.

`GET /notifications` lists the configured providers. Register each installation with `POST /notifications`. Use `DELETE /notifications` with its `device` identifier to revoke delivery. See [Push notifications](notifications.md).

### Activities in a call

When a movie completely covers the stage, a signed-in viewer can send `covered` for each hidden video source on a capable member connection. A visible picture-in-picture video keeps full detail. Restore `grid` or `full` as soon as the source is visible. This request affects only the receiving link and does not change microphone settings.

Check `choiceEnabled` and `watchEnabled` on join. Use the same call endpoint, peer, key and most recent room version. Pass the operation as `data.op` under action `choice` or `watch`. Join and poll include `choice` and `watch` for space members. A null value clears the corresponding session. The guest endpoint rejects both actions.

| Action | Operations |
| --- | --- |
| Both | `files` lists eligible Drive files. Pass a name filter and use the last ID as the exclusive `before` cursor when `more` is true. |
| `choice` | `preview` takes a file ID. `start` takes a question and two options, both labels or both file IDs. `vote` takes the choice ID and option 1 or 2. Only the initiator can call `close`, `publish` and `clear`. Publish accepts language `en` or `ru`. |
| `watch` | `start` takes `kind`, `source` and a position in seconds. Use a provider's canonical ID, the decimal Drive ID as a string or the empty string for a local file. `sync` carries the watch ID, increasing revision, position, playing flag and optional duration. `stop` takes the watch ID. |

Only the device controlling the movie sends playback changes. The server advances the clock between commands. Apply a response only if its version and session still match. Never send local file paths, player passwords or link query strings. See [Calls](calls.md) for user actions and privacy.

For **From my device**, check `watchStream` on join.

1. After confirmation, send `watch` with `op: "start"`, `kind: "stream"`, an empty `source`, `position: 0`, `size` in bytes and `mime`. Keep the selected file on this device.
2. The source sends `op: "next"` with the watch ID. An idle response means it can wait again. For a requested range, send exactly `limit` bytes as `application/octet-stream` to `POST …/rooms/{room}/call/playback/{view}/{offset}`. Use the watch ID for `view`. Offsets align to 512 KiB. A viewer who seeks away can make the request obsolete and the POST return 409.
3. A viewer in the call requests a single HTTP range from `GET …/rooms/{room}/call/playback/{view}`. Use the same signed-in session. An ID alone does not grant access. Stop requests when the watch ends, the host leaves or the host moves to another device.

For **Shared timer**, check `watchTimer`. Start with `kind: "timer"`, an empty `source`, a position in seconds and no duration. A paused-to-playing transition includes a three-second countdown. Subtract the remaining `countdown` seconds from elapsed time before advancing the position. Never send a URL or start a player in this mode.

## Pair a local device

A Nearby invitation contains a private address, a trust anchor and an optional one-use ticket. The native client validates the host for that connection. It installs no system-wide root.

The short Mac link includes the certificate fingerprint. Keep the host key and invitations private. See [Wi-Fi setup](sharing.md).

### Desktop controls

The local helper accepts `POST /local/sharing`, `/local/connect`, `/local/recents` and `/local/forget` on loopback. Send JSON and `X-Corona-Local: 1`.

Only the first owner or the local launcher can change the sharing listener. The helper keeps saved hosts separate from the server backup.

## Connect a service

Use `/spaces/{space}/integrations` as the owner. Each space supports up to 24 active connections. Creation returns credentials once.

[Integration setup](integrations.md) covers calendar subscriptions, GitHub signatures and the MCP connector. MCP supports `2025-11-25` initialization and `2026-07-28` discovery.

## Check availability

Outside the versioned API, `/healthz` reports liveness and `/readyz` checks the database. The server also serves `/docs` and `/openapi.json`.

See [server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events) and [iCalendar](https://www.rfc-editor.org/rfc/rfc5545) for the underlying formats.
