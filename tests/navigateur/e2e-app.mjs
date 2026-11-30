// Test de bout en bout de l'app de bureau : la vraie fenêtre Electron, le relais lancé par l'app,
// faux micro, faux projet COGS dans un dossier temporaire (jamais un vrai projet).
// Usage : node tests/navigateur/e2e-app.mjs [dossier des captures] [chemin de l'app empaquetée]
// Sans chemin d'app, l'app est lancée depuis les sources.
import { _electron as electron } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { trouverPortLibre } from '../../relay/reglages.js';

const ICI = path.dirname(new URL(import.meta.url).pathname);
const PROJET = path.resolve(ICI, '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkback-e2e-app-'));
const ENVOI = process.argv[2] || tmp;
const EMPAQUETEE = process.argv[3] || null;

// Faux projet COGS avec deux écrans tirés des exemples des tests.
const cc = path.join(tmp, 'Jeu', 'client_content');
fs.cpSync(path.join(PROJET, 'cogs/client_content/talkback-receiver'), path.join(cc, 'ecran-pret'), { recursive: true });
const AUTRE = path.join(tmp, 'Ailleurs', 'mon-ecran');
fs.cpSync(path.join(PROJET, 'tests/fixtures/ecrans/simple'), AUTRE, { recursive: true });
const mm = (nom, dir) => [nom, { type: 'media_master', assignment: { type: 'remote', serial: nom }, content: { type: 'custom', directoryName: dir, config: {} } }];
fs.writeFileSync(path.join(tmp, 'Jeu', 'Jeu.cogs'), JSON.stringify({ clients: [mm('Room A', 'ecran-pret')] }));
fs.writeFileSync(path.join(tmp, 'preferences.json'), JSON.stringify({ autoLoadProjectFile: path.join(tmp, 'Jeu', 'Jeu.cogs') }));

const resultats = [];
const ok = (cond, texte) => {
  resultats.push(`${cond ? 'OK  ' : 'ÉCHEC'} ${texte}`);
  console.log(resultats.at(-1));
};

const DONNEES = path.join(tmp, 'donnees');
const envApp = (port) => ({
  ...process.env,
  PORT: String(port),
  TALKBACK_DONNEES: DONNEES,
  TALKBACK_COGS_PREFERENCES: path.join(tmp, 'preferences.json'),
  TALKBACK_SANS_CONFIRMATION: '1',
  TALKBACK_TEST: '1',
});
const lancer = (port) =>
  electron.launch({
    ...(EMPAQUETEE ? { executablePath: EMPAQUETEE, args: ['--use-fake-device-for-media-stream'] } : { args: [PROJET, '--use-fake-device-for-media-stream'] }),
    env: envApp(port),
    timeout: 60000,
  });

let app = null;
let relaisAPart = null;
try {
  // ---------- 1. L'app lance le relais et montre la régie ----------
  const P = await trouverPortLibre(15700);
  app = await lancer(P);
  const page = await app.firstWindow();
  const erreurs = [];
  page.on('pageerror', (e) => erreurs.push(e.message));
  await page.waitForURL(`http://localhost:${P}/regie/**`, { timeout: 20000 });
  await page.waitForSelector('[data-onglet="ecrans"]');
  ok(true, `La fenêtre montre la régie servie par le relais de l'app (port ${P})`);
  ok((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())).length > 0, 'Fenêtre ouverte avec un titre');
  const rep = await page.evaluate(async () => (await fetch('/sante')).ok);
  ok(rep, 'Le relais répond (/sante)');
  ok(fs.existsSync(path.join(DONNEES, 'recordings')), 'Enregistrements dans le dossier de données de l\'app, pas dans l\'app');

  // ---------- 2. Ce que la page peut demander à l'app ----------
  const pont = await page.evaluate(() => Object.keys(window.talkbackApp || {}).sort().join(','));
  ok(pont === 'choisirDossier,dossierDe', `Pont app limité à deux fonctions : ${pont}`);
  ok(await page.evaluate(() => typeof window.require === 'undefined' && typeof window.process === 'undefined'), 'Pas d\'accès à Node depuis la page');

  // ---------- 3. Micro ----------
  const micro = await page.evaluate(async () => {
    try {
      const flux = await navigator.mediaDevices.getUserMedia({ audio: true });
      const n = flux.getAudioTracks().length;
      flux.getTracks().forEach((p) => p.stop());
      return n;
    } catch (e) {
      return e.name;
    }
  });
  ok(micro === 1, `Micro autorisé pour la régie (${micro})`);
  const debord = await page.evaluate(() => {
    for (const o of document.getElementById('choix-micro').options) o.textContent = 'Default - Wireless Microphone RX (Bluetooth) (046d:085e)';
    const col = document.querySelector('aside.colonne');
    return col.scrollWidth - col.clientWidth;
  });
  ok(debord <= 0, `Un nom de micro très long reste dans la colonne de gauche (dépasse de ${debord} px)`);
  await page.screenshot({ path: path.join(ENVOI, 'app-regie.png') });

  // ---------- 5. Parcourir : la fenêtre de choix du système ----------
  await page.click('[data-onglet="ecrans"]');
  await page.waitForSelector('#ecrans-liste .carte, #ecrans-liste article, #ecrans-intro', { timeout: 10000 });
  const aide = await page.textContent('#aide-autre-dossier');
  ok(aide.includes('Drop it on this window'), `Aide adaptée à l'app : « ${aide} »`);
  await app.evaluate(({ dialog }, chemin) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chemin] });
  }, AUTRE);
  await page.click('#dossier-parcourir');
  await page.waitForFunction(() => document.querySelector('#dossier-resultat')?.textContent.includes('mon-ecran'), null, { timeout: 10000 });
  ok(!(await page.isVisible('#fenetre-dossiers')), 'Browse ouvre la fenêtre du système, pas le navigateur intégré');
  ok((await page.inputValue('#dossier-saisie')) === AUTRE, 'Le dossier choisi est analysé');

  // ---------- 6. Glisser-déposer un dossier sur la fenêtre ----------
  await page.click('[data-onglet="parler"]');
  const PRET = path.join(cc, 'ecran-pret');
  await page.evaluate(() => {
    const i = document.createElement('input');
    i.type = 'file';
    i.id = 'test-fichier';
    i.hidden = true;
    document.body.append(i);
  });
  await page.setInputFiles('#test-fichier', path.join(PRET, 'cogs-plugin-manifest.json'));
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(document.getElementById('test-fichier').files[0]);
    window.__dt = dt;
    window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
  });
  ok(await page.isVisible('#voile-deposer'), 'Un dossier glissé sur la fenêtre affiche la zone de dépôt');
  await page.screenshot({ path: path.join(ENVOI, 'app-deposer.png') });
  await page.evaluate(() => window.dispatchEvent(new DragEvent('drop', { dataTransfer: window.__dt, bubbles: true, cancelable: true })));
  await page.waitForFunction((v) => document.getElementById('dossier-saisie').value === v, PRET, { timeout: 10000 });
  ok(await page.isHidden('#voile-deposer'), 'La zone de dépôt disparaît après le dépôt');
  ok(new URL(page.url()).hash === '#screens', 'Le dépôt ouvre l\'onglet Screens');
  await page.waitForFunction(() => /Talkback ready/i.test(document.querySelector('#dossier-resultat')?.textContent || ''), null, { timeout: 10000 });
  ok(true, 'Le dossier lâché (via un de ses fichiers) est analysé : Talkback ready');
  await page.screenshot({ path: path.join(ENVOI, 'app-screens.png') });

  // ---------- 6b. Liens externes : jamais dans la fenêtre ----------
  await app.evaluate(({ shell }) => {
    globalThis.__ouverts = [];
    shell.openExternal = async (u) => globalThis.__ouverts.push(u);
  });
  await page.evaluate(() => {
    location.href = 'https://example.com/';
  });
  await page.waitForTimeout(600);
  const ouverts = await app.evaluate(() => globalThis.__ouverts);
  ok(new URL(page.url()).host === `localhost:${P}` && ouverts.includes('https://example.com/'), 'Un lien externe s\'ouvre dans le navigateur, la régie reste dans la fenêtre');

  ok(erreurs.length === 0, `Aucune erreur JavaScript dans la page${erreurs.length ? ' : ' + erreurs.join(' | ') : ''}`);
  await app.close();
  app = null;

  // ---------- 7. Talkback déjà lancé à côté : l'app montre celui-là ----------
  const P2 = await trouverPortLibre(P + 1);
  relaisAPart = spawn(process.execPath, [path.join(PROJET, 'relay/server.js')], {
    env: { ...process.env, PORT: String(P2), TALKBACK_CONFIG: path.join(tmp, 'none.json'), TALKBACK_ENREGISTREMENTS: path.join(tmp, 'enr2'), TALKBACK_COGS_PREFERENCES: path.join(tmp, 'preferences.json'), TALKBACK_RENOMMAGES: path.join(tmp, 'noms2.json'), TALKBACK_REGLAGES: path.join(tmp, 'reglages2.json') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((r) => {
    let j = '';
    relaisAPart.stdout.on('data', (d) => {
      j += d;
      if (j.includes('ready on port')) r();
    });
  });
  app = await lancer(P2);
  const page2 = await app.firstWindow();
  await page2.waitForURL(`http://localhost:${P2}/regie/**`, { timeout: 20000 });
  ok(true, `Talkback déjà lancé sur ${P2} : l'app ouvre sa régie au lieu de s'arrêter`);
} catch (e) {
  ok(false, 'Exception : ' + e.message);
} finally {
  if (app) await app.close().catch(() => {});
  if (relaisAPart) relaisAPart.kill();
}

const echecs = resultats.filter((r) => r.startsWith('ÉCHEC')).length;
console.log(`\n${resultats.length - echecs}/${resultats.length} vérifications OK. Captures : ${ENVOI}`);
process.exit(echecs ? 1 : 0);
