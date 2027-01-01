# Corona

**0.13.0** lets you send several messages in a row, answer with a recording or file, and pick up a draft after a call.

## Try it in chat

1. **Reply by voice.** Swipe a message left or right. Tap the microphone to the right of the empty field, stop recording and listen back. Tap **Send**. If you cancel the recording, the quote stays in place.
2. **Reply with a file.** Select the original message and tap **+**. If you have already typed text, the quote stays with your draft.
3. **React with a heart.** Double-tap text on a phone. Repeat to remove the heart. Hold the message for other reactions, editing and deletion.
4. **Send a few messages.** Corona sends them in order within each channel. If one fails, select **Retry** beside it.

New recordings can show their duration and waveform before playback. Tap the **Transcribe** bubble to read what was said. [More about voice messages](chat.md).

## Calls and navigation

- Minimize a call to the header, open your conversation and tap **Return to call**. Your draft stays in chat.
- Tap the space name to switch channels or find someone. Phone tabs keep unread counts without an extra dot below the active tab.

## Watch nearby on two iPhones

If only the host has the movie, turn on Wi-Fi on both phones. In **Watch nearby**, choose the file and scan the host’s code on the second phone. If both phones have the movie, you can [sync playback over Bluetooth](calls.md).

## Upgrade

1. Wait for calls and transfers to finish. Stop the server and [back up the entire data directory](sharing.md).
2. Replace the server executable for your platform and restart with the existing settings. On first launch Corona adds a table for audio durations and waveforms. [Linux service guide](linux.md).
3. Check `/readyz`, message history and attachments. Update the mobile apps. File replies require server 0.13.0. Browsers and Corona Desktop load the interface from the server.

## Downloads

[Apps and servers](install.md) · [Android APK](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-android.apk) · [Offline guide](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-guide.html) · [SHA-256](https://github.com/pstpn/corona-ecosystem/releases/latest/download/sha256sums.txt)

On iPhone and iPad, use Safari or [build the iOS app in Xcode](https://github.com/pstpn/corona-ecosystem/tree/main/ios). The Mac apps have local signatures without Apple notarization. The Windows build has no publisher signature.
