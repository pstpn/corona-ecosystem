# Install Corona

An invitation opens directly in your browser. To host a group, choose where you want it to run.

[Remove Corona and keep your data](uninstall.md)

## Open an existing group

1. Open the HTTPS invitation from the group owner.
2. **First visit?** [Join the group](start.md). **Already a member?** Sign in with your username and password.
3. Bookmark the server address. The invitation works only once.

## Install the Mac app

For a standalone client on Windows, Linux or macOS, [build Corona Desktop](https://github.com/pstpn/corona-ecosystem/blob/main/desktop/readme.md) from source. The Mac download below is the original host app.

1. Download [corona-mac.zip](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-mac.zip). It works on Intel and Apple silicon Macs running macOS 14 or later.
2. Unzip the file and drag **Corona** to **Applications**.
3. Open Corona. Select **Join or sign in** to connect to a server, or **Open Corona** to start a group on this Mac.

macOS may block this download because it can’t verify the developer. If that happens, use the invitation in a browser or [build the Mac app yourself](https://github.com/pstpn/corona-ecosystem/blob/main/docs/build.md#mac-app). See [Apple’s explanation of the warning](https://support.apple.com/en-us/102445).

The Mac app saves local groups in `~/Library/Application Support/Corona/Server`. Keep this folder when updating the app.

## Use a phone or tablet

1. **Choose how to open Corona.** Use Safari on iPhone or iPad, Chrome on Android, or [install the APK](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-android.apk) on Android 8 or later.
2. **Join or sign in.** Open your invitation in the browser or scan its QR code in the app. If you already joined, use the server address and your password.
3. **Make a call.** Open Calls and choose audio or video. Allow microphone and camera access when prompted.

In the browser, use **Add to Home Screen** for quicker access. Developers can [build the iOS app in Xcode](https://github.com/pstpn/corona-ecosystem/tree/main/ios).

## Run the portable server

1. Choose the operating system of the computer that will host Corona. Use x86-64 on most Intel and AMD computers, or ARM64 on Apple silicon and other Arm computers.

| Host | x86-64 | ARM64 |
| --- | --- | --- |
| Windows | [Windows x64](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-windows-amd64.zip) | [Windows Arm](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-windows-arm64.zip) |
| macOS | [Intel](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-darwin-amd64.zip) | [Apple silicon](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-darwin-arm64.zip) |
| Linux | [Linux x64](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-linux-amd64.zip) | [Linux Arm](https://github.com/pstpn/corona-ecosystem/releases/latest/download/corona-linux-arm64.zip) |

2. Extract the entire archive into a writable folder. On Windows, double-click `start.bat`. On Linux and macOS, open a terminal in the folder and run the launcher.

```sh
./start.sh
```

3. Open [127.0.0.1:7474](http://127.0.0.1:7474) if the browser doesn’t open automatically. Press **Ctrl+C** in the terminal to stop Corona. Run the same launcher again to reopen the group.

The launcher keeps messages and files in `runtime/` next to the executable. It only accepts connections from this computer. For access over the internet, [run a server with HTTPS](server.md).

## Check a download

1. Download [sha256sums.txt](https://github.com/pstpn/corona-ecosystem/releases/latest/download/sha256sums.txt) from the same release as your file.

2. Run the command for your system with the filename you downloaded.

On macOS or Linux, use a terminal.

```sh
shasum -a 256 corona-mac.zip
```

On Windows, use PowerShell.

```ps1
Get-FileHash .\corona-windows-amd64.zip -Algorithm SHA256
```

3. Compare the result with the line for your file. If they differ, discard the download.
