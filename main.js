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
const { Debrief } = require('./src/core/debrief');
const { ChartsLink } = require('./src/core/charts-link');
const chartsLink = new ChartsLink();
let chartsLast = '';
function refreshCharts(force=false) {const v=chartsLink.view();const k=JSON.stringify(v);if(force||k!==chartsLast){chartsLast=k;send('charts:state',v);}return v;}
const { DemoFlight } = require('./src/core/demo');
const profile = require('./src/profiles/fenix-a320.json');
const { GSX_VARS } = require('./src/core/gsx');
const { AtcLat } = require('./src/core/atc-lat');
const { Voice, COPILOT_VOICES, readAtcKey } = require('./src/core/voice');
const { openGuidePage } = require('./src/core/azure-guide');
const { LocalVoice } = require('./src/core/local-voice');
const { SpeechOutput, engineFor, voiceForLocal } = require('./src/core/speech-output');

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
let debrief = null;
let logStream = null;
let logPath = '';

function log(msg) {
  try { debrief?.gesture(msg); } catch {}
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
const aircraft = new Aircraft({ profile, fenix, sim, log });
const atcLat = new AtcLat(log);
let voice = null, localVoice = null, speechOutput = null;
let speechChain = Promise.resolve(), speechEpoch = 0, speechSignature = '';
function warmLocalVoice(){
  const sp=copilot?.settings?.speech||{};
  if(sp.enabled && engineFor(sp)==='local' && localVoice?.status().ready && copilot?.state?.onGround!==false) {try{void Promise.resolve(localVoice.warm(voiceForLocal(sp))).catch(()=>{});}catch{}}
}

// Clé Azure : celle saisie dans le copilote, sinon celle de l'ATC installé sur ce PC.
function applyVoiceKey() {
  if (!voice || !copilot) return;
  const sp = copilot.settings.speech || {};
  const next=engineFor(sp)+':'+(sp.enabled?'on':'off')+':'+(engineFor(sp)==='local'?sp.localVoice:sp.voice);if(next!==speechSignature){speechSignature=next;speechEpoch++;speechChain=Promise.resolve();localVoice?.stopWarm?.();warmLocalVoice();}
  if (sp.key) voice.setKey(sp.key, sp.region, 'copilote');
  else {
    const k = readAtcKey(app.getPath('appData'));
    if (k) voice.setKey(k.key, k.region, 'ATC');
    else voice.setKey('', '', '');
  }
  send('speech:status', speechStatus());
}

function speechStatus() {
  const sp=copilot?.settings?.speech||{},engine=engineFor(sp),local=localVoice?.status()||{};
  return { ready: !!speechOutput?.ready(sp), engine, source: engine==='local'?'local':voice?.source||'', error: engine==='local'?local.error||'':voice?.error||'', voices: COPILOT_VOICES, azureReady:!!voice?.ready, azureSource:voice?.source||'',azureError:voice?.error||'',local };
}
function sendSpeech(result,epoch,text,deadline=null){
  if(result && epoch===speechEpoch && engineFor(copilot?.settings?.speech)===result.engine && (!deadline||Date.now()<=deadline)){
    send('speak',{text,audio:result.buf.toString('base64'),mime:result.mime,engine:result.engine,deadline});return true;
  }return false;
}
function speak(text) {
  const sp = {...(copilot.settings.speech || {})};
  if (!sp.enabled || !speechOutput?.ready(sp) || !text) return;
  const epoch=speechEpoch;
  const critical=/^(One hundred knots|V1|Rotate|Positive climb|Gear up\?|Go around|Reverse green)$/i.test(text.trim());
  const deadline=engineFor(sp)==='local'?Date.now()+(critical?4500:15000):null;
  // Synthesis is asynchronous and never blocks the flight control/event path.
  // LocalVoice bounds its independent worker queue; it never falls back to Azure.
  const p = speechOutput.speak(text,sp).catch(() => { log('Voix : synthèse indisponible.'); send('speech:status', speechStatus()); return null; });
  speechChain = speechChain.then(() => p).then(result => {sendSpeech(result,epoch,text,deadline);});
}
let copilot = null;
let copilotSafeSettings = () => ({});
let demo = null;
let status = { sim: false, fenix: false, aircraft: null, recognized: false, demo: false };

function setStatus(patch) {
  status = { ...status, ...patch };
  send('status', status);
}

function recognized(title) {
  const t = String(title || '').toLowerCase();
  return profile.match.some((m) => t.includes(m));
}

function wireCopilot() {
  copilot = new Copilot({ aircraft, profile, settings: loadSettings(), log });
  debrief = new Debrief({ file: path.join(userDir(),'debriefs.json') });
  debrief.attach(copilot);
  const safe = (s) => ({ ...s, speech: { ...(s.speech || {}), key: s.speech && s.speech.key ? '__set__' : '' } });
  for (const ev of ['bubble', 'phase', 'pending', 'view', 'mcdu', 'checklist', 'atc', 'approach-monitor']) {
    copilot.on(ev, (p) => send(ev, p));
  }
  copilot.on('settings', (s) => send('settings', safe(s)));
  copilotSafeSettings = () => safe(copilot.settings);
  copilot.on('settings', (s) => { saveSettings(s); registerShortcut(); applyVoiceKey(); if(!['auto','atclat'].includes(s.atcMode)){chartsLink.updateATC(null);refreshCharts();} });
  copilot.on('bubble', (b) => { if (b.en && b.kind !== 'atc') speak(b.en); });

  sim.setLvars([...profile.watch, ...Object.values(GSX_VARS)]);
  sim.on('connection', (v) => {
    log(`Simulateur ${v ? 'connecté' : 'déconnecté'}`);
    setStatus({ sim: v });
    if (!v && !demo) { copilot.paused = true; copilot._dropQuestions?.(()=>true); copilot.approachMonitor?.reset(); if(copilot.checklist)copilot.stopChecklist(); debrief?.finish('interrupted'); send('approach-monitor',{active:false,checks:[],state:'inactive'}); }
  });
  sim.on('state', (s) => {
    if (demo) return;
    const ok = recognized(s.title);
    if (ok !== status.recognized || s.title !== status.aircraft) setStatus({ recognized: ok, aircraft: s.title });
    copilot.paused = !ok;
    debrief.observe(s,{recognized:ok,demo:false});
    copilot.onState(s);
  });
  fenix.on('connection', (v) => {
    log(`Interface Fenix ${v ? 'connectée' : 'déconnectée'}`);
    setStatus({ fenix: v });
    if(!v&&!demo)copilot.approachMonitor?.reset();
  });
  fenix.on('screen', (side, xml) => { if (!demo) copilot.onMcduScreen(side, xml); });
  atcLat.on('state', (st) => { if (!demo) { copilot.setAtcLat(st, atcLat); if(copilot.atc==='atclat' || copilot.settings.atcMode==='auto') chartsLink.updateATC(st); else chartsLink.updateATC(null); refreshCharts(); } });
  atcLat.on('connection', (v) => { if (!v) { copilot.setAtcLat(null, atcLat); chartsLink.updateATC(null); refreshCharts(); } });
  setInterval(()=>refreshCharts(),1000).unref();
  sim.start();
  fenix.start();
  atcLat.start();
}

function startDemo() {
  stopDemo();
  chartsLink.invalidate('Mode démonstration : aucun plan ATC réel comparé.'); refreshCharts();
  copilot._dropQuestions?.(()=>true);copilot.approachMonitor?.reset();if(copilot.checklist)copilot.stopChecklist();
  demo = new DemoFlight();
  aircraft.demo = demo;
  copilot.phase = null;
  copilot.flight = {};
  copilot.paused = false;
  copilot.timeScale = demo.speed;
  copilot.settleMs = 0;
  copilot.mcduInfo = { td: null, sc: null, decel: null, lastScan: 0, onFpln: false };
  demo.on('state', (s) => { debrief.observe(s,{recognized:true,demo:true}); copilot.onState(s); });
  demo.on('screen', (side, xml) => copilot.onMcduScreen(side, xml));
  demo.on('finished', () => { debrief?.finish('demo'); copilot.info('Fin du vol de démonstration.'); setTimeout(stopDemo, 4000); });
  demo.start();
  setStatus({ demo: true });
  copilot.info('Vol de démonstration lancé (accéléré). Les gestes du copilote ne touchent pas ton simulateur.');
}

function stopDemo() {
  if (!demo) return;
  debrief?.finish('demo');
  copilot._dropQuestions?.(()=>true);copilot.approachMonitor?.reset();if(copilot.checklist)copilot.stopChecklist();copilot.paused=true;
  demo.stop();
  demo.removeAllListeners();
  demo = null;
  aircraft.demo = null;
  copilot.timeScale = 1;
  copilot.settleMs = 8000;
  copilot.phase = null;
  copilot.flight = {};
  setStatus({ demo: false });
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
    send('checklists', CHECKLISTS.map((c) => ({ id: c.id, name: c.name, count: c.items.length })));
    send('atc', { mode: copilot.atc, detected: copilot.beyondDetected, atcLat: !!copilot.atcLat });
    refreshCharts(true);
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
  // Pas d’ouverture d'URI arbitraires depuis le renderer. Le guide Azure
  // utilise exclusivement la liste fixe de pages HTTPS via speech:guide.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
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
  localVoice = new LocalVoice(userDir());
  speechOutput = new SpeechOutput(voice,localVoice);
  wireCopilot();
  applyVoiceKey();
  setInterval(applyVoiceKey, 30000);
  startModelServer();
  createWindow();
  registerShortcut();
  detectBeyond();
  setInterval(detectBeyond, 20000);

  ipcMain.handle('cmd', (_e, c) => copilot.cmd(c));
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
  ipcMain.handle('answer', (_e, yes) => copilot.answer(!!yes));
  ipcMain.handle('checklist:start', (_e, id) => copilot.startChecklist(id));
  ipcMain.handle('checklist:answer', (_e,input) => copilot.checklistAnswer(input));
  ipcMain.handle('checklist:stop', () => copilot.stopChecklist());
  ipcMain.handle('settings:update', (_e, s) => copilot.updateSettings(s));
  ipcMain.handle('flight:cancel', () => { debrief?.finish('cancelled'); chartsLink.invalidate(); refreshCharts(); return copilot.cancelFlight(); });
  ipcMain.handle('debrief:get',()=>debrief?.snapshot());
  ipcMain.handle('charts:status',()=>chartsLink.view());
  ipcMain.handle('charts:clear',()=>{chartsLink.clear(); refreshCharts(true); return {ok:true};});
  ipcMain.handle('charts:choose',async()=>{
    if(demo)return {ok:false,error:'Arrête la démonstration pour comparer le plan réel.'};
    try {
      const r=await dialog.showOpenDialog(win,{title:'Choisir un export LAT Charts',filters:[{name:'Plan LAT Charts JSON',extensions:['json']}],properties:['openFile']});
      if(r.canceled||!r.filePaths?.[0])return {ok:false,canceled:true};
      await chartsLink.importFile(r.filePaths[0]);refreshCharts(true);return {ok:true};
    } catch {return {ok:false,error:'Plan LAT Charts invalide ou illisible. Réexporte le plan depuis LAT Charts 0.4.'};}
  });
  ipcMain.handle('demo:start', () => startDemo());
  ipcMain.handle('demo:stop', () => stopDemo());
  ipcMain.handle('log:open', () => shell.showItemInFolder(logPath));
  ipcMain.handle('log:line', (_e, m) => log('[écran] ' + String(m).slice(0, 300)));
  ipcMain.handle('speech:status', () => speechStatus());
  ipcMain.handle('speech:guide', (e, page) => {
    if (!win || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) return { ok:false };
    return openGuidePage(page, url => shell.openExternal(url));
  });
  const trustedSpeechEvent=e=>!!win&&e.sender===win.webContents&&e.senderFrame===win.webContents.mainFrame;
  ipcMain.handle('speech:localInstall',async(e)=>{
    if(!trustedSpeechEvent(e))return {ok:false,error:'Action non autorisée.'};
    // Only a user click invokes this handler. No download on startup / selection.
    try {const result=await localVoice.install(()=>send('speech:status',speechStatus()));if(result?.ok)warmLocalVoice();return result;}
    catch {return {ok:false,error:'Installation locale impossible.'};}
    finally {send('speech:status',speechStatus());}
  });
  ipcMain.handle('speech:localCancel',(e)=>{
    if(!trustedSpeechEvent(e))return {ok:false};
    localVoice.cancel();send('speech:status',speechStatus());return {ok:true};
  });
  ipcMain.handle('speech:test', async (e) => {
    if(!trustedSpeechEvent(e))return {ok:false,error:'Action non autorisée.'};
    const sp = {...(copilot.settings.speech || {})},epoch=speechEpoch;
    if (!speechOutput.ready(sp)) return { ok: false, error: engineFor(sp)==='local'?'Installe d’abord le pack vocal local.':'Aucune clé Azure : ni dans l’ATC, ni dans le copilote.' };
    try {
      const sample=engineFor(sp)==='local'?'One hundred knots. V one. Rotate. Positive climb. Gear up.':'Copilot ready. Flight level three seven zero set. Gear up.';
      const result=await speechOutput.speak(sample,sp);
      return sendSpeech(result,epoch,'test')?{ok:true}:{ok:false,error:'Voix non disponible ou moteur changé.'};
    } catch {send('speech:status',speechStatus());return {ok:false,error:speechStatus().error||'Synthèse vocale impossible.'};}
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
  localVoice?.close();
  debrief?.finish('closed');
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
