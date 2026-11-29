/*
 * COGS Talkback: drop-in receiver for any COGS custom Media Master content.
 * https://github.com/guigro/cogs-talkback (MIT)
 *
 * Usage, in your custom content, after creating your CogsConnection:
 *
 *   <script src="talkback.js"></script>
 *   const talkback = TalkbackReceiver.attach(cogs);
 *
 * Optional manifest entries are picked up automatically when present (see README):
 *   config: "Talkback name", "Relay port", "Relay address", "Volume"
 *   state:  "Relay connected", "Voice playing"   (writableFromClient: true)
 *   events: toCogs "Voice received", fromCogs "Cut voice"
 *
 * The audio engine itself is downloaded from the relay (http://<COGS computer>:12180),
 * so updating the relay updates every screen.
 */
(function () {
  'use strict';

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

  function declared(cogs, kind, name) {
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
      return { relayUrl: 'http://' + address + ':' + port, name, chosen: !!chosen, volume };
    };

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

  window.TalkbackReceiver = { attach };
})();
