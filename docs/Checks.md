# Verification notes

Corona 0.4.0 · Private preview · 15 December 2026

## Mac network control in 0.4

- The launcher shows the app version and a **Start local network** button before login. Activating it started Wi-Fi sharing on a physical Mac. The **Local network on**, **Stop** and **Invite someone** controls were visible. No second hardware Mac was used.
- Tested the local owner and native control paths against a loopback fixture. The test rejected an unrelated control key, a different browser account and an unavailable address. It also checked network changes and shutdown.
- Upgraded disposable 0.1 data to 0.4, verified sessions, membership, file contents, event responses, search, calls, restart and restore. Tested both invitation formats and the app-only export.
- Verified Intel and Apple silicon slices, local signature integrity and archive contents. No public signing or notarization was performed.

## Mac and browser checks in 0.3

- Tested the original failure by pasting a complete 0.2-format invitation into the local browser on a different Corona server. A new guest joined, sent a live message and reopened the same group after a full local restart. The guest retained access to their own separate workspace.
- Tested the compact invitation, the downloadable file, clipboard handling with escaped underscores and punctuation, Cyrillic name suggestions, rejection of reused tickets, a 0.2 host with a 0.3 guest, live join confirmation and the Wi-Fi switch. Chromium, WebKit and Firefox used separate browser profiles with disposable data and simulated clipboards.
- Tested adapter filtering, private certificate pinning, connection changes, per-server cookies, saved bookmarks, local access controls, restart, sign-out and stop sharing with the Go race detector. A separate self-check contacted a temporary test endpoint on this Mac’s physical network interface. It returned only synthetic status to this same Mac.
- The Mac verification routine loaded both invitation formats and exercised the file and URL handlers, guest signup, search, reconnect, backup and app-only export. The launcher and server both contain Intel and Apple silicon executables.
- Tested the entry screens at eight sizes, from 320 pixels to 1440 pixels wide, including a landscape phone. Checked the local guide at seven sizes, the tour, links, keyboard controls and automated accessibility checks on desktop and phone.
- Upgraded disposable 0.2 data with the 0.3 host. Sessions, attachments, historical messages, events, attendance, the original certificate authority and a pending invitation survived. The original backup still opened in 0.2.

The separate sessions ran on one physical Mac. No second hardware Mac, actual Telegram transfer, AirDrop recipient, VPN policy or Wi-Fi router configuration was used. All invitations and accounts in the tests came from disposable groups. The mobile packages remain at 0.2.

## Base checks from the 0.2 release

| Surface | Checks |
| --- | --- |
| Mac | Built the launcher and embedded server for arm64 and x86_64. The host started two isolated servers, issued an invitation, joined through a separate guest process, registered a visitor, searched and shut down. Generated a data backup and a separate application ZIP. Extracted the ZIP and verified the app signature and both executables. The app archive contained no server data |
| Server | Go module verification, vet and 19 tests under the race detector. Account and invitation lifecycle, direct conversations, file ownership, calendar, export, trusted pairing, guest access, isolation, cache invalidation, call membership, capacity, logout and relay separation |
| Search | Four Rust tests, Go integration checks against the embedded WebAssembly module, Cyrillic and Latin terms, edits, text attachments, related matches and a 5,018-record scale test. [Routing evaluation](Search.md) covers the separate 1,000-query comparison |
| Browser | Two-user messaging, replies, reactions, event responses, downloads, channels and permission boundaries in Chromium, WebKit and Firefox. Search and five products at 320, 390, 820, 1024 and 1440 pixels. Keyboard and axe-core checks on the main views, invitation dialog, search, event, call lobby, active voice call and local guide with reduced motion and WebGL disabled at 360 and 1440 pixels |
| Calls | Three- and six-person Chromium calls with synthetic audio and video, changing media state, a synthetic canvas as screen capture, enlarging and restoring a shared screen, minimizing, leaving and releasing tracks. Ran direct and with a verified relay-to-relay candidate pair. At six participants, all 15 connections were established and each browser received at least four audio streams. One participant was listen-only. Repeated the relay listener and room-isolation tests 100 times. A separate three-person call used only the integrated TCP relay. Separate WebKit and Firefox guests joined a Chrome host through Nearby, switched spaces, received audio bytes, decoded video frames and sent messages |
| iOS | Built a release for Simulator and an unsigned hardware target. Two automated UI tests on an iPhone 18 Pro simulator with iOS 27 covered connecting, searching, joining and ending a listen-only call, sending, navigating all five products, preserving history position and read markers |
| Android | Built a preview APK and release bundle. Verified the preview signature. On an Android 15 ARM64 emulator, checked the new navigation, search and a WebRTC call with synthetic capture. Checked stacked portrait feeds, enlarging a remote video and restoring the grid. Chrome received audio bytes and decoded video frames. Android lint reported zero errors and four warnings about dependency, SDK or style choices |
| Upgrade | Created a disposable 0.1 group, backed it up, opened the data with 0.2 and verified both existing sessions, a message, the original attachment, event responses and the Nearby certificate authority. Used an outstanding 0.1 invitation, searched the old content and joined a call. Restarted 0.2 to check that live call state was discarded, then reopened the untouched backup on 0.1 |
| Portability | Built the standalone server for macOS, Linux and Windows on x64 and ARM64. Ran both Mac targets on Apple Silicon, using Rosetta for the Intel binary. Validated the base and optional relay Compose configuration |

## Earlier 0.2 measurements

The message test starts a new loopback server and signs in two clients. The sender writes a message. The receiver waits for the update stream and fetches the new row. The clock stops when the second client reads the JSON. Every response is compared with the submitted text. Ten warm-up samples are discarded.

| Packaged server on Apple M3 Pro | Measured messages | Median | 95th percentile | 99th percentile |
| --- | ---: | ---: | ---: | ---: |
| macOS arm64 | 1,000 | 0.84 ms | 1.83 ms | 2.88 ms |
| macOS x86_64 via Rosetta | 1,000 | 1.12 ms | 2.54 ms | 4.20 ms |

In a separate run, building the local search index and performing the first lookup on 5,018 synthetic and sample records took 152 ms. The next 500 varied queries averaged 0.111 ms per in-process lookup with a warm index. These are single-machine measurements without race instrumentation, screen rendering, remote network delay or concurrent production load. Browser search also waits briefly for typing to settle.

## Repeat the checks

Install Go 1.26 and Node 22 or later. Run `bash scripts/check.sh` from the source root. Add `go test -race -count=1 ./...` on a supported development host. For a longer latency run use `ROUNDS=1000 CORONA_BINARY=./build/corona node tests/latency.cjs`. The test runner reports the architecture of Node. Inspect the executable independently when using emulation.

Set `PREVIOUS_CORONA_BINARY` to the previous host executable to include the data upgrade and compatibility cases. The opt-in `CORONA_SELF_CHECK=1 go test -run TestSameMachineNetwork` checks the current Mac against its own private IPv4 interface. This is separate from the loopback-only browser suite.

Make the Playwright Node module and matching engines available, then run `bash scripts/check.sh --browsers`. Use `CHROME_CHANNEL=chrome` to test an installed Chrome. During the macOS 27 Firefox check the runner needed a fresh, isolated application-data directory as described in [Playwright issue 42768](https://github.com/microsoft/playwright/issues/42768). No personal profile or real capture device is needed.

Set `FULL_CALL=1` when running `node tests/calls.cjs` to exercise six participants. Set `RELAY=1` as well to require the integrated relay. Combine `TCP_ONLY=1` with `RELAY=1` for a TCP-only relay test. These checks use the `CORONA_BINARY` executable. For a version upgrade test, set `PREVIOUS_CORONA_BINARY` and `CORONA_BINARY` to the two executables, then run `node tests/upgrade.cjs`. The script creates and removes its own temporary server directories.

For macOS, run `bash scripts/mac-app.sh`. Point `CORONA_TEST_DIR` at a new disposable directory and launch `dist/Corona.app/Contents/MacOS/Corona --verify`. This runs the isolated check and writes screenshots, a sample backup and an app archive into that directory. Do not send the test directory.

For iOS, start `./build/corona -demo -listen 127.0.0.1:7480 -nearby 127.0.0.1:7443`. Open the Xcode project and run `CoronaUITests` on an isolated simulator. The optional `PhoneInviteTests` needs a single-use fixture called `PhoneInvite.png` in the test bundle from an expendable loopback group called Ridge Club. The test skips when the fixture is absent.

For Android, run `./gradlew :app:lintDebug :app:assembleDebug :app:bundleRelease` from `android`. A debug emulator can reach a demo on the host through `adb reverse tcp:7480 tcp:7480`. If testing Nearby on loopback, also forward `7443`. Remove the test forwards afterward.

## Boundaries

Media tests used loopback, emulators and synthetic media. No physical phone, camera sensor, public internet deployment, live Docker service, Windows host or standalone Linux system was tested for this version. No AirDrop recipient was selected. The release includes no Apple notarization, production mobile signing, store submissions or cloud credentials. The app has not had an independent security audit.
