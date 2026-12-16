# <img src="web/assets/mark.svg" width="32" height="32" alt=""> Corona

Self-hosted chat, files, events and calls for small groups. Run one server and invite people from a browser, Mac, iPhone, iPad or Android device.

[Website](https://pstpn.github.io/corona-ecosystem/) · [Try the tour](https://pstpn.github.io/corona-ecosystem/#tour/en/chat) · **[Download](https://github.com/pstpn/corona-ecosystem/releases/latest)** · [Guide](https://pstpn.github.io/corona-ecosystem/#en/start) · [Deployment](docs/Server.md) · [Diagrams](https://pstpn.github.io/corona-ecosystem/#en/trace/message) · [API](https://pstpn.github.io/corona-ecosystem/#en/api/sendMessage) · [Русский](README.ru.md)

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

## In the app

| Open | What you can do |
| --- | --- |
| [Spaces](docs/Spaces.md) | Invite someone, manage members or start a direct conversation |
| [Chat](docs/Chat.md) | Reply, react, attach a file or turn a message into an event |
| [Drive](docs/Drive.md) | Preview, share and download group files |
| [Events](docs/Events.md) | Schedule a meeting, respond or export a calendar |
| [Calls](docs/Calls.md) | Talk with up to six people or share a screen |

Use [Search](docs/Search.md) to jump directly to a result. In [Account](docs/Account.md), choose your language and notifications. Group owners can [connect calendars, GitHub and MCP](docs/Integrations.md).

The host can read stored messages and uploads. Stored group content has no end-to-end encryption. Choose a trusted operator. Review the [security notes](SECURITY.md) before deployment.

## Build and verify

Go 1.26 builds the server with its embedded web client, search module and guide. Open `/docs` on a running server or [download the offline guide](https://github.com/pstpn/corona-ecosystem/releases/latest/download/Corona-Guide.html).

```sh
go build -trimpath -o corona .
go test ./...
```

[macOS](docs/Build.md) · [iOS](ios/README.md) · [Android](android/README.md) · [Architecture](docs/Architecture.md) · [OpenAPI](manual/openapi.json) · [Verification](docs/Checks.md) · [Benchmarks](bench/README.md) · [Release notes](docs/Release.md)

[Contribute](CONTRIBUTING.md) · [Apache-2.0](LICENSE) · [Third-party notices](docs/NOTICE.txt)
