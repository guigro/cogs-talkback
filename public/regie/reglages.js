// Onglet « Settings » : le port du relais, et le bandeau si le port était pris au démarrage.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const R = window.talkbackRegie;
  const t = (cle, v) => R.t(cle, v);
  const etat = { donnees: null, occupe: false, message: null };

  async function api(chemin, corps) {
    try {
      const rep = await fetch(chemin, corps === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
      const donnees = await rep.json().catch(() => ({}));
      return { ok: rep.ok, ...donnees };
    } catch {
      return { ok: false, message: t('erreurReseau') };
    }
  }

  function el(tag, classe, texte) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texte != null) e.textContent = texte;
    return e;
  }

  async function charger() {
    const r = await api('/api/reglages');
    if (!r.ok) return;
    etat.donnees = r;
    dessiner();
  }

  // Adresse de la régie sur un autre port, en gardant le nom d'hôte de la page (localhost ou 127.0.0.1).
  const adresseSur = (port) => `${location.protocol}//${location.hostname}:${port}/regie/#settings`;

  function dessiner() {
    const d = etat.donnees;
    if (!d) return;
    // bandeau (tous les onglets)
    const b = $('bandeau-port');
    b.hidden = !d.portOccupe;
    if (d.portOccupe) {
      $('bandeau-port-texte').textContent = t('bandeauPort', { demande: d.portDemande, port: d.port });
      $('bandeau-port-garder').textContent = t('garderPort', { port: d.port });
      $('bandeau-port-garder').disabled = etat.occupe;
    }
    // port actuel
    $('port-actuel').textContent = d.port;
    const e = $('port-etat');
    e.className = 'port-etat' + (d.portOccupe ? ' avert' : '');
    e.textContent = d.portOccupe ? t('portAilleurs', { demande: d.portDemande }) : d.port === d.portParDefaut ? t('portDefaut') : t('portChoisi');
    // case « mettre à jour mes écrans »
    const n = d.ecransConvertis;
    $('port-ecrans').disabled = n === 0;
    if (n === 0) $('port-ecrans').checked = false;
    $('port-ecrans-texte').textContent = n ? t('majEcrans', { n }) : d.projet ? t('majEcransAucun') : t('majEcransSansProjet');
    dessinerListe();
    // adresses
    const a = $('adresses');
    a.replaceChildren();
    const li = el('li');
    li.append(el('span', null, t('adresseRegie') + ' '), el('code', null, d.adresses.regie));
    a.append(li);
    for (const ip of d.adresses.reseau) {
      const l = el('li');
      l.append(el('span', null, t('adresseReseau') + ' '), el('code', null, `http://${ip}:${d.port}/recepteur/?nom=Test`));
      a.append(l);
    }
    $('port-appliquer').disabled = etat.occupe;
    afficherMessage();
  }

  // Ce qui va changer : chaque écran converti avec son port actuel, et les ports tapés à la main dans COGS.
  function dessinerListe() {
    const d = etat.donnees;
    const ul = $('port-ecrans-liste');
    ul.replaceChildren();
    if (!$('port-ecrans').checked) return;
    const nouveau = Number($('port-saisie').value) || null;
    for (const ec of d.ecrans) {
      ul.append(el('li', null, t('ecranPort', { nom: ec.nom, ancien: ec.portParDefaut ?? '?', nouveau: nouveau ?? '?' })));
      for (const pm of ec.portsManuels) ul.append(el('li', 'avert', t('portManuel', { mm: pm.mediaMaster, port: pm.port })));
    }
  }

  function afficherMessage() {
    const m = $('port-message');
    const msg = etat.message;
    m.hidden = !msg;
    if (!msg) return;
    m.className = 'message-ecran ' + (msg.ok ? 'ok' : 'ko');
    m.replaceChildren(...msg.lignes.map((l) => (l instanceof Node ? l : el('p', null, l))));
  }

  function texteAvertissement(a) {
    if (a.code === 'port-manuel') return t('portManuel', { mm: a.mediaMaster, port: a.port });
    if (a.code === 'sans-relay-port') return t('sansRelayPort', { ecran: a.ecran });
    if (a.code === 'ecran-non-modifie') return t('ecranNonModifie', { ecran: a.ecran, message: a.message });
    if (a.code === 'reglage-non-garde') return t('reglageNonGarde', { message: a.message });
    return a.message || a.code;
  }

  async function appliquer(port, mettreAJourEcrans) {
    etat.occupe = true;
    etat.message = null;
    dessiner();
    const r = await api('/api/reglages/port', { port, mettreAJourEcrans });
    etat.occupe = false;
    if (!r.ok) {
      const lignes = [r.message || t('erreurReseau')];
      if (r.erreur === 'port-occupe' && r.propose) {
        const bouton = el('button', 'secondaire petit', t('utiliserPort', { port: r.propose }));
        bouton.type = 'button';
        bouton.addEventListener('click', () => {
          $('port-saisie').value = r.propose;
          dessinerListe();
          appliquer(r.propose, $('port-ecrans').checked);
        });
        const p = el('p', null, t('portLibrePropose', { port: r.propose }) + ' ');
        p.append(bouton);
        lignes.push(p);
      }
      etat.message = { ok: false, lignes };
      dessiner();
      return;
    }
    const lignes = [r.deplace ? t('portChange', { port: r.port }) : t('portGarde', { port: r.port })];
    if (r.ecransMisAJour.length) lignes.push(t('ecransMisAJour', { n: r.ecransMisAJour.length }), t('rechargerCogs'));
    for (const a of r.avertissements) lignes.push(texteAvertissement(a));
    if (r.deplace) lignes.push(t('ouvertureNouvelle'));
    etat.message = { ok: true, lignes };
    $('port-form').hidden = true;
    if (r.deplace) {
      dessiner();
      setTimeout(() => location.assign(adresseSur(r.port)), 1800);
      return;
    }
    await charger();
  }

  $('port-changer').addEventListener('click', () => {
    $('port-form').hidden = false;
    $('port-saisie').value = '';
    etat.message = null;
    dessiner();
    $('port-saisie').focus();
  });
  $('port-annuler').addEventListener('click', () => {
    $('port-form').hidden = true;
  });
  $('port-saisie').addEventListener('input', dessinerListe);
  $('port-ecrans').addEventListener('change', dessinerListe);
  $('port-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const port = Number($('port-saisie').value);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      etat.message = { ok: false, lignes: [t('portInvalide')] };
      return afficherMessage();
    }
    if (etat.donnees && port === etat.donnees.port && !etat.donnees.portOccupe) {
      etat.message = { ok: false, lignes: [t('portIdentique')] };
      return afficherMessage();
    }
    appliquer(port, $('port-ecrans').checked);
  });
  $('bandeau-port-garder').addEventListener('click', () => appliquer(etat.donnees.port, true));
  $('bandeau-port-reglages').addEventListener('click', () => window.talkbackEcrans && window.talkbackEcrans.ouvrirOnglet('reglages'));

  window.addEventListener('talkback-onglet', (e) => {
    if (e.detail === 'reglages') charger();
  });
  window.addEventListener('talkback-langue', () => dessiner());
  charger(); // pour le bandeau, quel que soit l'onglet ouvert
  window.talkbackReglages = { charger, etat };
})();
