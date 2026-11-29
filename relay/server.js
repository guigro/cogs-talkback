// Relais Talkback : tourne sur l'ordi COGS.
// - sert la page régie (micro, boutons) et la page récepteur (test sans COGS)
// - reçoit l'audio de la régie et le transmet aux récepteurs (écrans custom des Media Masters)
// - enregistre chaque prise de parole en WAV et nettoie les vieux fichiers
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { ecrireWav } from './wav.js';
import { nettoyer } from './nettoyage.js';
import { suivreProjet } from './projet-cogs.js';
import { creerApi } from './api.js';
import { versionDuKit } from './ecrans/analyse.js';
import { lireReglages, ecrireReglages, portValide, portLibre, trouverPortLibre, estTalkback, ecransDuProjet, mettreAJourPortEcrans } from './reglages.js';
import { Refus } from './ecrans/convertir.js';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ROLES = { regie: 'Control room', recepteur: 'Receiver' };

function chargerConfig() {
  const defauts = JSON.parse(fs.readFileSync(path.join(RACINE, 'config.example.json'), 'utf8'));
  defauts.groupes = {};
  const fichier = process.env.TALKBACK_CONFIG || path.join(RACINE, 'config.json');
  let perso = {};
  if (fs.existsSync(fichier)) perso = JSON.parse(fs.readFileSync(fichier, 'utf8'));
  const config = { ...defauts, ...perso };
  // Port : variable PORT > réglage choisi dans l'onglet Settings > config.json > 12180.
  config.fichierReglages = path.resolve(RACINE, process.env.TALKBACK_REGLAGES || 'reglages.json');
  const reglages = lireReglages(config.fichierReglages);
  if (portValide(reglages.port)) config.port = reglages.port;
  if (process.env.PORT) config.port = Number(process.env.PORT);
  if (process.env.TALKBACK_ENREGISTREMENTS) config.dossierEnregistrements = process.env.TALKBACK_ENREGISTREMENTS;
  config.dossierEnregistrements = path.resolve(RACINE, config.dossierEnregistrements);
  if (process.env.TALKBACK_PROJET) config.projetCogs = process.env.TALKBACK_PROJET;
  config.fichierRenommages = path.resolve(RACINE, process.env.TALKBACK_RENOMMAGES || config.fichierRenommages || 'renommages.json');
  return config;
}

const config = chargerConfig();
fs.mkdirSync(config.dossierEnregistrements, { recursive: true });

const DUREE_MAX_S = 120;

// ---------- Noms des Media Masters ----------
// Priorité : renommé dans la régie > « Talkback name » réglé dans COGS > nom du Media Master dans COGS > nom automatique.
let relaisPret = false; // le serveur WebSocket est créé plus bas
let renommages = {};
try {
  renommages = JSON.parse(fs.readFileSync(config.fichierRenommages, 'utf8'));
} catch {
  renommages = {};
}
function enregistrerRenommages() {
  try {
    fs.writeFileSync(config.fichierRenommages, JSON.stringify(renommages, null, 2));
  } catch (e) {
    console.error('Cannot save names:', e.message);
  }
}

const projet = suivreProjet({
  force: config.projetCogs,
  preferences: process.env.TALKBACK_COGS_PREFERENCES,
  surChangement: (p) => {
    if (p && !p.erreur) console.log(`COGS project: ${p.nom} (${p.mediaMasters.length} Media Master(s))`);
    else if (p) console.log(`COGS project ${p.erreur === 'introuvable' ? 'not found' : 'unreadable'}: ${p.chemin}`);
    recalculerNoms();
  },
});

// Identité stable d'un écran : numéro de série du Media Master, ou nom dans le simulateur COGS.
function cleIdentite(id, nomDemande) {
  if (id.serial) return 'serial:' + id.serial;
  if (id.simulateur) return 'sim:' + id.simulateur;
  if (id.localId) return 'local:' + id.localId;
  return 'nom:' + nomDemande;
}

function mediaMasterCogs(id) {
  const mms = projet.projet?.mediaMasters || [];
  if (id.serial) return mms.find((m) => m.serial === id.serial) || null;
  if (id.simulateur) return mms.find((m) => m.nom === id.simulateur) || { nom: id.simulateur };
  return null;
}

function calculerNom(infos) {
  const mm = mediaMasterCogs(infos.identite);
  infos.nomCogs = mm ? mm.nom : null;
  if (renommages[infos.cle]) return { nom: renommages[infos.cle], origine: 'renomme' };
  if (infos.nomChoisi && infos.nomDemande) return { nom: infos.nomDemande, origine: 'reglage' };
  if (mm && mm.nom) return { nom: mm.nom, origine: 'cogs' };
  return { nom: infos.nomDemande, origine: 'auto' };
}

function appliquerNom(ws) {
  const { nom, origine } = calculerNom(ws.infos);
  const change = nom !== ws.infos.nom;
  ws.infos.nom = nom;
  ws.infos.origineNom = origine;
  if (change) envoyerJson(ws, { type: 'nom', nom });
  return change;
}

function recalculerNoms() {
  if (!relaisPret) return;
  for (const r of recepteurs()) appliquerNom(r);
  diffuserEtat();
}

// Media Masters du projet qui ont Talkback mais ne sont pas connectés : affichés en grisé.
function horsLigne() {
  const p = projet.projet;
  if (!p) return [];
  const connectes = recepteurs();
  return p.mediaMasters
    .filter((m) => m.talkback)
    .filter((m) => !connectes.some((r) => r.infos.nomCogs === m.nom))
    .map((m) => {
      const cle = m.serial ? 'serial:' + m.serial : 'sim:' + m.nom;
      const nom = renommages[cle] || m.nomTalkback || m.nom;
      return { cle, nom, nomCogs: m.nom, origineNom: renommages[cle] ? 'renomme' : m.nomTalkback ? 'reglage' : 'cogs' };
    });
}
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wav': 'audio/wav',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

// ---------- HTTP : fichiers statiques ----------
function servirFichier(res, fichier) {
  fs.stat(fichier, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Introuvable');
      return;
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(fichier)] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(fichier).pipe(res);
  });
}

function dansDossier(base, relatif) {
  const cible = path.resolve(base, '.' + path.sep + relatif);
  return cible.startsWith(base + path.sep) || cible === base ? cible : null;
}

const DOSSIER_NEUTRE = path.join(RACINE, 'cogs', 'client_content', 'talkback-receiver');
const VERSION_KIT = versionDuKit(path.join(DOSSIER_NEUTRE, 'talkback.js'));

// ---------- Port d'écoute ----------
// portDemande : celui que les écrans attendent (réglage). port : celui où le relais écoute vraiment.
const ecoute = { port: null, portDemande: config.port, occupe: false };

function adressesReseau() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

function etatReglages() {
  const ecrans = ecransDuProjet(projet.projet, VERSION_KIT);
  return {
    port: ecoute.port,
    portDemande: ecoute.portDemande,
    portOccupe: ecoute.occupe,
    portParDefaut: 12180,
    ecransConvertis: ecrans.length,
    ecrans,
    projet: projet.projet && !projet.projet.erreur ? projet.projet.nom : null,
    adresses: { regie: `http://localhost:${ecoute.port}/regie/`, reseau: adressesReseau() },
  };
}

/** Change le port : garde le choix, met à jour les écrans si demandé, puis passe sur le nouveau port. */
async function changerPort({ port, mettreAJourEcrans }) {
  port = Number(port);
  if (!portValide(port)) throw new Refus('port-invalide', 'Choose a port between 1024 and 65535.');
  const deplacer = port !== ecoute.port;
  if (deplacer && !(await portLibre(port))) {
    throw new Refus('port-occupe', `Port ${port} is already used by another program.`, { propose: await trouverPortLibre(port + 1, { exclure: [ecoute.port] }) });
  }
  let nouveauServeur = null;
  if (deplacer) {
    try {
      nouveauServeur = await ouvrir(port);
    } catch (e) {
      throw new Refus('port-occupe', `Port ${port} cannot be used (${e.code || e.message}).`, { propose: await trouverPortLibre(port + 1, { exclure: [ecoute.port] }) });
    }
  }
  const ecrans = mettreAJourEcrans ? mettreAJourPortEcrans(projet.projet, port, VERSION_KIT) : { misAJour: [], avertissements: [] };
  const reglages = lireReglages(config.fichierReglages);
  try {
    ecrireReglages(config.fichierReglages, { ...reglages, port });
  } catch (e) {
    ecrans.avertissements.push({ code: 'reglage-non-garde', message: e.message });
  }
  config.port = port;
  ecoute.portDemande = port;
  ecoute.occupe = false;
  if (deplacer) {
    const ancien = serveur;
    serveur = nouveauServeur;
    ecoute.port = port;
    console.log(`Port changed: Talkback now listens on ${port}`);
    afficherAdresses();
    // On laisse partir la réponse, puis on ferme l'ancien port (les pages se reconnectent sur le nouveau).
    setTimeout(() => {
      for (const ws of wss.clients) if (ws.serveurHttp === ancien) ws.close(1012, 'Port changed');
      ancien.close();
      ancien.closeAllConnections?.();
    }, 800).unref();
  }
  return { port, adresse: `http://localhost:${port}/regie/`, deplace: deplacer, ecransMisAJour: ecrans.misAJour, avertissements: ecrans.avertissements };
}

const api = creerApi({
  port: () => ecoute.port,
  projet: () => projet.projet,
  dossierNeutre: DOSSIER_NEUTRE,
  versionKit: VERSION_KIT,
  reglages: { lire: etatReglages, changerPort },
});

function traiterRequete(req, res) {
  // Onglet Screens : routes à part, sans les en-têtes CORS ouverts aux récepteurs.
  if (req.url.startsWith('/api/')) {
    api.traiter(req, res);
    return;
  }
  // Le récepteur dans COGS est servi par COGS (port 12095) : il faut autoriser les appels croisés.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Allow-Headers': '*' });
    res.end();
    return;
  }
  const url = new URL(req.url, 'http://x');
  const chemin = decodeURIComponent(url.pathname);

  if (chemin === '/') {
    res.writeHead(302, { Location: '/regie/' });
    res.end();
    return;
  }
  if (chemin === '/sante') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, recepteurs: recepteurs().length }));
    return;
  }
  if (chemin.startsWith('/enregistrements/')) {
    const nom = path.basename(chemin);
    servirFichier(res, path.join(config.dossierEnregistrements, nom));
    return;
  }
  if (chemin === '/kit/talkback.js') {
    servirFichier(res, path.join(DOSSIER_NEUTRE, 'talkback.js'));
    return;
  }
  const relatif = chemin.endsWith('/') ? chemin + 'index.html' : chemin;
  const fichier = dansDossier(path.join(RACINE, 'public'), relatif);
  if (!fichier) {
    res.writeHead(403);
    res.end();
    return;
  }
  servirFichier(res, fichier);
}

// ---------- WebSocket ----------
// Sans serveur attaché : le serveur HTTP peut changer (nouveau port) sans couper le relais.
const wss = new WebSocketServer({ noServer: true, path: '/ws', maxPayload: 16 * 1024 * 1024 });

function creerServeur() {
  const s = http.createServer(traiterRequete);
  s.on('upgrade', (req, socket, tete) => {
    if (!wss.shouldHandle(req)) return socket.destroy();
    wss.handleUpgrade(req, socket, tete, (ws) => {
      ws.serveurHttp = s;
      wss.emit('connection', ws, req);
    });
  });
  return s;
}

function ouvrir(port) {
  return new Promise((ok, ko) => {
    const s = creerServeur();
    s.once('error', ko);
    s.listen(port, () => {
      s.off('error', ko);
      s.on('error', (e) => console.error('Server:', e.message));
      ok(s);
    });
  });
}
let serveur = null;
let prochainId = 1;
relaisPret = true;

const recepteurs = () => [...wss.clients].filter((c) => c.infos?.role === 'recepteur');
const regies = () => [...wss.clients].filter((c) => c.infos?.role === 'regie');

function envoyerJson(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function listeEnregistrements() {
  return fs
    .readdirSync(config.dossierEnregistrements)
    .filter((f) => f.endsWith('.wav'))
    .map((f) => {
      const st = fs.statSync(path.join(config.dossierEnregistrements, f));
      return { fichier: f, url: '/enregistrements/' + encodeURIComponent(f), date: st.mtimeMs, octets: st.size };
    })
    .sort((a, b) => b.date - a.date);
}

function diffuserEtat() {
  const etat = {
    type: 'etat',
    recepteurs: recepteurs().map((c) => ({
      id: c.infos.id,
      nom: c.infos.nom,
      adresse: c.infos.adresse,
      depuis: c.infos.depuis,
      sonActif: c.infos.sonActif,
      enCours: c.infos.enCours,
      cle: c.infos.cle,
      nomCogs: c.infos.nomCogs,
      origineNom: c.infos.origineNom,
    })),
    horsLigne: horsLigne(),
    projet: projet.projet ? { nom: projet.projet.nom, erreur: projet.projet.erreur || null, mediaMasters: projet.projet.mediaMasters.length } : null,
    groupes: config.groupes,
    enregistrements: listeEnregistrements().slice(0, 30),
  };
  for (const r of regies()) envoyerJson(r, etat);
}

// Cibles : "*" = tous, un nom de groupe, ou un nom de récepteur.
function resoudreCibles(cibles) {
  const noms = new Set();
  let tous = false;
  for (const c of cibles || []) {
    if (c === '*') tous = true;
    else if (config.groupes[c]) config.groupes[c].forEach((n) => noms.add(n));
    else noms.add(c);
  }
  return recepteurs().filter((r) => tous || noms.has(r.infos.nom));
}

function horodatage() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function nomFichierSur(txt) {
  return String(txt).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '_').replace(/_+/g, '_').slice(0, 40) || 'cible';
}

function terminerParole(ws) {
  const p = ws.parole;
  if (!p) return;
  ws.parole = null;
  for (const r of p.destinataires) {
    r.infos.enCours = null;
    if (p.mode === 'direct') envoyerJson(r, { type: 'flux-fin' });
  }
  const pcm = Buffer.concat(p.morceaux);
  if (pcm.length < p.sampleRate * 2 * 0.2) {
    // moins de 0,2 s : appui accidentel, on n'enregistre rien
    diffuserEtat();
    return;
  }
  const fichier = `${horodatage()}_${nomFichierSur(p.cibles.join('+'))}.wav`;
  ecrireWav(path.join(config.dossierEnregistrements, fichier), pcm, p.sampleRate);
  const url = '/enregistrements/' + encodeURIComponent(fichier);
  if (p.mode === 'enregistre') {
    for (const r of resoudreCibles(p.cibles)) envoyerJson(r, { type: 'lire', url });
  }
  envoyerJson(ws, { type: 'enregistre', fichier, url, duree: pcm.length / 2 / p.sampleRate, recus: p.destinataires.length });
  diffuserEtat();
}

wss.on('connection', (ws, req) => {
  let adresse = req.socket.remoteAddress?.replace('::ffff:', '') || '?';
  if (adresse === '::1' || adresse === '127.0.0.1') adresse = 'cet ordi';
  ws.infos = { id: prochainId++, role: null, adresse, depuis: Date.now() };
  ws.estVivant = true;
  ws.on('pong', () => (ws.estVivant = true));

  ws.on('message', (data, estBinaire) => {
    if (estBinaire) {
      // audio brut de la régie : PCM 16 bits mono
      const p = ws.parole;
      if (!p) return;
      const buf = Buffer.from(data);
      p.octets += buf.length;
      if (p.octets > p.sampleRate * 2 * DUREE_MAX_S) {
        terminerParole(ws);
        envoyerJson(ws, { type: 'info', code: 'limite', secondes: DUREE_MAX_S, texte: `Limite de ${DUREE_MAX_S} s atteinte` });
        return;
      }
      p.morceaux.push(buf);
      if (p.mode === 'direct') {
        for (const r of p.destinataires) if (r.readyState === r.OPEN) r.send(buf, { binary: true });
      }
      return;
    }
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    switch (msg.type) {
      case 'bonjour': {
        ws.infos.role = msg.role === 'recepteur' ? 'recepteur' : 'regie';
        ws.infos.nomDemande = String(msg.nom || `Receiver ${ws.infos.id}`).slice(0, 60);
        ws.infos.nom = ws.infos.nomDemande;
        ws.infos.sonActif = msg.sonActif ?? null;
        if (ws.infos.role === 'recepteur') {
          const id = msg.identite && typeof msg.identite === 'object' ? msg.identite : {};
          ws.infos.identite = {
            serial: id.serial ? String(id.serial).slice(0, 80) : null,
            simulateur: id.simulateur ? String(id.simulateur).slice(0, 80) : null,
            localId: id.localId ? String(id.localId).slice(0, 80) : null,
          };
          ws.infos.nomChoisi = Boolean(msg.nomChoisi);
          ws.infos.cle = cleIdentite(ws.infos.identite, ws.infos.nomDemande);
          appliquerNom(ws);
        }
        console.log(`[${new Date().toLocaleTimeString()}] ${ROLES[ws.infos.role] || ws.infos.role} connected: ${ws.infos.nom} (${ws.infos.adresse})`);
        diffuserEtat();
        break;
      }
      case 'son-actif':
        ws.infos.sonActif = Boolean(msg.actif);
        diffuserEtat();
        break;
      case 'parole-debut': {
        if (ws.infos.role !== 'regie') return;
        terminerParole(ws);
        const sampleRate = Number(msg.sampleRate) || 24000;
        const mode = msg.mode === 'enregistre' ? 'enregistre' : 'direct';
        const cibles = Array.isArray(msg.cibles) ? msg.cibles.map(String) : [];
        const destinataires = resoudreCibles(cibles);
        ws.parole = { mode, sampleRate, cibles, destinataires, morceaux: [], octets: 0 };
        for (const r of destinataires) {
          r.infos.enCours = mode;
          if (mode === 'direct') envoyerJson(r, { type: 'flux-debut', sampleRate });
        }
        envoyerJson(ws, { type: 'parole-ok', mode, destinataires: destinataires.map((r) => r.infos.nom) });
        diffuserEtat();
        break;
      }
      case 'parole-fin':
        terminerParole(ws);
        break;
      case 'rejouer': {
        const nom = path.basename(String(msg.fichier || ''));
        if (!fs.existsSync(path.join(config.dossierEnregistrements, nom))) return;
        const url = '/enregistrements/' + encodeURIComponent(nom);
        const destinataires = resoudreCibles(msg.cibles);
        for (const r of destinataires) envoyerJson(r, { type: 'lire', url });
        envoyerJson(ws, { type: 'info', code: 'rejoue', nombre: destinataires.length, texte: `Rejoué sur ${destinataires.length} récepteur(s)` });
        break;
      }
      case 'renommer': {
        if (ws.infos.role !== 'regie') return;
        const cle = String(msg.cle || '').slice(0, 120);
        if (!cle) return;
        const nom = String(msg.nom || '').trim().slice(0, 60);
        if (nom) renommages[cle] = nom;
        else delete renommages[cle];
        enregistrerRenommages();
        console.log(`[${new Date().toLocaleTimeString()}] Renamed ${cle}: ${nom || '(automatic name)'}`);
        recalculerNoms();
        break;
      }
      case 'stop': {
        for (const r of resoudreCibles(msg.cibles)) envoyerJson(r, { type: 'stop' });
        break;
      }
    }
  });

  ws.on('close', () => {
    if (ws.parole) terminerParole(ws);
    for (const r of regies()) {
      if (r.parole) r.parole.destinataires = r.parole.destinataires.filter((d) => d !== ws);
    }
    if (ws.infos.role) console.log(`[${new Date().toLocaleTimeString()}] ${ROLES[ws.infos.role] || ws.infos.role} left: ${ws.infos.nom}`);
    diffuserEtat();
  });
});

// Détecte les connexions mortes (Media Master éteint brutalement, câble débranché)
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.estVivant) {
      ws.terminate();
      continue;
    }
    ws.estVivant = false;
    ws.ping();
  }
}, 10000).unref();

// ---------- Nettoyage périodique ----------
function nettoyage() {
  try {
    const n = nettoyer(config.dossierEnregistrements, config.garderMinutes, config.maxFichiers);
    if (n) {
      console.log(`Cleanup: ${n} recording(s) deleted`);
      diffuserEtat();
    }
  } catch (e) {
    console.error('Nettoyage impossible :', e.message);
  }
}
nettoyage();
setInterval(nettoyage, 60000).unref();

// ---------- Démarrage ----------
function afficherAdresses() {
  console.log(`Talkback relay ready on port ${ecoute.port}`);
  console.log(`  Control room (this computer): http://localhost:${ecoute.port}/regie/`);
  for (const ip of adressesReseau()) console.log(`  Test receiver (network)     : http://${ip}:${ecoute.port}/recepteur/?nom=Test`);
}

// Port pris au démarrage : si c'est déjà Talkback, on le dit et on s'arrête ; sinon on prend
// le prochain port libre et l'onglet Settings propose de le garder.
// Dans l'app de bureau (TALKBACK_APP=1), on ne quitte jamais : l'app reçoit le port, ou l'erreur.
const DANS_APP = process.env.TALKBACK_APP === '1';
async function demarrer() {
  try {
    serveur = await ouvrir(config.port);
    ecoute.port = config.port;
  } catch (e) {
    if (e.code !== 'EADDRINUSE' && e.code !== 'EACCES') throw e;
    if (await estTalkback(config.port)) {
      console.log(`Talkback is already running on port ${config.port}: http://localhost:${config.port}/regie/`);
      if (DANS_APP) return { port: config.port, dejaLance: true };
      process.exit(0);
    }
    const libre = await trouverPortLibre(config.port + 1);
    if (!libre) throw new Error(`Port ${config.port} is used by another program and no free port was found.`);
    serveur = await ouvrir(libre);
    ecoute.port = libre;
    ecoute.occupe = true;
    console.log(`Port ${config.port} is used by another program: Talkback started on ${libre} instead.`);
    console.log(`  Open Settings in the control room to keep ${libre} (your screens will be updated).`);
  }
  afficherAdresses();
  console.log(`  Recordings: ${config.dossierEnregistrements} (kept ${config.garderMinutes} min, ${config.maxFichiers} max)`);
  return { port: ecoute.port, dejaLance: false };
}
export const demarrage = demarrer();
// Le port actuel (il peut changer depuis Settings).
export const portActuel = () => ecoute.port;
demarrage.catch((e) => {
  console.error('Talkback cannot start:', e.message);
  if (!DANS_APP) process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    for (const ws of wss.clients) ws.close();
    if (serveur) serveur.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
}
