# Corona

A private place for a group to keep its conversations, files and plans together. One small server runs all four web apps. The same account works on iPhone, iPad and Android.

![The Corona home screen with the original moving ring](docs/screens/home.jpg)

**Private preview · 0.1.0**

Corona runs on your own hardware without a vendor login, subscription, analytics service or remote font request. Data stays on the server you choose. Friends can join by invitation. A space can be as small as two people.

## Try it locally

Build with Go 1.26 and run the sample group.

```sh
go build -trimpath -o corona .
./corona -demo -open
```

Open [127.0.0.1:7474](http://127.0.0.1:7474/) if the browser does not open automatically. This temporary group contains sample conversations, two landscape studies and events. Stop with Control-C. Use `./corona -open` for a persistent server and create the first space. There is no separate front-end build step.

To connect phones on one Wi-Fi network, use the Mac host’s **Nearby** switch, or supply `-nearby` with the host's private IPv4 address and a dedicated port. See the [server guide](docs/Server.md) for QR pairing, trusted HTTPS, backup and restore.

## The four apps

| App | Where to go | What carries across |
| --- | --- | --- |
| Spaces | `/spaces` | One membership list, invitations, channels and upcoming events |
| Chat | `/chat` | Live channels, replies, reactions and direct conversations |
| Drive | `/drive` | Files shared from chat and phone file pickers, with original downloads |
| Events | `/events` | Group invitations, responses, local times and iCalendar files |

![Chat with a group image and event announcement](docs/screens/chat.jpg)

Post an image in a channel and it appears in Drive. Turn a web message into an event and the invitation appears in Chat. Use **Members** to open a direct conversation. A direct conversation has its own files and calendar. Its participants can pause activity. Other group members have no access through the app.

## Run or build

| Target | Entry point |
| --- | --- |
| Web | Embedded in every server. Individual web app manifests and home screen shortcuts |
| Mac host | `bash scripts/mac-app.sh` on macOS with Xcode and Go. Output is `dist/Corona.app` |
| Apple mobile | Open `ios/Corona.xcodeproj`. Use an iOS 17 or later simulator, or set your signing team for a device |
| Android | Open `android` in Android Studio or use `./gradlew :app:assembleDebug` there. JDK 17, SDK 37, Android 8 or later |
| Linux, Windows and macOS | `bash scripts/servers.sh` produces archives for x64 and ARM64 |
| Docker with HTTPS | Set `CORONA_DOMAIN` for a hostname you control and run `docker compose up -d --build` on the intended host. Retrieve the initial setup code with `docker compose logs corona` |

Docker exposes Caddy on ports 80 and 443. Only the proxy and Corona share the internal network. Keep the data and certificate volumes. The [deployment guide](docs/Server.md) also explains using a certificate directly. Standard HTTPS is the best choice for people on different networks.

## What to know before inviting people

This is a self-hosted preview for small, trusted groups. Keep the server running for live activity. The operator can access stored messages and files. Transport protection does not provide end-to-end encryption. The server does not supply password recovery, public discovery, federation or offline delivery through an outside push service. It has not had an independent security audit.

The Mac app is locally signed. The Android package is a signed development build. For an iPhone or iPad, use the Xcode project with your own signing credentials. No store publication is part of this preview. The [Apple membership comparison](https://developer.apple.com/support/compare-memberships/) describes device testing and distribution.

## Inside this repository

- [Protocol](docs/Protocol.md) documents HTTP, live updates and portable data.
- [Verification](docs/Checks.md) describes the checks and how to repeat them.
- [Design](docs/Design.md) describes the shared visual identity, motion and platform choices.
- [Third-party notices](docs/NOTICE.txt) and the [Manrope license](web/assets/OFL.txt) accompany the source and packages.
- `kit/start.html` and `scripts/kit.mjs` assemble the local download guide. `node scripts/kit.mjs dist` writes the guide into the release folder.

This repository is private. A public distribution license for the original code and artwork has not been selected.
