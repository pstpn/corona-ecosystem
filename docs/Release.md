# Corona 0.5.0

Return to your last conversation, run a group on your own domain and connect it to the services you use.

- Explore interactive message, search and call diagrams in English and Russian. Try sample requests locally or export the contract with `corona openapi`.
- The desktop sidebar remembers your last app and channel. Use the search shortcut to jump to a channel, plan an event or share a file.
- Calls adjust video limits by group size and individual connection quality. Data saver lowers outgoing video usage.
- The index groups terms by shared documents, handles common spelling differences and searches independent groups concurrently.
- Group owners can create [calendar subscriptions, GitHub webhooks and MCP tokens](Integrations.md).
- Self-hosting options include Docker with Caddy, a private upstream for an existing proxy and a systemd unit.

## Upgrade from 0.4

Stop the old server. Copy the full data directory. Start 0.5 on the same path. New tables are created automatically. Refresh browser tabs and check a conversation and attachment. For rollback, stop the new server and restore the original copy before running the previous binary.

## Distribution

The portable server and MCP command run on macOS, Linux and Windows for ARM64 and x86-64. The Mac app is a separate universal package. Native iOS and Android projects are available in the source tree. Mobile installation requires a signed build.

For this guide, visit `/docs` on your server or run `corona manual > Corona-Guide.html` in a shell with UTF-8 output.
