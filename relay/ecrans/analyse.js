// Analyse d'un dossier de contenu custom : quel cas, et peut-on le convertir tout seul ?
//   pret        Talkback déjà là, à jour
//   maj         Talkback là, mais kit plus ancien que celui du relais
//   convertible page simple : SDK chargé par une balise <script>, connexion COGS trouvée une seule fois
//   manuel      page simple, mais la connexion COGS est introuvable ou en plusieurs endroits
//   compile     application compilée (React, Vite...) : il faut les sources
//   inconnu     manifeste présent, mais page non reconnue
//   pas-cogs    pas de manifeste COGS
//   absent      le dossier n'existe pas
import fs from 'node:fs';
import path from 'node:path';
import { trouverManifeste } from './manifeste.js';

const RE_SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
const RE_SRC = /\bsrc\s*=\s*["']([^"']+)["']/i;
const RE_SDK = /(^|\/)cogs-client(\.min)?\.(js|umd\.js)(\?.*)?$/i;
const RE_COMPILE = /(^|\/)(static\/js\/main\.[0-9a-f]{6,}\.js|assets\/index-[\w-]{6,}\.js|_next\/static\/)/i;
// « x = new COGS.CogsConnection( » ou « x = new CogsConnection( »
const RE_CONNEXION = /(?:\b(?:const|let|var)\s+)?([A-Za-z_$][\w$.]*)\s*=\s*new\s+(?:COGS\.)?CogsConnection\s*\(/g;

export function versionDuKit(fichier) {
  try {
    const m = /TALKBACK_KIT_VERSION\s+([\d.]+)/.exec(fs.readFileSync(fichier, 'utf8').slice(0, 2000));
    return m ? m[1] : '0';
  } catch {
    return null;
  }
}

export function comparerVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

const estLocal = (src) => !/^([a-z]+:)?\/\//i.test(src) && !src.startsWith('data:');

function lireScripts(dossier, html) {
  const scripts = [];
  for (const m of html.matchAll(RE_SCRIPT)) {
    const src = RE_SRC.exec(m[1]);
    scripts.push({ src: src ? src[1] : null, inline: src ? null : m[2], debut: m.index, fin: m.index + m[0].length, balise: m[0] });
  }
  for (const s of scripts) {
    if (s.src && estLocal(s.src)) {
      const f = path.join(dossier, s.src.replace(/^\.?\//, '').replace(/\?.*$/, ''));
      s.fichier = f;
      try {
        s.texte = fs.readFileSync(f, 'utf8');
      } catch {
        s.texte = null;
      }
    }
  }
  return scripts;
}

/** Endroits où la page crée sa connexion COGS (fichier, variable, ligne). */
function trouverConnexions(dossier, indexHtml, html, scripts) {
  const trouves = [];
  const chercher = (texte, fichier, decalage = 0) => {
    for (const m of texte.matchAll(RE_CONNEXION)) {
      const ligne = texte.slice(0, m.index).split('\n').length;
      trouves.push({ fichier: path.relative(dossier, fichier), variable: m[1], ligne: ligne + decalage });
    }
  };
  for (const s of scripts) {
    if (RE_SDK.test(s.src || '')) continue;
    if (s.inline != null) chercher(s.inline, indexHtml, html.slice(0, s.debut).split('\n').length - 1);
    else if (s.texte != null && s.texte.length < 400000 && !RE_COMPILE.test(s.src)) chercher(s.texte, s.fichier);
  }
  return trouves;
}

/**
 * @param {string} chemin  dossier du contenu custom
 * @param {{ versionKit: string, indexPath?: string }} o
 */
export function analyser(chemin, { versionKit, indexPath = 'index.html' } = {}) {
  const r = { nom: path.basename(chemin), chemin: path.resolve(chemin), statut: 'inconnu', raisons: [], manifeste: null, versionKit: null, sdk: null, attache: null, connexions: [] };
  if (!fs.existsSync(chemin) || !fs.statSync(chemin).isDirectory()) return { ...r, statut: 'absent', raisons: ['absent'] };
  const m = trouverManifeste(chemin);
  r.manifeste = m ? m.type : null;
  const indexHtml = path.join(chemin, indexPath);
  const html = fs.existsSync(indexHtml) ? fs.readFileSync(indexHtml, 'utf8') : null;
  if (!m) return { ...r, statut: 'pas-cogs', raisons: [html ? 'sans-manifeste' : 'sans-manifeste-ni-page'] };
  if (!html) return { ...r, statut: 'inconnu', raisons: ['sans-page'] };

  const scripts = lireScripts(chemin, html);
  const kit = path.join(chemin, 'talkback.js');
  const aKit = fs.existsSync(kit);
  if (aKit || /TalkbackReceiver|TalkbackRecepteur/.test(html) || scripts.some((s) => s.texte && /TalkbackReceiver\.attach/.test(s.texte))) {
    r.versionKit = aKit ? versionDuKit(kit) : null;
    r.mode = /TalkbackReceiver\.autoAttach/.test(html) ? 'auto' : 'code';
    if (aKit && versionKit && comparerVersions(r.versionKit, versionKit) < 0) return { ...r, statut: 'maj', raisons: ['kit-ancien'] };
    return { ...r, statut: 'pret', raisons: [r.mode === 'auto' ? 'kit-auto' : 'kit-present'] };
  }

  const sdk = scripts.find((s) => RE_SDK.test(s.src || ''));
  if (sdk) {
    r.sdk = { src: sdk.src, present: !estLocal(sdk.src) || (sdk.texte != null) };
    r.connexions = trouverConnexions(chemin, indexHtml, html, scripts);
    if (r.connexions.length === 1) return { ...r, statut: 'convertible', raisons: ['page-simple'], attache: r.connexions[0] };
    return { ...r, statut: 'manuel', raisons: [r.connexions.length ? 'plusieurs-connexions' : 'connexion-introuvable'] };
  }

  const compile =
    fs.existsSync(path.join(chemin, 'asset-manifest.json')) ||
    scripts.some((s) => s.src && RE_COMPILE.test(s.src)) ||
    scripts.some((s) => s.texte && s.texte.length > 20000 && /CogsConnection|cogs-client|media_config_update/.test(s.texte));
  if (compile) return { ...r, statut: 'compile', raisons: ['application-compilee'] };
  return { ...r, statut: 'inconnu', raisons: ['sdk-introuvable'] };
}
