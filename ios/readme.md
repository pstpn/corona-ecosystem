# Corona for iPhone and iPad

To join a group in Safari, open the owner’s invitation. To build the native app, use Xcode on a Mac. The app supports iOS and iPadOS 17 or later.

## Run in Simulator

1. Start the server on the Mac with `./corona -demo`.
2. Open `Corona.xcodeproj`. Select the Corona scheme and an iPhone or iPad simulator, then run the app.
3. Choose **Connect to Corona on this Mac** and **Open demo**.

If you used a different local port, paste the address printed by the server.

## Install on your device

1. Connect the device to your Mac and select it as the run destination in Xcode.
2. Under **Signing & Capabilities**, choose your team and a bundle identifier available to your account.
3. Follow Xcode’s prompts to pair the device and enable Developer Mode if needed. Build and run the Corona scheme.
4. Paste an invitation or the HTTPS address of your server. To connect over the same Wi-Fi, [enable local sharing](../docs/sharing.md#connect-over-wi-fi) on the Mac first.

Keep provisioning profiles, developer credentials and exported archives outside the repository. See [Apple’s membership comparison](https://developer.apple.com/support/compare-memberships/) for device testing and distribution.

## Optional call notifications

Use the default target for in-app ringing. For PushKit and CallKit, enable Push Notifications for your App ID, use a matching provisioning profile and apply `ios/config/push.xcconfig` to the Corona target only. The file adds VoIP, remote notification and audio background modes. Set `CORONA_APS_ENVIRONMENT` to match the profile. Keep the signing identity and team local.

[Configure the server](../docs/notifications.md#iphone-and-ipad) with the same bundle identifier. In the app, open **Spaces → Account** and enable **Notifications** and **Incoming calls**. The first call after a locked cold launch may require unlocking before it can join. Test with two accounts on physical phones.

## Chat

Swipe left or right to reply. With the quote visible and the field empty, tap the microphone to answer by voice or **+** to attach a file. Double-tap text to toggle a heart. Tap a quote to visit the original message. Hold your text to edit or delete it. Switching channels keeps the text and quote in memory. Signing out clears all drafts.

Tap **+** for **Photos and videos** or **Files**. On a device with a camera, choose **Camera** to take a photo outside a call. Verify the destination and preview, then tap **Send**. Cancelling keeps the draft intact.

Tap a video to open it. Use the controls at the bottom to seek or switch to full screen. In chat, select the speech bubble on a recording or video to [read the transcript](../docs/chat.md#read-speech-from-a-recording-or-video). The first use offers a 39 MB language pack. Recognition runs on the device.

To record a voice message, tap the microphone to the right of the empty message field. Allow microphone access if prompted, then tap **Stop recording** when finished. Listen to the result, then choose **Send** or discard it.

[Chat](Corona/Chat.swift) tracks the visible messages. [MessageComposer](Corona/MessageComposer.swift) owns draft state and retries. [Hub](Corona/Hub.swift) handles sign-in, membership, history and live updates.

## Calls

In **Calls**, choose **Listen only** to join without using the microphone or camera. The audio background mode keeps ongoing calls eligible for playback when the screen locks. WebKit may stop the camera. Open **Call settings** → **Audio** to switch between the speaker and available inputs. Incoming calls while closed need the push target configuration. WebKit loads `Corona/call.html`. Native code handles the server credentials and forwards signaling requests.

Build with Xcode 27 or later for full-display sharing on iOS 27. Start a call, tap **Share screen**, and confirm the system picker. ScreenCaptureKit sends only video frames to the local call view. The camera and voice have their own controls. Earlier systems and builds without ScreenCaptureKit can watch a presentation.

The share button stays in the toolbar. Corona checks recording availability each time you tap it. If the simulator cannot capture a display, it explains how to try on a physical device. To check a real grant, cancel the picker once, reopen it, share a test document, turn the phone both ways and verify the image on another participant's device. Stop the share and confirm that the camera and call remain connected.

Open a photo from Chat or Drive to zoom. The viewer deletes its local copy when closed. Use **Share** explicitly to export the original.

## Development

Run `node scripts/room.mjs` from the repository root after changing the shared call screen. The project is checked in. If you add or move source files, regenerate it with `xcodegen generate` from this directory. Keep signing settings local when regenerating the project.

## Test in Simulator

From the repository root, build a disposable demo server. Leave it running while you test.

```sh
mkdir -p build
go build -o build/corona .
./build/corona -demo -listen 127.0.0.1:7480
```

In a second terminal, choose a simulator available on your Mac.

```sh
xcodebuild -project ios/Corona.xcodeproj -scheme Corona \
  -destination 'platform=iOS Simulator,name=iPhone 15 Pro' \
  -parallel-testing-enabled NO -only-testing:CoronaUITests/CoronaUITests test
```

The edited-invitation test needs its own fresh server. In a separate terminal, run `./build/corona -listen 127.0.0.1:7481 -data "$(mktemp -d)"`. It creates two test accounts. Never point it at personal data.

```sh
TEST_RUNNER_CORONA_TEST_INVITATIONS=1 xcodebuild \
  -project ios/Corona.xcodeproj -scheme Corona \
  -destination 'platform=iOS Simulator,name=iPhone 15 Pro' \
  -parallel-testing-enabled NO \
  -only-testing:CoronaUITests/PhoneInviteTests/testEditedInvitationJoinsTheSelectedSpace test
```

Stop the test servers with **Ctrl+C**. Remove the disposable invitation directory when you finish. The separate QR test skips unless you supply a loopback-only `PhoneInvite.png` fixture.

### Two-screen test

1. Start the [mobile call fixture](../bench/call-delivery.md#receive-two-screens-on-a-phone) with five browser peers.
2. Run the command below in a second terminal. Change the destination to an available test simulator. For two browser peers, set `TEST_RUNNER_CORONA_TEST_PRESENTATIONS=3`.

```sh
TEST_RUNNER_CORONA_TEST_PRESENTATIONS=6 xcodebuild \
  -project ios/Corona.xcodeproj -scheme Corona \
  -destination 'platform=iOS Simulator,name=iPhone 15 Pro' \
  -parallel-testing-enabled NO \
  -only-testing:CoronaUITests/CoronaUITests/testConcurrentPresentations test
```

3. Check the two documents, the enlarged view and the grid after returning from the Home Screen. The simulator joins in listen-only mode. The test verifies both landscape directions, the return to portrait and the positions of the share and hangup controls. For the Russian version, start the fixture with `MOBILE_LANGUAGE=ru` and set `TEST_RUNNER_CORONA_TEST_LANGUAGE=ru` on the same command as `xcodebuild`.

### Check delivery after a pause

The display sender holds one unencoded change while WebKit finishes the previous frame. A newer change replaces it. Pausing discards that image immediately. This keeps the last change to a static page visible even if the next capture notification has no new pixels.

The camera uses capture timestamps to keep a steady rate despite small delays in frame delivery. The checks include rounded 24 Hz timestamps, faster sources, long pauses and a clock reset.

When presenting with a camera budget of at most 180p and 12 fps, the native camera can send a 320×240 JPEG to the call view at 12 fps from a 640×480 source. The capture session and the native Picture in Picture preview keep their original settings. The bridge restores full frames on local camera enlargement, on a larger camera budget or when the presentation stops.

1. Pick a disposable simulator from `xcrun simctl list devices available` and export its identifier as `SIMULATOR_ID`.
2. From the repository root, run the mailbox checks. They use synthetic inputs and do not request capture permissions.

```sh
mkdir -p build
sdk=$(xcrun --sdk iphonesimulator --show-sdk-path)
xcrun --sdk iphonesimulator swiftc -swift-version 5 -parse-as-library \
  -target "$(uname -m)-apple-ios17.0-simulator" -sdk "$sdk" \
  ios/Corona/ScreenSharing.swift tests/screen-mailbox.swift -o build/screen-mailbox
xcrun simctl bootstatus "$SIMULATOR_ID" -b
xcrun simctl spawn "$SIMULATOR_ID" "$PWD/build/screen-mailbox"
```

3. Check for the success message. Run `node tests/mobile-display.cjs` to verify the receiving bridge in Chromium and WebKit. A device build is a separate check because the simulator does not expose every capture API.

[Uninstall the app](../docs/uninstall.md#iphone-ipad-and-android)
