// Tests du convertisseur d'écrans, sur des copies des écrans d'exemple dans un dossier temporaire.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyser, comparerVersions } from '../relay/ecrans/analyse.js';
import { lireManifeste, fusionner } from '../relay/ecrans/manifeste.js';
import { convertir, mettreAJour, annuler, ajouterAttache } from '../relay/ecrans/convertir.js';
import { sauvegarder, listerSauvegardes, dossierSauvegardes } from '../relay/ecrans/sauvegarde.js';
import { versionDuKit } from '../relay/ecrans/analyse.js';

const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXEMPLES = path.join(RACINE, 'tests/fixtures/ecrans');
const NEUTRE = path.join(RACINE, 'cogs/client_content/talkback-receiver');
const O = { kit: path.join(NEUTRE, 'talkback.js'), sdk: path.join(NEUTRE, 'cogs-client.js'), versionKit: versionDuKit(path.join(NEUTRE, 'talkback.js')), port: 12180 };

let projet;
beforeEach(() => {
  // un faux projet : <tmp>/Jeu/client_content/<écrans>
  projet = fs.mkdtempSync(path.join(os.tmpdir(), 'talkback-ecrans-'));
  fs.cpSync(EXEMPLES, path.join(projet, 'Jeu', 'client_content'), { recursive: true });
});
const ecran = (n) => path.join(projet, 'Jeu', 'client_content', n);

// Empreinte de tout un dossier : noms et contenus.
function empreinte(dossier) {
  const out = {};
  (function p(d, rel) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) p(path.join(d, e.name), rel + e.name + '/');
      else out[rel + e.name] = fs.readFileSync(path.join(d, e.name), 'utf8');
    }
  })(dossier, '');
  return out;
}

test('analyse : chaque cas est reconnu', () => {
  const s = (n) => analyser(ecran(n), { versionKit: O.versionKit }).statut;
  assert.equal(s('simple'), 'convertible');
  assert.equal(s('simple-volume'), 'convertible');
  assert.equal(s('js-manifeste'), 'convertible');
  assert.equal(s('compile-cra'), 'compile');
  assert.equal(s('pas-cogs'), 'pas-cogs');
  assert.equal(s('deja-pret'), 'maj', 'kit 0.1.0 plus ancien que celui du relais');
  assert.equal(s('nexiste-pas'), 'absent');
  const a = analyser(ecran('js-manifeste'), { versionKit: O.versionKit });
  assert.deepEqual([a.attache.fichier, a.attache.variable], ['app.js', 'connection']);
  assert.equal(a.manifeste, 'js');
  assert.ok(comparerVersions('1.1.0', '1.0.9') > 0 && comparerVersions('1.1.0', '1.1.0') === 0);
});

test('analyse : le vrai écran Talkback du projet est « prêt »', () => {
  assert.equal(analyser(NEUTRE, { versionKit: O.versionKit }).statut, 'pret');
});

test('manifeste .js : lu sans exécuter autre chose, fusion sans rien perdre', () => {
  const m = lireManifeste(ecran('js-manifeste'));
  assert.equal(m.type, 'js');
  assert.equal(m.contenu.name, 'Screen with JS manifest');
  assert.ok(m.commentaires);
  const { contenu, ajoutes } = fusionner(m.contenu, 12345);
  assert.deepEqual(contenu.events.fromCogs.map((e) => e.name), ['wrong', 'Cut voice']);
  assert.deepEqual(contenu.state.map((e) => e.name), ['Progress', 'Relay connected', 'Voice playing']);
  assert.equal(contenu.config.find((c) => c.name === 'Relay port').value.default, 12345);
  assert.deepEqual(contenu.media, { audio: true, video: true, images: true });
  assert.ok(ajoutes.length >= 7);
  // Un manifeste .js qui essaie d'accéder au système échoue proprement
  fs.writeFileSync(path.join(ecran('js-manifeste'), 'cogs-plugin-manifest.js'), "require('fs').rmSync('/tmp/x'); module.exports = {}");
  assert.throws(() => lireManifeste(ecran('js-manifeste')), { code: 'manifeste-illisible' });
});

test('conversion d’un écran simple : sauvegarde, kit, attache, manifeste, puis Annuler à l’identique', () => {
  const avant = empreinte(ecran('simple'));
  const r = convertir(ecran('simple'), O);
  assert.equal(r.ecran.statut, 'pret');
  assert.ok(r.sauvegarde.startsWith(path.join(projet, 'Jeu', 'talkback-backups')), 'sauvegarde hors de client_content : ' + r.sauvegarde);
  assert.ok(path.basename(r.sauvegarde).startsWith('simple-backup-'));
  const html = fs.readFileSync(path.join(ecran('simple'), 'index.html'), 'utf8');
  assert.match(html, /cogs-client\.js"><\/script>\n {4}<script src="talkback\.js"><\/script>/);
  assert.match(html, /const cogs = new COGS\.CogsConnection\(manifest\);\n {6}window\.TalkbackReceiver && window\.TalkbackReceiver\.attach\(cogs\);/);
  assert.ok(fs.existsSync(path.join(ecran('simple'), 'talkback.js')));
  const m = JSON.parse(fs.readFileSync(path.join(ecran('simple'), 'cogs-plugin-manifest.json'), 'utf8'));
  assert.deepEqual(m.config.map((c) => c.name), ['Difficulty', 'Talkback name', 'Relay port', 'Relay address', 'Volume', 'Voice overlay', 'Overlay text']);
  assert.equal(m.config.find((c) => c.name === 'Voice overlay').value.default, 'None');
  assert.deepEqual(m.state.map((c) => c.name), ['Solved', 'Relay connected', 'Voice playing']);
  assert.deepEqual(m.events.toCogs.map((c) => c.name), ['Voice received']);
  // la sauvegarde est identique à l'original (plus le marqueur)
  const s = empreinte(r.sauvegarde);
  delete s['.talkback-backup.json'];
  assert.deepEqual(s, avant);
  // Annuler
  const u = annuler(ecran('simple'), O);
  assert.deepEqual(empreinte(ecran('simple')), avant, 'Annuler redonne exactement les fichiers d’origine');
  assert.equal(u.ecran.statut, 'convertible');
  assert.ok(fs.existsSync(u.misDeCote), 'la version convertie est gardée de côté, rien n’est supprimé');
});

test('conversion : « Volume » existant gardé tel quel, avec un avertissement', () => {
  const r = convertir(ecran('simple-volume'), O);
  const m = JSON.parse(fs.readFileSync(path.join(ecran('simple-volume'), 'cogs-plugin-manifest.json'), 'utf8'));
  assert.equal(m.config.filter((c) => c.name === 'Volume').length, 1);
  assert.equal(m.config.find((c) => c.name === 'Volume').value.default, 80);
  assert.ok(r.avertissements.includes('volume-existant'));
});

test('conversion : manifeste .js et connexion dans un fichier à part', () => {
  const r = convertir(ecran('js-manifeste'), O);
  assert.match(fs.readFileSync(path.join(ecran('js-manifeste'), 'app.js'), 'utf8'), /connection = new COGS\.CogsConnection\(window\.manifest \|\| \{\}\);\n {2}window\.TalkbackReceiver && window\.TalkbackReceiver\.attach\(connection\);/);
  assert.match(fs.readFileSync(path.join(ecran('js-manifeste'), 'index.html'), 'utf8'), /<script src="talkback\.js"><\/script>/);
  const m = lireManifeste(ecran('js-manifeste'));
  assert.equal(m.type, 'js');
  assert.ok(m.contenu.state.some((s) => s.name === 'Voice playing'));
  assert.deepEqual(m.contenu.media, { audio: true, video: true, images: true });
  assert.ok(r.avertissements.includes('commentaires-perdus'));
});

test('mise à jour du kit : seul talkback.js change', () => {
  const avant = empreinte(ecran('deja-pret'));
  const r = mettreAJour(ecran('deja-pret'), O);
  const apres = empreinte(ecran('deja-pret'));
  assert.equal(r.ecran.statut, 'pret');
  for (const f of Object.keys(avant)) if (f !== 'talkback.js') assert.equal(apres[f], avant[f], f);
  assert.notEqual(apres['talkback.js'], avant['talkback.js']);
  assert.throws(() => convertir(ecran('deja-pret'), O), { code: 'deja-pret' }, 'déjà à jour : convertir refuse proprement');
});

test('refus : rien ne change quand on ne sait pas faire', () => {
  for (const n of ['compile-cra', 'pas-cogs']) {
    const avant = empreinte(ecran(n));
    assert.throws(() => convertir(ecran(n), O), { code: n === 'compile-cra' ? 'compile' : 'pas-cogs' });
    assert.deepEqual(empreinte(ecran(n)), avant);
  }
  // deux connexions : on ne devine pas, on montre la ligne à ajouter
  const html = path.join(ecran('simple'), 'index.html');
  fs.writeFileSync(html, fs.readFileSync(html, 'utf8').replace('cogs.addEventListener', 'const autre = new COGS.CogsConnection(manifest);\n      cogs.addEventListener'));
  const avant = empreinte(ecran('simple'));
  assert.throws(() => convertir(ecran('simple'), O), (e) => e.code === 'attache-introuvable' && e.manuel.lignes.length === 2);
  assert.deepEqual(empreinte(ecran('simple')), avant);
  assert.equal(listerSauvegardes(ecran('simple')).length, 0, 'aucune sauvegarde inutile');
});

test('sauvegardes : deux le même jour ont des noms différents, hors projet elles vont à côté', () => {
  const a = sauvegarder(ecran('simple'), 'test');
  const b = sauvegarder(ecran('simple'), 'test');
  assert.notEqual(a, b);
  assert.equal(listerSauvegardes(ecran('simple')).length, 2);
  const hors = path.join(projet, 'ailleurs');
  fs.cpSync(ecran('simple'), hors, { recursive: true });
  assert.equal(dossierSauvegardes(hors), projet);
});

test('attache : parenthèses et chaînes dans l’appel', () => {
  const t = "const c = new CogsConnection({ name: 'a)b', x: f(1) }, 2)\nnext();";
  assert.equal(ajouterAttache(t, 'c'), "const c = new CogsConnection({ name: 'a)b', x: f(1) }, 2)\nwindow.TalkbackReceiver && window.TalkbackReceiver.attach(c); // COGS Talkback\nnext();");
});

// ---------- écrans compilés ----------
import { convertirSansSources } from '../relay/ecrans/convertir.js';
import { analyserSource, convertirDepuisSources, environnement } from '../relay/ecrans/source.js';

test('sans les sources : Talkback placé en tête de page, avant l’appli, puis Annuler à l’identique', () => {
  const avant = empreinte(ecran('compile-cra'));
  const r = convertirSansSources(ecran('compile-cra'), { ...O, overlay: 'Badge' });
  assert.equal(r.ecran.statut, 'pret');
  assert.equal(r.ecran.mode, 'auto');
  const html = fs.readFileSync(path.join(ecran('compile-cra'), 'index.html'), 'utf8');
  assert.ok(html.startsWith('<!doctype html><html lang="en"><head><meta charset="utf-8"/><script src="talkback.js"></script><script>window.TalkbackReceiver && window.TalkbackReceiver.autoAttach();</script><title>'), html.slice(0, 220));
  assert.ok(html.indexOf('autoAttach') < html.indexOf('static/js/main'), 'le kit passe avant le code de l’appli');
  const m = lireManifeste(ecran('compile-cra'));
  assert.equal(m.contenu.config.find((c) => c.name === 'Voice overlay').value.default, 'Badge');
  assert.ok(r.avertissements.includes('reconvertir-apres-compilation'));
  annuler(ecran('compile-cra'), O);
  assert.deepEqual(empreinte(ecran('compile-cra')), avant);
});

test('sans les sources : marche aussi pour une page où la ligne d’attache est ambiguë', () => {
  const html = path.join(ecran('simple'), 'index.html');
  fs.writeFileSync(html, fs.readFileSync(html, 'utf8').replace('cogs.addEventListener', 'const b = new COGS.CogsConnection(manifest);\n      cogs.addEventListener'));
  assert.equal(analyser(ecran('simple'), { versionKit: O.versionKit }).statut, 'manuel');
  assert.equal(convertirSansSources(ecran('simple'), O).ecran.statut, 'pret');
});

function copieSource() {
  const src = path.join(projet, 'sources', 'appli');
  fs.cpSync(path.join(EXEMPLES, '..', 'sources', 'appli'), src, { recursive: true });
  return src;
}

test('sources : analyse (outil, commande, page, manifeste) et ce qui manque', () => {
  const src = copieSource();
  const a = analyserSource(src);
  assert.equal(a.pret, true, JSON.stringify(a.manque));
  assert.equal(a.commande, 'npm run build');
  assert.equal(a.page, path.join(src, 'public', 'index.html'));
  assert.deepEqual(a.manifestes, [path.join(src, 'public', 'cogs-plugin-manifest.js')]);
  const sansOutils = analyserSource(src, { env: { PATH: path.join(projet, 'vide') } });
  assert.equal(sansOutils.pret, false);
  assert.equal(sansOutils.manque[0].code, 'sans-node');
  assert.match(sansOutils.manque[0].commande, /nodejs\.org/);
  const pkg = path.join(src, 'package.json');
  fs.writeFileSync(pkg, JSON.stringify({ name: 'x', dependencies: { react: '18' }, scripts: { build: 'node build.js' } }));
  const sansDeps = analyserSource(src);
  assert.ok(sansDeps.manque.some((m) => m.code === 'sans-dependances' && m.commande.endsWith('npm install')));
  assert.equal(analyserSource(path.join(projet, 'Jeu')).manque[0].code, 'sans-package');
});

test('sources : Talkback ajouté aux sources, compilation, écran remplacé (avec sauvegardes)', async () => {
  const src = copieSource();
  const r = await convertirDepuisSources(ecran('compile-cra'), src, { ...O, overlay: 'Signal' }, { env: environnement() });
  assert.equal(r.ecran.statut, 'pret');
  assert.equal(r.ecran.mode, 'auto');
  assert.match(fs.readFileSync(path.join(src, 'public', 'index.html'), 'utf8'), /<script src="\.\/talkback\.js"><\/script>/);
  assert.ok(fs.existsSync(path.join(src, 'public', 'talkback.js')));
  assert.equal(lireManifeste(path.join(src, 'public')).contenu.config.find((c) => c.name === 'Voice overlay').value.default, 'Signal');
  const page = fs.readFileSync(path.join(ecran('compile-cra'), 'index.html'), 'utf8');
  assert.match(page, /<script src="\.\/talkback\.js"><\/script>/);
  assert.ok(page.indexOf('autoAttach') < page.indexOf('static/js/main.'));
  assert.ok(lireManifeste(ecran('compile-cra')).contenu.state.some((s) => s.name === 'Voice playing'));
  assert.ok(fs.existsSync(path.join(r.copieSources, 'public', 'index.html')), 'copie des sources modifiées');
  assert.ok(r.sauvegarde.includes('compile-cra-backup-'));
  assert.match(r.journal, /Compiled successfully/);
});

test('sources : compilation ratée, rien ne change (ni les sources, ni l’écran)', async () => {
  const src = copieSource();
  fs.writeFileSync(path.join(src, 'ECHOUER'), '1');
  const avantSrc = empreinte(src);
  const avantEcran = empreinte(ecran('compile-cra'));
  await assert.rejects(convertirDepuisSources(ecran('compile-cra'), src, O, { env: environnement() }), (e) => e.code === 'compilation-echouee' && /failed on purpose/.test(e.journal));
  assert.deepEqual(empreinte(src), avantSrc);
  assert.deepEqual(empreinte(ecran('compile-cra')), avantEcran);
  await assert.rejects(convertirDepuisSources(ecran('compile-cra'), src, O, { env: { PATH: path.join(projet, 'vide') } }), (e) => e.code === 'source-pas-prete' && e.manque[0].code === 'sans-node');
});
