// Onglet « Screens » : lister les contenus custom du projet COGS, analyser un dossier,
// convertir un écran (avec sauvegarde), annuler, installer l'écran Talkback prêt à l'emploi.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const R = window.talkbackRegie;
  const t = (cle, v) => R.t(cle, v);
  const appBureau = window.talkbackApp || null; // l'app de bureau (app/preload.cjs), absente dans un navigateur
  const etat = { donnees: null, resultat: null, messages: new Map(), dossiers: null, occupe: false, overlays: new Map(), sources: new Map(), choixDossier: null };

  // ---------- onglets ----------
  function ouvrirOnglet(nom, memoriser = true) {
    document.body.dataset.onglet = nom;
    for (const b of document.querySelectorAll('[data-onglet]')) b.setAttribute('aria-selected', b.dataset.onglet === nom ? 'true' : 'false');
    for (const v of document.querySelectorAll('[data-vue]')) v.hidden = v.dataset.vue !== nom;
    const ancre = { ecrans: '#screens', reglages: '#settings' }[nom];
    if (memoriser) history.replaceState(null, '', ancre || location.pathname + location.search);
    if (nom === 'ecrans') charger();
    window.dispatchEvent(new CustomEvent('talkback-onglet', { detail: nom }));
  }
  for (const b of document.querySelectorAll('[data-onglet]')) b.addEventListener('click', () => ouvrirOnglet(b.dataset.onglet));

  // ---------- API ----------
  async function api(chemin, corps) {
    try {
      const rep = await fetch(chemin, corps === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });
      const donnees = await rep.json().catch(() => ({}));
      return { ok: rep.ok, ...donnees };
    } catch {
      return { ok: false, message: t('erreurReseau') };
    }
  }

  async function charger() {
    const r = await api('/api/ecrans');
    if (!r.ok) {
      $('ecrans-intro').textContent = r.message || t('erreurReseau');
      return;
    }
    etat.donnees = r;
    dessiner();
  }

  // ---------- affichage ----------
  const VOYANT = { pret: 'ok', maj: 'avert', convertible: 'avert', manuel: 'avert', compile: 'ko', inconnu: 'ko', 'pas-cogs': 'ko', absent: 'ko' };

  function el(tag, classe, texte) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texte != null) e.textContent = texte;
    return e;
  }

  function carte(ec) {
    const c = el('article', 'ecran');
    c.dataset.chemin = ec.chemin;
    c.dataset.statut = ec.statut;
    const tete = el('div', 'tete');
    tete.append(el('span', 'led ' + (VOYANT[ec.statut] || '')), el('h3', null, ec.nom), el('span', 'statut st-' + ec.statut, t('st_' + ec.statut)));
    c.append(tete);
    c.append(el('p', 'qui', ec.mediaMasters && ec.mediaMasters.length ? t('utilisePar', { noms: ec.mediaMasters.join(', ') }) : t('horsProjet')));
    c.append(el('p', 'chemin', ec.chemin));
    for (const r of ec.raisons || []) c.append(el('p', 'raison', t('r_' + r)));

    if (ec.statut === 'manuel') {
      const v = (ec.connexions && ec.connexions[0] && ec.connexions[0].variable) || 'cogs';
      c.append(el('p', 'raison', t('lignesAAjouter')));
      c.append(el('pre', 'code', `<script src="talkback.js"></script>\nwindow.TalkbackReceiver && window.TalkbackReceiver.attach(${v});`));
      for (const x of ec.connexions || []) c.append(el('p', 'chemin', t('aLaLigne', x)));
    }

    const actions = el('div', 'ligne actions');
    const bouton = (cle, classe, action) => {
      const b = el('button', classe, t(cle));
      b.type = 'button';
      b.dataset.action = action;
      b.disabled = etat.occupe;
      b.addEventListener('click', () => agir(action, ec));
      actions.append(b);
    };
    // Option : image à l'écran pendant que la régie parle (réglable ensuite dans COGS)
    const ajouterChoixOverlay = () => {
      const choix = el('label', 'choix-overlay');
      choix.append(el('span', null, t('overlayALaConversion')));
      const sel = el('select');
      sel.dataset.overlay = '';
      for (const d of ['None', 'Signal', 'Terminal', 'Badge', 'Alert']) {
        const o = el('option', null, d === 'None' ? t('overlayAucun') : d);
        o.value = d;
        sel.append(o);
      }
      sel.value = etat.overlays.get(ec.chemin) || 'None';
      sel.addEventListener('change', () => etat.overlays.set(ec.chemin, sel.value));
      choix.append(sel);
      const voir = el('a', 'lien', t('voirDesigns'));
      voir.href = '/overlays/';
      voir.target = '_blank';
      actions.append(choix, voir);
    };
    if (ec.statut === 'convertible') {
      ajouterChoixOverlay();
      bouton('convertir', 'principal', 'convertir');
    }
    if (ec.statut === 'compile' || ec.statut === 'manuel') {
      ajouterChoixOverlay();
      bouton(ec.statut === 'compile' ? 'sansSources' : 'sansChangerCode', 'principal', 'convertir-sans-sources');
      if (ec.statut === 'compile') {
        const b = el('button', 'secondaire', t('depuisSources'));
        b.type = 'button';
        b.dataset.action = 'choisir-source';
        b.disabled = etat.occupe;
        b.addEventListener('click', () => choisirSource(ec));
        actions.append(b);
      }
    }
    if (ec.statut === 'maj') bouton('mettreAJour', 'principal', 'mettre-a-jour');
    if (ec.annulable) bouton('annulerConversion', 'secondaire', 'annuler');
    if (ec.sauvegardes && ec.sauvegardes.length) actions.append(el('span', 'nb-sauvegardes', t('sauvegardesN', { n: ec.sauvegardes.length })));
    if (actions.children.length) c.append(actions);
    if (ec.statut === 'compile') c.append(el('p', 'aide', t('aideDeuxFacons')));

    const s = etat.sources.get(ec.chemin);
    if (s) c.append(panneauSource(ec, s));

    const m = etat.messages.get(ec.chemin);
    if (m) {
      const boite = el('div', 'message-ecran ' + (m.ok ? 'ok' : 'ko'));
      for (const ligne of m.lignes) boite.append(el('p', null, ligne));
      if (m.manuel) boite.append(el('pre', 'code', m.manuel.join('\n')));
      if (m.journal) {
        boite.append(el('p', null, t('journalCompilation')));
        boite.append(el('pre', 'code journal-compilation', m.journal));
      }
      c.append(boite);
    }
    return c;
  }

  function dessiner() {
    const d = etat.donnees;
    if (d) {
      $('ecrans-intro').textContent = d.projet ? t('ecransIntroProjet', { projet: d.projet.nom.replace(/\.cogs$/, '') }) : t('ecransIntroSansProjet');
      const liste = $('ecrans-liste');
      liste.replaceChildren(...d.ecrans.map(carte));
      if (d.projet && !d.ecrans.length) liste.append(el('p', 'aide', t('ecransAucun')));
      $('neutre-installer').disabled = !d.projet || etat.occupe;
    }
    $('dossier-resultat').replaceChildren(...(etat.resultat ? [carte(etat.resultat)] : []));
  }

  // ---------- actions ----------
  async function agir(action, ec) {
    if (action === 'annuler' && !confirm(t('confirmerAnnuler', { nom: ec.nom }))) return;
    etat.occupe = true;
    dessiner();
    const r = await api('/api/ecrans/' + action, { chemin: ec.chemin, overlay: etat.overlays.get(ec.chemin) || 'None' });
    etat.occupe = false;
    if (r.ok) {
      const lignes = [];
      if (action === 'convertir' || action === 'convertir-sans-sources') lignes.push(t('convertiOk', { chemin: r.sauvegarde }));
      if (action === 'mettre-a-jour') lignes.push(t('majOk', { chemin: r.sauvegarde }));
      if (action === 'annuler') lignes.push(t('annuleOk', { chemin: r.misDeCote }));
      for (const a of r.avertissements || []) lignes.push(t('a_' + a));
      if (r.rechargement && r.ecran.mediaMasters.length) lignes.push(t('rechargement'));
      if (!r.ecran.dansProjet) lignes.push(t('copierDansProjet'));
      etat.messages.set(ec.chemin, { ok: true, lignes });
      remplacer(r.ecran);
    } else {
      etat.messages.set(ec.chemin, { ok: false, lignes: [r.message || t('erreurReseau')], manuel: r.manuel ? r.manuel.lignes : null });
    }
    if (etat.donnees) await charger();
    dessiner();
  }

  // ---------- écrans compilés : depuis les sources ----------
  async function ouvrirNavigateur(depart, surChoix) {
    if (appBureau) {
      const choisi = await appBureau.choisirDossier(depart || '');
      if (choisi) surChoix(choisi);
      return;
    }
    etat.choixDossier = surChoix;
    await naviguer(depart || null);
    if (!etat.dossiers) await naviguer(null);
    $('fenetre-dossiers').showModal();
  }
  function choisirSource(ec) {
    ouvrirNavigateur(etat.sources.get(ec.chemin)?.source || null, (source) => analyserSourcePour(ec, source));
  }
  async function analyserSourcePour(ec, source) {
    etat.sources.set(ec.chemin, { source, analyse: null, enCours: true });
    dessiner();
    const r = await api('/api/ecrans/source/analyser', { chemin: ec.chemin, source });
    etat.sources.set(ec.chemin, { source, analyse: r.ok ? r : null, erreur: r.ok ? null : r.message });
    dessiner();
  }
  function panneauSource(ec, s) {
    const p = el('div', 'panneau-source');
    p.append(el('p', 'raison', t('sourceChoisie', { chemin: s.source })));
    if (s.enCours) {
      p.append(el('p', 'raison', t('enCours')));
      return p;
    }
    if (s.erreur) {
      p.append(el('p', 'message-ecran ko', s.erreur));
      return p;
    }
    const a = s.analyse;
    if (a.commande) p.append(el('p', 'chemin', t('sourceCommande', { commande: a.commande })));
    if (a.manque.length) {
      p.append(el('p', 'raison', t('sourceManque')));
      for (const m of a.manque) {
        p.append(el('p', 'raison manque', '• ' + m.texte));
        if (m.commande) p.append(el('pre', 'code', m.commande));
      }
    } else p.append(el('p', 'raison', t('sourcePrete')));
    const ligne = el('div', 'ligne actions');
    const reessayer = el('button', 'secondaire', t('reessayer'));
    reessayer.type = 'button';
    reessayer.addEventListener('click', () => analyserSourcePour(ec, s.source));
    ligne.append(reessayer);
    if (a.pret) {
      const go = el('button', 'principal', t('compilerEtRemplacer'));
      go.type = 'button';
      go.dataset.action = 'source-convertir';
      go.disabled = etat.occupe;
      go.addEventListener('click', () => compilerDepuisSource(ec, s.source));
      ligne.append(go);
    }
    p.append(ligne);
    return p;
  }
  async function compilerDepuisSource(ec, source) {
    etat.occupe = true;
    etat.messages.set(ec.chemin, { ok: true, lignes: [t('compilationEnCours')] });
    dessiner();
    const r = await api('/api/ecrans/source/convertir', { chemin: ec.chemin, source, overlay: etat.overlays.get(ec.chemin) || 'None' });
    etat.occupe = false;
    if (r.ok) {
      const lignes = [t('recompileOk', { chemin: r.sauvegarde, copie: r.copieSources })];
      if (r.ecran.mediaMasters.length) lignes.push(t('rechargement'));
      etat.messages.set(ec.chemin, { ok: true, lignes, journal: r.journal });
      etat.sources.delete(ec.chemin);
      remplacer(r.ecran);
    } else {
      const lignes = [r.message || t('erreurReseau')];
      for (const m of r.manque || []) lignes.push('• ' + m.texte + (m.commande ? ' ' + m.commande : ''));
      etat.messages.set(ec.chemin, { ok: false, lignes, journal: r.journal });
    }
    if (etat.donnees) await charger();
    dessiner();
  }

  function remplacer(ec) {
    if (etat.resultat && etat.resultat.chemin === ec.chemin) etat.resultat = ec;
  }

  async function analyserDossier(chemin) {
    if (!chemin) return;
    $('dossier-saisie').value = chemin;
    const r = await api('/api/ecrans/analyser', { chemin });
    if (r.ok) {
      etat.resultat = r;
      etat.messages.delete(r.chemin);
    } else {
      etat.resultat = null;
      $('dossier-resultat').replaceChildren(el('p', 'message-ecran ko', r.message));
      return;
    }
    dessiner();
  }
  $('dossier-analyser').addEventListener('click', () => analyserDossier($('dossier-saisie').value.trim()));
  $('dossier-saisie').addEventListener('keydown', (e) => e.key === 'Enter' && analyserDossier($('dossier-saisie').value.trim()));

  // ---------- navigateur de dossiers ----------
  async function naviguer(chemin) {
    const r = await api('/api/dossiers' + (chemin ? '?chemin=' + encodeURIComponent(chemin) : ''));
    if (!r.ok) return;
    etat.dossiers = r;
    $('dossiers-courant').textContent = r.chemin;
    $('dossiers-parent').disabled = !r.parent;
    $('dossiers-raccourcis').replaceChildren(
      ...r.raccourcis.map((x) => {
        const b = el('button', 'secondaire petit', x.nom);
        b.type = 'button';
        b.addEventListener('click', () => naviguer(x.chemin));
        return b;
      }),
    );
    const ul = $('dossiers-liste');
    ul.replaceChildren();
    if (!r.dossiers.length) ul.append(el('li', 'aide', t('dossierVide')));
    for (const d of r.dossiers) {
      const li = el('li');
      const b = el('button', 'dossier' + (d.estEcran ? ' est-ecran' : ''), d.nom);
      b.type = 'button';
      if (d.estEcran) b.append(el('span', 'badge-ecran', t('estUnEcran')));
      b.addEventListener('click', () => naviguer(d.chemin));
      li.append(b);
      ul.append(li);
    }
  }
  $('dossier-parcourir').addEventListener('click', () => ouvrirNavigateur($('dossier-saisie').value.trim(), analyserDossier));
  $('dossiers-parent').addEventListener('click', () => etat.dossiers && etat.dossiers.parent && naviguer(etat.dossiers.parent));
  $('dossiers-annuler').addEventListener('click', () => $('fenetre-dossiers').close());
  $('dossiers-choisir').addEventListener('click', () => {
    $('fenetre-dossiers').close();
    if (etat.dossiers && etat.choixDossier) etat.choixDossier(etat.dossiers.chemin);
  });

  // ---------- écran prêt à l'emploi ----------
  $('neutre-installer').addEventListener('click', async () => {
    etat.occupe = true;
    dessiner();
    const r = await api('/api/ecrans/neutre/installer', {});
    etat.occupe = false;
    const m = $('neutre-message');
    m.hidden = false;
    m.className = 'message-ecran ' + (r.ok ? 'ok' : 'ko');
    m.textContent = r.ok ? t('neutreInstalle', { nom: r.ecran.nom }) : r.message;
    await charger();
  });

  // ---------- app de bureau : un dossier lâché sur la fenêtre s'ouvre dans Screens ----------
  if (appBureau) {
    const aide = $('aide-autre-dossier');
    aide.dataset.t = 'aideAutreDossierApp';
    aide.textContent = t('aideAutreDossierApp');
    const voile = $('voile-deposer');
    const avecFichiers = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    let profondeur = 0;
    window.addEventListener('dragenter', (e) => {
      if (!avecFichiers(e) || $('fenetre-dossiers').open) return;
      profondeur++;
      voile.hidden = false;
    });
    window.addEventListener('dragleave', () => {
      if (--profondeur > 0) return;
      profondeur = 0;
      voile.hidden = true;
    });
    window.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      profondeur = 0;
      voile.hidden = true;
      const fichier = e.dataTransfer?.files?.[0];
      if (!fichier) return;
      const dossier = await appBureau.dossierDe(fichier);
      if (!dossier) return;
      ouvrirOnglet('ecrans');
      await analyserDossier(dossier);
      $('dossier-resultat').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }

  window.addEventListener('talkback-langue', () => dessiner());
  ouvrirOnglet({ '#screens': 'ecrans', '#settings': 'reglages' }[location.hash] || 'parler', false);
  window.talkbackEcrans = { ouvrirOnglet, charger, analyserDossier, etat };
})();
