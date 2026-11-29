// Lecture (seule) du projet COGS ouvert, pour connaître le vrai nom de chaque Media Master.
// Un Media Master appairé reçoit son numéro de série dans l'adresse de sa page (?serial=...),
// et le fichier .cogs associe ce numéro au nom choisi dans COGS. On ne modifie jamais le .cogs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Où COGS range ses préférences (dont le projet ouvert au démarrage), selon le système.
export function fichierPreferencesCogs() {
  const maison = os.homedir();
  if (process.platform === 'darwin') return path.join(maison, 'Library', 'Application Support', 'COGS', 'preferences.json');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(maison, 'AppData', 'Roaming'), 'COGS', 'preferences.json');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(maison, '.config'), 'COGS', 'preferences.json');
}

// Chemin du projet : réglage explicite, sinon le projet que COGS ouvre au démarrage.
export function trouverProjet(force, preferences = fichierPreferencesCogs()) {
  if (force) return { chemin: path.resolve(force), source: 'config' };
  try {
    const p = JSON.parse(fs.readFileSync(preferences, 'utf8')).autoLoadProjectFile;
    if (typeof p === 'string' && p) return { chemin: p, source: 'cogs' };
  } catch {
    /* COGS absent ou préférences illisibles */
  }
  return null;
}

// Est-ce que le contenu custom de ce Media Master contient Talkback ?
function contientTalkback(dossier) {
  try {
    if (fs.existsSync(path.join(dossier, 'talkback.js'))) return true;
    return /TalkbackReceiver|TalkbackRecepteur/.test(fs.readFileSync(path.join(dossier, 'index.html'), 'utf8'));
  } catch {
    return false;
  }
}

// « Relay port » réglé à la main dans COGS pour ce Media Master (sinon il suit le défaut du manifeste).
function portRegle(config) {
  const v = config ? config['Relay port'] : null;
  if (v == null || v === '') return null;
  return Number.isInteger(Number(v)) ? Number(v) : null;
}

export function lireProjet(chemin) {
  const d = JSON.parse(fs.readFileSync(chemin, 'utf8'));
  const base = path.dirname(chemin);
  const mediaMasters = [];
  for (const entree of d.clients || []) {
    if (!Array.isArray(entree)) continue;
    const [nom, c] = entree;
    if (!c || c.type !== 'media_master') continue;
    const contenu = c.content || {};
    const dossier = contenu.type === 'custom' && contenu.directoryName ? path.join(base, 'client_content', contenu.directoryName) : null;
    mediaMasters.push({
      nom: String(nom),
      serial: c.assignment && c.assignment.serial ? String(c.assignment.serial) : null,
      nomTalkback: contenu.config && typeof contenu.config['Talkback name'] === 'string' ? contenu.config['Talkback name'].trim() || null : null,
      portManuel: portRegle(contenu.config),
      contenu: dossier ? contenu.directoryName : null,
      indexPath: contenu.indexPath || 'index.html',
      talkback: dossier ? contientTalkback(dossier) : false,
    });
  }
  return { chemin, dossier: base, nom: path.basename(chemin), mediaMasters };
}

/** Contenus custom du projet, chacun avec les Media Masters qui l'utilisent. */
export function contenusCustom(projet) {
  if (!projet || projet.erreur) return [];
  const parDossier = new Map();
  for (const m of projet.mediaMasters) {
    if (!m.contenu) continue;
    const c = parDossier.get(m.contenu) || { nom: m.contenu, chemin: path.join(projet.dossier, 'client_content', m.contenu), indexPath: m.indexPath, mediaMasters: [] };
    c.mediaMasters.push(m.nom);
    parDossier.set(m.contenu, c);
  }
  return [...parDossier.values()].sort((a, b) => a.nom.localeCompare(b.nom));
}

// Garde le projet en mémoire et le relit quand il change (COGS enregistre, ou on ouvre un autre projet).
export function suivreProjet({ force, preferences, surChangement, intervalleMs = 5000 }) {
  let courant = null;
  let empreinte = '';
  function verifier() {
    const trouve = trouverProjet(force, preferences);
    let st = null;
    try {
      if (trouve) st = fs.statSync(trouve.chemin);
    } catch {
      st = null;
    }
    const nouvelle = trouve && st ? `${trouve.chemin}|${st.mtimeMs}` : trouve ? `${trouve.chemin}|absent` : '';
    if (nouvelle === empreinte) return;
    empreinte = nouvelle;
    if (!trouve) courant = null;
    else if (!st) courant = { chemin: trouve.chemin, nom: path.basename(trouve.chemin), erreur: 'introuvable', mediaMasters: [] };
    else {
      try {
        courant = { ...lireProjet(trouve.chemin), source: trouve.source };
      } catch (e) {
        courant = { chemin: trouve.chemin, nom: path.basename(trouve.chemin), erreur: 'illisible', mediaMasters: [] };
      }
    }
    if (surChangement) surChangement(courant);
  }
  verifier();
  const minuterie = setInterval(verifier, intervalleMs);
  minuterie.unref();
  return {
    get projet() {
      return courant;
    },
    verifier,
    arreter: () => clearInterval(minuterie),
  };
}
