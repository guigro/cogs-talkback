# COGS Talkback

[English version](README.en.md)

Parler depuis le micro de l'ordi COGS vers un ou plusieurs Media Masters :
- **en direct** (talkie-walkie : la salle entend pendant qu'on parle),
- **en message enregistré** (la salle entend le message quand on relâche le bouton).

Étape 1 (kit de test), 28/11/2026.

## Comment ça marche

```
Micro de l'ordi COGS
  └─> Page régie (navigateur, http://localhost:12180/regie/)
        └─> Relais (petit programme Node sur l'ordi COGS, port 12180)
              └─> Écran custom « Talkback receiver » sur chaque Media Master
                    └─> Haut-parleurs de la salle (sortie audio réglée dans COGS)
```

Pourquoi un relais : le SDK COGS ne permet pas à un plugin de lister les Media Masters, d'écrire des
fichiers, ni de faire passer un flux audio. Le relais fait tout ça. L'écran custom du Media Master le
trouve tout seul (même machine que COGS, port 12180).

- Son : PCM 16 bits mono 24 kHz, morceaux de 40 ms (environ 48 ko/s par salle, rien pour un réseau local).
- Retard attendu : environ 0,15 à 0,3 s (40 ms de morceau, 80 ms de marge anti-saccades, plus le réseau et la carte son).
- Les 160 ms avant l'appui sont envoyées aussi : la première syllabe n'est pas coupée.
- Chaque prise de parole (direct ou enregistrée) est gardée en WAV dans `enregistrements/`, réécoutable et renvoyable depuis la régie.
- Nettoyage automatique chaque minute : fichiers de plus de `garderMinutes`, et au-delà de `maxFichiers`.

## Langue

La régie et les écrans des salles suivent la langue de l'ordi (français ou anglais).
Les boutons FR / EN en haut à droite de la régie changent la langue, et le choix est gardé.
On peut aussi la forcer dans l'adresse : `http://localhost:12180/regie/?lang=en`.

## Installation sur l'ordi COGS

1. Installer Node.js 20 ou plus récent (https://nodejs.org).
2. Copier ce dossier sur l'ordi COGS.
3. (Facultatif) Copier `config.example.json` en `config.json` et l'adapter : port, durée de conservation, groupes.
   Les noms dans les groupes sont les « Talkback name » des écrans.
4. Lancer le relais : double-clic sur `demarrer.command` (Mac) ou `demarrer.bat` (Windows), ou `npm install && npm start`.
5. Sur Mac, accepter la question « autoriser les connexions entrantes » pour Node (sinon les Media Masters ne joignent pas le relais).
6. Ouvrir **http://localhost:12180/regie/** dans Chrome sur l'ordi COGS, cliquer « Autoriser le micro ».
   Utiliser `localhost` : avec une adresse IP, le navigateur refuse le micro.

**Chrome sur Mac refuse le micro alors qu'il apparaît dans la liste ?** macOS donne l'accès au micro
navigateur par navigateur. Ouvrir Réglages Système, Confidentialité et sécurité, Microphone, activer
Google Chrome, puis quitter Chrome complètement (Cmd+Q) et le relancer. Firefox marche aussi.

## Installation dans COGS (chaque Media Master concerné)

1. Copier `cogs/client_content/talkback-receiver/` dans le dossier `client_content/` du projet COGS.
2. Dans COGS, sur le Media Master : choisir le contenu custom « Talkback receiver ».
3. Réglages du contenu custom :
   - **Talkback name** : le nom affiché dans la régie (ex. « Salle Labo »). À remplir, sinon un nom automatique est utilisé.
   - **Relay port** : 12180 par défaut.
   - **Relay address** : vide = l'ordi COGS (cas normal). À remplir seulement si le relais tourne ailleurs.
   - **Volume** et **Show status** (petite ligne d'état en bas à gauche, à couper en jeu).
4. Le son sort sur la sortie audio choisie pour ce Media Master dans COGS.

Dans COGS, l'écran expose aussi :
- les états `Relay connected` (relais connecté) et `Voice playing` (voix en cours), utilisables dans les comportements, par exemple pour baisser la musique pendant que la régie parle,
- l'événement `Voice received` (envoyé au début de chaque prise de parole),
- l'événement `Cut voice` (pour couper depuis COGS).

Limite de l'étape 1 : un Media Master qui affiche ce contenu custom ne joue plus les images et vidéos COGS
classiques. L'intégration dans un écran custom existant (qui garde ses vidéos et images) est prévue à l'étape 2.

## Essai avec COGS sans vrai Media Master (simulateur)

Le projet `talkback-test/` contient un Media Master « Salle Test » (non appairé) avec l'écran Talkback.
COGS ouvert sur ce projet, ouvrir dans Chrome : `http://localhost:12095/simulator/Salle%20Test`.
Chrome se comporte alors exactement comme le Media Master « Salle Test ».

Pour ajouter l'écran à un autre projet (COGS fermé) :
`python3 outils/ajouter-media-master.py <projet.cogs> "<Nom du Media Master>"`
(sauvegarde datée dans `backups/claude/` à côté du projet).

**Piège de la version gratuite de COGS** : seuls les premiers appareils de la liste du projet ont le droit
de se connecter. Un Media Master placé après (par exemple après Digital Master, DC Master, RFID Master)
est refusé, et `~/Library/Logs/COGS/cogs.log` affiche « serial doesn't match an enabled assigned client ».
Le script place donc le Media Master en tête de liste.

## Essai sans COGS

Avec le relais lancé, ouvrir sur n'importe quel appareil du réseau (téléphone, autre ordi) :
`http://<ip de l'ordi COGS>:12180/recepteur/?nom=Test`
Le relais affiche les bonnes adresses au démarrage. Il apparaît dans la régie comme un Media Master.

## Utilisation de la régie

- Choisir le micro dans la liste (Mac, Windows, Linux : ce sont les micros que voit le navigateur).
- Mode **Direct** ou **Message enregistré**.
- Rester appuyé sur un bouton « Parler à » : Tous, un groupe, ou un Media Master.
  Option « un clic pour parler, un clic pour arrêter » pour les longues annonces.
- Barre espace : parle à la dernière cible utilisée.
- « Derniers messages » : réécouter, et renvoyer un message à une autre cible.
- Durée maximale d'une prise : 120 s.

## Tests

- `npm test` : relais (routage par cible et par groupe, WAV, nettoyage, sécurité des chemins).
- `npm run test:navigateur [dossier]` : chaîne complète dans Chrome avec un faux micro à 440 Hz, en français et en anglais
  (vérifie que le son reçu par l'écran est bien le 440 Hz, le direct, l'enregistré, le groupe).
  Le dossier reçoit des captures d'écran.
- `node tests/navigateur/e2e-cogs.mjs "Salle Test" [dossier]` : même chose avec le vrai COGS ouvert
  (l'écran est servi par COGS, connecté à COGS, et remonte « Voice received » et « Voice playing »).

## Reste à vérifier sur le vrai matériel

- Que COGS charge bien l'écran custom et que l'audio sort sur la bonne sortie du Media Master.
- Le retard réel ressenti, et la qualité du son avec le vrai micro.
- Le pare-feu de l'ordi COGS (port 12180 ouvert pour le réseau local).

## Suite (étape 2, spec-kit)

- Intégrer le récepteur dans un écran custom existant (garder vidéos et images COGS).
- Plugin COGS « Talkback » : la régie dans une fenêtre COGS, et des actions COGS (rejouer un message, couper la voix partout).
- Export MP3, baisse automatique de la musique pendant la voix, démarrage automatique du relais avec l'ordi.

## Licence

MIT, voir `LICENSE`. Le fichier `cogs-client.js` vient du SDK COGS de Clockwork Dog (MIT aussi, voir `LICENSE-cogs-client.txt`).
