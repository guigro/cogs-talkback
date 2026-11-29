# COGS Talkback

[Version française](README.md)

Talk from the COGS computer's microphone to one or more Media Masters:
- **live** (walkie-talkie: the room hears you while you speak),
- **recorded message** (the room hears the message when you release the button).

Beta, step 1 (test kit).

## How it works

```
COGS computer microphone
  └─> Control room page (browser, http://localhost:12180/regie/)
        └─> Relay (small Node program on the COGS computer, port 12180)
              └─> "Talkback receiver" custom content on each Media Master
                    └─> Room speakers (audio output set in COGS)
```

Why a relay: the COGS SDK does not let a plugin list Media Masters, write files, or stream audio.
The relay does all of that. The Media Master custom content finds it on its own (same machine as
COGS, port 12180).

- Audio: 16-bit PCM, mono, 24 kHz, 40 ms chunks (about 48 kB/s per room, nothing for a local network).
- Expected delay: about 0.15 to 0.3 s (40 ms chunk, 80 ms anti-stutter margin, plus network and sound card).
- The 160 ms before the press are sent too, so the first syllable is not cut.
- Every talk (live or recorded) is kept as a WAV in `enregistrements/`, and can be replayed or sent again from the control room.
- Automatic cleanup every minute: files older than `garderMinutes`, and beyond `maxFichiers`.

## Language

The control room and the room screens follow the computer's language (French or English).
The FR / EN buttons at the top right of the control room switch it, and the choice is remembered.
You can also force it in the address: `http://localhost:12180/regie/?lang=en`.

## Install on the COGS computer

1. Install Node.js 20 or newer (https://nodejs.org).
2. Copy this folder to the COGS computer.
3. (Optional) Copy `config.example.json` to `config.json` and edit it: port, how long recordings are kept, groups.
   Names in groups are the "Talkback name" of the screens.
4. Start the relay: double-click `demarrer.command` (Mac) or `demarrer.bat` (Windows), or run `npm install && npm start`.
   - Mac: if macOS blocks the file, right-click it, then Open.
   - Mac: allow incoming connections for Node when asked, otherwise Media Masters cannot reach the relay.
5. Open **http://localhost:12180/regie/** on the COGS computer and click "Allow microphone".
   Use `localhost`: with an IP address, the browser refuses the microphone.

**Chrome on Mac refuses the microphone, even though it shows up in the list?** macOS gives microphone
access per browser. Open System Settings, Privacy & Security, Microphone, turn on Google Chrome, then
quit Chrome completely (Cmd+Q) and open it again. Firefox works as well.

## Install in COGS (each Media Master)

1. Copy `cogs/client_content/talkback-receiver/` into the `client_content/` folder of your COGS project.
2. In COGS, on the Media Master: choose the custom content "Talkback receiver".
3. Custom content settings:
   - **Talkback name**: the name shown in the control room (e.g. "Lab Room"). If empty, an automatic name is used.
   - **Relay port**: 12180 by default.
   - **Relay address**: empty = the COGS computer (normal case). Fill it only if the relay runs elsewhere.
   - **Volume** and **Show status** (small status line bottom left, turn it off during games).
4. Sound plays on the audio output chosen for this Media Master in COGS.

In COGS, the screen also exposes:
- the states `Relay connected` and `Voice playing`, usable in behaviours, for example to lower the music while the control room talks,
- the event `Voice received`, sent at the start of each talk,
- the event `Cut voice`, to stop it from COGS.

Step 1 limit: a Media Master showing this custom content no longer plays regular COGS images and videos.

## Try it with COGS but without a real Media Master (simulator)

The `talkback-test/` project contains a Media Master "Salle Test" (not paired) with the Talkback screen.
With COGS open on this project, open in Chrome: `http://localhost:12095/simulator/Salle%20Test`.
Chrome then behaves exactly like the Media Master "Salle Test".

To add the screen to another project (COGS closed):
`python3 outils/ajouter-media-master.py <project.cogs> "<Media Master name>"`
(a dated backup is made in `backups/claude/` next to the project).

**Free COGS version trap**: only the first devices in the project list are allowed to connect.
A Media Master placed after others (for example after Digital Master, DC Master, RFID Master) is rejected,
and `~/Library/Logs/COGS/cogs.log` shows "serial doesn't match an enabled assigned client".
The script therefore puts the Media Master at the top of the list.

## Try it without COGS

With the relay running, open on any device of the network (phone, other computer):
`http://<COGS computer IP>:12180/recepteur/?nom=Test`
The relay prints the right addresses when it starts. It shows up in the control room like a Media Master.

## Using the control room

- Choose the microphone in the list (Mac, Windows, Linux: these are the microphones the browser sees).
- **Live** or **Recorded message** mode.
- Hold a "Talk to" button: Everyone, a group, or one Media Master.
  Option "click to talk, click again to stop" for long announcements.
- Space bar: talks to the last target used.
- "Recent messages": listen again, and send a message again to another target.
- Maximum length of one talk: 120 s.

## Tests

- `npm test`: relay (routing by target and group, WAV, cleanup, path safety).
- `npm run test:navigateur [folder]`: full chain in Chrome with a fake 440 Hz microphone, in French and in English.
- `node tests/navigateur/e2e-cogs.mjs "Salle Test" [folder]`: same with the real COGS open.

## Feedback wanted from beta testers

- Real delay felt, and sound quality with your microphone.
- Media Master audio output: does the voice come out of the right speakers?
- Firewall of the COGS computer (port 12180 open on the local network).
- What was hard to install.

## License

MIT, see `LICENSE`. The `cogs-client.js` file comes from the Clockwork Dog COGS SDK (MIT as well, see `LICENSE-cogs-client.txt`).
