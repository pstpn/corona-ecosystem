# Corona

**0.11.0** brings offline movie nights to nearby phones and smoother playback when a viewer joins late.

## Try Watch nearby

1. **One clip, two iPhones.** Open **Watch nearby → Wi-Fi** on both phones. The host picks a video from Photos. The viewer selects **Join nearby**. Check the numbers and confirm the transfer. Playback starts after the temporary copy arrives.
2. **Both phones have the movie.** Choose Bluetooth on iPhone or open Watch nearby on Android 12 or later. Pick the same cut on both devices. Only timing and playback controls travel over Bluetooth.
3. **A room full of friends.** Start [local sharing](sharing.md) on a computer, connect the phones and share a video in a call.

## What changed in calls

- **[Watch together](calls.md)** opens with three choices. Pick a file on your device, paste a link or open Drive. Find the shared timer and separate copies under **More ways to watch**.
- **Playback sync** takes a fresh reading after a delayed start. Small differences settle with a gentle speed adjustment. Catch up appears when needed.
- **[Video services through your server](server.md)** is an optional HTTPS route for official video players. It is off by default. Online services still require internet access.

Watch nearby and the video relay are previews. Try a short recording first. Codec and player support depend on your devices and the provider.

## Upgrade an existing server

1. Wait until calls finish. Stop Corona and [back up the entire data directory](sharing.md).
2. Replace the server executable for the same operating system and processor. Keep the data path and service settings. Follow the [Linux service guide](linux.md) for systemd.
3. Restart the server. Check `/readyz`, sign in and open an existing file. Update the clients for the new playback controls.

## Downloads

[Latest published packages](https://github.com/pstpn/corona-ecosystem/releases/latest) · [Android APK](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-android.apk) · [Offline guide](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-guide.html)

On iPhone and iPad, use Safari or [build the iOS app in Xcode](https://github.com/pstpn/corona-ecosystem/tree/main/ios).
