# Security

## Report a problem

Use [private vulnerability reporting](https://github.com/pstpn/corona-ecosystem/security/advisories/new) when available. Include the Corona version, platform, deployment mode and a minimal reproduction with disposable accounts. If the private form is unavailable, request a private contact channel in an issue. Keep sensitive details out of public issues.

Remove credentials, invitation links, cookies, QR codes, hostnames and private messages from logs and screenshots.

## Choose a host

Corona is designed for small groups that trust their server operator. The operator can read messages, events, uploads and exports. Direct chats restrict access through group membership. Stored content has no end-to-end encryption.

- Serve a dedicated HTTPS origin. Keep the upstream private when using `-proxy`. The [deployment guide](docs/server.md) covers the reverse proxy and first-owner setup.
- Share the setup code and invitations privately. A new member can read the group’s earlier messages.
- Use test data in `-demo`. Anyone with local access can sign in to that temporary group.
- Keep host data, exports, connection bookmarks, private keys and signing profiles outside the source tree. Limit access to database files, backups and setup logs.
- Direct WebRTC connections can reveal network addresses to peers. Review [relay options](docs/relay.md) before calling across networks.

The web client caches its interface and the public guide for offline use. It never writes group API responses to the service worker cache. Sign out on shared devices to clear local drafts and end your session.

## Revoke access

An owner can revoke unused invitations and remove members. A password change invalidates the account’s other sessions and issued integrations. Revoke a leaked calendar link or connector in **Account → Integrations**. For a leaked GitHub webhook secret, recreate the connection and update the webhook on GitHub.

A restored backup can bring back earlier credentials. Recheck memberships, sessions and integrations after a restore. Revocation cannot recall copies already downloaded by a client.
