'use strict';
const api = window.copilote;
const $ = (id) => document.getElementById(id);
const PHASES = [
  ['PARKED', 'Parking'], ['TAXI_OUT', 'Roulage'], ['TAKEOFF', 'Décollage'], ['CLIMB', 'Montée'], ['CRUISE', 'Croisière'],
  ['DESCENT', 'Descente'], ['APPROACH', 'Approche'], ['LANDING', 'Atterrissage'], ['TAXI_IN', 'Arrivée'],
];
let settings = null;
let status = {};
let pendingTimer = null;

const AVATAR = `<svg class="avatar" viewBox="0 0 40 40" aria-hidden="true">
  <circle cx="20" cy="20" r="19" fill="#0B2353"/>
  <circle cx="20" cy="23" r="10" fill="#F2D2B6"/>
  <path d="M8 17 Q20 5 32 17 L32 19 L8 19 Z" fill="#13306B"/>
  <rect x="7" y="17" width="26" height="3" rx="1.5" fill="#0A1A3F"/>
  <rect x="17" y="10" width="6" height="3" rx="1" fill="#D52B1E"/>
  <circle cx="16.5" cy="23" r="1.3" fill="#0B2353"/><circle cx="23.5" cy="23" r="1.3" fill="#0B2353"/>
  <path d="M16 27 Q20 30 24 27" stroke="#0B2353" stroke-width="1.4" fill="none" stroke-linecap="round"/>
  <path d="M9 22 Q8 28 12 30" stroke="#E8ECF2" stroke-width="2" fill="none"/><circle cx="12.5" cy="30" r="1.6" fill="#E8ECF2"/>
</svg>`;

// ---------- onglets ----------
document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.id === 'page-' + b.dataset.tab));
}));

// ---------- phases ----------
$('phases').innerHTML = PHASES.map(([id, fr]) => `<div data-p="${id}">${fr}</div>`).join('');
function showPhase(p) {
  const idx = PHASES.findIndex(([id]) => id === p);
  document.querySelectorAll('#phases div').forEach((d, i) => {
    d.classList.toggle('now', i === idx);
    d.classList.toggle('done', idx >= 0 && i < idx);
  });
}

// ---------- bulles ----------
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function addBubble(b, mine = false) {
  const feed = $('feed');
  const time = new Date(b.t || Date.now()).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const el = document.createElement('div');
  el.className = `msg ${mine ? 'me' : b.kind}`;
  const en = b.en ? `<div class="en">${esc(b.en)}<span class="time">${time}</span></div>` : '';
  const fr = b.fr ? `<div class="fr">${esc(b.fr)}${b.en ? '' : `<span class="time">${time}</span>`}</div>` : '';
  el.innerHTML = `${mine ? '' : AVATAR}<div class="bubble">${en}${fr}</div>`;
  feed.appendChild(el);
  while (feed.children.length > 120) feed.removeChild(feed.firstChild);
  feed.scrollTop = feed.scrollHeight;
  const voiced = b.en && b.kind !== 'atc' && settings && settings.speech && settings.speech.enabled && speechReady;
  if (!mine && !voiced && settings && settings.sounds) window.CopiloteSounds.play(b.kind);
}

// ---------- question en attente ----------
function showPending(p) {
  clearInterval(pendingTimer);
  const box = $('pending');
  if (!p) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  $('pendingEn').textContent = `« ${p.en} »`;
  $('pendingFr').textContent = p.auto ? `${p.fr} Sans réponse, je le fais.` : p.mustAnswer ? `${p.fr} J'attends ta réponse.` : p.fr;
  $('pendingLabel').textContent = p.mustAnswer ? 'J\'ATTENDS TON FEU VERT' : 'EN ATTENTE DE TA RÉPONSE';
  const ring = $('pendingRing');
  if (!p.deadline) {
    ring.classList.add('wait');
    $('pendingSec').textContent = '…';
    ring.style.setProperty('--p', '100%');
    return;
  }
  ring.classList.remove('wait');
  const total = Math.max(1, p.deadline - Date.now());
  const tick = () => {
    const left = Math.max(0, p.deadline - Date.now());
    $('pendingSec').textContent = `${Math.ceil(left / 1000)} s`;
    ring.style.setProperty('--p', `${(left / total) * 100}%`);
  };
  tick();
  pendingTimer = setInterval(tick, 200);
}
$('yesBtn').addEventListener('click', () => api.answer(true));
$('noBtn').addEventListener('click', () => api.answer(false));

// ---------- ordres ----------
function sendCmd(cmd, label, spoken) {
  addBubble({ en: label || cmd, fr: spoken ? `entendu : « ${spoken} »` : null, t: Date.now() }, true);
  api.cmd(cmd);
}
document.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('click', () => {
  b.classList.add('flash');
  setTimeout(() => b.classList.remove('flash'), 250);
  const t = b.textContent.trim();
  sendCmd(b.dataset.cmd, b.closest('.five') ? `Flaps ${t}` : (t === 'MED' || t === 'MAX') ? `Autobrake ${t}` : t);
}));

// ---------- état de l'avion ----------
const tileDefs = [
  ['Train', (v) => (v.gear === 'down' ? 'Sorti' : 'Rentré')],
  ['Volets', (v) => v.flapsName],
  ['Spoilers', (v) => (v.spoilersArmed ? 'Armés' : 'Désarmés')],
  ['Altimètre', (v) => (v.baroStd === null ? '—' : v.baroStd ? 'STD' : v.qnh ? `QNH ${Math.round(v.qnh)}` : 'QNH')],
  ['Phares atterr.', (v) => ({ on: 'On', off: 'Off', retract: 'Rentrés' }[v.landingLights] || '—')],
  ['Seat belts', (v) => (v.seatbelts ? 'On' : 'Off')],
  ['Autobrake', (v) => v.autobrake || '—'],
  ['APU', (v) => (v.apuAvail ? 'Disponible' : v.apuMaster ? 'Master on' : 'Off')],
  ['FCU altitude', (v) => (v.fcuAlt ? `${Math.round(v.fcuAlt)} ft` : '—')],
  ['V1 / VR / V2', (v) => (v.v1 ? `${v.v1} / ${v.vr} / ${v.v2}` : '—')],
];
$('tiles').innerHTML = tileDefs.map(([k], i) => `<div class="tile"><div class="k">${k}</div><div class="v" id="tile${i}">—</div></div>`).join('');
const GSX_ROWS = [['refueling', 'Avitaillement'], ['catering', 'Catering'], ['boarding', 'Embarquement'], ['departure', 'Repoussage'], ['deboarding', 'Débarquement']];
const GSX_STATE = { 0: '—', 1: 'Disponible', 2: 'Indisponible', 3: 'Ignoré', 4: 'Demandé', 5: 'En cours', 6: 'Terminé', 7: 'Se termine' };
let lastGsxKey = '';
function showGsx(g) {
  if (!g) return;
  const key = JSON.stringify(g);
  if (key === lastGsxKey) return;
  lastGsxKey = key;
  $('gsxTag').textContent = g.active ? 'Détecté' : 'Non détecté';
  $('gsxTag').classList.toggle('ok', !!g.active);
  $('gsxList').innerHTML = GSX_ROWS.map(([k, l]) => {
    const st = g[k] || 0;
    const cls = st === 4 || st === 5 || st === 7 ? 'run' : st === 6 ? 'done' : '';
    return `<div class="gsxrow"><span>${l}</span><b class="${cls}">${GSX_STATE[st] || '—'}</b></div>`;
  }).join('');
  const running = GSX_ROWS.find(([k]) => [4, 5, 7].includes(g[k]));
  chip('chipGsx', !g.active ? '' : running ? 'mid' : 'on', !g.active ? 'GSX non détecté' : running ? `GSX : ${running[1].toLowerCase()} ${g[running[0]] === 4 ? 'demandé' : 'en cours'}` : 'GSX détecté');
}

let activePmdgSpeeds = null;
const pmdgHint = 'Recopie les vitesses de ton FMC avant le roulage.';
$('pmdgForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const result = await api.setPmdgSpeeds($('pmdgV1').valueAsNumber, $('pmdgVr').valueAsNumber);
    if (!result.ok) $('pmdgSpeeds').textContent = result.error;
  } catch { $('pmdgSpeeds').textContent = 'Les vitesses n’ont pas pu être enregistrées.'; }
});
function showPmdgSpeeds(speeds) {
  const key = speeds ? speeds.v1 + '/' + speeds.vr : null;
  if (key === activePmdgSpeeds) return;
  activePmdgSpeeds = key;
  $('pmdgSpeeds').textContent = speeds ? `Armées · V1 ${speeds.v1} kt · VR ${speeds.vr} kt` : pmdgHint;
  $('pmdgV1').value = speeds ? speeds.v1 : '';
  $('pmdgVr').value = speeds ? speeds.vr : '';
}

let pmdgCommandBusy = false;
let pmdgSdkReady = false;
const pmdgButtons = document.querySelectorAll('[data-pmdg], [data-pmdg-submit]');
function refreshPmdgButtons() {
  for (const button of pmdgButtons) button.disabled = pmdgCommandBusy || !pmdgSdkReady;
}
async function sendPmdgCommand(key, value) {
  if (pmdgCommandBusy) return;
  pmdgCommandBusy = true;
  refreshPmdgButtons();
  $('pmdgCommandStatus').textContent = 'Vérification dans le cockpit…';
  try {
    const result = await api.pmdgCommand(key, value);
    $('pmdgCommandStatus').textContent = result.text || result.error;
  } catch { $('pmdgCommandStatus').textContent = 'La commande n’a pas pu être confirmée.'; }
  finally { pmdgCommandBusy = false; refreshPmdgButtons(); }
}
document.querySelectorAll('[data-pmdg]').forEach(button => button.addEventListener('click', () => {
  const { pmdg: key, value } = button.dataset;
  sendPmdgCommand(key, key === 'gear' ? value : value === 'true');
}));
for (const [form, field, key] of [
  ['pmdgFlapsForm', 'pmdgFlaps', 'flaps'], ['pmdgAltitudeForm', 'pmdgAltitude', 'altitude'], ['pmdgHeadingForm', 'pmdgHeading', 'heading']
]) {
  $(form).addEventListener('submit', event => { event.preventDefault(); sendPmdgCommand(key, Number($(field).value)); });
}

function showPmdgData(data) {
  const panel = data?.panel;
  const cdu = data?.cdu;
  pmdgSdkReady = !!panel;
  refreshPmdgButtons();
  $('pmdgSdkBadge').textContent = panel ? 'SDK relié' : 'SDK en attente';
  $('pmdgSdkBadge').classList.toggle('ok', !!panel);
  $('pmdgCduState').textContent = cdu ? 'En direct' : 'En attente du CDU';
  const lines = cdu?.join('\n') || '—';
  if ($('pmdgCdu').textContent !== lines) $('pmdgCdu').textContent = lines;
  const kt = value => value == null ? '—' : value + ' kt';
  const nm = value => value == null ? '—' : value.toFixed(1) + ' NM';
  $('pmdgFmcV').textContent = panel ? [panel.v1, panel.vr, panel.v2].map(kt).join(' / ') : '—';
  $('pmdgVref').textContent = kt(panel?.vref);
  $('pmdgTod').textContent = nm(panel?.tod);
  $('pmdgDest').textContent = nm(panel?.destination);
  $('pmdgFlapsCurrent').textContent = panel ? (panel.flaps || 'UP') : '—';
  $('pmdgAltitudeCurrent').textContent = panel ? panel.altitude + ' ft' : '—';
  $('pmdgHeadingCurrent').textContent = panel ? panel.heading + '°' : '—';
}

function showView(p) {
  showGsx(p.gsx);
  if (!status.demo && status.aircraftProfile === 'pmdg777') {
    showPmdgSpeeds(p.pmdgSpeeds);
    showPmdgData(p.pmdgData);
  }
  const v = p.view;
  tileDefs.forEach(([, fn], i) => { try { $('tile' + i).textContent = fn(v); } catch { $('tile' + i).textContent = '—'; } });
  const s = p.state;
  $('flightData').textContent = `IAS ${Math.round(s.ias || 0)} kt · ALT ${Math.round(s.alt || 0)} ft · V/S ${Math.round(s.vs || 0)} ft/min · GS ${Math.round(s.gs || 0)} kt`;
  showPhase(p.phase);
}

// ---------- MCDU ----------
function fmtPoint(x, withAlt) {
  if (!x || !x.utc) return '—';
  const hh = String(x.utc.h).padStart(2, '0') + ':' + String(x.utc.m).padStart(2, '0');
  const dist = x.nm !== null && x.mins > 0 ? ` · ${x.nm} NM` : x.mins !== null && x.mins <= 0 ? ' · passé' : '';
  const alt = withAlt && x.alt ? ` · FL${Math.round(x.alt / 100)}` : '';
  return `${hh}${dist}${alt}`;
}
function showMcdu(m) {
  if (m.screen) {
    const sc = m.screen;
    $('mcduScreen').textContent = [sc.title, ...sc.lines, sc.scratchpad ? sc.scratchpad : ''].join('\n');
  }
  $('mcduTag').textContent = m.onFpln ? 'Page F-PLN' : m.screen ? 'Autre page' : 'En attente';
  $('mcduTag').classList.toggle('ok', !!m.onFpln);
  $('tdInfo').textContent = fmtPoint(m.td);
  $('scInfo').textContent = fmtPoint(m.sc, true);
  $('decelInfo').textContent = fmtPoint(m.decel);
  $('apprInfo').textContent = m.approachActivated ? 'Activée' : 'Non activée';
}

// ---------- statut ----------
function chip(id, cls, text) {
  const c = $(id);
  c.className = 'chip ' + cls;
  c.querySelector('span').textContent = text;
}
function showStatus(s) {
  const pmdg = !s.demo && s.aircraftProfile === 'pmdg777';
  const pmdgWas = !status.demo && status.aircraftProfile === 'pmdg777';
  status = s;
  document.body.classList.toggle('pmdg-mode', pmdg);
  for (const id of ['pmdgCard', 'pmdgCommands', 'pmdgFmcCard']) $(id).classList.toggle('hidden', !pmdg);
  if (pmdg !== pmdgWas) {
    showPmdgData(null);
    $('pmdgCommandStatus').textContent = '';
  }
  if (pmdg && !pmdgWas) {
    document.querySelector('[data-tab=vol]').click();
    $('pmdgSpeeds').textContent = pmdgHint;
    $('pmdgForm').reset();
  }
  if (!pmdg) showPmdgSpeeds(null);
  if (s.demo) {
    chip('chipSim', 'mid', 'Démo en cours');
    chip('chipFenix', 'mid', 'Fenix simulé');
    chip('chipAc', 'mid', 'A320 de démo');
  } else {
    chip('chipSim', s.sim ? 'on' : 'bad', s.sim ? 'MSFS 2024 connecté' : 'MSFS non connecté');
    chip('chipFenix', pmdg ? '' : s.fenix ? 'on' : 'bad', pmdg ? 'Profil Boeing' : s.fenix ? 'Interface Fenix OK' : 'Interface Fenix absente');
    chip('chipAc', !s.sim ? '' : s.recognized ? 'on' : 'mid', !s.sim ? 'Avion' : pmdg ? 'PMDG 777 reconnu' : s.recognized ? 'Fenix A320 reconnu' : 'Avion non reconnu');
  }
  const d = $('demoBtn');
  d.textContent = s.demo ? 'Arrêter la démo' : 'Vol de démonstration';
  d.classList.toggle('on', !!s.demo);
}
// Annuler le vol : deux clics (le premier demande confirmation pendant 4 s)
let cancelArmed = null;
$('cancelBtn').addEventListener('click', async () => {
  const b = $('cancelBtn');
  if (!cancelArmed) {
    b.textContent = 'Confirmer l’annulation ?'; b.classList.add('on');
    cancelArmed = setTimeout(() => { cancelArmed = null; b.textContent = 'Annuler le vol'; b.classList.remove('on'); }, 4000);
    return;
  }
  clearTimeout(cancelArmed); cancelArmed = null; b.textContent = 'Annuler le vol'; b.classList.remove('on');
  await api.cancelFlight();
  $('feed').innerHTML = '';
  addBubble({ en: null, fr: 'Vol annulé : je repars de zéro et j’attends le prochain vol.', kind: 'info', t: Date.now() });
});
$('demoBtn').addEventListener('click', () => (status.demo ? api.stopDemo() : api.startDemo()));

function showAtc(a) {
  const names = { atclat: 'ATC LAT relié', beyond: 'Beyond ATC', autonome: 'Autonome', autre: 'Autre ATC' };
  chip('chipAtc', a.mode === 'beyond' || a.mode === 'atclat' ? 'on' : '', a.mode === 'atclat' ? names.atclat : `Mode ${names[a.mode] || a.mode}`);
  $('atcAutoNote').textContent = a.atcLat ? 'ATC LAT relié' : a.detected ? 'Beyond détecté' : 'aucun ATC détecté';
}

// ---------- réglages ----------
const AUTO_LABELS = {
  gear: 'Train (rentrer / sortir)', flaps: 'Volets', lights: 'Phares', seatbelts: 'Consignes ceinture (sinon il te demande)',
  baro: 'Altimètres (STD / QNH)', spoilers: 'Spoilers', approachPhase: 'Phase d\'approche (MCDU) — décoché : il te le rappelle seulement',
  stepClimb: 'Paliers en mode autonome', flows: 'Procédures au sol', gsx: 'Réactions aux services GSX', apuDeparture: 'APU au départ (fin d\'embarquement)', squawk: 'Transpondeur donné par mon ATC', atcAltitude: 'Niveaux autorisés par mon ATC (FCU)', perfApprCheck: 'Contrôle et relecture de ta PERF APPR', baroBoth: 'Régler aussi TON altimètre (sinon il ne règle que le sien et recoupe, comme en vrai)',
};
$('autoChecks').innerHTML = '<div class="label" style="margin-bottom:2px">AUTOMATISMES DU PROFIL FENIX</div>' +
  Object.entries(AUTO_LABELS).map(([k, l]) => `<label><input type="checkbox" data-auto="${k}"> ${l}</label>`).join('');

function fillSettings(s) {
  settings = s;
  $('sTimeout').value = s.timeoutSec;
  $('timeoutVal').textContent = `${s.timeoutSec} s`;
  document.querySelectorAll('[data-auto]').forEach((c) => { c.checked = !!s.auto[c.dataset.auto]; });
  $('sWatchMcdu').checked = !!s.watchMcdu;
  $('sTestChannel').checked = !!s.testChannel;
  $('sApu').checked = !!s.apuAfterLanding;
  $('sTA').value = s.transAlt; $('sTL').value = s.transLevel;
  $('sToFlaps').value = s.takeoffFlaps; $('sLdgFlaps').value = s.landingFlaps; $('sAb').value = s.autobrakeLanding;
  $('sApprNm').value = s.approachPhaseNm; $('sF').value = s.fSpeed; $('sS').value = s.sSpeed;
  $('sSounds').checked = !!s.sounds;
  const sp = s.speech || {};
  $('sSpeech').checked = !!sp.enabled;
  if (speechVoices.length && $('sSpeechVoice').options.length !== speechVoices.length) {
    $('sSpeechVoice').innerHTML = speechVoices.map((v) => `<option value="${v.id}">${esc(v.label)}</option>`).join('');
  }
  $('sSpeechVoice').value = sp.voice || '';
  $('sSpeechKey').value = '';
  $('sSpeechKey').placeholder = sp.key === '__set__' ? 'clé du copilote enregistrée' : 'reprise de l\'ATC';
  $('sSpeechRegion').value = sp.region || '';
  $('sVoice').checked = !!s.voice.enabled;
  $('sVoiceMode').value = s.voice.mode;
  $('sShortcut').value = s.voice.shortcut;
  document.querySelectorAll('#atcRadios input').forEach((r) => {
    r.checked = r.value === s.atcMode;
    r.closest('label').classList.toggle('sel', r.checked);
  });
  applyVoice();
}
const upd = (patch) => api.updateSettings(patch);
$('sTimeout').addEventListener('input', (e) => { $('timeoutVal').textContent = `${e.target.value} s`; });
$('sTimeout').addEventListener('change', (e) => upd({ timeoutSec: Number(e.target.value) }));
document.querySelectorAll('[data-auto]').forEach((c) => c.addEventListener('change', () => upd({ auto: { [c.dataset.auto]: c.checked } })));
$('sWatchMcdu').addEventListener('change', (e) => upd({ watchMcdu: e.target.checked }));
$('sTestChannel').addEventListener('change', (e) => upd({ testChannel: e.target.checked }));
$('sApu').addEventListener('change', (e) => upd({ apuAfterLanding: e.target.checked }));
[['sTA', 'transAlt'], ['sTL', 'transLevel'], ['sApprNm', 'approachPhaseNm'], ['sF', 'fSpeed'], ['sS', 'sSpeed']].forEach(([id, key]) =>
  $(id).addEventListener('change', (e) => { const n = Number(e.target.value); if (Number.isFinite(n) && n > 0) upd({ [key]: n }); }));
[['sToFlaps', 'takeoffFlaps'], ['sLdgFlaps', 'landingFlaps'], ['sAb', 'autobrakeLanding']].forEach(([id, key]) =>
  $(id).addEventListener('change', (e) => upd({ [key]: e.target.value })));
$('sSounds').addEventListener('change', (e) => upd({ sounds: e.target.checked }));
$('sSpeech').addEventListener('change', (e) => upd({ speech: { enabled: e.target.checked } }));
$('sSpeechVoice').addEventListener('change', (e) => upd({ speech: { voice: e.target.value } }));
$('sSpeechKey').addEventListener('change', (e) => upd({ speech: { key: e.target.value.trim() } }));
$('sSpeechRegion').addEventListener('change', (e) => upd({ speech: { region: e.target.value.trim() || 'francecentral' } }));
$('speechTest').addEventListener('click', async () => {
  const r = await api.speechTest();
  if (!r.ok) $('speechState').textContent = r.error;
});

// ---------- voix du copilote (Azure) ----------
let speechReady = false;
let speechVoices = [];
const speechQueue = [];
let speechPlaying = false;
function playNext() {
  if (speechPlaying || !speechQueue.length) return;
  speechPlaying = true;
  const a = new Audio('data:audio/mpeg;base64,' + speechQueue.shift());
  window.OutputVolume.attach(a);
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    window.OutputVolume.detach(a);
    speechPlaying = false;
    playNext();
  };
  a.onended = done; a.onerror = done;
  a.play().catch(done);
}
api.on('speak', (m) => {
  if (speechQueue.length > 4) speechQueue.splice(0, speechQueue.length - 2); // ne pas accumuler du retard
  speechQueue.push(m.audio); playNext();
});
function showSpeech(st) {
  speechReady = !!st.ready;
  if (st.voices && st.voices.length && !speechVoices.length) {
    speechVoices = st.voices;
    $('sSpeechVoice').innerHTML = speechVoices.map((v) => `<option value="${v.id}">${esc(v.label)}</option>`).join('');
    if (settings && settings.speech) $('sSpeechVoice').value = settings.speech.voice;
  }
  $('speechState').textContent = st.error ? st.error : st.ready
    ? (st.source === 'ATC' ? 'Voix prête : clé Azure reprise de ton ATC.' : 'Voix prête : clé Azure du copilote.')
    : 'Pas de clé Azure : ni dans l\'ATC installé, ni ici. Le copilote reste en bulles.';
}
api.on('speech:status', showSpeech);
$('sVoice').addEventListener('change', (e) => upd({ voice: { enabled: e.target.checked } }));
$('sVoiceMode').addEventListener('change', (e) => upd({ voice: { mode: e.target.value } }));
$('sShortcut').addEventListener('change', (e) => upd({ voice: { shortcut: e.target.value.trim() } }));
document.querySelectorAll('#atcRadios input').forEach((r) => r.addEventListener('change', () => upd({ atcMode: r.value })));
$('logBtn').addEventListener('click', () => api.openLog());

// ---------- voix ----------
let voiceStatus = { ready: false };
async function refreshVoiceStatus() {
  voiceStatus = await api.voiceStatus();
  $('voiceState').textContent = voiceStatus.ready ? 'Modèle vocal installé.' : 'Modèle vocal pas encore installé.';
  $('voiceDl').classList.toggle('hidden', voiceStatus.ready);
}
async function applyVoice() {
  if (!settings) return;
  const v = settings.voice;
  const mic = $('micBtn');
  if (!v.enabled) {
    window.CopiloteVoice.stop();
    mic.className = 'mic';
    $('micText').textContent = 'Voix désactivée';
    return;
  }
  await refreshVoiceStatus();
  if (!voiceStatus.ready) {
    mic.className = 'mic';
    $('micText').textContent = 'Modèle vocal à installer';
    return;
  }
  try {
    $('micText').textContent = 'Chargement de la voix…';
    await window.CopiloteVoice.init(voiceStatus.url, {
      onCommand: (cmd, heard) => sendCmd(cmd, heard.replace(/\b\w/g, (c) => c.toUpperCase()), heard),
      onHeard: (t) => { $('heard').textContent = `Entendu : « ${t} »`; },
      onListen: (on) => {
        mic.className = 'mic ' + (on ? 'listening' : 'ready');
        $('micText').textContent = on ? 'J\'écoute…' : v.mode === 'key' ? `Appuie sur ${v.shortcut || 'le micro'}` : 'Écoute en pause';
        if (on && settings.sounds) window.CopiloteSounds.play('listen');
      },
    });
    window.CopiloteVoice.setContinuous(v.mode === 'continuous');
    if (v.mode === 'key') { mic.className = 'mic ready'; $('micText').textContent = `Appuie sur ${v.shortcut || 'le micro'}`; }
  } catch (e) {
    mic.className = 'mic';
    $('micText').textContent = 'Voix indisponible';
    api.logLine('Voix : ' + e.message);
    addBubble({ kind: 'warn', en: null, fr: `La reconnaissance vocale n'a pas démarré (${e.message}). Les boutons marchent toujours.` });
  }
}
$('micBtn').addEventListener('click', () => {
  if (!settings || !settings.voice.enabled) { document.querySelector('[data-tab=reglages]').click(); return; }
  if (window.CopiloteVoice.ready) window.CopiloteVoice.listenFor(5000);
});
api.on('voice:ptt', () => { if (window.CopiloteVoice.ready) window.CopiloteVoice.listenFor(5000); });
$('voiceDl').addEventListener('click', async () => {
  $('voiceProg').classList.remove('hidden');
  $('voiceDl').disabled = true;
  $('voiceState').textContent = 'Téléchargement du modèle vocal…';
  try {
    await api.voiceDownload();
    await applyVoice();
  } catch (e) {
    $('voiceState').textContent = `Téléchargement impossible (${e.message}). Tu peux choisir le fichier à la main.`;
  } finally {
    $('voiceDl').disabled = false;
    $('voiceProg').classList.add('hidden');
  }
});
$('voiceChoose').addEventListener('click', async () => { if (await api.voiceChoose()) applyVoice(); });
api.on('voice:progress', (p) => { $('voiceProg').firstElementChild.style.width = `${Math.round(p * 100)}%`; });

// ---------- checklists ----------
api.on('checklists', (list) => {
  $('clList').innerHTML = list.map((c) => `<button type="button" data-cl="${c.id}">${esc(c.name)} <small>${c.count} lignes</small></button>`).join('');
  document.querySelectorAll('[data-cl]').forEach((b) => b.addEventListener('click', () => api.startChecklist(b.dataset.cl)));
});
function showChecklist(c) {
  const running = c && !c.done;
  $('clChecked').disabled = !running;
  $('clStop').disabled = !running;
  if (!c) { $('clTitle').textContent = 'AUCUNE CHECKLIST EN COURS'; $('clItems').innerHTML = ''; return; }
  $('clTitle').textContent = `${c.name.toUpperCase()}${c.done ? ' · TERMINÉE' : ''}`;
  $('clItems').innerHTML = c.items.map((it, i) => {
    const st = it.result === 'ok' ? '✓' : it.result === 'forced' ? '✓' : it.result === 'warn' ? '!' : '';
    const cls = [it.result || '', !c.done && i === c.index ? 'cur' : ''].join(' ');
    return `<li class="${cls}"><span class="st">${st}</span><span class="c">${esc(it.c)}</span>${it.canCheck ? '<span class="auto">vérifié</span>' : ''}<span class="r">${esc(it.r)}</span></li>`;
  }).join('');
  if (running) document.querySelector('[data-tab=checklists]').click();
}
$('clChecked').addEventListener('click', () => api.checklistAnswer());
$('clStop').addEventListener('click', () => api.stopChecklist());

// ---------- branchements ----------
api.on('status', showStatus);
api.on('bubble', (b) => addBubble(b));
api.on('pending', showPending);
api.on('view', showView);
api.on('phase', (p) => showPhase(p.phase));
api.on('mcdu', showMcdu);
api.on('checklist', showChecklist);
api.on('settings', fillSettings);
api.on('atc', showAtc);

refreshVoiceStatus();
addBubble({ kind: 'info', fr: 'Bonjour ! Lance MSFS 2024 avec le Fenix ou le PMDG 777 pour sélectionner son profil. Pour me voir travailler sans le simu, clique sur « Vol de démonstration ».', t: Date.now() });

// ---------- mises à jour et nouveautés ----------
api.on('update', (u) => { const b = $('updateBtn'); b.hidden = false; b.textContent = `Version ${u.version} prête : redémarrer pour l'installer`; });
$('updateBtn').addEventListener('click', () => api.installUpdate());
(async () => {
  try {
    const list = await api.changelog();
    const esc = (t) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    $('changelog').innerHTML = (list || []).slice(0, 8).map((e) => `<div class="cl-v"><b>Version ${esc(e.version)}</b>${e.date ? ' · ' + esc(e.date) : ''}` +
      (e.added && e.added.length ? `<div class="cl-h">Ajouté</div><ul>${e.added.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '') +
      (e.removed && e.removed.length ? `<div class="cl-h">Retiré</div><ul>${e.removed.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '') + '</div>').join('');
    if (list && list[0]) $('appVersion').textContent = 'version ' + list[0].version;
  } catch (e) { /* pas de nouveautés */ }
})();
