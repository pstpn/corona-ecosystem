# Push notifications

Without push, keep the phone app open or the browser tab running. For delivery after closing the app, configure the providers you need on an HTTPS server. The demo and Nearby work without push.

## Browser

Run this once on the server. Replace the email with your contact address. The command creates a private file and refuses to replace existing keys.

```sh
sudo install -d -m 700 /etc/corona/push
sudo corona push-config /etc/corona/push/push.json admin@example.org
```

Keep these keys across upgrades. Replacing them requires subscribing again. On iPhone, add the site to the Home Screen, then allow notifications in the installed web app.

## iPhone and iPad

1. Enable Push Notifications on the app identifier in your Apple developer account. [Build the iOS app](https://github.com/pstpn/corona-ecosystem/blob/main/ios/readme.md) with the matching profile and `ios/config/push.xcconfig`.
2. Save the private APNs key on the server. Add this property to the top level of `push.json`. Use the actual identifiers and the environment of the signed app. For a development build, use `sandbox`.
3. VoIP pushes wake CallKit. If iOS started the app while locked, unlock to restore the saved session and join. Camera access always requires a separate choice.

```json
{
  "apple": {
    "keyFile": "/run/credentials/corona.service/apns.p8",
    "keyID": "KEY_ID",
    "teamID": "TEAM_ID",
    "bundleID": "org.pstpn.corona",
    "environment": "sandbox"
  }
}
```

## Android

1. [Build with Firebase](https://github.com/pstpn/corona-ecosystem/blob/main/android/readme.md) and enable the Cloud Messaging API in the same project.
2. Keep the service account file on the server. Give it permission to send FCM messages. Set the following property in `push.json`.

```json
{
  "firebase": {
    "serviceAccount": "/run/credentials/corona.service/firebase.json"
  }
}
```

## Start the service

Use one JSON object. Include only the `web`, `apple` or `firebase` properties you use. Keep files outside the repository, readable only by the service or root. For a standalone server, set `CORONA_PUSH_CONFIG` to an absolute path and point the provider properties at the actual files.

For the packaged [Linux service](linux.md), place files under `/etc/corona/push/` with mode `0600`. Run `sudo systemctl edit corona`. Paste these lines above the cut marker. Omit the last two lines for browser-only delivery or remove just the provider you do not use.

```ini
[Service]
Environment=CORONA_PUSH_CONFIG=%d/push.json
LoadCredential=push.json:/etc/corona/push/push.json
LoadCredential=apns.p8:/etc/corona/push/apns.p8
LoadCredential=firebase.json:/etc/corona/push/firebase.json
```

Restart when calls are idle.

```sh
sudo systemctl restart corona
corona check http://127.0.0.1:7474/readyz
```

## Check delivery

1. In [Account](account.md), allow notifications and incoming calls. On another account, place a direct call. A channel call stays quiet unless someone invites you.
2. Lock the phone and repeat. Check device permissions, Focus or Do Not Disturb, and **Account → Server usage** on the host. A force-stopped app can need reopening.
3. If the phone rings but media fails, [check TURN](relay.md). Push services carry routing identifiers and generic alerts. They do not carry chat text, caller names or media.
