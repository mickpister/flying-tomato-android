# Flying Tomato Android handset

On-device Flying Tomato client. The web client is packaged inside the APK and served
to a WebView on `https://appassets.androidplatform.net`, which is a secure
context so WebCrypto works. The app requests `INTERNET` permission for its
embedded local `libi2pd.so` I2P router and optional Web3 RPC requests.
The sealed folder stays in this handset's storage.

Requires Android 8.0 (API 26) or newer.

## Install the APK already built

`Flying Tomato.apk` is signed with a debug key so it can be sideloaded. It is not a
Play Store signing key. On the phone: allow install from this source, then open
the APK.

## Build it yourself

Install Android Studio, or a JDK 17 plus Android SDK 34 and Gradle 8.11.

```sh
export ANDROID_HOME="$HOME/Android/Sdk"
cd android
# Rebuild the packaged client after changing the Flying Tomato sources:
#   (from the repository root) npx vite build --config android/vite.config.ts
gradle :app:assemblePhoneDebug
```

The installable file is `app/build/outputs/apk/debug/app-debug.apk`.

`app/src/main/assets/www` is the static client. Do not delete it before assembling,
or the handset will open a blank page.
