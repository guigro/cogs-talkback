// Ce que la régie peut demander à l'app de bureau (rien d'autre n'est exposé).
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('talkbackApp', {
  // Dossier d'un élément lâché sur la fenêtre (le dossier lui-même, ou celui qui contient le fichier).
  dossierDe: (fichier) => {
    let chemin = '';
    try {
      chemin = webUtils.getPathForFile(fichier);
    } catch {}
    return chemin ? ipcRenderer.invoke('talkback:dossier-de', chemin) : Promise.resolve(null);
  },
  choisirDossier: (depart) => ipcRenderer.invoke('talkback:choisir-dossier', depart || ''),
});
