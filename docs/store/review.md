# App review: sign-in, notes and test steps

Reviewers tap **Try the demo library** on the sign-in screen (since build 6). The demo key `dmmdemo`, typed as the API
key of any provider, still opens it on Android, where Play's review uses it; Apple builds refuse it since build 10.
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

### Draft notes for Apple 1.3.0 build 10

Build 8 was rejected on 2026-12-21, again under 5.6 with no screen named. Build 9 (never uploaded) removed the
over-the-air updater. A comparison of the app, these notes, the listing and our pages on 2026-12-31 then found
contradictions build 10 and the pages now fix (docs/store/release.md). Whether any of them was Apple's reason is not known.

The live account is a Real-Debrid account only App Review signs in with. Its library holds only the four Blender films,
each with only its video file selected (Real-Debrid serves a torrent with every file selected as one RAR, which the app
cannot play). DMM's server checks its login with Real-Debrid, as it does every user's. Its API token goes into App Review
Information, never into this file. Notes have a limit of 4,000 characters.

```text
Thank you for reviewing DMM Mobile again. No message has named the feature that looked hidden, so we compared the app, these notes and our pages, corrected what did not match, and list below what the app does.

WHAT WAS WRONG AND IS FIXED
1. Up to build 5 the app could search our website and open its pages signed in with a real account; the demo could not. Those links were removed in build 6. Our privacy policy still described that Search until now. Only the Android app has it.
2. The demo also opened by typing a key into any API key field. It can no longer be typed; the visible button starts it.
3. Version 1.2.0 checked our server for over-the-air updates. Builds 5 to 8 did not, but still contained the update module. Builds also declared push notifications, Face ID and, on Apple TV, .torrent files without using them. All are removed.
4. Trakt or Simkl could stay linked beside the demo after the last account was disconnected, with no row in Settings. They are now unlinked, and a linked one always has its row.
5. The screenshots showed sample files you could not open. The new ones show the demo library.

LIVE ACCOUNT
Use the Real-Debrid API token in Sign-In Information. Its library holds four openly licensed Blender films. Please do not connect a personal account beside it: logins sync together.
iPhone, iPad: on Sign in, paste it under Real-Debrid and tap Save key.
Apple TV: choose "Enter an API key instead", enter it under Real-Debrid, choose done on the keyboard, then Save key.
DEMO, NO ACCOUNT
"Try the demo library" on Sign in. Three films play from the Internet Archive; Cosmos Laundromat shows an unfinished transfer. Adds and deletes are simulated until the app closes. To leave: Accounts, TorBox, Disconnect.

WHAT THE APP DOES
It lists and plays files in the user's own Real-Debrid, AllDebrid, TorBox, Premiumize, Offcloud or Debrid-Link account. It hosts nothing, sells nothing and has no peer-to-peer client.
- Sign in by API key, by code on the service's site where it offers that, or on Apple TV by QR code from a phone signed in on our site.
- Library: titles or transfers, search within the library, filters, sort, bulk delete, reinsert, duplicates.
- Add (+): magnet links, info hashes, .torrent files (iPhone, iPad), web links (TorBox). The service does the transfer. Magnet links in other apps open here.
- Player: subtitles, audio, chapters, speed, delays, sleep timer, other copies, next episode; or another player app.
- iPhone, iPad: share magnet, file or hash list links (a hash list opens on our site, where signed-in users can add its items), back up and restore, local episode alerts.
- Calendar: episodes of the user's shows.
- Trakt or Simkl, connected in Settings: watch history, Trakt lists the user made or liked, Simkl status lists. These can show titles the user does not have, with details (on iPhone and iPad also on Simkl's site) but nothing to play or download. A Trakt login saved on our site is used automatically.
- Hold a film or Continue Watching poster on Home or an episode's watched box for actions, a Calendar entry for its show, a row under Torrents to select it.
- Logins and settings sync through debridmediamanager.com, or the user's own server set in Accounts.
Some actions depend on the service: file selection is Real-Debrid only; TorBox also lists web and Usenet downloads. Nothing is switched on or off remotely.

NOT IN THIS APP
Our website and Android app have title search and a catalogue where releases can be added. This app has no such screen. It links to our site for Privacy policy, Help and support, hash lists and the TV sign-in page.

TO TEST
1. Play Tears of Steel for 40 seconds in the built-in player, return Home: Continue Watching.
2. Library, +, add: magnet:?xt=urn:btih:dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c&dn=Big+Buck+Bunny
3. The new copy appears under Torrents. Please delete that copy afterwards.

support@debridmediamanager.com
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
