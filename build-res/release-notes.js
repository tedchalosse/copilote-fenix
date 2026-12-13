'use strict';
// Notes de version (ajouts / retraits) à partir de src/changelog.json, pour la release GitHub.
const v = require('../package.json').version;
const all = require('../src/changelog.json');
const e = all.find((x) => x.version === v) || { added: [], removed: [] };
const out = ['## Copilote Fenix ' + v, ''];
if (e.added.length) out.push('### Ajouté', ...e.added.map((s) => '- ' + s), '');
if (e.removed.length) out.push('### Retiré', ...e.removed.map((s) => '- ' + s), '');
out.push('Télécharger : **Copilote-Fenix-Setup.exe** ci-dessous.');
console.log(out.join('\n'));
