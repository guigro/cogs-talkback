// Page régie : choisit le micro, capture l'audio et l'envoie au relais
// tant qu'un bouton « Parler à » est maintenu.
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const TAUX = 24000;
  const PREROLL_MORCEAUX = 4; // 4 x 40 ms envoyés avant l'appui, pour ne pas couper la première syllabe

  const lireLocal = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const ecrireLocal = (k, v) => { try { localStorage.setItem(k, v); } catch { /* stockage indisponible */ } };

  const etat = {
    ws: null,
    recepteurs: [],
    horsLigne: [], // Media Masters du projet COGS avec Talkback, pas connectés
    projet: null,
    groupes: {},
    enregistrements: [],
    mode: 'direct',
    ctx: null,
    flux: null,
    noeud: null,
    source: null,
    parle: null, // { cibles, cle }
    preroll: [],
    derniereCible: null,
    delai: 1000,
    aRedessiner: false,
    relaisOk: false,
    microActif: false,
    msgMicro: null, // { cle, valeurs } : message sous le micro, retraduit si on change de langue
  };

  // ---------- langue ----------
  // Anglais par défaut. Français : bouton FR (choix gardé) ou ?lang=fr dans l'adresse.
  const TEXTES = window.TalkbackTextes;
  function langueInitiale() {
    const demandee = new URLSearchParams(location.search).get('lang');
    if (TEXTES[demandee]) return demandee;
    const memo = lireLocal('talkback-langue');
    if (TEXTES[memo]) return memo;
    return 'en';
  }
  let langue = langueInitiale();
  function t(cle, valeurs = {}) {
    const modele = TEXTES[langue][cle] ?? TEXTES.en[cle] ?? cle;
    return modele.replace(/\{(\w+)\}/g, (_, k) => (valeurs[k] ?? ''));
  }
  function appliquerLangue() {
    document.documentElement.lang = langue;
    document.title = t('titrePage');
    for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
    $('vumetre').setAttribute('aria-label', t('niveauMicro'));
    $('choix-langue').setAttribute('aria-label', t('langue'));
    for (const b of document.querySelectorAll('[data-langue]')) b.setAttribute('aria-pressed', b.dataset.langue === langue ? 'true' : 'false');
    $('etat-relais').textContent = t(etat.relaisOk ? 'relaisOk' : 'relaisKo');
    $('autoriser').textContent = t(etat.microActif ? 'microActif' : 'autoriser');
    afficherMode();
    afficherProjet();
    $('msg-micro').textContent = etat.msgMicro ? t(etat.msgMicro.cle, etat.msgMicro.valeurs) : '';
  }
  function changerLangue(l) {
    if (!TEXTES[l] || l === langue) return;
    langue = l;
    ecrireLocal('talkback-langue', l);
    appliquerLangue();
    if (navigator.mediaDevices) listerMicros().catch(() => {});
    dessinerCibles();
    dessinerEnregistrements(true);
    window.dispatchEvent(new CustomEvent('talkback-langue', { detail: l }));
  }
  function afficherMode() {
    const direct = etat.mode === 'direct';
    $('interrupteur-mode').dataset.mode = etat.mode;
    document.body.dataset.mode = etat.mode;
    $('aide-mode').textContent = t(direct ? 'aideDirect' : 'aideEnregistre');
    $('puce-mode').textContent = t(direct ? 'puceDirect' : 'puceMessage');
  }
  function afficherProjet() {
    const b = $('etat-projet');
    const p = etat.projet;
    b.hidden = !etat.relaisOk;
    const ok = p && !p.erreur;
    b.textContent = ok ? t('projetCogs', { nom: p.nom.replace(/\.cogs$/, '') }) : t('projetAbsent');
    b.className = ok ? '' : 'ko';
  }
  function messageMicro(cle, valeurs) {
    etat.msgMicro = cle ? { cle, valeurs } : null;
    $('msg-micro').textContent = cle ? t(cle, valeurs) : '';
  }

  // ---------- journal ----------
  function journal(texte) {
    const li = document.createElement('li');
    li.textContent = `${new Date().toLocaleTimeString()}  ${texte}`;
    $('journal').prepend(li);
    while ($('journal').children.length > 60) $('journal').lastChild.remove();
  }

  // ---------- relais ----------
  function connecter() {
    const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/ws');
    ws.binaryType = 'arraybuffer';
    etat.ws = ws;
    ws.onopen = () => {
      etat.delai = 1000;
      ws.send(JSON.stringify({ type: 'bonjour', role: 'regie', nom: 'Régie' }));
      etat.relaisOk = true;
      $('etat-relais').textContent = t('relaisOk');
      $('etat-relais').className = 'badge ok';
      journal(t('connecteRelais'));
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'etat') {
        etat.recepteurs = msg.recepteurs;
        etat.horsLigne = msg.horsLigne || [];
        etat.projet = msg.projet || null;
        afficherProjet();
        etat.groupes = msg.groupes || {};
        etat.enregistrements = msg.enregistrements || [];
        dessinerCibles();
        dessinerEnregistrements();
      } else if (msg.type === 'parole-ok') {
        const n = msg.destinataires.length;
        journal(n ? t('parleVers', { mode: t(msg.mode === 'direct' ? 'modeDirect' : 'modeEnregistre'), noms: msg.destinataires.join(', ') }) : t('aucunRecepteur'));
      } else if (msg.type === 'enregistre') {
        journal(t('messageEnregistre', { duree: msg.duree.toLocaleString(langue, { minimumFractionDigits: 1, maximumFractionDigits: 1 }), fichier: msg.fichier }));
      } else if (msg.type === 'info') {
        if (msg.code === 'limite') journal(t('limite', { secondes: msg.secondes }));
        else if (msg.code === 'rejoue') journal(t('rejoue', { n: msg.nombre }));
        else journal(msg.texte);
      }
    };
    ws.onclose = () => {
      etat.relaisOk = false;
      $('etat-relais').textContent = t('relaisKo');
      $('etat-relais').className = 'badge ko';
      afficherProjet();
      if (etat.parle) finirParole();
      setTimeout(connecter, etat.delai);
      etat.delai = Math.min(etat.delai * 2, 10000);
    };
  }

  function envoyer(msg) {
    if (etat.ws && etat.ws.readyState === WebSocket.OPEN) {
      etat.ws.send(typeof msg === 'string' || msg instanceof ArrayBuffer ? msg : JSON.stringify(msg));
      return true;
    }
    return false;
  }

  // ---------- micro ----------
  async function listerMicros() {
    const appareils = await navigator.mediaDevices.enumerateDevices();
    const micros = appareils.filter((a) => a.kind === 'audioinput');
    const select = $('choix-micro');
    const choisi = lireLocal('talkback-micro');
    select.innerHTML = '';
    for (const m of micros) {
      const opt = document.createElement('option');
      opt.value = m.deviceId;
      opt.textContent = m.label || t('microNumero', { n: select.length + 1 });
      if (m.deviceId === choisi) opt.selected = true;
      select.append(opt);
    }
    select.disabled = !micros.length;
    if (!micros.length) {
      const opt = document.createElement('option');
      opt.textContent = t('aucunMicroTrouve');
      select.append(opt);
    }
    return micros;
  }

  async function ouvrirMicro() {
    messageMicro(null);
    try {
      if (!etat.ctx) {
        etat.ctx = new AudioContext({ latencyHint: 'interactive' });
        await etat.ctx.audioWorklet.addModule('capture-worklet.js');
      }
      await etat.ctx.resume();
      if (etat.flux) etat.flux.getTracks().forEach((t) => t.stop());
      if (etat.source) etat.source.disconnect();

      const deviceId = $('choix-micro').disabled ? undefined : $('choix-micro').value || undefined;
      etat.flux = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          channelCount: 1,
          noiseSuppression: $('opt-bruit').checked,
          autoGainControl: $('opt-gain').checked,
          echoCancellation: $('opt-echo').checked,
        },
      });
      const piste = etat.flux.getAudioTracks()[0];
      piste.addEventListener('ended', () => journal(t('microDebranche')));

      if (!etat.noeud) {
        etat.noeud = new AudioWorkletNode(etat.ctx, 'talkback-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
        const muet = etat.ctx.createGain();
        muet.gain.value = 0; // le nœud doit être relié à la sortie pour tourner, mais sans bruit
        etat.noeud.connect(muet).connect(etat.ctx.destination);
        etat.noeud.port.onmessage = ({ data }) => surMorceau(data);
      }
      etat.source = etat.ctx.createMediaStreamSource(etat.flux);
      etat.source.connect(etat.noeud);

      await listerMicros();
      const reglages = piste.getSettings();
      if (reglages.deviceId) {
        $('choix-micro').value = reglages.deviceId;
        ecrireLocal('talkback-micro', reglages.deviceId);
      }
      etat.microActif = true;
      $('autoriser').textContent = t('microActif');
      $('autoriser').disabled = true;
      journal(t('microOuvert', { nom: piste.label || t('microParDefaut') }));
    } catch (e) {
      console.error(e);
      // Chrome : « Permission denied by system » = le site est autorisé, mais macOS (ou Windows)
      // refuse le micro au navigateur lui-même.
      if (e.name === 'NotAllowedError' && /system/i.test(e.message)) messageMicro('refusSysteme');
      else if (e.name === 'NotAllowedError') messageMicro('refusPage');
      else if (e.name === 'NotReadableError') messageMicro('microOccupe');
      else messageMicro('microIndisponible', { message: e.message });
      journal(t('echecMicro', { nom: e.name, message: e.message }));
    }
  }

  // Vumètre à segments, avec maintien du pic une seconde.
  const segments = [...$('vumetre').children];
  const pic = { n: 0, t: 0 };
  function afficherNiveau(pourcent) {
    const allumes = Math.round((pourcent / 100) * segments.length);
    const maintenant = performance.now();
    if (allumes >= pic.n || maintenant - pic.t > 1000) {
      pic.n = allumes;
      pic.t = maintenant;
    }
    segments.forEach((s, i) => {
      s.classList.toggle('on', i < allumes);
      s.classList.toggle('pic', i === pic.n - 1 && pic.n > allumes);
    });
  }

  function surMorceau({ pcm, crete }) {
    const pourcent = Math.min(100, Math.round(Math.sqrt(crete) * 100));
    $('niveau').style.width = pourcent + '%';
    afficherNiveau(pourcent);
    if (etat.parle) {
      envoyer(pcm);
    } else {
      etat.preroll.push(pcm);
      if (etat.preroll.length > PREROLL_MORCEAUX) etat.preroll.shift();
    }
  }

  // ---------- parole ----------
  function commencerParole(cibles, cle) {
    if (etat.parle) finirParole();
    if (!etat.noeud) {
      journal(t('ouvrirMicroDabord'));
      $('autoriser').focus();
      return;
    }
    if (!envoyer({ type: 'parole-debut', mode: etat.mode, cibles, sampleRate: TAUX })) {
      journal(t('relaisInjoignable'));
      return;
    }
    etat.parle = { cibles, cle };
    etat.derniereCible = { cibles, cle };
    for (const p of etat.preroll) envoyer(p);
    etat.preroll = [];
    marquerBoutons();
  }

  function finirParole() {
    if (!etat.parle) return;
    etat.parle = null;
    envoyer({ type: 'parole-fin' });
    marquerBoutons();
    if (etat.aRedessiner) dessinerCibles();
  }

  let minuterieChrono = null;
  function marquerBoutons() {
    document.body.classList.toggle('parle', !!etat.parle);
    clearInterval(minuterieChrono);
    if (etat.parle) {
      const debut = performance.now();
      minuterieChrono = setInterval(() => ($('chrono').textContent = ((performance.now() - debut) / 1000).toFixed(1).padStart(4, '0') + ' s'), 100);
    } else $('chrono').textContent = '00.0 s';
    for (const b of document.querySelectorAll('.cible')) {
      const actif = etat.parle && etat.parle.cle === b.dataset.cle;
      b.classList.toggle('parle', !!actif);
      b.setAttribute('aria-pressed', actif ? 'true' : 'false');
    }
  }

  // ---------- affichage des cibles ----------
  function listeCibles() {
    const noms = [...new Set(etat.recepteurs.map((r) => r.nom))].sort((a, b) => a.localeCompare(b, langue));
    const cibles = [{ cle: '*', titre: t('tous'), cibles: ['*'], classe: 'tous', membres: etat.recepteurs }];
    for (const [g, membres] of Object.entries(etat.groupes)) {
      cibles.push({ cle: 'g:' + g, titre: g, cibles: [g], classe: 'groupe', membres: etat.recepteurs.filter((r) => membres.includes(r.nom)), prevus: membres.length });
    }
    const pieces = noms.map((n) => {
      const membres = etat.recepteurs.filter((r) => r.nom === n);
      return { cle: 'r:' + n, titre: n, cibles: [n], classe: 'recepteur', membres, identites: membres.map((m) => m.cle).filter(Boolean), nomCogs: membres.find((m) => m.nomCogs)?.nomCogs || null, origine: membres[0].origineNom };
    });
    for (const h of etat.horsLigne) {
      if (pieces.some((p) => p.titre === h.nom)) continue;
      pieces.push({ cle: 'r:' + h.nom, titre: h.nom, cibles: [h.nom], classe: 'recepteur hors-ligne', membres: [], identites: [h.cle], nomCogs: h.nomCogs, origine: h.origineNom, horsLigne: true });
    }
    pieces.sort((a, b) => a.titre.localeCompare(b.titre, langue));
    return cibles.concat(pieces);
  }

  function dessinerCibles() {
    // Ne jamais reconstruire les boutons pendant qu'on parle : le bouton tenu perdrait le pointeur
    // et la parole serait coupée. On redessine juste après.
    if (etat.parle) {
      etat.aRedessiner = true;
      return;
    }
    etat.aRedessiner = false;
    const conteneur = $('cibles');
    conteneur.innerHTML = '';
    for (const c of listeCibles()) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cible ' + c.classe + (c.membres.length || c.horsLigne ? '' : ' vide');
      b.dataset.cle = c.cle;
      const muets = c.membres.filter((m) => m.sonActif === false).length;
      let detail;
      if (c.horsLigne) detail = t('horsLigne');
      else if (c.classe === 'recepteur') detail = c.membres.map((m) => (m.adresse === 'cet ordi' ? t('cetOrdi') : m.adresse)).join(', ');
      else if (c.classe === 'groupe') detail = t('groupeConnectes', { n: c.membres.length, total: c.prevus });
      else detail = t('recepteursConnectes', { n: c.membres.length });
      const voyant = c.horsLigne || !c.membres.length ? '' : muets ? ' avert' : ' ok';
      b.innerHTML = `<span class="led${voyant}"></span><span class="titre"></span><span class="pied"><span class="detail"></span>${muets ? '<span class="detail avert"></span>' : ''}</span>`;
      if (muets) b.querySelector('.avert').textContent = t('sonBloque', { n: muets });
      b.querySelector('.titre').textContent = c.titre;
      if (c.classe === 'groupe') b.querySelector('.titre').dataset.prefixe = t('groupe');
      b.querySelector('.detail').textContent = detail;
      if (c.origine === 'renomme' && c.nomCogs && c.nomCogs !== c.titre) {
        const o = document.createElement('span');
        o.className = 'origine';
        o.textContent = t('renommeDepuis', { nom: c.nomCogs });
        b.querySelector('.titre').after(o);
      }
      if (c.horsLigne) b.setAttribute('aria-disabled', 'true');
      else brancherBouton(b, c);
      const tuile = document.createElement('div');
      tuile.className = 'tuile';
      tuile.append(b);
      if (c.identites && c.identites.length) {
        const r = document.createElement('button');
        r.type = 'button';
        r.className = 'renommer';
        r.title = t('renommer');
        r.setAttribute('aria-label', t('renommerTitre', { nom: c.titre }));
        r.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z M13.5 6.5l4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
        r.onclick = () => ouvrirRenommage(c);
        tuile.append(r);
      }
      conteneur.append(tuile);
    }
    marquerBoutons();
  }

  function brancherBouton(b, c) {
    b.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      if ($('opt-verrou').checked) {
        if (etat.parle && etat.parle.cle === c.cle) finirParole();
        else commencerParole(c.cibles, c.cle);
        return;
      }
      b.setPointerCapture(ev.pointerId);
      commencerParole(c.cibles, c.cle);
    });
    const relacher = () => {
      if (!$('opt-verrou').checked && etat.parle && etat.parle.cle === c.cle) finirParole();
    };
    b.addEventListener('pointerup', relacher);
    b.addEventListener('pointercancel', relacher);
    b.addEventListener('lostpointercapture', relacher);
    b.addEventListener('contextmenu', (ev) => ev.preventDefault());
  }

  // ---------- renommer ----------
  let renommageEnCours = null;
  function ouvrirRenommage(c) {
    renommageEnCours = c;
    $('nom-titre').textContent = t('renommerTitre', { nom: c.titre });
    $('nom-saisie').value = c.origine === 'renomme' ? c.titre : '';
    $('nom-saisie').placeholder = c.titre;
    $('nom-cogs').textContent = c.nomCogs ? t('nomCogs', { nom: c.nomCogs }) : t('sansNomCogs');
    $('nom-auto').hidden = c.origine !== 'renomme';
    $('fenetre-nom').showModal();
    $('nom-saisie').focus();
  }
  function renommer(nom) {
    const c = renommageEnCours;
    if (!c) return;
    for (const cle of c.identites) envoyer({ type: 'renommer', cle, nom });
    journal(nom ? t('renomme', { nom }) : t('retourNomAuto', { nom: c.titre }));
    renommageEnCours = null;
  }
  $('fenetre-nom').addEventListener('submit', () => renommer($('nom-saisie').value.trim()));
  $('nom-auto').onclick = () => {
    renommer('');
    $('fenetre-nom').close();
  };
  $('nom-annuler').onclick = () => {
    renommageEnCours = null;
    $('fenetre-nom').close();
  };

  // ---------- enregistrements ----------
  function dessinerEnregistrements(force = false) {
    const ul = $('enregistrements');
    if (!force && [...ul.querySelectorAll('audio')].some((a) => !a.paused)) return; // écoute en cours : on ne touche pas
    ul.innerHTML = '';
    if (!etat.enregistrements.length) {
      const li = document.createElement('li');
      li.className = 'aide';
      li.textContent = t('aucunMessage');
      ul.append(li);
      return;
    }
    const options = listeCibles();
    for (const e of etat.enregistrements.slice(0, 10)) {
      const li = document.createElement('li');
      const duree = ((e.octets - 44) / 2 / TAUX).toFixed(1);
      li.innerHTML = `<span class="quand"></span><audio controls preload="none"></audio><select></select><button class="secondaire"></button>`;
      li.querySelector('button').textContent = t('renvoyer');
      li.querySelector('.quand').textContent = `${new Date(e.date).toLocaleTimeString([], { hour12: false })} · ${duree} s`;
      li.querySelector('audio').src = e.url;
      const sel = li.querySelector('select');
      for (const o of options) {
        const opt = document.createElement('option');
        opt.value = JSON.stringify(o.cibles);
        opt.textContent = o.titre;
        sel.append(opt);
      }
      li.querySelector('button').onclick = () => envoyer({ type: 'rejouer', fichier: e.fichier, cibles: JSON.parse(sel.value) });
      ul.append(li);
    }
  }

  // ---------- commandes ----------
  $('autoriser').onclick = ouvrirMicro;
  for (const b of document.querySelectorAll('[data-langue]')) b.onclick = () => changerLangue(b.dataset.langue);
  $('choix-micro').onchange = () => {
    ecrireLocal('talkback-micro', $('choix-micro').value);
    if (etat.flux) ouvrirMicro();
  };
  for (const id of ['opt-bruit', 'opt-gain', 'opt-echo']) {
    $(id).onchange = () => etat.flux && ouvrirMicro();
  }
  for (const r of document.querySelectorAll('input[name=mode]')) {
    r.onchange = () => {
      etat.mode = r.value;
      afficherMode();
    };
  }
  document.addEventListener('keydown', (ev) => {
    if (ev.code !== 'Space' || ev.repeat || ev.target.closest('input, select, textarea, dialog')) return;
    if (document.body.dataset.onglet && document.body.dataset.onglet !== 'parler') return;
    ev.preventDefault();
    const c = etat.derniereCible || { cibles: ['*'], cle: '*' };
    commencerParole(c.cibles, c.cle);
  });
  document.addEventListener('keyup', (ev) => {
    if (ev.code === 'Space') finirParole();
  });
  window.addEventListener('blur', finirParole);
  navigator.mediaDevices?.addEventListener('devicechange', () => listerMicros().catch(() => {}));

  if (!navigator.mediaDevices) {
    messageMicro('navigateurSansMicro');
  } else {
    listerMicros().catch(() => {});
    // Si le micro a déjà été autorisé, on l'ouvre directement.
    navigator.permissions?.query({ name: 'microphone' }).then((p) => p.state === 'granted' && ouvrirMicro()).catch(() => {});
  }
  const horloge = () => ($('horloge').textContent = new Date().toLocaleTimeString([], { hour12: false }));
  horloge();
  setInterval(horloge, 1000);
  appliquerLangue();
  dessinerEnregistrements();
  connecter();
  window.talkbackRegie = { etat, t, commencerParole, finirParole, ouvrirMicro, changerLangue, get langue() { return langue; } }; // pour les tests automatiques
})();
