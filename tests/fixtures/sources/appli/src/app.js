// L'appli compilée : crée sa connexion COGS et affiche son contenu.
(function () {
  var root = document.getElementById('root');
  root.innerHTML = '<h1 id="titre">Compiled app screen</h1>';
  if (window.COGS) window.__app = new window.COGS.CogsConnection({ name: 'Compiled screen' });
})();
