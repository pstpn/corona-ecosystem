# Corona 0.6.0

This release adds an installer for Linux servers, fixes the Russian iPhone call screen and brings the Pearl color scheme to the app and guide.

## What changed

- Holding the ring changes its color and sound without selecting nearby text. Each app still has its own accent.
- The [installation guide](install.md) separates joining a group, installing the Mac app and hosting a server. The [full architecture diagram](architecture.md) is available offline.
- The server reuses compression buffers and can send a compressed API specification. If a conversation pauses during an upload, the server discards the unfinished file.

## Upgrade an existing server

1. Stop Corona and [back up the entire data directory](sharing.md).
2. Replace the server executable with the new one for the same operating system and processor. Keep the data path and service settings. The Linux installer is for new hosts.
3. Restart the server. Check `/readyz`, sign in and open an existing file.

For Docker Compose, keep the same project directory, `.env` and volumes. Check out the release tag and rerun your original Compose command with `--build`. To roll back, stop the new service and restore the backup before starting the previous version.

## Downloads

[Get the release](https://github.com/pstpn/corona-ecosystem/releases/tag/v0.6.0) or save [corona-guide.html](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-guide.html) for offline use. All release filenames use lowercase. Update any scripts that refer to the old filenames.
