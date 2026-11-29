// Réglages du relais (étape P2) : le port, gardé d'un lancement à l'autre, et la mise à jour
// du « Relay port » par défaut des écrans convertis du projet COGS quand il change.
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { analyser } from './ecrans/analyse.js';
import { lireManifeste, ecrireManifeste, changerPortParDefaut } from './ecrans/manifeste.js';
import { sauvegarder } from './ecrans/sauvegarde.js';
import { contenusCustom } from './projet-cogs.js';

export const PORT_PAR_DEFAUT = 12180;

export function lireReglages(fichier) {
  try {
    const r = JSON.parse(fs.readFileSync(fichier, 'utf8'));
    return r && typeof r === 'object' ? r : {};
  } catch {
    return {};
  }
}

export function ecrireReglages(fichier, reglages) {
  fs.mkdirSync(path.dirname(fichier), { recursive: true });
  fs.writeFileSync(fichier, JSON.stringify(reglages, null, 2) + '\n');
}

export const portValide = (p) => Number.isInteger(p) && p >= 1024 && p <= 65535;

/** Le port est-il libre sur cet ordi ? (même test que le vrai démarrage : toutes les interfaces) */
export function portLibre(port) {
  return new Promise((ok) => {
    const s = net.createServer();
    s.once('error', () => ok(false));
    s.once('listening', () => s.close(() => ok(true)));
    s.listen(port);
  });
}

/** Premier port libre à partir de « depuis » (le port lui-même exclu si exclure). */
export async function trouverPortLibre(depuis, { exclure = [] } = {}) {
  for (let p = depuis; p < depuis + 200 && p <= 65535; p++) {
    if (exclure.includes(p)) continue;
    if (await portLibre(p)) return p;
  }
  return null;
}

/** Un autre relais Talkback répond-il déjà sur ce port ? */
export function estTalkback(port) {
  return new Promise((ok) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/sante', timeout: 1500 }, (res) => {
      let corps = '';
      res.on('data', (d) => (corps += d));
      res.on('end', () => {
        try {
          const j = JSON.parse(corps);
          ok(j && j.ok === true && 'recepteurs' in j);
        } catch {
          ok(false);
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => ok(false));
  });
}

/**
 * Écrans du projet qui ont Talkback, avec leur « Relay port » par défaut, et les Media Masters
 * qui ont un « Relay port » réglé à la main dans COGS (ceux-là gardent leur valeur).
 */
export function ecransDuProjet(projet, versionKit) {
  const mms = projet && !projet.erreur ? projet.mediaMasters : [];
  return contenusCustom(projet)
    .map((c) => {
      const a = analyser(c.chemin, { versionKit, indexPath: c.indexPath });
      if (a.statut !== 'pret' && a.statut !== 'maj') return null;
      let portParDefaut = null;
      try {
        const m = lireManifeste(c.chemin);
        const e = (m?.contenu.config || []).find((x) => x && x.name === 'Relay port');
        portParDefaut = e ? Number(e.value?.default) || null : null;
      } catch {
        portParDefaut = null;
      }
      const portsManuels = mms.filter((m) => m.contenu === c.nom && m.portManuel != null).map((m) => ({ mediaMaster: m.nom, port: m.portManuel }));
      return { nom: c.nom, chemin: c.chemin, mediaMasters: c.mediaMasters, portParDefaut, portsManuels };
    })
    .filter(Boolean);
}

/** Écrit le nouveau port par défaut dans chaque écran converti du projet, avec une sauvegarde de chacun. */
export function mettreAJourPortEcrans(projet, port, versionKit) {
  const misAJour = [];
  const avertissements = [];
  for (const e of ecransDuProjet(projet, versionKit)) {
    for (const pm of e.portsManuels) {
      if (pm.port !== port) avertissements.push({ code: 'port-manuel', ecran: e.nom, mediaMaster: pm.mediaMaster, port: pm.port });
    }
    if (e.portParDefaut === port) continue;
    try {
      const m = lireManifeste(e.chemin);
      const nouveau = m && changerPortParDefaut(m.contenu, port);
      if (!nouveau) {
        avertissements.push({ code: 'sans-relay-port', ecran: e.nom });
        continue;
      }
      const sauvegarde = sauvegarder(e.chemin, 'port', { ancienPort: e.portParDefaut, nouveauPort: port });
      ecrireManifeste(m, nouveau);
      misAJour.push({ nom: e.nom, chemin: e.chemin, ancien: e.portParDefaut, sauvegarde });
    } catch (err) {
      avertissements.push({ code: 'ecran-non-modifie', ecran: e.nom, message: err.message });
    }
  }
  return { misAJour, avertissements };
}
