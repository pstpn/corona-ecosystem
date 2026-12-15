# Corona v1 protocol

## Transport and identity

All API paths below are relative to `/api/v1`. Requests and responses are UTF-8 JSON except downloads, server-sent events and raw file uploads. Numeric IDs belong to one server. Timestamps are Unix milliseconds. An error carries an HTTP status and an `error` string. A creation normally returns HTTP 200 and the new `id`. Empty success responses use `{"ok":true}`.

Start at `GET /status` for `needsSetup`, `setupCodeRequired`, `demo`, `version`, `signedIn` and `maxUpload`. The first account chooses the first space name. Further accounts require a one-use invitation. The browser uses an HTTP-only session cookie. Native apps send `X-Corona-Client: native` and receive an opaque token on successful registration or sign-in. Send it as `Authorization: Bearer <token>`. Use a protected connection outside localhost. The server stores token digests and password hashes.

| Method | Path | Fields or result |
| --- | --- | --- |
| POST | `/register` | `handle`, `name`, `password` plus `space` and possibly `setup` for the first owner, or `invite` for a new member |
| POST | `/login` | `handle`, `password` |
| POST | `/logout` | Revokes the current session |
| POST | `/password` | `current`, `password`. Revokes other sessions |
| GET | `/me` | `user`, `spaces` and the Nearby connection string if enabled |
| PATCH | `/me` | `name` |
| POST | `/preview` | `invite`. Returns basic space information without consuming the invitation |
| POST | `/join` | `invite`. Consumes the ticket inside a transaction |
| GET | `/pair` | Current server code and QR image when Nearby is enabled |
| POST | `/spaces` | `name`, optional `about` and `color` from 0 to 5 |
| GET | `/watch` | Stream of membership-filtered invalidations |
| GET | `/calls` | Live channel calls visible to this user across spaces, with `limit` and `calls` |

The next paths start with `/spaces/{spaceID}`. All require membership. Authorization is checked when retrieving the content. The server uses ordinary SQLite tables, with uploaded bytes held in the adjacent `objects` folder.

| Method | Suffix | Behavior |
| --- | --- | --- |
| GET | empty | Space, people, rooms, files, events and responses |
| PATCH | empty | Owner updates name, description and color |
| POST | `/invites` | Owner creates one single-use ticket, valid seven days. Returns `invite` and `expires`. With Wi-Fi sharing active it also returns `mac`, `nearby` and `image` |
| DELETE | `/invites` | Revoke all outstanding tickets for the space |
| DELETE | `/members/{user}` | Owner removes a member, or a member leaves |
| POST | `/direct` | `user` identifies another current group member. The unique pair gets a separate space and channel |
| POST | `/pause` | `paused` is a Boolean. Each participant controls their own pause, and either pause blocks writes |
| POST | `/rooms` | `name` creates a channel visible to the entire group |
| GET | `/calls` | Live calls in this space only |
| POST | `/rooms/{room}/call` | Join, leave, poll or signal in a live call |
| POST | `/search` | `query`, optional `kind` and Boolean `related` |
| GET | `/rooms/{room}/messages` | Optional `before`, `after` numeric cursors and `q` text filter. Returns up to 60 messages in chronological order, plus `more` |
| POST | `/rooms/{room}/messages` | `text` up to 8,000 characters, optional `reply` message ID and `client` string for safe retries |
| POST | `/rooms/{room}/read` | `last` is the last message the reader reached. The marker only moves forward |
| PATCH | `/messages/{id}` | The author updates `text` |
| DELETE | `/messages/{id}` | Author or space owner. Underlying files and events remain |
| POST | `/messages/{id}/react` | Toggle an `emoji` from the six app reactions |
| POST | `/files?name={encodedName}&room={room}` | Send a raw binary body, up to 64 MiB. Omit room for the first channel |
| GET | `/files/{id}` | Original attachment. Add `?preview=1` for inline display of supported image, audio and video types |
| DELETE | `/files/{id}` | Uploader or owner. Removes the file and automatic announcement |
| POST | `/events` | `title`, `start`, `end`, optional `location`, `details` and `room`. Creates an announcement and marks the organizer as going |
| PUT | `/events/{id}` | Replace event details |
| DELETE | `/events/{id}` | Organizer or owner cancels |
| POST | `/events/{id}/rsvp` | `status` is `going`, `maybe` or `declined` |
| GET | `/calendar.ics` or `/events/{id}/calendar.ics` | Download a calendar snapshot |
| GET | `/export` | Owner or direct participant downloads JSON, iCalendar and the original files in a ZIP |

## Search

`POST /spaces/{spaceID}/search` accepts a nonblank `query` of at most 180 characters. The `kind` filter is `all`, `message`, `event`, `channel`, `file` or `person`. Set `related` to true to include related results. The service rechecks membership before returning a result. An HTTP 409 during a concurrent edit means that the request can be repeated.

A response carries `documents`, `total`, `results`, `elapsedMicros` and `coverage`. Each result includes `kind`, `id`, `room`, `title`, `detail`, `date`, `related`, `score` and `cosine`. Use the record ID to fetch the original. `coverage` includes `shards`, `probed`, `sets`, `source`, `cached` and `limited`. See the [search guide](Search.md) for indexing limits and evaluation.

## Call exchange

All actions are POST bodies at `/spaces/{spaceID}/rooms/{room}/call`. Signaling is scoped to the current session, space and room. Only one device per account may participate at a time. Up to six members may join. A paused direct conversation rejects new call activity.

| Action | Fields and response |
| --- | --- |
| `join` | A per-attempt `device` string and Boolean `mic`, `camera` and `screen` flags. Reuse the device ID when retrying a lost response. Returns `id`, `peer`, private `key`, `since`, `version`, `peers`, `iceServers` and `relayOnly` |
| `poll` | Send `peer` and `key`, the latest roster `version` and `after`, the highest processed signal sequence. Starts at zero. Returns `version`, `peers` and `signals` after a change or up to 12 seconds |
| `signal` | Send `peer`, `key`, destination `to` and a `data` object with a WebRTC `description`, `candidate` or `restart`. A poll returns these as `seq`, `from` and `data` |
| `media` | Send `peer`, `key` and all three Boolean media flags |
| `leave` | Send `peer` and `key` to release the place and integrated relay credentials |

Poll continuously during the call. A participant becomes stale after 42 seconds of inactivity. Roster queries and a five-second sweep clear stale entries. Room signaling is transient and bounded to 160 queued messages per recipient, 48 KiB per payload. HTTP 410 ends the current participant session. On leave, close the peer connections and stop every local capture track. Use [the call guide](Calls.md) to choose connectivity settings.

## Synchronization

Keep one event stream open per active client. Each data line carries a JSON object with `kind` and optional space, room, item or actor IDs. The stream starts with `ready`. `message` means to request messages after the last known ID. `change` covers edits, removals and reactions. `files`, `events`, `rooms`, `members` and `space` refresh the relevant data. `call` refreshes the authorized roster. `sharing-on` and `sharing-off` update the local network controls for the host. `removed` tells a user to refresh memberships and leave an inaccessible view.

The stream does not retain a delivery cursor. On reconnect, fetch current membership and a fresh snapshot before updating the display. Retry after network interruptions. Reuse the same per-user `client` value when retrying a message whose response was lost.

## Pairing

An optional listener exposes the native API over TLS on one private IPv4 address. A pairing string contains `corona://` followed by the server’s address and port, a slash, then the URL-safe base64 DER of its public certificate authority without padding. A guest invitation adds a hash sign and the one-use ticket. An app checks the host and the supplied trust anchor for that connection. It does not install a system-wide root. The Mac guest opens a temporary loopback interface and forwards only API requests to the paired address. Its sign-in credentials stay in the local helper process behind an HTTP-only cookie. Disconnecting ends the helper. The host retains the private material in `nearby.pem`. Keep it out of source control. For users on different networks use normal trusted HTTPS instead.

The Mac shortcut uses `corona://join/` plus unpadded base64url. Its binary payload contains a four-byte private IPv4 address, two-byte big-endian port, the SHA-256 digest of the local CA certificate, optionally 24 ticket bytes, then four bytes of SHA-256 over the preceding payload to detect copy mistakes. The checksum has no trust role. The TLS listener in 0.3 and later includes its root in the chain. For compact invites the guest verifies the pinned root, CA signature, validity, leaf chain, IP address and server usage before making API requests. Full invitations use the original embedded CA and remain compatible with older hosts and phone clients. A `.corona` file contains only the invitation text.

### Local desktop controls

These POST requests are scoped to a loopback browser, require JSON and the `X-Corona-Local: 1` header, and check the request origin. The desktop controls are unavailable on the Wi-Fi API and public HTTPS hosts. Guest connections have a separate loopback web origin. The guest helper supplies the UI locally and only forwards requests to its pinned host. It filters headers and cookies in both directions.

| Endpoint | Behavior |
| --- | --- |
| `/local/sharing` | `action` is `status`, `start` or `stop`. Optional `ip` must be a current physical interface. The first owner in the local browser or the Mac launcher holding its own ephemeral control key can inspect, start or stop sharing |
| `/local/connect` | Supply a full or compact Wi-Fi `code` or a previously saved `id`. Returns a verified local guest URL |
| `/local/recents` | Lists saved connections by server identifier, address and display name. Excludes tickets, session salts and credentials |
| `/local/forget` | Supply `id` to remove the saved connection and close its local window |

The Mac launcher supplies a private `Connections` folder separate from the server backup. It contains a local device key and up to six host bookmarks without invitation tickets. Guest session tokens live in HTTP-only cookies sealed with AES-GCM using the local key, the server identity and a per-connection salt. Forgetting the connection discards its salt. Sign out to revoke the session at the host. Neither a password nor a bearer token is stored in the bookmark list.

Server-side content is readable to an administrator. A copied invitation grants membership until used, revoked or expired. A pairing string without a ticket still requires sign-in. Never send a password as a URL component.

## Reference points

The calendar writer follows [iCalendar](https://www.rfc-editor.org/rfc/rfc5545) for text escaping, line folding and UTC dates. Web updates use [server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events). Password handling and browser session choices use the [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) and [session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) guidance. Local discovery uses explicit addresses. See [Android local network permissions](https://developer.android.com/privacy-and-security/local-network-permission) and [Apple local network privacy](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy).
