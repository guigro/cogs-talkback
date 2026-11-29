#!/bin/bash
# Mac: double-click to start the Talkback relay
cd "$(dirname "$0")"
[ -d node_modules ] || npm install
npm start
