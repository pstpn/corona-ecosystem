# Corona for Android

[Download the signed APK](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-android.apk) for Android 8 or later.

To join from a browser, open your invitation in Chrome. The native app supports Android 8 or later. To build it, use JDK 17, Android SDK 37 and the included Gradle wrapper.

## Build and install

Run these commands from the `android` directory. For the install step, connect a test device with USB debugging enabled or start an emulator.

```sh
./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
./gradlew :app:installDebug
```

The debug APK is written to `app/build/outputs/apk/debug/app-debug.apk`. Use `./gradlew :app:bundleRelease` to build an unsigned release bundle. Keep signing keys outside the repository.

## Connect

Open a full invitation or enter the server’s HTTPS address. For an existing account, enter the server address and sign in. The QR scanner accepts HTTPS invitations and [local Wi-Fi invitations](../docs/sharing.md#connect-over-wi-fi).

For an emulator test, start a temporary server on the development machine, then run `adb reverse tcp:7480 tcp:7480` in a second terminal. Choose **Local test server** in the debug app.

```sh
./corona -demo -listen 127.0.0.1:7480
```

### Two-screen test

1. Start the [mobile call fixture](../bench/call-delivery.md#receive-two-screens-on-a-phone) instead of the standalone demo server. Pick an expendable emulator from `adb devices`.
2. Set `SERIAL` to that emulator and forward both the app and relay ports.

```sh
SERIAL=emulator-5554
adb -s "$SERIAL" reverse tcp:7480 tcp:7480
adb -s "$SERIAL" reverse tcp:7482 tcp:7482
```

3. Open **Local test server → Open demo → Calls → Listen only**. Expand one presentation, zoom in, choose the second presenter and return to the grid. Rotate the device and check both moving documents.
4. Minimize the call, go Home, reopen Corona, return to the call and leave. Check the device count in the fixture terminal. Remove the temporary forwarding rules.

```sh
adb -s "$SERIAL" reverse --remove tcp:7480
adb -s "$SERIAL" reverse --remove tcp:7482
```

## Optional call notifications

The default build uses in-app ringing. For Firebase Cloud Messaging, register `org.pstpn.corona` in your project and create the ignored file `app/src/push/res/values/firebase.xml` with the Android client settings. Keep the server’s service account out of the app.

```xml
<resources>
  <string name="google_app_id" translatable="false">APP_ID</string>
  <string name="gcm_defaultSenderId" translatable="false">PROJECT_NUMBER</string>
  <string name="project_id" translatable="false">PROJECT_ID</string>
  <string name="google_api_key" translatable="false">ANDROID_CLIENT_API_KEY</string>
</resources>
```

Build with `./gradlew -PcoronaPush=true :app:assembleDebug`. [Set up FCM](../docs/notifications.md#android) for the same project. Enable **Notifications** and **Incoming calls** in the account screen. The registration callback supplies the [installation ID](https://firebase.google.com/docs/cloud-messaging/migrate/tokens-to-fids). On Android 12 or later, the notification uses the system call style. Earlier versions get answer and decline actions.

## Chat

Swipe left or right to reply. With the quote visible and the field empty, tap the microphone to answer by voice or **+** to attach a file. Double-tap text to toggle a heart. Tap a quote to see the original, or use the magnifying glass in the header to search. Hold your text to edit or delete it. Each channel keeps its own draft in memory. Signing out clears drafts.

Tap **+** to choose **Photos and videos**, **Files** or **Camera** if available. Check the preview and destination before sending. The app uses the system photo picker and a temporary private file for camera capture. Cancelling leaves the conversation unchanged.

To record a voice message, tap the microphone to the right of the empty message field. Allow microphone access if prompted. Tap **Stop recording**, then play the recording to check it. Tap **Send** or discard it. When you type, **Send** takes the microphone’s place. Finish or cancel a text reply before recording.

Open a video in Chat, Drive or the attachment preview. The controls sit at the bottom of the frame. In Chat, tap the speech bubble on a recording or video to [read the transcript](../docs/chat.md#read-speech-from-a-recording-or-video). The first use offers a 39 MB language pack. Recognition runs on the device. Playback and audio decoding use the codecs available on that device.

[Workspace](app/src/main/java/org/pstpn/corona/Workspace.kt) handles navigation. [Chat history](app/src/main/java/org/pstpn/corona/ChatHistory.kt) keeps older results separate from new arrivals. [Draft tests](app/src/test/java/org/pstpn/corona/MessageDraftTest.kt) cover retries, edits and channel changes.

## Calls

Use a current Android System WebView. **Call** asks for the microphone. The camera starts separately. **Listen only** needs no capture permissions.

An ongoing foreground service supports audio outside the app. Its notification returns to the call or ends it. The system can stop the camera when locked. Re-enable video when you return. The default build receives new calls while open. Calls to a closed app require the Firebase build and server configuration.

The call view loads `app/src/main/assets/call.html`. Native code sends the signaling requests and keeps credentials out of the web view. Run `node scripts/room.mjs` from the repository root after changing the shared call view.

[Uninstall the app](../docs/uninstall.md#iphone-ipad-and-android)
