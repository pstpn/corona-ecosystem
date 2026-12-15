# Corona for Android

Corona supports Android 8 and later. Use JDK 17 and Android SDK 37. Run the included Gradle wrapper from this directory.

```sh
./gradlew :app:lintDebug :app:assembleDebug
```

The installable development package is `app/build/outputs/apk/debug/app-debug.apk`. Use a trusted HTTPS server or a Nearby code copied from the server owner. With a one-use invitation you can create your account directly on the phone.

Open search to find a message, person, event, channel or file in the current space. **Calls** opens the channel’s room. Use **Listen only** to join without camera or microphone access. Voice and video require the corresponding runtime permissions. Keep the app in the foreground and use an updated Android System WebView with WebRTC support.

The call view loads the bundled `app/src/main/assets/Call.html`. The native client exchanges signaling messages and retains the server credential. Run `node scripts/room.mjs` from the repository root after changing the shared web call view.

For an emulator-only smoke test start a local server with `-demo -listen 127.0.0.1:7480` and run `adb reverse tcp:7480 tcp:7480`. Use the local test shortcut in the debug emulator. Only loopback addresses allow plain HTTP. Pairing uses TLS with a connection-specific trust anchor.

Use `./gradlew :app:bundleRelease` to compile an unsigned bundle for your own release process. The repository has no production signing keys. Keep deployment keys private.
