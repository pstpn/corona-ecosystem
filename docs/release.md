# Corona 0.9.0

Join a call from your phone and computer at the same time, or use the same account in two different channels. Hanging up on one device keeps the other connected.

## What changed

- **[Calls](calls.md)** support up to six connected devices per channel. Retrying the same join keeps your place without taking another one.
- **[Server usage](account.md)** explains how connections are counted. One account on two devices uses two places in a call.
- **[Setup guides](install.md)** show numbered steps for your device or hosting method, with separate paths for a domain, public IP, SSH tunnel and service upgrades.

Upgrade the server first. Existing 0.8.0 clients can then join simultaneously. Updated clients label a second connection as **Your other device**.

## Upgrade an existing server

For systemd, follow the [Linux service backup and upgrade commands](linux.md).

1. Stop Corona and [back up the entire data directory](sharing.md).
2. Replace the server executable with the new one for the same operating system and processor. Keep the data path and service settings. The Linux installer is for new hosts.
3. Restart the server. Check `/readyz`, sign in and open an existing file.

For Docker Compose, keep the same project directory, `.env` and volumes. Check out the release tag and rerun your original Compose command with `--build`. To roll back, stop the new service and restore the backup before starting the previous version.

## Downloads

[Mac and servers](https://github.com/pstpn/corona-ecosystem/releases/tag/v0.9.0) · [Android APK](https://github.com/pstpn/corona-ecosystem/releases/download/v0.9.0/corona-android.apk) · [Offline guide](https://github.com/pstpn/corona-ecosystem/releases/download/v0.9.0/corona-guide.html)

On iPhone and iPad, open the invitation in Safari or [build the app in Xcode](https://github.com/pstpn/corona-ecosystem/tree/v0.9.0/ios).
