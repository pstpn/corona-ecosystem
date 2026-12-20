# Corona

Direct calls ring, and channel calls stay quiet unless someone invites you. You can answer a call from a different space without leaving your current conversation.

## What changed

- **[Calls](calls.md)** now include a private camera and microphone check, missed calls, hand raising and hold-to-talk on a keyboard. In a busy room, expanding a shared screen requests more detail for your connection.
- **[Spaces](spaces.md)** are searchable from every mobile tab and with Ctrl+Shift+K or ⌘⇧K on a computer.
- **[Corona Desktop](https://github.com/pstpn/corona-ecosystem/tree/main/desktop)** runs on macOS, Windows and Linux. Each server has its own window and session.
- **[Notifications](notifications.md)** work while connected. Phone alerts with the app closed require provider credentials and a compatible client. The default installation needs neither.

## Upgrade an existing server

1. Wait until calls finish. Stop Corona and [back up the entire data directory](sharing.md).
2. Replace the server executable for the same operating system and processor. Keep the data path and service settings. Follow the [Linux service guide](linux.md) for systemd.
3. Restart the server. Check `/readyz`, sign in and open an existing file. Update the clients for the new call controls.

Schema 4 adds session-scoped notification registrations. To roll back, restore the backup before starting the previous version. For Docker Compose, keep the same project directory, `.env` and volumes.

## Downloads

[Latest published packages](https://github.com/pstpn/corona-ecosystem/releases/latest) · [Android APK](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-android.apk) · [Offline guide](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-guide.html)

On iPhone and iPad, use Safari or [build the iOS app in Xcode](https://github.com/pstpn/corona-ecosystem/tree/main/ios).
