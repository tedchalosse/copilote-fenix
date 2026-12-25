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
const { AircraftSessionGate, fenixTitle, sharedSettingsPatch, readOnlyPrefs, patchReadOnlyPrefs } = require('./src/core/aircraft-session');
const { A350ReadOnly, identifyA350 } = require('./src/core/a350-readonly');
const { IFlyReadOnly, identifyIFly, is737Related } = require('./src/core/ifly-readonly');
const {A350GroundActions,safe:groundSafe,fresh:groundFresh}=require('./src/core/a350-ground-actions');
const {A350ManualDiagnostic}=require('./src/core/a350-manual-diagnostic');
const { SpeechOutput, engineFor, voiceForLocal } = require('./src/core/speech-output');
const {Assist,parseOFP,fetchOFP,identifyPMDG,is777Title,keyOf,MAX_BYTES}=require('./src/core/flight-assist');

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
const a350SettingsFile = () => path.join(userDir(), 'settings-a350-readonly.json');
const iflySettingsFile = () => path.join(userDir(), 'settings-ifly-max8-readonly.json');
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
const sim = new Sim(log,{isFenixTitle:recognized,isA350Title:title=>{if(is737Related(title))return false;const now=Date.now(),a=identifyA350(title,{titleAt:now,now});return a.recognized&&a.status!=='unsupported';}});
const fenix = new FenixApi(log);
const sessions=new AircraftSessionGate(sim,fenix);
let aircraft=null,fenixToken=null,identity=null,manualConfirmedTitle=null,a350Report=null,a350Prefs=null;
const a350=new A350ReadOnly();
const ifly=new IFlyReadOnly();let iflyReport=null,iflyPrefs=null;
let a350ActionLast='';
const a350Actions=new A350GroundActions(sim,{onChange:r=>{const key=JSON.stringify(r);if(key!==a350ActionLast){a350ActionLast=key;send('a350:actions',r);}}});
const a350Manual=new A350ManualDiagnostic(sim,{onChange:r=>send('a350:manual',r)});
const atcLat = new AtcLat(log);
const assist=new Assist();
let assistLast='',assistImportGeneration=0,assistImportBusy=false,assistVoiceState='',externalAtc=null;
let voice = null, localVoice = null, speechOutput = null;
let speechChain = Promise.resolve(), speechEpoch = 0, speechSignature = '';
function warmLocalVoice(){
  const sp=activeSettings().speech||{};
  if(sp.enabled && engineFor(sp)==='local' && localVoice?.status().ready && copilot?.state?.onGround!==false) {try{void Promise.resolve(localVoice.warm(voiceForLocal(sp))).catch(()=>{});}catch{}}
}

// Clé Azure : celle saisie dans le copilote, sinon celle de l'ATC installé sur ce PC.
function applyVoiceKey() {
  if (!voice || !copilot) return;
  const sp = activeSettings().speech || {};
  const next=engineFor(sp)+':'+(sp.enabled?'on':'off')+':'+(engineFor(sp)==='local'?sp.localVoice:sp.voice);if(next!==speechSignature){speechSignature=next;speechEpoch++;speechChain=Promise.resolve();localVoice?.stopWarm?.();warmLocalVoice();}
  if (sp.key) voice.setKey(sp.key, sp.region, 'copilote');
  else {
    const k = readAtcKey(app.getPath('appData'));
    if (k) voice.setKey(k.key, k.region, 'ATC');
    else if(usesReadOnlyPrefs()&&copilot.settings.speech?.key)voice.setKey(copilot.settings.speech.key,copilot.settings.speech.region,'copilote');
    else voice.setKey('', '', '');
  }
  send('speech:status', speechStatus());
}

function speechStatus() {
  const sp=activeSettings().speech||{},engine=engineFor(sp),local=localVoice?.status()||{};
  return { ready: !!speechOutput?.ready(sp), engine, source: engine==='local'?'local':voice?.source||'', error: engine==='local'?local.error||'':voice?.error||'', voices: COPILOT_VOICES, azureReady:!!voice?.ready, azureSource:voice?.source||'',azureError:voice?.error||'',local };
}
function sendSpeech(result,epoch,text,deadline=null){
  if(result && epoch===speechEpoch && engineFor(activeSettings().speech)===result.engine && (!deadline||Date.now()<=deadline)){
    send('speak',{text,audio:result.buf.toString('base64'),mime:result.mime,engine:result.engine,deadline});return true;
  }return false;
}
function speak(text) {
  const sp = {...(activeSettings().speech || {})};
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
let status = { sim: false, fenix: false, aircraft: null, recognized: false, demo: false, profileMode:'unknown' };
const fenixAllowed=()=>!!demo||sessions.active(fenixToken);
const usesReadOnlyPrefs=()=>!demo&&!!status.sim&&status.profileMode!=='fenix';
function activeSettings(){const base=copilot?.settings||{},prefs=status.profileMode==='ifly-readonly'?iflyPrefs:a350Prefs;return usesReadOnlyPrefs()&&prefs?{...base,...prefs}:base;}
function saveA350Prefs(){try{fs.writeFileSync(a350SettingsFile(),JSON.stringify(a350Prefs,null,2));}catch{log('Préférences consultatives non enregistrées.');}}
function saveIFlyPrefs(){try{fs.writeFileSync(iflySettingsFile(),JSON.stringify(iflyPrefs,null,2));}catch{log('Préférences iFly non enregistrées.');}}

function setStatus(patch) {
  status = { ...status, ...patch };
  send('status', status);
}

function recognized(title) {return !is737Related(title)&&!is777Title(title)&&fenixTitle(title,profile.match);}
// Advisory-only status; never passed to the flight engine, transport or ATC command APIs.
function refreshAssist(force=false){
  const allowed=!demo&&externalAtc===false&&(!fenixAllowed()||(copilot?.atc==='atclat'&&!copilot?.beyondDetected));
  assist.controller(allowed);
  const observation=assist.view();const v={...observation,fmsAvailable:observation.fmsAvailable&&!a350Actions.enabled&&!a350Manual.pending,voiceState:assistVoiceState};const k=JSON.stringify(v);
  if(force||k!==assistLast){assistLast=k;send('assist:state',v);}return v;
}
function assistVoiceSafe(plan){
  return !!plan&&!demo&&!sim.connected&&externalAtc!==true&&!(atcLat.connected&&atcLat.state?.snapshot?.telemetryFresh===true)&&
    keyOf(plan)===keyOf(assist.validPlan());
}
function stopOfflineBrief(){
  if(!sim.connected&&!demo){speechEpoch++;send('speech:reset',{});}
}
async function assistBrief(){
  const p=assist.validPlan(),sp={...(activeSettings().speech||{})};
  if(!assistVoiceSafe(p)||!assist.canSpeak()||!sp.enabled||!speechOutput?.ready(sp)){
    assistVoiceState='Lecture vocale non disponible : plan actuel, voix prête et MSFS non connecté requis.';refreshAssist(true);return;
  }
  if(!assist.markSpoken())return;
  const b=assist.view().briefing;if(!b)return;
  // The local worker deliberately expires a long synthesis after 15 seconds.
  // Read compact sequential sections while MSFS is disconnected. Existing
  // Fenix/A350 in-flight voice paths and their priority/deadlines are unchanged.
  const chunks=engineFor(sp)==='local'?b.chunks:[b.en],epoch=speechEpoch,generation=assistImportGeneration;
  let sent=0;
  try{
    for(const text of chunks){
      if(generation!==assistImportGeneration)return;
      if(epoch!==speechEpoch||!assistVoiceSafe(p)){assistVoiceState='Lecture arrêtée : contexte changé.';refreshAssist(true);return;}
      assistVoiceState='Lecture du briefing : '+(sent+1)+' / '+chunks.length;refreshAssist(true);
      const deadline=Date.now()+25000;
      const result=await speechOutput.speak(text,sp);
      if(generation!==assistImportGeneration)return;
      if(!assistVoiceSafe(p)||!sendSpeech(result,epoch,text,deadline)){assistVoiceState='Lecture devenue indisponible ; aucun ancien briefing envoyé.';refreshAssist(true);return;}
      sent++;
    }
    assistVoiceState='Briefing envoyé à la voix configurée.';
  }catch{if(generation!==assistImportGeneration)return;assistVoiceState='Synthèse '+(sent?'partielle':'indisponible')+' ; briefing écrit conservé.';}
  refreshAssist(true);
}
async function readOFPFile(file){
  const h=await fs.promises.open(file,'r');try{const st=await h.stat();if(!st.isFile()||st.size<2||st.size>MAX_BYTES)throw Error('Fichier invalide.');
    const b=Buffer.alloc(st.size+1);let n=0;while(n<b.length){const r=await h.read(b,n,b.length-n,n);if(!r.bytesRead)break;n+=r.bytesRead;}
    const after=await h.stat();if(n!==st.size||after.size!==st.size||after.mtimeMs!==st.mtimeMs)throw Error('Fichier modifié.');return parseOFP(b.subarray(0,n).toString('utf8'));
  }finally{await h.close();}
}

// Real Fenix engines are session-scoped, not reused across aircraft switches.
function buildCopilot(settings,token=null){
  let instance;
  const bound=sessions.transports(token);
  const ownLog=msg=>{if(instance===copilot&&(demo||sessions.active(token)))log(msg);};
  aircraft=new Aircraft({profile,fenix:bound.fenix,sim:bound.sim,log:ownLog});
  instance=new Copilot({aircraft,profile,settings,log:ownLog});
  copilot=instance;copilot.paused=true;fenixToken=token;
  if(!debrief)debrief=new Debrief({file:path.join(userDir(),'debriefs.json')});
  debrief.attach(instance);
  const safe=s=>({...s,speech:{...(s.speech||{}),key:s.speech&&s.speech.key?'__set__':''}});
  copilotSafeSettings=()=>safe(activeSettings());
  for(const ev of ['bubble','phase','pending','view','mcdu','checklist','atc','approach-monitor']){
    instance.on(ev,p=>{if(instance===copilot&&(demo||sessions.active(token)))send(ev,p);});
  }
  instance.on('settings',s=>{
    if(instance!==copilot)return;
    send('settings',safe(activeSettings()));saveSettings(s);registerShortcut();applyVoiceKey();
    if(!['auto','atclat'].includes(s.atcMode)){chartsLink.updateATC(null);refreshCharts();}
  });
  instance.on('bubble',b=>{if(instance===copilot&&(demo||sessions.active(token))&&b.en&&b.kind!=='atc')speak(b.en);});
}
function clearAircraftUi(){
  send('pending',null);send('checklist',null);send('phase',{phase:null});
  send('approach-monitor',{active:false,checks:[],state:'inactive'});
  send('speech:reset',{});speechEpoch++;speechChain=Promise.resolve();speechSignature='';localVoice?.stopWarm?.();
}
function retireCopilot(reason='interrupted'){
  const old=copilot,settings=old?.settings||loadSettings();
  sessions.revoke();fenixToken=null;
  if(old){old.paused=true;debrief?.finish(reason);debrief?.detach(old);old.removeAllListeners();old.cancelFlight();}
  buildCopilot(settings);
  clearAircraftUi();
}
function currentIdentityMode(info){
  if(!info?.title)return 'unknown';
  if(is737Related(info.title))return identifyIFly(info.title,info.titleAt,Date.now())?'ifly-readonly':'unsupported';
  if(identifyPMDG(info.title,info.titleAt,Date.now()))return 'pmdg-readonly';
  if(recognized(info.title))return 'fenix';
  const identified=identifyA350(info.title,{titleAt:info.titleAt,manualConfirmedTitle,now:Date.now()});
  return identified.status==='confirmed-v2'?'a350-confirmed':identified.status==='candidate'?'a350-candidate':'unsupported';
}
function adoptIdentity(info){
  if(identity?.epoch===info?.epoch&&identity?.title===info?.title&&status.profileMode!=='demo')return;
  identity=info;
  if(demo)return;
  assist.observe(null,'unknown');refreshAssist(true);
  // Every new identity/epoch revokes the old transport permanently.
  manualConfirmedTitle=null;a350.reset();a350Report=null;ifly.reset();iflyReport=null;a350Actions.reset('Identité changée : commandes désactivées.');a350Manual.reset();
  retireCopilot();
  chartsLink.invalidate('Avion changé ou identité à vérifier.');refreshCharts();
  const mode=currentIdentityMode(info);
  if(mode==='fenix'){
    const settings=copilot.settings;
    debrief?.detach(copilot);copilot.removeAllListeners();
    fenixToken=sessions.open(info.epoch);
    buildCopilot(settings,fenixToken);
    fenix.start();
  }else fenix.stop();
  setStatus({profileMode:mode,aircraft:info?.title||null,recognized:mode==='fenix'||mode==='ifly-readonly',fenix:mode==='fenix'&&fenix.connected});
  send('a350:state',null);send('ifly:state',null);send('settings',copilotSafeSettings());registerShortcut();applyVoiceKey();
}
function speakIFly(text){
  const sp={...(activeSettings().speech||{})};
  if(!text||!sp.enabled||!speechOutput?.ready(sp)||status.profileMode!=='ifly-readonly')return;
  const epoch=speechEpoch,aircraft=identity,deadline=Date.now()+4500;
  const p=speechOutput.speak(text,sp).catch(()=>null);
  speechChain=speechChain.then(()=>p).then(result=>{
    const f=sim.genericState,now=Date.now();
    if(status.profileMode==='ifly-readonly'&&sim.connected&&f&&aircraft&&aircraft.epoch===identity?.epoch&&aircraft?.title===identity?.title&&
      f.epoch===aircraft.epoch&&f.title===aircraft.title&&identifyIFly(f.title,f.titleAt,now)&&now>=f.t&&now-f.t<=1500)
      sendSpeech(result,epoch,text,deadline);
  });
}
function observeIFly(s){
  if(demo||status.profileMode!=='ifly-readonly')return;
  iflyReport=ifly.update(s,{now:Date.now(),connected:sim.connected,samples:sim.getIFlySamples(s?.epoch)});
  send('ifly:state',iflyReport);
  for(const e of iflyReport.events){
    send('bubble',{kind:e.kind,en:e.en,fr:e.fr,t:e.t});
    if(e.en)speakIFly(e.en);
  }
}
function observeAdvisory(s){
  if(demo||status.profileMode==='fenix'||status.profileMode==='pmdg-readonly')return;
  if(status.profileMode==='ifly-readonly'){observeIFly(s);return;}
  if(is737Related(s.title))return;
  a350Report=a350.update(s,{now:Date.now(),manualConfirmedTitle,paused:!!s.paused,connected:sim.connected});
  const found=a350Report.identity;
  const mode=found?.confirmed?'a350-confirmed':found?.status==='candidate'?'a350-candidate':(s.title?'unsupported':'unknown');
  if(mode!==status.profileMode||s.title!==status.aircraft)setStatus({profileMode:mode,aircraft:s.title||null,recognized:mode==='a350-confirmed',fenix:false});
  send('a350:state',a350Report);
  for(const e of a350Report.events||[]){
    const b={kind:e.kind==='advice'?'info':e.kind||'info',en:e.en||null,fr:e.fr||e.message,t:e.at||Date.now()};
    send('bubble',b);if(b.en)speak(b.en);
  }
}
function wireCopilot() {
  buildCopilot(loadSettings());
  let saved=null;try{saved=JSON.parse(fs.readFileSync(a350SettingsFile(),'utf8'));}catch{}
  a350Prefs=readOnlyPrefs(copilot.settings,saved);
  let savedIFly=null;try{savedIFly=JSON.parse(fs.readFileSync(iflySettingsFile(),'utf8'));}catch{}
  iflyPrefs=readOnlyPrefs(copilot.settings,savedIFly);
  sim.setLvars([...profile.watch, ...Object.values(GSX_VARS)]);
  sim.on('identity',adoptIdentity);
  sim.on('genericState',s=>{if(identity&&identity.epoch===s.epoch&&identity.title===s.title)identity={...identity,titleAt:s.titleAt};observeAdvisory(s);if(!demo){assist.observe(s,status.profileMode);refreshAssist();}});
  sim.on('connection',v=>{
    log('Simulateur '+(v?'connecté':'déconnecté'));setStatus({sim:v});
    if(!v&&!demo&&status.profileMode!=='unknown')adoptIdentity({title:'',titleAt:0,epoch:null,reason:'déconnecté'});
    if(!v){assist.observe(null,'unknown');refreshAssist(true);}
  });
  sim.on('state',s=>{
    if(demo||!fenixAllowed()||!recognized(s.title))return;
    if(status.profileMode!=='fenix'||s.title!==status.aircraft)return;
    if(copilot.paused){copilot.paused=false;registerShortcut();detectBeyond();}
    debrief.observe(s,{recognized:true,demo:false});copilot.onState(s);
  });
  fenix.on('connection',v=>{
    log('Interface Fenix '+(v?'connectée':'déconnectée'));
    setStatus({fenix:status.profileMode==='fenix'&&v});
    if(!v&&!demo)copilot.approachMonitor?.reset();
  });
  fenix.on('screen',(side,xml)=>{if(!demo&&fenixAllowed())copilot.onMcduScreen(side,xml);});
  atcLat.on('state',st=>{if(!demo&&fenixAllowed()){copilot.setAtcLat(st,atcLat);if(copilot.atc==='atclat'||copilot.settings.atcMode==='auto')chartsLink.updateATC(st);else chartsLink.updateATC(null);refreshCharts();}});
  atcLat.on('connection',v=>{if(!v&&fenixAllowed()){copilot.setAtcLat(null,atcLat);chartsLink.updateATC(null);refreshCharts();}});
  // Reuse the existing local polling connection. Neither advisory module initiates a request to ATC.
  atcLat.on('state',st=>{assist.observeATC(st);refreshAssist();});atcLat.on('connection',v=>{if(!v){assist.observeATC(null);refreshAssist(true);}});
  setInterval(()=>refreshAssist(),1000).unref();
  setInterval(()=>{if(status.profileMode==='ifly-readonly'&&(!sim.genericState||Date.now()-sim.genericState.t>1500))observeIFly(sim.genericState);},1000).unref();
  setInterval(()=>refreshCharts(),1000).unref();setInterval(()=>a350Actions.tick(),250).unref();sim.start();atcLat.start();
}
function startDemo() {
  // A350/unknown connected aircraft never use the Fenix demonstration
  // controller; the existing demo remains available offline or in Fenix.
  if(sim.connected&&(status.profileMode.startsWith('a350')||status.profileMode==='pmdg-readonly'||status.profileMode==='ifly-readonly'))return {ok:false,error:'Démonstration Fenix indisponible sur cet avion.'};
  assistImportGeneration++;assist.observe(null,'demo');refreshAssist(true);
  stopDemo();a350Actions.reset();retireCopilot();fenix.stop();
  chartsLink.invalidate('Mode démonstration : aucun plan ATC réel comparé.');refreshCharts();
  demo=new DemoFlight();
  aircraft.demo=demo;copilot.paused=false;copilot.timeScale=demo.speed;copilot.settleMs=0;
  demo.on('state',s=>{debrief.observe(s,{recognized:true,demo:true});copilot.onState(s);});
  demo.on('screen',(side,xml)=>copilot.onMcduScreen(side,xml));
  const thisDemo=demo;demo.on('finished',()=>{if(demo!==thisDemo)return;debrief?.finish('demo');copilot.info('Fin du vol de démonstration.');setTimeout(()=>{if(demo===thisDemo)stopDemo();},4000);});
  demo.start();setStatus({demo:true,profileMode:'demo'});registerShortcut();send('settings',copilotSafeSettings());applyVoiceKey();
  copilot.info('Vol de démonstration lancé (accéléré). Les gestes du copilote ne touchent pas ton simulateur.');
  return {ok:true};
}
function stopDemo(){
  if(!demo)return;
  const formerAircraft=aircraft;
  debrief?.finish('demo');demo.stop();demo.removeAllListeners();demo=null;
  // Retire the demo instance before any real Fenix capability can exist.
  formerAircraft.demo=null;setStatus({demo:false});
  adoptIdentity(identity||{title:'',titleAt:0,epoch:null,reason:'fin de démonstration'});
}

// ---------- Beyond ATC ----------
function detectBeyond() {
  if (process.platform !== 'win32') return;
  exec('tasklist /FO CSV /NH', { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, out) => {
    if (err){externalAtc=null;refreshAssist();return;}
    externalAtc=/beyond\s?atc/i.test(out);
    if(fenixAllowed())copilot.setBeyondDetected(/beyond\s?atc/i.test(out));
    refreshAssist();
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
  if (!fenixAllowed() || !v || !v.enabled || v.mode !== 'key' || !v.shortcut) return;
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
    title: 'Copilote MSFS 2024',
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
    send('a350:state',a350Report);send('ifly:state',iflyReport);send('a350:actions',a350Actions.snapshot());send('a350:manual',a350Manual.snapshot());
    send('checklists', CHECKLISTS.map((c) => ({ id: c.id, name: c.name, count: c.items.length })));
    send('atc', { mode: copilot.atc, detected: copilot.beyondDetected, atcLat: !!copilot.atcLat });
    refreshCharts(true);refreshAssist(true);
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

  ipcMain.handle('cmd', (_e, c) => fenixAllowed()?copilot.cmd(c):false);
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
  ipcMain.handle('answer', (_e, yes) => fenixAllowed()?copilot.answer(!!yes):false);
  ipcMain.handle('checklist:start', (_e, id) => fenixAllowed()?copilot.startChecklist(id):false);
  ipcMain.handle('checklist:answer', (_e,input) => fenixAllowed()?copilot.checklistAnswer(input):false);
  ipcMain.handle('checklist:stop', () => fenixAllowed()?copilot.stopChecklist():false);
  ipcMain.handle('settings:update', (_e,s) => {
    if(!usesReadOnlyPrefs())return copilot.updateSettings(s);
    const patch=sharedSettingsPatch(s);
    if(status.profileMode==='ifly-readonly'){iflyPrefs=patchReadOnlyPrefs(iflyPrefs,patch);saveIFlyPrefs();}
    else{a350Prefs=patchReadOnlyPrefs(a350Prefs,patch);saveA350Prefs();}
    // Update preference is app-wide; all Fenix automation/audio preferences
    // are untouched when the pilot adjusts voice/sounds in A350 mode.
    if(typeof patch.testChannel==='boolean')copilot.updateSettings({testChannel:patch.testChannel});
    else{send('settings',copilotSafeSettings());applyVoiceKey();}
    return true;
  });
  ipcMain.handle('flight:cancel', () => { if(!fenixAllowed())return false;assistImportGeneration++;assist.clear();refreshAssist(true);debrief?.finish('cancelled');chartsLink.invalidate();refreshCharts();return copilot.cancelFlight(); });
  ipcMain.handle('debrief:get',()=>debrief?.snapshot());
  ipcMain.handle('charts:status',()=>chartsLink.view());
  ipcMain.handle('charts:clear',()=>{chartsLink.clear(); refreshCharts(true); return {ok:true};});
  ipcMain.handle('charts:choose',async()=>{
    if((sim.connected&&!fenixAllowed())||demo)return {ok:false,error:'La comparaison LAT Charts est actuellement réservée au profil Fenix connecté.'};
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
  ipcMain.handle('assist:status',e=>trustedSpeechEvent(e)?refreshAssist():null);
  ipcMain.handle('assist:clear',e=>{if(!trustedSpeechEvent(e))return {ok:false};assistImportGeneration++;stopOfflineBrief();assist.clear();assistVoiceState='';refreshAssist(true);return {ok:true};});
  ipcMain.handle('assist:monitor', (e,enable)=>{if(!trustedSpeechEvent(e)||typeof enable!=='boolean'||demo)return {ok:false};refreshAssist();if(enable&&!assist.arm())return {ok:false};if(!enable)assist.disarm();refreshAssist(true);return {ok:true};});
  ipcMain.handle('assist:fms', (e,value)=>{if(!trustedSpeechEvent(e)||demo||a350Actions.enabled||a350Manual.pending)return {ok:false};const ok=assist.recordFms(value);refreshAssist(true);return {ok};});
  ipcMain.handle('assist:read', e=>{if(!trustedSpeechEvent(e))return {ok:false};void assistBrief();return {ok:true};});
  ipcMain.handle('assist:import',async(e,args)=>{
    if(!trustedSpeechEvent(e)||demo||assistImportBusy||!args||!['simbrief','file'].includes(args.kind))return {ok:false,error:'Import non disponible.'};
    stopOfflineBrief();const generation=++assistImportGeneration;assistImportBusy=true;
    try{
      let p;
      if(args.kind==='file'){
        const r=await dialog.showOpenDialog(win,{title:'OFP JSON de SimBrief',filters:[{name:'JSON SimBrief',extensions:['json']}],properties:['openFile']});
        if(r.canceled||!r.filePaths?.[0])return {ok:false,canceled:true};p=await readOFPFile(r.filePaths[0]);
      }else p=await fetchOFP(args.pilot);
      if(generation!==assistImportGeneration||demo)return {ok:false,canceled:true};
      assist.load(p);assistVoiceState='';refreshAssist(true);if(args.voice===true)void assistBrief();return {ok:true};
    }catch{return {ok:false,error:'OFP indisponible, illisible ou périmé. Vérifie ton identifiant / fichier et le vol généré dans SimBrief.'};}
    finally{assistImportBusy=false;}
  });
  ipcMain.handle('a350:confirmV2',(e)=>{
    if(!trustedSpeechEvent(e)||demo||!identity?.title||Date.now()-identity.titleAt>1500||status.profileMode!=='a350-candidate')return {ok:false};
    const current=identifyA350(identity.title,{titleAt:identity.titleAt,now:Date.now()});
    if(!current.recognized||current.status!=='candidate')return {ok:false};
    manualConfirmedTitle=identity.title;return {ok:true};
  });
  const verifiedA350=()=>!demo&&sim.connected&&status.profileMode==='a350-confirmed'&&identity?.title&&Date.now()-identity.titleAt<=1500&&a350Report?.identity?.confirmed===true;
  ipcMain.handle('a350:groundEnable',e=>{
    if(!trustedSpeechEvent(e)||!verifiedA350()||a350Manual.pending||!groundSafe(sim.genericState)||!groundFresh(sim.genericState,Date.now()))return {ok:false,error:'A350-900 V2 confirmé requis, termine la capture manuelle.'};
    return {ok:a350Actions.enable(identity.epoch,identity.title),error:'Parking et identité fraîche requis.'};
  });
  ipcMain.handle('a350:groundStop',e=>{if(!trustedSpeechEvent(e))return {ok:false};a350Actions.reset('Arrêt demandé par le pilote.',true);return {ok:true};});
  ipcMain.handle('a350:groundTest',(e,target)=>({ok:!!trustedSpeechEvent(e)&&!!verifiedA350()&&typeof target==='boolean'&&a350Actions.test('nav',target)}));
  ipcMain.handle('a350:groundVisual',(e,yes)=>({ok:!!trustedSpeechEvent(e)&&!!verifiedA350()&&typeof yes==='boolean'&&a350Actions.confirmVisual(yes)}));
  ipcMain.handle('a350:groundPrepare',e=>({ok:!!trustedSpeechEvent(e)&&!!verifiedA350()&&a350Actions.prepare()}));
  ipcMain.handle('a350:manualBefore',async(e,kind)=>({ok:!!trustedSpeechEvent(e)&&!!verifiedA350()&&!a350Actions.enabled&&await a350Manual.before(kind,identity.epoch,identity.title)}));
  ipcMain.handle('a350:manualAfter',async(e)=>({ok:!!trustedSpeechEvent(e)&&!!verifiedA350()&&!a350Actions.enabled&&await a350Manual.after()}));
  ipcMain.handle('a350:manualCancel',e=>{if(!trustedSpeechEvent(e))return {ok:false};a350Manual.cancel();return {ok:true};});
  ipcMain.handle('a350:diagnostic',async(e)=>{
    if(!trustedSpeechEvent(e)||demo||!(a350Report?.identity?.confirmed||a350Report?.identity?.status==='candidate'))return {ok:false,error:'A350-900 non observé.'};
    const epoch=identity?.epoch;
    const entry=a350Report.diagnostic;
    const diagnostic={profile:'iniBuilds A350-900 V2 · lecture seule par défaut / NAV expérimental',version:app.getVersion(),generatedAt:new Date().toISOString(),diagnostic:entry,groundLightTests:a350Actions.snapshot(),manualObservations:a350Manual.snapshot().records,fmsObservation:assist.view().fms,inputEvents:sim.inputDiagnostics()};
    try{
      const r=await dialog.showSaveDialog(win,{title:'Exporter le diagnostic A350 sans données personnelles',defaultPath:'Copilote-A350-diagnostic.json',filters:[{name:'JSON',extensions:['json']}]});
      if(r.canceled||!r.filePath)return {ok:false,canceled:true};
      if(identity?.epoch!==epoch||demo)return {ok:false,error:'Avion changé : relance le diagnostic.'};
      diagnostic.inputEventNames=await sim.enumerateInputsReadOnly(epoch);
      if(identity?.epoch!==epoch||demo)return {ok:false,error:'Avion changé : diagnostic abandonné.'};
      fs.writeFileSync(r.filePath,JSON.stringify(diagnostic,null,2),'utf8');return {ok:true};
    }catch{return {ok:false,error:'Export du diagnostic impossible.'};}
  });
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
    const sp = {...(activeSettings().speech || {})},epoch=speechEpoch;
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
  a350Actions.reset();localVoice?.close();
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
