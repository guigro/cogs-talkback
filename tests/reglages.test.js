// Tests de l'onglet Settings : port pris au démarrage, changement de port, écrans mis à jour avec sauvegarde.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { trouverPortLibre } from '../relay/reglages.js';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NEUTRE = path.join(RACINE, 'cogs', 'client_content', 'talkback-receiver');
let dossier, env, bloqueur, relais, P, port;
const enfants = [];

function lancer(e) {
  const r = spawn(process.execPath, [path.join(RACINE, 'relay/server.js')], { env: e, stdio: ['ignore', 'pipe', 'pipe'] });
  enfants.push(r);
  r.log = '';
  r.stdout.on('data', (d) => (r.log += d));
  r.stderr.on('data', (d) => (r.log += d));
  return r;
}
const attendre = (cond, ms = 6000) =>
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
    }, 50);
  });
const portDuJournal = (r) => attendre(() => Number(/ready on port (\d+)/.exec(r.log)?.[1]) || null);
const lireJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const portParDefaut = (ecran) => lireJson(path.join(dossier, 'Jeu', 'client_content', ecran, 'cogs-plugin-manifest.json')).config.find((c) => c.name === 'Relay port').value.default;
const poster = (p, corps, origine = `http://localhost:${p}`) =>
  fetch(`http://localhost:${p}/api/reglages/port`, { method: 'POST', headers: { Origin: origine, 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });

before(async () => {
  dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'talkback-reglages-'));
  const cc = path.join(dossier, 'Jeu', 'client_content');
  for (const d of ['ecran-a', 'ecran-b']) fs.cpSync(NEUTRE, path.join(cc, d), { recursive: true });
  fs.mkdirSync(path.join(cc, 'sans-talkback'));
  fs.writeFileSync(path.join(cc, 'sans-talkback', 'index.html'), '<p>no</p>');
  const mm = (nom, dir, config = {}) => [nom, { type: 'media_master', assignment: { type: 'remote', serial: nom }, content: { type: 'custom', directoryName: dir, config } }];
  fs.writeFileSync(path.join(dossier, 'Jeu', 'Jeu.cogs'), JSON.stringify({ clients: [mm('Room A', 'ecran-a'), mm('Room B', 'ecran-b', { 'Relay port': 12180 }), mm('Lobby', 'sans-talkback')] }));
  fs.writeFileSync(path.join(dossier, 'preferences.json'), JSON.stringify({ autoLoadProjectFile: path.join(dossier, 'Jeu', 'Jeu.cogs') }));
  env = {
    ...process.env,
    TALKBACK_CONFIG: path.join(dossier, 'none.json'),
    TALKBACK_ENREGISTREMENTS: path.join(dossier, 'enr'),
    TALKBACK_COGS_PREFERENCES: path.join(dossier, 'preferences.json'),
    TALKBACK_RENOMMAGES: path.join(dossier, 'noms.json'),
    TALKBACK_REGLAGES: path.join(dossier, 'reglages.json'),
  };
  // Un autre programme tient déjà le port demandé.
  P = await trouverPortLibre(14000 + Math.floor(Math.random() * 2000));
  bloqueur = net.createServer(() => {}).listen(P);
  await new Promise((ok) => bloqueur.once('listening', ok));
  relais = lancer({ ...env, PORT: String(P) });
  port = await portDuJournal(relais);
});

after(() => {
  for (const e of enfants) e.kill();
  bloqueur.close();
});

test('port pris au démarrage : le relais démarre ailleurs et le signale', async () => {
  assert.notEqual(port, P);
  assert.match(relais.log, new RegExp(`Port ${P} is used by another program`));
  const r = await (await fetch(`http://localhost:${port}/api/reglages`)).json();
  assert.equal(r.port, port);
  assert.equal(r.portDemande, P);
  assert.equal(r.portOccupe, true);
  assert.equal(r.ecransConvertis, 2);
  assert.deepEqual(r.ecrans.map((e) => [e.nom, e.portParDefaut]), [['ecran-a', 12180], ['ecran-b', 12180]]);
  assert.deepEqual(r.ecrans[1].portsManuels, [{ mediaMaster: 'Room B', port: 12180 }]);
});

test('réglages : seulement depuis la page du relais', async () => {
  const r = await poster(port, { port: port + 5 }, 'http://evil.example');
  assert.equal(r.status, 403);
  const r2 = await fetch(`http://localhost:${port}/api/reglages/port`, { method: 'POST', headers: { Origin: `http://localhost:${port}`, 'Content-Type': 'text/plain' }, body: '{}' });
  assert.equal(r2.status, 403);
});

test('port invalide ou pris : refusé, avec un port libre proposé', async () => {
  let r = await poster(port, { port: 80 });
  assert.equal((await r.json()).erreur, 'port-invalide');
  r = await poster(port, { port: P });
  const j = await r.json();
  assert.equal(r.status, 409);
  assert.equal(j.erreur, 'port-occupe');
  assert.ok(Number.isInteger(j.propose) && j.propose !== P && j.propose !== port);
  assert.equal(portParDefaut('ecran-a'), 12180, 'rien ne change');
});

test('garder le port de secours : écrans mis à jour avec sauvegarde, avertissement pour le port tapé à la main', async () => {
  const r = await (await poster(port, { port, mettreAJourEcrans: true })).json();
  assert.equal(r.deplace, false);
  assert.deepEqual(r.ecransMisAJour.map((e) => e.nom), ['ecran-a', 'ecran-b']);
  assert.ok(r.avertissements.some((a) => a.code === 'port-manuel' && a.mediaMaster === 'Room B'));
  assert.equal(portParDefaut('ecran-a'), port);
  assert.equal(portParDefaut('ecran-b'), port);
  for (const e of r.ecransMisAJour) {
    assert.ok(fs.existsSync(path.join(e.sauvegarde, '.talkback-backup.json')));
    assert.equal(lireJson(path.join(e.sauvegarde, 'cogs-plugin-manifest.json')).config.find((c) => c.name === 'Relay port').value.default, 12180, 'la sauvegarde garde l\'ancien port');
  }
  assert.equal(fs.readdirSync(path.join(dossier, 'Jeu', 'talkback-backups')).length, 2, 'sauvegardes hors de client_content');
  assert.equal(lireJson(env.TALKBACK_REGLAGES).port, port);
  const g = await (await fetch(`http://localhost:${port}/api/reglages`)).json();
  assert.equal(g.portOccupe, false);
});

test('changer de port : le relais passe sur le nouveau, ferme l\'ancien, les pages sont prévenues', async () => {
  const Q = await trouverPortLibre(port + 10);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise((ok) => ws.on('open', ok));
  const fermeture = new Promise((ok) => ws.on('close', (code) => ok(code)));
  const r = await (await poster(port, { port: Q, mettreAJourEcrans: true })).json();
  assert.equal(r.deplace, true);
  assert.equal(r.port, Q);
  assert.equal(r.adresse, `http://localhost:${Q}/regie/`);
  assert.equal(await fermeture, 1012);
  assert.equal((await fetch(`http://127.0.0.1:${Q}/sante`)).status, 200);
  await new Promise((ok) => setTimeout(ok, 300));
  await assert.rejects(fetch(`http://127.0.0.1:${port}/sante`), 'l\'ancien port est fermé');
  assert.equal(portParDefaut('ecran-a'), Q);
  // API sur le nouveau port, avec son propre contrôle d'origine
  const g = await (await fetch(`http://localhost:${Q}/api/reglages`)).json();
  assert.equal(g.port, Q);
  assert.equal(lireJson(env.TALKBACK_REGLAGES).port, Q);
  port = Q;
});

test('le port choisi est gardé au prochain démarrage, et un 2e Talkback ne démarre pas', async () => {
  relais.kill();
  await new Promise((ok) => relais.once('exit', ok));
  bloqueur.close();
  const r = lancer(env);
  assert.equal(await portDuJournal(r), port);
  const second = lancer(env);
  const code = await new Promise((ok) => second.once('exit', ok));
  assert.equal(code, 0);
  assert.match(second.log, /already running/);
  r.kill();
});
