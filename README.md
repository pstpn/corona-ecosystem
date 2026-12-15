# <img src="web/assets/mark.svg" width="32" height="32" alt=""> Corona

Self-hosted chat, files, events and calls for small groups. Run one server and invite people from a browser, Mac, iPhone, iPad or Android device.

**[Download](https://github.com/pstpn/corona-ecosystem/releases/latest)** · [Guide](https://pstpn.github.io/corona-ecosystem/#en/start) · [Deployment](docs/Server.md) · [Diagrams](https://pstpn.github.io/corona-ecosystem/#en/trace/message) · [API](https://pstpn.github.io/corona-ecosystem/#en/api/sendMessage) · [Русский](README.ru.md)

![A photography group in Corona with channels, upcoming walks and shared files](docs/screens/spaces.jpg)

## Try it locally

Download the archive for your system, extract it and run the command below. The demo creates a temporary photography group and discards it on normal exit.

```sh
./corona -demo -open
```

On Windows use `.\corona.exe -demo -open` in PowerShell. For a permanent space on this computer, run without `-demo`.

## Invite your group

For access across networks, use a domain pointed at your server. From this repository, replace the example hostname and start the HTTPS stack.

```sh
export CORONA_DOMAIN=chat.example.org
docker compose up -d --build --wait
docker compose logs corona
```

Open the HTTPS address. Use the private setup code from the log to create the first account. Choose **Invite** in Spaces. Each link works once for seven days. The group’s history is visible to new members.

## Inside Corona

| Task | Where to start |
| --- | --- |
| Share a file or turn a message into an event | [Chat and Drive](docs/Start.md) |
| Hold a call with up to six people or share a screen | [WebRTC and TURN](docs/Calls.md) |
| Find a conversation, file or event with ⌘ K or Ctrl K | [Rust search index](docs/Search.md) |
| Subscribe to a calendar, connect GitHub or run an MCP client | [Integrations](docs/Integrations.md) |
| Export, back up or move a space | [Data and invitations](docs/Sharing.md) |

The host can read stored messages and uploads. Stored group content has no end-to-end encryption. Choose a trusted operator. Review the [security notes](SECURITY.md) before deployment.

## Build and verify

Go 1.26 builds the server with its embedded web client, search module and guide. Open `/docs` on a running server or [download the offline guide](https://github.com/pstpn/corona-ecosystem/releases/latest/download/Corona-Guide.html).

```sh
go build -trimpath -o corona .
go test ./...
```

[macOS](docs/Build.md) · [iOS](ios/README.md) · [Android](android/README.md) · [Architecture](docs/Architecture.md) · [OpenAPI](manual/openapi.json) · [Verification](docs/Checks.md) · [Release notes](docs/Release.md)

[Contribute](CONTRIBUTING.md) · [Apache-2.0](LICENSE) · [Third-party notices](docs/NOTICE.txt)
