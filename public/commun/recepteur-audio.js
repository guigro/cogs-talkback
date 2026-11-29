// Cœur du récepteur Talkback, partagé par l'écran custom COGS et la page de test.
// Script classique (pas un module) pour pouvoir être chargé depuis une page servie par COGS.
(function () {
  'use strict';

  const LATENCE_CIBLE = 0.08; // marge anti-saccades au début d'un flux (secondes)
  const RETARD_MAX = 0.6; // au-delà, on jette des morceaux pour rattraper le direct

  class TalkbackRecepteur {
    /**
     * @param {object} o
     * @param {string} o.relais  ex. "http://192.168.1.10:12180"
     * @param {string} o.nom     nom proposé (le relais peut le remplacer par le nom COGS)
     * @param {boolean} [o.nomChoisi] true si ce nom a été réglé exprès (« Talkback name ») : il passe avant le nom COGS
     * @param {(etat: object) => void} [o.surEtat]
     */
    constructor({ relais, nom, nomChoisi, surEtat }) {
      this.relais = relais.replace(/\/$/, '');
      this.nom = nom;
      this.nomChoisi = Boolean(nomChoisi);
      this.nomRelais = null; // nom final décidé par le relais
      this.identite = TalkbackRecepteur.identiteCogs();
      this.surEtat = surEtat || (() => {});
      this.ws = null;
      this.ctx = null;
      this.gain = null;
      this.sinkId = '';
      this.volume = 1;
      this.prochainTemps = 0;
      this.tauxFlux = 24000;
      this.sources = new Set();
      this.delaiReconnexion = 1000;
      this.etat = { relais: 'connexion', sonActif: false, enCours: null, dernierMessage: null };
      this._debloquer = this._debloquer.bind(this);
      window.addEventListener('pointerdown', this._debloquer);
      window.addEventListener('keydown', this._debloquer);
    }

    // COGS met l'identité de l'écran dans l'adresse de la page : ?serial=... sur un vrai Media Master,
    // ?simulator=true&name=... dans le simulateur.
    static identiteCogs() {
      const p = new URLSearchParams(location.search);
      return {
        serial: p.get('serial') || null,
        simulateur: p.get('simulator') === 'true' ? p.get('name') || null : null,
        localId: p.get('local_id') || null,
      };
    }

    get nomAffiche() {
      return this.nomRelais || this.nom;
    }

    demarrer() {
      this._preparerAudio();
      this._connecter();
    }

    changerNom(nom, nomChoisi = this.nomChoisi) {
      if (nom === this.nom && Boolean(nomChoisi) === this.nomChoisi) return;
      this.nom = nom;
      this.nomChoisi = Boolean(nomChoisi);
      if (this.ws) this.ws.close(); // reconnexion avec le nouveau nom
    }

    async changerSortie(sinkId) {
      this.sinkId = sinkId || '';
      if (this.ctx && typeof this.ctx.setSinkId === 'function') {
        try {
          await this.ctx.setSinkId(this.sinkId);
        } catch (e) {
          console.warn('[talkback] sortie audio refusée', e);
        }
      }
    }

    changerVolume(v) {
      this.volume = Math.max(0, Math.min(1, Number(v)));
      if (this.gain) this.gain.gain.value = this.volume;
    }

    // ---------- audio ----------
    _preparerAudio() {
      if (this.ctx) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.volume;
      this.gain.connect(this.ctx.destination);
      if (this.sinkId) this.changerSortie(this.sinkId);
      this.ctx.onstatechange = () => this._majEtat({ sonActif: this.ctx.state === 'running' });
      this.ctx.resume().catch(() => {});
      this._majEtat({ sonActif: this.ctx.state === 'running' });
    }

    _debloquer() {
      if (this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
    }

    _jouerPcm(arrayBuffer) {
      const ctx = this.ctx;
      const pcm = new Int16Array(arrayBuffer);
      if (!pcm.length) return;
      const maintenant = ctx.currentTime;
      if (this.prochainTemps < maintenant) this.prochainTemps = maintenant + LATENCE_CIBLE;
      if (this.prochainTemps - maintenant > RETARD_MAX) return; // trop en retard : on saute ce morceau
      const buffer = ctx.createBuffer(1, pcm.length, this.tauxFlux);
      const canal = buffer.getChannelData(0);
      for (let i = 0; i < pcm.length; i++) canal[i] = pcm[i] / 32768;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(this.gain);
      src.start(this.prochainTemps);
      this.prochainTemps += buffer.duration;
      this._suivre(src);
    }

    async _jouerFichier(url) {
      const complet = url.startsWith('http') ? url : this.relais + url;
      try {
        const rep = await fetch(complet, { cache: 'no-store' });
        if (!rep.ok) throw new Error('HTTP ' + rep.status);
        const audio = await this.ctx.decodeAudioData(await rep.arrayBuffer());
        this._toutArreter();
        const src = this.ctx.createBufferSource();
        src.buffer = audio;
        src.connect(this.gain);
        src.start();
        this._suivre(src);
        this._majEtat({ enCours: 'enregistre', dernierMessage: Date.now() });
        src.onended = () => {
          this.sources.delete(src);
          if (!this.sources.size) this._majEtat({ enCours: null });
        };
      } catch (e) {
        console.error('[talkback] lecture impossible', complet, e);
      }
    }

    _suivre(src) {
      this.sources.add(src);
      src.addEventListener('ended', () => this.sources.delete(src));
    }

    _toutArreter() {
      for (const s of this.sources) {
        try {
          s.stop();
        } catch (e) {
          /* déjà arrêtée */
        }
      }
      this.sources.clear();
      this.prochainTemps = 0;
    }

    // ---------- réseau ----------
    _connecter() {
      const url = this.relais.replace(/^http/, 'ws') + '/ws';
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      this._majEtat({ relais: 'connexion' });

      ws.onopen = () => {
        this.delaiReconnexion = 1000;
        ws.send(JSON.stringify({ type: 'bonjour', role: 'recepteur', nom: this.nom, nomChoisi: this.nomChoisi, identite: this.identite, sonActif: this.etat.sonActif }));
        this._majEtat({ relais: 'ok' });
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') {
          this._jouerPcm(ev.data);
          return;
        }
        const msg = JSON.parse(ev.data);
        if (msg.type === 'flux-debut') {
          this.tauxFlux = msg.sampleRate || 24000;
          this.prochainTemps = 0;
          this._debloquer();
          this._majEtat({ enCours: 'direct', dernierMessage: Date.now() });
        } else if (msg.type === 'flux-fin') {
          this._majEtat({ enCours: null });
        } else if (msg.type === 'lire') {
          this._jouerFichier(msg.url);
        } else if (msg.type === 'nom') {
          this.nomRelais = msg.nom;
          this._majEtat({ nom: msg.nom });
        } else if (msg.type === 'stop') {
          this._toutArreter();
          this._majEtat({ enCours: null });
        }
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this._majEtat({ relais: 'perdu', enCours: null });
        setTimeout(() => this._connecter(), this.delaiReconnexion);
        this.delaiReconnexion = Math.min(this.delaiReconnexion * 2, 10000);
      };
      ws.onerror = () => {};
    }

    _majEtat(partiel) {
      const avant = this.etat.sonActif;
      this.etat = { ...this.etat, ...partiel };
      if ('sonActif' in partiel && partiel.sonActif !== avant && this.ws && this.ws.readyState === 1) {
        this.ws.send(JSON.stringify({ type: 'son-actif', actif: partiel.sonActif }));
      }
      this.surEtat(this.etat);
    }
  }

  window.TalkbackRecepteur = TalkbackRecepteur;
})();
