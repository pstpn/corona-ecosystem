# Verification notes

Private preview 0.1.0, 15 December 2026.

## Tested here

| Surface | Checks |
| --- | --- |
| Server | Go formatting, module checksums, vet, integration suite and race detector. Account and cookie lifecycle, membership, invitations, isolated direct conversations, pause rules, attachments, calendar escaping and ZIP export |
| Browser | The same two-person workflow passed on Chromium, WebKit and Firefox via Playwright. Checked the five main screens at 320, 390, 820, 1024 and 1440 pixels wide. Also ran keyboard navigation and axe-core checks on the main views, invitation dialog and download guide with reduced motion and WebGL disabled at 360 and 1440 pixels. No automated violations were reported in those views |
| iOS | Xcode builds for iOS hardware and Simulator. UI tests on an iPhone 18 Pro simulator with iOS 27 covered connecting, sending, moving among all four products, preserving history position, and read markers |
| Android | Native app installed on an Android 15 ARM64 emulator. Verified the sample group, QR scan through a virtual camera, fresh registration, chat, shared images, events, scrolling and receipt changes. Android lint completed with 0 errors and 12 warnings. The signed preview APK passed verification |
| Interoperability | Browser owner, Android member and iPhone member joined the same fresh group using separate accounts. The mobile connections used the Nearby TLS listener on loopback. Both native clients also recovered automatically after an interrupted connection to the restored server. The iPhone test decoded a QR image with Apple’s image-reading APIs. A browser photo and event reached Android |
| Restore | Stopped the test server, archived the full folder, restored to a fresh folder and reopened it using the packaged server. Verified the three accounts, 57 channel items, event, file contents, pairing identity and consumed invitation |
| Mac | Local signing and signature verification. Application launched two isolated servers, checked their status, stopped them and wrote a valid ZIP backup |
| Portability | Built the standalone server for macOS, Linux and Windows on x64 and ARM64. Ran both Mac targets on Apple Silicon, using Rosetta for the Intel binary. Started the Linux ARM64 binary and checked its status under the Android emulator’s Linux kernel. Validated the Compose configuration |

## Measuring speed

The test starts a new loopback server and signs in two clients. The sender writes a message. The receiving client waits for the stream and fetches the new row. The clock stops when the second client has read the JSON. Every response is compared with the submitted text. Ten warm-up samples are discarded.

For the packaged ARM64 server, 1,000 sequential messages on this Mac took **3.70 ms median**, **5.72 ms at the 95th percentile** and **12.44 ms at the 99th percentile**. An earlier 200-message run had a median of 0.81 ms. The tests ran under different machine loads. These local measurements exclude rendering and real network delays. They do not measure throughput under concurrent group traffic.

## Run the checks

Install Go 1.26 and Node 22 or later. Run `bash scripts/check.sh` from the project root. Add `go test -race ./...` on a supported development host. For a longer latency run use `ROUNDS=1000 CORONA_BINARY=./build/corona node tests/latency.cjs`.

For browser tests, make the Playwright Node module and matching browsers available. Then run `bash scripts/check.sh --browsers`. Use `CHROME_CHANNEL=chrome` to test an installed Chrome. During the macOS 27 Firefox check the runner needed a fresh, isolated application-data directory as described in [Playwright issue 42768](https://github.com/microsoft/playwright/issues/42768). No personal browser profile is required.

For iOS, start `./build/corona -demo -listen 127.0.0.1:7480 -nearby 127.0.0.1:7443`. Open the Xcode project and run `CoronaUITests` on an isolated simulator. The optional `PhoneInviteTests` needs a single-use fixture called `PhoneInvite.png` in the test bundle from an expendable loopback group called Ridge Club. Keep this file local. The test skips when the fixture is absent.

For Android, run `./gradlew :app:lintDebug :app:assembleDebug :app:bundleRelease` from `android`. A debug emulator can reach a demo on the host through `adb reverse tcp:7480 tcp:7480`. If testing Nearby on loopback, also forward `7443`. Use the local test shortcut in the emulator or scan a code. Remove these forwards after testing.

## Boundaries

The tests used emulators and loopback. No physical phone, camera sensor, public service, production domain, live Docker deployment, Windows host or standalone Linux distribution was tested. The Android lint report includes nonblocking dependency and style recommendations. The iOS device target was compiled without distribution signing. The Mac app is ad hoc signed and has not been notarized. The Android preview is signed for development. The release includes no store submission and no cloud credentials.
