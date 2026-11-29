#!/bin/bash
# Mac : double-cliquer pour lancer le relais Talkback
cd "$(dirname "$0")"
[ -d node_modules ] || npm install
npm start
