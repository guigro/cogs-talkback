// Routes /api/... de l'onglet Screens. Elles lisent le disque et modifient des écrans :
// seulement depuis l'ordi COGS lui-même, et seulement depuis la page du relais.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyser } from './ecrans/analyse.js';
import { convertir, convertirSansSources, mettreAJour, annuler, Refus } from './ecrans/convertir.js';
import { analyserSource, convertirDepuisSources } from './ecrans/source.js';
import { listerSauvegardes } from './ecrans/sauvegarde.js';
import { fabriquerZip, fichiersDuDossier } from './ecrans/zip.js';
import { contenusCustom } from './projet-cogs.js';
import { lireManifeste, ecrireManifeste, changerPortParDefaut } from './ecrans/manifeste.js';

const BOUCLE = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const TAILLE_MAX = 64 * 1024;

/**
 * @param {object} o
 * @param {() => number} o.port          port actuel du relais
 * @param {() => object|null} o.projet   projet COGS ouvert (projet-cogs.js)
 * @param {string} o.dossierNeutre       dossier de l'écran Talkback prêt à l'emploi
 * @param {string} o.versionKit
 * @param {{ lire: () => object, changerPort: (c: object) => Promise<object> }} [o.reglages]  onglet Settings
 */
export function creerApi(o) {
  const kit = path.join(o.dossierNeutre, 'talkback.js');
  const sdk = path.join(o.dossierNeutre, 'cogs-client.js');
  const options = () => ({ kit, sdk, versionKit: o.versionKit, port: o.port() });

  function autorise(req) {
    if (!BOUCLE.has(req.socket.remoteAddress)) return false;
    const hotes = [`localhost:${o.port()}`, `127.0.0.1:${o.port()}`];
    if (!hotes.includes(req.headers.host)) return false; // bloque le « DNS rebinding »
    const origine = req.headers.origin;
    if (req.method !== 'GET') return !!origine && hotes.some((h) => origine === `http://${h}`) && /application\/json/.test(req.headers['content-type'] || '');
    return !origine || hotes.some((h) => origine === `http://${h}`);
  }

  function repondre(res, code, corps, type = 'application/json; charset=utf-8') {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(type.startsWith('application/json') ? JSON.stringify(corps) : corps);
  }

  const lireCorps = (req) =>
    new Promise((ok, ko) => {
      let taille = 0;
      const morceaux = [];
      req.on('data', (d) => {
        taille += d.length;
        if (taille > TAILLE_MAX) {
          ko(new Refus('trop-gros', 'Request too large.'));
          req.destroy();
        } else morceaux.push(d);
      });
      req.on('end', () => {
        try {
          ok(morceaux.length ? JSON.parse(Buffer.concat(morceaux).toString('utf8')) : {});
        } catch {
          ko(new Refus('json-invalide', 'Invalid request.'));
        }
      });
      req.on('error', ko);
    });

  function cheminValide(c) {
    if (typeof c !== 'string' || !c.trim()) throw new Refus('chemin-manquant', 'Choose a folder first.');
    let p = c.trim().replace(/^~(?=$|[\\/])/, os.homedir());
    if (!path.isAbsolute(p)) throw new Refus('chemin-relatif', 'Use the full path of the folder (it starts with / on Mac and Linux, or a drive letter on Windows).');
    p = path.resolve(p);
    if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new Refus('dossier-introuvable', 'This folder does not exist.');
    return p;
  }

  // Écrans du projet : on ajoute les Media Masters qui les utilisent et les sauvegardes.
  function enrichir(a, mediaMasters = []) {
    const sauvegardes = a.statut === 'absent' ? [] : listerSauvegardes(a.chemin);
    return {
      ...a,
      mediaMasters,
      dansProjet: !!projetCourant() && a.chemin.startsWith(path.join(projetCourant().dossier, 'client_content') + path.sep),
      sauvegardes: sauvegardes.map((s) => ({ chemin: s.chemin, date: s.date, action: s.action, restaureLe: s.restaureLe || null })),
      annulable: sauvegardes.some((s) => !s.restaureLe),
    };
  }
  const projetCourant = () => {
    const p = o.projet();
    return p && !p.erreur ? p : null;
  };
  const utilisateurs = (chemin) => contenusCustom(projetCourant()).find((c) => path.resolve(c.chemin) === chemin)?.mediaMasters || [];

  function listerDossiers(chemin) {
    const p = chemin ? cheminValide(chemin) : projetCourant() ? path.join(projetCourant().dossier, 'client_content') : os.homedir();
    const dossiers = [];
    let entrees = [];
    try {
      entrees = fs.readdirSync(p, { withFileTypes: true });
    } catch {
      throw new Refus('lecture-impossible', 'This folder cannot be read.');
    }
    for (const e of entrees) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const c = path.join(p, e.name);
      const estEcran = fs.existsSync(path.join(c, 'cogs-plugin-manifest.json')) || fs.existsSync(path.join(c, 'cogs-plugin-manifest.js'));
      dossiers.push({ nom: e.name, chemin: c, estEcran });
    }
    dossiers.sort((a, b) => a.nom.localeCompare(b.nom));
    const raccourcis = [{ nom: 'Home', chemin: os.homedir() }];
    if (projetCourant()) raccourcis.unshift({ nom: 'COGS project', chemin: path.join(projetCourant().dossier, 'client_content') });
    const parent = path.dirname(p);
    return { chemin: p, parent: parent !== p ? parent : null, dossiers, raccourcis };
  }

  function installerNeutre() {
    const p = projetCourant();
    if (!p) throw new Refus('pas-de-projet', 'No COGS project found. Use Download instead.');
    const base = path.join(p.dossier, 'client_content');
    fs.mkdirSync(base, { recursive: true });
    let cible = path.join(base, 'talkback-receiver');
    for (let i = 2; fs.existsSync(cible); i++) cible = path.join(base, `talkback-receiver-${i}`);
    fs.cpSync(o.dossierNeutre, cible, { recursive: true, filter: (s) => path.basename(s) !== '.DS_Store' });
    const m = lireManifeste(cible);
    const avecPort = m && o.port() !== 12180 && changerPortParDefaut(m.contenu, o.port());
    if (avecPort) ecrireManifeste(m, avecPort);
    return { ecran: enrichir(analyser(cible, { versionKit: o.versionKit })) };
  }

  const LISEZMOI = `COGS Talkback screen
===============================

A custom content for COGS Media Masters that plays what COGS sends (images, videos,
audio, text hints, timer) and the Talkback voice from the control room.

1. Copy the "talkback-receiver" folder into the "client_content" folder of your COGS project.
2. In COGS, select the Media Master, choose the custom content "Talkback receiver".
3. Optional settings: Talkback name (leave empty to use the Media Master name),
   Background colour, Show timer, Volume.

More: https://github.com/guigro/cogs-talkback
`;

  async function traiter(req, res) {
    const url = new URL(req.url, 'http://x');
    if (!autorise(req)) return repondre(res, 403, { erreur: 'interdit', message: 'Screens and settings can only be changed from the COGS computer itself.' });
    try {
      const route = `${req.method} ${url.pathname}`;
      if (route === 'GET /api/ecrans') {
        const p = projetCourant();
        const ecrans = contenusCustom(p).map((c) => enrichir(analyser(c.chemin, { versionKit: o.versionKit, indexPath: c.indexPath }), c.mediaMasters));
        return repondre(res, 200, { projet: p ? { nom: p.nom, chemin: p.chemin } : null, versionKit: o.versionKit, ecrans });
      }
      if (route === 'GET /api/reglages' && o.reglages) return repondre(res, 200, o.reglages.lire());
      if (route === 'GET /api/dossiers') return repondre(res, 200, listerDossiers(url.searchParams.get('chemin')));
      if (route === 'GET /api/ecrans/neutre.zip') {
        const fichiers = fichiersDuDossier(o.dossierNeutre, 'talkback-receiver');
        const manifeste = fichiers.find((f) => f.nom === 'talkback-receiver/cogs-plugin-manifest.json');
        const avecPort = manifeste && o.port() !== 12180 && changerPortParDefaut(JSON.parse(manifeste.donnees.toString('utf8')), o.port());
        if (avecPort) manifeste.donnees = Buffer.from(JSON.stringify(avecPort, null, 2) + '\n');
        const zip = fabriquerZip([...fichiers, { nom: 'talkback-receiver/README.txt', donnees: Buffer.from(LISEZMOI) }]);
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="talkback-receiver.zip"', 'Content-Length': zip.length, 'Cache-Control': 'no-store' });
        return res.end(zip);
      }
      if (req.method !== 'POST') return repondre(res, 404, { erreur: 'inconnu', message: 'Unknown action.' });
      const corps = await lireCorps(req);
      if (url.pathname === '/api/ecrans/neutre/installer') return repondre(res, 200, installerNeutre());
      if (url.pathname === '/api/reglages/port' && o.reglages) return repondre(res, 200, await o.reglages.changerPort({ port: corps.port, mettreAJourEcrans: corps.mettreAJourEcrans !== false }));
      const chemin = cheminValide(corps.chemin);
      const avecUtilisateurs = (r) => ({ ...r, ecran: enrichir(r.ecran, utilisateurs(chemin)) });
      switch (url.pathname) {
        case '/api/ecrans/analyser':
          return repondre(res, 200, enrichir(analyser(chemin, { versionKit: o.versionKit }), utilisateurs(chemin)));
        case '/api/ecrans/convertir':
          return repondre(res, 200, avecUtilisateurs(convertir(chemin, { ...options(), overlay: typeof corps.overlay === 'string' ? corps.overlay : 'None' })));
        case '/api/ecrans/convertir-sans-sources':
          return repondre(res, 200, avecUtilisateurs(convertirSansSources(chemin, { ...options(), overlay: typeof corps.overlay === 'string' ? corps.overlay : 'None' })));
        case '/api/ecrans/source/analyser':
          return repondre(res, 200, analyserSource(cheminValide(corps.source)));
        case '/api/ecrans/source/convertir':
          return repondre(res, 200, avecUtilisateurs(await convertirDepuisSources(chemin, cheminValide(corps.source), { ...options(), overlay: typeof corps.overlay === 'string' ? corps.overlay : 'None' })));
        case '/api/ecrans/mettre-a-jour':
          return repondre(res, 200, avecUtilisateurs(mettreAJour(chemin, options())));
        case '/api/ecrans/annuler':
          return repondre(res, 200, avecUtilisateurs(annuler(chemin, options())));
      }
      return repondre(res, 404, { erreur: 'inconnu', message: 'Unknown action.' });
    } catch (e) {
      const code = e instanceof Refus || e.code ? 409 : 500;
      if (code === 500) console.error('Screens:', e);
      return repondre(res, e.code === 'chemin-manquant' || e.code === 'chemin-relatif' || e.code === 'json-invalide' ? 400 : code, {
        erreur: e.code || 'erreur',
        message: e.message,
        ...(e.manuel ? { manuel: e.manuel } : {}),
        ...(e.raisons ? { raisons: e.raisons } : {}),
        ...(e.fichier ? { fichier: e.fichier } : {}),
        ...(e.manque ? { manque: e.manque } : {}),
        ...(e.journal ? { journal: e.journal } : {}),
        ...(e.propose !== undefined ? { propose: e.propose } : {}),
      });
    }
  }

  return { traiter };
}
