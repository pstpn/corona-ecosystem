# Corona

**0.12.0** lets you record a voice message, listen before sending and read speech from audio or video right in chat. Your device runs the transcription.

## Read a recording

1. In [Chat](chat.md), select the speech bubble on a recording or next to the full-screen button on a video.
2. On first use, download the 39 MB speech pack. Corona takes you back to the recording.
3. The text appears below the message. Select the bubble again to hide it. If the language is wrong, choose **Transcript language** in the message menu.

The pack supports Russian, English and Ukrainian for clips up to 10 minutes long. Download it ahead of time or remove it under [Account → Transcription](account.md).

## Chat and calls

- **Chat**. Swipe right to reply. Hold your text to edit or delete it. If another device has already changed it, Corona prompts you to reopen the latest version.
- **Voice messages**. Tap the microphone to the right of the empty message field. Stop, listen and select **Send** when ready. Uploaded audio files keep their title and full-width timeline.
- **[Calls](calls.md)**. Tap Space to toggle your microphone. While muted, hold Space to speak and release to mute again. Move your camera preview to a different corner or minimize the call to the header.

## Watch nearby on two iPhones

If only the host has the movie, turn on Wi-Fi on both phones. In **Watch nearby**, the host picks a file and the viewer scans the code. After confirmation, the viewer receives the movie in chunks. Update both apps first. If you both have the movie, you can [sync playback over Bluetooth](calls.md).

## Upgrade an existing server

1. Wait until calls finish. Stop Corona and [back up the entire data directory](sharing.md).
2. Replace the server executable for the same operating system and processor. Keep the data path and service settings. Follow the [Linux service guide](linux.md) for systemd. The first launch adds a table of voice message markers and leaves existing files in place.
3. Restart the server. Check `/readyz` and open existing messages and attachments. Update the phone apps. Browsers and Corona Desktop load the interface from the server you connect to.

## Downloads

[Apps and servers](install.md) · [Android APK](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-android.apk) · [Offline guide](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-guide.html) · [SHA-256](https://github.com/pstpn/corona-ecosystem/releases/latest/download/sha256sums.txt)

On iPhone and iPad, use Safari or [build the iOS app in Xcode](https://github.com/pstpn/corona-ecosystem/tree/main/ios). The Mac apps have local signatures without Apple notarization. The Windows build has no publisher signature.
