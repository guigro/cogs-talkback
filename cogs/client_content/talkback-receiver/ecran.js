// Écran Talkback prêt à l'emploi : joue ce que COGS envoie à un Media Master (images, vidéos,
// sons, indices, minuteur) et la voix de la régie Talkback.
//   COGS 5.10 et plus : messages « media_state », joués par le SurfaceManager du SDK COGS.
//   COGS 5.9 et moins : anciens messages (audio_play, image_show...), joués par le petit lecteur ci-dessous.
(async function () {
  'use strict';
  const $ = (id) => document.getElementById(id);

  // Ligne d'état : anglais, ou français avec ?lang=fr.
  const TEXTS = {
    en: { unreachable: 'Talkback: relay unreachable', blocked: 'Talkback: sound blocked', playing: 'Talkback: voice playing', ready: 'Talkback ready ({name})', manifest: 'Talkback: unreadable manifest' },
    fr: { unreachable: 'Talkback : relais injoignable', blocked: 'Talkback : son bloqué', playing: 'Talkback : voix en cours', ready: 'Talkback prêt ({name})', manifest: 'Talkback : manifeste illisible' },
  };
  const demandee = new URLSearchParams(location.search).get('lang');
  const lang = TEXTS[demandee] ? demandee : 'en';
  const t = (key, name) => TEXTS[lang][key].replace('{name}', name || '');
  document.documentElement.lang = lang;

  let manifest;
  try {
    manifest = await (await fetch('./cogs-plugin-manifest.json')).json();
  } catch (e) {
    $('status').hidden = false;
    $('text').textContent = t('manifest');
    return;
  }
  const cogs = new COGS.CogsConnection(manifest);
  const reglage = (nom, defaut) => (cogs.config && cogs.config[nom] !== undefined ? cogs.config[nom] : defaut);
  const sortie = () => (typeof cogs.getAudioSinkId === 'function' ? cogs.getAudioSinkId(cogs.mediaConfig && cogs.mediaConfig.audioOutput) || '' : '');
  const volumeGlobal = () => (cogs.mediaConfig && typeof cogs.mediaConfig.globalVolume === 'number' ? cogs.mediaConfig.globalVolume : 1);
  const borne = (v) => Math.max(0, Math.min(1, Number(v) || 0));

  // ---------- lecteur pour COGS 5.9 et moins ----------
  const ancien = (() => {
    const calqueImages = document.createElement('div');
    const calqueVideo = document.createElement('div');
    $('medias').append(calqueImages, calqueVideo);
    const sons = new Map(); // fichier -> Set<HTMLAudioElement>
    const images = new Map(); // fichier -> HTMLImageElement
    let video = null;
    const ajusterSortie = (el) => {
      const s = sortie();
      if (typeof el.setSinkId === 'function' && el.sinkId !== s) el.setSinkId(s).catch(() => {});
    };
    function fondu(el, cible, secondes, fin) {
      if (!secondes) {
        el.volume = borne(cible);
        if (fin) fin();
        return;
      }
      const depart = el.volume;
      const t0 = performance.now();
      (function pas() {
        const k = Math.min(1, (performance.now() - t0) / (secondes * 1000));
        el.volume = borne(depart + (cible - depart) * k);
        if (k < 1) requestAnimationFrame(pas);
        else if (fin) fin();
      })();
    }
    const fit = (f) => (['contain', 'cover', 'fill', 'none', 'scale-down'].includes(f) ? f : 'contain');
    function arreterSon(a, secondes) {
      fondu(a, 0, secondes, () => {
        a.pause();
        a.removeAttribute('src');
        a.load();
      });
    }
    function traiter(m) {
      switch (m.type) {
        case 'audio_play': {
          const a = new Audio(cogs.getAssetUrl(m.file));
          a.loop = !!m.loop;
          a.dataset.volume = String(m.volume ?? 1);
          ajusterSortie(a);
          a.volume = m.fade ? 0 : borne((m.volume ?? 1) * volumeGlobal());
          a.play().catch(() => {});
          if (m.fade) fondu(a, (m.volume ?? 1) * volumeGlobal(), m.fade);
          if (!sons.has(m.file)) sons.set(m.file, new Set());
          sons.get(m.file).add(a);
          a.addEventListener('ended', () => sons.get(m.file) && sons.get(m.file).delete(a));
          break;
        }
        case 'audio_pause':
          for (const a of sons.get(m.file) || []) fondu(a, 0, m.fade, () => a.pause());
          break;
        case 'audio_stop':
          for (const [f, liste] of sons) {
            if (m.file && f !== m.file) continue;
            for (const a of liste) arreterSon(a, m.fade);
            sons.delete(f);
          }
          break;
        case 'audio_set_clip_volume':
          for (const a of sons.get(m.file) || []) {
            a.dataset.volume = String(m.volume);
            fondu(a, m.volume * volumeGlobal(), m.fade);
          }
          break;
        case 'video_play': {
          if (video) video.remove();
          video = document.createElement('video');
          video.src = cogs.getAssetUrl(m.file);
          video.loop = !!m.loop;
          video.playsInline = true;
          video.dataset.volume = String(m.volume ?? 1);
          video.volume = borne((m.volume ?? 1) * volumeGlobal());
          video.style.objectFit = fit(m.fit);
          ajusterSortie(video);
          calqueVideo.replaceChildren(video);
          video.play().catch(() => {});
          const ceLa = video;
          video.addEventListener('ended', () => {
            if (!ceLa.loop && video === ceLa) {
              ceLa.remove();
              video = null;
            }
          });
          break;
        }
        case 'video_pause':
          if (video) video.pause();
          break;
        case 'video_stop':
          if (video) video.remove();
          video = null;
          break;
        case 'video_set_volume':
          if (video) {
            video.dataset.volume = String(m.volume);
            video.volume = borne(m.volume * volumeGlobal());
          }
          break;
        case 'video_set_fit':
          if (video) video.style.objectFit = fit(m.fit);
          break;
        case 'image_show': {
          if (m.hideOthers) {
            for (const img of images.values()) img.remove();
            images.clear();
          }
          const img = images.get(m.file) || document.createElement('img');
          img.src = cogs.getAssetUrl(m.file);
          img.style.objectFit = fit(m.fit);
          images.set(m.file, img);
          calqueImages.append(img); // la dernière montrée passe dessus
          break;
        }
        case 'image_hide':
          for (const [f, img] of images) {
            if (m.file && f !== m.file) continue;
            img.remove();
            images.delete(f);
          }
          break;
        case 'image_set_fit': {
          const img = images.get(m.file);
          if (img) img.style.objectFit = fit(m.fit);
          break;
        }
      }
    }
    function volumeChange() {
      for (const liste of sons.values()) for (const a of liste) a.volume = borne(Number(a.dataset.volume) * volumeGlobal());
      if (video) video.volume = borne(Number(video.dataset.volume) * volumeGlobal());
    }
    function sortieChange() {
      for (const liste of sons.values()) for (const a of liste) ajusterSortie(a);
      if (video) ajusterSortie(video);
    }
    function toutArreter() {
      traiter({ type: 'audio_stop' });
      traiter({ type: 'video_stop' });
      traiter({ type: 'image_hide' });
      calqueImages.remove();
      calqueVideo.remove();
    }
    return { traiter, volumeChange, sortieChange, toutArreter };
  })();

  // ---------- COGS 5.10 et plus ----------
  let surface = null;
  function surfaceManager() {
    if (!surface) {
      ancien.toutArreter();
      surface = new COGS.SurfaceManager((u) => cogs.getAssetUrl(u), sortie);
      surface.volume = volumeGlobal();
      $('medias').replaceChildren(surface.element);
    }
    return surface;
  }

  // ---------- indices et minuteur ----------
  function afficherIndice(texte) {
    $('indice').textContent = texte || '';
    $('indice').hidden = !texte;
  }
  let minuteur = null;
  const format = (ms) => {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(s / 3600);
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  };
  setInterval(() => {
    const visible = !!minuteur && reglage('Show timer', false) === true;
    $('minuteur').hidden = !visible;
    if (visible) $('minuteur').textContent = format(minuteur.ticking ? minuteur.durationMillis - (Date.now() - minuteur.startedAt) : minuteur.durationMillis);
  }, 200);

  cogs.addEventListener('message', ({ message: m }) => {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'media_state') return surfaceManager().setState(m.state);
    if (m.type === 'text_hints_update') return afficherIndice(m.lastSentHint);
    if (m.type === 'adjustable_timer_update') {
      minuteur = { startedAt: Date.now(), durationMillis: m.durationMillis, ticking: m.ticking };
      return;
    }
    if (m.type === 'show_reset') {
      afficherIndice('');
      minuteur = null;
      return;
    }
    if (!surface && (!('media_strategy' in m) || m.media_strategy === 'events')) ancien.traiter(m);
  });
  cogs.addEventListener('mediaConfig', () => {
    if (surface) surface.volume = volumeGlobal();
    ancien.volumeChange();
    ancien.sortieChange();
  });

  // ---------- réglages ----------
  function appliquerReglages() {
    const fond = String(reglage('Background colour', '#000000') || '#000000').trim();
    document.documentElement.style.setProperty('--fond', window.CSS && CSS.supports('color', fond) ? fond : '#000');
    document.documentElement.style.setProperty('--taille-indice', Number(reglage('Hint text size', 64)) + 'px');
    majStatus();
  }
  cogs.addEventListener('config', appliquerReglages);

  // ---------- Talkback ----------
  let dernier = null;
  const debut = Date.now();
  function majStatus() {
    const s = dernier;
    const probleme = !s || s.relay !== 'connected' || !s.soundEnabled;
    // « Show status » coché : toujours visible. Sinon, seulement en cas de problème (après 4 s de démarrage).
    $('status').hidden = !(reglage('Show status', false) === true || (probleme && Date.now() - debut > 4000));
    if (!s) return;
    $('dot').className = 'dot ' + (s.playing ? 'playing' : !probleme ? 'ok' : 'ko');
    $('text').textContent =
      s.relay !== 'connected' ? t('unreachable') + (s.relay === 'lost' ? ' (' + s.relayUrl + ')' : '') : !s.soundEnabled ? t('blocked') : s.playing ? t('playing') : t('ready', s.name);
  }
  setInterval(majStatus, 1000);
  const talkback = TalkbackReceiver.attach(cogs, {
    onState(s) {
      dernier = s;
      majStatus();
    },
  });

  window.__talkback = { get cogs() { return cogs; }, get recepteur() { return talkback.engine; }, talkback, ancien, get surface() { return surface; } }; // diagnostic et tests
})();
