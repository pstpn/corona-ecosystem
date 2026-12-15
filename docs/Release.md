# Corona 0.3.0

Extract the kit and open **Start.html**. The 28-second walkthrough shows both sides of a real connection between two local test sessions.

## On the same Wi-Fi

1. Quit Corona 0.2. Open **Corona 0.3** on both Macs. Keep the existing data folder on the host.
2. On the host, choose **Open Corona → Spaces → Invite**. Turn on Wi-Fi sharing if asked. Select **Copy invite** and send it privately.
3. On the guest Mac, choose **Join a space → Paste → Continue**. You can paste the same invite in the local browser. Check the group name before joining.

If a messenger breaks the link, send the file from the download button beside **Copy invite**. Double-click it on the other Mac or use **Open invite file**. For VPNs and older codes, see [Connection help](Sharing.md).

The universal Mac app runs on Apple silicon and Intel Macs with macOS 14 or newer. This preview is locally signed. macOS can block downloaded copies. Share **Corona-Mac.zip** separately from the group invitation. Keep backups private.

## What's included

| Item | Purpose |
| --- | --- |
| `Start.html` and `Corona-join.mp4` | Offline Mac guide and silent walkthrough |
| `Corona-Mac.zip` | Version 0.3 for both Macs |
| `Servers` | Version 0.3 web apps and hosts for Mac, Windows and Linux |
| `Corona-source.zip` | Source, tests and build instructions |
| `Corona-Android-preview.apk` | Development-signed 0.2 phone client |
| `Corona-iOS-project.zip` and `Corona-iOS-Simulator.zip` | 0.2 Xcode project and Simulator build. Device installation needs your signing team |
| `Server.md`, `Sharing.md`, `Calls.md` and `Search.md` | Setup and technical guides |
| `Checks.md` and `NOTICE.txt` | Verification notes and third-party notices |
| `SHA256SUMS.txt` | Run `shasum -a 256 -c SHA256SUMS.txt` after extraction |

For phones use **Invite a phone** and scan the QR code in Corona. For a different network use a reachable HTTPS server. The host can access stored messages and uploads.
