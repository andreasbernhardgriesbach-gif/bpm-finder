// Kopiert die Web-App nach www/ (Quelle für die Android-App)
import fs from 'fs';
fs.rmSync('www', { recursive: true, force: true });
fs.mkdirSync('www');
for (const f of ['index.html', 'manifest.webmanifest', 'sw.js', 'js', 'icons']) fs.cpSync(f, 'www/' + f, { recursive: true });
console.log('www/ bereit');
