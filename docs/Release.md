# Corona 0.5.0

You can now move between a conversation, a file and an event from the same search field. Each app opens its own help chapter.

## What changed

- Select the channel name during a [call](Calls.md) to check your connection and switch input devices. Automatic quality adjusts each outgoing video separately.
- Search groups related terms in a [Rust index](Index.md). Use **⌘ K** or **Ctrl K** to find messages, people and attachments.
- Owners can [share a calendar, connect GitHub or create a read-only MCP token](Integrations.md).
- [Deploy](Server.md) with Compose and Caddy, an existing proxy or systemd. The server includes an offline guide, interactive diagrams and an API explorer.

## Upgrade from 0.4

Stop the old server. [Back up the full data directory](Sharing.md). Start 0.5 on the same path. It creates the new tables automatically.

Refresh browser tabs. Verify sign-in, a conversation and a file. To roll back, stop the new server and restore the original copy before starting 0.4.

## Distribution

The portable server and MCP command run on macOS, Linux and Windows for ARM64 and x86-64. The Mac app is a separate universal package. iOS and Android projects are available in the source tree. Mobile installation requires a signed build.

Open `/docs` on your server or run `corona manual > Corona-Guide.html` in a shell with UTF-8 output.
