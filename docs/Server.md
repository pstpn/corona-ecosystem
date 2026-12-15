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

If you use the Mac application instead, choose **Start and open**. Its persistent data lives in `~/Library/Application Support/Corona/Server`. Choose **Explore a temporary demo** to try sample content separately. Quitting the Mac application stops both servers.

## Upgrade from 0.1

Back up the old group and quit the original host. On Mac, open the new host under the same macOS account. For the standalone server use the existing `-data` path. Only one host should use that folder at a time. With Nearby, select the same address before starting. Check the original group, a shared attachment and an upcoming event, then try the new search. Upgrade clients to 0.2 to use search and calls. Keep the original backup until you have checked the new version.

## Connect another Mac or phone on the same network

The default server listens only on this computer. Nearby adds a second listener for the Mac, iOS and Android clients. It also starts a restricted call relay on a dynamic port of that same interface unless configured otherwise. See [voice and video](Calls.md). Enable it only on a trusted network. It uses a local certificate and works without a domain or external sign-in.

1. With the Mac server stopped, switch on **Nearby**, select the Mac’s private Wi-Fi address, then choose **Start and open**. From the command line, substitute your current private IPv4 address in `./corona -nearby 192.168.1.23:7443 -open`. A router, VPN or guest Wi-Fi network may prevent devices from reaching each other.
2. On the host, create or sign in to your account. Choose your avatar and **Connect another device** to see a pairing code. To add a new person instead, choose **Invite** in a group and create a one-use invitation.
3. On another Mac use **Join** to paste the connection code or the complete **Copy Nearby invitation** value. See [Share Corona for Mac](Sharing.md). On the phone, use **Scan a code** in Corona, or paste the entire Nearby code in the server field. Verify the address before entering your passphrase. Use codes only from the server owner or an invitation you trust.
4. Sign in with an existing account or use the invitation to create a new one. The connection code identifies the server. An invitation also authorizes joining one group and expires after one use or seven days.
5. Keep the host running and awake. To stop sharing, quit the host or restart it with Nearby off. If the private IP changes, restart with the new IP and pair again. For a server running continuously, restart it at least every 80 days to renew the local 90-day leaf certificate.

Nearby codes are for the apps. Do not install a certificate in your operating system or dismiss browser certificate warnings. The ordinary browser address on the host remains local. For browsers on other devices, set up HTTPS with a trusted certificate.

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

**Complete server backup.** In the Mac app choose **Back up**. It briefly stops the server. For other hosts stop the process, then copy the entire data directory, including `corona.db`, the `objects` folder, any SQLite side files and `nearby.pem` if present. Treat the archive as confidential. It contains account records, conversation history, uploaded files and possibly the server’s private key. Store backup media securely.

**Restore.** Stop the server, keep an untouched copy of the old data, and unpack the archive into a new directory. Point `-data` at the folder containing `corona.db`. For the Mac app, use **Data folder** to locate the original folder, quit, move the original aside and place the restored `Server` folder at that location. Start the server and verify a conversation, a file and an event. Do not run two servers against the same folder.

**Per-space export.** As an owner choose **Members → Export space as ZIP**. It contains `space.json`, `events.ics` and original files. Each member can export their direct conversation. A space export is for portability. Use the complete backup to restore a server with working accounts.

## Privacy and limits

Each group has shared history. Inviting someone grants access to earlier messages and files. Removing a member revokes further group access but cannot revoke copies they already downloaded. Direct conversations retain their own membership even after someone leaves a shared group. Either participant can pause new activity. The operator of the server can read stored content, including direct conversations. Corona does not provide end-to-end encryption or built-in disk encryption. Use storage encryption and access controls appropriate for your group.

The server has no hosted password-reset service. Keep your passphrase safe. To change it while signed in, open **Account → Change passphrase** on the web. Other sessions are revoked. Login attempts are limited per connecting address. A reverse proxy shares this limit among its users. This release is intended for small, trusted groups.

The native apps keep the current server and login token locally. Use **Sign out** before sharing a device. Quitting the browser does not log you out. Browser storage caches the interface, not the group history or uploaded files.
