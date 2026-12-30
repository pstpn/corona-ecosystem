# <picture><source media="(prefers-color-scheme: dark)" srcset="web/assets/mark.svg"><img src="web/assets/mark-light.svg" width="32" height="32" alt=""></picture> Corona

Group chat, shared files, events and calls on your own server. Corona is free and open source. One server can host several groups, each with its own members and history.

**[Try the tour](https://ecorona.space/#tour/en/chat)** · [Download](https://github.com/pstpn/corona-ecosystem/releases/latest) · [Guide](https://ecorona.space/docs/#en/start) · [Русский](README.ru.md)

![A photo club’s space with channels, upcoming walks and shared files](docs/screens/spaces.jpg)

## Start here

| I want to… | Where to start |
| --- | --- |
| Join an existing group | [Open the invitation in a browser](docs/start.md#join-a-group). You don’t need a server. |
| Install the Mac app | [Download corona-mac.zip](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-mac.zip), unzip it and move Corona to Applications. [Mac requirements](docs/install.md#install-the-mac-app) |
| Run Corona Desktop | [Download the app for macOS, Windows or Linux](docs/install.md#install-corona-desktop). Connect to a server or start a local workspace. [Build from source](desktop/readme.md) |
| Use Corona on a phone | [Open the group’s HTTPS link](docs/install.md#use-a-phone-or-tablet) in Safari or Chrome. [Download the Android APK](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-android.apk) · [Build for iOS](ios/readme.md) |
| Try a private Linux server | [Connect over SSH](docs/server.md#try-a-private-server-over-ssh) with the prebuilt binary. |
| Keep Corona running after logout | [Install a Linux service](docs/linux.md) with a [domain](docs/linux.md#https-with-a-domain), [public IP](docs/linux.md#https-with-a-public-ip) or [SSH only](docs/linux.md#private-service-over-ssh). |
| Run with Docker | [Use Docker Compose with HTTPS](docs/server.md#docker-compose-with-https). |

[Back up a server](docs/sharing.md#back-up-the-server) · [Uninstall Corona](docs/uninstall.md)

## Try a local demo

[Choose a portable server](docs/install.md#run-the-portable-server) for Windows, Linux or macOS. Extract the archive and run this command in the extracted folder.

```sh
./corona -demo -open
```

On Windows, run `.\corona.exe -demo -open` in PowerShell. Choose **Explore the demo** in the browser. The sample photo club disappears when you stop the server with **Ctrl+C**.

For a group you can return to on this computer, run `./start.sh` or `start.bat`. The launcher stores your data in `runtime/`. To invite people over the internet, [set up HTTPS](docs/server.md).

## Inside a group

[Record a voice message](docs/chat.md#record-a-voice-message) and listen before sending. Tap the speech bubble on audio or video to [read the transcript](docs/chat.md#read-speech-from-a-recording-or-video). After you download the optional language pack, recognition runs locally on your device. [See the player in chat](docs/screens/chat.jpg).

Start a conversation in [Chat](docs/chat.md). Attachments appear in [Drive](docs/drive.md). Turn a message into an [event](docs/events.md) and join a [call](docs/calls.md) with up to six people. Compare two shared screens while you can still see the presenters. [Search](docs/search.md) opens a result in its original channel.

Call one person directly or invite someone to a live channel. Everyone else can join quietly. [Set up optional push delivery](docs/notifications.md) for phones and browsers.

Open **Together** in a call to [watch a video](docs/calls.md#watch-together) or [compare two options](docs/calls.md#choose-together). One person can show a movie from their device without adding it to Drive. Use a shared timer for a TV or a service with its own player.

The [space owner](docs/spaces.md) controls invitations. New members can read the group’s history. The server operator can access stored messages and uploads. Read the [security notes](SECURITY.md) before choosing a host.

## Build from source

Go 1.26 or later embeds the web client, guide and search engine in the server executable. Run these commands from the repository root.

```sh
mkdir -p build
go build -trimpath -o build/corona .
go test ./...
```

[Source map](docs/build.md#where-to-make-a-change) · [Architecture](docs/architecture.md) · [API explorer](https://ecorona.space/#en/api/sendMessage) · [Integrations](docs/integrations.md) · [Build and test](docs/build.md) · [Contributing](CONTRIBUTING.md) · [Publishing](docs/publishing.md)

[Release notes](docs/release.md) · [Offline guide](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-guide.html) · [Apache-2.0](LICENSE) · [Third-party notices](docs/notice.txt)
