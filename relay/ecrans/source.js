// Écrans compilés, à partir de leurs sources : on ajoute Talkback aux sources (kit dans public/,
// deux balises dans la page), on relance la compilation du projet, et on remplace l'écran par le résultat.
// Talkback reste ainsi dans les sources : les prochaines compilations le garderont.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { analyser } from './analyse.js';
import { lireManifeste, trouverManifeste, fusionner, ecrireManifeste } from './manifeste.js';
import { sauvegarder, restaurer } from './sauvegarde.js';
import { Refus } from './convertir.js';

const WINDOWS = process.platform === 'win32';
const DUREE_MAX_MS = 10 * 60 * 1000;

// Le relais lancé depuis le Finder n'a pas toujours le PATH du Terminal : on ajoute les endroits habituels.
export function environnement(base = process.env) {
  const extra = WINDOWS ? [] : ['/usr/local/bin', '/opt/homebrew/bin', path.join(os.homedir(), '.volta/bin'), path.join(os.homedir(), '.local/bin')];
  extra.unshift(path.dirname(process.execPath));
  const sep = WINDOWS ? ';' : ':';
  return { ...base, PATH: [base.PATH || base.Path || '', ...extra].filter(Boolean).join(sep) };
}

function disponible(outil, env) {
  const r = spawnSync(outil, ['--version'], { env, shell: WINDOWS, encoding: 'utf8', timeout: 20000 });
  return r.status === 0 ? r.stdout.trim() : null;
}

function lireJson(f) {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

/** Ce qu'il faut savoir avant de compiler : outil, commande, page à modifier, dossier de sortie, ce qui manque. */
export function analyserSource(source, { env = environnement() } = {}) {
  const r = { chemin: path.resolve(source), gestionnaire: 'npm', commande: null, type: null, page: null, dossierPublic: null, sortie: null, manifestes: [], manque: [], pret: false, dejaTalkback: false };
  const pkg = lireJson(path.join(source, 'package.json'));
  if (!pkg) {
    r.manque.push({ code: 'sans-package', texte: 'No package.json in this folder: it is not the source of a compiled screen.' });
    return r;
  }
  if (fs.existsSync(path.join(source, 'yarn.lock'))) r.gestionnaire = 'yarn';
  else if (fs.existsSync(path.join(source, 'pnpm-lock.yaml'))) r.gestionnaire = 'pnpm';
  r.commande = `${r.gestionnaire} run build`;
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  r.type = deps['react-scripts'] ? 'cra' : deps.vite ? 'vite' : 'autre';
  if (!pkg.scripts || !pkg.scripts.build) r.manque.push({ code: 'sans-build', texte: 'package.json has no "build" script: Talkback does not know how to rebuild this screen.' });

  // Page à modifier : CRA public/index.html, Vite index.html à la racine.
  if (fs.existsSync(path.join(source, 'public', 'index.html'))) r.page = path.join(source, 'public', 'index.html');
  else if (fs.existsSync(path.join(source, 'index.html'))) r.page = path.join(source, 'index.html');
  else r.manque.push({ code: 'sans-page', texte: 'No index.html found in public/ or at the root of the source.' });
  r.dossierPublic = path.join(source, 'public');
  if (r.page) r.dejaTalkback = /talkback\.js/.test(fs.readFileSync(r.page, 'utf8'));

  for (const d of [path.join(source, 'public'), source, path.join(source, 'src')]) {
    const m = trouverManifeste(d);
    if (m) r.manifestes.push(m.chemin);
  }

  const outil = disponible(r.gestionnaire, env);
  if (!disponible('node', env)) r.manque.push({ code: 'sans-node', texte: 'Node.js is not installed on this computer.', commande: 'Install Node.js 20 or newer from https://nodejs.org, then try again.' });
  else if (!outil) r.manque.push({ code: 'sans-outil', texte: `${r.gestionnaire} is not installed on this computer.`, commande: r.gestionnaire === 'npm' ? 'Install Node.js from https://nodejs.org (npm comes with it).' : `npm install -g ${r.gestionnaire}` });
  if (Object.keys(deps).length && !fs.existsSync(path.join(source, 'node_modules'))) {
    r.manque.push({ code: 'sans-dependances', texte: 'The dependencies of this source are not installed.', commande: `cd "${r.chemin}" && ${r.gestionnaire} install` });
  }
  r.pret = r.manque.length === 0;
  return r;
}

function balisesSource(type) {
  const src = type === 'cra' ? '%PUBLIC_URL%/talkback.js' : './talkback.js';
  return `<script src="${src}"></script><script>window.TalkbackReceiver && window.TalkbackReceiver.autoAttach();</script>`;
}

function ajouterDansHead(html, balises) {
  const tete = /<head\b[^>]*>/i.exec(html);
  if (!tete) return null;
  let pos = tete.index + tete[0].length;
  const charset = /^\s*<meta\s+charset[^>]*>/i.exec(html.slice(pos));
  if (charset) pos += charset[0].length;
  return html.slice(0, pos) + '\n    ' + balises + html.slice(pos);
}

function compiler(src, env) {
  return new Promise((ok) => {
    const [cmd, ...args] = src.commande.split(' ');
    const p = spawn(cmd, args, { cwd: src.chemin, env: { ...env, CI: 'true', BROWSER: 'none' }, shell: WINDOWS });
    let journal = '';
    const garder = (d) => {
      journal = (journal + d.toString()).slice(-20000);
    };
    p.stdout.on('data', garder);
    p.stderr.on('data', garder);
    const minuterie = setTimeout(() => p.kill(), DUREE_MAX_MS);
    p.on('error', (e) => {
      clearTimeout(minuterie);
      ok({ code: -1, journal: journal + '\n' + e.message });
    });
    p.on('close', (code) => {
      clearTimeout(minuterie);
      ok({ code, journal });
    });
  });
}

/** Dossier produit par la compilation : celui qui contient un index.html le plus récent. */
function trouverSortie(source, avant) {
  const candidats = ['build', 'dist', 'out', 'www']
    .map((d) => path.join(source, d))
    .filter((d) => fs.existsSync(path.join(d, 'index.html')))
    .map((d) => ({ d, t: fs.statSync(path.join(d, 'index.html')).mtimeMs }))
    .filter((x) => x.t >= avant)
    .sort((a, b) => b.t - a.t);
  return candidats[0] ? candidats[0].d : null;
}

/**
 * @param {string} ecran   dossier de l'écran compilé utilisé par COGS
 * @param {string} source  dossier des sources
 */
export async function convertirDepuisSources(ecran, source, o, { env = environnement() } = {}) {
  const a = analyser(ecran, { versionKit: o.versionKit });
  if (a.statut === 'absent' || a.statut === 'pas-cogs') throw new Refus(a.statut, 'This screen folder cannot be used.');
  if (path.resolve(source) === path.resolve(ecran)) throw new Refus('source-egale-ecran', 'Choose the source folder of the app, not the compiled screen itself.');
  const src = analyserSource(source, { env });
  if (!src.pret) throw new Refus('source-pas-prete', 'This source cannot be built on this computer yet. Nothing was changed.', { manque: src.manque });

  // 1. Sources : copie des fichiers qu'on va toucher, puis modifications.
  const aToucher = [src.page, path.join(src.dossierPublic, 'talkback.js'), ...src.manifestes];
  const parent = path.dirname(src.chemin);
  let dossierCopie = path.join(parent, `${path.basename(src.chemin)}-source-backup-${new Date().toISOString().slice(0, 10)}`);
  for (let i = 2; fs.existsSync(dossierCopie); i++) dossierCopie = path.join(parent, `${path.basename(src.chemin)}-source-backup-${new Date().toISOString().slice(0, 10)}-${i}`);
  fs.mkdirSync(dossierCopie, { recursive: true });
  const existaient = [];
  for (const f of aToucher) {
    if (!fs.existsSync(f)) continue;
    const rel = path.relative(src.chemin, f);
    fs.mkdirSync(path.dirname(path.join(dossierCopie, rel)), { recursive: true });
    fs.copyFileSync(f, path.join(dossierCopie, rel));
    existaient.push(f);
  }
  const remettreSources = () => {
    for (const f of aToucher) {
      const copie = path.join(dossierCopie, path.relative(src.chemin, f));
      if (existaient.includes(f)) fs.copyFileSync(copie, f);
      else if (fs.existsSync(f)) fs.rmSync(f); // fichier ajouté par nous
    }
  };
  try {
    fs.mkdirSync(src.dossierPublic, { recursive: true });
    fs.copyFileSync(o.kit, path.join(src.dossierPublic, 'talkback.js'));
    if (!src.dejaTalkback) {
      const html = ajouterDansHead(fs.readFileSync(src.page, 'utf8'), balisesSource(src.type));
      if (!html) throw new Refus('sans-head', 'The source page has no <head> section.');
      fs.writeFileSync(src.page, html);
    }
    for (const f of src.manifestes) {
      const m = lireManifeste(path.dirname(f));
      if (m && m.chemin === f) ecrireManifeste(m, fusionner(m.contenu, o.port, o.overlay).contenu);
    }
  } catch (e) {
    remettreSources();
    throw e instanceof Refus ? e : new Refus('ecriture-impossible', `The source could not be changed (${e.message}). It was put back as it was.`);
  }

  // 2. Compilation, avec l'outil du projet.
  const debut = Date.now() - 2000;
  const c = await compiler(src, env);
  const sortie = c.code === 0 ? trouverSortie(src.chemin, debut) : null;
  if (!sortie || !/talkback\.js/.test(fs.readFileSync(path.join(sortie, 'index.html'), 'utf8'))) {
    remettreSources();
    throw new Refus('compilation-echouee', c.code === 0 ? 'The build finished, but its output folder was not found. Nothing was changed.' : 'The build failed. Nothing was changed.', {
      journal: c.journal.split('\n').slice(-40).join('\n'),
    });
  }

  // 3. L'écran : sauvegarde complète, puis le résultat de la compilation par-dessus.
  const sauvegarde = sauvegarder(ecran, 'rebuild', { source: src.chemin, copieSources: dossierCopie });
  try {
    fs.cpSync(sortie, ecran, { recursive: true, force: true });
    const m = lireManifeste(ecran);
    if (m && !m.contenu.config?.some((x) => x && x.name === 'Talkback name')) ecrireManifeste(m, fusionner(m.contenu, o.port, o.overlay).contenu);
  } catch (e) {
    restaurer(ecran);
    throw new Refus('ecriture-impossible', `The screen could not be replaced (${e.message}). It was put back as it was.`);
  }
  return {
    ecran: analyser(ecran, { versionKit: o.versionKit }),
    sauvegarde,
    copieSources: dossierCopie,
    sortie,
    commande: src.commande,
    journal: c.journal.split('\n').slice(-15).join('\n'),
    avertissements: [],
    rechargement: true,
  };
}
