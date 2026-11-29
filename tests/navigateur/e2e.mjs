// Test de bout en bout : vrai Chrome, faux micro (son à 440 Hz), relais réel,
// écran COGS servi depuis une autre origine (comme dans COGS).
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ICI = path.dirname(new URL(import.meta.url).pathname);
// Usage : node tests/navigateur/e2e.mjs [dossier des captures]  (Google Chrome requis)
const PROJET = path.resolve(ICI, '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'talkback-e2e-'));
const ENVOI = process.argv[2] || tmp;
fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ groupes: { 'Tout l’étage': ['Salle Labo', 'Salle Coffre'] } }));

// Faux projet COGS « ouvert » : Lab Room (sera simulé) et Vault Room (éteint), tous deux avec Talkback.
const projet = path.join(tmp, 'Jeu', 'Jeu.cogs');
for (const d of ['labo', 'coffre']) {
  fs.mkdirSync(path.join(tmp, 'Jeu', 'client_content', d), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'Jeu', 'client_content', d, 'talkback.js'), '//');
}
const mm = (nom, serial, dir) => [nom, { type: 'media_master', assignment: { type: 'remote', serial }, content: { type: 'custom', directoryName: dir, config: {} } }];
fs.writeFileSync(projet, JSON.stringify({ clients: [mm('Lab Room', 'S1', 'labo'), mm('Vault Room', 'S2', 'coffre')] }));
fs.writeFileSync(path.join(tmp, 'preferences.json'), JSON.stringify({ autoLoadProjectFile: projet }));

const relais = spawn(process.execPath, [path.join(PROJET, 'relay/server.js')], {
  env: { ...process.env, PORT: '12180', TALKBACK_CONFIG: path.join(tmp, 'config.json'), TALKBACK_ENREGISTREMENTS: path.join(tmp, 'enr'), TALKBACK_COGS_PREFERENCES: path.join(tmp, 'preferences.json'), TALKBACK_RENOMMAGES: path.join(tmp, 'noms.json'), TALKBACK_REGLAGES: path.join(tmp, 'reglages.json') },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((ok) => relais.stdout.on('data', (d) => String(d).includes('ready') && ok()));
const statique = spawn('python3', ['-m', 'http.server', '12099', '--bind', '127.0.0.1', '-d', path.join(PROJET, 'cogs/client_content/talkback-receiver')], { stdio: 'ignore' });
// « écran existant » : un contenu custom quelconque qui ajoute seulement talkback.js
const existant = path.join(tmp, 'ecran-existant');
fs.cpSync(path.join(ICI, 'ecran-existant'), existant, { recursive: true });
for (const f of ['cogs-client.js', 'talkback.js']) fs.copyFileSync(path.join(PROJET, 'cogs/client_content/talkback-receiver', f), path.join(existant, f));
const statique2 = spawn('python3', ['-m', 'http.server', '12097', '--bind', '127.0.0.1', '-d', existant], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 800));

const resultats = [];
const ok = (cond, texte) => {
  resultats.push(`${cond ? 'OK  ' : 'ÉCHEC'} ${texte}`);
  console.log(resultats.at(-1));
};

const navigateur = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.join(ICI, 'tone440.wav')}`, '--autoplay-policy=no-user-gesture-required'],
});

try {
  // ----- écran récepteur (contenu custom COGS), autre origine que le relais -----
  const ctxR = await navigateur.newContext({ locale: 'fr-FR' });
  const recep = await ctxR.newPage();
  const erreursR = [];
  recep.on('pageerror', (e) => erreursR.push(e.message));
  await recep.addInitScript(() => {
    window.__recu = { morceaux: 0, echantillons: [], arrivees: [], lus: 0 };
    const WS = window.WebSocket;
    window.WebSocket = class extends WS {
      constructor(...a) {
        super(...a);
        this.addEventListener('message', (ev) => {
          if (typeof ev.data !== 'string') {
            const pcm = new Int16Array(ev.data);
            window.__recu.morceaux++;
            window.__recu.arrivees.push(performance.timeOrigin + performance.now());
            if (window.__recu.echantillons.length < 48000) window.__recu.echantillons.push(...pcm);
          }
        });
      }
    };
  });
  const lectures = [];
  recep.on('response', (r) => r.url().includes('/enregistrements/') && lectures.push(r.status()));
  // le vrai Media Master donne un local_id ; ici on teste le repli du nom
  await recep.goto('http://127.0.0.1:12099/index.html?name=Salle%20Labo&lang=fr');
  await recep.waitForFunction(() => document.getElementById('text').textContent.includes('Talkback prêt'), null, { timeout: 15000 });
  ok(true, `Écran salle : « ${await recep.textContent('#text')} » (chargé depuis une autre origine, comme dans COGS)`);
  const etatAudio = await recep.evaluate(() => document.getElementById('dot').className);
  ok(etatAudio.includes('ok'), 'Écran salle : son actif sans clic (comme sur un Media Master)');

  // second récepteur : page de test du relais
  const recep2 = await ctxR.newPage();
  await recep2.goto('http://localhost:12180/recepteur/?nom=Salle%20Coffre&lang=fr');
  await recep2.waitForFunction(() => document.getElementById('t-relais').textContent.includes('connecté'));

  // ----- régie -----
  const ctxG = await navigateur.newContext({ locale: 'fr-FR', viewport: { width: 1100, height: 900 } });
  const regie = await ctxG.newPage();
  const erreursG = [];
  regie.on('pageerror', (e) => erreursG.push(e.message));
  await regie.addInitScript(() => {
    window.__envois = [];
    const envoyer = WebSocket.prototype.send;
    WebSocket.prototype.send = function (d) {
      if (d instanceof ArrayBuffer) window.__envois.push(performance.timeOrigin + performance.now());
      return envoyer.call(this, d);
    };
  });
  await regie.goto('http://localhost:12180/regie/?lang=fr');
  await regie.waitForTimeout(800);
  if (await regie.$eval('#autoriser', (b) => !b.disabled)) await regie.click('#autoriser');
  else ok(true, 'Micro déjà autorisé : ouvert automatiquement au chargement');
  await regie.waitForFunction(() => document.getElementById('autoriser').textContent === 'Micro actif', null, { timeout: 10000 });
  const micros = await regie.$$eval('#choix-micro option', (o) => o.map((x) => x.textContent));
  ok(micros.length > 0, `Liste des micros : ${micros.join(', ')}`);
  await regie.waitForSelector('.cible[data-cle="r:Salle Labo"]');
  await regie.waitForSelector('.cible[data-cle="r:Salle Coffre"]');
  const titres = await regie.$$eval('.cible:not(.hors-ligne) .titre', (t) => t.map((x) => x.textContent));
  ok(titres.length === 4, `Boutons « Parler à » : ${titres.join(' | ')}`);
  await regie.waitForTimeout(500);
  const niveau = await regie.$eval('#niveau', (n) => n.style.width);
  ok(parseInt(niveau) > 10, `Vumètre réagit au micro (${niveau})`);

  // ----- direct : 1,5 s de parole vers Salle Labo seulement -----
  const bouton = await regie.$('.cible[data-cle="r:Salle Labo"]');
  const box = await bouton.boundingBox();
  await regie.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await regie.mouse.down();
  await recep.waitForFunction(() => document.getElementById('text').textContent.includes('voix en cours'), null, { timeout: 3000 });
  ok(true, 'Écran salle passe en « voix en cours » pendant l’appui');
  await regie.waitForTimeout(1500);
  const enParole = await regie.$eval('.cible[data-cle="r:Salle Labo"]', (b) => b.classList.contains('parle'));
  ok(enParole, 'Le bouton reste actif pendant tout l’appui (pas coupé par les mises à jour)');
  await regie.screenshot({ path: path.join(ENVOI, 'regie-en-train-de-parler.png') });
  await regie.mouse.up();
  await regie.waitForTimeout(400);

  const recu = await recep.evaluate(() => ({ morceaux: window.__recu.morceaux, ech: window.__recu.echantillons, arrivees: window.__recu.arrivees }));
  const envois = await regie.evaluate(() => window.__envois);
  ok(recu.morceaux >= 36 && recu.morceaux <= 50, `Direct : ${recu.morceaux} morceaux de 40 ms reçus pour ~1,5 s d’appui (+ 160 ms d’avant-appui)`);
  // fréquence du son reçu par passages à zéro (le faux micro joue 440 Hz)
  let passages = 0;
  const e = recu.ech.slice(2000);
  for (let i = 1; i < e.length; i++) if (e[i - 1] < 0 && e[i] >= 0) passages++;
  const freq = passages / (e.length / 24000);
  const crete = e.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  ok(Math.abs(freq - 440) < 15, `Le son reçu est bien le 440 Hz du micro (mesuré : ${freq.toFixed(1)} Hz, crête ${crete})`);
  const n = Math.min(envois.length, recu.arrivees.length);
  const transits = [];
  for (let i = 0; i < n; i++) transits.push(recu.arrivees[recu.arrivees.length - n + i] - envois[envois.length - n + i]);
  transits.sort((a, b) => a - b);
  ok(true, `Temps de transit régie, relais, écran (médiane) : ${transits[Math.floor(n / 2)].toFixed(1)} ms en local`);
  const recu2 = await recep2.evaluate(() => document.getElementById('t-son').textContent);
  ok(!recu2.includes('parle'), 'Salle Coffre n’a rien entendu (pas visée)');

  // ----- message enregistré vers le groupe -----
  await regie.click('input[value=enregistre] + span');
  const bg = await (await regie.$('.cible.groupe')).boundingBox();
  await regie.mouse.move(bg.x + bg.width / 2, bg.y + bg.height / 2);
  await regie.mouse.down();
  await regie.waitForTimeout(1000);
  const avantLecture = lectures.length;
  await regie.mouse.up();
  await recep.waitForFunction(() => document.getElementById('text').textContent.includes('voix en cours'), null, { timeout: 5000 });
  await recep2.waitForFunction(() => document.getElementById('t-son').textContent.includes('message'), null, { timeout: 5000 });
  ok(lectures.slice(avantLecture).includes(200), 'Message enregistré : l’écran COGS télécharge le WAV depuis le relais (CORS ok)');
  ok(true, 'Message enregistré : les 2 salles du groupe le jouent');
  await regie.waitForSelector('#enregistrements audio');
  const nbEnr = await regie.$$eval('#enregistrements li', (l) => l.length);
  ok(nbEnr === 2, `Liste « Derniers messages » : ${nbEnr} entrées (le direct est aussi gardé)`);
  const fichiers = fs.readdirSync(path.join(tmp, 'enr'));
  ok(fichiers.length === 2, `Fichiers WAV sur le disque : ${fichiers.join(', ')}`);
  await regie.waitForTimeout(1200);
  await regie.screenshot({ path: path.join(ENVOI, 'regie-apres-messages.png'), fullPage: true });
  await recep2.screenshot({ path: path.join(ENVOI, 'recepteur-test.png') });

  // ----- kit talkback.js dans un écran custom existant (manifeste sans rien de Talkback) -----
  const ecran = await ctxR.newPage();
  ecran.on('pageerror', (e) => erreursR.push(e.message));
  await ecran.goto('http://127.0.0.1:12097/index.html?name=Existing%20Screen');
  await regie.waitForSelector('.cible[data-cle="r:Existing Screen"]', { timeout: 15000 });
  ok(true, 'Écran existant + talkback.js : la régie le voit (« Existing Screen »)');
  await regie.click('input[value=direct] + span');
  const be = await (await regie.$('.cible[data-cle="r:Existing Screen"]')).boundingBox();
  await regie.mouse.move(be.x + be.width / 2, be.y + be.height / 2);
  await regie.mouse.down();
  await ecran.waitForFunction(() => window.talkback.state && window.talkback.state.playing === 'live', null, { timeout: 3000 });
  await regie.waitForTimeout(800);
  const srcExistant = await ecran.evaluate(() => window.talkback.engine.sources.size);
  await regie.mouse.up();
  ok(srcExistant > 0, `Écran existant : joue la voix en direct (${srcExistant} morceaux programmés), son contenu reste affiché`);
  ok((await ecran.textContent('h1')) === 'My existing escape room screen', 'Écran existant : sa page n’est pas modifiée');

  // ----- vrais noms COGS, salle éteinte, renommer depuis la régie -----
  const ecranPi = await ctxR.newPage();
  ecranPi.on('pageerror', (e) => erreursR.push(e.message));
  await ecranPi.goto('http://127.0.0.1:12099/index.html?serial=S1');
  await regie.waitForSelector('.cible[data-cle="r:Lab Room"]', { timeout: 15000 });
  ok(true, 'Écran avec ?serial=S1 : la régie affiche son nom COGS « Lab Room »');
  await ecranPi.waitForFunction(() => document.getElementById('text').textContent.includes('Lab Room'), null, { timeout: 5000 });
  ok(true, `L’écran affiche aussi son nom COGS : « ${await ecranPi.textContent('#text')} »`);
  const horsLigne = await regie.$$eval('.cible.hors-ligne .titre', (t) => t.map((x) => x.textContent));
  ok(horsLigne.includes('Vault Room'), `Salle éteinte affichée en grisé : ${horsLigne.join(', ')}`);
  const badge = await regie.textContent('#etat-projet');
  ok(/Jeu/.test(badge), `Projet COGS affiché : « ${badge} »`);
  await regie.click('.tuile:has(.cible[data-cle="r:Lab Room"]) .renommer');
  await regie.waitForSelector('#fenetre-nom[open]');
  const aideNom = await regie.textContent('#nom-cogs');
  await regie.fill('#nom-saisie', 'Laboratoire');
  await regie.click('#nom-ok');
  await regie.waitForSelector('.cible[data-cle="r:Laboratoire"]', { timeout: 5000 });
  const origine = await regie.textContent('.cible[data-cle="r:Laboratoire"] .origine');
  ok(/Lab Room/.test(origine) && /Lab Room/.test(aideNom), `Renommer : « Laboratoire », la carte rappelle « ${origine} »`);
  await ecranPi.waitForFunction(() => document.getElementById('text').textContent.includes('Laboratoire'), null, { timeout: 5000 });
  ok(true, 'L’écran de la salle prend le nouveau nom');
  ok(JSON.parse(fs.readFileSync(path.join(tmp, 'noms.json'), 'utf8'))['serial:S1'] === 'Laboratoire', 'Le nouveau nom est gardé sur le disque');
  await regie.screenshot({ path: path.join(ENVOI, 'regie-noms.png'), fullPage: true });
  // Interrupteur de mode
  await regie.click('label.position.enregistre');
  const m1 = await regie.evaluate(() => ({ mode: document.getElementById('interrupteur-mode').dataset.mode, puce: document.getElementById('puce-mode').textContent, aide: document.getElementById('aide-mode').textContent }));
  await regie.click('label.position.direct');
  const m2 = await regie.evaluate(() => ({ mode: document.getElementById('interrupteur-mode').dataset.mode, puce: document.getElementById('puce-mode').textContent }));
  ok(m1.mode === 'enregistre' && m1.puce === 'MESSAGE' && m2.mode === 'direct' && m2.puce === 'EN DIRECT', `Interrupteur : ${m1.puce} (« ${m1.aide} ») puis ${m2.puce}`);
  // Retour au nom automatique
  await regie.click('.tuile:has(.cible[data-cle="r:Laboratoire"]) .renommer');
  await regie.click('#nom-auto');
  await regie.waitForSelector('.cible[data-cle="r:Lab Room"]', { timeout: 5000 });
  ok(true, 'Bouton « Nom automatique » : retour à « Lab Room »');

  // ----- anglais par défaut, même sur un ordi réglé en français -----
  const ctxEn = await navigateur.newContext({ locale: 'fr-FR', viewport: { width: 1100, height: 900 } });
  const recepEn = await ctxEn.newPage();
  recepEn.on('pageerror', (e) => erreursR.push(e.message));
  await recepEn.goto('http://127.0.0.1:12099/index.html?name=Room%20EN');
  await recepEn.waitForFunction(() => document.getElementById('text').textContent.includes('Talkback ready'), null, { timeout: 15000 });
  ok(true, `Écran salle en anglais : « ${await recepEn.textContent('#text')} »`);
  const regieEn = await ctxEn.newPage();
  regieEn.on('pageerror', (e) => erreursG.push(e.message));
  await regieEn.goto('http://localhost:12180/regie/');
  await regieEn.waitForSelector('.cible[data-cle="r:Room EN"]');
  const en = await regieEn.evaluate(() => ({
    titre: document.title,
    h2: [...document.querySelectorAll('h2')].map((h) => h.textContent).join(' | '),
    tous: document.querySelector('.cible.tous .titre').textContent,
    detail: document.querySelector('.cible.tous .detail').textContent,
    relais: document.getElementById('etat-relais').textContent,
    renvoyer: document.querySelector('#enregistrements button')?.textContent,
  }));
  ok(en.titre === 'Talkback, control room' && en.tous === 'Everyone' && en.relais === 'Relay connected' && en.renvoyer === 'Send again' && /receiver\(s\) connected/.test(en.detail),
    `Régie en anglais : ${en.h2} / ${en.tous} (${en.detail}) / ${en.relais} / ${en.renvoyer}`);
  await regieEn.screenshot({ path: path.join(ENVOI, 'regie-en-anglais.png'), fullPage: true });
  await regieEn.click('[data-langue=fr]');
  const fr = await regieEn.evaluate(() => ({ h2: document.querySelector('h2').textContent, tous: document.querySelector('.cible.tous .titre').textContent, lang: document.documentElement.lang }));
  ok(fr.h2 === 'Micro' && fr.tous === 'Tous' && fr.lang === 'fr', `Bouton FR : la régie repasse en français (${fr.h2}, ${fr.tous})`);
  await regieEn.reload();
  await regieEn.waitForSelector('.cible.tous');
  ok((await regieEn.textContent('.cible.tous .titre')) === 'Tous', 'Le choix de langue est gardé après rechargement');

  ok(!erreursR.length && !erreursG.length, `Aucune erreur JavaScript (${[...erreursR, ...erreursG].join(' / ') || 'rien'})`);
} catch (e) {
  ok(false, 'Test interrompu : ' + e.message);
} finally {
  await navigateur.close();
  relais.kill();
  statique.kill();
  statique2.kill();
}
process.exit(resultats.some((r) => r.startsWith('ÉCHEC')) ? 1 : 0);
