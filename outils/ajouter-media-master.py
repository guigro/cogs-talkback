#!/usr/bin/env python3
"""Ajoute (ou met à jour) un Media Master « Talkback receiver » dans un projet COGS.

Usage : python3 outils/ajouter-media-master.py <projet.cogs> "<Nom du Media Master>"
COGS doit être fermé. Une sauvegarde datée est faite à côté du projet (backups/claude/).
Relançable : si le Media Master existe déjà, son contenu custom est simplement remis à jour.
Le Media Master est placé en TÊTE de la liste des appareils : la version gratuite de COGS
n'accepte que les premiers appareils de la liste (au-delà, COGS refuse la connexion avec
« serial doesn't match an enabled assigned client » dans ~/Library/Logs/COGS/cogs.log).
"""
import json, os, shutil, sys, time

projet, nom = sys.argv[1], sys.argv[2]
dossier = os.path.dirname(os.path.abspath(projet))
sauvegardes = os.path.join(dossier, "backups", "claude")
os.makedirs(sauvegardes, exist_ok=True)
base = os.path.splitext(os.path.basename(projet))[0]
copie = os.path.join(sauvegardes, f"{base}_avant-talkback_{time.strftime('%Y%m%d-%H%M%S')}.cogs")
shutil.copy2(projet, copie)

with open(projet, encoding="utf-8") as f:
    p = json.load(f)

contenu = {
    "type": "custom",
    "protocol": "json",
    "directoryName": "talkback-receiver",
    "indexPath": "index.html",
    "screen": {"orientation": "normal", "flip": "normal", "background": {"color": "#000000"},
               "layerOrder": ["images", "video", "timer", "textHint"]},
    "renderer": "electron",
    "config": {},
    "defaultState": {},
    "stateExpressions": {},
    "preloadAudio": "under 2MB",
    "preloadVideo": "auto",
}
existant = next((e for e in p["clients"] if e[0] == nom), None)
if existant:
    p["clients"].remove(existant)
    existant[1]["type"] = "media_master"
    existant[1]["content"] = contenu
    print(f"Media Master « {nom} » mis à jour")
else:
    existant = [nom, {"type": "media_master", "content": contenu}]
    print(f"Media Master « {nom} » ajouté (non appairé : utilisable en simulateur)")
p["clients"].insert(0, existant)
print("Ordre des appareils :", [e[0] for e in p["clients"]])

with open(projet, "w", encoding="utf-8") as f:
    f.write(json.dumps(p, indent=2, ensure_ascii=False))
print("Sauvegarde :", copie)
