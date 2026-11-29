// Test avec un VRAI COGS ouvert : l'écran du Media Master est chargé par COGS en mode simulateur.
// Usage : node tests/navigateur/e2e-cogs.mjs "<Nom du Media Master>" [dossier des captures]
// Prérequis : COGS ouvert sur un projet contenant ce Media Master avec le contenu « talkback-receiver ».
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ICI = path.dirname(new URL(import.meta.url).pathname);
const PROJET = path.resolve(ICI, '../..');
const NOM = process.argv[2] || 'Salle Test';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkback-cogs-'));
const ENVOI = process.argv[3] || tmp;

const resultats = [];
const ok = (cond, texte) => {
  resultats.push(`${cond ? 'OK  ' : 'ÉCHEC'} ${texte}`);
  console.log(resultats.at(-1));
};

const relais = spawn(process.execPath, [path.join(PROJET, 'relay/server.js')], {
  env: { ...process.env, PORT: '12180', TALKBACK_ENREGISTREMENTS: path.join(tmp, 'enr'), TALKBACK_RENOMMAGES: path.join(tmp, 'noms.json'), TALKBACK_REGLAGES: path.join(tmp, 'reglages.json') },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((r) => relais.stdout.on('data', (d) => String(d).includes('ready') && r()));

const navigateur = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.join(ICI, 'tone440.wav')}`, '--autoplay-policy=no-user-gesture-required'],
});

try {
  const recep = await navigateur.newPage({ locale: 'fr-FR' });
  const erreurs = [];
  recep.on('pageerror', (e) => erreurs.push(e.message));
  const cogsWs = { ouvert: false, config: null, envois: [] };
  recep.on('websocket', (ws) => {
    if (!ws.url().includes(':12095')) return;
    cogsWs.ouvert = true;
    cogsWs.url = ws.url();
    ws.on('framereceived', ({ payload }) => {
      try {
        const m = JSON.parse(payload);
        if (m.config) cogsWs.config = m.config;
      } catch {}
    });
    ws.on('framesent', ({ payload }) => cogsWs.envois.push(String(payload)));
    ws.on('close', () => (cogsWs.ferme = true));
  });
  await recep.goto(`http://localhost:12095/simulator/${encodeURIComponent(NOM)}`);
  ok(recep.url().includes('/client-content/talkback-receiver/'), `COGS sert l'écran du Media Master « ${NOM} » (${new URL(recep.url()).pathname})`);
  await recep.waitForFunction(() => document.getElementById('text')?.textContent.includes('Talkback ready'), null, { timeout: 15000 });
  ok(true, `Écran : « ${await recep.textContent('#text')} »`);
  await recep.waitForTimeout(1000);
  ok(cogsWs.ouvert && !cogsWs.ferme, `Écran connecté à COGS (${cogsWs.url && new URL(cogsWs.url).pathname})`);
  ok(!!cogsWs.config, `COGS a envoyé les réglages de l'écran : ${JSON.stringify(cogsWs.config)}`);
  const connecte = await recep.evaluate(() => window.__talkback?.cogs?.isConnected);
  ok(connecte === true, 'Le SDK COGS se dit connecté');
  ok(cogsWs.envois.some((p) => p.includes('Relay connected')), 'L’écran remonte l’état « Relay connected » à COGS');

  // régie
  const regie = await navigateur.newPage({ locale: 'fr-FR', viewport: { width: 1100, height: 800 } });
  regie.on('pageerror', (e) => erreurs.push(e.message));
  await regie.goto('http://localhost:12180/regie/');
  await regie.waitForTimeout(800);
  if (await regie.$eval('#autoriser', (b) => !b.disabled)) await regie.click('#autoriser');
  await regie.waitForFunction(() => document.getElementById('autoriser').textContent === 'Microphone on', null, { timeout: 10000 });
  const cle = `r:${NOM}`;
  await regie.waitForSelector(`.cible[data-cle="${cle}"]`, { timeout: 5000 });
  ok(true, `La régie voit « ${NOM} » dans ses boutons`);
  const vu = await regie.evaluate((n) => window.talkbackRegie.etat.recepteurs.find((r) => r.nom === n), NOM);
  ok(vu.origineNom === 'cogs' && vu.cle === `sim:${NOM}`, `Nom pris dans le projet COGS ouvert (origine : ${vu.origineNom}, identité : ${vu.cle})`);
  const projetVu = await regie.textContent('#etat-projet');
  ok(/talkback-test/.test(projetVu), `La régie montre le projet COGS ouvert : « ${projetVu} »`);

  // direct
  const avant = cogsWs.envois.length;
  const b = await (await regie.$(`.cible[data-cle="${cle}"]`)).boundingBox();
  await regie.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await regie.mouse.down();
  await recep.waitForFunction(() => document.getElementById('text').textContent.includes('voice playing'), null, { timeout: 3000 });
  await regie.waitForTimeout(1200);
  const sources = await recep.evaluate(() => window.__talkback.recepteur.sources.size);
  await regie.mouse.up();
  ok(sources > 0, `Direct : l’écran joue le son (${sources} morceaux programmés à l’instant T)`);
  const versCogs = cogsWs.envois.slice(avant).join('\n');
  ok(versCogs.includes('Voice received'), 'COGS reçoit l’événement « Voice received »');
  ok(versCogs.includes('"Voice playing":true'), 'COGS reçoit l’état « Voice playing » = vrai');
  await recep.waitForTimeout(500);

  // enregistré
  await regie.click('input[value=enregistre] + span');
  await regie.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await regie.mouse.down();
  await regie.waitForTimeout(900);
  const lectures = [];
  recep.on('response', (r) => r.url().includes('/enregistrements/') && lectures.push(r.status()));
  await regie.mouse.up();
  await recep.waitForFunction(() => document.getElementById('text').textContent.includes('voice playing'), null, { timeout: 5000 });
  ok(lectures.includes(200), 'Message enregistré : téléchargé depuis le relais et joué par l’écran servi par COGS');
  await recep.screenshot({ path: path.join(ENVOI, 'ecran-media-master-dans-cogs.png') });
  ok(!erreurs.length, `Aucune erreur JavaScript (${erreurs.join(' / ') || 'rien'})`);
} catch (e) {
  ok(false, 'Test interrompu : ' + e.message);
} finally {
  await navigateur.close();
  relais.kill();
}
process.exit(resultats.some((r) => r.startsWith('ÉCHEC')) ? 1 : 0);
