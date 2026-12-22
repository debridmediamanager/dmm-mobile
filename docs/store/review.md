# App review: sign-in, notes and test steps

Reviewers tap **Try the demo library** on the sign-in screen (since build 6; before it, the demo key `dmmdemo`
typed as the API key of any provider, which still works).
It opens a sample library of Blender Foundation open movies (Creative Commons
Attribution 3.0) whose files really play, streamed from the Internet Archive. No
debrid account is needed. Adds and deletes for the demo provider change only
the sample library on that device until the app is closed. The demo key never reaches DMM's sync or the
browser handoff (`src/demo.ts`, tested in `src/demo.test.ts`).

| Demo item | State | What it shows |
|---|---|---|
| Tears of Steel (2012) 1080p | Ready | A video and three subtitle files (en, de, es) |
| Sintel (2010) 2K | Ready | One video |
| Big Buck Bunny (2008) 720p | Ready | One video |
| Cosmos Laundromat (2015) | Downloading, 62 % | Progress, speed and seeders; its file does not open yet |

## App Store Connect: App Review Information

Build 6 used the visible demo button and no required username or password.
On December 12 we asked App Review on each platform whether they need a
dedicated live account or will approve demo mode under
[Guideline 2.1(a)](https://developer.apple.com/app-store/review/guidelines/#app-completeness).
Check the reply before resubmitting. Never paste production credentials into review notes.

### Draft notes for Apple 1.3.0 build 9

Build 8 was rejected on 2026-12-21, again under 5.6 with no screen named. Build 9 removes the over-the-air
updater from Apple builds and gives App Review a dedicated live account instead of the demo alone (Guideline
2.1(a)). That account is a Real-Debrid account used only by App Review (Apple's own IPs), never by us or a
service, and its library holds only the four Blender films, each with only its video file selected (Real-Debrid serves a torrent with every file selected as one RAR, which the app cannot play; found and fixed 2026-12-22). Its API key goes into App Review Information, never
into this file. Ask for an App Review call before submitting and fold in what Apple says.

```text
Thank you for reviewing DMM Mobile again. We have not been able to identify which feature looked hidden, so this build removes everything a review cannot exercise and gives you a live account.

What changed in build 9
1. No over-the-air updates. Version 1.2.0 (build 4) checked our update server at launch. Builds 5 to 8 never called it on iPhone, iPad and Apple TV but still linked Expo's update module and named the server in Expo.plist. Build 9 does not link that module at all and the Apple binary names no update server, so every change to the App Store app reaches users only as an App Store build.
2. A live account for review. Its Real-Debrid API key is in App Review Information. On iPhone and iPad, the first screen is Sign in: paste the key into the Real-Debrid "API token" field and select Save key. On Apple TV, select "Enter an API key instead" on Sign in, enter the key in the Real-Debrid field, select done on the keyboard, then Connect Real-Debrid. Its library holds four openly licensed Blender Foundation films and nothing else. Everything you see with it is what every user sees: the app has no feature that depends on who is signed in, no remote switch, and no hidden menu or gesture.
3. The demo library stays for a quick look without an account.
4. On Apple TV the remote now reaches the bottom of Settings: Privacy policy and Help and support each have Show code, a QR code to open the page on a phone. Earlier builds showed those addresses below the last control the remote could focus, so they could not be scrolled to.

What the app does on iPhone, iPad and Apple TV
DMM Mobile shows the films and shows already stored in the user's own debrid cloud account (Real-Debrid, AllDebrid, TorBox, Premiumize, Offcloud or Debrid-Link) as one library with Home, Library, Accounts and Settings, and plays them in its built-in player or another player app. Users can add a magnet link or a .torrent file to their own provider account, which performs the transfer on its servers. The app runs no peer-to-peer client, hosts no content, sells nothing and offers no catalogue or search of content outside the user's library. Logins and settings sync through the DMM server selected in Accounts (debridmediamanager.com by default). Trakt or Simkl can be connected in Settings for watch history, lists and the Calendar.

The Android app has additional features (over-the-air fixes and a title catalogue that opens the Debrid Media Manager website). They are not in the Apple builds at all, as code or as switches, and the App Store description lists only what the Apple builds do.

With the review account
1. Sign in with the API key as above. Home and Library show the four films.
2. Open Tears of Steel and play it for 30 seconds, then return to Home to see Continue Watching.
3. Library: + adds the magnet below to the account, a second copy of Big Buck Bunny; Torrents shows it. Importing a .torrent file is on iPhone and iPad only.
magnet:?xt=urn:btih:dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c&dn=Big+Buck+Bunny
4. In Torrents, select that new copy and delete it, so the account keeps its four films for the next review.

With the demo (no account)
Select "Try the demo library" on Sign in. It plays open movies from the Blender Foundation; adds and deletes change only the sample library until the app closes.

We can provide a screen recording of both on iPhone and Apple TV, or join a call.

Contact support@debridmediamanager.com
```

### Draft notes for Apple 1.3.0 build 8

Check both review threads and confirm access before sending. If Apple requires a
live account, provide a dedicated one through App Review Information and revise
these steps to include it. The public demo alone cannot test a live transfer.

```text
Our earlier notes overstated what a reviewer could see in the demo. In build 6 the Trakt and Simkl controls only appeared after connecting a provider. Settings also described cross-device sync as on even in the demo. We apologize for the inaccurate instructions.

Build 8 explains the simulation on the sign-in screen. In the demo, Settings shows what Trakt and Simkl do, how to enable them and which settings stay local. Sample playback and watched marks use a separate in-memory history. They are never queued for upload to a linked tracker.

On iPhone, iPad and Apple TV, both the demo and connected accounts have Home, Library, Accounts and Settings. Search in Library filters stored titles. Apple builds exclude the separate DMM catalogue, title search and signed-in handoff to DMM title pages. We corrected the descriptions and removed outdated media. This build also updates the built-in player to VLCKit 4 for HDR playback.

To try the public demo
1. Select “Try the demo library” on Sign in. The legacy API key “dmmdemo” opens the same sample data.
2. In Settings, find Trakt and Simkl and Remembered across devices. The demo alone cannot connect a tracker or sync logins.
3. On Home, open Tears of Steel and select Open. Choose a subtitle. Play for over 30 seconds, then return to Home to see Continue Watching. On Apple TV use the remote.
4. In Library, filter for Sintel. Clear the filter and select Torrents to see transfer actions. The four Blender Foundation films include three playable videos from the Internet Archive and one simulated transfer at 62%. There are no shows, so Calendar starts empty.
5. In Library choose + and enter the following example. The demo queues it locally. Adds and deletions reset when the app process ends.
magnet:?xt=urn:btih:dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c&dn=Big+Buck+Bunny

With a connected account
In Accounts, users connect an existing Real-Debrid, AllDebrid, TorBox, Premiumize, Offcloud or Debrid-Link account. On Apple TV they can also pair with a signed-in phone by QR code. The provider handles live transfers and deletion. Some actions, such as reinsertion, depend on the provider. DMM Mobile sells nothing and runs no peer-to-peer client. Provider logins and settings sync through the DMM server selected in Accounts.

Connecting Trakt or Simkl in Settings enables watch history and Lists on Home. Calendar shows episodes from shows in the library or linked lists. An episode outside the library opens its show in the app. iPhone and iPad also support torrent file import, link sharing, backup, restore and optional episode alerts.

Contact support@debridmediamanager.com
```

## Google Play Console: App access

- **All or some functionality is restricted:** Yes
- **Instruction name:** Demo library
- **User name:** `demo`
- **Password:** `dmmdemo`
- **Any other information** (under 500 characters):

```text
No account needed: on Sign in, type dmmdemo as the TorBox API token and tap Save key.
It opens a sample library of open movies (CC BY) that really play. On Android TV,
choose "Enter an API key instead" first. The app manages the user's own debrid
cloud storage; it hosts no content and downloads nothing over peer-to-peer itself.
```

## Test steps per platform

Run these on the release build before each submission, signed in with `dmmdemo`
only (never a real account on a store build under test).

| # | Step | Expected | iPhone | iPad | Apple TV | Android phone | Android tablet | Android TV |
|---|---|---|---|---|---|---|---|---|
| 1 | Fresh install, open | Sign-in screen (TV: QR code and "Enter an API key instead") | | | | | | |
| 2 | Try the demo library (Android: or TorBox API token `dmmdemo`, Save key) | Home with 4 film posters under Recently Added; Library the same 4, Torrents 4 items, Cosmos Laundromat at 62 % | | | | | | |
| 3 | Open Tears of Steel, then its release | Title page with backdrop, plot and one copy; the release has 1 video and 3 subtitle files | | | | | | |
| 4 | Open (title page) | Plays in the built-in player; Subtitles lists the 3 .srt files and shows one when picked; leaving after 30 s and opening again offers Resume; Home lists it under Continue Watching | | | | | | |
| 5 | Open Cosmos Laundromat | "This demo file is still downloading." | | | | | | |
| 6 | Torrents, row menu, Delete Sintel | Sintel gone until the app is closed | | | | | | |
| 7 | Add the magnet from the notes | Big Buck Bunny shows 2 copies; under Torrents a "Big Buck Bunny" row, queued (demo) | | | | | | |
| 8 | Search "sintel", tap a result | DMM page opens in the browser, signed out; iPhone and iPad have no Search tab (build 6) | n/a | n/a | n/a | | | n/a |
| 9 | Settings, Privacy policy | debridmediamanager.com/privacy opens (TV: address shown) | | | | | | |
| 9a | Home, calendar button | Calendar opens, empty (the demo films are no shows); Settings → New-episode alerts on asks to allow notifications (not on TVs, which have no such setting) | | | n/a | | | n/a |
| 9b | Settings, demo only | Trakt and Simkl instructions, no tracker sign-in buttons and “This device only” under Remembered across devices | | | | | | |
| 10 | Accounts, Disconnect TorBox | Back to sign-in, library empty | | | | | | |
| 11 | Close and reopen after step 2 | Still signed in, demo library reset to 4 items | | | | | | |

Step 8 opens signed out on purpose: the demo key is not handed to the browser.
