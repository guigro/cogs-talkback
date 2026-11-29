// Petit fabricant de fichiers zip (entrées stockées, sans compression) : assez pour
// télécharger l'écran Talkback, sans dépendance de plus.
import fs from 'node:fs';
import path from 'node:path';

const TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** @param {{ nom: string, donnees: Buffer }[]} fichiers  nom avec des « / » */
export function fabriquerZip(fichiers) {
  const locaux = [];
  const central = [];
  let decalage = 0;
  for (const { nom, donnees } of fichiers) {
    const n = Buffer.from(nom, 'utf8');
    const crc = crc32(donnees);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(0x0800, 6); l.writeUInt16LE(0, 8);
    l.writeUInt32LE(0, 10); l.writeUInt32LE(crc, 14); l.writeUInt32LE(donnees.length, 18); l.writeUInt32LE(donnees.length, 22);
    l.writeUInt16LE(n.length, 26); l.writeUInt16LE(0, 28);
    locaux.push(l, n, donnees);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(0, 10);
    c.writeUInt32LE(0, 12); c.writeUInt32LE(crc, 16); c.writeUInt32LE(donnees.length, 20); c.writeUInt32LE(donnees.length, 24);
    c.writeUInt16LE(n.length, 28); c.writeUInt32LE(0, 30); c.writeUInt32LE(0, 34); c.writeUInt32LE(0, 38); c.writeUInt32LE(decalage, 42);
    central.push(c, n);
    decalage += 30 + n.length + donnees.length;
  }
  const tailleCentral = central.reduce((s, b) => s + b.length, 0);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0); fin.writeUInt16LE(fichiers.length, 8); fin.writeUInt16LE(fichiers.length, 10);
  fin.writeUInt32LE(tailleCentral, 12); fin.writeUInt32LE(decalage, 16);
  return Buffer.concat([...locaux, ...central, fin]);
}

/** Tous les fichiers d'un dossier, rangés sous « prefixe/ ». */
export function fichiersDuDossier(dossier, prefixe) {
  const sortie = [];
  (function parcourir(d, rel) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === '.DS_Store') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) parcourir(p, rel + e.name + '/');
      else sortie.push({ nom: prefixe + '/' + rel + e.name, donnees: fs.readFileSync(p) });
    }
  })(dossier, '');
  return sortie;
}
