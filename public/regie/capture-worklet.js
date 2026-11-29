// Capture micro : rééchantillonne vers 24 kHz, convertit en PCM 16 bits
// et envoie des morceaux de 40 ms au fil principal, avec le niveau sonore.
const TAUX_SORTIE = 24000;
const TAILLE_MORCEAU = 960; // 40 ms à 24 kHz

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / TAUX_SORTIE;
    this.pos = 0; // position fractionnaire dans l'entrée
    this.precedent = 0; // dernier échantillon brut du bloc précédent
    this.dernier = 0; // dernier échantillon lissé du bloc précédent
    this.sortie = new Int16Array(TAILLE_MORCEAU);
    this.n = 0;
    this.crete = 0;
  }

  process(inputs) {
    const entree = inputs[0] && inputs[0][0];
    if (!entree) return true;
    // passe-bas simple (moyenne de 2 échantillons) avant de réduire la fréquence,
    // et on remet en tête le dernier échantillon du bloc précédent pour interpoler sans trou.
    const buf = new Float32Array(entree.length + 1);
    buf[0] = this.dernier;
    let p = this.precedent;
    for (let i = 0; i < entree.length; i++) {
      buf[i + 1] = this.ratio > 1.2 ? (entree[i] + p) / 2 : entree[i];
      p = entree[i];
    }
    while (this.pos < buf.length - 1) {
      const i = Math.floor(this.pos);
      const f = this.pos - i;
      const v = buf[i] * (1 - f) + buf[i + 1] * f;
      const a = Math.abs(v);
      if (a > this.crete) this.crete = a;
      this.sortie[this.n++] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
      if (this.n === TAILLE_MORCEAU) {
        this.port.postMessage({ pcm: this.sortie.buffer, crete: this.crete }, [this.sortie.buffer]);
        this.sortie = new Int16Array(TAILLE_MORCEAU);
        this.n = 0;
        this.crete = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= buf.length - 1;
    this.precedent = entree[entree.length - 1];
    this.dernier = buf[buf.length - 1];
    return true;
  }
}

registerProcessor('talkback-capture', CaptureProcessor);
