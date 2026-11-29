// Conversion d'un écran simple, en place : sauvegarde, kit Talkback, une ligne d'attache, manifeste.
// Si quoi que ce soit échoue après la sauvegarde, l'écran est remis exactement comme avant.
import fs from 'node:fs';
import path from 'node:path';
import { analyser } from './analyse.js';
import { lireManifeste, fusionner, ecrireManifeste } from './manifeste.js';
import { sauvegarder, restaurer } from './sauvegarde.js';

const RE_SDK_BALISE = /<script\b[^>]*\bsrc\s*=\s*["'][^"']*cogs-client(\.min)?\.(js|umd\.js)[^"']*["'][^>]*>\s*<\/script>/i;
const LIGNE_ATTACHE = (v) => `window.TalkbackReceiver && window.TalkbackReceiver.attach(${v}); // COGS Talkback`;

export class Refus extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

/** Fin de l'instruction « x = new COGS.CogsConnection(...) » : parenthèses équilibrées, puis « ; » éventuel. */
function finInstruction(texte, debut) {
  let i = texte.indexOf('(', debut);
  let profondeur = 0;
  let chaine = null;
  for (; i < texte.length; i++) {
    const c = texte[i];
    if (chaine) {
      if (c === '\\') i++;
      else if (c === chaine) chaine = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') chaine = c;
    else if (c === '(') profondeur++;
    else if (c === ')' && --profondeur === 0) break;
  }
  if (profondeur !== 0) return -1;
  let j = i + 1;
  while (j < texte.length && /[ \t]/.test(texte[j])) j++;
  if (texte[j] === ';') j++;
  return j;
}

export function ajouterAttache(texte, variable) {
  const re = new RegExp(`(?:\\b(?:const|let|var)\\s+)?${variable.replace(/[$.]/g, '\\$&')}\\s*=\\s*new\\s+(?:COGS\\.)?CogsConnection\\s*\\(`, 'g');
  const trouves = [...texte.matchAll(re)];
  if (trouves.length !== 1) return null;
  const fin = finInstruction(texte, trouves[0].index);
  if (fin < 0) return null;
  const debutLigne = texte.lastIndexOf('\n', trouves[0].index) + 1;
  const indentation = /^[ \t]*/.exec(texte.slice(debutLigne))[0];
  return texte.slice(0, fin) + '\n' + indentation + LIGNE_ATTACHE(variable) + texte.slice(fin);
}

export function ajouterBaliseKit(html) {
  const m = RE_SDK_BALISE.exec(html);
  if (!m) return null;
  const debutLigne = html.lastIndexOf('\n', m.index) + 1;
  const avant = html.slice(debutLigne, m.index);
  const indentation = /^[ \t]*$/.test(avant) ? avant : '';
  const fin = m.index + m[0].length;
  return html.slice(0, fin) + (indentation || html.includes('\n') ? '\n' + indentation : '') + '<script src="talkback.js"></script>' + html.slice(fin);
}

function instructionsManuelles(a) {
  const v = a.connexions[0]?.variable || 'cogs';
  return {
    lignes: ['<script src="talkback.js"></script>   (in index.html, after the COGS SDK script tag)', `${LIGNE_ATTACHE(v)}   (right after the line that creates the COGS connection)`],
    endroits: a.connexions,
  };
}

/**
 * @param {string} chemin
 * @param {{ kit: string, sdk: string, versionKit: string, port: number }} o
 *   kit = chemin de talkback.js à copier, sdk = chemin de cogs-client.js (si l'écran l'a perdu)
 */
export function convertir(chemin, o) {
  const a = analyser(chemin, { versionKit: o.versionKit });
  if (a.statut === 'maj') return mettreAJour(chemin, o);
  if (a.statut === 'pret') throw new Refus('deja-pret', 'This screen already has Talkback.');
  if (a.statut === 'compile') throw new Refus('compile', 'This screen is a compiled application. Its source folder is needed.');
  if (a.statut === 'manuel') throw new Refus('attache-introuvable', 'The place where this screen connects to COGS could not be found with certainty. Nothing was changed.', { manuel: instructionsManuelles(a) });
  if (a.statut !== 'convertible') throw new Refus(a.statut, 'This folder cannot be converted.', { raisons: a.raisons });

  const manifeste = lireManifeste(chemin); // lève une erreur claire si illisible, avant toute modification
  const indexHtml = path.join(chemin, 'index.html');
  const html = fs.readFileSync(indexHtml, 'utf8');
  const nouveauHtml = ajouterBaliseKit(html);
  const fichierAttache = path.join(chemin, a.attache.fichier);
  const texteAttache = fichierAttache === indexHtml ? nouveauHtml : fs.readFileSync(fichierAttache, 'utf8');
  const avecAttache = texteAttache && ajouterAttache(texteAttache, a.attache.variable);
  if (!nouveauHtml || !avecAttache) {
    throw new Refus('attache-introuvable', 'The place where this screen connects to COGS could not be found with certainty. Nothing was changed.', { manuel: instructionsManuelles(a) });
  }
  const { contenu, ajoutes, volumeExistant } = fusionner(manifeste.contenu, o.port, o.overlay);

  const sauvegarde = sauvegarder(chemin, 'convert');
  try {
    fs.copyFileSync(o.kit, path.join(chemin, 'talkback.js'));
    if (a.sdk && !a.sdk.present && o.sdk) {
      fs.copyFileSync(o.sdk, path.join(chemin, a.sdk.src.replace(/^\.?\//, '').replace(/\?.*$/, '')));
    }
    if (fichierAttache === indexHtml) fs.writeFileSync(indexHtml, avecAttache);
    else {
      fs.writeFileSync(indexHtml, nouveauHtml);
      fs.writeFileSync(fichierAttache, avecAttache);
    }
    ecrireManifeste(manifeste, contenu);
  } catch (e) {
    restaurer(chemin);
    throw new Refus('ecriture-impossible', `The screen could not be changed (${e.message}). It was put back as it was.`);
  }
  const avertissements = [];
  if (volumeExistant) avertissements.push('volume-existant');
  if (manifeste.commentaires) avertissements.push('commentaires-perdus');
  if (/http-equiv\s*=\s*["']Content-Security-Policy/i.test(html)) avertissements.push('csp');
  return { ecran: analyser(chemin, { versionKit: o.versionKit }), sauvegarde, ajoutes, avertissements, rechargement: true };
}

const BALISES_AUTO = '<script src="talkback.js"></script><script>window.TalkbackReceiver && window.TalkbackReceiver.autoAttach();</script>';

/** Place le kit en tout début de <head>, avant le code de l'appli, pour qu'il voie sa connexion COGS. */
export function ajouterBalisesAuto(html) {
  const tete = /<head\b[^>]*>/i.exec(html);
  if (!tete) return null;
  let pos = tete.index + tete[0].length;
  const charset = /^\s*<meta\s+charset[^>]*>/i.exec(html.slice(pos)); // le charset doit rester en premier
  if (charset) pos += charset[0].length;
  return html.slice(0, pos) + BALISES_AUTO + html.slice(pos);
}

/**
 * Sans les sources : Talkback se branche sur la connexion COGS que l'écran ouvre déjà.
 * Marche pour une appli compilée, et pour une page où l'attache est introuvable.
 * Si l'écran est recompilé et recopié depuis ses sources, il faudra reconvertir.
 */
export function convertirSansSources(chemin, o) {
  const a = analyser(chemin, { versionKit: o.versionKit });
  if (a.statut === 'pret' || a.statut === 'maj') throw new Refus('deja-pret', 'This screen already has Talkback.');
  if (!['compile', 'manuel', 'inconnu', 'convertible'].includes(a.statut)) throw new Refus(a.statut, 'This folder cannot be converted.', { raisons: a.raisons });
  const manifeste = lireManifeste(chemin);
  if (!manifeste) throw new Refus('pas-cogs', 'This folder is not a COGS custom content.');
  const indexHtml = path.join(chemin, 'index.html');
  const html = fs.readFileSync(indexHtml, 'utf8');
  const nouveau = ajouterBalisesAuto(html);
  if (!nouveau) throw new Refus('sans-head', 'The page has no <head> section, Talkback cannot be placed before the app.');
  const { contenu, ajoutes, volumeExistant } = fusionner(manifeste.contenu, o.port, o.overlay);
  const sauvegarde = sauvegarder(chemin, 'convert-auto');
  try {
    fs.copyFileSync(o.kit, path.join(chemin, 'talkback.js'));
    fs.writeFileSync(indexHtml, nouveau);
    ecrireManifeste(manifeste, contenu);
  } catch (e) {
    restaurer(chemin);
    throw new Refus('ecriture-impossible', `The screen could not be changed (${e.message}). It was put back as it was.`);
  }
  const avertissements = ['reconvertir-apres-compilation'];
  if (volumeExistant) avertissements.push('volume-existant');
  if (manifeste.commentaires) avertissements.push('commentaires-perdus');
  if (/http-equiv\s*=\s*["']Content-Security-Policy/i.test(html)) avertissements.push('csp');
  return { ecran: analyser(chemin, { versionKit: o.versionKit }), sauvegarde, ajoutes, avertissements, rechargement: true };
}

/** Remplace seulement talkback.js par la version du relais. */
export function mettreAJour(chemin, o) {
  const a = analyser(chemin, { versionKit: o.versionKit });
  if (a.statut !== 'maj' && a.statut !== 'pret') throw new Refus(a.statut, 'This screen does not have Talkback yet.');
  const sauvegarde = sauvegarder(chemin, 'update');
  try {
    fs.copyFileSync(o.kit, path.join(chemin, 'talkback.js'));
  } catch (e) {
    restaurer(chemin);
    throw new Refus('ecriture-impossible', `The screen could not be changed (${e.message}). It was put back as it was.`);
  }
  return { ecran: analyser(chemin, { versionKit: o.versionKit }), sauvegarde, ajoutes: ['talkback.js'], avertissements: [], rechargement: true };
}

export function annuler(chemin, o) {
  const r = restaurer(chemin);
  return { ecran: analyser(chemin, { versionKit: o.versionKit }), ...r, rechargement: true };
}
