# Corona 0.2.0

A private preview for conversations, calls, shared files and events on a server you control.

## Share with another Mac

Send **Corona-Mac.zip** by AirDrop or a private file transfer. From an installed copy, open **Share → Share app…** for the macOS sharing menu or choose **Save share ZIP**. Keep the backup private. It contains account records, content and potentially server keys.

The app runs on Apple Silicon and Intel Macs with macOS 14 or later. This copy is locally signed. macOS may block a downloaded copy. See [the Mac sharing guide](Sharing.md) for signing options.

To bring someone into your group on the same Wi-Fi, enable **Nearby** before starting the host. Choose **Spaces → Invite → Create invitation link → Copy Nearby invitation** and privately send the code to that person. They paste it into **Join**. If your server already has a reachable HTTPS address, send its one-use invitation link. A browser can open it directly.

## Try Corona

Extract the entire kit, then open **Start.html**. Keep the files together for the download links. On Mac, use **Explore a temporary demo** to try sample content. **Host → Start and open** starts your own persistent server. To upgrade an existing group, back up first and quit the old host before starting the new one. Keep your original data folder.

Try searching for `moonrise`, opening the event and joining the channel’s call. Use another account to test two-way communication. Browser and mobile clients need a connection to the host. The server operator can access stored messages and uploads. Choose a trusted operator.

## Included files

| Item | Purpose |
| --- | --- |
| `Start.html` and `Corona-preview.mp4` | Offline guide and a silent 26-second walkthrough of the sample group |
| `Corona-Mac.zip` | Universal Mac host, guest and application sharing tools |
| `Corona-Android-preview.apk` | Development-signed preview for Android 8 or later |
| `Corona-iOS-project.zip` | Standalone Xcode project for iOS 17 or later. Select your signing team for a physical device |
| `Corona-iOS-Simulator.zip` | Prebuilt app for Simulator only |
| `Servers` | Six standalone server distributions including all web apps, search and optional relay |
| `Corona-source.zip` | Source, tests, sample files, product assets and build instructions |
| `Server.md`, `Sharing.md`, `Calls.md` and `Search.md` | Setup, pairing, privacy, restore, calls and local indexing |
| `Checks.md` and `NOTICE.txt` | Verification notes, scope and third-party notices |
| `SHA256SUMS.txt` | Check file integrity after extracting with `shasum -a 256 -c SHA256SUMS.txt` on Mac |

There is no hosted Corona service or store distribution in this release. Hosting, a domain or platform signing may involve separate costs.
