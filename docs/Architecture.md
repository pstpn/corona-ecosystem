# System architecture

One Go process serves the web interface, HTTP API and live updates. It keeps persistent data on one writable volume. Phones use the same API.

![How clients reach Corona, storage and other callers](architecture.svg)

## A message

1. A client submits text and a retry identifier. The server verifies the session, membership and channel.
2. SQLite commits the message. Repeated sends with the same client identifier reuse the stored result.
3. The server signals a change over server-sent events. Connected clients fetch the new rows. A reconnect refreshes the current view.

## Data on disk

SQLite in WAL mode holds accounts, memberships, messages, file metadata, invitations and events. Original uploads live in `objects/`. Back up the entire [data directory](Sharing.md) while stopped.

## Data in memory

Presence, call negotiation and temporary relay credentials are process-local. The Rust [search engine](Index.md) runs in WebAssembly and keeps a bounded cache of per-space indexes. It rebuilds from the server’s own content.

## An audio or video call

The server checks who may join and exchanges connection information. Devices send encrypted WebRTC media directly when possible. A TURN relay can carry media across restrictive networks. See [call setup](Relay.md).

## Trust and capacity

Run one active writer per data directory. Multiple replicas would need a shared event and signaling layer. This release targets small trusted groups. A server operator can access stored messages and uploads. HTTPS protects the connection. Stored group content has no end-to-end encryption.
