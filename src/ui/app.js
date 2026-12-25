'use strict';
const api = window.copilote;
const $ = (id) => document.getElementById(id);
const PHASES = [
  ['PARKED', 'Parking'], ['TAXI_OUT', 'Roulage'], ['TAKEOFF', 'Décollage'], ['CLIMB', 'Montée'], ['CRUISE', 'Croisière'],
  ['DESCENT', 'Descente'], ['APPROACH', 'Approche'], ['LANDING', 'Atterrissage'], ['TAXI_IN', 'Arrivée'],
];
let settings = null;
let status = {};
const readonlyMode=()=>!status.demo && !!status.sim && ['a350-candidate','a350-confirmed','pmdg-readonly','ifly-readonly','unsupported','unknown'].includes(status.profileMode);
// Presentation only: live control gates remain unchanged.
const fenixPresentation=s=>!!s.demo||(!!s.sim&&s.profileMode==='fenix'&&!!s.recognized);
const a350Presentation=s=>!s.demo&&!!s.sim&&['a350-candidate','a350-confirmed'].includes(s.profileMode);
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
  if(readonlyMode())return;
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

function showView(p) {
  showGsx(p.gsx);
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
  if(['chipFenix','chipAtc','chipGsx'].includes(id)&&!fenixPresentation(status))c.classList.add('hidden');
  c.querySelector('span').textContent = text;
}
function showStatus(s) {
  const was=readonlyMode(),wasFenix=fenixPresentation(status);status = s;const ro=readonlyMode();
  const fen=fenixPresentation(s),a350=a350Presentation(s),pmdg=!s.demo&&!!s.sim&&s.profileMode==='pmdg-readonly',ifly=!s.demo&&!!s.sim&&s.profileMode==='ifly-readonly',neutral=!fen&&!a350&&!pmdg&&!ifly;
  document.body.classList.toggle('profile-readonly',ro);
  document.body.classList.toggle('profile-neutral',neutral);
  $('a350Panel').classList.toggle('hidden',!a350);$('a350Checklist').classList.toggle('hidden',!a350);
  $('iflyPanel').classList.toggle('hidden',!ifly);$('iflyChecklist').classList.toggle('hidden',!ifly);if(!ifly)showIFly(null);
  $('aircraftWelcome').classList.toggle('hidden',!neutral);
  $('neutralChecklist').classList.toggle('hidden',!neutral&&!pmdg);
  $('welcomeTitle').textContent=!s.sim?'Bienvenue à bord':s.profileMode==='unknown'?'Identification de l’avion':'Avion non reconnu';
  $('welcomeText').textContent=!s.sim?'Lance Microsoft Flight Simulator 2024 et charge un avion compatible. Le Copilote détecte le profil automatiquement.':s.profileMode==='unknown'?'MSFS est connecté. En attente de l’identité de l’avion ; aucune commande n’est envoyée.':'MSFS est connecté, mais aucun profil compatible n’est identifié. Aucune commande ne sera envoyée.';
  $('cancelBtn').disabled=!fen;$('cancelBtn').classList.toggle('hidden',!fen);$('demoBtn').disabled=ro;
  $('profileBrand').textContent=s.demo?'Démonstration Fenix A320':fen?'Fenix A320 · version test':a350?(s.profileMode==='a350-confirmed'?'iniBuilds A350-900 V2 · expérimental':'A350-900 · V2 à confirmer'):pmdg?'PMDG 777-300ER · lecture seule':ifly?'iFly 737 MAX 8 · lecture seule':'MSFS 2024 · version test';
  for(const id of ['chipFenix','chipAtc','chipGsx'])$(id).classList.toggle('hidden',!fen);
  if(ro){showPending(null);showChecklist(null);}
  if(was!==ro)applyVoice();
  if (s.demo) {
    chip('chipSim', 'mid', 'Démo en cours');
    chip('chipFenix', 'mid', 'Fenix simulé');
    chip('chipAc', 'mid', 'A320 de démo');
  } else {
    chip('chipSim', s.sim ? 'on' : '', s.sim ? 'MSFS 2024 connecté' : 'En attente de MSFS 2024');
    if(fen)chip('chipFenix', s.fenix ? 'on' : 'bad', s.fenix ? 'Interface Fenix OK' : 'Interface Fenix absente');
    chip('chipAc', !s.sim ? '' : s.recognized ? 'on' : 'mid', !s.sim ? 'Aucun avion chargé' : a350?(s.profileMode==='a350-confirmed'?'A350-900 V2 · expérimental':'A350-900 · V2 à confirmer'):fen?'Fenix A320 reconnu':pmdg?'PMDG 777-300ER · indications':ifly?'iFly 737 MAX 8 · indications':s.profileMode==='unknown'?'Identification en cours':'Avion non reconnu');
  }
  if(fen&&!wasFenix){chip('chipAtc','','ATC en attente');chip('chipGsx','','GSX en attente');}
  for(const id of ['chipFenix','chipAtc','chipGsx'])$(id).classList.toggle('hidden',!fen);
  const d = $('demoBtn');
  d.textContent = s.demo ? 'Arrêter la démo' : 'Démonstration Fenix A320';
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

function showIFly(r){
  const valid=!!r?.identity?.confirmed&&status.profileMode==='ifly-readonly';
  const t=valid?r.telemetry||{}:{},p=valid?r.performance||{}:{};
  $('iflyIdentity').textContent=valid?r.identity.reason:'En attente d’identité et de trame fraîche.';
  $('iflyPhase').textContent=valid?r.phaseLabel||'Phase non déterminée':'Phase non déterminée';
  $('iflySdk').textContent=valid?r.reason||'SDK non vérifié dans MSFS SP1.':'Lecture SDK indisponible : valeurs non confirmées.';
  const metrics=(id,rows)=>{
    const dest=$(id);dest.replaceChildren();
    for(const [label,value] of rows){
      const cell=document.createElement('div'),name=document.createElement('span'),shown=document.createElement('strong');
      cell.className='a350-metric';name.textContent=label;shown.textContent=value;cell.append(name,shown);dest.append(cell);
    }
  };
  const n=(v,u='')=>Number.isFinite(v)?Math.round(v)+u:'Non renseigné';
  metrics('iflyTelemetry',[['Vitesse indiquée',n(t.ias,' kt')],['Vitesse sol',n(t.gs,' kt')],['Altitude indiquée',n(t.alt,' ft')],['Hauteur sol',n(t.agl,' ft')],['Vitesse verticale',n(t.vs,' ft/min')],['Train central (indication)',Number.isFinite(t.gearPos)?Math.round(t.gearPos*100)+' %':'Non renseigné']]);
  metrics('iflyPerformance',[['V1 (SDK)',n(p.v1)],['VR (SDK)',n(p.vr)],['V2 (SDK)',n(p.v2)],
    ['Flaps décollage (SDK)',n(p.takeoffFlap)],['Flaps atterrissage (SDK)',n(p.landingFlap)],['VREF (SDK)',n(p.vref)],['Index poignée volets (MSFS)',n(p.flapsHandleIndex)]]);
  for(const id of ['iflyObservations','iflyChecklistItems']){
    const list=$(id);list.replaceChildren();
    for(const c of valid?r.checklist||[]:[]){const li=document.createElement('li'),label=document.createElement('strong'),detail=document.createElement('small');label.textContent=c.label+' · À contrôler';detail.textContent=c.detail||'';li.append(label,detail);list.append(li);}
  }
}
api.on('ifly:state',showIFly);
function showA350(r) {
  const confirmed=!!r?.identity?.confirmed,candidate=r?.identity?.status==='candidate',valid=candidate||confirmed;
  $('a350Name').textContent=confirmed?'INIBUILDS A350-900 V2 · EXPÉRIMENTAL':candidate?'A350-900 · CANDIDAT':'PROFIL AVION CONSULTATIF';
  $('a350Tag').textContent=confirmed?'NAV au parking':candidate?'Version à confirmer':'Non reconnu';
  $('a350Identity').textContent=r?.identity?.reason||'Identité indisponible : aucune action sur l’avion.';
  $('a350Confirm').classList.toggle('hidden',!candidate);
  $('a350GroundPanel').classList.toggle('hidden',!confirmed);
  $('a350Diagnostic').classList.toggle('hidden',!(candidate||confirmed));
  $('a350Phase').textContent=r?.phaseLabel||'Phase inconnue';
  const t=r?.telemetry||{};
  $('a350Telemetry').replaceChildren();
  for(const [key,label,unit] of [['ias','Vitesse indiquée','kt'],['gs','Vitesse sol','kt'],['alt','Altitude indiquée','ft'],['agl','Hauteur sol','ft'],['vs','Taux vertical','ft/min']]){
    const cell=document.createElement('div');cell.className='a350-metric';
    const name=document.createElement('span');name.textContent=label;
    const value=document.createElement('strong');value.textContent=Number.isFinite(t[key])?Math.round(t[key])+' '+unit:'Non disponible';
    cell.append(name,value);$('a350Telemetry').append(cell);
  }
  for(const id of ['a350Observations','a350ChecklistItems']){
    const list=$(id);list.replaceChildren();
    for(const c of r?.checklist||[]){
      if(!valid&&!confirmed)continue;
      const li=document.createElement('li'),label=document.createElement('strong'),detail=document.createElement('small');
      label.textContent=c.label+' · '+({observed:'Indication MSFS',unknown:'Non vérifié',manual:'À contrôler'}[c.status]||'À contrôler');
      detail.textContent=c.detail||'';li.append(label,detail);list.append(li);
    }
  }
}
$('a350Confirm').addEventListener('click',async()=>{
  $('a350Confirm').disabled=true;try{const r=await api.confirmA350();$('a350ActionState').textContent=r?.ok?'Confirmation enregistrée pour cet avion actuel.':'Identité non confirmable.';}catch{$('a350ActionState').textContent='Confirmation impossible.';}finally{$('a350Confirm').disabled=false;}
});
$('a350Diagnostic').addEventListener('click',async()=>{
  try{const r=await api.exportA350();$('a350ActionState').textContent=r?.ok?'Diagnostic enregistré sur ce PC.':r?.canceled?'':r?.error||'Export impossible.';}catch{$('a350ActionState').textContent='Export impossible.';}
});
api.on('a350:state',showA350);
function showA350Ground(r){
  const valid=!!r?.enabled,ready=!!r?.ready&&!r?.pending&&!r?.visual&&!r?.automatic;
  $('a350GroundEnable').disabled=valid;$('a350GroundStop').disabled=!valid;
  $('a350NavOn').disabled=!(ready&&r?.values?.nav===false);
  $('a350NavOff').disabled=!(ready&&r?.values?.nav===true);
  $('a350GroundPrepare').disabled=!(ready&&r?.validated?.nav?.on===true);
  $('a350VisualPanel').classList.toggle('hidden',!r?.visual);
  $('a350GroundState').textContent=r?.note||'Désactivé : indications seulement.';
  const nav=r?.values?.nav;
  $('a350NavState').textContent='Feux NAV (indication MSFS) : '+(nav===true?'ON':nav===false?'OFF':'inconnus')+(r?.validated?.nav?.on?' · allumage qualifié par le pilote':' · non qualifiés');
}
const groundUi=(id,fn)=>$(id).addEventListener('click',async()=>{
  if(status.profileMode!=='a350-confirmed'||!readonlyMode()||$(id).disabled)return;
  try{const r=await fn();if(!r?.ok)$('a350GroundState').textContent=r?.error||'Action non disponible : conditions ou confirmation requises.';}
  catch{$('a350GroundState').textContent='Commande indisponible.';}
});
groundUi('a350GroundEnable',()=>api.enableA350Ground());
groundUi('a350GroundStop',()=>api.stopA350Ground());
groundUi('a350NavOn',()=>api.testA350Ground(true));
groundUi('a350NavOff',()=>api.testA350Ground(false));
groundUi('a350VisualYes',()=>api.confirmA350Ground(true));
groundUi('a350VisualNo',()=>api.confirmA350Ground(false));
groundUi('a350GroundPrepare',()=>api.prepareA350Ground());
api.on('a350:actions',showA350Ground);
function showA350Manual(r){
  $('a350ManualBefore').disabled=!!r?.pending;$('a350ManualKind').disabled=!!r?.pending;
  $('a350ManualAfter').disabled=!r?.pending?.ready;$('a350ManualCancel').disabled=!r?.pending;
  $('a350ManualState').textContent=(r?.note||'Relevé non disponible.')+' · '+(r?.records?.length||0)+' relevé(s)';
}
for(const [id,fn] of [['a350ManualBefore',()=>api.a350ManualBefore($('a350ManualKind').value)],['a350ManualAfter',()=>api.a350ManualAfter()],['a350ManualCancel',()=>api.a350ManualCancel()]]){
  $(id).addEventListener('click',async()=>{if(status.profileMode!=='a350-confirmed'||$(id).disabled)return;
    try{const r=await fn();if(!r?.ok)$('a350ManualState').textContent='Capture indisponible : vérifie que le test NAV est arrêté et l’avion au parking.';}catch{$('a350ManualState').textContent='Capture indisponible.';}
  });
}
api.on('a350:manual',showA350Manual);


function showAtc(a) {
  const names = { atclat: 'ATC LAT relié', beyond: 'Beyond ATC', autonome: 'Autonome', autre: 'Autre ATC' };
  chip('chipAtc', a.mode === 'beyond' || a.mode === 'atclat' ? 'on' : '', a.mode === 'atclat' ? names.atclat : `Mode ${names[a.mode] || a.mode}`);
  $('atcAutoNote').textContent = a.atcLat ? 'ATC LAT relié' : a.detected ? 'Beyond détecté' : 'aucun ATC détecté';
}

// ---------- réglages ----------
const AUTO_LABELS = {
  gear: 'Train (rentrer / sortir)', flaps: 'Volets', lights: 'Phares', seatbelts: 'Consignes ceinture (sinon il te demande)',
  baro: 'Altimètres (STD / QNH)', spoilers: 'Spoilers', approachPhase: 'Phase d\'approche (MCDU) — décoché : il te le rappelle seulement', fcuAppr: 'APPR du FCU après LOC confirmé (ATC LAT) — décoché : confirmation manuelle',
  stepClimb: 'Paliers en mode autonome', flows: 'Procédures au sol', gsx: 'Réactions aux services GSX', apuDeparture: 'APU au départ (fin d\'embarquement)', squawk: 'Transpondeur donné par mon ATC', atcAltitude: 'Niveaux autorisés par mon ATC (FCU)', perfApprCheck: 'Contrôle et relecture de ta PERF APPR', baroBoth: 'Régler aussi TON altimètre (sinon il ne règle que le sien et recoupe, comme en vrai)',
};
$('autoChecks').innerHTML = '<div class="label" style="margin-bottom:2px">LE COPILOTE AGIT TOUT SEUL POUR</div>' +
  Object.entries(AUTO_LABELS).map(([k, l]) => `<label><input type="checkbox" data-auto="${k}"> ${l}</label>`).join('');

function fillSettings(s) {
  settings = s;
  $('sTimeout').value = s.timeoutSec;
  $('timeoutVal').textContent = `${s.timeoutSec} s`;
  document.querySelectorAll('[data-auto]').forEach((c) => { c.checked = !!s.auto[c.dataset.auto]; });
  $('sWatchMcdu').checked = !!s.watchMcdu;
  $('sApproachMonitor').checked = s.approachMonitor !== false;
  $('sTestChannel').checked = !!s.testChannel;
  $('sApu').checked = !!s.apuAfterLanding;
  $('sTA').value = s.transAlt; $('sTL').value = s.transLevel;
  $('sLdgFlaps').value = s.landingFlaps; $('sAb').value = s.autobrakeLanding;
  $('sApprNm').value = s.approachPhaseNm; $('sF').value = s.fSpeed; $('sS').value = s.sSpeed;
  $('sSounds').checked = !!s.sounds;
  const sp = s.speech || {};
  $('sSpeech').checked = !!sp.enabled;
  $('sSpeechEngine').value = sp.engine === 'local' ? 'local' : 'azure';
  $('sSpeechLocalVoice').value = sp.localVoice === 'bf_emma' ? 'bf_emma' : 'bm_george';
  if (speechVoices.length && $('sSpeechVoice').options.length !== speechVoices.length) {
    $('sSpeechVoice').innerHTML = speechVoices.map((v) => `<option value="${v.id}">${esc(v.label)}</option>`).join('');
  }
  $('sSpeechVoice').value = sp.voice || '';
  renderSpeechEngine();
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
$('sApproachMonitor').addEventListener('change',(e)=>upd({approachMonitor:e.target.checked}));
$('sTestChannel').addEventListener('change', (e) => upd({ testChannel: e.target.checked }));
$('sApu').addEventListener('change', (e) => upd({ apuAfterLanding: e.target.checked }));
[['sTA', 'transAlt'], ['sTL', 'transLevel'], ['sApprNm', 'approachPhaseNm'], ['sF', 'fSpeed'], ['sS', 'sSpeed']].forEach(([id, key]) =>
  $(id).addEventListener('change', (e) => { const n = Number(e.target.value); if (Number.isFinite(n) && n > 0) upd({ [key]: n }); }));
[['sLdgFlaps', 'landingFlaps'], ['sAb', 'autobrakeLanding']].forEach(([id, key]) =>
  $(id).addEventListener('change', (e) => upd({ [key]: e.target.value })));
$('sSounds').addEventListener('change', (e) => upd({ sounds: e.target.checked }));
$('sSpeech').addEventListener('change', (e) => { renderSpeechEngine(); upd({ speech: { enabled: e.target.checked } }); });
$('sSpeechEngine').addEventListener('change', (e) => { renderSpeechEngine(); upd({ speech: { engine: e.target.value } }); });
$('sSpeechLocalVoice').addEventListener('change', (e) => { renderSpeechEngine(); upd({ speech: { localVoice: e.target.value } }); });
$('sSpeechVoice').addEventListener('change', (e) => { renderSpeechEngine(); upd({ speech: { voice: e.target.value } }); });
$('sSpeechKey').addEventListener('change', (e) => upd({ speech: { key: e.target.value.trim() } }));
$('sSpeechRegion').addEventListener('change', (e) => upd({ speech: { region: e.target.value.trim() || 'francecentral' } }));
let speechTestBusy = false;
let renderedSpeechEngine = null;
function renderSpeechEngine() {
  const engine = $('sSpeechEngine').value;
  const signature=[engine,$('sSpeech').checked,engine==='local'?$('sSpeechLocalVoice').value:($('sSpeechVoice').value||settings?.speech?.voice||'fr-FR-RemyMultilingualNeural')].join(':');
  if(renderedSpeechEngine!==null&&renderedSpeechEngine!==signature){speechReady=false;speechQueue.length=0;cancelSpeechPlayback?.();}
  renderedSpeechEngine=signature;
  const local = $('sSpeechEngine').value === 'local';
  $('speechLocalBox').classList.toggle('hidden', !local);
  $('speechAzureVoice').classList.toggle('hidden', local);
  $('speechAzureBox').classList.toggle('hidden', local);
}
$('speechLocalInstall').addEventListener('click', async () => {
  $('speechLocalInstall').disabled = true;
  try {
    const r = await api.installLocalVoice();
    if (!r?.ok) $('speechLocalState').textContent = r?.error || 'Installation non terminée.';
  } catch { $('speechLocalState').textContent = 'Installation impossible.'; }
  finally { try { showSpeech(await api.speechStatus()); } catch { $('speechLocalInstall').disabled = false; } }
});
$('speechLocalCancel').addEventListener('click', async () => {
  $('speechLocalCancel').disabled = true;
  try { await api.cancelLocalVoice(); } catch {}
});
$('speechTest').addEventListener('click', async () => {
  if (speechTestBusy) return;
  speechTestBusy = true; $('speechTest').disabled = true;
  $('speechTestState').textContent = 'Préparation de la voix…';
  try {
    const r = await api.speechTest();
    $('speechTestState').textContent = r?.ok ? 'Échantillon prêt.' : r?.error || 'Test impossible.';
  } catch { $('speechTestState').textContent = 'Test impossible.'; }
  finally { speechTestBusy = false; $('speechTest').disabled = false; }
});

// ---------- voix du copilote (Azure) ----------
// Les boutons ne transmettent que des identifiants fixes, jamais de clé ni de lien libre.
let speechGuideLastReady = null;
document.querySelectorAll('[data-azure-guide]').forEach((button) => {
  button.addEventListener('click', async () => {
    const status = $('speechGuideStatus');
    status.textContent = '';
    try {
      const result = await api.openAzureGuide(button.dataset.azureGuide);
      status.textContent = result?.ok ? 'Page Microsoft ouverte dans ton navigateur.' : 'Impossible d’ouvrir cette page Microsoft.';
    } catch { status.textContent = 'Impossible d’ouvrir cette page Microsoft.'; }
  });
});
let speechReady = false;
let speechVoices = [];
const speechQueue = [];
let speechPlaying = false, cancelSpeechPlayback = null;
function playNext() {
  if (speechPlaying) return;
  while(speechQueue.length && speechQueue[0].deadline && Date.now()>speechQueue[0].deadline) speechQueue.shift();
  if(!speechQueue.length){window.CopiloteVoice?.setSpeaking?.(false);return;}
  speechPlaying = true;
  window.CopiloteVoice?.setSpeaking?.(true);
  const item = speechQueue.shift();
  const a = new Audio('data:' + item.mime + ';base64,' + item.audio);
  window.OutputVolume.attach(a);
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    window.OutputVolume.detach(a);
    speechPlaying = false;cancelSpeechPlayback=null;
    if(!speechQueue.length) window.CopiloteVoice?.setSpeaking?.(false);
    playNext();
  };
  cancelSpeechPlayback=()=>{try{a.pause();}catch{}done();};
  a.onended = done; a.onerror = done;
  a.play().catch(done);
}
api.on('speech:reset',()=>{speechQueue.length=0;cancelSpeechPlayback?.();});
api.on('speak', (m) => {
  if (speechQueue.length > 4) speechQueue.splice(0, speechQueue.length - 2); // ne pas accumuler du retard
  if (!m || typeof m.audio !== 'string') return;
  if (m.engine && m.engine !== $('sSpeechEngine').value) return;
  if(m.deadline&&Date.now()>m.deadline)return;
  speechQueue.push({ audio:m.audio, mime:m.mime === 'audio/wav' ? 'audio/wav' : 'audio/mpeg', deadline:Number(m.deadline)||null }); playNext();
});
function showSpeech(st) {
  speechReady = !!st.ready && (!st.engine || st.engine===$('sSpeechEngine').value);
  const azureReady = st.azureReady ?? st.ready;
  // Le guide reste accessible, sans s'ouvrir automatiquement quand la
  // préférence est une voix locale. Une clé Azure absente est normale.
  const localSelected = $('sSpeechEngine').value === 'local';
  if (speechGuideLastReady === null) $('speechGuide').open = !localSelected && !azureReady;
  else if (speechGuideLastReady && !azureReady && !localSelected) $('speechGuide').open = true;
  speechGuideLastReady = azureReady;
  const lv = st.local || {};
  const installing = !!lv.installing;
  const progress = Number(lv.progress);
  const bytes = Number(lv.downloadBytes);
  $('speechLocalState').textContent = installing ? 'Installation du pack local…' + (Number.isFinite(progress) ? ' ' + Math.round(progress) + ' %' : '') : lv.error || (lv.ready ? 'Pack local prêt : aucune connexion nécessaire pour la voix.' : 'Pack local pas encore installé.');
  $('speechLocalInstall').textContent = lv.ready ? 'Pack local installé' : 'Installer le pack local' + (Number.isFinite(bytes)&&bytes>0?' ('+Math.round(bytes/1e6)+' Mo)':'');
  $('speechLocalInstall').disabled = installing || lv.ready || lv.supported === false;
  $('speechLocalCancel').classList.toggle('hidden', !installing);
  $('speechLocalCancel').disabled = !installing;
  $('speechLocalProg').classList.toggle('hidden', !installing);
  $('speechLocalProg').querySelector('i').style.width = (Number.isFinite(progress)?Math.min(100,Math.max(0,progress)):0)+'%';
  if (st.voices && st.voices.length && !speechVoices.length) {
    speechVoices = st.voices;
    $('sSpeechVoice').innerHTML = speechVoices.map((v) => `<option value="${v.id}">${esc(v.label)}</option>`).join('');
    if (settings && settings.speech) $('sSpeechVoice').value = settings.speech.voice;
  }
  $('speechState').textContent = (st.azureError || (!localSelected && st.error)) ? (st.azureError || st.error) : azureReady
    ? ((st.azureSource || st.source) === 'ATC' ? 'Voix prête : clé Azure reprise de ton ATC.' : 'Voix prête : clé Azure du copilote.')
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
  if (!v.enabled || readonlyMode()) {
    window.CopiloteVoice.stop();
    mic.className = 'mic';
    $('micText').textContent = readonlyMode()?'Ordres Fenix indisponibles':'Voix désactivée';
    return;
  }
  await refreshVoiceStatus();
  if(readonlyMode())return;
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
    if(readonlyMode()){window.CopiloteVoice.stop();return;}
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
  if(readonlyMode())return;
  if (!settings || !settings.voice.enabled) { document.querySelector('[data-tab=reglages]').click(); return; }
  if (window.CopiloteVoice.ready) window.CopiloteVoice.listenFor(5000);
});
api.on('voice:ptt', () => { if (!readonlyMode()&&window.CopiloteVoice.ready) window.CopiloteVoice.listenFor(5000); });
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
let activeChecklist=null;
function showChecklist(c) {
  activeChecklist=c;
  const running = c && !c.done;
  $('clChecked').disabled = !running;
  window.CopiloteVoice?.setChecklistContext?.(running?c.token:null);
  $('clChecked').textContent=running?(c.items[c.index]?.manualFallback?'Confirmer manuellement':'Confirmer / '+(c.items[c.index]?.r||'Checked')):'Checked';
  $('clStop').disabled = !running;
  if (!c) { $('clTitle').textContent = 'AUCUNE CHECKLIST EN COURS'; $('clItems').innerHTML = ''; return; }
  $('clTitle').textContent = `${c.name.toUpperCase()}${c.done ? ' · TERMINÉE' : ''}`;
  $('clItems').innerHTML = c.items.map((it, i) => {
    const st = it.result === 'ok' ? '✓' : it.result === 'manual' ? '✓' : it.result === 'warn' ? '!' : it.result==='unknown'?'?':'';
    const cls = [it.result || '', !c.done && i === c.index ? 'cur' : ''].join(' ');
    const proof=it.result==='ok'?'Mesure vérifiée':it.result==='manual'?'Confirmé par le pilote':it.verification==='mismatch'?'Écart observé':it.verification==='unknown'?'Non vérifiable':it.canCheck?'Contrôle disponible':'Contrôle pilote';
    return `<li class="${cls}"><span class="st">${st}</span><span class="c">${esc(it.c)}${it.detail?`<small class="cldetail">${esc(it.detail)}</small>`:''}</span><span class="auto ${it.result||''}">${proof}</span><span class="r">${esc(it.r)}</span></li>`;
  }).join('');
  if (running) document.querySelector('[data-tab=checklists]').click();
}
$('clChecked').addEventListener('click', () => {const c=activeChecklist;if(c&&!c.done&&c.token)api.checklistAnswer({token:c.token,source:'button',manual:!!c.items[c.index]?.manualFallback});});
$('clStop').addEventListener('click', () => api.stopChecklist());

// ---------- surveillance de l’approche : information seulement ----------
function showApproachMonitor(r) {
  const box=$('approachMonitorChecks'),tag=$('approachMonitorTag'),meta=$('approachMonitorMeta');
  if(!r?.active){tag.className='tag';tag.textContent=settings?.approachMonitor===false?'Désactivée':'En attente';meta.textContent='Contrôle indicatif dans MSFS, aucune action sur l’avion.';box.replaceChildren();delete box.dataset.sig;return;}
  const labels={'pending':'Contrôle en cours','partial':'Contrôle incomplet','unstable':'Écart détecté','checks-ok':'Critères surveillés vérifiés'};
  tag.className='tag '+(r.state==='checks-ok'?'ok':r.state==='unstable'?'approach-warn':'');
  tag.textContent=labels[r.state]||'En attente';
  meta.textContent=(Number.isFinite(r.heightFt)?Math.round(r.heightFt)+' ft '+(r.heightSource||'')+' · ':'')+(Number.isFinite(r.vapp)?'VAPP '+Math.round(r.vapp)+' kt · ':'')+'Simulation uniquement';
  const sig=JSON.stringify([r.checks||[],r.unknown||[]]);if(box.dataset.sig===sig)return;box.dataset.sig=sig;
  if(!r.checks?.length&&r.unknown?.length){box.textContent=r.unknown.join(' · ');return;}
  box.replaceChildren(...(r.checks||[]).map(q=>{const el=document.createElement('div');el.className='approach-row '+q.state;const l=document.createElement('span');l.textContent=q.label;const v=document.createElement('b');v.textContent=q.state==='ok'?'✓ '+q.fr:q.state==='issue'?'! '+q.fr:q.state==='na'?'—': '? '+q.fr;el.append(l,v);return el;}));
}
api.on('approach-monitor',showApproachMonitor);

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
showStatus({sim:false,fenix:false,recognized:false,profileMode:'unknown',demo:false});
addBubble({ kind: 'info', fr: 'Bonjour ! Je détecte automatiquement ton avion dans MSFS 2024. Le Fenix A320 possède son copilote complet. A350 V2, PMDG 777 et iFly MAX 8 disposent de profils consultatifs distincts.', t: Date.now() });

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
