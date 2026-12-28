# Publishing Android updates

The Android app checks `https://judomeet.online/android-update.json` from **App settings → Check for updates**, or on launch when update notifications are enabled. To publish a native Android update:

1. Increase `versionCode` and `versionName` in `app/build.gradle.kts`.
2. Build and sign the release APK with the same signing key used for the installed app.
3. Replace `client/public/Judo-Android-WebView.apk` with that APK. The website download and in-app updater both use `/downloads/android/latest.apk`, which serves this file without caching.
4. Set `versionCode` and `versionName` in `client/public/android-update.json` to match the APK, and add short release notes if desired.
5. Deploy the website so the JSON and APK are available at the URLs in the manifest.

After the user selects **Download update**, the app downloads the APK over HTTPS, checks its package name and version against the manifest, then opens Android's package installer. Android requires the user to allow installs for Judo (once per device) and confirm each update. The APK signature must match the installed app's signing key or Android will reject the update.

**Install later** silences automatic alerts for that version. It stays available under **Check for updates**. Android asks for notification permission when the user turns on update notifications.

Already-installed APKs do not gain this updater until they are manually updated to a build that contains it.

## Browser push notifications

Create a stable VAPID key pair with `node scripts/generate-vapid-keys.mjs`. Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` in Render (and the matching values in `server/.env` for local development). Keep the private key secret and unchanged across deploys. The meeting screen's bell button opts the current browser into that classroom's alerts. The server sends scheduled-class reminders, live-class starts, teacher announcements, and new Android release alerts to active subscriptions. Browser support and permission are required; the Android WebView does not provide a reliable Web Push service worker, so this path targets supported web browsers.

## Android preview builds

GitHub Actions builds **Judo Preview** and attaches the debug APK as the `judo-android-preview` artifact. It uses a separate application ID, so it can be installed alongside the public app. The WebView still opens the configured Judo website. Deploy the matching web changes to see the new layouts inside the preview.

Build locally with Android SDK 36 and Java 17 by running `bash ./gradlew :app:assembleDebug` from this directory. Publish the signed release through the steps above after testing the preview on a device.
