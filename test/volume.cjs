'use strict';
// Test du contrôle réel dans Electron, sans connexion au simulateur ni aux services vocaux.
const {app, BrowserWindow} = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const cp = require('../package.json').name === 'copilote-fenix';
const file = path.resolve(__dirname, cp ? '../src/ui/index.html' : '../renderer/index.html');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: cp ? 980 : 920, height: 700,
    webPreferences: { partition: 'volume-check' } });
  // Seule l'interface audio est utilisée, sans démarrer le contrôleur du vol.
  const run = script => win.webContents.executeJavaScript(script, true);
  await win.loadFile(file);
  assert.equal(await run(`(() => {
    const slider = document.getElementById('outputVolume');
    const strip = document.querySelector('.sound-strip').getBoundingClientRect();
    const tab = document.querySelector('.tab').getBoundingClientRect();
    if (strip.right > innerWidth || strip.top > tab.bottom || slider.value !== '100') return false;
    const speech = new Audio();
    window.OutputVolume.attach(speech);
    const gain = window.OutputVolume.output(new AudioContext()).gain;
    slider.value = '37';
    slider.dispatchEvent(new Event('input'));
    if (speech.volume !== 0.37 || Math.abs(gain.value - 0.37) > 0.001) return false;
    document.getElementById('outputMute').click();
    return speech.volume === 0 && gain.value === 0;
  })()`), true);
  await win.loadFile(file);
  assert.equal(await run(`(() => {
    const slider = document.getElementById('outputVolume');
    if (slider.value !== '0') return false;
    document.getElementById('outputMute').click();
    return slider.value === '37';
  })()`), true);
  console.log('Volume, disposition, mode muet et restauration OK');
  app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
