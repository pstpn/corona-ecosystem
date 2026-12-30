# Corona Desktop

[Русский](readme.ru.md)

One window per server, a shared server switcher and native notifications on macOS, Windows and Linux. Each package includes the web interface and a Go server for optional local hosting. You can connect directly to an existing HTTPS server without running your own.

## Build for this computer

For a ready-made client, [choose your operating system and processor](../docs/install.md#install-corona-desktop).

Use Go 1.26 or later and Node 24. From the repository root, run the following commands. The first build downloads the pinned Electron runtime. You do not need an app signing key.

```sh
npm ci --prefix desktop --ignore-scripts
npm test --prefix desktop
npm run package --prefix desktop
```

Open the matching folder in `dist/desktop`. Keep the whole folder when moving a Windows or Linux build.

| System | Start | Package |
| --- | --- | --- |
| macOS | Move **Corona Desktop.app** to Applications | ZIP, local signature |
| Windows | Run **Corona Desktop.exe** | ZIP |
| Linux | Run `./corona-desktop` from the extracted directory | tar.gz |

Use a graphical session on Linux with Chromium sandbox support. To add the optional menu entry, put the executable on your PATH, copy `corona.png` to `~/.local/share/icons/` and `corona.desktop` to `~/.local/share/applications/`. For a desktop shell without a tray, keep the application window open.

For another CPU, use `npm run package --prefix desktop -- linux arm64`. Targets are `darwin`, `win32` and `linux` on `x64` or `arm64`. Build macOS packages on a Mac. These are development builds. Windows packages have no publisher signature and the Mac build has no Apple notarization.

## Connect

1. Paste the server's HTTPS address, full invitation, or a Nearby link from a trusted host.
2. If the server is slow, press Esc or **Cancel**. The address stays in the field. You can also open a recent server, a local workspace or the demo while a connection is pending.
3. Sign in, or create an account using the invitation. Only server origins are saved in the recent list. Each server has its own browser session.
4. Select the space name at the top to find another group or person. Use **Switch server** to connect elsewhere.

**Open a local workspace** starts a private server on this computer. **Explore the demo** uses disposable data. Neither creates an internet-facing server. For public access, follow the [hosting guide](../docs/server.md).

## Calls and notifications

Open **Account → Turn on desktop alerts** and allow notifications. Enable **Stay available when closed** in the Servers menu to keep receiving them while the window is hidden. Quitting stops notifications. Minimize if you want to keep a call active. Allow camera, microphone and screen capture separately when prompted.

| Action | Windows and Linux | macOS |
| --- | --- | --- |
| Switch server | Ctrl+Shift+S | ⌘⇧S |
| Switch space | Ctrl+Shift+K | ⌘⇧K |
| Open Calls | Ctrl+Shift+J | ⌘⇧J |
| Toggle microphone | Ctrl+Shift+M | ⌘⇧M |

With the call in focus, tap **Space** to toggle your microphone. While muted, hold **Space** to speak only until you release it. Space still types in text fields.

The [call controls](../docs/calls.md) come from the server you open. Update that server to use invitations, hand raising and notification preferences.

## Remove

Sign out of each remote server, quit and remove the extracted app. Local spaces are in the `Server` subdirectory of the Corona Desktop profile. On macOS look under `~/Library/Application Support`, on Linux under `$XDG_CONFIG_HOME` or `~/.config`, and on Windows under `%APPDATA%`. Keep a private copy before deleting that profile. The original Mac host app uses a separate directory.

## Test

Install the development dependencies at the repository root with `npm ci --ignore-scripts`. After packaging, run `CORONA_PACKAGED=1 node tests/desktop.cjs` from a POSIX shell in the root. The test uses an isolated profile, a temporary demo, a local workspace and a listen-only call.
