# Install Corona

Open an invitation in your browser. Only the host needs a server download. To keep Corona running on Linux after logout, [install the systemd service](linux.md).

To remove Corona and keep your data, follow [Uninstall Corona](uninstall.md).

## Open an existing group

Follow the HTTPS link from the owner. After you [join](start.md), bookmark the server address. Use that address and your password to sign in on another device.

## Install the Mac app

1. Download [corona-mac.zip](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-mac.zip). It works on Intel and Apple silicon Macs running macOS 14 or later.
2. Unzip the file and drag **Corona** to **Applications**.
3. Open Corona. Select **Join or sign in** to connect to a server, or **Open Corona** to start a group on this Mac.

macOS may block this download because it can’t verify the developer. If that happens, use the invitation in a browser or [build the Mac app yourself](https://github.com/pstpn/corona-ecosystem/blob/main/docs/build.md#mac-app). See [Apple’s explanation of the warning](https://support.apple.com/en-us/102445).

The Mac app saves local groups in `~/Library/Application Support/Corona/Server`. Keep this folder when updating the app.

## Use a phone or tablet

Open the invitation in Safari or Chrome. You can add the site to your Home Screen from the browser menu. To join a call, allow microphone or camera access when prompted.

On Android 8 or later, download [corona-android.apk](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-android.apk) and open the file on your phone. On iPhone and iPad, use Safari or [build the app in Xcode](https://github.com/pstpn/corona-ecosystem/tree/main/ios).

## Run the portable server

Choose the operating system of the computer that will host Corona. Use x86-64 on most Intel and AMD computers, or ARM64 on Apple silicon and other Arm computers.

| Host | x86-64 | ARM64 |
| --- | --- | --- |
| Windows | [Windows x64](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-windows-amd64.zip) | [Windows Arm](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-windows-arm64.zip) |
| macOS | [Intel](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-darwin-amd64.zip) | [Apple silicon](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-darwin-arm64.zip) |
| Linux | [Linux x64](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-linux-amd64.zip) | [Linux Arm](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-linux-arm64.zip) |

Extract the entire archive into a writable folder. On Windows, double-click `start.bat`. On Linux and macOS, open a terminal in the folder and run the launcher.

```sh
./start.sh
```

Open [127.0.0.1:7474](http://127.0.0.1:7474) if the browser doesn’t open automatically. Press **Ctrl+C** in the terminal to stop Corona. Run the same launcher again to reopen the group.

The launcher keeps messages and files in `runtime/` next to the executable. It only accepts connections from this computer. For access over the internet, [run a server with HTTPS](server.md).

## Check a download

Download [sha256sums.txt](https://github.com/pstpn/corona-ecosystem/releases/latest/download/sha256sums.txt) from the same release. Compare the digest next to the archive name with the command output. Replace the filename if you chose a different archive.

On macOS or Linux, use a terminal.

```sh
shasum -a 256 corona-mac.zip
```

On Windows, use PowerShell.

```ps1
Get-FileHash .\corona-windows-amd64.zip -Algorithm SHA256
```
