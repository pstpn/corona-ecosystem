# Call invitations and media checks

The server tells devices who can join a call. Each device establishes its own media connections. A push service can wake a client, but it never decides who may enter a room.

## Interaction decisions

| Task | Reference | Corona behavior |
| --- | --- | --- |
| Check equipment | [Google Meet](https://support.google.com/meet/answer/10409699?hl=en-se) | A local preview and level meter work before joining. Leaving preview stops capture. |
| Get someone's attention | [Slack huddles](https://slack.com/help/articles/4402059015315-Use-huddles-in-Slack) | Starting a channel call updates the live list. Only direct calls and invitations to a named person ring. |
| Speak briefly | [Zoom push to talk](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0063245) | In a focused call, hold Space while muted. Release, blur or hiding the tab stops capture. |
| Diagnose a poor link | [Teams call health](https://support.microsoft.com/en-us/teams/meetings/monitor-call-and-meeting-quality-in-microsoft-teams?ad=US&rs=en-US&storagetype=live&ui=en-US) | Each participant has separate route and media counters. A compatible pair can negotiate a relay route without leaving the room. |

These references informed the controls. The measurements below cover Corona only.

## Delivery boundaries

1. A direct call or explicit invite creates a 35-second offer for one recipient. An authenticated event asks that account's sessions to refresh the call list. Other members see only the ordinary live call.
2. The recipient can answer or decline on one device. The server invalidates the invitation on the rest. A second device may still choose to join independently. A delayed invitation cannot start a call.
3. Invitations and missed calls live in memory. Device registrations belong to a session in SQLite. Signing out deletes that session's registrations. Push delivery uses separate bounded queues for calls and activity.
4. Without credentials, delivery relies on an open connection. With credentials, clients use [Web Push](https://developer.mozilla.org/en-US/docs/Web/API/PushManager/subscribe), [Apple PushKit and CallKit](https://developer.apple.com/documentation/pushkit/pkpushtype/voip), or [FCM installation IDs](https://firebase.google.com/docs/cloud-messaging/migrate/tokens-to-fids) and [Android call notifications](https://developer.android.com/develop/ui/compose/notifications/call-style). See [provider setup](../docs/notifications.md).

## Signaling cost

An immediate poll used to sweep every room. It now checks the requested room. A periodic sweep still expires inactive devices, and removing a member or revoking a session still takes effect immediately.

Median of five alternating runs on one Apple M3 Pro core, macOS arm64, Go 1.26.12. Both binaries ran the same [benchmark](../calls_benchmark_test.go) with two peers per room.

| Active rooms | [Previous main](https://github.com/pstpn/corona-ecosystem/commit/96787bc) | Room-local check |
| ---: | ---: | ---: |
| 1 | 464 ns | 450 ns |
| 100 | 5,388 ns | 464 ns |
| 1,000 | 58,625 ns | 489 ns |

The measurement covers the in-memory exchange under the signaling mutex. It excludes HTTP, database access, waiting for a change and network latency.

```sh
go test -run '^$' -bench '^BenchmarkCallPoll$' -cpu=1 -count=5 -benchtime=750ms .
```

## Media checks

Run from the repository root with the development dependencies installed. The browser test uses synthetic camera, microphone and screen tracks. With `SHARE_SECONDS` set, the default run measures two remote cameras and two screens on one viewer and checks inbound audio bytes on every connection to that viewer.

```sh
mkdir -p build
CGO_ENABLED=0 go build -trimpath -o build/corona .
export CORONA_BINARY="$PWD/build/corona"
node tests/call-features.cjs
FULL_CALL=1 SHARE_SECONDS=180 node tests/calls.cjs
RELAY=1 TCP_ONLY=1 node tests/calls.cjs
```

To measure every receiver with every camera and microphone on, use the same binary and run the following separately from other load tests.

```sh
FULL_CALL=1 ALL_CAMERAS=1 SHARE_SECONDS=180 node tests/calls.cjs
```

1. Three browsers join and two of them share different moving documents. The test checks six incoming cameras and four incoming screen streams across the room.
2. The two presenters stop and restart both shares. Three more browsers join. The test now checks 30 incoming cameras and ten incoming screen streams.
3. Each stage measures `SHARE_SECONDS` seconds in equal intervals of up to ten seconds. Every remote audio clock must advance. Each video needs increases in both `framesDecoded` and `presentedFrames` in every interval. Missing video counters or stalled video produce a `Video window failed` record. With tracks still attached, the test collects both stages before failing.

`measuredStreams` counts streams with confirmed presentation progress throughout the stage. Incomplete coverage makes `minimumPresentedFps` null. The minimum uses each stream's average rate of frames sent to the compositor. `maximumFrozenMs` is the largest cumulative change in `totalFreezesDuration` on any one stream. An unavailable freeze counter stays null. Physical display timing and speaker output require device checks.

Add `MOVING_SHARES=1` for a scrolling page and a moving graphic at 24 frames per second. During a pause, compare the presenter's `sourceGapMs` and `drawn` with the encoder, decoder and compositor counts in that interval. Compare `sourceUiGapMs` with the viewer’s `uiGapMs` to identify a slow page on either side.

`Video diagnostics` identifies the interval with the most reported frozen time for each media type. Compare `received`, `decoded` and `presented` for the same viewer and source. The full grid also reports `encoded` and `sent` when the sender's RTP stream can be matched. `gapMs` spans the largest gap between sampled presentation timestamps. A `frameStep` above one means the compositor received multiple frames between callbacks. Compare this with the viewer's longest animation frame interval (`uiGapMs`), page visibility and tile size before attributing a pause to the network.

For a heavier workload, set `MOVING_SHARES=1`. One person scrolls a page while the other shares moving shapes. Each source requests 24 frames per second. A run longer than four minutes per group can catch periodic interruptions that a short sample misses.

```sh
FULL_CALL=1 ALL_CAMERAS=1 MOVING_SHARES=1 SHARE_SECONDS=300 node tests/calls.cjs
```

### All cameras and two moving screens

This short regression run used the command above with `SHARE_SECONDS=22`, Chrome 159 and a single M3 Pro Mac on battery. All senders and receivers shared that computer. The screen sources requested 24 fps. Each column reports the worst individual stream at that group size. The last column sums the browser's reported freezes on that stream over the entire interval.

| People | Incoming cameras | Incoming screens | Camera fps, presented | Screen fps, decoded | Screen fps, presented | Max cumulative screen freeze |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 6 | 4 | 15.99 | 21.26 | 20.12 | 1,847 ms |
| 6 | 30 | 10 | 11.71 | 21.59 | 20.74 | 870 ms |

Every incoming video and audio track advanced between checks. No camera froze in this run. Screen freezes were recorded at both group sizes. A passing test confirms continued delivery and cleanup. Inspect the counters separately for smoothness. The fixture shares the browser's rendering budget with the call. Repeat on separate devices before estimating phone performance.

### Recover from a busy screen encoder

With two presentations and five or six participants, the grid normally requests up to 540p per screen. Two successive pressure readings on one outgoing screen reduce its grid target to 450p. Five cool samples restore the normal target. Smaller rooms keep their previous grid limits. Enlarging a document still requests the focused profile. The camera, network limits and source capture are independent.

Two 35-second local runs on the same Mac used six simulated participants, all cameras, two moving presentations and a forced encoder-pressure signal. At 540p the largest cumulative freeze on one screen was 3,197 ms. At 450p it was 463 ms. The lowest average presentation rate fell from 10.96 to 9.57 fps. The smaller target trades detail and peak throughput for fewer long gaps under pressure. Load and encoder availability vary between runs. This test does not predict physical phone performance.

### Mix engines in one meeting

1. Use a host where the Playwright builds of Firefox, WebKit and Chromium all support WebRTC and canvas capture. Use the same binary as in the camera test.
2. Run `node tests/browser-calls.cjs`. The fixture launches three participants and then six in a fresh room. All media comes from moving test cards and synthetic audio. Only the local TURN relay is available.
3. Firefox and WebKit present at the same time. The test checks the playback clock of every remote microphone and the frame callbacks of every remote camera and screen. It then stops and restarts the Firefox presentation. A connection that only works in one direction fails this check.

### Receive two screens on a phone

1. Stop other test servers on ports 7480 and 7482. Use a disposable simulator or emulator and a debug build. The fixture binds to loopback, starts its own demo server and TURN relay, and sends synthetic videos. It does not open a real camera or microphone.
2. Start the fixture from the repository root with the binary built above. Set `MOBILE_PEERS=2` for three participants or `MOBILE_PEERS=5` for six. Wait for `Mobile room ready`. The timer starts when both presentations are live.

```sh
MOBILE_PEERS=5 MOBILE_SECONDS=320 node tests/mobile-room.cjs
```

3. Follow the [iOS test](../ios/readme.md#two-screen-test) or [Android steps](../android/readme.md#two-screen-test). Check that both timers advance before and after restoring the call. The console reports the number of connected devices as the phone joins and leaves.
4. Stop the fixture with **Ctrl+C** before switching group sizes. The default lifetime is four minutes. Set `MOBILE_LANGUAGE=ru` to use Russian names and documents.

### Send the second presentation from an Android emulator

1. Use a disposable emulator with no personal apps or notifications. Start the same fixture with `MOBILE_PRESENTER=1 MOBILE_PEERS=5 MOBILE_SECONDS=320 node tests/mobile-room.cjs`. One browser shares a moving document. The other four wait for the phone.
2. Follow the [port forwarding instructions](../android/readme.md#two-screen-test), join and choose **Share screen**. Cancel the first request. The control should let you try again immediately.
3. Share the test display and wait for `Phone screen playing portrait 5`. Rotate to landscape and back. The fixture checks that the playback counters advance on every viewer in each orientation.
4. Stop the mobile presentation. Check for `Phone screen off 5` and confirm that the first document is still updating. Leave, stop the fixture and remove the temporary port forwarding rules.

### Earlier measurements with two cameras

Two Chrome clients each sent a camera and a moving 1280 × 720 test card. One viewer sampled both inbound displays with WebRTC `getStats()`. In the six-device stage, three more participants sent audio. Each row is a separate 60-second run on the same Mac. Values are the mean of the viewer's two screen tracks. Frozen time is the change in `totalFreezesDuration` over the interval.

| Six-device grid | Received size per screen | Frames per second | Frozen time per screen |
| --- | ---: | ---: | ---: |
| Previous camera capture and full-size screens | 1280 × 720 | 8.86 | 9.45 s |
| Smaller camera capture only | 1280 × 720 | 8.55 | 10.15 s |
| Smaller capture and adaptive screen tiles | 960 × 540 | 11.90 | 0.90 s |

Changing camera capture alone did not improve screen playback. The final grid trades resolution for smoother motion when at least four devices and two presentations are present. Enlarging one screen restored 720p for that viewer. The other screen remained at 540p. All three profiles kept both displays at 720p in the three-device stage.

In a separate 180-second run of the final six-device grid, the two screen streams averaged 11.97 and 11.99 fps with 664 and 381 ms of cumulative freezes respectively. Both cameras averaged 11.76 fps with no reported freezes. All 15 peer connections established, and the viewer continued receiving audio on each ten-second check.

All six participants run on one computer, sharing CPU, GPU and memory. The test stresses local encoding and playback. Use these measurements for comparing profiles on this fixture. Cellular performance needs a separate test.

## Device checks

- The iPhone simulator exercised sign-in, opening a chat, a cold launch, quiet channel activity and declining a cross-space invitation. The simulator tests also cover the space picker, drafts and keyboard layout in English and Russian.
- An Android 15 emulator connected to desktop Chrome through a loopback-only TURN service. Audio reached Chrome and video reached Android for over two minutes. Both peers used disposable accounts and synthetic devices.
- In-process provider tests cover payloads, expired registrations, session revocation and ringing order. Check actual lock-screen delivery separately with the provider credentials, signed app and physical device you intend to use.
