# Invitations and backups

Use the server’s HTTPS address to connect from different networks. Keep invitations, app archives and backups separate.

## Send an invitation

1. Open Spaces and select **Invite → Copy invite**.
2. Send the link privately. Anyone who receives it can use it once within seven days.
3. To cancel unused links, open **Members** as the owner.

On a Mac, choose **Join or sign in** to paste the link. The launcher remembers the HTTPS address. Select **Forget server** to remove it.

## Connect over Wi-Fi

1. On the host Mac, select **Start local network**. Create the first account if needed.
2. Choose **Invite**. Copy the full invitation for another Mac, or choose **Invite a phone** for the QR code.
3. Paste the invitation on the second Mac or scan the code in Corona on the phone.

Stop sharing when you finish.

## If the connection fails

A link to `127.0.0.1` opens only on the host. Check local network permissions, Wi-Fi isolation and VPN routing. Request a fresh invitation if the host address changed.

For manual setup, use `-nearby 192.168.1.23:7443` with your host’s local address.

## Export a conversation

The owner can export a group from **Members**. Either participant can export a direct chat.

The ZIP contains readable messages, events and files. To restore accounts and settings, make a full backup instead.

## Back up the server

Stop Corona. Copy the whole data directory, including `corona.db`, `objects/`, SQLite side files and pairing material. Keep this copy private.

On a Mac, choose **Back up** from the launcher menu. The default directory is `~/Library/Application Support/Corona/Server`.

## Restore a backup

1. Stop Corona and restore the backup into an empty directory. Preserve file permissions.
2. Start one instance and verify sign-in, a file and an event.
3. Review sessions and integrations. A backup can reactivate old credentials.

## Share the Mac app

Choose **Share app** or **Save ZIP** to package the app alone.

The universal build requires macOS 14 or later. It has an ad hoc signature and no Apple notarization. If macOS blocks a download, use a build from reviewed source or the hosted web client.
