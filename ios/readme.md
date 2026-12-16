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

## Calls

In **Calls**, choose **Listen only** to join without using the microphone or camera. Keep the app in the foreground during the call. WebKit loads `Corona/call.html`. Native code handles the server credentials and forwards signaling requests.

## Development

Run `node scripts/room.mjs` from the repository root after changing the shared call screen. The project is checked in. If you add or move source files, regenerate it with `xcodegen generate` from this directory. The UI tests use an isolated simulator and a local demo on port 7480.
