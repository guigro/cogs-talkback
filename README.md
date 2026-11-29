# COGS Talkback

Talk from the COGS computer's microphone to one or more Media Masters:
- **live** (walkie-talkie: the room hears you while you speak),
- **recorded message** (the room hears the message when you release the button).

Works with the free version of COGS. Beta.

## How it works

```
COGS computer microphone
  └─> Control room page (browser, http://localhost:12180/regie/)
        └─> Relay (small Node program on the COGS computer, port 12180)
              └─> Talkback receiver on each Media Master (custom content)
                    └─> Room speakers (audio output set in COGS)
```

Why a relay: the COGS SDK does not let a plugin list Media Masters, write files, or stream audio.
The relay does all of that. Media Masters find it on their own (same machine as COGS, port 12180).

- Audio: 16-bit PCM, mono, 24 kHz, 40 ms chunks (about 48 kB/s per room, nothing for a local network).
- Expected delay: about 0.15 to 0.3 s (40 ms chunk, 80 ms anti-stutter margin, plus network and sound card).
- The 160 ms before the press are sent too, so the first syllable is not cut.
- Every talk (live or recorded) is kept as a WAV in `enregistrements/`, and can be replayed or sent again from the control room.
- Automatic cleanup every minute: files older than `garderMinutes`, and beyond `maxFichiers`.

## 1. Install on the COGS computer

### The desktop app (easiest)

Download the file for your system from the [latest release](https://github.com/guigro/cogs-talkback/releases/latest):

| System | File |
|---|---|
| Windows | `COGS-Talkback-<version>-windows-portable.exe` (nothing to install, just run it) |
| Mac with Apple Silicon (M1, M2, M3, M4...) | `COGS-Talkback-<version>-mac-arm64.zip` |
| Mac with Intel | `COGS-Talkback-<version>-mac-x64.zip` |
| Linux | `COGS-Talkback-<version>-linux-x86_64.AppImage` |

Not sure which Mac you have? Apple menu > About This Mac: "Chip: Apple M..." means Apple Silicon, "Processor: Intel" means Intel.

The app starts the relay and shows the control room, Screens and Settings in its window. No Node.js needed.
Closing the window stops the relay: keep the app open during the games.
Drop a screen folder anywhere on the window to analyse it in the Screens tab.

The app is not signed yet (beta), so the system warns you the first time:

- **macOS**: unzip, move "COGS Talkback" to Applications, double-click it. macOS says it cannot check the app:
  click Done (not Move to Trash). Open System Settings > Privacy & Security, scroll down to
  "COGS Talkback was blocked", click **Open Anyway**, then confirm with your password.
  Allow the microphone when asked, and incoming network connections if the firewall asks.
  If macOS says the app "is damaged", run this once in Terminal, then open it again:
  `xattr -dr com.apple.quarantine "/Applications/COGS Talkback.app"`
- **Windows**: SmartScreen says "Windows protected your PC": click **More info**, then **Run anyway**.
  Allow access on private networks when the firewall asks, otherwise Media Masters cannot reach the relay.
- **Linux**: make the file executable (`chmod +x COGS-Talkback-*.AppImage`) and run it. If it does not
  start, install `libfuse2`, or run it with `--no-sandbox`.

Settings, room names and recordings are kept in the app's data folder (macOS: `~/Library/Application Support/COGS Talkback`,
Windows: `%APPDATA%\COGS Talkback`, Linux: `~/.config/COGS Talkback`). An optional `config.json`
(see step 3 below) goes in that folder too.

### Or run the relay with Node.js

1. Install Node.js 20 or newer (https://nodejs.org).
2. Download this project ([zip](https://github.com/guigro/cogs-talkback/archive/refs/heads/main.zip)) and unzip it on the COGS computer.
3. (Optional) Copy `config.example.json` to `config.json` and edit it: how long recordings are kept, groups.
   The port is easier to change in the Settings tab (see [Change the relay port](#4-settings-change-the-relay-port)).
   Names in groups are the names shown in the control room (see [Room names](#room-names)).
   ```json
   { "port": 12180, "garderMinutes": 60, "maxFichiers": 200,
     "groupes": { "Whole floor": ["Lab Room", "Vault Room"] } }
   ```
   `"projetCogs": "/path/to/project.cogs"` forces the COGS project used for room names (by default: the one COGS opens).
4. Start the relay: double-click `start-mac.command` (Mac) or `start-windows.bat` (Windows), or run `npm install && npm start`.
   - Mac: if macOS blocks the file, right-click it, then Open.
   - Allow incoming connections for Node when asked, otherwise Media Masters cannot reach the relay.
5. Open **http://localhost:12180/regie/** on the COGS computer and click "Allow microphone".
   Use `localhost`: with an IP address, the browser refuses the microphone.

**Chrome on Mac refuses the microphone, even though it shows up in the list?** macOS gives microphone
access per browser. Open System Settings, Privacy & Security, Microphone, turn on Google Chrome, then
quit Chrome completely (Cmd+Q) and open it again. Firefox works as well.

## 2. Make your Media Masters receive the voice

The easy way is the **Screens** tab of the control room (http://localhost:12180/regie/, top left). Either
way, the voice plays on the audio output chosen for the Media Master in COGS.

### The Screens tab

- It lists the custom contents used by the Media Masters of your COGS project, with a status for each:
  "Talkback ready", "Can be converted", "Compiled app", "Not a COGS screen".
- **Convert** adds Talkback to a screen, in place, so nothing changes in COGS. A full copy of the screen is
  made first, in the `talkback-backups` folder of the project. **Undo** puts the original back (the
  converted version is kept aside, nothing is ever deleted). Reload the screen on the Media Masters after.
- **Another folder**: analyse and convert any folder (paste its path, or Browse). In the desktop app, you
  can also drop the folder anywhere on the window.
- The Screens tab works only on the COGS computer itself: other devices of the network cannot read or
  change your files.
- **Compiled screens** (React, Vite...), two ways:
  - **Add without the source**: Talkback is placed before the app in its page and listens to the
    connection the app opens to COGS (settings, audio output, states and events). Works right away,
    nothing to install. If you rebuild the screen from its source and copy it again, convert it again
    (the tab shows it).
  - **From the source folder**: choose the source folder; Talkback is added to the source (kit in
    `public/`, two tags in the page, manifest entries) and the screen is rebuilt with the project's own
    `build` command, then put in place after a backup. Talkback then stays in every future build. Needs
    Node.js and the project dependencies on the COGS computer: if something is missing, the tab says
    exactly what to install or run, and nothing is changed. A copy of the changed source files is kept
    next to the source folder.
- **Voice overlay**: when converting, choose what the screen shows while you talk (nothing, Signal,
  Terminal, Badge, Alert; see http://localhost:12180/overlays/). It can be changed later in COGS with the
  "Voice overlay" and "Overlay text" settings.

### Option A: the ready-made Talkback screen

For a Media Master that plays what COGS sends (images, videos, sounds, text hints, timer) and no custom
puzzle: this screen does the same, plus the Talkback voice.

1. Screens tab, "Ready-made Talkback screen": **Add to this project** (or **Download** the zip and copy the
   `talkback-receiver` folder into the `client_content/` folder of your COGS project).
2. In COGS, on the Media Master: choose the custom content "Talkback receiver", then use the usual
   "Play image / video / audio" and "Send hint" actions.
3. Settings:
   - **Talkback name**: leave empty to use the Media Master name from COGS. Fill it only to show another name.
   - **Relay port**: 12180 by default. **Relay address**: empty = the COGS computer (normal case).
   - **Volume** (0 to 100): volume of the voice.
   - **Background colour** (for example `#000000`), **Show timer**, **Hint text size**.
   - **Show status**: always show the small Talkback line bottom left. Off by default: it then shows only
     when something is wrong (relay unreachable, sound blocked).

Works with COGS 5.10 and newer (media states) and with older versions (media events). With COGS 5.9 and
older, "when the audio/video ends" behaviours in COGS may not be triggered by this screen.

### Option B: add Talkback to your existing custom content by hand

What the Screens tab does for you, if you prefer to do it yourself (or for a compiled app, in its source).

Your custom content keeps doing everything it does today (videos, images, sounds, puzzles).
Talkback only adds a hidden audio player that plays the voice on top.

**Step 1: copy one file.** Copy `cogs/client_content/talkback-receiver/talkback.js` into your custom
content folder (next to its `index.html`). If your content does not already include the COGS SDK as a
script file, copy `cogs-client.js` too.

**Step 2: load it**, after the COGS SDK, in your `index.html`:

```html
<script src="cogs-client.js"></script>  <!-- skip if you already load the COGS SDK -->
<script src="talkback.js"></script>
```

**Step 3: one line** after you create your COGS connection (or, if you cannot reach that line, call
`TalkbackReceiver.autoAttach()` in a script placed in `<head>` before your app: it finds the connection
by itself):

```js
const cogs = new COGS.CogsConnection(manifest); // your existing code
TalkbackReceiver.attach(cogs);                   // add this
```

If your content is built with npm (`import { CogsConnection } from '@clockworkdog/cogs-client'`, React,
Vite...), keep the `<script src="talkback.js">` tag in your `index.html` (or put the file in `public/`),
and call `window.TalkbackReceiver.attach(cogs)` once your connection exists.

That's it: the Media Master now shows up in the control room, under its name in COGS
(see [Room names](#room-names)).

**Step 4 (recommended): add the Talkback settings to your manifest.** Everything is optional: the kit
uses whatever it finds in your `cogs-plugin-manifest.json`. Merge these entries into your existing
`config`, `state` and `events`:

```json
{
  "config": [
    { "name": "Talkback name", "value": { "type": "string", "default": "" } },
    { "name": "Relay port", "value": { "type": "number", "integer": true, "min": 1, "max": 65535, "default": 12180 } },
    { "name": "Relay address", "value": { "type": "string", "default": "" } },
    { "name": "Volume", "value": { "type": "number", "min": 0, "max": 100, "default": 100 } }
  ],
  "state": [
    { "name": "Relay connected", "value": { "type": "boolean", "default": false }, "writableFromClient": true },
    { "name": "Voice playing", "value": { "type": "boolean", "default": false }, "writableFromClient": true }
  ],
  "events": {
    "fromCogs": [{ "name": "Cut voice" }],
    "toCogs": [{ "name": "Voice received" }]
  }
}
```

| Entry | What it does |
|---|---|
| `Talkback name` | Only if you want another name than the Media Master name in COGS. |
| `Relay port`, `Relay address` | Only if the relay is not on the COGS computer or not on port 12180. |
| `Volume` | Voice volume, 0 to 100. If your manifest already has a setting called `Volume` for something else, it would apply to the voice too: leave this one out and pass `{ volume }` in the options instead (see below). |
| `Relay connected` (state) | True while the screen is connected to the relay. |
| `Voice playing` (state) | True while the control room talks to this room. Use it in a COGS behaviour, for example to lower the music. |
| `Voice received` (event) | Sent to COGS at the start of each talk. |
| `Cut voice` (event) | Send it from COGS to stop the voice in this room. |

After editing the manifest, reload the project in COGS so it sees the new settings.

**Options**, all optional, each one overrides the matching setting:

```js
const talkback = TalkbackReceiver.attach(cogs, {
  name: 'Lab Room',          // name in the control room
  relayAddress: '',          // default: the COGS computer
  relayPort: 12180,
  volume: 0.8,               // 0 to 1
  onState(s) {
    // s.relay: 'connecting' | 'connected' | 'lost'
    // s.soundEnabled: false if the browser blocks sound (needs one click outside a Media Master)
    // s.playing: null | 'live' | 'message'
    // s.name, s.relayUrl
  },
});

talkback.stop();          // stop the voice now
talkback.setVolume(0.5);  // 0 to 1
talkback.setName('Vault Room');
talkback.state;           // last state, same shape as onState
```

**Requirements and pitfalls**
- The Media Master must reach the COGS computer on port 12180 (firewall of the COGS computer).
- If your page sets a Content-Security-Policy, allow `http://<COGS computer>:12180` in `script-src` and `connect-src`.
- The audio engine is downloaded from the relay. If the relay is not running yet, the kit retries every
  5 seconds, and your content runs normally meanwhile.
- On a real Media Master, sound starts without a click. In a normal browser (for testing), click once in the page.

## Room names

Each room shows up in the control room under the name of its Media Master in COGS, with nothing to set up:
a paired Media Master gives its serial number to its screen, and the relay finds that number in the COGS
project (it only reads the project, it never changes it). The control room shows which project it uses, at
the top. The rooms of the project that have Talkback but are switched off show up greyed out ("Offline").

Which name wins, from strongest to weakest:
1. a name given in the control room (pencil button on the room, kept by the relay in `renommages.json`;
   "Automatic name" goes back to the COGS name),
2. the **Talkback name** setting of the screen in COGS,
3. the Media Master name in COGS,
4. an automatic name (`Media Master <serial>`), when the COGS project is not found.

## 3. Talk

Open **http://localhost:12180/regie/** on the COGS computer.

- Choose the microphone in the list (Mac, Windows, Linux: these are the microphones the browser sees).
- Pick the mode with the switch (it is a setting, you do not talk with it):
  - **Live** (red): the room hears you while you speak, like a walkie-talkie.
  - **Message** (blue): you record a message, the room hears all of it when you release the button.
- Hold a "Talk to" button: Everyone, a group, or one Media Master.
  Option "click to talk, click again to stop" for long announcements.
- Space bar: talks to the last target used.
- "Recent messages": listen again, and send a message again to another target.
- Maximum length of one talk: 120 s.
- The control room is in English. A French version is available with the FR button at the top right (remembered), or `?lang=fr` in the address.

## 4. Settings: change the relay port

The relay uses port **12180**. Keep it unless another program on the COGS computer already uses it.

- **Port already taken when the relay starts**: the relay does not crash. If it is another Talkback, it
  says so and stops (open the control room address it prints). Otherwise it starts on the next free port,
  and the control room shows a banner: "Keep port 12181 and update my screens" fixes everything in one click.
- **Change it yourself**: Settings tab, "Change the port". Every Media Master screen connects to this
  port, so the tab offers (ticked by default) to change the "Relay port" default of every converted
  screen of the COGS project at the same time, with a backup of each screen first (Undo in the Screens
  tab puts a screen back). It shows the list before you apply.
- The relay moves to the new port at once, and the control room reopens at the new address
  (the browser may ask for the microphone again).
- Each screen uses the new port the next time it loads: restart the Media Masters or reload their screens.
  COGS picks up the new default without reopening the project (checked with COGS 5.9.9).
- Not updated automatically, the tab warns about them: a Media Master whose "Relay port" was typed by
  hand in COGS (change it there), and screens outside the COGS project.
- The choice is kept in `reglages.json` next to the relay. The `PORT` environment variable, if set, wins.

## Try it without a real Media Master

**With COGS (simulator).** The `talkback-test/` project contains a Media Master "Salle Test" (not paired)
with the Talkback screen. With COGS open on this project, open in Chrome:
`http://localhost:12095/simulator/Salle%20Test`. Chrome then behaves exactly like that Media Master.

To add the screen to another project (COGS closed):
`python3 outils/ajouter-media-master.py <project.cogs> "<Media Master name>"`
(a dated backup is made in `backups/claude/` next to the project).

**Free COGS version trap**: only the first devices in the project list are allowed to connect.
A Media Master placed after others (for example after a Digital Master, DC Master and RFID Master) is
rejected, and the COGS log (`~/Library/Logs/COGS/cogs.log` on Mac) shows "serial doesn't match an enabled
assigned client". The script therefore puts the Media Master at the top of the list.

**Without COGS.** With the relay running, open on any device of the network (phone, other computer):
`http://<COGS computer IP>:12180/recepteur/?nom=Test`. The relay prints the right addresses when it
starts. It shows up in the control room like a Media Master.

## Tests

- `npm test`: relay (routing by target and group, WAV, cleanup, path safety), screen converter
  (analysis, conversion, Undo, manifests in JSON and JS, refusals) and port settings (busy port,
  port change with screens updated and backed up, second Talkback refused).
- `node tests/navigateur/e2e-ecrans.mjs [folder]`: Screens tab in Chrome on a fake project (convert, load,
  Undo, folder browser, security), and the ready-made screen playing fake COGS media.
- `npm run test:navigateur [folder]`: full chain in Chrome with a fake 440 Hz microphone, including an
  existing custom content that only adds `talkback.js`.
- `node tests/navigateur/e2e-reglages.mjs [folder]`: Settings tab in Chrome with the port already taken
  (banner, keep the port, refused port with a free one proposed, move to a new port, screens updated).
- `npm run app` runs the desktop app from the sources; `npm run dist:mac` (or `dist:win`, `dist:linux`) builds it in `dist/`.
- `node tests/navigateur/e2e-app.mjs [folder] [packaged app]`: the desktop app window (relay started by the app,
  microphone, native folder picker, folder dropped on the window, Talkback already running). Without the
  second argument the app runs from the sources; give the app binary to test a packaged build.
- `node tests/navigateur/e2e-cogs.mjs "Salle Test" [folder]`: same with the real COGS open on `talkback-test/`.

## Feedback wanted from beta testers

- Real delay felt, and sound quality with your microphone.
- Media Master audio output: does the voice come out of the right speakers?
- Firewall of the COGS computer (port 12180 open on the local network).
- Adding `talkback.js` to your own custom content: what went wrong?
- What was hard to install.

## Roadmap

- COGS plugin: control room in a COGS window, and COGS actions (replay a message, cut the voice everywhere).
- MP3 export.

## License

MIT, see `LICENSE`. The `cogs-client.js` file comes from the Clockwork Dog COGS SDK (MIT as well, see `LICENSE-cogs-client.txt`).
The control room fonts, Barlow Condensed and JetBrains Mono, are under the SIL Open Font License (see `public/regie/polices/`).
