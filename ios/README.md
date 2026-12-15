# Corona for iPhone and iPad

Open `Corona.xcodeproj` in Xcode and choose the Corona scheme. The minimum deployment target is iOS 17. The source project is self-contained and has no package downloads.

- Run on an iPhone simulator, or select your team in Signing & Capabilities and use a bundle identifier available to your account for a physical device.
- Start the Corona server on your Mac. In Simulator, choose **Connect to Corona on this Mac** for the default port. If you launched a temporary demo in the Mac app, paste the address from its browser window.
- On a physical phone, paste the private invitation or trusted HTTPS server address. For Nearby, scan the displayed QR code in Corona or copy the complete connection code. The app asks for camera access for scanning or video calls and for microphone access for voice and video.
- For an existing account, use the same handle and passphrase as in the browser.

Use **Search this space** to look across group content and **Calls** to open a channel’s room. Choose **Listen only** to avoid capture permissions. Keep the app in the foreground for calls. The bundled `Corona/Call.html` uses WebKit for WebRTC and a local bridge for signaling. Native code handles the server credentials. In the full source tree run `node scripts/room.mjs` at the repository root to regenerate the shared call screen. The standalone Xcode project already includes it.

Choose the physical phone as your Xcode run destination for a signed device build. Keep provisioning profiles, developer credentials and exported archives outside the repository. See [Apple’s developer membership comparison](https://developer.apple.com/support/compare-memberships/) for device testing and distribution.

The Xcode project is checked in. To regenerate it after changing file membership, use `xcodegen generate` from this directory. The private UI tests are intended for an isolated simulator.
