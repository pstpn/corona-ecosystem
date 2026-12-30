# Account

Select your avatar to open **Account**. Your name and password belong to the server you signed in to.

## Change your name or language

**Edit display name** changes the name people see across your groups. Your username stays the same.

In the browser or Corona Desktop, the selected option under **Language** shows the current language. Choose **Русский** or **English**. End an active call before switching.

## Get notifications

1. Select your avatar and open **Account**. In the mobile app, the avatar is on the **Spaces** tab.
2. Turn on **Notifications** and allow them on this device.
3. Use **Incoming ringtone** in the browser or Corona Desktop to silence calls separately. Messages, files and events can still trigger alerts. Message text stays out of notifications.

Without push, keep the phone app open or leave the browser tab running. Corona Desktop can stay in the system tray after you close its window. Quitting the app stops delivery.

To receive alerts with the phone app closed, both the server and the app need [push support](notifications.md). The default Android build works without Google services.

## Manage transcription

Open **Account → Transcription** to try the example or download the pack from GitHub before opening an [audio or video message](chat.md). Each device needs the pack only once unless you clear its storage.

To free up space, open **ⓘ → Remove speech pack** and confirm. Each device and browser profile keeps its own copy. A browser can clear the pack with other site data.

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

The dashboard refreshes every five seconds. Graphs show up to two minutes of samples collected while the panel is open. With push enabled, the counters show requests accepted by providers, errors and queue overflows since startup. A provider can accept a request before the phone receives it.

- **Connected users** counts each account with a live update connection once. It does not count browser tabs, saved sessions or requests.
- **In calls** counts connections. One account on a phone and a laptop uses two places, even in the same call.
- **Process CPU** uses one core as 100%. Linux reports resident memory. When a system counter is unavailable, the panel labels the Go heap separately or omits the counter.
- **Stored data** includes SQLite, its side files and uploaded file sizes. **Available on disk** covers the filesystem. Backups and logs are separate.
- **TURN relay configured** shows the server configuration. See [Call setup](relay.md) to check a particular call.

Counts cover the entire server. The panel shows no member names, filenames or message content.
