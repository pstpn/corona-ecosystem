# Connect two Macs

Quit earlier copies of Corona. Open 0.3 on both Macs and use the same Wi-Fi.

| Your Mac | The other Mac |
| --- | --- |
| Select **Open Corona** and open your space. | Open **Corona → Join a space** or the Join screen in the local browser. |
| Select **Invite**. Enable **Wi-Fi sharing** if asked, then choose **Copy invite**. | Paste the complete invite. Select **Continue**, check the space name, then join or sign in. |

Send the invitation privately. In the browser you can also press **⌘ V** on the welcome screen and confirm with **Continue**. The small download button beside **Copy invite** saves `Invitation.corona`, which can be sent as a file. Open it with Corona on the other Mac. It contains the same one-use invitation. The host sees when a new member joins.

**Next time** keep the host awake with Corona running. If sharing is off, use **Account → Wi-Fi sharing** on the host. On the other Mac, choose the saved space. The guest browser can stay signed in for up to 30 days. If the host switches networks, ask for a new connection. Existing members can use **Account → Connect another device** and sign in again.

**To stop** choose **Stop Wi-Fi sharing** in the Mac menu or **Account → Wi-Fi sharing** in the local browser. Closing the launcher window keeps a running group available in the menu bar. Quitting Corona disconnects it.

## If joining fails

| What you see | What to do |
| --- | --- |
| A link starting with `127.0.0.1` or `localhost` | Ask the host for **Invite → Copy invite**. These addresses point to the computer opening the link. |
| A bare ticket | Use the full invite on the second Mac. Bare tickets only identify a membership on an already connected server. |
| An old link beginning with `corona://` | The 0.3 Mac app and local browser accept complete 0.2 Wi-Fi invitations. Paste the whole message or ask for an invite file if a chat app split it. |
| Host unavailable | Confirm that the host is awake and sharing. Make sure both Macs are on the same local network and the router allows devices to communicate. |
| VPN or network permission | Check [Local Network access on each Mac](https://support.apple.com/en-gb/guide/mac-help/mchla4f49138/mac). Your VPN must permit local connections. On managed networks, ask the administrator. Corona leaves the VPN and firewall settings alone. |
| Used or expired | Sign in with an existing account or ask the owner for a new invite. Each ticket is valid for seven days and works once. |

New members can read the group’s existing history. Revoke unused invitations from **Members**. For a phone, choose **Invite a phone** and scan the QR code in Corona. For a different network, use the invitation from a [reachable HTTPS host](Server.md). The Mac’s local network invitation cannot reach across the internet.

## Send the app

Open the share icon in Corona. Choose **Share app…** for AirDrop or **Save ZIP** to send `Corona-Mac.zip` privately. Send the group invitation separately. Do not send a backup.

Corona 0.3 runs on Intel and Apple silicon Macs with macOS 14 or newer. This preview is locally signed. macOS can block downloaded copies. See [Apple’s guidance](https://support.apple.com/en-us/102445). For wider distribution use a Developer ID signed and notarized archive. Do not disable system security controls.

## Distribution signing

The project includes `scripts/notarize-mac.sh` for a maintainer with an Apple Developer ID Application certificate, Apple signing privileges, Xcode tools and a stored notarytool profile. Use [Apple’s notarization documentation](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) to configure those credentials. Keep secrets in Keychain.

```sh
export DEVELOPER_ID_APPLICATION='Developer ID Application: Your Name (TEAMID)'
export NOTARY_PROFILE='your-keychain-profile'
bash scripts/notarize-mac.sh
```

Running this script signs both universal executables, submits the signed app to Apple, waits, staples the accepted result and verifies the app. Share `dist/notarized/Corona-Mac.zip` after success. The private preview has not been submitted to Apple.
