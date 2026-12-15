# Corona for Android

The minimum Android version is 8. Use JDK 17, Android SDK 37 and the included Gradle wrapper.

```sh
./gradlew :app:lintDebug :app:assembleDebug
```

The installable development package is `app/build/outputs/apk/debug/app-debug.apk`. Use a trusted HTTPS server or a Nearby code copied from the server owner. With a one-use invitation you can create your account directly on the phone.

For an emulator-only smoke test start a local server with `-demo -listen 127.0.0.1:7480` and run `adb reverse tcp:7480 tcp:7480`. Use the local test shortcut in the debug emulator. Only loopback addresses allow plain HTTP. Pairing uses TLS with a connection-specific trust anchor.

Use `./gradlew :app:bundleRelease` to compile an unsigned bundle for your own release process. The repository has no production signing keys. Keep deployment keys private.
