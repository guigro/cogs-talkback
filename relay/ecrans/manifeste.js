// Manifeste d'un contenu custom COGS : cogs-plugin-manifest.json, ou cogs-plugin-manifest.js
// (module.exports = {...}, souvent avec des commentaires). On ajoute les entrées Talkback sans
// jamais retirer ni renommer ce qui existe.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export const FICHIERS = ['cogs-plugin-manifest.json', 'cogs-plugin-manifest.js'];

export function trouverManifeste(dossier) {
  for (const f of FICHIERS) {
    const chemin = path.join(dossier, f);
    if (fs.existsSync(chemin)) return { chemin, type: f.endsWith('.js') ? 'js' : 'json' };
  }
  return null;
}

/** Lit le manifeste. Un .js est évalué à part, sans accès à rien (ni require, ni fichiers). */
export function lireManifeste(dossier) {
  const m = trouverManifeste(dossier);
  if (!m) return null;
  const texte = fs.readFileSync(m.chemin, 'utf8');
  let contenu;
  try {
    if (m.type === 'json') contenu = JSON.parse(texte);
    else {
      const bac = { module: { exports: {} } };
      bac.exports = bac.module.exports;
      vm.runInNewContext(texte, bac, { timeout: 1000, filename: m.chemin });
      contenu = bac.module.exports && bac.module.exports.default ? bac.module.exports.default : bac.module.exports;
      contenu = JSON.parse(JSON.stringify(contenu)); // objets « normaux », sans fonctions
    }
  } catch (e) {
    throw Object.assign(new Error(`The manifest ${path.basename(m.chemin)} cannot be read: ${e.message}`), { code: 'manifeste-illisible', fichier: m.chemin });
  }
  if (!contenu || typeof contenu !== 'object') {
    throw Object.assign(new Error(`The manifest ${path.basename(m.chemin)} is empty`), { code: 'manifeste-illisible', fichier: m.chemin });
  }
  return { ...m, contenu, commentaires: m.type === 'js' && /\/\/|\/\*/.test(texte) };
}

export const OVERLAYS = ['None', 'Signal', 'Terminal', 'Badge', 'Alert'];

export function entreesTalkback(port = 12180, overlay = 'None') {
  return {
    config: [
      { name: 'Talkback name', value: { type: 'string', default: '' } },
      { name: 'Relay port', value: { type: 'number', integer: true, min: 1, max: 65535, default: port } },
      { name: 'Relay address', value: { type: 'string', default: '' } },
      { name: 'Volume', value: { type: 'number', min: 0, max: 100, default: 100 } },
      { name: 'Voice overlay', value: { type: 'option', options: OVERLAYS, default: OVERLAYS.includes(overlay) ? overlay : 'None' } },
      { name: 'Overlay text', value: { type: 'string', default: '' } },
    ],
    state: [
      { name: 'Relay connected', value: { type: 'boolean', default: false }, writableFromClient: true },
      { name: 'Voice playing', value: { type: 'boolean', default: false }, writableFromClient: true },
    ],
    fromCogs: [{ name: 'Cut voice' }],
    toCogs: [{ name: 'Voice received' }],
  };
}

/**
 * Fusionne les entrées Talkback. Renvoie le nouveau contenu et ce qui a été ajouté ou laissé.
 * « Volume » n'est ajouté que s'il n'existe pas : sinon la voix suit le réglage existant.
 */
export function fusionner(contenu, port = 12180, overlay = 'None') {
  const m = structuredClone(contenu);
  const t = entreesTalkback(port, overlay);
  const ajoutes = [];
  const ajouter = (liste, entree, ou) => {
    if (liste.some((x) => x && x.name === entree.name)) return false;
    liste.push(entree);
    ajoutes.push(`${ou}: ${entree.name}`);
    return true;
  };
  m.config = Array.isArray(m.config) ? m.config : [];
  m.state = Array.isArray(m.state) ? m.state : [];
  m.events = m.events && typeof m.events === 'object' ? m.events : {};
  m.events.fromCogs = Array.isArray(m.events.fromCogs) ? m.events.fromCogs : [];
  m.events.toCogs = Array.isArray(m.events.toCogs) ? m.events.toCogs : [];
  const volumeExistant = m.config.some((x) => x && x.name === 'Volume');
  for (const c of t.config) if (c.name !== 'Volume' || !volumeExistant) ajouter(m.config, c, 'setting');
  for (const s of t.state) ajouter(m.state, s, 'state');
  for (const e of t.fromCogs) ajouter(m.events.fromCogs, e, 'event from COGS');
  for (const e of t.toCogs) ajouter(m.events.toCogs, e, 'event to COGS');
  return { contenu: m, ajoutes, volumeExistant };
}

export function ecrireManifeste(m, contenu) {
  if (m.type === 'json') fs.writeFileSync(m.chemin, JSON.stringify(contenu, null, 2) + '\n');
  else fs.writeFileSync(m.chemin, `// Updated by COGS Talkback. The original file is in the Talkback backup.\nmodule.exports = ${JSON.stringify(contenu, null, 2)};\n`);
}

/** Change la valeur par défaut de « Relay port » (réglages, étape P2). */
export function changerPortParDefaut(contenu, port) {
  const m = structuredClone(contenu);
  const c = (m.config || []).find((x) => x && x.name === 'Relay port');
  if (!c) return null;
  c.value = { ...c.value, default: port };
  return m;
}
