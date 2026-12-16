# Corona for Android

To join from a browser, open your invitation in Chrome. The native app supports Android 8 or later. To build it, use JDK 17, Android SDK 37 and the included Gradle wrapper.

## Build and install

Run these commands from the `android` directory. For the install step, connect a test device with USB debugging enabled or start an emulator.

```sh
./gradlew :app:lintDebug :app:assembleDebug
./gradlew :app:installDebug
```

The debug APK is written to `app/build/outputs/apk/debug/app-debug.apk`. Use `./gradlew :app:bundleRelease` to build an unsigned release bundle. Keep signing keys outside the repository.

## Connect

Paste a group invitation or your server’s HTTPS address. On the same Wi-Fi, scan the QR code created by the [host Mac](../docs/sharing.md#connect-over-wi-fi).

For an emulator test, start a temporary server on the development machine, then run `adb reverse tcp:7480 tcp:7480` in a second terminal. Choose **Local test server** in the debug app.

```sh
./corona -demo -listen 127.0.0.1:7480
```

## Calls

Keep the app in the foreground and use an up-to-date Android System WebView. **Listen only** requires no camera or microphone access. Voice and video modes ask for the corresponding permissions.

The call view loads `app/src/main/assets/call.html`. Native code sends the signaling requests and keeps credentials out of the web view. Run `node scripts/room.mjs` from the repository root after changing the shared call view.
