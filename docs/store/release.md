# Releasing to the App Store and Google Play

The Apple description is in [apple-description.txt](apple-description.txt). Other store copy and form answers are in `listing.md`. The reviewer sign-in, notes
and test checklist are in `review.md`. Bump `version`, `ios.buildNumber` and
`android.versionCode` in `app.json` for every upload: the stores refuse a build
number they have seen.

`version` is also the runtime version that over-the-air updates target. After
uploading, tag the exact commit you built as `v<version>` and publish its GitHub
release (`../releasing.md`); the OTA workflow refuses to publish for a version
without that tag.

## Before each submission

1. `npm ci && npm run typecheck && npm test`
2. Build the release for every platform (below) and run the checklist in
   `review.md` on each, signed in with `dmmdemo` only.
3. Check https://debridmediamanager.com/privacy and /support load signed out.

## Google Play

### Upload key (once)

Play signs the app it ships with its own key (Play App Signing); we sign uploads
with an upload key. Make one with the JDK's keytool, keep the file and its
passwords in Bitwarden, never in this repository:

```sh
keytool -genkeypair -v -keystore dmm-upload.jks -alias upload \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Debrid Media Manager"
```

A lost upload key can be reset from Play Console; the app signing key cannot be
lost, Google holds it.

### Build the app bundle

Play takes an `.aab`. `plugins/withReleaseSigning.js` signs a release with the
upload key when these Gradle properties are set (in `~/.gradle/gradle.properties`
on the build machine, or as `-P` flags), and with the debug key otherwise:

```properties
DMM_UPLOAD_STORE_FILE=C:/keys/dmm-upload.jks
DMM_UPLOAD_STORE_PASSWORD=…
DMM_UPLOAD_KEY_ALIAS=upload
DMM_UPLOAD_KEY_PASSWORD=…
```

```sh
EXPO_TV=1 npx expo prebuild -p android --clean
cd android && ./gradlew :app:bundleRelease -PreactNativeArchitectures=arm64-v8a,armeabi-v7a,x86_64
# android/app/build/outputs/bundle/release/app-release.aab
```

With CMake 4 (the Windows build uses 4.1.2 for its long-path ninja), set
`CMAKE_POLICY_VERSION_MINIMUM=3.5` in the environment first: expo-updates'
`CMakeLists.txt` still asks for a minimum below 3.5, which CMake 4 refuses.
Check the result is signed by the upload key before uploading:
`keytool -printcert -jarfile app-release.aab` must show SHA-256
`1D:66:B5:7B:…:F8:A1:01`.

`EXPO_TV=1` adds the Android TV launcher entry and banner; the same bundle serves
phones, tablets and TVs. Android builds need JDK 17 and the Android SDK; ours run
on a Windows machine.

### First release on a personal account: the 14-day closed test

Status: closed test approved and live on 2026-11-10 15:36, Android TV active.
Production access applied for on 2026-12-02 (all three requirements met; 15 monthly
active devices); granted by email the same day (2026-12-02 15:54 UTC). On 2026-12-03
production got all 178 countries / regions of the closed test and release 7 (1.3.0),
the closed test's bundle, at full rollout with its release notes; sent for review with
managed publishing off, so it goes live as soon as Google approves it.
The answers cited the TorBox out-of-memory crash a tester reported in Discord on
2026-11-16 (fixed by OTA 1.3.0 #2), the Media3 player, TV remote navigation and the
per-ABI APKs.

The application's answers as sent (300 characters each at most; rex can reuse the shape):

- **How did you recruit users for your closed test?** We posted a call for testers in the sponsors channel of our Discord server, where existing users of our web app Debrid Media Manager talk. Testers joined our Google Group and opted in with their own Google accounts. No paid testing service and no friends-and-family pool.
- **How easy was it to recruit testers? (choice)** Neither difficult or easy
- **Describe the engagement you received from testers** Testers were existing users of our web app. They signed in with their own debrid accounts (such as TorBox) on phones, tablets, Android TV and Fire TV, browsed their own libraries and played films and episodes, which is how we expect real users to use it. Play shows 15 monthly active devices.
- **Summary of the feedback, and how you collected it** Feedback came in our Discord channel. A tester reported, with a screen recording, a crash after connecting a large TorBox library: the app loaded 1,000 items per page and ran out of memory. We cut it to 200 and shipped the fix the next day. Others asked for iPhone and TV versions.
- **Who is the intended audience of your app?** Adults who already use our web app, Debrid Media Manager, with an account at a debrid service (Real-Debrid, AllDebrid, TorBox, Premiumize and similar) and want to browse and play the files in their own account on phones, tablets and TVs.
- **Describe how your app provides value to users** It turns the films and shows already stored in the user's own debrid account into a library with posters, seasons and episodes, and plays them in a built-in player or the user's own player app, with resume, next episode and Trakt or Simkl sync, on phones, tablets, Android TV and Fire TV.
- **Installs expected in the first year (choice)** 0 - 10K
- **What changes did you make based on the closed test?** We fixed the crash a tester hit with a large TorBox library (200 items per page instead of 1,000), moved the player to Android's Media3 so HDR, Dolby Vision and TrueHD audio play right on TVs, improved remote navigation on TVs, and split the APK per device type to halve its size.
- **How did you decide that your app is ready for production?** Testers have used every release since 1.0 on phones, tablets, Android TV and Fire TV. The one crash they reported is fixed, Play vitals show no crashes in the last ten days, and we test each release on a Pixel phone and a Fire TV before it ships.
Testers join the Google Group
`dmm-mobile-beta@googlegroups.com` (anyone can join; only managers see members),
then opt in at https://play.google.com/apps/testing/com.debridmediamanager.library.
Feedback in Play goes to support@debridmediamanager.com.

Play lets a personal developer account created after 13 November 2023 publish to
production only after a closed test with **at least 12 testers opted in for 14
days in a row**. Internal testing does not count, and pausing the track restarts
the 14 days.

1. Create the app in Play Console: name "DMM Mobile", app, free.
2. Fill in every item under "Set up your app" from `listing.md` (App access from
   `review.md`).
3. Testing → Closed testing → the default track "Closed testing - Alpha" (Play
   refuses the name "Beta"): add all countries, testers as a Google Group, upload
   the `.aab`, then Publishing overview → send the changes for review.
4. Recruit at least 15 testers (a margin for drop-outs) from the DMM Discord and
   Patreon with the message below. Keep them opted in for 14 full days; upload
   fixed builds to the same track, which does not restart the clock.
5. After 14 days, Dashboard → "Apply for production". Google asks how testers were
   recruited, what feedback came in and what changed; keep notes during the test.
6. Then Production → create release with the same or a newer bundle → review.

Tester invitation (Discord/Patreon):

```text
DMM Mobile is coming to Google Play, and before it can, Google needs 12 people to
test it for two weeks. If you have an Android phone, tablet or TV and a debrid
account, you can help:

1. Join the testers group: https://groups.google.com/g/dmm-mobile-beta
2. Open the test link on your phone and tap "Become a tester":
   https://play.google.com/apps/testing/com.debridmediamanager.library
3. Install DMM Mobile from Google Play and sign in to your debrid service.
4. Keep it installed for 14 days and use it now and then. Tell us what breaks in
   #dmm-mobile on Discord.

No debrid account? Enter dmmdemo as any service's API key to try a sample library.
```

### Android TV

Play reviews Android TV separately once "Android TV" is enabled under Release →
Advanced settings → Form factors. Upload the TV screenshots and the 1280 × 720 banner
(`listing.md`). The manifest already has the leanback launcher entry, no required
touchscreen, and a TV banner. Fire TV is not on Google Play; it needs the Amazon
Appstore, a separate submission.

## App Store (iPhone, iPad, Apple TV)

Team `7RX5G7H8DW` (Ben Adrian Sarmiento) has an Apple Distribution certificate on
this Mac; Xcode creates the App Store profiles with `-allowProvisioningUpdates`.

### App Store Connect record (once)

My Apps → + → New App: platforms iOS **and** tvOS, name "DMM Mobile", bundle id
`com.debridmediamanager.library`, SKU `dmm-mobile`. Fill in the fields from
`listing.md` and App Review Information from `review.md`.

### Build and upload

iPhone/iPad and Apple TV are separate projects from the same source:

```sh
vlckit/fetch.sh   # once: the player's VLCKit frameworks (docs/development.md)

# iPhone and iPad
npx expo prebuild -p ios --clean
xcodebuild -workspace ios/DMMMobile.xcworkspace -scheme DMMMobile -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/DMMMobile-ios.xcarchive \
  DEVELOPMENT_TEAM=7RX5G7H8DW CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates archive

# Apple TV
EXPO_TV=1 npx expo prebuild -p ios --clean
xcodebuild -workspace ios/DMMMobile.xcworkspace -scheme DMMMobile -configuration Release \
  -destination 'generic/platform=tvOS' -archivePath build/DMMMobile-tvos.xcarchive \
  DEVELOPMENT_TEAM=7RX5G7H8DW CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates archive
```

Export each archive with `docs/store/ExportOptions.plist` and upload the `.ipa`
with `altool` and the App Store Connect API key (below; its key ID and issuer ID are
in the Bitwarden entry's notes), written to a temporary folder that is deleted afterwards:

```sh
xcodebuild -exportArchive -archivePath build/DMMMobile-ios.xcarchive -exportPath build/ios \
  -exportOptionsPlist docs/store/ExportOptions.plist -allowProvisioningUpdates
K=$(mktemp -d) && rbw get 'App Store Connect API key (dmm-mobile release)' | base64 -d > "$K/AuthKey_$KEY_ID.p8"
API_PRIVATE_KEYS_DIR=$K xcrun altool --upload-app --type ios --file build/ios/DMMMobile.ipa \
  --apiKey "$KEY_ID" --apiIssuer "$ISSUER_ID"   # --type appletvos for the TV build
rm -rf "$K"
```

Before uploading the Apple TV build, start it in the tvOS simulator: build the same project
with `-sdk appletvsimulator ARCHS=arm64` (the VLCKit frameworks have no x86_64 simulator
slice) and `simctl install` / `launch` it.

The App Store record is "Debrid Media Manager" (Apple ID 6832736483): "DMM Mobile"
was taken on the App Store, and the name under the icon stays DMM Mobile. The
App Store Connect API key in Bitwarden ("App Store Connect API key (dmm-mobile
release)", role App Manager) does everything after the upload without a browser
or a two-factor code: store text, screenshots, previews, attaching builds, cancelling and
submitting. App Privacy is the exception: only the web page edits it, which needs a sign-in
with a two-factor code. Both platforms appear under the same app; attach the
iOS build to the iOS version and the tvOS build to the Apple TV version, then
submit both for review. TestFlight first is cheap: the same builds, testers by
email, review of the first build only.

### If review cites guideline 5.6

1.2.0 (build 4) was rejected on 2026-11-16 under 5.6, "features that appear to have
been intentionally hidden during the review process", with no further detail. On
2026-12-02 the rejected versions were renamed 1.3.0 through the API, given build 5
(no over-the-air updates on Apple platforms, see `docs/releasing.md`), a paragraph
explaining that at the top of the App Review notes (as in `review.md`), and resubmitted: resolve the
`reviewSubmissionItem` (`resolved: true`), then `submitted: true` on the same
`reviewSubmission`. The Resolution Center thread has no reply box once a
submission is back in Waiting for Review (checked 2026-12-02), so reply there
before resubmitting. The thread holds Apple's 16 Nov message ("a pattern of unusual
behavior ... commonly associated with fraudulent activity", features "intentionally
hidden during the review process") and a reply of 19 Nov. That reply wrongly said
build 4 had the "Get fixes automatically" switch: build 4 was uploaded 2026-11-14
15:17 CET from 5cef3db (`checkAutomatically: ON_LOAD`, no switch), and the switch
(272a0c0) landed at 19:54. The correction went into the review notes instead.

Build 5 was rejected again on 2026-12-07 with the same 5.6 text. What differed between review and use: a real
account's Search, "Open on DMM" and Calendar links opened DMM's title pages signed in (the handoff), where releases
are added, while the demo key was kept out of the handoff, so review only saw a signed-out page, and the notes said
the app lists no releases. Build 6 (6044ceb) removes every link to DMM's title pages on iPhone, iPad and Apple TV
(`src/dmmPages.ts`) and puts the demo library behind a visible "Try the demo library" button; the notes in
`review.md` say so first.

Apple rejected build 6 on both platforms on December 11. The messages did
not identify a feature. On December 12 we asked for reproduction steps and
clarification of demo access in both threads. We corrected the descriptions
and retired the stale screenshots and iPhone preview listed in `listing.md`.
Neither the reason for the finding nor approval of demo mode is confirmed.
Build 7 was uploaded separately. Build 8 explains tracker access and sync during
the demo and isolates sample history. Use the build 8 draft in `review.md` after
confirming review access. Preserve the existing threads until Apple responds.

Build 6 hid the Browse buttons but still registered the route. Its production
export also contained the web search and handoff implementations. The next
build uses `src/screens/discovery.ios.ts` to exclude them from Apple bundles.
After exporting each platform, run `node qa/check-store-bundle.mjs dist ios`
or `node qa/check-store-bundle.mjs dist android` against its export. For Apple
TV export with `EXPO_TV=1` and use the ios check. This checks the JavaScript
bundle only. Verify the signed app and the metadata together before submission.

Build 8 was rejected on both platforms on 2026-12-21 with the same 5.6 text, and the December 12 questions were
never answered. Its binaries still linked expo-updates with `EXUpdatesEnabled` true and the update URL in
`Expo.plist`, a dormant feature under guideline 2.5.19, and review had only the demo. Build 9 removes the
updater from Apple builds (`docs/releasing.md`) and the draft notes in `review.md` give review a dedicated
live account. Ask for an App Review call before submitting it. After exporting, also check each signed `.ipa` with
`qa/check-apple-app.sh build/ios/DMMMobile.ipa` (and the tvOS one): no update server address anywhere in the app,
no `EXUpdates*` keys in `Expo.plist`, no `updates` in `EXConstants.bundle/app.config`, no `EXUpdates.bundle`.
`EXUpdatesInterface` symbols stay in the binary: every Expo app links that protocol-only pod and it holds no updater.
Build with the archive steps above. `npx expo run:ios --unstable-rebundle` writes the embedded config without
`ios/.xcode.env` and so puts the update URL back; never ship from it.

Build 10 (2026-12-31) replaces build 9, which was never uploaded. The privacy policy, on the site and in App Store
Connect, had described Search and signed-in title pages as part of every app through all four reviews, while the notes
said Apple builds have neither. The typed demo key was a way in the build 9 notes did not mention. Both platforms carried
the push entitlement and a Face ID text nothing uses, and Apple TV declared .torrent files it cannot import
(`plugins/withoutUnusedAppleCapabilities.js`; `qa/check-apple-app.sh` fails on build 9 and passes on build 10). The
screenshots showed a fixture no reviewer could open; the new ones are plain simulator captures of the demo library.
Before each submission compare the notes with the app, the description, the screenshots, both copies of the privacy
policy, /support and /apple. None of this is confirmed as Apple's reason.

### If review cites guideline 5.2.3

Apple rejects apps that "facilitate illegal file sharing". The notes in
`review.md` explain that the app manages the user's own cloud storage and
downloads nothing peer to peer. If it is rejected anyway, reply in Resolution
Center first; the fallback is a store build without Add, the magnet/.torrent
handlers and Search, which leaves a manager and player for the user's own files.
