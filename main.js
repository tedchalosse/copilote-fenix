'use strict';
const { app, BrowserWindow, ipcMain, shell, globalShortcut, session, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { exec } = require('child_process');

const { Sim } = require('./src/core/sim');
const { FenixApi } = require('./src/core/fenix-api');
const { Aircraft } = require('./src/core/aircraft');
const { Copilot, CHECKLISTS } = require('./src/core/copilot');
const { DemoFlight } = require('./src/core/demo');
const profile = require('./src/profiles/fenix-a320.json');
const { Pmdg777, match: matchPmdg777 } = require('./src/profiles/pmdg-777');
const { PmdgSdk } = require('./src/profiles/pmdg-777-sdk');
const { PmdgChecklists, CHECKLISTS: PMDG_CHECKLISTS } = require('./src/profiles/pmdg-777-checklists');
const { GSX_VARS } = require('./src/core/gsx');
const { AtcLat } = require('./src/core/atc-lat');
const { Voice, COPILOT_VOICES, readAtcKey } = require('./src/core/voice');

const MODEL_URL = 'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-en-us-0.15.tar.gz';

// Une seule fenêtre à la fois. Si une AUTRE version tourne encore (ancienne version de test),
// on lui demande de se fermer et on prend sa place, pour repartir de zéro.
const LOCK_DATA = { version: app.getVersion() };
let gotLock = app.requestSingleInstanceLock(LOCK_DATA);
async function waitForLock() {
  for (let i = 0; i < 20 && !gotLock; i++) {
    await new Promise((r) => setTimeout(r, 300));
    gotLock = app.requestSingleInstanceLock(LOCK_DATA);
  }
  return gotLock;
}

let win = null;
const userDir = () => app.getPath('userData');
const settingsFile = () => path.join(userDir(), 'settings.json');
const modelFile = () => path.join(userDir(), 'voice', 'vosk-model-small-en-us-0.15.tar.gz');
let logStream = null;
let logPath = '';

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}\n`;
  try { if (logStream) logStream.write(line); } catch {}
  if (!app.isPackaged) process.stdout.write(line);
}

function openLog() {
  const dir = path.join(userDir(), 'journaux');
  fs.mkdirSync(dir, { recursive: true });
  logPath = path.join(dir, `copilote-${new Date().toISOString().slice(0, 10)}.log`);
  logStream = fs.createWriteStream(logPath, { flags: 'a' });
  log(`--- Copilote Fenix ${app.getVersion()} démarré ---`);
}

function loadSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
function saveSettings(s) {
  try { fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); } catch (e) { log('Réglages non enregistrés : ' + e.message); }
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// ---------- moteur ----------
const sim = new Sim(log);
const fenix = new FenixApi(log);
const aircraft = new Aircraft({ profile, fenix, sim, log,
  canWrite: () => !demo && status.aircraftProfile === 'fenix' && sim.connected && aircraftProfile(sim.title) === 'fenix'
});
const pmdg = new Pmdg777((en, fr) => copilot.say(en, fr));
const pmdgSdk = new PmdgSdk({ sim, selected: pmdgSelected, log });
const pmdgChecklists = new PmdgChecklists({
  state: () => ({ panel: pmdgSdk.panel, speeds: pmdg.takeoffSpeeds, telemetry: sim.state }),
  publish: checklist => send('checklist', checklist),
  announce: (...args) => copilot.say(...args)
});
const atcLat = new AtcLat(log);
let voice = null;
let speechChain = Promise.resolve();

// Clé Azure : celle saisie dans le copilote, sinon celle de l'ATC installé sur ce PC.
function applyVoiceKey() {
  if (!voice || !copilot) return;
  const sp = copilot.settings.speech || {};
  if (sp.key) voice.setKey(sp.key, sp.region, 'copilote');
  else {
    const k = readAtcKey(app.getPath('appData'));
    if (k) voice.setKey(k.key, k.region, 'ATC');
    else voice.setKey('', '', '');
  }
  send('speech:status', speechStatus());
}

function speechStatus() {
  return { ready: !!(voice && voice.ready), source: voice ? voice.source : '', error: voice ? voice.error : '', voices: COPILOT_VOICES };
}

function speak(text) {
  const sp = copilot.settings.speech || {};
  if (!sp.enabled || !voice || !voice.ready || !text) return;
  const v = sp.voice || COPILOT_VOICES[0].id;
  const p = voice.speak(text, v).catch((e) => { log('Voix : ' + e.message); send('speech:status', speechStatus()); return null; });
  speechChain = speechChain.then(() => p).then((buf) => { if (buf) send('speak', { text, audio: buf.toString('base64') }); });
}
let copilot = null;
let copilotSafeSettings = () => ({});
let demo = null;
let status = { sim: false, fenix: false, aircraft: null, aircraftProfile: null, recognized: false, demo: false };

function setStatus(patch) {
  status = { ...status, ...patch };
  send('status', status);
}

function aircraftProfile(title) {
  const name = String(title || '');
  if (matchPmdg777(name)) return 'pmdg777';
  return profile.match.some((m) => name.toLowerCase().includes(m)) ? 'fenix' : null;
}

function fenixSelected() {
  return !!demo || (status.aircraftProfile === 'fenix' && sim.connected && aircraftProfile(sim.title) === 'fenix');
}

function pmdgSelected() {
  return !demo && status.aircraftProfile === 'pmdg777' && sim.connected && aircraftProfile(sim.title) === 'pmdg777';
}

function sendChecklists() {
  const list = pmdgSelected() ? PMDG_CHECKLISTS : CHECKLISTS;
  send('checklists', list.map(({ id, name, items }) => ({ id, name, count: items.length })));
}

function resetAircraft() {
  pmdgSdk.reset();
  pmdgChecklists.stop();
  pmdg.reset();
  copilot.cancelFlight();
  copilot.mcduScreen = null;
  copilot.prev = null;
  copilot.state = null;
  aircraft._counters = {};
}

function wireCopilot() {
  copilot = new Copilot({ aircraft, profile, settings: loadSettings(), log });
  copilot.paused = true;
  const safe = (s) => ({ ...s, speech: { ...(s.speech || {}), key: s.speech && s.speech.key ? '__set__' : '' } });
  for (const ev of ['bubble', 'phase', 'pending', 'view', 'mcdu', 'checklist', 'atc']) {
    copilot.on(ev, (p) => send(ev, p));
  }
  copilot.on('settings', (s) => send('settings', safe(s)));
  copilotSafeSettings = () => safe(copilot.settings);
  copilot.on('settings', (s) => { saveSettings(s); registerShortcut(); applyVoiceKey(); });
  copilot.on('bubble', (b) => { if (b.en && b.kind !== 'atc') speak(b.en); });

  sim.setLvars([...profile.watch, ...Object.values(GSX_VARS)], title => aircraftProfile(title) === 'fenix');
  sim.on('connection', (v) => {
    log(`Simulateur ${v ? 'connecté' : 'déconnecté'}`);
    if (!v && !demo) {
      copilot.paused = true;
      if (status.aircraftProfile) resetAircraft();
      setStatus({ sim: false, recognized: false, aircraftProfile: null, aircraft: null });
    } else setStatus({ sim: v });
  });
  sim.on('state', (s) => {
    if (demo) return;
    const selected = aircraftProfile(s.title);
    if (selected !== status.aircraftProfile) {
      copilot.paused = true;
      resetAircraft();
    }
    if (selected !== status.aircraftProfile || s.title !== status.aircraft) {
      setStatus({ recognized: !!selected, aircraft: s.title, aircraftProfile: selected });
      sendChecklists();
    }
    copilot.paused = selected !== 'fenix';
    if (selected === 'pmdg777') {
      pmdgSdk.update();
      const pmdgData = pmdgSdk.snapshot();
      pmdg.setFmcSpeeds(pmdgData.panel);
      const phase = pmdg.update(s);
      send('view', { view: {}, phase, state: s, pmdgSpeeds: pmdg.speeds, pmdgData });
    } else if (selected === 'fenix') copilot.onState(s);
  });
  fenix.on('connection', (v) => {
    log(`Interface Fenix ${v ? 'connectée' : 'déconnectée'}`);
    setStatus({ fenix: v });
  });
  fenix.on('screen', (side, xml) => { if (!demo && fenixSelected()) copilot.onMcduScreen(side, xml); });
  atcLat.on('state', (st) => { if (!demo && fenixSelected()) copilot.setAtcLat(st, atcLat); });
  atcLat.on('connection', (v) => { if (!v) copilot.setAtcLat(null, atcLat); });
  sim.start();
  fenix.start();
  atcLat.start();
}

function startDemo() {
  stopDemo();
  resetAircraft();
  demo = new DemoFlight();
  aircraft.demo = demo;
  copilot.phase = null;
  copilot.flight = {};
  copilot.paused = false;
  copilot.timeScale = demo.speed;
  copilot.settleMs = 0;
  copilot.mcduInfo = { td: null, sc: null, decel: null, lastScan: 0, onFpln: false };
  demo.on('state', (s) => copilot.onState(s));
  demo.on('screen', (side, xml) => copilot.onMcduScreen(side, xml));
  demo.on('finished', () => { copilot.info('Fin du vol de démonstration.'); setTimeout(stopDemo, 4000); });
  demo.start();
  setStatus({ demo: true });
  sendChecklists();
  copilot.info('Vol de démonstration lancé (accéléré). Les gestes du copilote ne touchent pas ton simulateur.');
}

function stopDemo() {
  if (!demo) return;
  demo.stop();
  demo.removeAllListeners();
  demo = null;
  aircraft.demo = null;
  copilot.timeScale = 1;
  copilot.settleMs = 8000;
  copilot.paused = true;
  resetAircraft();
  setStatus({ demo: false, recognized: false, aircraftProfile: null, aircraft: null });
}

// ---------- Beyond ATC ----------
function detectBeyond() {
  if (process.platform !== 'win32') return;
  exec('tasklist /FO CSV /NH', { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, out) => {
    if (err) return;
    copilot.setBeyondDetected(/beyond\s?atc/i.test(out));
  });
}

// ---------- voix : modèle hors ligne, servi en local ----------
let modelServer = null;
let modelPort = 0;
function startModelServer() {
  modelServer = http.createServer((req, res) => {
    if (req.url !== '/model.tar.gz' || !fs.existsSync(modelFile())) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/gzip', 'Access-Control-Allow-Origin': '*' });
    fs.createReadStream(modelFile()).pipe(res);
  });
  modelServer.listen(0, '127.0.0.1', () => { modelPort = modelServer.address().port; });
}

function download(url, dest, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 5) {
        res.resume();
        download(new URL(res.headers.location, url).toString(), dest, onProgress, redirects + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`HTTP ${res.statusCode}`)); return; }
      const total = Number(res.headers['content-length']) || 0;
      let got = 0;
      const tmp = dest + '.part';
      const out = fs.createWriteStream(tmp);
      res.on('data', (c) => { got += c.length; onProgress(total ? got / total : 0); });
      res.pipe(out);
      out.on('finish', () => out.close(() => { fs.renameSync(tmp, dest); resolve(); }));
      out.on('error', reject);
    }).on('error', reject);
  });
}

function registerShortcut() {
  globalShortcut.unregisterAll();
  const v = copilot && copilot.settings.voice;
  if (!v || !v.enabled || v.mode !== 'key' || !v.shortcut) return;
  try {
    const ok = globalShortcut.register(v.shortcut, () => send('voice:ptt', true));
    if (!ok) log(`Raccourci voix refusé : ${v.shortcut}`);
  } catch (e) {
    log(`Raccourci voix invalide : ${v.shortcut}`);
  }
}

// ---------- fenêtre ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1300,
    height: 860,
    minWidth: 980,
    minHeight: 680,
    backgroundColor: '#F3F5F9',
    title: 'Copilote Fenix',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, 'src', 'ui', 'index.html'));
  win.webContents.on('did-finish-load', () => {
    send('status', status);
    send('settings', copilotSafeSettings());
    send('speech:status', speechStatus());
    sendChecklists();
    send('atc', { mode: copilot.atc, detected: copilot.beyondDetected, atcLat: !!copilot.atcLat });
  });
  if (process.env.COPILOTE_SHOT) {
    // Outil de vérification : lance la démo puis enregistre une capture de la fenêtre.
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => startDemo(), 1500);
      const wait = Number(process.env.COPILOTE_SHOT_WAIT || 40000);
      setTimeout(async () => {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(process.env.COPILOTE_SHOT, img.toPNG());
        if (process.env.COPILOTE_SHOT_TAB) {
          await win.webContents.executeJavaScript(`document.querySelector('[data-tab=${process.env.COPILOTE_SHOT_TAB}]').click()`);
          await new Promise((r) => setTimeout(r, 500));
          const img2 = await win.webContents.capturePage();
          fs.writeFileSync(process.env.COPILOTE_SHOT.replace('.png', '-2.png'), img2.toPNG());
        }
        app.quit();
      }, wait);
    });
  }
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

app.on('second-instance', (_e, _argv, _cwd, data) => {
  if (data && data.version && data.version !== app.getVersion()) {
    log(`Version ${data.version} lancée : je me ferme pour lui laisser la place.`);
    app.quit();
    return;
  }
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.whenReady().then(async () => {
  if (!gotLock && !(await waitForLock())) { app.quit(); return; }
  openLog();
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'media'));
  voice = new Voice(userDir());
  wireCopilot();
  applyVoiceKey();
  setInterval(applyVoiceKey, 30000);
  startModelServer();
  createWindow();
  registerShortcut();
  detectBeyond();
  setInterval(detectBeyond, 20000);

  ipcMain.handle('cmd', (_e, c) => {
    if (fenixSelected()) return copilot.cmd(c);
    copilot.info(status.aircraftProfile === 'pmdg777' ? 'Utilise les commandes du panneau PMDG 777.' : 'Aucun Fenix reconnu pour cette commande.');
    return false;
  });
  ipcMain.handle('pmdg:command', (_e, key, value) => pmdgSdk.command(key, value));
  ipcMain.handle('pmdg:speeds', (_e, v1, vr) => {
    if (!pmdgSelected()) {
      return { ok: false, error: 'Charge un PMDG 777 dans le simulateur.' };
    }
    return pmdg.setSpeeds(v1, vr);
  });
  ipcMain.handle('changelog', () => { try { return require('./src/changelog.json'); } catch (e) { return []; } });

  // mises à jour : l'appli installée vérifie les nouvelles versions publiées sur GitHub (au lancement puis toutes les 4 h)
  if (app.isPackaged) {
    try {
      const { autoUpdater } = require('electron-updater');
      autoUpdater.on('update-downloaded', (i) => { log(`Mise à jour ${i.version} téléchargée`); send('update', { version: i.version }); });
      autoUpdater.on('error', (e) => log('Mise à jour : ' + (e && e.message ? e.message.split('\n')[0] : e)));
      // versions test : seulement si « Recevoir les versions test » est coché (les autres pilotes ne les voient pas)
      const channel = () => { const t = !!copilot.settings.testChannel; autoUpdater.allowPrerelease = t; autoUpdater.channel = t ? 'test' : 'latest'; autoUpdater.allowDowngrade = false; };
      channel();
      setInterval(channel, 60000);
      autoUpdater.checkForUpdates().catch(() => {});
      setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 4 * 3600000);
      ipcMain.handle('install-update', () => autoUpdater.quitAndInstall());
    } catch (e) { /* pas de mise à jour possible */ }
  }
  ipcMain.handle('answer', (_e, yes) => fenixSelected() && copilot.answer(!!yes));
  ipcMain.handle('checklist:start', (_e, id) => pmdgSelected() ? pmdgChecklists.start(id) : fenixSelected() && copilot.startChecklist(id));
  ipcMain.handle('checklist:answer', () => pmdgSelected() ? pmdgChecklists.answer() : fenixSelected() && copilot.checklistAnswer());
  ipcMain.handle('checklist:stop', () => pmdgSelected() ? pmdgChecklists.stop() : copilot.stopChecklist());
  ipcMain.handle('settings:update', (_e, s) => copilot.updateSettings(s));
  ipcMain.handle('flight:cancel', () => { resetAircraft(); return true; });
  ipcMain.handle('demo:start', () => startDemo());
  ipcMain.handle('demo:stop', () => stopDemo());
  ipcMain.handle('log:open', () => shell.showItemInFolder(logPath));
  ipcMain.handle('log:line', (_e, m) => log('[écran] ' + String(m).slice(0, 300)));
  ipcMain.handle('speech:status', () => speechStatus());
  ipcMain.handle('speech:test', async () => {
    const sp = copilot.settings.speech || {};
    if (!voice.ready) return { ok: false, error: 'Aucune clé Azure : ni dans l\'ATC, ni dans le copilote.' };
    try {
      const buf = await voice.speak('Copilot ready. Flight level three seven zero set. Gear up.', sp.voice || COPILOT_VOICES[0].id);
      send('speak', { text: 'test', audio: buf.toString('base64') });
      return { ok: true };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('voice:status', () => ({ ready: fs.existsSync(modelFile()), url: `http://127.0.0.1:${modelPort}/model.tar.gz` }));
  ipcMain.handle('voice:download', async () => {
    fs.mkdirSync(path.dirname(modelFile()), { recursive: true });
    let last = 0;
    await download(MODEL_URL, modelFile(), (p) => {
      if (p - last > 0.02 || p === 1) { last = p; send('voice:progress', p); }
    });
    log('Modèle vocal téléchargé');
    return true;
  });
  ipcMain.handle('voice:choose', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choisir le modèle vocal (.tar.gz)', filters: [{ name: 'Modèle Vosk', extensions: ['gz', 'tgz'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return false;
    fs.mkdirSync(path.dirname(modelFile()), { recursive: true });
    fs.copyFileSync(r.filePaths[0], modelFile());
    return true;
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  sim.stop();
  fenix.stop();
  atcLat.stop();
  if (modelServer) modelServer.close();
});

// Fermer la fenêtre arrête tout le logiciel (rien ne reste en arrière-plan).
app.on('window-all-closed', () => {
  app.quit();
  setTimeout(() => app.exit(0), 3000).unref();
});
