// Tests du relais : démarre un vrai relais sur un port libre et simule régie + récepteurs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { nettoyer } from '../relay/nettoyage.js';
import { ecrireWav } from '../relay/wav.js';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 12000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
let relais;
let dossier;

before(async () => {
  dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'talkback-test-'));
  const config = path.join(dossier, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ groupes: { Etage: ['Salle A', 'Salle B'] } }));
  // Faux projet COGS : 2 Media Masters avec Talkback, 1 sans. COGS est censé l'avoir ouvert.
  const projet = path.join(dossier, 'Jeu', 'Jeu.cogs');
  for (const d of ['ecran-labo', 'ecran-coffre', 'ecran-hall']) fs.mkdirSync(path.join(dossier, 'Jeu', 'client_content', d), { recursive: true });
  fs.writeFileSync(path.join(dossier, 'Jeu', 'client_content', 'ecran-labo', 'talkback.js'), '//');
  fs.writeFileSync(path.join(dossier, 'Jeu', 'client_content', 'ecran-coffre', 'index.html'), '<script>TalkbackReceiver.attach(cogs)</script>');
  fs.writeFileSync(path.join(dossier, 'Jeu', 'client_content', 'ecran-hall', 'index.html'), '<p>no talkback</p>');
  const mm = (nom, serial, dir, config = {}) => [nom, { type: 'media_master', assignment: { type: 'remote', serial }, content: { type: 'custom', directoryName: dir, config } }];
  fs.writeFileSync(projet, JSON.stringify({ clients: [mm('Lab Room', 'ABC', 'ecran-labo'), mm('Vault Room', 'DEF', 'ecran-coffre', { 'Talkback name': 'Vault' }), mm('Lobby', 'GHI', 'ecran-hall'), ['DC Master', { type: 'dc_master' }]] }));
  const prefs = path.join(dossier, 'preferences.json');
  fs.writeFileSync(prefs, JSON.stringify({ autoLoadProjectFile: projet }));
  relais = spawn(process.execPath, [path.join(RACINE, 'relay/server.js')], {
    env: { ...process.env, PORT: String(PORT), TALKBACK_CONFIG: config, TALKBACK_ENREGISTREMENTS: path.join(dossier, 'enr'), TALKBACK_COGS_PREFERENCES: prefs, TALKBACK_RENOMMAGES: path.join(dossier, 'noms.json'), TALKBACK_REGLAGES: path.join(dossier, 'reglages.json') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((ok) => relais.stdout.on('data', (d) => String(d).includes('ready') && ok()));
});

after(() => relais.kill());

function client(role, nom, extra = {}) {
  return new Promise((ok) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    ws.messages = [];
    ws.binaires = [];
    ws.on('message', (d, bin) => (bin ? ws.binaires.push(Buffer.from(d)) : ws.messages.push(JSON.parse(d))));
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'bonjour', role, nom, ...extra }));
      ok(ws);
    });
  });
}

const attendre = (cond, ms = 2000) =>
  new Promise((ok, ko) => {
    const t0 = Date.now();
    const i = setInterval(() => {
      const r = cond();
      if (r) {
        clearInterval(i);
        ok(r);
      } else if (Date.now() - t0 > ms) {
        clearInterval(i);
        ko(new Error('délai dépassé'));
      }
    }, 20);
  });

const morceau = (valeur) => Buffer.from(new Int16Array(960).fill(valeur).buffer);
const dernierEtat = (ws) => [...ws.messages].reverse().find((m) => m.type === 'etat');

test('la régie voit les récepteurs connectés', async () => {
  const regie = await client('regie', 'Régie');
  const a = await client('recepteur', 'Salle A');
  const b = await client('recepteur', 'Salle B');
  const etat = await attendre(() => {
    const e = dernierEtat(regie);
    return e && e.recepteurs.length === 2 && e;
  });
  assert.deepEqual(etat.recepteurs.map((r) => r.nom).sort(), ['Salle A', 'Salle B']);
  assert.deepEqual(etat.groupes, { Etage: ['Salle A', 'Salle B'] });
  [regie, a, b].forEach((w) => w.close());
});

test('direct : seul le récepteur visé reçoit le son, en temps réel', async () => {
  const regie = await client('regie', 'Régie');
  const a = await client('recepteur', 'Salle A');
  const b = await client('recepteur', 'Salle B');
  await attendre(() => dernierEtat(regie)?.recepteurs.length === 2);
  regie.send(JSON.stringify({ type: 'parole-debut', mode: 'direct', cibles: ['Salle A'], sampleRate: 24000 }));
  await attendre(() => a.messages.some((m) => m.type === 'flux-debut'));
  for (let i = 0; i < 10; i++) regie.send(morceau(1000 + i));
  await attendre(() => a.binaires.length === 10);
  assert.equal(a.binaires[3].readInt16LE(0), 1003, 'les morceaux arrivent dans l’ordre');
  regie.send(JSON.stringify({ type: 'parole-fin' }));
  await attendre(() => a.messages.some((m) => m.type === 'flux-fin'));
  const enr = await attendre(() => regie.messages.find((m) => m.type === 'enregistre'));
  assert.ok(Math.abs(enr.duree - 0.4) < 0.01, 'durée 10 x 40 ms');
  assert.equal(b.binaires.length, 0, 'la salle B n’entend rien');
  [regie, a, b].forEach((w) => w.close());
});

test('message enregistré envoyé à un groupe, fichier WAV valide et téléchargeable', async () => {
  const regie = await client('regie', 'Régie');
  const a = await client('recepteur', 'Salle A');
  const b = await client('recepteur', 'Salle B');
  const c = await client('recepteur', 'Salle C');
  await attendre(() => dernierEtat(regie)?.recepteurs.length === 3);
  regie.send(JSON.stringify({ type: 'parole-debut', mode: 'enregistre', cibles: ['Etage'], sampleRate: 24000 }));
  for (let i = 0; i < 25; i++) regie.send(morceau(500)); // 1 s
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(a.binaires.length, 0, 'rien en direct en mode enregistré');
  regie.send(JSON.stringify({ type: 'parole-fin' }));
  const lireA = await attendre(() => a.messages.find((m) => m.type === 'lire'));
  await attendre(() => b.messages.find((m) => m.type === 'lire'));
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(!c.messages.find((m) => m.type === 'lire'), 'la salle C hors groupe ne reçoit rien');

  const rep = await fetch(BASE + lireA.url);
  assert.equal(rep.status, 200);
  assert.equal(rep.headers.get('access-control-allow-origin'), '*');
  const wav = Buffer.from(await rep.arrayBuffer());
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.length, 44 + 25 * 960 * 2);

  // rejouer le même message à un seul récepteur
  const fichier = decodeURIComponent(lireA.url.split('/').pop());
  regie.send(JSON.stringify({ type: 'rejouer', fichier, cibles: ['Salle C'] }));
  await attendre(() => c.messages.find((m) => m.type === 'lire'));
  [regie, a, b, c].forEach((w) => w.close());
});

test('un appui de moins de 0,2 s n’est pas enregistré', async () => {
  const regie = await client('regie', 'Régie');
  await attendre(() => dernierEtat(regie));
  const avant = fs.readdirSync(path.join(dossier, 'enr')).length;
  regie.send(JSON.stringify({ type: 'parole-debut', mode: 'enregistre', cibles: ['*'], sampleRate: 24000 }));
  regie.send(morceau(1));
  regie.send(JSON.stringify({ type: 'parole-fin' }));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(fs.readdirSync(path.join(dossier, 'enr')).length, avant);
  regie.close();
});

test('pas de sortie du dossier par les URL', async () => {
  const rep = await fetch(BASE + '/enregistrements/..%2F..%2Fpackage.json');
  assert.equal(rep.status, 404);
  const rep2 = await fetch(BASE + '/../package.json');
  assert.notEqual(rep2.status, 200);
});

test('noms : le nom COGS remplace le nom automatique, les salles éteintes sont listées', async () => {
  const regie = await client('regie', 'Régie');
  const labo = await client('recepteur', 'Media Master ABC', { identite: { serial: 'ABC' } });
  const etat = await attendre(() => {
    const e = dernierEtat(regie);
    return e && e.recepteurs.length === 1 && e;
  });
  assert.equal(etat.recepteurs[0].nom, 'Lab Room');
  assert.equal(etat.recepteurs[0].origineNom, 'cogs');
  assert.equal(etat.projet.nom, 'Jeu.cogs');
  // Vault Room : Talkback mais éteint, affiché sous son « Talkback name ». Lobby : pas de Talkback, absent.
  assert.deepEqual(etat.horsLigne.map((h) => h.nom), ['Vault']);
  await attendre(() => labo.messages.some((m) => m.type === 'nom' && m.nom === 'Lab Room'));
  // Le routage suit le nom COGS
  regie.send(JSON.stringify({ type: 'parole-debut', mode: 'direct', cibles: ['Lab Room'], sampleRate: 24000 }));
  await attendre(() => labo.messages.some((m) => m.type === 'flux-debut'));
  regie.send(JSON.stringify({ type: 'parole-fin' }));
  [regie, labo].forEach((w) => w.close());
});

test('noms : « Talkback name » réglé dans COGS passe avant le nom COGS', async () => {
  const regie = await client('regie', 'Régie');
  const coffre = await client('recepteur', 'Vault', { identite: { serial: 'DEF' }, nomChoisi: true });
  const etat = await attendre(() => {
    const e = dernierEtat(regie);
    return e && e.recepteurs.length === 1 && e;
  });
  assert.equal(etat.recepteurs[0].nom, 'Vault');
  assert.equal(etat.recepteurs[0].origineNom, 'reglage');
  assert.deepEqual(etat.horsLigne.map((h) => h.nom), ['Lab Room'], 'Lab Room est éteint maintenant');
  [regie, coffre].forEach((w) => w.close());
});

test('noms : renommer depuis la régie, gardé après reconnexion, retour au nom automatique', async () => {
  const regie = await client('regie', 'Régie');
  let labo = await client('recepteur', 'Media Master ABC', { identite: { serial: 'ABC' } });
  await attendre(() => dernierEtat(regie)?.recepteurs[0]?.nom === 'Lab Room');
  regie.send(JSON.stringify({ type: 'renommer', cle: 'serial:ABC', nom: 'Laboratory' }));
  await attendre(() => labo.messages.some((m) => m.type === 'nom' && m.nom === 'Laboratory'));
  let r = await attendre(() => dernierEtat(regie)?.recepteurs.find((x) => x.nom === 'Laboratory'));
  assert.equal(r.origineNom, 'renomme');
  assert.equal(r.nomCogs, 'Lab Room');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dossier, 'noms.json'), 'utf8'))['serial:ABC'], 'Laboratory');
  // Un récepteur ne peut pas renommer
  labo.send(JSON.stringify({ type: 'renommer', cle: 'serial:ABC', nom: 'Pirate' }));
  // Reconnexion : le nom reste
  labo.close();
  labo = await client('recepteur', 'Media Master ABC', { identite: { serial: 'ABC' } });
  r = await attendre(() => dernierEtat(regie)?.recepteurs.find((x) => x.nom === 'Laboratory'));
  assert.ok(r);
  // Une salle éteinte se renomme aussi
  regie.send(JSON.stringify({ type: 'renommer', cle: 'serial:DEF', nom: 'Safe' }));
  await attendre(() => dernierEtat(regie)?.horsLigne.some((h) => h.nom === 'Safe'));
  // Retour au nom automatique
  regie.send(JSON.stringify({ type: 'renommer', cle: 'serial:ABC', nom: '' }));
  r = await attendre(() => dernierEtat(regie)?.recepteurs.find((x) => x.nom === 'Lab Room'));
  assert.equal(r.origineNom, 'cogs');
  regie.send(JSON.stringify({ type: 'renommer', cle: 'serial:DEF', nom: '' }));
  [regie, labo].forEach((w) => w.close());
});

test('noms : dans le simulateur COGS, le nom vient de l’adresse', async () => {
  const regie = await client('regie', 'Régie');
  const sim = await client('recepteur', 'Lab Room', { identite: { simulateur: 'Lab Room' } });
  const r = await attendre(() => dernierEtat(regie)?.recepteurs.find((x) => x.nom === 'Lab Room'));
  assert.equal(r.origineNom, 'cogs');
  assert.equal(r.cle, 'sim:Lab Room');
  assert.ok(!dernierEtat(regie).horsLigne.some((h) => h.nomCogs === 'Lab Room'));
  [regie, sim].forEach((w) => w.close());
});

test('nettoyage : supprime les vieux fichiers et garde au plus N fichiers', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'talkback-net-'));
  const maintenant = Date.now();
  for (let i = 0; i < 5; i++) {
    const f = path.join(d, `f${i}.wav`);
    ecrireWav(f, Buffer.alloc(100), 24000);
    const t = new Date(maintenant - i * 20 * 60000); // 0, 20, 40, 60, 80 minutes
    fs.utimesSync(f, t, t);
  }
  fs.writeFileSync(path.join(d, 'autre.txt'), 'garder');
  assert.equal(nettoyer(d, 50, 100, maintenant), 2); // 60 et 80 min
  assert.equal(nettoyer(d, 50, 2, maintenant), 1); // garde les 2 plus récents
  assert.deepEqual(fs.readdirSync(d).sort(), ['autre.txt', 'f0.wav', 'f1.wav']);
});
