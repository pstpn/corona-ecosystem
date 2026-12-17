# Corona 0.8.0

Swipe right to reply on iPhone and Android. Tap a quote to jump to the original message. Each channel keeps its own draft in memory until you sign out or quit the app.

## What changed

- **Chat** keeps the last message above the iPhone keyboard as you type a longer reply or rotate the phone.
- **[Invitations](sharing.md)** now include a QR code you can scan from the browser. If you already joined, sign in with your existing account.
- **[Calls](calls.md)** try to resume playback when you return to the app. If a call stalls, you can check whether the host has configured a TURN relay.
- **[Server](server.md)** administrators can see server usage. Run `corona setup-code` on the host to get the code for the first account.

## Upgrade an existing server

For systemd, follow the [Linux service backup and upgrade commands](linux.md).

1. Stop Corona and [back up the entire data directory](sharing.md).
2. Replace the server executable with the new one for the same operating system and processor. Keep the data path and service settings. The Linux installer is for new hosts.
3. Restart the server. Check `/readyz`, sign in and open an existing file.

For Docker Compose, keep the same project directory, `.env` and volumes. Check out the release tag and rerun your original Compose command with `--build`. To roll back, stop the new service and restore the backup before starting the previous version.

## Downloads

[Mac and servers](https://github.com/pstpn/corona-ecosystem/releases/tag/v0.8.0) · [Android APK](https://github.com/pstpn/corona-ecosystem/releases/download/v0.8.0/corona-android.apk) · [Offline guide](https://github.com/pstpn/corona-ecosystem/releases/download/v0.8.0/corona-guide.html)

On iPhone and iPad, open the invitation in Safari or [build the app in Xcode](https://github.com/pstpn/corona-ecosystem/tree/v0.8.0/ios).
