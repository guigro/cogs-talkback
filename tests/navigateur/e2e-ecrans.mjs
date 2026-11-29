// Test de bout en bout de l'onglet « Screens » et de l'écran prêt à l'emploi : vrai Chrome,
// relais réel, faux projet COGS dans un dossier temporaire (jamais un vrai projet).
import { chromium } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const ICI = path.dirname(new URL(import.meta.url).pathname);
const PROJET = path.resolve(ICI, '../..');
const NEUTRE = path.join(PROJET, 'cogs/client_content/talkback-receiver');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkback-e2e-ecrans-'));
const ENVOI = process.argv[2] || tmp;

// Faux projet : Lab (écran simple), Vault (manifeste .js), Lobby (appli compilée)
const jeu = path.join(tmp, 'Jeu');
const contenus = path.join(jeu, 'client_content');
fs.cpSync(path.join(PROJET, 'tests/fixtures/ecrans'), contenus, { recursive: true });
for (const d of ['simple', 'js-manifeste']) fs.copyFileSync(path.join(NEUTRE, 'cogs-client.js'), path.join(contenus, d, 'cogs-client.js'));
// Un vrai écran compilé (avec le SDK COGS dedans), et ses sources rangées dans le projet.
const sources = path.join(jeu, 'sources', 'appli');
fs.cpSync(path.join(PROJET, 'tests/fixtures/sources/appli'), sources, { recursive: true });
fs.copyFileSync(path.join(NEUTRE, 'cogs-client.js'), path.join(sources, 'src', 'cogs-client.js'));
execFileSync(process.execPath, ['build.js'], { cwd: sources });
fs.cpSync(path.join(sources, 'build'), path.join(contenus, 'compile-reel'), { recursive: true });
fs.cpSync(path.join(sources, 'build'), path.join(contenus, 'compile-source'), { recursive: true });
const mm = (nom, serial, dir) => [nom, { type: 'media_master', assignment: { type: 'remote', serial }, content: { type: 'custom', directoryName: dir, config: {} } }];
fs.writeFileSync(path.join(jeu, 'Jeu.cogs'), JSON.stringify({ clients: [mm('Lab', 'A1', 'simple'), mm('Vault', 'A2', 'js-manifeste'), mm('Lobby', 'A3', 'compile-cra'), mm('Hall', 'A4', 'simple'), mm('Archive', 'A5', 'compile-reel'), mm('Studio', 'A6', 'compile-source')] }));
fs.writeFileSync(path.join(tmp, 'preferences.json'), JSON.stringify({ autoLoadProjectFile: path.join(jeu, 'Jeu.cogs') }));
const empreinte = (d) => execFileSync('/bin/sh', ['-c', `cd "${d}" && find . -type f | sort | xargs shasum`]).toString();
const avantSimple = empreinte(path.join(contenus, 'simple'));

const relais = spawn(process.execPath, [path.join(PROJET, 'relay/server.js')], {
  env: { ...process.env, PORT: '12180', TALKBACK_CONFIG: path.join(tmp, 'none.json'), TALKBACK_ENREGISTREMENTS: path.join(tmp, 'enr'), TALKBACK_COGS_PREFERENCES: path.join(tmp, 'preferences.json'), TALKBACK_RENOMMAGES: path.join(tmp, 'noms.json'), TALKBACK_REGLAGES: path.join(tmp, 'reglages.json') },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((ok) => relais.stdout.on('data', (d) => String(d).includes('ready') && ok()));
const statique = (dossier, port) => spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '-d', dossier], { stdio: 'ignore' });
const serveurEcran = statique(path.join(contenus, 'simple'), 12098);
const serveurNeutre = statique(NEUTRE, 12099);
const serveurCompile = statique(path.join(contenus, 'compile-reel'), 12096);
const serveurSource = statique(path.join(contenus, 'compile-source'), 12095 + 100);
await new Promise((r) => setTimeout(r, 800));

const resultats = [];
const ok = (cond, texte) => {
  resultats.push(`${cond ? 'OK  ' : 'ÉCHEC'} ${texte}`);
  console.log(resultats.at(-1));
};
const requete = (methode, chemin, entetes = {}, corps = '') =>
  new Promise((fin) => {
    const r = http.request({ host: '127.0.0.1', port: 12180, method: methode, path: chemin, headers: entetes }, (rep) => {
      rep.resume();
      rep.on('end', () => fin(rep.statusCode));
    });
    r.end(corps);
  });

// Faux COGS : remplace la connexion de l'écran vers COGS, garde les vraies connexions vers le relais.
function fauxCogs() {
  window.__envoyesACogs = [];
  const Vrai = window.WebSocket;
  window.WebSocket = function (url, ...r) {
    if (!/\/(client|simulator|local)\//.test(url)) return new Vrai(url, ...r);
    const faux = new EventTarget();
    faux.readyState = 0;
    faux.send = (d) => window.__envoyesACogs.push(JSON.parse(d));
    faux.close = () => {};
    const livrer = (m) => {
      const ev = new MessageEvent('message', { data: JSON.stringify(m) });
      if (faux.onmessage) faux.onmessage(ev);
      faux.dispatchEvent(ev);
    };
    setTimeout(() => {
      faux.readyState = 1;
      const ev = new Event('open');
      if (faux.onopen) faux.onopen(ev);
      faux.dispatchEvent(ev);
      window.__cogs = { envoyer: (message) => livrer({ message }), config: (config) => livrer({ config }), evenement: (key) => livrer({ event: { key } }) };
    }, 50);
    return faux;
  };
  window.WebSocket.OPEN = 1;
}

const navigateur = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const erreurs = [];
try {
  const ctx = await navigateur.newContext({ viewport: { width: 1280, height: 900 } });
  const regie = await ctx.newPage();
  regie.on('pageerror', (e) => erreurs.push('régie: ' + e.message));
  regie.on('dialog', (d) => d.accept());
  await regie.goto('http://localhost:12180/regie/#screens');
  await regie.waitForSelector('.ecran[data-statut]');
  const cartes = await regie.$$eval('#ecrans-liste .ecran', (l) => l.map((c) => ({ nom: c.querySelector('h3').textContent, statut: c.dataset.statut, qui: c.querySelector('.qui').textContent })));
  ok(cartes.length === 5, `Onglet Screens : ${cartes.map((c) => `${c.nom} (${c.statut})`).join(', ')}`);
  ok(cartes.find((c) => c.nom === 'simple')?.qui === 'Used by: Lab, Hall', `Écran partagé par deux Media Masters : « ${cartes.find((c) => c.nom === 'simple')?.qui} »`);
  ok(cartes.find((c) => c.nom === 'compile-cra')?.statut === 'compile', 'Appli compilée reconnue (sources nécessaires)');
  await regie.screenshot({ path: path.join(ENVOI, 'ecrans-avant.png'), fullPage: true });

  // Convertir l'écran simple
  await regie.click('.ecran[data-statut="convertible"]:has(h3:text-is("simple")) button[data-action="convertir"]');
  await regie.waitForSelector('#ecrans-liste .ecran:has(h3:text-is("simple"))[data-statut="pret"]', { timeout: 8000 });
  const message = await regie.textContent('#ecrans-liste .ecran:has(h3:text-is("simple")) .message-ecran');
  ok(/Talkback added/.test(message) && /talkback-backups/.test(message) && /Reload this screen/.test(message), `Conversion : « ${message.slice(0, 140)}… »`);
  await regie.screenshot({ path: path.join(ENVOI, 'ecrans-converti.png'), fullPage: true });

  // Conversion avec un overlay choisi
  await regie.selectOption('.ecran:has(h3:text-is("js-manifeste")) select[data-overlay]', 'Terminal');
  await regie.click('.ecran:has(h3:text-is("js-manifeste")) button[data-action="convertir"]');
  await regie.waitForSelector('#ecrans-liste .ecran:has(h3:text-is("js-manifeste"))[data-statut="pret"]', { timeout: 8000 });
  const manifesteJs = fs.readFileSync(path.join(contenus, 'js-manifeste', 'cogs-plugin-manifest.js'), 'utf8');
  ok(/"name": "Voice overlay"[\s\S]*?"default": "Terminal"/.test(manifesteJs), 'Overlay choisi à la conversion : « Voice overlay » vaut Terminal par défaut');

  // L'écran converti, servi ailleurs, garde son contenu et apparaît dans la régie
  const ecran = await ctx.newPage();
  ecran.on('pageerror', (e) => erreurs.push('écran converti: ' + e.message));
  await ecran.goto('http://127.0.0.1:12098/index.html?name=Converted');
  await regie.click('[data-onglet="parler"]');
  await regie.waitForSelector('.cible[data-cle="r:Converted"]', { timeout: 15000 });
  ok((await ecran.textContent('#titre')) === 'Simple puzzle screen', 'L’écran converti garde son contenu et apparaît dans la régie (« Converted »)');
  ok(await ecran.evaluate(() => !!window.TalkbackReceiver && typeof window.TalkbackReceiver.attach === 'function'), 'Le kit Talkback est chargé dans l’écran converti');
  await ecran.close();

  // Annuler
  await regie.click('[data-onglet="ecrans"]');
  await regie.waitForSelector('#ecrans-liste .ecran:has(h3:text-is("simple")) button[data-action="annuler"]');
  await regie.click('#ecrans-liste .ecran:has(h3:text-is("simple")) button[data-action="annuler"]');
  await regie.waitForSelector('#ecrans-liste .ecran:has(h3:text-is("simple"))[data-statut="convertible"]', { timeout: 8000 });
  ok(empreinte(path.join(contenus, 'simple')) === avantSimple, 'Annuler : les fichiers sont exactement ceux d’origine');
  const sauvegardes = fs.readdirSync(path.join(jeu, 'talkback-backups'));
  ok(sauvegardes.some((n) => n.startsWith('simple-backup-')) && sauvegardes.some((n) => n.startsWith('simple-undone-')), `Rien n’est supprimé : ${sauvegardes.join(', ')}`);
  ok(!fs.readdirSync(contenus).some((n) => /backup|undone/.test(n)), 'Aucune sauvegarde dans client_content (COGS ne les verra pas)');

  // Autre dossier, par le navigateur de dossiers
  await regie.click('#dossier-parcourir');
  await regie.waitForSelector('#fenetre-dossiers[open] .dossiers button');
  const listes = await regie.$$eval('#dossiers-liste button.dossier', (b) => b.map((x) => x.textContent));
  ok(listes.some((x) => x.startsWith('simple')) && listes.some((x) => x.includes('COGS screen')), `Navigateur de dossiers : ${listes.length} dossiers, écrans COGS repérés`);
  await regie.click('#dossiers-liste button.dossier:has-text("pas-cogs")');
  await regie.waitForFunction(() => document.getElementById('dossiers-courant').textContent.endsWith('pas-cogs'));
  await regie.click('#dossiers-choisir');
  await regie.waitForSelector('#dossier-resultat .ecran[data-statut="pas-cogs"]');
  ok(true, `Dossier choisi et analysé : « ${await regie.textContent('#dossier-resultat .raison')} »`);

  // Chemin collé, écran à deux lignes à la main
  const manuel = path.join(tmp, 'ailleurs-manuel');
  fs.cpSync(path.join(contenus, 'simple'), manuel, { recursive: true });
  fs.writeFileSync(path.join(manuel, 'index.html'), fs.readFileSync(path.join(manuel, 'index.html'), 'utf8').replace('const cogs = new COGS.CogsConnection(manifest);', 'const cogs = new COGS.CogsConnection(manifest);\n      const b = new COGS.CogsConnection(manifest);'));
  await regie.fill('#dossier-saisie', manuel);
  await regie.click('#dossier-analyser');
  await regie.waitForSelector('#dossier-resultat .ecran[data-statut="manuel"] pre.code');
  ok(/TalkbackReceiver\.attach\(cogs\)/.test(await regie.textContent('#dossier-resultat pre.code')), 'Cas ambigu : les deux lignes à ajouter sont montrées, rien n’est modifié');

  // Écran prêt à l'emploi
  await regie.click('#neutre-installer');
  await regie.waitForSelector('#neutre-message:not([hidden])');
  ok(fs.existsSync(path.join(contenus, 'talkback-receiver', 'ecran.js')), `Ajouté au projet : « ${await regie.textContent('#neutre-message')} »`);
  const zip = path.join(tmp, 'neutre.zip');
  const [telechargement] = await Promise.all([regie.waitForEvent('download'), regie.click('#neutre-telecharger')]);
  await telechargement.saveAs(zip);
  const contenuZip = execFileSync('unzip', ['-l', zip]).toString();
  execFileSync('unzip', ['-tq', zip]);
  ok(/talkback-receiver\/ecran\.js/.test(contenuZip) && /README\.txt/.test(contenuZip), 'Téléchargement : zip valide avec l’écran et un mode d’emploi');
  await regie.screenshot({ path: path.join(ENVOI, 'ecrans-fin.png'), fullPage: true });

  // ----- écran compilé, sans les sources -----
  await regie.selectOption('.ecran:has(h3:text-is("compile-reel")) select[data-overlay]', 'Alert');
  await regie.click('.ecran:has(h3:text-is("compile-reel")) button[data-action="convertir-sans-sources"]');
  await regie.waitForSelector('#ecrans-liste .ecran:has(h3:text-is("compile-reel"))[data-statut="pret"]', { timeout: 8000 });
  ok(/listens to its COGS connection/.test(await regie.textContent('#ecrans-liste .ecran:has(h3:text-is("compile-reel")) .raison')), 'Appli compilée convertie sans les sources');
  const compile = await ctx.newPage();
  compile.on('pageerror', (e) => erreurs.push('écran compilé: ' + e.message));
  await compile.addInitScript(fauxCogs);
  await compile.goto('http://127.0.0.1:12096/index.html');
  await compile.waitForFunction(() => window.__cogs && window.__app);
  await compile.evaluate(() => window.__cogs.config({ 'Talkback name': 'Archive room', 'Voice overlay': 'Alert' }));
  await regie.click('[data-onglet="parler"]');
  await regie.waitForSelector('.cible[data-cle="r:Archive room"]', { timeout: 15000 });
  ok((await compile.textContent('#titre')) === 'Compiled app screen', 'L’appli compilée tourne normalement, et Talkback lit ses réglages COGS par sa connexion (« Archive room »)');
  await compile.waitForFunction(() => window.__talkbackAuto && window.__talkbackAuto.engine);
  await compile.evaluate(() => window.__talkbackAuto.engine._majEtat({ enCours: 'direct' }));
  await compile.waitForTimeout(400);
  const envoyes = await compile.evaluate(() => window.__envoyesACogs);
  ok(envoyes.some((m) => m.updates && m.updates['Voice playing'] === true) && envoyes.some((m) => m.event && m.event.key === 'Voice received'), 'Talkback envoie « Voice playing » et « Voice received » à COGS sur la connexion de l’appli');
  ok(await compile.evaluate(() => !!document.querySelector('.tb-ov.tb-alert.tb-on')), 'Overlay « Alert » affiché pendant la voix');
  await compile.screenshot({ path: path.join(ENVOI, 'compile-overlay.png') });
  await compile.evaluate(() => window.__talkbackAuto.engine._majEtat({ enCours: null }));
  await compile.evaluate(() => window.__cogs.evenement('Cut voice'));
  await compile.close();
  await regie.click('[data-onglet="ecrans"]');

  // ----- écran compilé, depuis les sources -----
  await regie.waitForSelector('.ecran:has(h3:text-is("compile-source")) button[data-action="choisir-source"]');
  await regie.click('.ecran:has(h3:text-is("compile-source")) button[data-action="choisir-source"]');
  await regie.waitForSelector('#fenetre-dossiers[open]');
  await regie.click('#dossiers-parent');
  await regie.waitForFunction(() => document.getElementById('dossiers-courant').textContent.endsWith('Jeu'));
  await regie.click('#dossiers-liste button.dossier:text-is("sources")');
  await regie.waitForFunction(() => document.getElementById('dossiers-courant').textContent.endsWith('sources'));
  await regie.click('#dossiers-liste button.dossier:text-is("appli")');
  await regie.waitForFunction(() => document.getElementById('dossiers-courant').textContent.endsWith('appli'));
  await regie.click('#dossiers-choisir');
  await regie.waitForSelector('.ecran:has(h3:text-is("compile-source")) button[data-action="source-convertir"]', { timeout: 15000 });
  ok(/npm run build/.test(await regie.textContent('.ecran:has(h3:text-is("compile-source")) .panneau-source')), 'Sources choisies et vérifiées : prêtes à compiler (npm run build)');
  await regie.screenshot({ path: path.join(ENVOI, 'ecrans-sources.png'), fullPage: true });
  await regie.click('.ecran:has(h3:text-is("compile-source")) button[data-action="source-convertir"]');
  await regie.waitForSelector('#ecrans-liste .ecran:has(h3:text-is("compile-source"))[data-statut="pret"]', { timeout: 60000 });
  const msgSource = await regie.textContent('#ecrans-liste .ecran:has(h3:text-is("compile-source")) .message-ecran');
  ok(/Rebuilt with Talkback/.test(msgSource) && /Compiled successfully/.test(msgSource), 'Recompilé depuis les sources, le journal de compilation est affiché');
  ok(/talkback\.js/.test(fs.readFileSync(path.join(sources, 'public', 'index.html'), 'utf8')), 'Talkback est maintenant dans les sources (les prochaines compilations le garderont)');
  const recompile = await ctx.newPage();
  recompile.on('pageerror', (e) => erreurs.push('écran recompilé: ' + e.message));
  await recompile.addInitScript(fauxCogs);
  await recompile.goto('http://127.0.0.1:12195/index.html');
  await recompile.waitForFunction(() => window.__cogs && window.__talkbackAuto);
  await recompile.evaluate(() => window.__cogs.config({ 'Talkback name': 'Studio room' }));
  await regie.click('[data-onglet="parler"]');
  await regie.waitForSelector('.cible[data-cle="r:Studio room"]', { timeout: 15000 });
  ok((await recompile.textContent('#titre')) === 'Compiled app screen', 'L’écran recompilé tourne et apparaît dans la régie (« Studio room »)');
  await recompile.close();
  await regie.click('[data-onglet="ecrans"]');

  // Sécurité : pas depuis une autre page, pas par un autre nom d'hôte
  const corps = JSON.stringify({ chemin: path.join(contenus, 'simple') });
  ok((await requete('POST', '/api/ecrans/convertir', { Host: 'localhost:12180', Origin: 'http://evil.example', 'Content-Type': 'application/json' }, corps)) === 403, 'Refusé depuis une autre page web (Origin étrangère)');
  ok((await requete('POST', '/api/ecrans/convertir', { Host: 'evil.example:12180', Origin: 'http://evil.example:12180', 'Content-Type': 'application/json' }, corps)) === 403, 'Refusé avec un autre nom d’hôte (DNS rebinding)');
  ok((await requete('POST', '/api/ecrans/convertir', { Host: 'localhost:12180', Origin: 'http://localhost:12180', 'Content-Type': 'text/plain' }, corps)) === 403, 'Refusé sans JSON (formulaire d’un autre site)');
  ok(empreinte(path.join(contenus, 'simple')) === avantSimple, 'Après ces tentatives, l’écran n’a pas bougé');

  // ----- écran prêt à l'emploi : joue ce que COGS envoie (faux COGS 5.9) -----
  const neutre = await ctx.newPage();
  neutre.on('pageerror', (e) => erreurs.push('écran neutre: ' + e.message));
  const fichiersDemandes = [];
  await neutre.route('**/assets/**', (route) => {
    const f = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
    fichiersDemandes.push(f);
    if (f.endsWith('.png')) return route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64') });
    return route.fulfill({ contentType: 'audio/wav', body: fs.readFileSync(path.join(ICI, 'tone440.wav')) });
  });
  await neutre.addInitScript(fauxCogs);
  await neutre.goto('http://127.0.0.1:12099/index.html');
  await neutre.waitForFunction(() => window.__cogs);
  await neutre.evaluate(() => {
    window.__cogs.config({ 'Background colour': '#123456', 'Show timer': true, 'Hint text size': 40 });
    window.__cogs.envoyer({ type: 'media_config_update', globalVolume: 1, files: {} });
    window.__cogs.envoyer({ type: 'image_show', file: 'map.png', fit: 'cover' });
    window.__cogs.envoyer({ type: 'audio_play', playId: '1', file: 'alarm.wav', volume: 0.5 });
    window.__cogs.envoyer({ type: 'text_hints_update', lastSentHint: 'Look under the table' });
    window.__cogs.envoyer({ type: 'adjustable_timer_update', durationMillis: 65000, ticking: false });
  });
  await neutre.waitForTimeout(700);
  const vu = await neutre.evaluate(() => ({
    fond: getComputedStyle(document.body).backgroundColor,
    img: (() => { const i = document.querySelector('#medias img'); return i ? { src: i.src, fit: i.style.objectFit } : null; })(),
    indice: document.getElementById('indice').hidden ? null : document.getElementById('indice').textContent,
    taille: getComputedStyle(document.getElementById('indice')).fontSize,
    minuteur: document.getElementById('minuteur').hidden ? null : document.getElementById('minuteur').textContent,
  }));
  ok(vu.fond === 'rgb(18, 52, 86)', `Couleur de fond réglée dans COGS : ${vu.fond}`);
  ok(vu.img && /\/assets\/map\.png/.test(vu.img.src) && vu.img.fit === 'cover', `Image affichée comme demandé par COGS (${vu.img && vu.img.fit})`);
  ok(fichiersDemandes.includes('alarm.wav'), 'Son joué (fichier demandé à COGS)');
  ok(vu.indice === 'Look under the table' && vu.taille === '40px', `Indice affiché : « ${vu.indice} » (${vu.taille})`);
  ok(vu.minuteur === '01:05', `Minuteur affiché : ${vu.minuteur}`);
  await neutre.screenshot({ path: path.join(ENVOI, 'ecran-neutre.png') });
  await neutre.evaluate(() => {
    window.__cogs.envoyer({ type: 'image_hide' });
    window.__cogs.envoyer({ type: 'audio_stop' });
    window.__cogs.envoyer({ type: 'text_hints_update', lastSentHint: '' });
  });
  await neutre.waitForTimeout(200);
  ok(await neutre.evaluate(() => !document.querySelector('#medias img') && document.getElementById('indice').hidden), 'Image cachée et indice effacé quand COGS le demande');
  // Overlay pendant la voix
  await neutre.evaluate(() => window.__cogs.config({ 'Voice overlay': 'Signal', 'Overlay text': 'Incoming from HQ' }));
  await neutre.waitForFunction(() => window.__talkback.recepteur, null, { timeout: 15000 });
  await neutre.evaluate(() => window.__talkback.recepteur._majEtat({ enCours: 'direct' }));
  await neutre.waitForTimeout(400);
  const ov = await neutre.evaluate(() => { const o = document.querySelector('.tb-ov'); return o && { on: o.classList.contains('tb-on'), texte: o.querySelector('.tb-t').textContent, design: o.dataset.design }; });
  ok(ov && ov.on && ov.texte === 'Incoming from HQ' && ov.design === 'Signal', `Overlay affiché pendant la voix : ${JSON.stringify(ov)}`);
  await neutre.screenshot({ path: path.join(ENVOI, 'overlay-signal.png') });
  await neutre.evaluate(() => window.__talkback.recepteur._majEtat({ enCours: null }));
  await neutre.waitForTimeout(400);
  ok(await neutre.evaluate(() => !document.querySelector('.tb-ov').classList.contains('tb-on')), 'Overlay caché quand la voix s’arrête');
  // Page d'aperçu des designs
  const apercu = await ctx.newPage();
  apercu.on('pageerror', (e) => erreurs.push('aperçu: ' + e.message));
  await apercu.goto('http://localhost:12180/overlays/');
  await apercu.waitForTimeout(2500);
  const designs = [];
  for (const f of apercu.frames().slice(1)) designs.push(await f.evaluate(() => document.querySelector('.tb-ov.tb-on')?.className));
  ok(designs.filter(Boolean).length === 4, `Page d’aperçu : ${designs.length} designs affichés`);
  await apercu.screenshot({ path: path.join(ENVOI, 'overlays.png'), fullPage: true });
  await regie.click('[data-onglet="parler"]');
  await regie.waitForSelector('.cible[data-cle="r:Media Master 127.0.0.1"]', { timeout: 15000 });
  ok(true, 'L’écran prêt à l’emploi apparaît aussi dans la régie (voix Talkback)');

  ok(!erreurs.length, `Aucune erreur JavaScript (${erreurs.join(' / ') || 'rien'})`);
} catch (e) {
  ok(false, 'Test interrompu : ' + e.message);
} finally {
  await navigateur.close();
  relais.kill();
  serveurEcran.kill();
  serveurNeutre.kill();
  serveurCompile.kill();
  serveurSource.kill();
}
process.exit(resultats.some((r) => r.startsWith('ÉCHEC')) ? 1 : 0);
