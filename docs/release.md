# Corona 0.7.0

Two people can now share their screens side by side while keeping their cameras on. Everyone in the call can follow both presentations, including people joining from a phone.

## What changed

- **[Calls](calls.md)** keep camera video and screen sharing on separate tracks. Expand a screen to read small text. Stop sharing without leaving the call.
- **[Search](search.md)** catches more spelling mistakes and English–Russian keyboard mix-ups. Hosts can also enable local multilingual suggestions.
- **Navigation** reuses the active space while its connection is healthy. Event responses have distinct colors. The Pearl ring reacts as you hold it in the apps and on the website.
- **[Server setup](server.md)** prints a connection link after the readiness check. A fresh database now creates its tables in one transaction.

## Upgrade an existing server

For systemd, follow the [Linux service backup and upgrade commands](linux.md).

1. Stop Corona and [back up the entire data directory](sharing.md).
2. Replace the server executable with the new one for the same operating system and processor. Keep the data path and service settings. The Linux installer is for new hosts.
3. Restart the server. Check `/readyz`, sign in and open an existing file.

For Docker Compose, keep the same project directory, `.env` and volumes. Check out the release tag and rerun your original Compose command with `--build`. To roll back, stop the new service and restore the backup before starting the previous version.

## Downloads

[Download Corona 0.7.0](https://github.com/pstpn/corona-ecosystem/releases/tag/v0.7.0) or save the [offline guide](https://github.com/pstpn/corona-ecosystem/releases/download/v0.7.0/corona-guide.html). For simultaneous camera and screen video, update the server and clients. Older clients receive one video stream per presenter.
