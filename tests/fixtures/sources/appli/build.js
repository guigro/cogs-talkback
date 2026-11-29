// Faux outil de compilation : copie public/ dans build/ et assemble le SDK COGS + l'appli dans un fichier « haché ».
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
if (process.env.FAIRE_ECHOUER === '1' || fs.existsSync(path.join(__dirname, 'ECHOUER'))) {
  console.error('Build failed on purpose');
  process.exit(1);
}
const sortie = path.join(__dirname, 'build');
fs.rmSync(sortie, { recursive: true, force: true });
fs.cpSync(path.join(__dirname, 'public'), sortie, { recursive: true });
const sdk = fs.existsSync(path.join(__dirname, 'src', 'cogs-client.js')) ? fs.readFileSync(path.join(__dirname, 'src', 'cogs-client.js'), 'utf8') : '';
const code = sdk + '\n' + fs.readFileSync(path.join(__dirname, 'src', 'app.js'), 'utf8');
const hash = crypto.createHash('sha1').update(code).digest('hex').slice(0, 8);
fs.mkdirSync(path.join(sortie, 'static', 'js'), { recursive: true });
fs.writeFileSync(path.join(sortie, 'static', 'js', `main.${hash}.js`), code);
const page = path.join(sortie, 'index.html');
fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace(/%PUBLIC_URL%/g, '.').replace('</head>', `<script defer="defer" src="./static/js/main.${hash}.js"></script></head>`));
fs.writeFileSync(path.join(sortie, 'asset-manifest.json'), JSON.stringify({ files: { 'main.js': `./static/js/main.${hash}.js` } }));
console.log('Compiled successfully.');
