import fs from 'node:fs';
import path from 'node:path';

// Supprime les WAV plus vieux que garderMinutes, et au-delà des maxFichiers plus récents.
export function nettoyer(dossier, garderMinutes, maxFichiers, maintenant = Date.now()) {
  const fichiers = fs
    .readdirSync(dossier)
    .filter((f) => f.endsWith('.wav'))
    .map((f) => ({ f, t: fs.statSync(path.join(dossier, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  let supprimes = 0;
  fichiers.forEach(({ f, t }, i) => {
    if (maintenant - t > garderMinutes * 60000 || i >= maxFichiers) {
      fs.unlinkSync(path.join(dossier, f));
      supprimes++;
    }
  });
  return supprimes;
}
