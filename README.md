# FaithScreens

A lightweight worship presentation app for Mac. Built to be simpler than ProPresenter and more flexible than WorshipTools Presenter.

## Launch

Double-click **FaithScreens.command**, or from Terminal:

```bash
npm start
```

## What it does

- **Services**: build the Sunday running order in the Service tab: add songs from the library, scripture references, images/videos, and slide decks, then click items top to bottom during the service. Reorder with the arrows, rename freely, keep as many services as you like.
- **Runs on arrow keys alone**: when an item was opened from the service order, pressing Next past its last slide flows straight into the next item (and Prev at the first slide steps back to the previous item's last slide) - the whole service can be driven start to finish with one key. Songs opened directly from the Songs tab never auto-advance into a service.
- **Refresh a slide deck**: a deck remembers where it came from, so Refresh pulls it again: the latest version from the Google Slides link (picking up edits made since you imported it), or a re-read of the original PowerPoint, Keynote or PDF on disk. The button sits in the deck header when a deck is open, and on the service row when you hover it. Old page images are deleted so nothing piles up.
- **Slide decks (PowerPoint / Keynote / Google Slides / PDF)**: + Slides takes `.pptx`, `.ppt`, `.key`, and `.pdf` files directly, or a pasted Google Slides share link (the deck must be set to "Anyone with the link"). PowerPoint and Keynote files are converted on your Mac automatically (LibreOffice silently if installed, otherwise Keynote or PowerPoint). Every page becomes a slide you can click through on all outputs.
- **Clean chroma keying**: with a green or blue stream background, the dark band, text shadow, and outline all switch off automatically - bare white text on a uniform key color, so OBS keys it cleanly with no fringing.
- **Song orders**: a song can keep saved orders (Verse 1, Chorus, Verse 2, Chorus...). Pick one from the Order menu in the song header, or press Edit order to build one by clicking sections. The chosen order is remembered with the song and used every time it opens, including from a service.
- **Slide colours**: every slide is tagged by its section, so choruses, verses and bridges are told apart at a glance in the deck and in the song order builder.
- **Text slides**: + Text in a service makes a typed announcement or welcome slide without creating a song. Blank lines split it into separate slides; double-click the item to edit it.
- **Copy a service**: the Copy button duplicates the running order so next week starts from last week.
- **Quick find**: press Cmd+K to jump to any song, any item in the current service, or type a reference like John 3:16 to look it up.
- **Countdown on the audience screen**: tick Main screen next to the timer and the countdown shows big on the projector with your own label (for example "Service starts in"), the pre-service standard. It drops to a small readout at the bottom while lyrics are live, and the stage display keeps its own copy.
- **Songs**: searchable library, slides per verse/chorus section, click any slide to send it live. Import existing lyric files (plain text, ChordPro, OpenLyrics XML) or type songs in with the built-in editor. Ships with 16 classic public-domain hymns (Amazing Grace, It Is Well, Be Thou My Vision, Blessed Assurance, Come Thou Fount...). Contemporary songs are copyrighted - the words alone are protected, which is what CCLI licensing covers - so bring them in legally via your church's CCLI SongSelect export (ChordPro/text), which imports directly.
- **Sheet music (notation)**: the **Notation** button in a song's header attaches one image per section (Verse 1, Chorus...) - export lines from MuseScore (free) as PNG/SVG, or crop public-domain hymnal scans. Slides in that section then show the notation on a clean white band: lyrics above the band on the main screen, a big white card on the stage display, and a keyable white band on the stream. Settings > Outputs has a per-output on/off, and slides without notation show text as usual - so notation songs and lower-third-text songs mix freely in one service.
- **Bible**: type a reference (`John 3:16-18`, `Psalm 23`, `1 Cor 13:4-7`), get one slide per verse instantly. **KJV, ASV, and BSB** are bundled and work offline. **ESV** is not included because it is licensed, but a free api.esv.org key lets you look it up online.
- **Backgrounds**: import as many images and video loops as you want in Settings > Media. **Click one to make it the global default** behind all songs, scripture, and text - it gets a DEFAULT badge, and Plain Color clears it. Optionally, a specific song can carry its own background via the **Background** button in the song's header (saved with the song; "Use global default" removes it).
- **Sidebar**: four tabs - Service, Songs, Bible, and Settings (with Media / Theme / Outputs sections inside Settings).
- **Theme**: font, size, weight, color, shadow, alignment, all-caps, lines per slide, and the slide transition: **Fade** (a pure ~0.2s opacity fade, no movement) or **Cut** (instant, broadcast-style). Applies to slide text, backgrounds, black screen, and the stream lower third alike. The stage display always cuts instantly, since the band needs the words with zero delay. Changes apply live and save automatically.
- **Main Output**: there is no "open output" step. The first time you put something live, all outputs open by themselves: main fullscreen on the projector display, stage on a spare display, stream as a window. The Output On/Off chips are the one control: off blacks that output out instantly, on brings it back (and reopens its window if you closed it).
- **Outputs tab (settings)**: pin each output (Main / Stage / Stream) to a specific physical display - pinned outputs open on their display automatically every time the app launches, so the projector and stage monitor are always right without any setup on Sunday. "Identify Displays" flashes a number on every screen so you know which is which. Changing an assignment moves the open window immediately.
- **Per-output content**: choose what each output shows beyond the lyrics. The caption line on the main screen and on the stream lower third can each independently show the song title/reference, title + author, copyright/CCLI, custom text (e.g. a service name), or nothing. The stage display's clock and next-slide preview can each be switched off. Stream look settings (chroma-key background, text size, dark band) live here too.
- **Stream (lower thirds)**: a separate window for livestream capture (OBS window capture, or chroma key with the green/blue background option). Shows lyrics/scripture as a lower third only. Photos, videos, and backgrounds on the main screen never appear here: if the main output is showing a photo with the text hidden, the lower third clears itself.
- **Stage display**: a confidence monitor for the worship team, with the current slide big, the next slide previewed in yellow, a clock, and a status badge (LIVE / MEDIA / TEXT HIDDEN / BLACK) showing what the congregation actually sees. It keeps showing the words even when the main screen is blanked. Opens fullscreen on a spare display when one is free (it avoids the one the main output is using), otherwise as a window you can drag anywhere.
- **Media cues**: press the &#9654; button on any item in Backgrounds to play it fullscreen across ALL outputs at once (main, stage, and stream). Press &#9654; again to stop, or click any slide to go back to lyrics. Video audio plays through the main output only. Clicking a media item (rather than &#9654;) still just sets it as the lyric background, which never appears on the stream.
- **Output on/off**: one toggle per output (Main / Stage / Stream) in the right-hand panel. Turning one off blacks it out instantly (video sound is silenced too); the same button turns it back on and it resumes exactly where the live state is.
- **Messages**: type a message, tick which outputs get it (Main, Stage, Stream in any combination), and press Show Message. The audience sees a clean banner at the top of the main screen, the stage gets a bold amber alert bar, and the stream gets a top banner. Clear removes it everywhere.
- **Timers**: a countdown ("5" for five minutes, or "9:30" to count down to a clock time) or an elapsed timer, shown big on the stage display next to the clock; countdowns turn red in the final minute and keep counting negative if the preacher runs over.
- **Clear to Logo**: press Logo (or L) and the main screen and stream show your church logo letterboxed on black - the classic pre-service / "be right back" screen. Pick the image once in Settings > Outputs. The stage display keeps showing lyrics with a LOGO badge.
- **Watermark**: a small persistent logo overlay in any corner of the main screen and/or the stream, set per output in Settings > Outputs.
- **Loop**: turn on Loop with a per-slide seconds value and the current deck auto-advances and wraps around - made for pre-service announcement loops (pairs perfectly with an imported slides deck).
- **Remote control API**: enable in Settings > Outputs and any Stream Deck, Bitfocus Companion, or phone browser can drive the app over HTTP: `/v1/next`, `/v1/previous`, `/v1/blank`, `/v1/black`, `/v1/clear`, `/v1/logo`, `/v1/message?text=...&main=1&stage=1&stream=0`, `/v1/message/clear`, `/v1/timer/countdown?minutes=5`, `/v1/timer/elapsed`, `/v1/timer/clear`, and `/v1/status` (JSON of the live state). Localhost by default; tick "Allow other devices" for LAN control. Other devices must add the key shown in Settings, so in Companion or a Stream Deck "Website" action point a button at e.g. `http://<booth-mac-ip>:7777/v1/next?key=<your key>`. Web pages open on the same computer are refused.

## Live controls

| Key | Action |
|-----|--------|
| Right / Space / Down | Next slide |
| Left / Up | Previous slide |
| B | Hide/show text (background keeps playing) |
| N | Black screen |

## Sharing the app with other Macs

```bash
./build-dmg.sh
```

This produces `dist/FaithScreens.dmg` - a single file to share. It contains a universal app (Apple Silicon + Intel), an Applications shortcut for drag-install, and install instructions. Every install keeps its own local library (see below); nothing is shared between machines.

The app is ad-hoc signed, not notarized. Recipients who download the DMG will need System Settings > Privacy & Security > "Open Anyway" on first launch (the included How to Install.txt walks them through it). To remove that friction entirely, enroll in the Apple Developer Program ($99/yr) and notarize - ask Claude to wire up `@electron/notarize` once you have a Developer ID.

## Moving over from WorshipTools

Settings > Import > **Find WorshipTools data** copies a church's WorshipTools account into FaithScreens. Run it on the Mac where WorshipTools Presenter is installed and signed in: it reads the offline copy Presenter keeps in `~/Library/Application Support/Presenter`. **Choose folder...** takes a Presenter folder copied from another Mac instead.

- Songs come over with their section names, exact slide breaks, WorshipTools arrangements, author, copyright and CCLI number. A song also gets the background its most recent service used.
- Services come over with songs, videos and images, PowerPoint decks (using the slide images Presenter already rendered), WorshipTools text slides and Google Slides links. Group headers and blank cues are skipped.
- The bundled sample hymns step aside for the church's own copy of the same hymn. Songs the church typed into FaithScreens are kept, and nothing is duplicated.
- WorshipTools is only read, never changed, and Presenter's sign-in details are not read. Running Import again only brings in what changed in WorshipTools since the last run.

Presenter only keeps a media file on the Mac once it has used it, so older videos and decks may still be in WorshipTools' cloud. The Import panel lists them by last use. Open those services in Presenter so it downloads them, then import again. Google Slides decks that are not shared by link need Refresh slides once sharing is turned on.

## What is saved, and what resets

Everything you set up is written to disk the moment you change it, so it is all still there after you quit the app or shut the Mac down:

- Songs, lyrics, saved song orders (and which order a song uses by default), per-song backgrounds and sheet music
- Services and every item in them, including which service you had open last
- Settings: which display each output is pinned to, captions, notation toggles, stream look, logo, watermark, remote control, theme and transition
- Imported media, rendered slide pages, and any Bible translation installed on that Mac

Three things reset on purpose every launch: whatever was live on screen (the app never reopens showing a slide), the Output On/Off chips (they go back to on, so nobody inherits a dark stream from last week without realising), and the session controls (timer, message, loop).

Pinned outputs reopen on their own display at launch. If macOS renumbers the displays after a reboot or a cable swap, the pin is matched by the display's name and size instead of its number and then repairs itself, and Settings > Outputs says where each output will actually open. A display that is pinned but unplugged says "not connected" rather than quietly reverting to Auto.

## Moving a service to another computer

**Save as file...** on the Service tab makes one `.faithservice` file with the running order, songs, slides and media. **Open file...** on the other computer adds it. Songs and media already there are never overwritten: identical ones are reused and different ones are added beside them. Bible passages travel as references, so the other computer needs the same translation installed. Share song files only as your church's licences allow.

## Planning in a browser

`npm run build:web` builds the planner into `dist/web`, a plain website with no server code or accounts. Someone can build a service on any computer, then **Save as file...** and send it to the church computer, which opens it with **Open file...**.

- The person running Sundays uses **Songs > Save songs for planner...** once, so planners can pick from the church's own songs.
- Songs, services and media stay in the planner's own browser and are never uploaded. Clearing the browser's data deletes them, so save finished services as files.
- PowerPoint, Keynote and Google Slides decks need to be exported as PDF first. ESV is only on the church computer.
- Projectors, timers, messages and the stream stay in the desktop app.

## Backups

FaithScreens makes a dated backup of songs, services and settings when it opens, before imports, deletions and restores, and while you work. Copies are kept for 30 days in **Settings > Backups**, where one click goes back to any of them. The state before a restore is backed up too, so a restore can be undone.

- **Second place**: pick a USB drive or a Google Drive, iCloud or Dropbox folder and FaithScreens copies its backups and media there each time it opens. API keys are left out of that copy. A new computer can bring everything over with **Restore from another computer**.
- **Damaged files**: saves are atomic. If a file is still damaged somehow, the app falls back to the previous save, then to the newest good backup, and tells you. The damaged file is kept.
- **Deleted media** goes to the `deleted-media` folder for 30 days.

## On Sunday

- The computer and its screens stay awake while any output is open.
- If a projector is unplugged, its window closes instead of covering the operator's screen, and it comes back when the projector does.
- If the operator window crashes, the audience screens keep showing the current slide while it reloads and returns to that slide.
- Closing the operator window asks first while screens are on, and only one copy of the app can run at a time.

## Where your data lives

Songs, settings, and imported media are stored in `~/Library/Application Support/FaithScreens/`. The song library is a plain JSON file you can back up or share.

## Adding Bible translations

Drop a JSON file into `data/bibles/` using the same format as `kjv.json` (an array of 66 books in standard order, each with a `chapters` array of verse-string arrays). The filename (minus `.json`) becomes the translation name in the dropdown.

## Project layout

```
main.js              Electron main process (windows, storage, IPC)
wtimport.js          WorshipTools migration (reads Presenter's offline data)
preload.js           Secure bridge between UI and main process
src/control/         Operator interface
src/output/          Projector output + stream lower-thirds output
src/shared/          Song file parser, Bible reference engine
data/bibles/         Offline Bible translations
sample-songs/        16 public-domain hymns, seeded into the library (new ones
                     added on update; hymns you delete stay deleted)
```

## License

FaithScreens is free for churches, individuals and other noncommercial use under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). You may not sell it or use it commercially.

The bundled Bible texts (KJV, ASV, BSB) and the 16 hymns are in the public domain and are not covered by that license. The ESV is not included.

## Contributing

This repository is public so anyone can download and read it. Only the maintainer can change it, so pull requests from others are not accepted. To report a security problem, see [SECURITY.md](SECURITY.md).
