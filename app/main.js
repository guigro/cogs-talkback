// App de bureau COGS Talkback : lance le relais dans l'app et montre la régie dans une fenêtre.
// Les réglages, les noms des salles et les enregistrements vont dans le dossier de données de l'app
// (le dossier de l'app elle-même peut être en lecture seule).
import { app, BrowserWindow, dialog, ipcMain, session, shell, systemPreferences } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ICI = path.dirname(fileURLToPath(import.meta.url));
const NOM = 'COGS Talkback';
app.setName(NOM);

// Une seule app à la fois : la deuxième ouverture remet la fenêtre devant.
if (!app.requestSingleInstanceLock()) app.quit();

let fenetre = null;
let port = null;
let relais = null;
const adresseRegie = () => `http://localhost:${(relais && relais.portActuel()) || port}/regie/`;
let quitter = false;

const estLocal = (adresse) => {
  try {
    const u = new URL(adresse);
    return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
  } catch {
    return false;
  }
};

function preparerDonnees() {
  const donnees = process.env.TALKBACK_DONNEES || app.getPath('userData');
  fs.mkdirSync(donnees, { recursive: true });
  const defaut = (cle, valeur) => {
    if (!process.env[cle]) process.env[cle] = valeur;
  };
  defaut('TALKBACK_CONFIG', path.join(donnees, 'config.json'));
  defaut('TALKBACK_REGLAGES', path.join(donnees, 'reglages.json'));
  defaut('TALKBACK_RENOMMAGES', path.join(donnees, 'renommages.json'));
  defaut('TALKBACK_ENREGISTREMENTS', path.join(donnees, 'recordings'));
  process.env.TALKBACK_APP = '1';
  return donnees;
}

// Micro : seulement pour la régie servie par le relais de cet ordi.
function autoriserMicro() {
  const permis = (origine, permission) => estLocal(origine) && (permission === 'media' || permission === 'speaker-selection');
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origine) => permis(origine, permission));
  session.defaultSession.setPermissionRequestHandler(async (wc, permission, repondre, details) => {
    const origine = details.requestingUrl || wc.getURL();
    if (!permis(origine, permission)) return repondre(false);
    // (TALKBACK_TEST : tests automatiques avec un faux micro, sans la question de macOS.)
    if (process.platform === 'darwin' && !process.env.TALKBACK_TEST && permission === 'media' && (details.mediaTypes || []).includes('audio')) {
      const statut = systemPreferences.getMediaAccessStatus('microphone');
      if (statut === 'not-determined') return repondre(await systemPreferences.askForMediaAccess('microphone'));
      if (statut !== 'granted') {
        dialog.showMessageBox(fenetre, {
          type: 'warning',
          message: 'macOS blocks the microphone for COGS Talkback',
          detail: 'Open System Settings > Privacy & Security > Microphone, turn on COGS Talkback, then quit and reopen the app.',
        });
        return repondre(false);
      }
    }
    repondre(true);
  });
}

function creerFenetre() {
  fenetre = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 360,
    minHeight: 480,
    title: NOM,
    backgroundColor: '#131211',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(ICI, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  fenetre.once('ready-to-show', () => fenetre.show());

  // Rester sur les pages du relais (un changement de port ouvre la régie sur le nouveau port).
  // Un dossier lâché à côté de la zone prévue ne doit pas remplacer la régie.
  fenetre.webContents.on('will-navigate', (e, adresse) => {
    if (!estLocal(adresse)) {
      e.preventDefault();
      if (/^https?:/.test(adresse)) shell.openExternal(adresse);
    }
  });
  fenetre.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Fermer la fenêtre arrête le relais : on prévient, les Media Masters perdent la voix.
  fenetre.on('close', (e) => {
    if (quitter || process.env.TALKBACK_SANS_CONFIRMATION === '1') return;
    const choix = dialog.showMessageBoxSync(fenetre, {
      type: 'question',
      buttons: ['Quit', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: 'Quit COGS Talkback?',
      detail: 'The Media Masters will not receive the voice until you open the app again.',
    });
    if (choix !== 0) e.preventDefault();
    else quitter = true;
  });
  fenetre.on('closed', () => {
    fenetre = null;
  });
}

// Pont avec la page : chemin d'un dossier lâché, choix d'un dossier dans la fenêtre du système.
ipcMain.handle('talkback:dossier-de', (_e, chemin) => {
  if (typeof chemin !== 'string' || !chemin) return null;
  try {
    return fs.statSync(chemin).isDirectory() ? chemin : path.dirname(chemin);
  } catch {
    return null;
  }
});
ipcMain.handle('talkback:choisir-dossier', async (_e, depart) => {
  const r = await dialog.showOpenDialog(fenetre, {
    properties: ['openDirectory'],
    defaultPath: typeof depart === 'string' && depart ? depart : undefined,
  });
  return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
});

app.on('second-instance', () => {
  if (!fenetre) return;
  if (fenetre.isMinimized()) fenetre.restore();
  fenetre.focus();
});
app.on('before-quit', () => {
  quitter = true;
});
app.on('window-all-closed', () => app.quit());

app.whenReady().then(async () => {
  preparerDonnees();
  autoriserMicro();
  creerFenetre();
  try {
    relais = await import('../relay/server.js');
    ({ port } = await relais.demarrage);
  } catch (e) {
    dialog.showErrorBox('COGS Talkback cannot start', e.message);
    quitter = true;
    app.quit();
    return;
  }
  fenetre.loadURL(adresseRegie());
  app.on('activate', () => {
    if (!fenetre) {
      creerFenetre();
      fenetre.loadURL(adresseRegie());
    }
  });
});
