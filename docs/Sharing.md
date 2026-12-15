# Share Corona for Mac

## Send the app

Open **Corona → Share** and wait for `Corona-Mac.zip` to appear. Choose **Share app…** for the macOS sharing menu and select AirDrop if available. To send a file later, choose **Save share ZIP** and privately transfer just `Corona-Mac.zip`. The app copies its own bundle. It leaves out the database, attachments, sessions and Nearby signing keys. A backup contains private data and should never be used as an installer.

Corona 0.2 is a universal app for Intel and Apple Silicon Macs on macOS 14 or newer. This preview is locally signed. macOS can block downloaded copies. See [Apple’s guidance for opening downloaded software](https://support.apple.com/en-us/102445). For wider distribution, use a Developer ID signed and notarized archive. Do not ask recipients to disable macOS security controls.

A recipient who wants an independent group can unzip the app and use **Host → Start and open**. **Explore a temporary demo** is disposable. Hosting and joining are separate actions.

## Invite someone to your existing group

**Same Wi-Fi.** On the host, enable **Nearby** before starting. Select the correct private address, start the server, sign in and open **Spaces → Invite → Create invitation link**. Choose **Copy Nearby invitation** and send that code directly to the intended person. A Mac user pastes the complete code into **Join**, checks the shown address and chooses **Continue**. A phone user can scan the QR code. The recipient creates an account or signs in. Both Mac apps must stay open while connected. A guest window uses a temporary browser address and forgets its local login when disconnected. To reconnect, get a connection code from **Account → Connect another device**, then use the existing handle and passphrase.

**Different networks.** Run the server at a reachable HTTPS address. Send its invitation link. Recipients can open the link in a browser without installing anything or paste it into **Join**. The private network code and `127.0.0.1` links do not connect people over the internet. Use the [server guide](Server.md) for deployment and [call setup](Calls.md) for relay options.

One ticket admits one person and expires after seven days. New members can read the group’s existing history. Revoke unused invitations from **Members**. Leave account and invitation links out of public posts.

## Distribution signing

The project includes `scripts/notarize-mac.sh` for a maintainer with an Apple Developer ID Application certificate, Apple signing privileges, Xcode tools and a stored notarytool profile. Use [Apple’s notarization documentation](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) to configure those credentials. Keep secrets in Keychain.

```sh
export DEVELOPER_ID_APPLICATION='Developer ID Application: Your Name (TEAMID)'
export NOTARY_PROFILE='your-keychain-profile'
bash scripts/notarize-mac.sh
```

Running this script signs both universal executables, submits the signed app to Apple, waits, staples the accepted result and verifies the app. Share `dist/notarized/Corona-Mac.zip` after success. The private preview has not been submitted to Apple.
