/*
 * COGS Talkback: drop-in receiver for any COGS custom Media Master content.
 * https://github.com/guigro/cogs-talkback (MIT)
 * TALKBACK_KIT_VERSION 1.3.0
 *
 * Usage, in your custom content, after creating your CogsConnection:
 *
 *   <script src="talkback.js"></script>
 *   const talkback = TalkbackReceiver.attach(cogs);
 *
 * Optional manifest entries are picked up automatically when present (see README):
 *   config: "Talkback name", "Relay port", "Relay address", "Volume",
 *           "Voice overlay" (None, Signal, Terminal, Badge, Alert), "Overlay text"
 *   state:  "Relay connected", "Voice playing"   (writableFromClient: true)
 *   events: toCogs "Voice received", fromCogs "Cut voice"
 *
 * The audio engine itself is downloaded from the relay (http://<COGS computer>:12180),
 * so updating the relay updates every screen.
 */
(function () {
  'use strict';

  const VERSION = '1.3.0'; // keep in sync with TALKBACK_KIT_VERSION above
  const DEFAULT_PORT = 12180;
  const RETRY_MS = 5000;

  function loadScript(url) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = url;
      s.onload = resolve;
      s.onerror = () => {
        s.remove();
        reject(new Error('Cannot load ' + url));
      };
      document.head.append(s);
    });
  }

  // ---------- voice overlay: shown on the screen while the control room talks ----------
  const OVERLAYS = ['Signal', 'Terminal', 'Badge', 'Alert'];
  const OVERLAY_CSS = `
.tb-ov{position:fixed;inset:0;z-index:2147483000;pointer-events:none;display:grid;place-items:center;opacity:0;transition:opacity .25s ease;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#fff}
.tb-ov.tb-on{opacity:1}
.tb-ov .tb-t{letter-spacing:.28em;text-transform:uppercase;font-weight:800;text-align:center;padding:0 4vw}
/* Signal: pulsing rings and a voice meter */
.tb-signal{background:radial-gradient(circle at 50% 50%,#0b1a2acc,#000d 70%)}
.tb-signal .tb-c{display:grid;justify-items:center;gap:4vh}
.tb-signal .tb-r{position:relative;width:22vh;height:22vh}
.tb-signal .tb-r i{position:absolute;inset:0;border:.5vh solid #5cc8ff;border-radius:50%;animation:tb-ring 2s ease-out infinite;opacity:0}
.tb-signal .tb-r i:nth-child(2){animation-delay:.66s}.tb-signal .tb-r i:nth-child(3){animation-delay:1.33s}
.tb-signal .tb-r b{position:absolute;inset:32%;border-radius:50%;background:#5cc8ff;box-shadow:0 0 6vh #5cc8ff}
.tb-signal .tb-w{display:flex;gap:.8vh;height:8vh;align-items:center}
.tb-signal .tb-w i{width:1vh;height:30%;background:#5cc8ff;border-radius:1vh;animation:tb-bar .9s ease-in-out infinite}
.tb-signal .tb-w i:nth-child(2n){animation-delay:.15s}.tb-signal .tb-w i:nth-child(3n){animation-delay:.3s}.tb-signal .tb-w i:nth-child(5n){animation-delay:.45s}
.tb-signal .tb-t{font-size:5vh;color:#d9f3ff;text-shadow:0 0 3vh #5cc8ff}
/* Terminal: green text on black, typed, with scan lines */
.tb-terminal{background:#000e;background-image:repeating-linear-gradient(0deg,#0000 0 3px,#00ff6608 3px 4px)}
.tb-terminal .tb-t{font:600 5vh/1.4 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.12em;color:#39ff7a;text-shadow:0 0 1.2vh #39ff7a;text-align:left}
.tb-terminal .tb-t::before{content:'> '}
.tb-terminal .tb-t::after{content:'_';animation:tb-blink 1s steps(1) infinite}
.tb-terminal .tb-t span{display:inline-block;overflow:hidden;white-space:nowrap;vertical-align:bottom;animation:tb-type 1.2s steps(24) both}
/* Badge: small, top right, does not hide the game */
.tb-badge{place-items:start end;padding:3vh 3vw}
.tb-badge .tb-c{display:flex;align-items:center;gap:1.5vh;padding:1.4vh 2.4vh;border-radius:99px;background:#000c;border:.3vh solid #ff3b2f;box-shadow:0 0 3vh #ff3b2f66}
.tb-badge .tb-d{width:2vh;height:2vh;border-radius:50%;background:#ff3b2f;animation:tb-blink 1s steps(1) infinite}
.tb-badge .tb-t{font-size:2.6vh;letter-spacing:.2em;padding:0}
/* Alert: striped banner across the screen */
.tb-alert{background:#0008}
.tb-alert .tb-c{width:100%;padding:3vh 0;background:repeating-linear-gradient(-45deg,#ffb23e 0 3vh,#1a1a1a 3vh 6vh);box-shadow:0 0 0 1vh #000}
.tb-alert .tb-t{display:block;margin:0 auto;width:max-content;max-width:90vw;padding:2vh 4vh;background:#111;color:#ffb23e;font-size:6vh;animation:tb-blink 1.2s steps(1) infinite}
@keyframes tb-ring{0%{transform:scale(.35);opacity:.9}100%{transform:scale(1.6);opacity:0}}
@keyframes tb-bar{0%,100%{height:20%}50%{height:100%}}
@keyframes tb-blink{50%{opacity:.25}}
@keyframes tb-type{from{max-width:0}to{max-width:100%}}
@media (prefers-reduced-motion:reduce){.tb-ov *{animation:none!important}}`;

  function makeOverlay(design) {
    if (!document.getElementById('tb-overlay-css')) {
      const st = document.createElement('style');
      st.id = 'tb-overlay-css';
      st.textContent = OVERLAY_CSS;
      document.head.append(st);
    }
    const el = document.createElement('div');
    el.className = 'tb-ov tb-' + design.toLowerCase();
    el.setAttribute('aria-hidden', 'true');
    const html = {
      Signal: '<div class="tb-c"><div class="tb-r"><i></i><i></i><i></i><b></b></div><div class="tb-w">' + '<i></i>'.repeat(14) + '</div><div class="tb-t"></div></div>',
      Terminal: '<div class="tb-t"><span></span></div>',
      Badge: '<div class="tb-c"><span class="tb-d"></span><span class="tb-t"></span></div>',
      Alert: '<div class="tb-c"><span class="tb-t"></span></div>',
    }[design];
    el.innerHTML = html;
    document.body.append(el);
    return el;
  }

  function declared(cogs, kind, name) {
    if (cogs && cogs.assumeDeclared) return true; // autoAttach: entries added to the manifest by the converter
    const m = cogs && cogs.manifest;
    if (!m) return false;
    if (kind === 'state') return (m.state || []).some((s) => s.name === name);
    if (kind === 'toCogs') return ((m.events && m.events.toCogs) || []).some((e) => e.name === name);
    return false;
  }

  /**
   * @param {object|null} cogs  your CogsConnection (null to run outside COGS)
   * @param {object} [options]  each option overrides the matching COGS setting
   * @param {string} [options.name]         name shown in the control room
   * @param {string} [options.relayAddress] host of the relay (default: the COGS computer)
   * @param {number} [options.relayPort]    default 12180
   * @param {number} [options.volume]       0 to 1
   * @param {(state: object) => void} [options.onState]
   *        state = { relay: 'connecting' | 'connected' | 'lost', soundEnabled: boolean,
   *                  playing: null | 'live' | 'message', relayUrl: string, name: string }
   */
  function attach(cogs, options = {}) {
    const params = new URLSearchParams(location.search);
    let receiver = null;
    let starting = false;
    let wasPlaying = false;
    let lastState = null;

    const settings = () => {
      const c = (cogs && cogs.config) || {};
      const address = (options.relayAddress || c['Relay address'] || '').trim() || location.hostname || 'localhost';
      const port = options.relayPort || c['Relay port'] || DEFAULT_PORT;
      // A name set on purpose wins. Otherwise the relay uses the Media Master name from the COGS project.
      const chosen = (options.name || c['Talkback name'] || '').trim();
      const name = chosen || params.get('name') || 'Media Master ' + (params.get('serial') || params.get('local_id') || address);
      const volume = options.volume ?? (c['Volume'] ?? 100) / 100;
      const design = options.overlay ?? c['Voice overlay'] ?? 'None';
      const overlayText = (options.overlayText ?? c['Overlay text'] ?? '').trim();
      return { relayUrl: 'http://' + address + ':' + port, name, chosen: !!chosen, volume, design, overlayText };
    };

    let overlay = null;
    function showOverlay(playing) {
      const s = settings();
      const design = OVERLAYS.includes(s.design) ? s.design : null;
      if (overlay && (!design || overlay.dataset.design !== design)) {
        overlay.remove();
        overlay = null;
      }
      if (!design) return;
      if (!overlay) {
        overlay = makeOverlay(design);
        overlay.dataset.design = design;
      }
      const text = s.overlayText || (playing === 'message' ? 'Incoming message' : 'Incoming transmission');
      const t = overlay.querySelector('.tb-t span') || overlay.querySelector('.tb-t');
      if (playing && t.textContent !== text) {
        t.textContent = text;
        if (design === 'Terminal') t.style.animation = 'none', t.offsetWidth, (t.style.animation = '');
      }
      overlay.classList.toggle('tb-on', !!playing);
    }

    function publish(engineState) {
      const st = {
        relay: { ok: 'connected', perdu: 'lost' }[engineState.relais] || 'connecting',
        soundEnabled: !!engineState.sonActif,
        playing: engineState.enCours === 'direct' ? 'live' : engineState.enCours ? 'message' : null,
        relayUrl: receiver ? receiver.relais : settings().relayUrl,
        name: receiver ? receiver.nomAffiche || receiver.nom : settings().name,
      };
      lastState = st;
      if (cogs && cogs.isConnected) {
        const update = {};
        if (declared(cogs, 'state', 'Relay connected')) update['Relay connected'] = st.relay === 'connected';
        if (declared(cogs, 'state', 'Voice playing')) update['Voice playing'] = !!st.playing;
        if (Object.keys(update).length) cogs.setState(update);
        if (st.playing && !wasPlaying && declared(cogs, 'toCogs', 'Voice received')) cogs.sendEvent('Voice received');
      }
      wasPlaying = !!st.playing;
      showOverlay(st.playing);
      if (options.onState) options.onState(st);
    }

    function applyOutput() {
      if (!receiver || !cogs || typeof cogs.getAudioSinkId !== 'function') return;
      const label = cogs.mediaConfig && cogs.mediaConfig.audioOutput;
      const sinkId = cogs.getAudioSinkId(label);
      if (sinkId !== undefined) receiver.changerSortie(sinkId);
    }

    async function start() {
      if (starting) return;
      const s = settings();
      if (receiver) {
        if (receiver.relais !== s.relayUrl) {
          location.reload(); // relay moved: start over cleanly
          return;
        }
        receiver.changerNom(s.name, s.chosen);
        receiver.changerVolume(s.volume);
        return;
      }
      starting = true;
      while (!window.TalkbackRecepteur) {
        const url = settings().relayUrl;
        try {
          await loadScript(url + '/commun/recepteur-audio.js?t=' + Date.now());
        } catch (e) {
          publish({ relais: 'perdu', sonActif: false });
          await new Promise((r) => setTimeout(r, RETRY_MS));
        }
      }
      const latest = settings();
      receiver = new window.TalkbackRecepteur({ relais: latest.relayUrl, nom: latest.name, nomChoisi: latest.chosen, surEtat: publish });
      receiver.changerVolume(latest.volume);
      applyOutput();
      receiver.demarrer();
      starting = false;
    }

    if (cogs) {
      cogs.addEventListener('config', () => start());
      cogs.addEventListener('mediaConfig', applyOutput);
      cogs.addEventListener('open', () => lastState && publish({
        relais: { connected: 'ok', lost: 'perdu' }[lastState.relay] || 'connexion',
        sonActif: lastState.soundEnabled,
        enCours: lastState.playing === 'live' ? 'direct' : lastState.playing ? 'enregistre' : null,
      }));
      cogs.addEventListener('event', (ev) => {
        if (ev.name === 'Cut voice') api.stop();
      });
      // Already connected with a config, or never connecting (opened outside COGS): start anyway.
      if (cogs.isConnected && Object.keys(cogs.config || {}).length) start();
      setTimeout(() => { if (!receiver) start(); }, 4000);
    } else {
      start();
    }

    const api = {
      /** Stop whatever the control room is playing on this screen. */
      stop() {
        if (receiver) {
          receiver._toutArreter();
          receiver._majEtat({ enCours: null });
        }
      },
      setVolume(v) {
        options.volume = v;
        if (receiver) receiver.changerVolume(v);
      },
      /** Show the overlay for a few seconds, to try a design (Signal, Terminal, Badge, Alert). */
      previewOverlay(design, seconds = 4) {
        const before = options.overlay;
        options.overlay = design;
        showOverlay('live');
        setTimeout(() => {
          showOverlay(null);
          options.overlay = before;
        }, seconds * 1000);
      },
      setName(name) {
        options.name = name;
        if (receiver) receiver.changerNom(name, true);
      },
      get state() {
        return lastState;
      },
      /** The underlying audio engine (for diagnostics). */
      get engine() {
        return receiver;
      },
    };
    return api;
  }

  /**
   * For screens whose code cannot be changed (compiled apps): call this in <head>, before the app loads.
   * Talkback listens to the connection the app opens to COGS, reads its settings and audio output,
   * and sends the Talkback states and events on that same connection.
   */
  const COGS_PATH = /\/(client|simulator|local|display)\//;
  function autoAttach(options = {}) {
    if (window.__talkbackAuto) return window.__talkbackAuto;
    const conn = new EventTarget();
    let ws = null;
    let outputs = [];
    conn.config = {};
    conn.mediaConfig = null;
    conn.manifest = null;
    conn.assumeDeclared = options.assumeDeclared !== false;
    Object.defineProperty(conn, 'isConnected', { get: () => !!ws && ws.readyState === 1 });
    conn.setState = (updates) => conn.isConnected && ws.send(JSON.stringify({ updates }));
    conn.sendEvent = (key, value) => conn.isConnected && ws.send(JSON.stringify({ event: { key, value } }));
    conn.getAudioSinkId = (label) => (label ? (outputs.find((o) => o.label === label) || {}).deviceId : '');
    const listOutputs = () =>
      navigator.mediaDevices && navigator.mediaDevices.enumerateDevices
        ? navigator.mediaDevices.enumerateDevices().then((d) => {
            outputs = d.filter((x) => x.kind === 'audiooutput');
            conn.dispatchEvent(new Event('mediaConfig'));
          }).catch(() => {})
        : null;
    listOutputs();
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', listOutputs);

    function watch(s) {
      ws = s;
      s.addEventListener('open', () => {
        conn.config = {};
        conn.dispatchEvent(new Event('open'));
      });
      s.addEventListener('message', (ev) => {
        if (typeof ev.data !== 'string') return;
        let p;
        try {
          p = JSON.parse(ev.data);
        } catch (e) {
          return;
        }
        if (p.config) {
          conn.config = p.config;
          conn.dispatchEvent(new Event('config'));
        } else if (p.event && p.event.key) {
          const e = new Event('event');
          e.name = p.event.key;
          e.value = p.event.value;
          conn.dispatchEvent(e);
        } else if (p.message && p.message.type === 'media_config_update') {
          conn.mediaConfig = p.message;
          conn.dispatchEvent(new Event('mediaConfig'));
        }
      });
    }
    const Native = window.WebSocket;
    function Watched(url, protocols) {
      const s = protocols === undefined ? new Native(url) : new Native(url, protocols);
      try {
        if (COGS_PATH.test(new URL(url, location.href).pathname)) watch(s);
      } catch (e) {
        /* not a URL we know */
      }
      return s;
    }
    Watched.prototype = Native.prototype;
    for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) Watched[k] = Native[k];
    window.WebSocket = Watched;
    window.__talkbackAuto = attach(conn, options);
    return window.__talkbackAuto;
  }

  /** Show an overlay design without connecting to anything (preview pages). */
  function preview(design, text, playing = 'live') {
    if (!OVERLAYS.includes(design)) return null;
    const el = makeOverlay(design);
    const t = el.querySelector('.tb-t span') || el.querySelector('.tb-t');
    t.textContent = text || (playing === 'message' ? 'Incoming message' : 'Incoming transmission');
    el.classList.add('tb-on');
    return el;
  }

  window.TalkbackReceiver = { attach, autoAttach, preview, overlays: OVERLAYS.slice(), version: VERSION };
})();
