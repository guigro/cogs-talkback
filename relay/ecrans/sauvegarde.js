// Sauvegardes des écrans avant toute modification, et retour en arrière.
// Rien n'est jamais supprimé : « Annuler » met l'état actuel de côté avant de remettre la sauvegarde.
import fs from 'node:fs';
import path from 'node:path';

export const MARQUEUR = '.talkback-backup.json';

const jour = (d = new Date()) => d.toISOString().slice(0, 10);

// Dans un projet COGS, les sauvegardes vont dans <projet>/talkback-backups/ : rangées dans
// client_content/, COGS les proposerait comme contenus custom. Ailleurs : à côté du dossier.
export function dossierSauvegardes(ecran) {
  const parent = path.dirname(ecran);
  if (path.basename(parent) === 'client_content') return path.join(path.dirname(parent), 'talkback-backups');
  return parent;
}

function nomLibre(dossier, base) {
  let candidat = path.join(dossier, base);
  for (let i = 2; fs.existsSync(candidat); i++) candidat = path.join(dossier, `${base}-${i}`);
  return candidat;
}

/** Copie complète du dossier. Lève une erreur (et ne laisse rien à moitié) si la copie échoue. */
export function sauvegarder(ecran, action, extra = {}) {
  const dossier = dossierSauvegardes(ecran);
  fs.mkdirSync(dossier, { recursive: true });
  const cible = nomLibre(dossier, `${path.basename(ecran)}-backup-${jour()}`);
  try {
    fs.cpSync(ecran, cible, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    fs.writeFileSync(path.join(cible, MARQUEUR), JSON.stringify({ ecran: path.resolve(ecran), date: new Date().toISOString(), action, ...extra }, null, 2));
  } catch (e) {
    try {
      fs.rmSync(cible, { recursive: true, force: true }); // copie partielle, faite par nous : on la retire
    } catch {
      /* rien de plus à faire */
    }
    throw Object.assign(new Error(`Backup failed: ${e.message}`), { code: 'sauvegarde-impossible' });
  }
  return cible;
}

/** Sauvegardes d'un écran, la plus récente d'abord. */
export function listerSauvegardes(ecran) {
  const dossier = dossierSauvegardes(ecran);
  const cible = path.resolve(ecran);
  let noms = [];
  try {
    noms = fs.readdirSync(dossier);
  } catch {
    return [];
  }
  const liste = [];
  for (const n of noms) {
    const m = path.join(dossier, n, MARQUEUR);
    try {
      const info = JSON.parse(fs.readFileSync(m, 'utf8'));
      if (path.resolve(info.ecran) === cible) liste.push({ chemin: path.join(dossier, n), ...info });
      // (une sauvegarde déjà remise reste listée, marquée restaureLe ; Annuler prend la plus récente non remise)
    } catch {
      /* pas une sauvegarde Talkback */
    }
  }
  return liste.sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Remet la dernière sauvegarde. L'état actuel est d'abord déplacé dans <nom>-undone-<date>,
 * pour ne rien perdre si l'écran a été modifié à la main depuis.
 */
export function restaurer(ecran) {
  const derniere = listerSauvegardes(ecran).find((s) => !s.restaureLe);
  if (!derniere) throw Object.assign(new Error('No backup found for this screen'), { code: 'pas-de-sauvegarde' });
  const dossier = dossierSauvegardes(ecran);
  const misDeCote = nomLibre(dossier, `${path.basename(ecran)}-undone-${jour()}`);
  fs.renameSync(ecran, misDeCote);
  try {
    fs.cpSync(derniere.chemin, ecran, { recursive: true, preserveTimestamps: true, filter: (src) => path.basename(src) !== MARQUEUR });
  } catch (e) {
    fs.rmSync(ecran, { recursive: true, force: true }); // copie partielle, faite par nous
    fs.renameSync(misDeCote, ecran); // on remet tout comme avant
    throw Object.assign(new Error(`Restore failed: ${e.message}`), { code: 'restauration-impossible' });
  }
  // La sauvegarde utilisée est marquée, pour qu'un second « Annuler » remonte à la précédente.
  const info = JSON.parse(fs.readFileSync(path.join(derniere.chemin, MARQUEUR), 'utf8'));
  fs.writeFileSync(path.join(derniere.chemin, MARQUEUR), JSON.stringify({ ...info, restaureLe: new Date().toISOString() }, null, 2));
  return { restaureDepuis: derniere.chemin, misDeCote };
}
