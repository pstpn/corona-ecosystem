# Corona server

A single program serves Spaces, Chat, Drive, Events and Calls. It also searches across the current group. The server stores its database and uploaded files on your computer. Each person has one account on that server.

## Open on this computer

On Windows, extract the archive and run **Start.bat**. On macOS or Linux, open a terminal in the extracted folder and run **./start.sh**. Leave the program open. The browser address is [http://127.0.0.1:7474](http://127.0.0.1:7474).

For a temporary example, run the following command from the extracted folder.

```sh
./corona -demo -open
```

The Windows equivalent is `corona.exe -demo -open`. Demo mode creates a sample photography group and discards its temporary files on a normal exit. Never put real or confidential information in a demo. Anyone with local access can use the demo account.

For your own space, run `./corona -open` without the demo flag. Click **Create a space**, choose a handle and save your passphrase in a password manager. The default data location is the `runtime` folder in the working directory. To choose another folder, run `./corona -data /path/to/your/folder`. Stop with Control-C and wait for the process to exit before disconnecting storage.

Choose **Start local network** in the Mac app to share this Wi-Fi, or **Open Corona** for local-only use. Your persistent data lives in `~/Library/Application Support/Corona/Server`. A separate **Try the demo** action lives in the menu. Quit the app to shut down the servers.

## Upgrade an earlier version

Back up your original group and quit the old app. Open the new Mac host under the same macOS account. For a portable server, use the original `-data` path. Only one host should use that folder at a time. Check a conversation, an attachment and an event. Keep the backup until you have verified the new version.

## Connect another Mac or phone

Press **Start local network** in the Mac launcher. The first owner can also start sharing directly in Spaces. When the indicator reads **Local network on**, use **Invite someone** in the app or **Invite** in the browser. The server chooses a physical network interface, preferring the Mac’s Wi-Fi over wired adapters. Point-to-point, tunnel and virtual interfaces are excluded from automatic selection. When several interfaces are available, choose the one both devices can use.

**For another Mac** choose **Copy invite**, or use the download icon to save an invitation file. The recipient can open it in Corona or paste the invitation into the local browser’s Join screen. **For a phone** choose **Invite a phone** and scan the QR code in Corona. A phone running version 0.2 needs the phone version of the invitation. Existing members can use **Account → Connect another device** to sign in.

The main web listener stays on loopback. A second listener runs the native API over TLS on one private IPv4 address. A closed call relay uses the same interface unless configured otherwise. See [sharing and troubleshooting](Sharing.md) and [call settings](Calls.md). In a browser on the local host, **Account → Local network** lets the first owner stop sharing. A restart returns the app to local-only mode.

From a terminal, use `./corona -nearby 192.168.1.23:7443 -open` with the host's actual private IPv4 address to bind a fixed listener at startup. Stop and restart without the flag to turn it off. A portable desktop host can optionally supply `-connections /path/to/private/folder` to remember guest connections across restarts. Store that folder separately from the server directory. The Mac app does this automatically.

If the host address changes, enable sharing on the new network and share a new invitation or device connection code. Restart a long-running host at least every 80 days to renew the 90-day local TLS leaf certificate. No system root installation is necessary. For other browsers use trusted HTTPS.

## Reach the server over HTTPS

Choose an address you control, use a certificate trusted by your clients and restrict access to the intended audience. Deployment and backup choices are yours. Hosting, a domain or app distribution can have independent costs. No paid Corona service is required.

The server can terminate TLS directly.

```sh
./corona -listen :8443 -data /srv/corona -cert /path/to/fullchain.pem -key /path/to/key.pem
```

Alternatively, put a trusted HTTPS proxy on the same machine. Run `./corona -listen 127.0.0.1:7474 -data /srv/corona -proxy`. Forward the complete origin, preserve its Host header and allow streaming. Do not expose the internal HTTP port. An example Caddyfile follows.

```caddy
group.example.com {
    reverse_proxy 127.0.0.1:7474
}
```

Replace the hostname with your own. See [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https) and [reverse proxy configuration](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy). The first account on a network or proxy server requires the one-time setup code printed in the server terminal. Protect access to that terminal and the logs. On subsequent starts, use the same data directory. Keep the host updated and take backups before upgrades.

A trusted HTTPS origin also works in the native apps. Enter its origin, such as `https://group.example.com`, without a path. Sign in or paste the complete invitation link. An ordinary browser link opens in the browser.

## Run the source with Compose

From the full source directory, set `CORONA_DOMAIN` to a hostname pointing at this host. Run `docker compose up -d --build` and get the initial setup code with `docker compose logs corona`. Caddy uses ports 80 and 443. Only the proxy publishes web ports. Preserve the workspace, certificate and configuration volumes. To enable the integrated call relay, use the additional configuration in the [call guide](Calls.md). Never expose a database, a backup or the internal web port to other networks.

## Use each product

- **Spaces** manages members, groups and invitations. Select the current space name to switch. In **Members**, choose the chat icon beside another member to start a separate two-person conversation. Both participants have to be members of a common space when starting the conversation.
- **Chat** includes channels, replies, reactions, editing, search in the browser and shared attachments. Hold a message on iOS, tap it on Android, or use the three-dot menu in the browser. The browser stores an unsent draft on this device until it is sent or you sign out.
- **Drive** shows the originals shared in this space. Each upload can be up to 64 MiB. In the browser, drop files onto Chat or Drive. From Drive, a new upload is announced in the first channel. Removing a message leaves the file in Drive. Deleting the file also removes its automatic announcement.
- **Events** uses the viewer’s local clock. Respond **Going**, **Maybe** or **Can’t go**. Download an event or calendar as an iCalendar file. An imported file is a snapshot. Later changes require a fresh import. Edit the event in the browser.
- **Calls** supports voice, video and listen-only participants. Start or join from a channel, an event or the Calls tab. A call in a group channel is open to that group. Use a direct conversation for a two-person call.
- **Search** opens from the magnifying glass in a space. On the web use **⌘ K** or **Ctrl K**. Learn about the [search limits and local index](Search.md).

The five browser entry points are `/spaces`, `/chat`, `/drive`, `/events` and `/calls`. Use your browser’s install or Add to Home Screen command when supported. Live updates require a connection. Browser alerts are opt-in and work while Corona remains open. Mobile clients refresh on return to the foreground. If the server is unreachable when a mobile app reopens, it shows the saved server address and retries automatically. There is no external background push service.

## Keep a backup

**Complete server backup.** In the Mac app choose **… → Back up**. It disconnects active calls and Wi-Fi clients. It briefly stops the server. For other hosts stop the process, then copy the entire data directory, including `corona.db`, the `objects` folder, any SQLite side files and `nearby.pem` if present. Treat the archive as confidential. It contains account records, conversation history, uploaded files and possibly the server’s private key. Store backup media securely.

**Restore.** Stop the server, keep an untouched copy of the old data, and unpack the archive into a new directory. Point `-data` at the folder containing `corona.db`. For the Mac app, use **Data folder** to locate the original folder, quit, move the original aside and place the restored `Server` folder at that location. Start the server and verify a conversation, a file and an event. Do not run two servers against the same folder.

**Per-space export.** As an owner choose **Members → Export space as ZIP**. It contains `space.json`, `events.ics` and original files. Each member can export their direct conversation. A space export is for portability. Use the complete backup to restore a server with working accounts.

## Privacy and limits

Each group has shared history. Inviting someone grants access to earlier messages and files. Removing a member revokes further group access but cannot revoke copies they already downloaded. Direct conversations retain their own membership even after someone leaves a shared group. Either participant can pause new activity. The operator of the server can read stored content, including direct conversations. Corona does not provide end-to-end encryption or built-in disk encryption. Use storage encryption and access controls appropriate for your group.

The server has no hosted password-reset service. Keep your passphrase safe. To change it while signed in, open **Account → Change password** on the web. Other sessions are revoked. Login attempts are limited per connecting address. A reverse proxy shares this limit among its users. This release is intended for small, trusted groups.

The native apps keep the current server and login token locally. Use **Sign out** before sharing a device. Quitting the browser does not log you out. Browser storage caches the interface, not the group history or uploaded files.
