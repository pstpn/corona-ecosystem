# Account

Select your avatar to open **Account**. Your name and password belong to the server you signed in to.

## Change your name or language

**Edit display name** changes the name people see across your groups. Your username stays the same.

Select **Русский** to use Russian on this device. To switch back, choose **English**. End an active call before changing languages.

## Get notifications

In a supported browser, select **Turn on browser alerts** and allow notifications. Keep Corona open in a background tab. It can notify you of messages, files, events and calls without displaying message text.

Choose **Turn off alerts** to stop them. If you previously denied permission, change the browser’s site settings first.

## Sign in elsewhere

Open the same server on your other device. Sign in with your existing username and password. You only need an invitation to join a new group.

For a nearby personal server, choose **Connect another device** if available. See [Invitations and backups](sharing.md) for Wi-Fi and VPN settings.

## Protect your account

Choose **Change password**. Enter your current password and a new one of at least ten characters. Changing your password signs out your other devices and revokes [integrations](integrations.md) created by your account.

On a shared computer, select **Sign out** before you leave.

## Server usage

1. Open your server in a browser. On a phone, use Safari or Chrome. The native apps show call statistics only.
2. Sign in with the first account created on the server. Owning another space does not grant server access.
3. Choose **Account → Server usage**. You can also append `/settings` to the server address to open Account directly.

The dashboard refreshes every five seconds. Graphs show up to two minutes of samples collected while the panel is open.

- **Connected users** counts each account with a live update connection once. It does not count browser tabs, saved sessions or requests.
- **In calls** counts connections. One account on a phone and a laptop uses two places, even in the same call.
- **Process CPU** uses one core as 100%. Linux reports resident memory. When a system counter is unavailable, the panel labels the Go heap separately or omits the counter.
- **Stored data** includes SQLite, its side files and uploaded file sizes. **Available on disk** covers the filesystem. Backups and logs are separate.
- **TURN relay configured** shows the server configuration. See [Call setup](relay.md) to check a particular call.

Counts cover the entire server. The panel shows no member names, filenames or message content.
