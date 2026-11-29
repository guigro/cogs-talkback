// Test de bout en bout de l'onglet « Settings » : vrai Chrome, relais réel, port déjà pris,
// faux projet COGS dans un dossier temporaire (jamais un vrai projet).
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { trouverPortLibre } from '../../relay/reglages.js';

const ICI = path.dirname(new URL(import.meta.url).pathname);
const PROJET = path.resolve(ICI, '../..');
const NEUTRE = path.join(PROJET, 'cogs/client_content/talkback-receiver');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkback-e2e-reglages-'));
const ENVOI = process.argv[2] || tmp;

const cc = path.join(tmp, 'Jeu', 'client_content');
for (const d of ['ecran-a', 'ecran-b']) fs.cpSync(NEUTRE, path.join(cc, d), { recursive: true });
const mm = (nom, dir, config = {}) => [nom, { type: 'media_master', assignment: { type: 'remote', serial: nom }, content: { type: 'custom', directoryName: dir, config } }];
fs.writeFileSync(path.join(tmp, 'Jeu', 'Jeu.cogs'), JSON.stringify({ clients: [mm('Room A', 'ecran-a'), mm('Room B', 'ecran-b', { 'Relay port': 12180 })] }));
fs.writeFileSync(path.join(tmp, 'preferences.json'), JSON.stringify({ autoLoadProjectFile: path.join(tmp, 'Jeu', 'Jeu.cogs') }));
const portEcran = (d) => JSON.parse(fs.readFileSync(path.join(cc, d, 'cogs-plugin-manifest.json'), 'utf8')).config.find((c) => c.name === 'Relay port').value.default;

const resultats = [];
const ok = (cond, texte) => {
  resultats.push(`${cond ? 'OK  ' : 'ÉCHEC'} ${texte}`);
  console.log(resultats.at(-1));
};

const P = await trouverPortLibre(15500);
const bloqueur = net.createServer(() => {}).listen(P);
await new Promise((r) => bloqueur.once('listening', r));
const relais = spawn(process.execPath, [path.join(PROJET, 'relay/server.js')], {
  env: { ...process.env, PORT: String(P), TALKBACK_CONFIG: path.join(tmp, 'none.json'), TALKBACK_ENREGISTREMENTS: path.join(tmp, 'enr'), TALKBACK_COGS_PREFERENCES: path.join(tmp, 'preferences.json'), TALKBACK_RENOMMAGES: path.join(tmp, 'noms.json'), TALKBACK_REGLAGES: path.join(tmp, 'reglages.json') },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let journal = '';
const port = await new Promise((r) => relais.stdout.on('data', (d) => {
  journal += d;
  const m = /ready on port (\d+)/.exec(journal);
  if (m) r(Number(m[1]));
}));

const navigateur = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  const erreurs = [];
  page.on('pageerror', (e) => erreurs.push(e.message));
  await page.goto(`http://localhost:${port}/regie/?lang=en`);
  await page.waitForSelector('#bandeau-port:not([hidden])', { timeout: 5000 });
  const bandeau = await page.textContent('#bandeau-port-texte');
  ok(bandeau.includes(`Port ${P} is used by another program`) && bandeau.includes(`port ${port}`), `Bandeau sur l'onglet Talk : « ${bandeau} »`);
  await page.screenshot({ path: path.join(ENVOI, 'reglages-bandeau.png') });

  await page.click('#bandeau-port-reglages');
  ok(new URL(page.url()).hash === '#settings' && !(await page.isHidden('[data-vue="reglages"]')), 'Le bouton Settings du bandeau ouvre l\'onglet Settings');
  ok((await page.textContent('#port-actuel')) === String(port), `Port affiché : ${port}`);
  ok((await page.textContent('[data-vue="reglages"]')).includes('must be the same number'), 'Explication en anglais affichée');
  ok(await page.isHidden('#port-form'), 'Le changement de port est replié par défaut');

  // Garder le port de secours (bandeau) : écrans mis à jour, pas de déplacement.
  await page.click('#bandeau-port-garder');
  await page.waitForSelector('#port-message:not([hidden])');
  const msg1 = await page.textContent('#port-message');
  ok(msg1.includes(`Port ${port} is kept`) && msg1.includes('2 screen(s) updated'), `Garder le port : « ${msg1.slice(0, 120)}… »`);
  ok(msg1.includes('Room B has Relay port 12180 typed in COGS'), 'Avertissement pour le Media Master au port tapé à la main');
  await page.waitForSelector('#bandeau-port', { state: 'hidden' });
  ok(portEcran('ecran-a') === port && portEcran('ecran-b') === port, 'Les deux écrans du projet ont le nouveau port par défaut');

  // Port pris : refus, et un port libre proposé en un clic.
  await page.click('#port-changer');
  await page.fill('#port-saisie', String(P));
  const liste = await page.textContent('#port-ecrans-liste');
  ok(liste.includes(`ecran-a: Relay port ${port} becomes ${P}`), `Aperçu de ce qui change : « ${liste.slice(0, 80)}… »`);
  ok((await page.textContent('#port-ecrans-texte')).includes('2 in the COGS project'), 'Case « mettre à jour mes écrans » cochée, avec le nombre d\'écrans');
  await page.screenshot({ path: path.join(ENVOI, 'reglages-formulaire.png'), fullPage: true });
  await page.click('#port-appliquer');
  await page.waitForSelector('#port-message.ko');
  const msg2 = await page.textContent('#port-message');
  ok(msg2.includes(`Port ${P} is already used`) && /Use \d+/.test(msg2), `Port pris : « ${msg2} »`);

  // Accepter le port proposé : la page part sur la nouvelle adresse.
  const propose = Number(/Use (\d+)/.exec(msg2)[1]);
  await page.click('#port-message button');
  await page.waitForURL(`http://localhost:${propose}/regie/#settings`, { timeout: 8000 });
  ok(true, `La régie s'est rouverte sur le nouveau port : ${page.url()}`);
  await page.waitForFunction((p) => document.getElementById('port-actuel').textContent === String(p), propose, { timeout: 5000 });
  ok(!(await page.isHidden('[data-vue="reglages"]')), 'Onglet Settings rouvert, nouveau port affiché');
  await page.waitForFunction(() => document.getElementById('etat-relais').classList.contains('ok'), null, { timeout: 5000 });
  ok(true, 'La régie est reconnectée au relais');
  ok(portEcran('ecran-a') === propose, 'Écrans mis à jour avec le port accepté');
  ok(JSON.parse(fs.readFileSync(path.join(tmp, 'reglages.json'), 'utf8')).port === propose, 'Port gardé pour le prochain démarrage');
  await page.screenshot({ path: path.join(ENVOI, 'reglages-apres.png'), fullPage: true });

  // Français
  await page.click('[data-langue="fr"]');
  ok((await page.textContent('[data-vue="reglages"]')).includes('doit être le même nombre'), 'Textes en français');
  ok(!erreurs.length, `Aucune erreur JavaScript (${erreurs.join(' / ') || 'rien'})`);
} catch (e) {
  ok(false, 'Test interrompu : ' + e.message);
} finally {
  await navigateur.close();
  relais.kill();
  bloqueur.close();
}
process.exit(resultats.some((r) => r.startsWith('ÉCHEC')) ? 1 : 0);
