'use strict';
// Le cerveau du copilote : phases de vol, annonces, gestes, questions avec délai, checklists, MCDU.

const { EventEmitter } = require('events');
const mcdu = require('./mcdu');
const { CHECKLISTS } = require('./checklists');
const checklistRunner = require('./checklist-runner');
const {ApproachMonitor}=require('./approach-monitor');
const { wait } = require('./aircraft');
const gsxLib = require('./gsx');
const {proof: fcuApprProof}=require('./fcu-appr-proof');

const PHASES = ['PARKED', 'TAXI_OUT', 'TAKEOFF', 'CLIMB', 'CRUISE', 'DESCENT', 'APPROACH', 'LANDING', 'TAXI_IN'];
const PHASE_FR = {
  PARKED: 'Au parking', TAXI_OUT: 'Roulage', TAKEOFF: 'Décollage', CLIMB: 'Montée', CRUISE: 'Croisière',
  DESCENT: 'Descente', APPROACH: 'Approche', LANDING: 'Atterrissage', TAXI_IN: 'Roulage arrivée',
};

const DEFAULT_SETTINGS = {
  atcMode: 'auto', // auto | beyond | autonome | autre
  timeoutSec: 10,
  auto: {
    gear: true, flaps: true, lights: true, seatbelts: false, baro: true, spoilers: true,
    approachPhase: true, fcuAppr:true, stepClimb: true, flows: true, gsx: true, atcAltitude: true, apuDeparture: true, squawk: true, perfApprCheck: true, baroBoth: false,
  },
  transAlt: 5000,
  transLevel: 6000,
  landingFlaps: 'FULL',
  autobrakeLanding: 'LO',
  apuAfterLanding: true,
  fSpeed: 175,
  sSpeed: 210,
  approachPhaseNm: 15,
  watchMcdu: true,
  approachMonitor: true,
  testChannel: /-/.test(require('../../package.json').version), // recevoir les versions test
  sounds: true,
  voice: { enabled: false, mode: 'key', shortcut: 'Ctrl+Alt+C' },
  speech: { enabled: true, engine: 'azure', voice: 'fr-FR-RemyMultilingualNeural', localVoice: 'bm_george', key: '', region: 'francecentral' },
};

const FLAP_NAMES = ['0', '1', '2', '3', 'FULL'];
const FLAP_WORDS = { '0': 'zero', '1': 'one', '2': 'two', '3': 'three', FULL: 'full' };
const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const spellDigits = (n) => String(n).split('').map((d) => DIGITS[Number(d)] || d).join(' ');
const clearancePlanKey = (st) => JSON.stringify(st?.plan || null);
// The current ATC version may provide a structured timing policy. With
// older ATC builds, only an unambiguous descent order to the exact cleared
// level can accelerate the managed descent; a discretionary clearance does not.
function immediateDescent(st,ft){
  if(!st||!['descent','approach'].includes(st.phase)||Number(st.clearedFt)!==ft)return false;
  const policy=st.descentClearance;
  if(policy&&policy.ft===ft&&policy.mode==='immediate')return true;
  const msg=String(st.lastAtc?.text||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  if(/discretion|discretionary|maintenez|maintain present|attendez|stand by|negative/.test(msg))return false;
  const order=msg.match(/(?:\bdescendez|\bdescend|\bpoursuivez la descente(?: autorisee)? vers|\bcontinue(?: cleared)? descent to)\s+(?:(?:vers|to)\s+)?(?:(?:niveau|flight level|fl)\s*(\d{1,3})|(\d{3,5})\s*(?:ft|feet|pieds))\b/);
  return !!order&&(order[1]?Number(order[1])*100:Number(order[2]))===ft;
}

const rotationPlan = st => {
  const p=st?.plan;
  if(!p?.callsign||!p.origin||!p.dest)return null;
  return {key:JSON.stringify([p.callsign,p.origin,p.dest]),origin:p.origin,dest:p.dest,callsign:p.callsign};
};
const ROTATION_DEPARTURE = new Set(['gate','cleared','push','taxi','holding']);
const ROTATION_ARRIVAL = new Set(['DESCENT','APPROACH','LANDING','TAXI_IN','PARKED']);
const flText = (ft) => `flight level ${spellDigits(Math.round(ft / 100))}`;

function mergeSettings(base, over) {
  const out = JSON.parse(JSON.stringify(base));
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof out[k] === 'object') out[k] = { ...out[k], ...v };
    else out[k] = v;
  }
  return out;
}

class Copilot extends EventEmitter {
  constructor({ aircraft, profile, settings, log, settleMs }) {
    super();
    this.ac = aircraft;
    this.profile = profile;
    this.log = log || (() => {});
    this.settings = mergeSettings(DEFAULT_SETTINGS, settings);
    this.beyondDetected = false;
    this.phase = null;
    this.state = null;
    this.prev = null;
    this.view = {};
    this.flight = {};
    this.pending = null;
    this.queue = [];
    this.declined = {};
    this.checklist = null;
    this.approachMonitor=new ApproachMonitor();
    this.busy = false;
    this.timers = {};
    this.mcduScreen = null;
    this.mcduInfo = { td: null, sc: null, decel: null, lastScan: 0, onFpln: false };
    this.paused = false;
    this.timeScale = 1;
    this.settleMs = settleMs == null ? 8000 : settleMs; // données stables exigées au démarrage
    this.gsx = gsxLib.readGsx(null);
  }

  // ---------- réglages / ATC ----------
  updateSettings(s) {
    this.settings = mergeSettings(this.settings, s);
    if(this.settings.approachMonitor===false){this.approachMonitor.reset();this._monitorApproach(this.state,true);}
    this.emit('settings', this.settings);
  }

  get atc() {
    const m = this.settings.atcMode;
    if (m === 'auto') return this.atcLat ? 'atclat' : this.beyondDetected ? 'beyond' : 'autonome';
    return m;
  }

  setBeyondDetected(v) {
    if (this.beyondDetected !== v) {
      this.beyondDetected = v;
      this.emit('atc', { mode: this.atc, detected: v, atcLat: !!this.atcLat });
      if (this.settings.atcMode === 'auto') this.info(v ? 'Beyond ATC détecté : je ne touche ni aux fréquences ni au transpondeur.' : 'Beyond ATC non détecté : mode autonome.');
    }
  }

  // ---------- ATC Les Ailes Tricolores ----------
  // atcLink : objet { request(kind, fl) } fourni par l'appli (liaison réseau locale)
  setAtcLat(st, atcLink) {
    const was = !!this.atcLat;
    const prev = this.atcLat;
    this.atcLat = st || null;
    this.atcLatRecu = st ? Date.now() : 0;
    // Garder le dernier OFP réel même lorsque la liaison ATC est interrompue.
    const nextPlan=rotationPlan(st), lastPlan=this.lastRotationPlan;
    const changedPlan=!!nextPlan&&!!lastPlan&&nextPlan.key!==lastPlan.key;
    if(changedPlan) {
      this.rotationCandidate=lastPlan.dest===nextPlan.origin&&ROTATION_DEPARTURE.has(st.phase)&&
        ROTATION_ARRIVAL.has(this.phase) ? {key:nextPlan.key,from:lastPlan.callsign,to:nextPlan.callsign} : null;
      this.rotationStopped=null;
      if(this.rotationCandidate && this.state?.onGround===true) {
        // Une ancienne question d'arrivée ne doit pas s'exécuter sur le nouvel OFP.
        clearTimeout(this.timers.pending);clearTimeout(this.timers.next);
        this.queue=[];
        if(this.pending){this.pending=null;this.emit('pending',null);}
      }
    }
    if(nextPlan)this.lastRotationPlan=nextPlan;
    this._handleRunwayChange(st, nextPlan);
    const planChanged = changedPlan || (!!st && !!prev && clearancePlanKey(st) !== clearancePlanKey(prev));
    if (planChanged) {
      this.atcHandledStep = undefined;
      this.atcHandledFt = undefined;
      this.atcHandledSquawk = undefined;
      this.mcduInfo.td = null;
    }
    const armed = this.flight.descentArmed;
    const verify = this.flight.descentVerify;
    if (verify && (!st || planChanged || st.snapshot?.telemetryFresh!==false && Number(st.clearedFt) !== verify.ft)) delete this.flight.descentVerify;
    if (armed && (!st || planChanged || st.snapshot?.telemetryFresh!==false && Number(st.clearedFt) !== armed.ft)) {
      delete this.flight.descentArmed;
      this.log('Descente gérée désarmée : la clairance ou le vol a changé.');
    }
    if (atcLink) this.atcLink = atcLink;
    if (was !== !!st) {
      if(!st)this._dropQuestions(id=>/^(atc-|fcu-appr-)/.test(id));
      this.emit('atc', { mode: this.atc, detected: this.beyondDetected, atcLat: !!st });
      if (this.settings.atcMode === 'auto' || this.settings.atcMode === 'atclat') {
        this.info(st ? 'ATC Les Ailes Tricolores relié : je suis les niveaux qu\'il autorise et je fais les demandes de palier.' : 'ATC Les Ailes Tricolores n\'est plus relié.');
      }
    }
    // Nouveau vol : pas d'action issue du nouvel OFP avant validation de l'arrêt.
    if(st && this.atc === 'atclat' && this.rotationCandidate?.key===nextPlan?.key && this.rotationCandidate)return;
    if (st && this.atc === 'atclat') {
      this.atcLatDepartureSeen = true;
      delete this.flight.depBaroPending;
      this._initialQnhFromAtc(st);
    }
    // rien tant que le simulateur n'est pas chargé et l'avion stable (sinon il agit dans le vide)
    if (st && this.atc === 'atclat' && !this.paused && this.phase) this._atcLatLogic(prev, st);
  }

  _freshState(now=Date.now()) {
    const t=this.state?.t;
    // Les fixtures et la démo historique n'ont pas toujours de timestamp ;
    // SimConnect, lui, fournit t sur toutes les trames.
    return !!this.state && !this.paused && (t==null ? !this.state.title || !!this.ac.demo :
      Number.isFinite(t) && now-t>=0 && now-t<=2000);
  }

  _dropQuestions(predicate) {
    this.queue=this.queue.filter(q=>!predicate(q.id));
    if(this.pending&&predicate(this.pending.id))this._cancelPending();
  }

  _handleRunwayChange(st, plan) {
    if(!st||!plan)return;
    const validRwy=r=>typeof r==='string'&&/^(0[1-9]|[12][0-9]|3[0-6])[LRC]?$/.test(r);
    const prev=this.runwayContext;
    const next={key:plan.key,dep:validRwy(st.depRwy)?st.depRwy:null,arr:validRwy(st.arrRwy)?st.arrRwy:null};
    if(prev?.key===next.key){
      next.dep=next.dep||prev.dep;next.arr=next.arr||prev.arr;
      for(const role of ['dep','arr']){
        if(!prev[role]||!next[role]||prev[role]===next[role])continue;
        if(role==='dep'&&['PARKED','TAXI_OUT'].includes(this.phase)){
          this._dropQuestions(id=>/^(taxi-flow|atc-alt-initial-|belts-on-ground)/.test(id));
          // La nouvelle piste n'est pas une nouvelle autorisation de décollage.
          this.takeoffAutobrakeCancelledAt=st.lastAtc?.at;
          this.apuTaxiCancelledAt=st.lastAtc?.at;
          delete this.flight.lineUpClearance;delete this.flight.apuTaxiPermission;
          this.info('Piste de départ modifiée : '+prev.dep+' → '+next.dep+'. Vérifie PERF décollage, SID et briefing.');
        }
        if(role==='arr'&&['CRUISE','DESCENT','APPROACH','CLIMB'].includes(this.phase)){
          this._dropQuestions(id=>/^(fcu-appr-|appr-phase|gear-down|flaps-.*-dn)/.test(id));
          this.flight.approachRevision=(this.flight.approachRevision||0)+1;
          for(const k of ['fcuApprEvidence','fcuApprOffer','perfAppr','perfNextCheck','perfUnavailable','config1500'])delete this.flight[k];
          this.mcduInfo.decel=null;
          this.info('Piste d’arrivée modifiée : '+prev.arr+' → '+next.arr+'. Vérifie approche, PERF APPR et minimums ; aucun changement FCU automatique.');
        }
      }
    }
    this.runwayContext=next;
  }

  _goAround(s) {
    if(this.phase==='CLIMB')return;
    // Supprimer les gestes de l'ancienne approche, y compris les réponses
    // en attente. L'altitude suivante reste strictement celle de l'ATC.
    this._dropQuestions(id=>/^(fcu-appr-|appr-phase|gear-down|flaps-.*-dn|after-landing-flow|atc-descent|atc-alt-)/.test(id));
    this.flight.approachRevision=(this.flight.approachRevision||0)+1;
    this.flight.goAroundCount=(this.flight.goAroundCount||0)+1;
    for(const k of ['realLanding','tdT','spl','rev','decel','c70','posclimb','gearUpT','taxiLtOff','c1000','config1500',
      'perfAppr','perfNextCheck','perfUnavailable','minAgl','fcuApprOffer','fcuApprEvidence','apprActivated','appr-remind','descentArmed','descentVerify','descentCommanded','approachPreparation'])delete this.flight[k];
    // Une ancienne clairance de descente ne doit pas être rejouée lors de la remise de gaz.
    this.atcHandledFt=Number(this.atcLat?.clearedFt);
    this.mcduInfo.decel=null;this.mcduInfo.td=null;
    for(const k of ['ga','gnd','slow','crz','dsc1'])delete this.timers['hold_'+k];
    this.warn('Go around','Remise des gaz confirmée : je repasse en montée ; approche et contrôles réarmés.');
    this._setPhase('CLIMB');
  }

  // Réarmement d'une rotation, sans annuler la nouvelle clairance.
  // Deux plans différents qui s'enchaînent au même aéroport sont requis ;
  // une reconnexion au même vol ne doit jamais réinitialiser une approche.
  _maybeStartRotation(s,now=Date.now()) {
    const r=this.rotationCandidate, st=this.atcLat;
    if(!r)return false;
    const ready=this.atc==='atclat' && st && rotationPlan(st)?.key===r.key &&
      ROTATION_DEPARTURE.has(st.phase) && !this.paused && !this.busy &&
      ROTATION_ARRIVAL.has(this.phase) &&
      Number.isFinite(this.atcLatRecu) && now-this.atcLatRecu>=0 && now-this.atcLatRecu<=4000 &&
      s?.onGround===true && Number.isFinite(s.gs) && s.gs>=0 && s.gs<1.5 &&
      (s.enginesRunning===0 || s.parkBrake===true) && !this._gsxPushing() &&
      Number.isFinite(s.t) && now-s.t>=0 && now-s.t<=2000;
    if(!ready){this.rotationStopped=null;return false;}
    if(!this.rotationStopped||s.t<this.rotationStopped.last||s.t-this.rotationStopped.last>1500) {
      this.rotationStopped={first:s.t,last:s.t};
      return false;
    }
    this.rotationStopped.last=s.t;
    if(s.t-this.rotationStopped.first<2000)return false;

    for(const k of Object.keys(this.timers)){clearTimeout(this.timers[k]);clearInterval(this.timers[k]);}
    this.timers={};this.queue=[];
    if(this.pending){this.pending=null;this.emit('pending',null);}
    if(this.checklist){this.checklist=null;this.emit('checklist',null);}
    this.flight={};this.declined={};this.doneAt={};
    this.mcduInfo={td:null,sc:null,decel:null,lastScan:0,onFpln:false};
    this.atcHandledFt=undefined;this.atcHandledSquawk=undefined;this.atcHandledStep=undefined;
    this.atcInitialAltitude=undefined;this.atcInitialQnh=undefined;this.atcInitialCancelled=undefined;
    this.apuTaxiCancelledAt=undefined;this.takeoffAutobrakeCancelledAt=undefined;
    this.autobrakeWatch=null;this.atcLatDepartureSeen=true;
    this.rotationCandidate=null;this.rotationStopped=null;
    this.emit('rotation',{at:now,phase:'PARKED'});
    this._setPhase('PARKED',true);
    this.info('Nouvelle rotation '+r.from+' → '+r.to+' : procédures de départ réarmées.');
    return true;
  }

  // Un ancien ATC ou une trame incomplète ne vaut pas une fin de lecture.
  _initialClearance(st) {
    const tx = st?.initialClearanceAudio;
    if (!tx || !['cleared','push','taxi','holding'].includes(st.phase) || !['audio','text'].includes(tx.mode) || tx.status !== 'complete' ||
        typeof tx.id !== 'string' || !tx.id || tx.id.length > 200 ||
        !Number.isFinite(tx.at) || Date.now() - tx.at > 30 * 60_000 || tx.at > Date.now() + 2000 ||
        this.atc !== 'atclat' || Date.now() - (this.atcLatRecu || 0) > 4000 || this.paused || this.state?.onGround !== true ||
        !['PARKED','TAXI_OUT'].includes(this.phase) || this.atcInitialCancelled === tx.id) return null;
    return tx;
  }

  _initialQnhFromAtc(st) {
    const tx = this._initialClearance(st), q = Math.round(Number(st.depQnh));
    if (!tx || tx.depQnh !== q || !st.squawk || q <= 900 || q >= 1100 || !Number.isFinite(q) || !this.settings.auto.baro ||
        this.atcInitialQnh === tx.id || !this.ac.qnhReady(this.baroSide())) return;
    const valid = () => this._initialClearance(this.atcLat)?.id === tx.id && this.atcLat.initialClearanceAudio.depQnh === q &&
      Math.round(Number(this.atcLat?.depQnh)) === q && this.settings.auto.baro;
    this.atcInitialQnh = tx.id;
    this.departureBaro(q, valid).catch(e => this.log('QNH ATC : ' + e.message));
  }

  _requiresDepartureAudio() {
    return this.atc === 'atclat' || (this.settings.atcMode === 'auto' && this.atcLatDepartureSeen);
  }

  // Durée estimée d'un message du contrôleur (voix Azure : environ 14 caractères par seconde).
  static speechMs(text) { return 1000 + String(text || '').length * 70; }

  async setFcuOrWarn(ft, valid = () => true) {
    let mismatch = null;
    const ok = await this.ac.setFcuAltitude(ft, valid, shown => { mismatch = shown; });
    if (!valid()) return false;
    if (ok) return true;
    this.fcuManual(ft, mismatch);
    return false;
  }

  fcuManual(ft, shown = null) {
    if (shown !== null) {
      this.warn(`FCU shows ${spellDigits(shown)} feet. Set ${spellDigits(ft)} feet manually.`,
        `Le FCU affiche ${shown.toLocaleString('fr-FR')} ft. Règle ${ft.toLocaleString('fr-FR')} ft à la main.`);
      return;
    }
    this.say(`Unable to set altitude. Set ${spellDigits(ft)} feet manually on the FCU.`, `Affiche ${ft} ft à la main au FCU : je n’ai pas pu confirmer le réglage.`);
  }

  // Diagnostic passif : distinguer un voyant éteint d'une télémétrie perdue.
  watchAutobrake(s) {
    const age = Date.now() - s?.t;
    const valid = Number.isFinite(age) && age >= 0 && age <= 1500 && !this.paused;
    const lamps = ['MAX','MED','LO'].map(mode => s?.lv?.['I_MIP_AUTOBRAKE_'+mode+'_L']);
    const m = this.autobrakeWatch;
    if (!valid || !lamps.every(v => v === 0 || v === 1)) {
      if (m?.confirmed) this.log('Autobrake suivi : lecture voyants interrompue ; état non confirmé.');
      this.autobrakeWatch = null;
      return;
    }
    if (m && s.t <= m.t) return;
    const modes = ['MAX','MED','LO'].filter((_,i)=>lamps[i]===1);
    const mode = modes.join('+') || 'OFF';
    const number = n => Number.isFinite(n) ? Math.round(n*10)/10 : 'indisponible';
    const named = v => typeof v === 'boolean' ? (v ? 'oui' : 'non') : 'indisponible';
    const brakes = s.brakes && Number.isFinite(s.brakes.t) && s.t-s.brakes.t >= 0 && s.t-s.brakes.t <= 1000 ? s.brakes : null;
    const context = {
      phase:this.phase, sol:named(s.onGround), gs_kt:number(s.gs),
      freinParking:named(s.parkBrake),
      freinG_pct:number(brakes?.left), freinD_pct:number(brakes?.right),
      ageFreins_ms:number(brakes ? s.t-brakes.t : NaN),
      spoilersSelecteur:number(s.lv?.A_FC_SPEEDBRAKE), spoilersPosition:number(s.spoilers),
      moteurs:number(s.enginesRunning), N1G:number(s.n1_1), N1D:number(s.n1_2),
      GSX_depart:this.gsx?.departure, GSX_push:this.gsx?.pushStatus,
      gesteCopiloteAutobrake:!!this.ac?._autobrakeBusy
    };
    const seen = m && s.t-m.t <= 1500 ? m : {};
    const count = seen.candidate === mode ? (seen.count || 0)+1 : 1;
    const next = this.autobrakeWatch = {t:s.t,candidate:mode,count,confirmed:seen.confirmed,context,confirmedContext:seen.confirmedContext};
    if (next.confirmed === mode) { next.confirmedContext = context; return; }
    if (count < 2) return;
    const before = next.confirmed;
    next.confirmed = mode;
    next.confirmedContext = context;
    this.log('Autobrake suivi : '+(before ? before+' → '+mode : 'état initial '+mode)+' ; contexte='+JSON.stringify(context)+(before ? ' ; mesure précédente='+JSON.stringify(seen.confirmedContext) : ''));
  }

  async confirmAutobrake(mode, valid) {
    const ok = await this.ac.setAutobrake(mode, valid);
    if (!ok && (!valid || valid())) this.warn('Check autobrake '+mode, 'Vérifie l’autobrake '+mode+' : voyant non confirmé.');
    return ok;
  }

  _atcLatLogic(prev, st) {
    const a = this.settings.auto;
    // message du contrôle : on l'affiche, et on attend qu'il ait fini de parler avant d'agir
    const last = st.lastAtc;
    if (last && (!prev || !prev.lastAtc || prev.lastAtc.at !== last.at || prev.lastAtc.text !== last.text)) {
      const duplicate = this.flight.descentArmed && prev?.lastAtc?.text===last.text &&
        prev.lastAtc.station===last.station && Number.isFinite(last.at) && Number.isFinite(prev.lastAtc.at) &&
        last.at>=prev.lastAtc.at && last.at-prev.lastAtc.at<90000 &&
        immediateDescent(st,Number(st.clearedFt));
      if(!duplicate){
        this.emit('bubble', { en: null, fr: `${last.station} : ${last.text}`, kind: 'atc', t: Date.now() });
        this.atcBusyUntil = Date.now() + Copilot.speechMs(last.text) / this.timeScale + this.reactionMs();
      } else this.log('Descente : rappel identique, la temporisation radio n’est pas réarmée.');
    }
    const grounded = this.state?.onGround === true, airborne = this.state?.onGround === false;
    const initial = grounded ? this._initialClearance(st) : null;
    if (!initial && Date.now() < (this.atcBusyUntil || 0)) return;
    // niveau / altitude autorisés (on retient ce qui a déjà été traité)
    const ft = Number(st.clearedFt);
    if (this.atcHandledFt === undefined) this.atcHandledFt = NaN; // déjà au FCU : « already » évite un geste inutile
    const already = Number.isFinite(this.view.fcuAlt) && Math.abs(this.view.fcuAlt - ft) < 50;
    if (Number.isFinite(ft) && ft > 0 && this.state && (grounded ? initial && initial.clearedFt === ft && this.atcInitialAltitude !== initial.id : airborne && ft !== this.atcHandledFt)) {
      if (airborne || already) this.atcHandledFt = ft;
      if (initial && already) this.atcInitialAltitude = initial.id;
      const down = this.state.onGround === false && Number.isFinite(this.state.alt) && ft < this.state.alt;
      if (!already || down) {
        const lvl = ft >= 10000 && ft % 1000 === 0 && ft >= (this.settings.transAlt || 5000) + 1000 ? flText(ft) : `${spellDigits(ft)} feet`;
        const fr = ft >= 10000 ? `FL${Math.round(ft / 100)}` : `${ft} ft`;
        if (this.state.onGround) {
          const valid = () => this._initialClearance(this.atcLat)?.id === initial.id && this.atcLat.initialClearanceAudio.clearedFt === ft && Number(this.atcLat?.clearedFt) === ft;
          this.ask('atc-alt-initial-' + initial.id, `Initial climb ${lvl}, set?`, `Le contrôle nous donne ${fr} en montée initiale. Je l'affiche au FCU ?`, {
            auto: a.atcAltitude !== false, valid,
            onNo: () => { if (valid()) this.atcInitialAltitude = initial.id; },
            onYes: async () => {
              if (!valid()) return;
              this.atcInitialAltitude = initial.id;
              this.atcHandledFt = ft;
              if (await this.setFcuOrWarn(ft, valid)) this.say(`${lvl} set`, `${fr} affiché au FCU`);
            },
          });
        } else if (down) {
          const flight = this.flight;
          const plan = clearancePlanKey(st);
          const valid = () => this.flight === flight && this._managedClearanceValid(ft, plan);
          this.ask('atc-alt-' + ft, `Descend ${lvl}, set?`,
            `Le contrôle nous autorise ${fr}. J’affiche l’altitude et j’utilise la descente gérée ?`, {
            auto: a.atcAltitude !== false, valid,
            onYes: async () => {
              if (!valid()) return;
              if (!(await this.setFcuOrWarn(ft, valid)) || !valid()) return;
              if (this.phase === 'APPROACH') {
                return this.say(`${lvl} set`, `${fr} affiché au FCU, sans changer le mode d’approche.`);
              }
              const record = this.flight.descentArmed = { ft, plan };
              const acted = await this._engageManagedDescent(record);
              if (!acted && this.flight.descentArmed === record) {
                this.say(`${lvl} set`, immediateDescent(this.atcLat,ft)?`${fr} affiché. Descente ordonnée : je pousse ALT à la fin du message radio.`:`${fr} affiché. J’attends le point de descente du MCDU pour pousser le bouton ALT.`);
              }
            },
          });
        } else {
          const up = ft > (this.state.alt || 0);
          const flight = this.flight;
          const plan = clearancePlanKey(st);
          const valid = () => this.flight === flight && !this.paused && this.state?.onGround === false &&
            this.atcLat && Number(this.atcLat.clearedFt) === ft && clearancePlanKey(this.atcLat) === plan;
          this.ask('atc-alt-' + ft, `${up ? 'Climb' : 'Descend'} ${lvl}, set?`, `Le contrôle nous autorise ${fr}. Je l'affiche et j'engage la ${up ? 'montée' : 'descente'} ?`, {
            auto: a.atcAltitude !== false, valid,
            onYes: async () => {
              if (!(await this.setFcuOrWarn(ft, valid)) || !valid()) return;
              const engaged = await this.ac.pullAltitude();
              if (!engaged) return this.warn('Check the FCU vertical mode', 'Altitude affichée, vérifie le mode vertical du FCU');
              this.say(`${lvl} set`, `${fr} affiché, ${up ? 'montée' : 'descente'} engagée`);
            },
          });
        }
      }
    }
    if (Date.now() < (this.atcBusyUntil || 0)) return; // ne change pas le délai des autres procédures
    // code transpondeur donné par le contrôle
    const sq = st.squawk ? String(st.squawk).padStart(4, '0') : null;
    // déjà affiché dans l'avion : rien à faire. Pas encore réussi (avion pas sous tension) : nouvel essai toutes les 30 s
    if (sq && this.flight.squawkRetry === sq && Date.now() > (this.flight.squawkRetryAt || 0)) {
      if (this.ac.squawkIs(sq)) { this.flight.squawkRetry = null; this.say(`Squawk ${spellDigits(sq)} set`, `Transpondeur ${sq} affiché`); }
      else if ((this.flight.squawkTries || 0) < 10) {
        this.flight.squawkTries = (this.flight.squawkTries || 0) + 1; this.flight.squawkRetryAt = Date.now() + 30000;
        this.ac.setSquawk(sq).then((ok) => { if (ok && this.flight.squawkRetry === sq) { this.flight.squawkRetry = null; this.say(`Squawk ${spellDigits(sq)} set`, `Transpondeur ${sq} affiché`); } });
      } else { this.flight.squawkRetry = null; this.info(`Je n'arrive pas à afficher le transpondeur ${sq} : affiche-le sur le boîtier ATC du piédestal.`); }
    }
    if (sq && sq !== this.atcHandledSquawk) {
      this.atcHandledSquawk = sq;
      if (!this.ac.squawkIs(sq)) {
        this.ask('atc-squawk-' + sq, `Squawk ${spellDigits(sq)}, set?`, `Le contrôle nous donne le transpondeur ${sq}. Je l'affiche ?`, {
          auto: a.squawk !== false, valid: () => this.atcLat && String(this.atcLat.squawk).padStart(4, '0') === sq,
          onYes: async () => {
            const ok = await this.ac.setSquawk(sq);
            if (ok) this.say(`Squawk ${spellDigits(sq)} set`, `Transpondeur ${sq} affiché`);
            else { this.flight.squawkRetry = sq; this.flight.squawkTries = 0; this.flight.squawkRetryAt = Date.now() + 30000;
              this.info(`Le transpondeur ${sq} ne s'affiche pas encore (avion pas sous tension ?) : je réessaie toutes les 30 secondes.`); }
          },
        });
      }
    }
    // palier proposé par le contrôle : le copilote fait la demande
    const so = st.stepOffer;
    const sc = this._mcduPublic().sc;
    const mcduImminent = this.mcduInfo.sc?.seenAt >= Date.now() - 240000 &&
      sc?.alt > (this.state?.alt || 0) + 500 && sc.mins !== null && sc.mins > -2 && sc.mins <= 3;
    if (so && so.fl && this.atcHandledStep !== so.fl && (!mcduImminent || so.fl === Math.round(sc.alt / 100))) {
      this.askAtcStep(so.fl, () => this.atcLat?.stepOffer?.fl === so.fl);
    }
  }

  askAtcStep(fl, valid) {
    if (Date.now() < (this.flight.stepRetryAt || 0) || !Number.isInteger(fl) || fl < 100 || fl > 450 || this.atcHandledStep === fl) return;
    if (this.atcLat?.phase !== 'cruise' || this.phase !== 'CRUISE' ||
        fl * 100 <= Math.max(this.state?.alt || 0, this.atcLat.clearedFt || 0) + 500) return;
    this.atcHandledStep = fl;
    const plan = JSON.stringify(this.atcLat.plan || null);
    this.ask('atc-step-' + fl, `Request flight level ${spellDigits(fl)}?`, `Je demande le palier FL${fl} au contrôle ?`, {
      auto: this.settings.auto.stepClimb,
      valid: () => this.atc === 'atclat' && this.phase === 'CRUISE' &&
        this.atcLat?.phase === 'cruise' && JSON.stringify(this.atcLat.plan || null) === plan &&
        fl * 100 > Math.max(this.state?.alt || 0, this.atcLat.clearedFt || 0) + 500 && valid(),
      onYes: async () => {
        if (!await this.requestAtc('level', fl) && this.atcHandledStep === fl) {
          this.atcHandledStep = undefined;
          this.flight.stepRetryAt = Date.now() + 20000;
        }
      },
    });
  }

  // petit temps de réaction humain avant d'agir (1,5 à 3 s)
  reactionMs() { return (1500 + Math.random() * 1500) / this.timeScale; }

  async requestAtc(kind, fl) {
    if (!this.atcLink) return false;
    const ok = await this.atcLink.request(kind, fl);
    if (ok) this.say(kind === 'level' ? `Requesting flight level ${spellDigits(fl)}` : 'Requesting descent', kind === 'level' ? `Demande du FL${fl} envoyée au contrôle` : 'Demande de descente envoyée au contrôle');
    else this.warn('Request not sent', 'Le contrôle n\'a pas accepté la demande');
    return ok;
  }

  // ---------- bulles ----------
  say(en, fr, kind = 'callout') {
    if (en) en = en.charAt(0).toUpperCase() + en.slice(1);
    this.emit('bubble', { en, fr, kind, t: Date.now() });
    this.log(`[${kind}] ${en}${fr ? ' — ' + fr : ''}`);
  }
  info(fr) { this.say(null, fr, 'info'); }
  warn(en, fr) { this.say(en, fr, 'warn'); }

  // ---------- questions avec délai ----------
  ask(id, en, fr, { onYes, onNo, auto = true, mustAnswer = false, valid = null } = {}) {
    if (this.pending && this.pending.id === id) return;
    if (this.queue.some((q) => q.id === id)) return;
    const until = this.declined[id];
    if (until && Date.now() < until) return;
    if (this.doneAt && Date.now() - (this.doneAt[id] || 0) < 10000) return;
    const q = { id, en, fr, onYes, onNo, auto: auto && !mustAnswer, mustAnswer, valid };
    if (this.pending || this.queue.length) this.queue.push(q);
    else this._showQuestion(q);
  }

  _showQuestion(q) {
    this.pending = q;
    const timeout = Math.max(3, Number(this.settings.timeoutSec) || 10);
    // Sans action automatique, la question disparaît d'elle-même au bout d'un moment (= non).
    const life = q.auto ? timeout : q.mustAnswer ? 0 : Math.max(20, timeout * 2);
    q.deadline = q.auto ? Date.now() + timeout * 1000 : 0;
    this.emit('pending', { id: q.id, en: q.en, fr: q.fr, deadline: q.deadline, auto: q.auto, mustAnswer: q.mustAnswer });
    this.say(q.en, q.fr, 'question');
    clearTimeout(this.timers.pending);
    if (life) {
      this.timers.pending = setTimeout(() => {
        if (this.pending === q) this._resolve(q.auto, true);
      }, life * 1000);
    }
  }

  _resolve(yes, byTimeout = false) {
    const q = this.pending;
    if (!q) return;
    clearTimeout(this.timers.pending);
    this.pending = null;
    this.emit('pending', null);
    if (yes && (this.paused || (this.state && !this._freshState()) || (q.valid && !q.valid()))) {
      this.log('Réponse ignorée : le contexte ou la télémétrie a changé.');
      yes=false;
      // Ni action ni refus enregistré pour une proposition devenue obsolète.
      clearTimeout(this.timers.next);
      this.timers.next=setTimeout(()=>this._showNext(),700);
      return;
    }
    if (yes) {
      // l'avion met quelques secondes à montrer le résultat (volets en mouvement…) : pas de nouvelle question identique tout de suite
      (this.doneAt = this.doneAt || {})[q.id] = Date.now();
      if (byTimeout) this.log(`Pas de réponse : « ${q.en} » → je le fais.`);
      Promise.resolve(q.onYes && q.onYes(byTimeout)).catch((e) => this.log('Erreur action : ' + e.message));
    } else {
      this.declined[q.id] = Date.now() + (byTimeout ? 60000 : 25000);
      if (q.onNo) q.onNo();
    }
    clearTimeout(this.timers.next);
    this.timers.next = setTimeout(() => this._showNext(), 700);
  }

  _showNext() {
    if (this.pending) return;
    while (this.queue.length) {
      const next = this.queue.shift();
      const until = this.declined[next.id];
      if (until && Date.now() < until) continue;
      if (next.valid && !next.valid()) continue;
      this._showQuestion(next);
      return;
    }
  }

  answer(yes) { this._resolve(yes, false); }

  _cancelPending() {
    clearTimeout(this.timers.pending);
    this.log(`Question retirée (plus d'actualité) : ${this.pending.en}`);
    this.pending = null;
    this.emit('pending', null);
    clearTimeout(this.timers.next);
    this.timers.next = setTimeout(() => this._showNext(), 700);
  }

  // ---------- vue simplifiée de l'avion ----------
  _buildView(s) {
    const lv = s.lv || {};
    const v = (n) => (Number.isFinite(lv[n]) ? lv[n] : null);
    const c = this.profile.controls;
    const nameOf = (key, val) => {
      if (val === null) return null;
      const e = Object.entries(c[key].values).find(([, x]) => x === Math.round(val));
      return e ? e[0] : null;
    };
    const flapsIdx = v('S_FC_FLAPS');
    const qnhLight = v('I_FCU_EFIS1_QNH');
    return {
      gear: v('S_MIP_GEAR') === null ? (s.gearPos > 0.5 ? 'down' : 'up') : v('S_MIP_GEAR') >= 0.5 ? 'down' : 'up',
      flaps: flapsIdx === null ? null : Math.round(flapsIdx),
      flapsName: flapsIdx === null ? '?' : FLAP_NAMES[Math.round(flapsIdx)] || '?',
      spoilersArmed: v('A_FC_SPEEDBRAKE') !== null && Math.round(v('A_FC_SPEEDBRAKE')) === c.spoilers.values.armed,
      landingLights: nameOf('landingLights', v('S_OH_EXT_LT_LANDING_L')),
      nose: nameOf('noseLight', v('S_OH_EXT_LT_NOSE')),
      rwyTurnoff: v('S_OH_EXT_LT_RWY_TURNOFF') > 0.5,
      strobe: nameOf('strobe', v('S_OH_EXT_LT_STROBE')),
      beacon: v('S_OH_EXT_LT_BEACON') > 0.5,
      seatbelts: v('S_OH_SIGNS') > 0.5,
      apuMaster: v('S_OH_ELEC_APU_MASTER') > 0.5,
      apuAvail: v('I_OH_ELEC_APU_START_U') > 0.5,
      apuBleed: v('S_OH_PNEUMATIC_APU_BLEED') > 0.5,
      baroStd: qnhLight === null ? null : qnhLight < 0.5,
      qnh: v('N_FCU_EFIS1_BARO_HPA'),
      baroStdFo: v('I_FCU_EFIS2_QNH') === null ? null : v('I_FCU_EFIS2_QNH') < 0.5,
      qnhFo: v('N_FCU_EFIS2_BARO_HPA'),
      fcuAlt: v('N_FCU_ALTITUDE'),
      autobrake: v('I_MIP_AUTOBRAKE_MAX_L') > 0.5 ? 'MAX' : v('I_MIP_AUTOBRAKE_MED_L') > 0.5 ? 'MED' : v('I_MIP_AUTOBRAKE_LO_L') > 0.5 ? 'LO' : null,
      v1: v('N_MISC_PERF_TO_V1') || 0,
      vr: v('N_MISC_PERF_TO_VR') || 0,
      v2: v('N_MISC_PERF_TO_V2') || 0,
      parkBrake: s.parkBrake,
      enginesRunning: s.enginesRunning,
    };
  }

  // ---------- boucle principale ----------
  onState(s) {
    this.prev = this.state;
    this.state = s;
    this.view = this._buildView(s);
    const prevGsx = this.gsx;
    this.gsx = gsxLib.readGsx(s.lv);
    // Chargement du simulateur (écran « Prêt à voler », téléportation) : les valeurs sautent pendant
    // quelques secondes. On ne démarre qu'avec des données stables 8 s, et on repart de zéro sur un saut.
    const jump = this.prev && (Math.abs((s.alt || 0) - (this.prev.alt || 0)) > 3000 || (s.onGround !== this.prev.onGround && Math.abs((s.alt || 0) - (this.prev.alt || 0)) > 1000));
    if (jump && this.phase) {
      this.autobrakeWatch=null;
      this.log('Saut de position (chargement ou téléportation) : je reprends la phase de vol à zéro.');
      this._dropQuestions(()=>true);this.phase=null;this.flight={};delete this.timers.hold_init;
    }
    if(this.paused){this._monitorApproach(s,true);this._dropQuestions(()=>true);delete this.timers.hold_ga;delete this.timers.hold_init;
      this.emit('view',{gsx:this.gsx,view:this.view,phase:this.phase,phaseFr:PHASE_FR[this.phase],state:s});return;
    }
    if (!this.phase) {
      // Pendant le chargement, MSFS peut signaler un avion immobile en l'air à une altitude non nulle.
      const plausible = !this.paused && Number.isFinite(s.alt) &&
        (s.onGround === true || (s.onGround === false && s.agl > 30 && s.ias > 80));
      const steady = plausible && this.prev && s.onGround === this.prev.onGround &&
        Math.abs(s.alt - this.prev.alt) < 200;
      if (this.settleMs > 0 ? !this._hold('init', steady, this.settleMs) : !plausible) {
        this._monitorApproach(s,true);
        this.emit('view', { gsx: this.gsx, view: this.view, phase: null, phaseFr: 'En attente du simulateur', state: { ias: s.ias, alt: s.alt, agl: s.agl, vs: s.vs, gs: s.gs, onGround: s.onGround, title: s.title } });
        return;
      }
      delete this.timers.hold_init;
      this.log(`Initialisation : sol=${s.onGround}, IAS=${s.ias} kt, AGL=${s.agl} ft, altitude=${s.alt} ft`);
      this._initPhase(s);
    }
    if (!s.onGround) delete this.timers.hold_gnd;
    // temps réellement passé en vol (sert à reconnaître un vrai atterrissage)
    if (s.onGround===false && s.agl > 100 && s.ias > 80) this.flight.airMs = (this.flight.airMs || 0) + (Number.isFinite(this.prev?.t) && Number.isFinite(s.t) ? Math.max(0,Math.min(2000,s.t-this.prev.t)) : 250) * this.timeScale;
    this._maybeStartRotation(s);
    this._updatePhase(s);
    this._monitorApproach(s);
    this._verifyManagedDescent(s);
    this.watchAutobrake(s);
    if (!this.paused && this.flight.descentArmed)
      this._engageManagedDescent().catch(e => this.log('Descente gérée : ' + e.message));
    if (!s.onGround || !['PARKED', 'TAXI_OUT'].includes(this.phase)) delete this.flight.depBaroPending;
    if (this.flight.depBaroPending && !this._requiresDepartureAudio()) this.departureBaro(this.flight.depBaroPending);
    if (!this.paused) this._phaseLogic(s);
    this.maybeLineUpFromAtc();
    this.maybeTakeoffAutobrake().catch(e => this.log('Autobrake départ : ' + e.message));
    if (!this.paused) this._gsxLogic(prevGsx, this.gsx, s);
    if (this.settings.auto.lights && this.atc === 'atclat' && this.atcLat?.phase === 'taxi' &&
        Date.now() >= (this.atcBusyUntil || 0)) {
      this.departureTaxiLights().catch(e => this.log('Feux de roulage : ' + e.message));
    }
    this.maybeDepartureApuOff().catch(e => this.log('APU départ : ' + e.message));
    if (!this.paused && this.flight.apuWantBleed && this.view.apuAvail && s.onGround && s.enginesRunning < 2) {
      this.flight.apuWantBleed = false;
      const flight=this.flight;
      const valid=()=>this._phaseValid(flight,['PARKED','TAXI_OUT'],true)&&this.state.enginesRunning<2&&this.state.lv?.I_OH_ELEC_APU_START_U===1;
      if (!this.view.apuBleed) this._confirmed('apuBleed', 'on',valid).then(ok=>ok?this.say('APU available, APU bleed on', 'APU disponible, APU bleed ouvert'):this.warn('Check APU bleed','APU bleed non confirmé.'));
      else this.say('APU available', 'APU disponible');
    }
    if (this.pending && this.pending.valid && !this.pending.valid()) this._cancelPending();
    if (!this._lastMcduEmit || Date.now() - this._lastMcduEmit > 1000) {
      this._lastMcduEmit = Date.now();
      this.emit('mcdu', this._mcduPublic());
    }
    this.emit('view', { gsx: this.gsx, view: this.view, phase: this.phase, phaseFr: PHASE_FR[this.phase], state: {
      ias: s.ias, alt: s.alt, agl: s.agl, vs: s.vs, gs: s.gs, onGround: s.onGround, title: s.title,
    } });
  }

  _monitorApproach(s, inactive=false) {
    const ctx={flight:this.flight,phase:this.phase,paused:this.paused||inactive||this.settings.approachMonitor===false,
      landingFlaps:this.settings.landingFlaps,autobrakeLanding:this.settings.autobrakeLanding,atc:this.atcLat,atcAt:this.atcLatRecu};
    const r=this.approachMonitor.update(s,ctx);
    if(r?.callout){const x=r.callout;(x.kind==='warn'?this.warn:this.say).call(this,x.en,x.fr);}
    if(r?.report){const {at,...fields}=r.report,k=JSON.stringify(fields);if(k!==this.approachReportKey){this.approachReportKey=k;this.emit('approach-monitor',r.report);}}
  }

  _initPhase(s) {
    if (s.onGround) this._setPhase(s.enginesRunning ? (s.gs > 3 ? 'TAXI_OUT' : 'PARKED') : 'PARKED', true);
    else if (s.alt > 10000 && Math.abs(s.vs) < 300) this._setPhase('CRUISE', true);
    else this._setPhase(s.vs >= 0 ? 'CLIMB' : 'DESCENT', true);
  }

  _setPhase(p, silent = false) {
    if (this.phase === p) return;
    const old = this.phase;
    this.phase = p;
    this.phaseSince = Date.now();
    this.emit('phase', { phase: p, fr: PHASE_FR[p] });
    this.log(`Phase : ${old || '-'} → ${p}`);
    if (!silent) this._onPhaseEnter(p, old);
  }

  _since(t) { return (Date.now() - t) * this.timeScale; }

  _hold(key, cond, ms) {
    // vrai si "cond" est restée vraie pendant "ms"
    if (!cond) { delete this.timers['hold_' + key]; return false; }
    if (!this.timers['hold_' + key]) this.timers['hold_' + key] = Date.now();
    return (Date.now() - this.timers['hold_' + key]) * this.timeScale >= ms;
  }

  // Retour au sol : vrai atterrissage seulement après au moins une minute de vol réel.
  _groundAgain() {
    if (!this._hold('gnd', true, 1500)) return;
    if ((this.flight.airMs || 0) >= 60000) { this.flight.realLanding = true; this._setPhase('LANDING'); }
    else { this.log('Au sol sans vrai vol : pas de procédure d\'atterrissage.'); this.phase = null; delete this.timers.hold_init; }
  }

  _updatePhase(s) {
    if(!this._freshState())return;
    const p = this.phase;
    const n1 = ((s.n1_1 || 0) + (s.n1_2 || 0)) / 2;
    switch (p) {
      case 'PARKED':
        if (s.onGround && s.enginesRunning > 0 && this.prev && this.prev.enginesRunning === 0 && !this.flight.beforePushDone) this.beforePushback('Mise en route');
        if (s.onGround && s.enginesRunning > 0 && s.gs > 3 && !this._gsxPushing()) this._setPhase('TAXI_OUT');
        if (this._hold('air', !s.onGround && s.agl > 100 && s.ias > 80, 5000)) this._setPhase('CLIMB');
        break;
      case 'TAXI_OUT':
        if (s.onGround && s.ias > 40 && n1 > 50) this._setPhase('TAKEOFF');
        if (s.enginesRunning === 0 && s.parkBrake) this._setPhase('PARKED');
        break;
      case 'TAKEOFF':
        if (!s.onGround && s.agl > 30) this._setPhase('CLIMB');
        else if (s.onGround && s.ias < 30 && this._since(this.phaseSince) > 5000) { this.warn('Rejected takeoff', 'Décollage interrompu'); this._setPhase('TAXI_OUT'); }
        break;
      case 'CLIMB':
        if (this._hold('crz', s.alt > 9000 && Math.abs(s.vs) < 250, 45000)) this._setPhase('CRUISE');
        else if (this._hold('dsc1', s.vs < -800 && s.alt > 3000, 30000)) this._setPhase('DESCENT');
        if (s.onGround) this._groundAgain();
        break;
      case 'CRUISE':
        if (this._hold('dsc', s.vs < -700, 12000)) this._setPhase('DESCENT');
        else if (this._hold('clb', s.vs > 800, 15000)) this._setPhase('CLIMB');
        break;
      case 'DESCENT':
        if ((s.agl < 4000 && s.vs < 0) || (this.view.flaps >= 1 && s.agl < 9000)) this._setPhase('APPROACH');
        else if (this._hold('crz2', Math.abs(s.vs) < 250 && s.alt > 9000, 60000)) this._setPhase('CRUISE');
        break;
      case 'APPROACH': {
        if (s.onGround===true) {delete this.timers.hold_ga;this._groundAgain();}
        else if (s.onGround===false&&Number.isFinite(s.agl)&&Number.isFinite(s.vs)&&Number.isFinite(s.ias)) {
          const low=this.flight.minAgl;
          // Une remontée isolée ou un rebond n'est pas une remise des gaz.
          const climbing=s.vs>800&&s.agl>100&&s.ias>90&&Number.isFinite(low)&&s.agl>low+250&&(low<2500||n1>50);
          if(this._hold('ga',climbing,3000)){this._goAround(s);break;}
          this.flight.minAgl=Math.min(low??1e9,s.agl);
        }
        break;
      }
      case 'LANDING':
        if (this._hold('slow', s.onGround===true && s.gs < 30, 3000)) this._setPhase('TAXI_IN');
        else if (this._hold('ga',s.onGround===false&&s.agl>100&&s.vs>800&&s.ias>90,3000)) this._goAround(s);
        break;
      case 'TAXI_IN':
        if (s.enginesRunning === 0 && s.parkBrake) this._setPhase('PARKED');
        break;
      default:
        break;
    }
  }

  _onPhaseEnter(p, old) {
    const a = this.settings.auto;
    if (p === 'TAXI_OUT' && old === 'PARKED') {
      // on garde ce qui concerne le départ (repoussage GSX, QNH du départ, after start flow)
      const keep = ['taxiLights', 'taxiFlowDone', 'pushSeen', 'pushEnded', 'depBaro', 'depBaroPending', 'beforePushDone', 'apuDepDone', 'apuTaxiOff', 'apuTaxiPermission', 'takeoffAutobrake'];
      const taxiFlowDone = !!this.flight.taxiFlowDone;
      this.flight = Object.fromEntries(keep.filter((k) => k in this.flight).map((k) => [k, this.flight[k]]));
      this.mcduInfo = { td: null, sc: null, decel: null, lastScan: 0, onFpln: false };
      if (a.flows && !taxiFlowDone) this.ask('taxi-flow', 'After start flow?', this._requiresDepartureAudio() ? 'Je prépare les spoilers pour le roulage ?' : 'Je prépare l\'avion pour le roulage (spoilers, autobrake MAX) ?', { onYes: () => this.flowTaxi() });
    }
    if (p === 'TAKEOFF') {
      if (this._requiresDepartureAudio() && !this.flight.takeoffAutobrake) {
        this.flight.takeoffAutobrake = { missed:true };
        this.log('Autobrake MAX : aucune activation automatique pendant la course.');
      }
      // Réarmer aussi après un décollage interrompu sans retour au parking.
      for (const key of ['c100', 'cv1', 'cvr']) delete this.flight[key];
      this.flight.takeoffT = Date.now();
      this._logSpeeds('Début du décollage', this.state);
      const missing = [!this.view.v1 && 'V1', !this.view.vr && 'VR'].filter(Boolean);
      if (missing.length) this.info(`En attente des vitesses du Fenix (${missing.join(', ')}).`);
      if (a.lights) void this.flowLineUp('roll');
    }
    if (p === 'DESCENT') this.info('Début de descente.');
    if (p === 'APPROACH') this.info('Approche : je surveille la configuration.');
    if (p === 'TAXI_IN' && a.flows && this.flight.realLanding) {
      this.ask('after-landing-flow', 'After landing flow?', 'Je fais la procédure après atterrissage ?', { valid:()=>this._freshState()&&this.phase==='TAXI_IN'&&this.state.onGround===true&&this.flight.realLanding, onYes: () => this.flowAfterLanding(false) });
    }
    if (p === 'PARKED') { delete this.flight.taxiLights; this.flight.taxiFlowDone = false; this.flight.beforePushDone = false; this.flight.apuDepDone = false; delete this.flight.apuTaxiOff; delete this.flight.apuTaxiPermission; delete this.flight.takeoffAutobrake; this.flight.pushSeen = false; this.flight.pushEnded = false; }
    if (p === 'PARKED' && old === 'TAXI_IN') this.atcLatDepartureSeen = false;
    if (p === 'PARKED' && old === 'TAXI_IN' && a.flows && this.flight.realLanding) {
      this.ask('shutdown-flow', 'Shutdown flow?', 'Je fais la procédure d\'arrêt (seat belts, beacon, phares) ?', { valid:()=>this._freshState()&&this.phase==='PARKED'&&this.state.onGround===true&&this.state.enginesRunning===0, onYes: () => this.flowShutdown() });
    }
  }

  once(key, fn) {
    if (this.flight[key]) return;
    this.flight[key] = true;
    fn();
  }

  crossed(field, level, dir) {
    if (!this.prev) return false;
    const a = this.prev[field];
    const b = this.state[field];
    return dir > 0 ? a < level && b >= level : a > level && b <= level;
  }

  _logSpeeds(label, s) {
    const { v1, vr, v2 } = this.view;
    this.log(`${label} | IAS=${s.ias.toFixed(1)} kt, V1=${v1 || '?'}, VR=${vr || '?'}, V2=${v2 || '?'}`);
  }

  _phaseLogic(s) {
    if(!this._freshState())return;
    const v = this.view;
    const a = this.settings.auto;
    const p = this.phase;

    if (p === 'TAKEOFF') {
      if (this._requiresDepartureAudio() && !this.flight.takeoffAutobrake) {
        this.flight.takeoffAutobrake = { missed:true };
        this.log('Autobrake MAX : aucune activation automatique pendant la course.');
      }
      if (s.ias >= 100) this.once('c100', () => this.say('One hundred knots', '100 nœuds'));
      // Ne pas retarder Rotate si les deux seuils sont franchis sur la même mesure.
      if (!this.flight.cvr && v.v1 > 0 && s.ias >= v.v1) this.once('cv1', () => {
        this._logSpeeds('Seuil V1', s);
        this.say('V1', 'Vitesse de décision');
      });
      if (v.vr > 0 && s.ias >= v.vr) this.once('cvr', () => {
        this._logSpeeds('Seuil Rotate', s);
        this.say('Rotate', 'Rotation');
      });
    }

    if (p === 'CLIMB') {
      if (!s.onGround && s.vs > 300 && s.agl > 20) {
        this.once('posclimb', () => {
          this.say('Positive climb', 'Vario positif');
          if (v.gear === 'down') this.ask('gear-up', 'Gear up?', 'Je rentre le train ?', { auto: a.gear, valid: () => this.phase === 'CLIMB' && this.view.gear === 'down', onYes: () => this.cmd('gear up') });
        });
      }
      if (this.flight.gearUpT && this._since(this.flight.gearUpT) > 4000 && a.lights) {
        this.once('taxiLtOff', async () => {
          const flight=this.flight;
          const valid=()=>this._phaseValid(flight,['CLIMB'],false)&&this.state.vs>0;
          const nose=await this._confirmed('noseLight','off',valid);
          const rwy=await this._confirmed('rwyTurnoff','off',valid);
          const spoiler=a.spoilers?await this._confirmed('spoilers','retracted',valid):null;
          if(!valid())return;
          if(nose&&rwy)this.say('Nose and runway lights off','Phares de roulage vérifiés éteints.');
          if(spoiler)this.say('Ground spoilers disarmed','Spoilers désarmés, position vérifiée.');
          if(!nose||!rwy||a.spoilers&&!spoiler)this.warn('Check climb configuration','Vérifie les feux et spoilers non confirmés.');
        });
      }
      if (s.agl > 400 && s.vs > 0) {
        if (v.flaps >= 2 && s.ias >= this.settings.fSpeed) {
          this.ask('flaps-1-up', 'Speed checked. Flaps one?', 'Vitesse F atteinte : volets 1 ?', { auto: a.flaps, valid: () => this._freshState() && this.phase === 'CLIMB' && this.view.flaps >= 2 && this.state.agl>400 && this.state.vs>0 && this.state.ias>=this.settings.fSpeed, onYes: () => this.cmd('flaps 1') });
        } else if (v.flaps === 1 && s.ias >= this.settings.sSpeed) {
          this.ask('flaps-0-up', 'Speed checked. Flaps zero?', 'Vitesse S atteinte : volets 0 ?', { auto: a.flaps, valid: () => this._freshState() && this.phase === 'CLIMB' && this.view.flaps === 1 && this.state.agl>400 && this.state.vs>0 && this.state.ias>=this.settings.sSpeed, onYes: () => this.cmd('flaps 0') });
        }
      }
      if (this.crossed('alt', this.settings.transAlt, 1) && a.baro) {
        this.once('std', async () => {
          const side = this.baroSide();
          await this.ac.setBaroStd(true, side);
          if (side === 'both') return this.say('Transition altitude, standard set', 'Altitude de transition : altimètres en STD');
          this.say('Transition altitude, standard', 'Altitude de transition : STD affiché de mon côté, à toi.');
          this.crossCheckBaro('std');
        });
      }
      if (this.crossed('alt', 10000, 1)) {
        this.once('fl100up', async () => {
          const flight=this.flight,valid=()=>this._phaseValid(flight,['CLIMB','CRUISE'],false)&&this.state.alt>=10000;
          if (a.lights) {
            const ok=await this._confirmed('landingLights','retract',valid);
            if(valid())ok?this.say('Flight level one hundred, landing lights off','FL100 : phares d’atterrissage vérifiés rentrés'):this.warn('Check landing lights','FL100 : phares non confirmés.');
          }
          if(!valid())return;
          this.ask('belts-off', 'Seat belts off?', 'J\'éteins les consignes ceinture ?', { auto: a.seatbelts, valid: () => this.phase === 'CLIMB' || this.phase === 'CRUISE', onYes: () => this.cmd('seatbelts off') });
        });
      }
    }

    if (p === 'CRUISE' || p === 'CLIMB' || p === 'DESCENT' || p === 'APPROACH') this._mcduLogic(s);

    if (p === 'DESCENT' || p === 'APPROACH') {
      if (this.crossed('alt', this.settings.transLevel, -1) && a.baro) {
        this.once('qnh', async () => {
          const atcQnh = this.atc === 'atclat' && this.atcLat && Number(this.atcLat.arrQnh);
          const q = Math.round(atcQnh && atcQnh > 900 && atcQnh < 1100 ? atcQnh : s.slp);
          const side = this.baroSide();
          const ok = await this.ac.setQnh(q, side);
          if (side === 'both') return this.say(ok ? `Transition level, QNH ${spellDigits(q)} set` : 'Check altimeter setting', ok ? `Niveau de transition : QNH ${q} affiché` : `QNH ${q} : vérifie l'affichage`);
          this.say(`Transition level, QNH ${spellDigits(q)}`, ok ? `Niveau de transition : QNH ${q} affiché de mon côté, à toi.` : `QNH ${q} : je n'ai pas pu régler mon altimètre, vérifie-le.`);
          if (ok) this.crossCheckBaro('qnh', q);
        });
      }
      if (this.crossed('alt', 10000, -1)) {
        this.once('fl100dn', async () => {
          const flight=this.flight,valid=()=>this._phaseValid(flight,['DESCENT','APPROACH'],false)&&this.state.alt<=10000;
          const lights=a.lights?await this._confirmed('landingLights','on',valid):null;
          const belts=await this._confirmed('seatbelts','on',valid);
          if(!valid())return;
          if(lights)this.say('Flight level one hundred, landing lights on','FL100 : phares allumés vérifiés.');
          if(belts)this.say('Seat belts on','Consignes ceinture allumées vérifiées.');
          if(a.lights&&!lights||!belts)this.warn('Check landing lights and signs','FL100 : vérifie les feux ou consignes non confirmés.');
        });
      }
    }

    if(p==='DESCENT'||p==='APPROACH')this._maybeFcuAppr(s);
    if (p === 'DESCENT' || p === 'APPROACH') this._approachPreparation(s);
    if (p === 'APPROACH') this._approachConfig(s);

    if (p === 'LANDING') {
      if (!this.flight.tdT) this.flight.tdT = Date.now();
      if (this._since(this.flight.tdT) > 1200) {
        this.once('spl', () => (s.spoilers > 0.3 ? this.say('Spoilers', 'Spoilers sortis') : this.warn('No spoilers', 'Pas de spoilers !')));
      }
      if (s.rev1 > 10) this.once('rev', () => this.say('Reverse green', 'Inverseurs sortis'));
      if (s.accel < -5) this.once('decel', () => this.say('Decel', 'Décélération'));
      if (s.ias <= 70 && this._since(this.flight.tdT) > 1500) this.once('c70', () => this.say('Seventy knots', '70 nœuds'));
    }
  }

  _maybeFcuAppr(s) {
    if(this.atc!=='atclat'||this.paused||!['DESCENT','APPROACH'].includes(this.phase))return;
    const flight=this.flight;
    const evidence=fcuApprProof(s,this.atcLat,this.atcLatRecu);
    if(!evidence){
      delete flight.fcuApprEvidence;
      if(s?.appr?.locLamp===1&&s.appr.apprLamp===0&&Date.now()-(flight.fcuApprDiagAt||0)>10000){
        flight.fcuApprDiagAt=Date.now();
        this.log('FCU APPR en attente de preuve LOC/ILS : '+JSON.stringify({loc:s.appr.locLamp,capture:s.appr.captured,nav:s.appr.navLock,gps:s.appr.gpsNav1,glide:s.appr.hasGs,cdi:s.appr.cdi,aeroport:s.appr.airport,piste:s.appr.runway,designateur:s.appr.designator,clairance:this.atcLat?.runwayAssignment?.arr?.status,attendue:this.atcLat?.arrRwy}));
      }
      // Do not infer the FMA from a centred needle or the LOC lamp alone.
      return;
    }
    const last=flight.fcuApprEvidence;
    if(!last||last.key!==evidence.key||evidence.sample-last.last>1000||evidence.sample<last.last){
      flight.fcuApprEvidence={key:evidence.key,first:evidence.sample,last:evidence.sample,count:1};return;
    }
    if(evidence.sample!==last.last){last.last=evidence.sample;last.count++;}
    if(last.count<3||last.last-last.first<1000||flight.fcuApprOffer===evidence.key)return;
    const valid=()=>this.flight===flight&&!this.paused&&['DESCENT','APPROACH'].includes(this.phase)&&
      this.atc==='atclat'&&fcuApprProof(this.state,this.atcLat,this.atcLatRecu)?.key===evidence.key;
    if(!valid())return;
    flight.fcuApprOffer=evidence.key;
    this.ask('fcu-appr-'+evidence.key,'Localizer captured. Arm approach?',
      'LOC capturé, ILS autorisée. J’arme APPR sur le FCU ?',{
      auto:this.settings.auto.fcuAppr!==false,valid,
      onYes:async()=>{
        if(!valid())return;
        if(await this.ac.setFcuAppr(valid)) {
          if(this.flight===flight)this.say('Approach armed','APPR armé au FCU, voyant confirmé. Surveille le FMA et la capture du plan.');
        }else if(this.flight===flight&&['DESCENT','APPROACH'].includes(this.phase))this.warn('Check approach mode','APPR non confirmé, vérifie le FCU et le FMA. Aucun nouvel appui automatique.');
      }
    });
  }

  // Conservative advisory limits for the existing Fenix A320 control profile.
  // They are not inferred VFE/VLS and no speed/airbrake command is issued.
  _approachPreparation(s) {
    if (!this._freshState() || this.profile?.id !== 'fenix-a320' || s.onGround !== false ||
        !Number.isFinite(s.agl) || !Number.isFinite(s.ias) || !Number.isFinite(s.vs) ||
        s.vs > 250 || s.agl < 1000 || s.agl > 7500) return;
    const rev = this.flight.approachRevision || 0;
    if (this.flight.approachPreparation?.rev !== rev) this.flight.approachPreparation = {rev,keys:new Set()};
    const keys=this.flight.approachPreparation.keys;
    const f=s.lv?.S_FC_FLAPS, g=s.lv?.S_MIP_GEAR;
    const remind=(key,en,fr)=>{if(!keys.has(key)){keys.add(key);this.say(en,fr);}};
    if(f===0&&s.agl<=7500&&s.ias>225) remind('f1','Prepare to reduce speed for flaps one',`Approche à préparer : ${Math.round(s.ias)} kt. Réduis la vitesse avant volets 1 (seuil de proposition 225 kt).`);
    else if(f===1&&s.agl<=5500&&s.ias>198) remind('f2','Prepare to reduce speed for flaps two',`Volets 1, ${Math.round(s.ias)} kt. Prépare la réduction pour volets 2 (seuil 198 kt).`);
    if(s.agl<=3000&&g===0) remind('gear','Prepare landing gear and configuration','Train encore rentré à moins de 3000 pieds sol. Prépare la configuration atterrissage.');
  }

  _approachConfig(s) {
    const a=this.settings.auto, flight=this.flight, revision=flight.approachRevision||0;
    // Never queue a last-second catch-up configuration or extend during a climb/go-around.
    // Revalidate the exact source position and speed at delayed acceptance AND the write.
    const inAppr=()=>this.flight===flight&&(flight.approachRevision||0)===revision&&this._freshState()&&
      this.phase==='APPROACH'&&this.state?.onGround===false&&this.profile?.id==='fenix-a320'&&
      Number.isFinite(this.state.agl)&&this.state.agl>500&&Number.isFinite(this.state.vs)&&this.state.vs<=250&&
      Number.isFinite(this.state.ias)&&this.state.ias>80;
    const offer=(id,en,fr,kind,cmd,condition,source,target)=>{
      const key=kind==='gear'?'S_MIP_GEAR':'S_FC_FLAPS';
      const valid=()=>inAppr()&&condition(this.state,this.state.lv||{});
      const authorization=()=>{if(!inAppr())return false;const l=this.state.lv||{};return condition(this.state,l)||l[key]===target&&condition(this.state,{...l,[key]:source});};
      if(!valid())return;
      this.ask(id,en,fr,{auto:a[kind],valid,onYes:()=>valid()?this.cmd(cmd,authorization):null});
    };
    if(inAppr()){
      const f=s.lv?.S_FC_FLAPS, g=s.lv?.S_MIP_GEAR;
      if(f===0&&s.agl<6500&&s.ias<=225)offer('flaps-1-dn','Flaps one?','Volets 1 ?','flaps','flaps 1',(x,l)=>l.S_FC_FLAPS===0&&x.agl<6500&&x.ias<=225,0,1);
      else if(f===1&&s.agl<5000&&s.ias<=198)offer('flaps-2-dn','Flaps two?','Volets 2 ?','flaps','flaps 2',(x,l)=>l.S_FC_FLAPS===1&&x.agl<5000&&x.ias<=198,1,2);
      else if(f>=2&&f<=4&&s.agl<2500&&g===0&&s.ias<=198)offer('gear-down','Gear down?','Je sors le train ?','gear','gear down',(x,l)=>l.S_MIP_GEAR===0&&Number.isInteger(l.S_FC_FLAPS)&&l.S_FC_FLAPS>=2&&l.S_FC_FLAPS<=4&&x.agl<2500&&x.ias<=198,0,1);
      else if(g===1&&f===2&&s.ias<=183)offer('flaps-3-dn','Flaps three?','Volets 3 ?','flaps','flaps 3',(x,l)=>l.S_MIP_GEAR===1&&l.S_FC_FLAPS===2&&x.ias<=183,2,3);
      else if(g===1&&f===3&&this.settings.landingFlaps==='FULL'&&s.ias<=175)offer('flaps-full-dn','Flaps full?','Volets FULL ?','flaps','flaps FULL',(x,l)=>l.S_MIP_GEAR===1&&l.S_FC_FLAPS===3&&x.ias<=175&&this.settings.landingFlaps==='FULL',3,4);
    }
    if (s.agl > 1000 && s.agl <= 1500 && s.vs < 0 && !this.flight.config1500) {
      this.flight.config1500 = true;
      const { issues } = this.landingConfiguration(s);
      if (issues.length) this.warn('Landing configuration, ' + issues.map(([en]) => en).join(', '),
        'Vérifie la configuration avant mille pieds, ' + issues.map(([, fr]) => fr).join(', '));
    }
  }

  landingConfiguration(s) {
    const landing = this.settings.landingFlaps === 'FULL' ? 'FULL' : '3';
    const lever = Number.isFinite(s.lv?.S_MIP_GEAR) ? this.view.gear : null;
    const noseGear = Number.isFinite(s.gearPos) && s.gearPos >= 0 && s.gearPos <= 1 ? s.gearPos : null;
    const flaps = FLAP_NAMES[this.view.flaps] || null;
    const issues = [];
    if (lever === 'up') issues.push(['gear lever up', 'levier de train sur UP']);
    if (noseGear === null && lever !== 'up') issues.push(['gear position unavailable', 'position du train indisponible']);
    if (noseGear !== null && noseGear < 0.99) issues.push(['nose gear not fully extended', 'train avant pas complètement sorti']);
    if (!flaps) issues.push(['flap setting unavailable', 'position du sélecteur de volets indisponible']);
    else if (flaps !== landing) issues.push([`flaps ${flaps.toLowerCase()}, ${landing.toLowerCase()} expected`, `volets sur ${flaps}, ${landing} attendu`]);
    return { landing, lever, noseGear, flaps, issues };
  }

  // ---------- MCDU : T/D, paliers, phase d'approche ----------
  onMcduScreen(side, xml) {
    if (side !== this.profile.mcduSide) return;
    const screen = mcdu.parseScreen(xml);
    this.mcduScreen = screen;
    if (!screen) return;
    if(!this.paused&&this.settings.approachMonitor!==false)this.approachMonitor.observeMcdu(screen,{flight:this.flight,atc:this.atcLat,atcAt:this.atcLatRecu});
    const onFpln = mcdu.isFlightPlanPage(screen);
    this.mcduInfo.onFpln = onFpln;
    if (onFpln) {
      const zulu = this.state ? this.state.zulu : null;
      for (const pw of mcdu.findPseudoWaypoints(screen)) {
        const mins = mcdu.minutesUntil(pw.utc, zulu);
        const rec = { utc: pw.utc, mins, seenAt: Date.now(), raw: pw.raw };
        if (pw.kind === 'T/D') this.mcduInfo.td = rec;
        if (pw.kind === 'DECEL') this.mcduInfo.decel = rec;
        if (pw.kind === 'S/C') {
          const alts = mcdu.waypointAltitudes(screen).filter((x) => x.lineIndex > pw.lineIndex);
          const cur = this.state ? this.state.alt : 0;
          const next = alts.find((x) => x.alt > cur + 500);
          rec.alt = next ? next.alt : null;
          this.mcduInfo.sc = rec;
        }
      }
    }
    this.emit('mcdu', this._mcduPublic());
  }

  _mcduPublic() {
    const zulu = this.state ? this.state.zulu : null;
    const gs = this.state ? this.state.gs : 0;
    const fmt = (r) => {
      if (!r) return null;
      const mins = mcdu.minutesUntil(r.utc, zulu);
      return { utc: r.utc, mins, nm: mins !== null && gs > 50 ? Math.max(0, Math.round((mins * gs) / 60)) : null, alt: r.alt || null };
    };
    return {
      screen: this.mcduScreen,
      onFpln: this.mcduInfo.onFpln,
      td: fmt(this.mcduInfo.td),
      sc: fmt(this.mcduInfo.sc),
      decel: fmt(this.mcduInfo.decel),
      approachActivated: !!this.flight.apprActivated,
    };
  }

  async _scanFlightPlan() {
    // Met le MCDU du copilote sur F-PLN et fait défiler la page pour trouver les points.
    if (this.busy || this.ac.demo && !this.ac.demo.mcduEnabled) return;
    this.busy = true;
    try {
      this.mcduInfo.lastScan = Date.now();
      await this.ac.mcduKey('FPLN');
      await wait(700);
      const need = this.phase === 'CRUISE' || this.phase === 'CLIMB' ? ['T/D'] : ['DECEL'];
      const has = () => {
        const sc = this.mcduScreen;
        const found = sc ? mcdu.findPseudoWaypoints(sc).map((x) => x.kind) : [];
        return need.every((k) => found.includes(k));
      };
      // On essaie d'abord une flèche, puis l'autre si le point n'apparaît pas (sens à confirmer en vol).
      const arrows = this.mcduArrow ? [this.mcduArrow, this.mcduArrow === 'ARROW_UP' ? 'ARROW_DOWN' : 'ARROW_UP'] : ['ARROW_UP', 'ARROW_DOWN'];
      for (const arrow of arrows) {
        if (has()) break;
        if (arrow !== arrows[0]) { await this.ac.mcduKey('FPLN'); await wait(700); }
        for (let i = 0; i < 6 && !has(); i++) {
          await this.ac.mcduKey(arrow);
          await wait(600);
        }
        if (has()) { this.mcduArrow = arrow; break; }
      }
    } finally {
      this.busy = false;
    }
  }

  _managedClearanceValid(ft, plan) {
    return !this.paused && this.atc === 'atclat' && this.atcLat && this._freshState() &&
      this.atcLat.snapshot?.telemetryFresh!==false && Date.now()-(this.atcLatRecu||0)<=4000 &&
      clearancePlanKey(this.atcLat) === plan && Number(this.atcLat.clearedFt) === ft &&
      this.state?.onGround === false && ['CLIMB', 'CRUISE', 'DESCENT', 'APPROACH'].includes(this.phase) &&
      Number.isFinite(this.state.alt) && this.state.alt > ft + 100;
  }

  _managedDescentDue(record=this.flight.descentArmed) {
    if (this.phase === 'DESCENT'||record&&immediateDescent(this.atcLat,record.ft)) return true;
    const r = this.mcduInfo.td;
    const age = Date.now() - r?.seenAt;
    const minutes = r ? mcdu.minutesUntil(r.utc, this.state?.zulu) : null;
    return this.settings.watchMcdu && age >= 0 && age <= 180000 && minutes !== null && minutes <= 0 && minutes >= -5;
  }

  async _engageManagedDescent(record = this.flight.descentArmed) {
    if (!record || record.engaging) return false;
    const flight = this.flight;
    const current = () => this.flight === flight && flight.descentArmed === record;
    if(!this._freshState()||this.atcLat?.snapshot?.telemetryFresh===false||Date.now()-(this.atcLatRecu||0)>4000)return false;
    if (!this._managedClearanceValid(record.ft, record.plan) || this.phase === 'APPROACH') {
      if (current()) delete flight.descentArmed;
      return false;
    }
    if (!this._managedDescentDue()) return false;
    if (Date.now() < (this.atcBusyUntil || 0)) return false;
    record.engaging = true;
    const shown = await this.ac.fcuAltitudeShown();
    if (!current() || !this._managedClearanceValid(record.ft, record.plan) ||
        this.phase === 'APPROACH' || Date.now() < (this.atcBusyUntil || 0) || !this._managedDescentDue()) {
      if (current()) record.engaging = false;
      return false;
    }
    delete flight.descentArmed; // une seule tentative de mode par clairance
    if (shown !== record.ft) {
      this.warn('Check the FCU altitude', 'Je ne pousse pas ALT : le FCU n’affiche plus l’altitude autorisée.');
      return true;
    }
    const sent = await this.ac.pushAltitude();
    if (this.flight===flight&&this._managedClearanceValid(record.ft,record.plan)) {
      flight.descentCommanded={ft:record.ft,plan:record.plan};
      if (sent) flight.descentVerify={ft:record.ft,plan:record.plan,started:Date.now(),alt:this.state.alt,last:null,first:null,count:0,negative:null};
    }
    this.log(`Descente gérée : ALT poussé pour ${record.ft} ft, résultat de la commande ${sent ? 'envoyée' : 'échec'}.`);
    if(this.flight!==flight||!this._managedClearanceValid(record.ft,record.plan))return true;
    if (sent) this.say('Managed descent selected, check DES', 'Bouton ALT poussé. Vérifie que le FMA affiche DES.');
    else this.warn('Unable to push ALT, check FCU', 'Je n’ai pas pu pousser ALT. Vérifie le FCU.');
    return true;
  }

  // A SimConnect ALT push acknowledges a command, not the Fenix FMA. Check
  // the actual, sustained vertical motion and FCU display, then ask for the FMA
  // cross-check. Never force OP DES, repeat the push, or declare the mode from VS.
  _verifyManagedDescent(s, now=Date.now()) {
    const flight=this.flight,r=flight.descentVerify;
    if(!r)return;
    const st=this.atcLat;
    if(!st||this.atc!=='atclat'||this.paused||s?.onGround!==false||
       !['CLIMB','CRUISE','DESCENT'].includes(this.phase)||clearancePlanKey(st)!==r.plan||
       (st.snapshot?.telemetryFresh!==false&&Number(st.clearedFt)!==r.ft)) {delete flight.descentVerify;return;}
    if(Number.isFinite(s.alt)&&s.alt<=r.ft+300){delete flight.descentVerify;return;}
    const fresh=Number.isFinite(s.t)&&s.t>=r.started&&now-s.t>=0&&now-s.t<=2000&&
      now-this.atcLatRecu>=0&&now-this.atcLatRecu<=4000&&st.snapshot?.telemetryFresh!==false;
    if(!fresh)return;
    if(!Number.isFinite(s.alt)||!Number.isFinite(s.vs)||!Number.isFinite(s.lv?.N_FCU_ALTITUDE)||s.lv.N_FCU_ALTITUDE<=0){
      if(now-r.started>=20000){delete flight.descentVerify;this.warn('Unable to confirm descent, check the FMA','Données FCU ou verticales indisponibles : vérifie DES au FMA ; aucun nouvel appui automatique.');}
      return;
    }
    if(Math.abs(s.lv.N_FCU_ALTITUDE-r.ft)>=50){delete flight.descentVerify;this.warn('FCU altitude changed, check vertical mode','Altitude FCU modifiée : contrôle de descente interrompu. Vérifie le FMA.');return;}
    if(r.last!==null&&s.t<=r.last)return;
    if(r.last===null||s.t-r.last>2000){r.first=s.t;r.count=0;r.negative=null;}
    r.last=s.t;r.count++;
    if(s.vs<=-300){if(!r.negative)r.negative={at:s.t,alt:s.alt,count:1};else r.negative.count++;}
    else r.negative=null;
    const n=r.negative;
    if(n&&n.count>=3&&s.t-n.at>=3000&&n.alt-s.alt>=35){
      delete flight.descentVerify;this.say('Descent observed, confirm DES on the FMA','Descente effective observée. Confirme DES au FMA ; le mode Fenix n’est pas lu directement.');return;
    }
    if(now-r.started>=20000){
      delete flight.descentVerify;
      const continuous=r.count>=4&&s.t-r.first>=6000;
      this.warn(continuous?'Descent not confirmed, check DES on the FMA':'Unable to confirm descent, check the FMA',
        continuous?'Aucune descente soutenue confirmée après ALT PUSH. Vérifie DES au FMA et la trajectoire ; aucun nouvel appui automatique.':'Impossible de confirmer la descente avec ces trames. Vérifie le FMA ; aucun nouvel appui automatique.');
    }
  }

  _mcduLogic(s) {
    if (!this.settings.watchMcdu) return;
    const info = this._mcduPublic();
    const a = this.settings.auto;
    const atc = this.atc;
    const now = Date.now();
    const imminent=info.td&&Number.isFinite(info.td.mins)&&info.td.mins>=-5&&info.td.mins<=10;
    const scanEvery = (this.phase === 'CRUISE' && (imminent||this.flight.descentArmed) ? 30000 : this.phase === 'CRUISE' ? 90000 : 60000) / this.timeScale;
    if (now - this.mcduInfo.lastScan > scanEvery && !this.pending && s.alt > 3000 && !mcdu.isPerfApprPage(this.mcduScreen)) this._scanFlightPlan();

    // Palier (S/C)
    if (info.sc && info.sc.mins !== null && info.sc.mins <= 3 && info.sc.mins > -2 && info.sc.alt && (this.phase === 'CRUISE' || this.phase === 'CLIMB')) {
      const key = 'sc' + info.sc.utc.h + info.sc.utc.m;
      const fl = info.sc.alt;
      if (atc === 'atclat' && this.mcduInfo.sc?.seenAt >= now - 240000) {
        this.askAtcStep(Math.round(fl / 100), () => {
          const sc = this._mcduPublic().sc;
          return !!sc && sc.alt === fl && sc.mins !== null && sc.mins > -2 && sc.mins <= 3;
        });
      }
      this.once(key, () => {
        const nm = info.sc.nm !== null ? `${info.sc.nm} miles` : `${Math.max(1, Math.round(info.sc.mins))} minutes`;
        this.say(`Step climb in ${nm}, ${flText(fl)}`, `Palier vers le FL${Math.round(fl / 100)} dans ${nm.replace('miles', 'NM')}`);
        const doClimb = async () => {
          const flight = this.flight;
          const valid = () => this.flight === flight && !this.paused && this.state?.onGround === false && this.atc === atc;
          if (!(await this.setFcuOrWarn(fl, valid)) || !valid()) return;
          const engaged = await this.ac.pullAltitude();
          if (!engaged) return this.warn('Check the FCU vertical mode', 'Altitude affichée, vérifie le mode vertical du FCU');
          this.say(`${flText(fl)} set, climbing`, `FL${Math.round(fl / 100)} affiché, montée engagée`);
        };
        if (atc === 'atclat') {
          // La liaison ATC applique le niveau après réception de la clairance.
        } else if (atc === 'autonome') {
          this.ask('step-' + key, `Climb ${flText(fl)}?`, `Je monte au FL${Math.round(fl / 100)} ?`, { auto: a.stepClimb, onYes: doClimb });
        } else {
          this.info(`Demande la montée au contrôle. Je n'afficherai le FL${Math.round(fl / 100)} qu'après ton feu vert.`);
          this.ask('step-' + key, `Climb ${flText(fl)} cleared?`, `Le contrôle t'a autorisé au FL${Math.round(fl / 100)} ?`, { mustAnswer: true, onYes: doClimb });
        }
      });
    }

    // Top of descent
    if (info.td && info.td.mins !== null && this.phase === 'CRUISE'&&now-this.mcduInfo.td?.seenAt>=0&&now-this.mcduInfo.td?.seenAt<=180000&&info.td.mins>=-5) {
      const key = 'td' + info.td.utc.h + info.td.utc.m;
      if (info.td.mins <= 2.5 && info.td.mins > 0) {
        this.once(key + 'pre', () => {
          const nm = info.td.nm !== null ? `${info.td.nm} miles` : `${Math.round(info.td.mins)} minutes`;
          this.say(`Top of descent in ${nm}`, `Top of descent dans ${nm.replace('miles', 'NM')}`);
          if (atc === 'atclat') this.info(this.flight.descentArmed ? 'Descente déjà autorisée : je la lance au point de descente.' : 'Le contrôle va nous donner la descente : j\'afficherai le niveau dès qu\'il l\'autorise.');
          else if (atc !== 'autonome') this.info('Pense à demander la descente au contrôle.');
        });
      }
      if (info.td.mins <= 0) this.once(key + 'now', () => {
        if (!this.flight.descentArmed) this.say('Top of descent', 'Nous sommes au point de descente');
      });
      if (info.td.mins <= -1.5 && s.vs > -300) this.once(key + 'late', () => {
        if (this.flight.descentArmed || this.flight.descentVerify || this.flight.descentCommanded?.plan===clearancePlanKey(this.atcLat)&&this.flight.descentCommanded?.ft===Number(this.atcLat?.clearedFt)) return;
        this.warn('We are past top of descent', 'On a dépassé le point de descente');
        if (atc === 'atclat'&&this.atcLat?.snapshot?.telemetryFresh!==false&&Number(this.atcLat?.clearedFt)>=s.alt-100) this.ask('atc-descent', 'Request descent?', 'Je demande la descente au contrôle ?', { auto: a.stepClimb, valid: () => this._freshState()&&this.phase==='CRUISE'&&this.atc==='atclat'&&Date.now()-this.atcLatRecu<=4000&&this.atcLat?.snapshot?.telemetryFresh!==false&&Number(this.atcLat?.clearedFt)>=this.state.alt-100, onYes: () => this.requestAtc('descent') });
      });
    }

    if (a.perfApprCheck !== false) this._reviewArrivalPerf(s, info.td, now);

    // Phase d'approche
    if ((this.phase === 'DESCENT' || this.phase === 'APPROACH') && !this.flight.apprActivated && !this.flight.apprActivating) {
      const nmDecel = info.decel ? info.decel.nm : null;
      const near = (nmDecel !== null && nmDecel <= this.settings.approachPhaseNm) || (s.agl < 6000 && this.phase === 'APPROACH');
      if (near && a.approachPhase === false) {
        // case décochée : il n'y touche pas, il te le rappelle une seule fois (comme un PM)
        this.once('appr-remind', () => this.say('Decel, approach phase', 'Point de décélération : pense à activer la phase d\'approche (je n\'y touche pas).'));
      } else if (near) {
        this.ask('appr-phase', 'Activate approach phase?', 'J\'active la phase d\'approche sur le MCDU ?', { auto: a.approachPhase, valid: () => this._freshState() && !this.flight.apprActivated && this.state.onGround===false && ['DESCENT','APPROACH'].includes(this.phase), onYes: () => this.activateApproachPhase() });
      }
    }
  }

  _reviewArrivalPerf(s, td, now) {
    if (this.pending || this.busy || this.checklist || s.onGround) return;
    const arr = this.atcLat?.arrAtis;
    const minutes = td?.mins;
    if (this.phase === 'CRUISE' && Number.isFinite(minutes) && minutes > 8 && minutes <= 15) {
      this.once('perf-appr-remind', () => this.say('Descent preparation', 'Point de descente dans ' + Math.round(minutes) +
        ' minutes. Prépare l’arrivée et la PERF APPR.' + (arr?.letter ? ` ATIS ${arr.letter} à l’arrivée.` : '')));
    }
    if (!(this.phase === 'CRUISE' && Number.isFinite(minutes) && minutes <= 8) &&
        this.phase !== 'DESCENT' && this.phase !== 'APPROACH') return;
    const review = this.flight.perfAppr;
    const reference = JSON.stringify(arr || null);
    const visible = mcdu.isPerfApprPage(this.mcduScreen);
    if (visible && this.mcduScreen.scratchpad) return;
    if (visible) {
      const current = mcdu.parsePerfAppr(this.mcduScreen);
      const screen = JSON.stringify(current.raw);
      if (review?.screen !== screen || review?.reference !== reference) this._reportPerfAppr(current, arr, true, now);
      return;
    }
    if (this.mcduScreen?.scratchpad || s.agl < 3500 || now < (this.flight.perfNextCheck || 0)) return;
    if (!review || review.open || review.reference !== reference) this.checkPerfAppr({ automatic: true });
  }

  // Le contrôle lit la page. La saisie et le choix des minimums restent au pilote.
  async checkPerfAppr({ automatic = false } = {}) {
    const flight = this.flight;
    while (this.busy && !automatic && this.flight === flight) await wait(200);
    if (this.busy || this.flight !== flight) return;
    if (mcdu.isPerfApprPage(this.mcduScreen)) {
      if (!this.mcduScreen.scratchpad) this._reportPerfAppr(mcdu.parsePerfAppr(this.mcduScreen), this.atcLat?.arrAtis, automatic);
      return;
    }
    this.busy = true;
    flight.perfNextCheck = Date.now() + 45000 / this.timeScale;
    let p = null;
    try {
      await this.ac.mcduKey('PERF');
      await wait(800);
      for (let i = 0; i < 5 && this.flight === flight && !this.mcduScreen?.scratchpad && !mcdu.isPerfApprPage(this.mcduScreen); i++) {
        await this.ac.mcduKey('LSK6R');
        await wait(700);
      }
      if (this.flight !== flight) return;
      p = mcdu.parsePerfAppr(this.mcduScreen);
      if (!this.mcduScreen?.scratchpad) await this.ac.mcduKey('FPLN');
      else return;
    } catch (e) { p = null; } finally { if (this.flight === flight) this.busy = false; }
    if (this.flight !== flight) return;
    if (p) return this._reportPerfAppr(p, this.atcLat?.arrAtis, automatic);
    if (!automatic || this.flight.perfUnavailable !== true) {
      this.flight.perfUnavailable = true;
      return this.warn('Unable to check approach performance', 'Je ne peux pas lire la PERF APPR sur mon MCDU pour le moment.');
    }
  }

  _reportPerfAppr(p, arr, automatic, now = Date.now()) {
    const items = [];
    const missing = (fr, en, atisFr, atisEn) => items.push([
      atisFr ? fr + ', ATIS ' + atisFr : fr,
      atisEn ? en + ', ATIS ' + atisEn : en
    ]);
    const wind = arr?.wind;
    const wx = wind ? `${wind.dir}° à ${wind.kt} kt` : '';
    const wxEn = wind ? `${spellDigits(wind.dir)} at ${wind.kt} knots` : '';
    if (p.qnh == null) missing('QNH non renseigné', 'Q N H missing', arr?.qnh, arr?.qnh && spellDigits(arr.qnh));
    else if (arr?.qnh && Math.abs(p.qnh - arr.qnh) > 1) items.push([
      `QNH ${p.qnh} entré, l’ATIS donne ${arr.qnh}`, `set Q N H ${spellDigits(arr.qnh)}`]);
    if (p.temp == null) missing('température non renseignée', 'temperature missing',
      arr?.temp != null ? arr.temp + '°' : '', arr?.temp != null ? arr.temp + ' degrees' : '');
    else if (arr?.temp != null && Math.abs(p.temp - arr.temp) > 2) items.push([
      `température ${p.temp}° entrée, l’ATIS donne ${arr.temp}°`, `set temperature ${arr.temp} degrees`]);
    if (!p.wind) missing('vent non renseigné', 'wind missing', wx, wxEn);
    else if (wind) {
      const dd = Math.abs(((p.wind.dir - wind.dir + 540) % 360) - 180);
      if ((wind.kt >= 4 && dd > 25) || Math.abs(p.wind.kt - wind.kt) > 5) items.push([
        `vent ${p.wind.dir}°/${p.wind.kt} kt entré, l’ATIS donne ${wx}`, `set wind ${wxEn}`]);
    }
    if (arr?.rwy && p.final && !p.final.includes(arr.rwy)) items.push([
      `approche ${p.final} entrée, la piste en service est la ${arr.rwy}`, `check approach, runway ${arr.rwy} in use`]);
    if (!p.mda && !p.dh) items.push(['minimums (BARO ou RADIO) à renseigner selon la carte', 'enter minimums from the approach chart']);
    const previous = this.flight.perfAppr;
    const review = { reference: JSON.stringify(arr || null), screen: JSON.stringify(p.raw),
      issues: JSON.stringify(items), open: items.length > 0 };
    this.flight.perfAppr = review;
    this.flight.perfNextCheck = now + 45000 / this.timeScale;
    this.flight.perfUnavailable = false;
    if (automatic && previous?.issues === review.issues && (review.open || previous.reference === review.reference)) return;
    this.log(`PERF APPR lue : ${review.screen} — ATIS : ${review.reference}`);
    if (review.open) return this.warn('Check approach performance. ' + items.map(([, en]) => en).join('. '),
      'PERF APPR à corriger. ' + items.map(([fr]) => fr).join('. ') + '.');
    const source = arr?.qnh && arr.temp != null && wind && arr.letter
      ? `météo conforme à l’ATIS ${arr.letter}`
      : arr?.qnh || arr?.temp != null || wind ? 'météo comparée aux valeurs ATIS disponibles' : 'champs renseignés';
    this.say(previous?.open ? 'Approach performance corrections checked' : 'Approach performance checked',
      `PERF APPR contrôlée. QNH ${p.qnh}, ${p.temp}°, vent ${p.wind.dir}°/${p.wind.kt} kt. ${source}. Minimums saisis à vérifier avec la carte.`);
  }

  async activateApproachPhase() {
    if (this.flight.apprActivated || this.flight.apprActivating) return;
    const flight=this.flight, revision=flight.approachRevision||0;
    const valid=()=>this.flight===flight&&(flight.approachRevision||0)===revision&&this._freshState()&&this.state.onGround===false&&['DESCENT','APPROACH'].includes(this.phase);
    if(!valid())return;
    flight.apprActivating = true;
    while (this.busy&&valid()) await wait(200);
    if(!valid()){flight.apprActivating=false;return;}
    this.busy = true;
    try {
      await this.ac.mcduKey('PERF');
      await wait(800);
      if(!valid())return;
      let lsk = mcdu.findLsk(this.mcduScreen, 'ACTIVATE');
      if (!lsk) {
        this.warn('Unable to activate approach phase', 'Je ne trouve pas « ACTIVATE APPR PHASE » sur la page PERF. Fais-le toi-même.');
        return;
      }
      await this.ac.mcduKey(lsk);
      await wait(800);
      if(!valid())return;
      lsk = mcdu.findLsk(this.mcduScreen, 'CONFIRM');
      if (lsk) {
        await this.ac.mcduKey(lsk);
        await wait(800);
      }
      if(!valid())return;
      flight.apprActivated = true;
      this.say('Approach phase activated', 'Phase d\'approche activée');
      await this.ac.mcduKey('FPLN');
    } finally {
      this.busy = false;
      flight.apprActivating = false;
    }
  }

  // ---------- GSX ----------
  _gsxPushing(g = this.gsx) {
    return g.departure === 4 || g.departure === 5 || g.departure === 7 || (g.pushStatus > 0 && g.pushStatus < 10);
  }

  _gsxLogic(prev, g, s) {
    if (!this.settings.auto.gsx || !g.active && !prev.active) return;
    const went = (k, ...vals) => prev[k] !== g[k] && vals.includes(g[k]);
    const a = this.settings.auto;
    for (const k of ['refueling', 'catering', 'boarding', 'departure', 'deboarding', 'pushStatus']) {
      if (prev[k] !== g[k]) this.log(`GSX ${k} : ${prev[k]} → ${g[k]}`);
    }

    if (went('refueling', 5)) this.info('GSX : avitaillement en cours.');
    if (went('refueling', 6)) this.say('Refueling complete', 'GSX : avitaillement terminé');
    if (went('catering', 6)) this.info('GSX : catering terminé.');
    if (went('boarding', 5)) this.info('GSX : embarquement en cours.');
    if (went('boarding', 6)) {
      this.say('Boarding complete', 'GSX : embarquement terminé');
      this.departureApu();
      this.ask('gsx-before-start', 'Before start checklist?', 'On fait la checklist « Before start » ?', {
        auto: false, valid: () => this.phase === 'PARKED', onYes: () => this.startChecklist('before-start'),
      });
    }
    if (went('departure', 4, 5) && !(prev.departure === 4 || prev.departure === 5)) {
      this.beforePushback('GSX : repoussage demandé');
      this.info('GSX te demandera de relâcher le frein de parking quand le tracteur sera prêt.');
    }
    // Fin du repoussage : GSX passe en « terminé » (6), OU le service quitte « demandé / en cours »
    // pour un autre état, OU le tracteur se détache (statut de repoussage qui revient à 0).
    // statut du tracteur : 1 à 9 = demande, attelage, poussée ; 10 et 11 = tracteur détaché qui s'en va (on peut rouler)
    if (this._gsxPushing(g)) this.flight.pushSeen = true;
    if (this.flight.pushSeen && !this.flight.pushEnded && !this._gsxPushing(g) && (this._gsxPushing(prev) || went('departure', 6))) {
      this.flight.pushEnded = true;
      this.log(`GSX : fin du repoussage détectée (départ ${prev.departure} → ${g.departure}, tracteur ${prev.pushStatus} → ${g.pushStatus})`);
      this.say('Pushback complete', 'GSX : repoussage terminé');
      if ((this.phase === 'PARKED' || this.phase === 'TAXI_OUT') && a.flows && !this.flight.taxiFlowDone) {
        this.ask('taxi-flow', 'After start flow?', this._requiresDepartureAudio() ? 'Je prépare les spoilers pour le roulage ?' : 'Je prépare l\'avion pour le roulage (spoilers, autobrake MAX) ?', {
          valid: () => this.phase === 'PARKED' || this.phase === 'TAXI_OUT',
          onYes: () => { this.flight.taxiFlowDone = true; return this.flowTaxi(); },
        });
      }
    }
    if (went('deboarding', 5)) this.info('GSX : débarquement en cours.');
    if (went('deboarding', 6)) {
      this.say('Deboarding complete', 'GSX : débarquement terminé');
      this.ask('gsx-parking', 'Parking checklist?', 'Tous les passagers sont descendus. On fait la checklist « Parking » ?', {
        auto: false, valid: () => this.phase === 'PARKED', onYes: () => this.startChecklist('parking'),
      });
    }
  }

  // Avant le repoussage ou la mise en route : consignes ceinture et beacon allumés (portes fermées).
  // Jamais pendant le plein : avec des passagers à bord, la ceinture reste éteinte tant que l'avitaillement dure.
  // Au départ : APU démarré avant la mise en route (fin d'embarquement ou repoussage), puis APU bleed.
  departureApu() {
    if (this.flight.apuDepDone || !this._freshState() || this.state.onGround!==true || this.state.enginesRunning!==0) return;
    this.flight.apuDepDone = true;
    if (this.view.apuAvail || this.view.apuMaster) { this.flight.apuWantBleed = true; return; }
    const flight=this.flight;
    const valid=()=>this._phaseValid(flight,['PARKED','TAXI_OUT'],true)&&this.state.enginesRunning===0&&!this.view.apuAvail;
    this.ask('apu-dep', 'APU start?', 'Je démarre l\'APU pour la mise en route ?', {
      auto: this.settings.auto.apuDeparture, valid,
      onYes: async () => { if(!valid())return;flight.apuWantBleed=true;if(!await this._apuStart(valid))this.warn('Check APU','APU : démarrage non confirmé, vérifie le système.'); },
    });
  }

  async beforePushback(why) {
    const flight=this.flight;
    const valid=()=>this._phaseValid(flight,['PARKED','TAXI_OUT'],true);
    if(!valid())return;
    this.departureApu();
    if (!this._requiresDepartureAudio() && !this.flight.depBaro && this.state && this.state.slp > 900) {
      const aq = this.atcLat && Number(this.atcLat.depQnh);
      this.departureBaro(aq > 900 && aq < 1100 ? aq : this.state.slp);
    }
    if (this.flight.beforePushDone) return;
    this.flight.beforePushDone = true;
    const done = [];
    if (this.gsx && (this.gsx.refueling === 4 || this.gsx.refueling === 5)) {
      this.info(`${why}. L'avitaillement n'est pas fini : je laisse la ceinture éteinte pour l'instant.`);
    } else if (!this.view.seatbelts) {
      if (this.settings.auto.seatbelts) {
        const noFuel=()=>valid()&&![4,5].includes(this.gsx?.refueling);
        if(await this._confirmed('seatbelts','on',noFuel))done.push('seat belts on');
        else if(noFuel())this.warn('Check seat belts','Consigne ceinture non confirmée.');
      }
      else {
        // case « Consignes ceinture » décochée : il demande au lieu de le faire tout seul
        this.ask('belts-on-ground', 'Seat belts on?', 'J\'allume les consignes ceinture avant le départ ?', {
          auto: false, valid: () => valid()&&!this.view.seatbelts&&![4,5].includes(this.gsx?.refueling), onYes: () => this.cmd('seatbelts on'),
        });
      }
    }
    if (!this.view.beacon && this.settings.auto.lights) {
      if(await this._confirmed('beacon','on',valid))done.push('beacon on');
      else if(valid())this.warn('Check beacon','Beacon non confirmé.');
    }
    if(!valid())return;
    const en = done.length ? done.join(', ') : 'checked';
    this.say(`${why.startsWith('GSX') ? 'Pushback requested, ' : 'Before start, '}${en}`, `${why}${done.length ? ' : ' + done.map((d) => d === 'seat belts on' ? 'ceinture allumée' : 'beacon allumé').join(', ') : ''}`);
  }

  // ---------- procédures (flows) ----------
  async _confirmed(key,name,valid=()=>this._freshState()) {
    if(!valid())return false;
    try {
      if(typeof this.ac.setVerified!=='function')return false;
      const ok=await this.ac.setVerified(key,name,valid);
      if(!ok&&valid())this.log('Position non confirmée : '+key+' → '+name);
      return ok&&valid();
    }catch(e){this.log('Commande '+key+' : '+e.message);return false;}
  }

  _phaseValid(flight, phases, grounded) {
    return this.flight===flight&&this._freshState()&&phases.includes(this.phase)&&
      this.state.onGround===grounded;
  }

  async _apuStart(valid, manual=false) {
    const flight=this.flight;
    if(flight.apuStartPending||!valid())return false;
    flight.apuStartPending=true;
    try {
      const master=()=>this.ac.read('S_OH_ELEC_APU_MASTER'), available=()=>this.ac.read('I_OH_ELEC_APU_START_U');
      const [m,a]=await Promise.all([master(),available()]);
      if(!valid()||![0,1].includes(m)||![0,1].includes(a))return false;
      if(a===1)return true; // déjà disponible : ne rien actionner
      if(m===1&&!manual)return false; // déjà en préparation ou démarrage, ne pas basculer le bouton
      if(m===0&&!await this._confirmed('apuMaster','on',valid))return false;
      if(!valid())return false;
      await wait(3000);
      if(!valid()||await master()!==1)return false;
      const now=await available();
      if(!valid()||![0,1].includes(now))return false;
      if(now===1)return true;
      if(flight.apuStartSent&&m===1)return false; // même si le pilote répète l'ordre pendant le démarrage
      flight.apuStartSent=true;
      const sent=await this.ac.pulse('apuStart');
      if(sent&&valid())this.say('APU start command sent','Commande de démarrage APU envoyée ; disponibilité à vérifier.');
      return !!sent;
    }finally{flight.apuStartPending=false;}
  }

  async departureTaxiLights(manual = false) {
    const flight=this.flight;
    const valid=()=>this._phaseValid(flight,['PARKED','TAXI_OUT'],true)&&this.state.enginesRunning>0&&!this._gsxPushing();
    const ready=valid();
    if (!ready) {
      if (manual) this.info('Feux de roulage disponibles au départ, moteur en marche et repoussage terminé.');
      return;
    }
    const previous = this.flight.taxiLights;
    if (previous?.pending || (previous && !manual)) return;
    const action = { pending: true };
    this.flight.taxiLights = action;
    try {
      const nose = await this._confirmed('noseLight', 'taxi',valid);
      const turnoff = await this._confirmed('rwyTurnoff', 'on',valid);
      if (nose && turnoff) this.info('Feux de roulage : NOSE sur TAXI, RWY TURN OFF allumés.');
      else this.warn('Check taxi lights', 'Vérifie les feux de roulage sur l’overhead.');
    } finally { action.pending = false; }
  }

  departureApuReady() {
    const s = this.state;
    const age = Date.now() - s?.t;
    return !this.paused && s?.onGround === true && !this.flight.realLanding &&
      ['PARKED', 'TAXI_OUT'].includes(this.phase) && !this._gsxPushing() &&
      Number.isFinite(age) && age >= 0 && age <= 1500 &&
      s.enginesRunning === 2 && Number.isFinite(s.n1_1) && Number.isFinite(s.n1_2) &&
      s.n1_1 >= 15 && s.n1_2 >= 15 && s.ias < 40;
  }

  async maybeDepartureApuOff() {
    const st = this.atcLat, last = st?.lastAtc;
    if (this.atc !== 'atclat' || st?.phase !== 'taxi' ||
        Date.now() - (this.atcLatRecu || 0) > 4000 ||
        !st.plan?.callsign || !st.depRwy || !this.settings.auto.apuDeparture) return;
    const plan = clearancePlanKey(st);
    // Mémoriser la clairance réelle de départ, pas une simple demande ou une réponse de maintien.
    if (Number.isFinite(last?.at) && Date.now() - last.at >= 0 && Date.now() - last.at < 120000 &&
        last.at !== this.apuTaxiCancelledAt && this.flight.apuTaxiPermission?.at !== last.at && /roulez point d[’']arr[eê]t piste|taxi to holding point runway/i.test(last.text || ''))
      this.flight.apuTaxiPermission = { plan, at: last.at };
    const permission = this.flight.apuTaxiPermission;
    if (!permission || permission.plan !== plan || Date.now() < (this.atcBusyUntil || 0)) return;
    const valid = () => this.settings.auto.apuDeparture && this.atc === 'atclat' &&
      this.atcLat?.phase === 'taxi' && clearancePlanKey(this.atcLat) === plan &&
      Date.now() - (this.atcLatRecu || 0) <= 4000 && this.flight.apuTaxiPermission === permission;
    if (this.departureApuReady()) await this.departureApuOff(valid);
  }

  async departureApuOff(allowed) {
    if (!allowed() || !this.departureApuReady() || this.flight.apuTaxiOff) return;
    const lv = this.state.lv || {};
    const master = 'S_OH_ELEC_APU_MASTER', bleed = 'S_OH_PNEUMATIC_APU_BLEED';
    if (![0, 1].includes(lv[master]) || ![0, 1].includes(lv[bleed])) return;
    if (lv[master] === 0 && lv[bleed] === 0) return;
    const action = this.flight.apuTaxiOff = {};
    const valid = () => allowed() && this.flight.apuTaxiOff === action && this.departureApuReady();
    const confirmOff = async (name) => {
      for (let i = 0; i < 12 && valid(); i++) {
        if (await this.ac.read(name) === 0 && valid()) return true;
        await wait(250);
      }
      return false;
    };
    this.flight.apuWantBleed = false;
    this.log('APU départ : arrêt demandé, deux moteurs en marche, repoussage terminé.');
    try {
      if (lv[bleed] !== 0 && (!valid() || !await this.ac.set('apuBleed', 'off'))) throw new Error('BLEED');
      if (!await confirmOff(bleed)) throw new Error('BLEED');
      // Laisser le temps au système pneumatique de se reconfigurer.
      await wait(1500);
      if (!valid() || await this.ac.read(bleed) !== 0 || !valid()) throw new Error('état changé');
      const current = await this.ac.read(master);
      if (!valid() || ![0,1].includes(current)) throw new Error('MASTER');
      if (current === 1 && !await this.ac.set('apuMaster','off')) throw new Error('MASTER');
      if (!await confirmOff(master)) throw new Error('MASTER');
      this.say('APU master and bleed off', 'APU BLEED et MASTER sur OFF');
    } catch (e) {
      this.log('APU départ : arrêt non confirmé (' + e.message + '). Aucun nouvel essai automatique.');
      this.warn('Check APU master and bleed', 'Vérifie l’APU BLEED et MASTER sur l’overhead.');
    }
  }

  async flowTaxi() {
    const flight = this.flight;
    const valid=()=>this._phaseValid(flight,['PARKED','TAXI_OUT'],true)&&this.state.enginesRunning>0&&!this._gsxPushing();
    if(!valid()||flight.taxiFlowPending)return false;
    flight.taxiFlowPending=true;
    try {
    if (![4,5].includes(this.gsx?.refueling)&&!this.view.seatbelts) await this._confirmed('seatbelts', 'on',valid);
    this.log('Après démarrage : volets inchangés, configuration PERF de ce vol à sélectionner par le pilote.');
    const spoilers=await this._confirmed('spoilers', 'armed',valid);
    const deferred = this._requiresDepartureAudio();
    const ab = valid() && !deferred && await this.confirmAutobrake('MAX', () => valid() &&
      !this._requiresDepartureAudio() && this.state.ias<35);
    if (deferred) this.log('Autobrake MAX : armement réservé à la demande de décollage ATC LAT.');
    // Avec l'ATC LAT, le roulage autorisé déclenche l'arrêt, même si le flow a été fait plus tôt.
    // Sans cette liaison, conserver le flow après démarrage comme déclencheur.
    if (this.atc !== 'atclat' && !this.atcLatDepartureSeen && this.settings.auto.apuDeparture)
      await this.departureApuOff(() => this.settings.auto.apuDeparture && this.atc !== 'atclat' && !this.atcLatDepartureSeen);
    if(!valid())return false;
    if(!spoilers)this.warn('Check ground spoilers','Spoilers non confirmés : vérifie la position.');
    this.say(`${spoilers?'Ground spoilers armed':'Check spoilers'}${ab ? ', autobrake max confirmed' : ''}. Set takeoff flaps after performance.`, `${spoilers?'Spoilers armés':'Spoilers à vérifier'}${ab ? ', autobrake MAX confirmé' : ''}. Volets inchangés : après ta PERF, sélectionne-les ou donne-moi la position voulue.`);
    flight.taxiFlowDone=true;
    return spoilers;
    }finally{flight.taxiFlowPending=false;}
  }

  // LAT envoie la réponse Tour à la demande prêt au départ : maintien avant piste ou autorisation.
  // Une simple instruction de contacter la Tour n'est pas une demande de décollage.
  takeoffAutobrakeToken() {
    const st = this.atcLat, last = st?.lastAtc, now = Date.now();
    if (this.atc !== 'atclat' || !this.settings.auto.flows || !st?.plan?.callsign || !st.depRwy ||
        now-(this.atcLatRecu || 0)>4000 || !Number.isFinite(last?.at) ||
        now-last.at<0 || now-last.at>90000 || this.takeoffAutobrakeCancelledAt === last.at) return null;
    const holding = st.phase === 'holding' && /maintenez avant piste|hold short runway/i.test(last.text || '');
    const cleared = st.phase === 'takeoff' && /autoris[eé](?: au)? d[eé]collage|cleared for takeoff/i.test(last.text || '');
    return holding || cleared ? clearancePlanKey(st) + '/' + last.at : null;
  }

  takeoffAutobrakeReady() {
    const s = this.state, age = Date.now()-s?.t;
    return !this.paused && !this.flight.realLanding && s?.onGround === true &&
      ['PARKED','TAXI_OUT'].includes(this.phase) && !this._gsxPushing() &&
      Number.isFinite(age) && age>=0 && age<=1500 &&
      s.enginesRunning===2 && Number.isFinite(s.gs) && s.gs>=0 && s.gs<=3 &&
      Number.isFinite(s.ias) && s.ias<35 && Number.isFinite(s.n1_1) && Number.isFinite(s.n1_2) &&
      s.n1_1>=15 && s.n1_1<=40 && s.n1_2>=15 && s.n1_2<=40;
  }

  async maybeTakeoffAutobrake() {
    const token = this.takeoffAutobrakeToken();
    if (!token || this.flight.takeoffAutobrake || !this.takeoffAutobrakeReady() ||
        Date.now() < (this.atcBusyUntil || 0)) return;
    const action = this.flight.takeoffAutobrake = {token};
    const valid = () => this.flight.takeoffAutobrake===action && this.takeoffAutobrakeToken()===token &&
      this.takeoffAutobrakeReady();
    this.log('Autobrake MAX : réponse ATC à la demande de décollage, avion arrêté.');
    const ok = await this.confirmAutobrake('MAX', valid);
    if (ok && valid()) this.say('Autobrake MAX confirmed', 'Autobrake MAX confirmé pour le décollage');
    else if (!valid()) this.log('Autobrake MAX : contexte modifié, vérifier manuellement avant décollage.');
  }

  lineupLightsReady(mode, flight) {
    if (this.flight !== flight || !this._freshState() || this.state?.onGround !== true || this._gsxPushing()) return false;
    if (mode === 'manual') return ['PARKED', 'TAXI_OUT', 'TAKEOFF'].includes(this.phase);
    return this.state.enginesRunning >= 2 && this.settings.auto.lights &&
      (mode === 'roll' ? this.phase === 'TAKEOFF' : ['TAXI_OUT', 'TAKEOFF'].includes(this.phase));
  }

  maybeLineUpFromAtc() {
    const st = this.atcLat, last = st?.lastAtc;
    if (this.atc !== 'atclat' || this.phase !== 'TAXI_OUT' || !this.lineupLightsReady('clearance', this.flight) ||
        st?.phase !== 'takeoff' || !st.plan?.callsign || !st.depRwy || !Number.isFinite(last?.at) ||
        Date.now() - last.at < 0 || Date.now() - last.at > 90000 || this.takeoffAutobrakeCancelledAt===last.at ||
        !/(?:autoris[eé](?: au)? d[eé]collage|cleared for takeoff)/i.test(last.text || '') ||
        Date.now() < (this.atcBusyUntil || 0)) return;
    const token = clearancePlanKey(st) + '/' + last.at;
    if (this.flight.lineUpClearance === token) return;
    this.flight.lineUpClearance = token;
    void this.flowLineUp('clearance');
  }

  async flowLineUp(mode = 'manual') {
    const flight = this.flight;
    if (!this.lineupLightsReady(mode, flight)) {
      if (mode === 'manual') this.info('Procédure d’alignement indisponible : avion au sol, au départ, hors repoussage.');
      return false;
    }
    if (flight.lineUpLightsPending) return flight.lineUpLightsPending;
    const work = (async () => {
      const expected = [];
      const names = [['strobe', 'on', ['STROBE']], ['landingLights', 'on', ['LAND L', 'LAND R']],
        ['noseLight', 'takeoff', ['NOSE']], ['rwyTurnoff', 'on', ['RWY TURN OFF']]];
      for (const [k, pos, labels] of names) {
        const c = this.profile.controls[k];
        (c.lvars || [c.lvar]).forEach((lv, i) => expected.push({ lv, target: c.values[pos], label: labels[i] }));
      }
      const read = async lv => { try { return await this.ac.read(lv); } catch { return null; } };
      let values = await Promise.all(expected.map(x => read(x.lv)));
      if (!this.lineupLightsReady(mode, flight)) return false;
      const matches = (v, target) => Number.isFinite(v) && Math.round(v) === target;
      const wrong = expected.filter((x, i) => !matches(values[i], x.target));
      if(values.some(v=>!Number.isFinite(v)||v<0||v>2)){
        this.warn('Check takeoff lights','Feux de décollage : lecture incomplète, vérifie le panneau supérieur.');
        return false;
      }
      if (!wrong.length) {
        if (mode === 'manual') this.say('Takeoff lights checked', 'Feux de décollage vérifiés.');
        return true;
      }
      for (const x of wrong) {
        if (!this.lineupLightsReady(mode, flight)) return false;
        try {
          const sent = await this.ac.write(x.lv, x.target);
          this.log('Feux décollage : ' + x.label + ' commande ' + (sent ? 'envoyée' : 'en échec'));
        } catch { this.log('Feux décollage : ' + x.label + ' commande en échec'); }
      }
      // La trame SimConnect est lue toutes les 250 ms ; les commandes écrites
      // ne prouvent pas à elles seules que le Fenix a pris leur position.
      for (let n = 0; n < 5; n++) {
        if (n) await wait(250);
        if (!this.lineupLightsReady(mode, flight)) return false;
        values = await Promise.all(expected.map(x => read(x.lv)));
        if (!this.lineupLightsReady(mode, flight)) return false;
        if (expected.every((x, i) => matches(values[i], x.target))) {
          this.say('Takeoff lights checked', 'Feux de décollage vérifiés.');
          return true;
        }
      }
      const unverified = expected.filter((x, i) => !matches(values[i], x.target)).map(x => x.label).join(', ');
      this.log('Feux décollage non confirmés : ' + unverified);
      this.warn('Check takeoff lights', 'Feux de décollage non confirmés : ' + unverified + '. Vérifie le panneau supérieur.');
      return false;
    })();
    flight.lineUpLightsPending = work;
    try { return await work; }
    catch (e) { this.log('Feux de décollage : ' + e.message); return false; }
    finally { delete flight.lineUpLightsPending; }
  }

  async flowAfterLanding(manual=true) {
    const flight=this.flight;
    const valid=()=>this._phaseValid(flight,manual?['LANDING','TAXI_IN','PARKED']:['TAXI_IN'],true)&&
      Number.isFinite(this.state.gs)&&this.state.gs<30&&(manual||flight.realLanding===true);
    if(!valid()||flight.afterLandingPending)return false;
    flight.afterLandingPending=true;
    const outcomes=[];
    try {
      for(const [k,v] of [['flaps','0'],['spoilers','retracted'],['strobe','auto'],['landingLights','retract'],['noseLight','taxi']]){
        if(!valid())return false;outcomes.push(await this._confirmed(k,v,valid));
      }
      if(!valid())return false;
      const verified=outcomes.every(Boolean);
      // Ce compte rendu ne dépend que des cinq positions déjà relues.
      // Ne pas retarder sa publication pour le délai de démarrage APU :
      // l'avion peut atteindre le parking pendant ce délai.
      if(verified)this.say('After landing flow complete','Procédure après atterrissage : volets, spoilers et phares vérifiés.');
      else this.warn('Check after landing flow','Procédure après atterrissage incomplète : vérifie les commandes.');
      if(this.settings.apuAfterLanding&&valid()){
        const a=await this._apuStart(valid,false);
        if(!a&&valid())this.info('APU : état ou démarrage à vérifier.');
      }
      return verified;
    }finally{flight.afterLandingPending=false;}
  }

  async flowShutdown() {
    const flight=this.flight;
    const valid=()=>this._phaseValid(flight,['PARKED'],true)&&this.state.enginesRunning===0&&this.state.gs<1.5&&this.state.parkBrake===true;
    if(!valid()||flight.shutdownPending)return false;
    flight.shutdownPending=true;
    try {
      const outcomes=[];
      for(const [k,v] of [['seatbelts','off'],['beacon','off'],['noseLight','off'],['rwyTurnoff','off'],['strobe','off']]){
        if(!valid())return false;outcomes.push(await this._confirmed(k,v,valid));
      }
      if(valid()&&outcomes.every(Boolean)){this.say('Shutdown flow complete','Consignes ceinture et beacon éteints, phares vérifiés.');return true;}
      if(valid())this.warn('Check shutdown flow','Procédure arrêt incomplète : vérifie les commandes.');
      return false;
    }finally{flight.shutdownPending=false;}
  }

  // ---------- ordres du pilote (boutons ou voix) ----------
  async cmd(raw, authorization = () => true) {
    if(!authorization())return;
    const c = String(raw || '').toLowerCase().trim().replace(/\s+/g, ' ');
    this.log(`Ordre : ${c}`);
    const fm = c.match(/^flaps (0|1|2|3|full|zero|one|two|three)$/);
    const map = { zero: '0', one: '1', two: '2', three: '3', full: 'FULL' };
    if (checklistRunner.command(this,c)) return;
    if (c === 'yes' || c === 'affirm' || c === 'oui' || c === 'go ahead') { if(this.checklist&&this.pending){this.info('Checklist en cours : utilise le bouton Oui pour confirmer le geste.');return null;} return this.pending?this.answer(true):null; }
    if (c === 'checked' || c === 'check') return null;
    if (c === 'no' || c === 'negative' || c === 'non' || c === 'standby') return this.pending ? this.answer(false) : null;
    if (c === 'gear up') {
      if (!this.state || this.state.onGround) {
        return this.warn('Unable, on ground', 'Je ne rentre pas le train au sol.');
      }
      const flight=this.flight,valid=()=>this.flight===flight&&this._freshState()&&this.state.onGround===false;
      if(!await this._confirmed('gear','up',valid))return this.warn('Check gear lever','Levier de train non confirmé.');
      this.flight.gearUpT = Date.now();
      return this.say('Gear lever up', 'Levier du train sur UP vérifié');
    }
    if (c === 'gear down') {
      const flight=this.flight, revision=flight.approachRevision||0;
      const context=()=>this.flight===flight&&(flight.approachRevision||0)===revision&&this._freshState();
      const valid=()=>context()&&authorization();
      if(!authorization()||!await this._confirmed('gear','down',valid))return this.warn('Check gear lever','Levier du train non confirmé.');
      this.say('Gear lever down','Levier du train sur DOWN vérifié.');
      const inApproach=()=>context()&&this.state.onGround===false&&['DESCENT','APPROACH'].includes(this.phase);
      if (inApproach()) {
        await wait(1500);
        if(!inApproach())return;
        const spoilers=this.settings.auto.spoilers&&await this._confirmed('spoilers','armed',inApproach);
        const ab=this.settings.autobrakeLanding;
        const armed=ab&&ab!=='OFF'&&inApproach()?await this.confirmAutobrake(ab,inApproach):false;
        if(this.settings.auto.lights&&inApproach()){await this._confirmed('noseLight','takeoff',inApproach);await this._confirmed('rwyTurnoff','on',inApproach);}
        if(inApproach()&&spoilers)this.say('Ground spoilers armed','Spoilers armés vérifiés.');
        if(inApproach()&&armed)this.say('Autobrake '+ab+' confirmed','Autobrake '+ab+' confirmé.');
      }
      return;
    }
    if (fm) {
      const name = map[fm[1]] || fm[1].toUpperCase();
      const flight=this.flight, revision=flight.approachRevision||0;
      const valid=()=>this.flight===flight&&(flight.approachRevision||0)===revision&&this._freshState()&&
        authorization();
      if(!authorization()||!await this._confirmed('flaps',name,valid))return this.warn('Check flap lever','Position du sélecteur volets non confirmée.');
      return this.say(`Flaps ${FLAP_WORDS[name] || name}`, `Sélecteur volets ${name} vérifié`);
    }
    const simple=[
      [['spoilers arm','arm spoilers','speedbrake arm'],'spoilers','armed','Ground spoilers armed','Spoilers armés'],
      [['spoilers disarm','disarm spoilers'],'spoilers','retracted','Ground spoilers disarmed','Spoilers désarmés'],
      [['landing lights on'],'landingLights','on','Landing lights on','Phares d’atterrissage allumés'],
      [['landing lights off'],'landingLights','retract','Landing lights off','Phares d’atterrissage rentrés'],
      [['seatbelts on','seat belts on'],'seatbelts','on','Seat belts on','Consignes ceinture allumées'],
      [['seatbelts off','seat belts off'],'seatbelts','off','Seat belts off','Consignes ceinture éteintes'],
    ].find(x=>x[0].includes(c));
    if(simple){
      const [,key,value,en,fr]=simple,flight=this.flight;
      if(await this._confirmed(key,value,()=>this.flight===flight&&this._freshState()))return this.say(en,fr+' vérifiés.');
      return this.warn('Check the control','Position non confirmée : '+fr+'.');
    }
    if (c === 'set standard' || c === 'standard') { await this.ac.setBaroStd(true, this.baroSide()); return this.say('Standard set', this.baroSide() === 'fo' ? 'STD affiché de mon côté' : 'Altimètres en STD'); }
    if (c === 'set qnh' || c === 'qnh') {
      const aq = this.atcLat && Number(this.state && this.state.agl < 3000 && this.phase && /DESCENT|APPROACH|LANDING|TAXI_IN/.test(this.phase) ? this.atcLat.arrQnh : this.atcLat.depQnh);
      const q = Math.round(aq && aq > 900 && aq < 1100 ? aq : this.state ? this.state.slp : 1013);
      const ok = await this.ac.setQnh(q, this.baroSide());
      return this.say(ok ? `QNH ${spellDigits(q)} set` : 'Check altimeter setting', ok ? `QNH ${q} affiché` : `QNH ${q} : vérifie l'affichage`);
    }
    if (c === 'apu start') {
      const flight=this.flight,valid=()=>this.flight===flight&&this._freshState();
      if(!await this._apuStart(valid,true))this.warn('Check APU','Démarrage APU non confirmé.');
      return;
    }
    if (c === 'apu off') {
      const flight=this.flight,valid=()=>this.flight===flight&&this._freshState();
      if(!await this._confirmed('apuBleed','off',valid))return this.warn('Check APU bleed','Arrêt BLEED non confirmé.');
      await wait(1500);
      if(!valid()||!await this._confirmed('apuMaster','off',valid))return this.warn('Check APU master','APU MASTER non confirmé.');
      delete flight.apuStartSent;
      return this.say('APU off','APU BLEED et MASTER vérifiés sur OFF');
    }
    if (c === 'autobrake low' || c === 'autobrake lo') { if (await this.confirmAutobrake('LO')) return this.say('Autobrake low', 'Autobrake LO confirmé'); return; }
    if (c === 'autobrake medium' || c === 'autobrake med') { if (await this.confirmAutobrake('MED')) return this.say('Autobrake medium', 'Autobrake MED confirmé'); return; }
    if (c === 'autobrake max') { if (await this.confirmAutobrake('MAX')) return this.say('Autobrake max', 'Autobrake MAX confirmé'); return; }
    if (c === 'activate approach phase' || c === 'approach phase') return this.activateApproachPhase();
    if (c === 'check perf appr' || c === 'check approach performance' || c === 'check perf') return this.checkPerfAppr();
    if (c === 'taxi clearance received') return this.departureTaxiLights(true);
    if (c === 'taxi flow' || c === 'after start flow') return this.flowTaxi();
    if (c === 'line up flow' || c === 'before takeoff flow' || c === 'lineup flow') return this.flowLineUp();
    if (c === 'after landing flow') return this.flowAfterLanding();
    if (c === 'shutdown flow') return this.flowShutdown();
    const cl = c.match(/^(?:checklist )?(.+?)(?: checklist)?$/);
    if (cl) {
      const id = cl[1].replace(/ /g, '-').replace('before-take-off', 'before-takeoff').replace('after-take-off', 'after-takeoff');
      if (CHECKLISTS.some((x) => x.id === id)) return this.startChecklist(id);
    }
    this.info(`Je n'ai pas compris l'ordre « ${raw} ».`);
    return null;
  }

  // ---------- checklists ----------
  // Altimètres : comme au vrai, chacun règle le sien (le copilote = côté droit), puis on recoupe
  baroSide() { return this.settings.auto.baroBoth ? 'both' : 'fo'; }

  // attend que le commandant ait réglé son altimètre (20 s au plus), puis recoupe à voix haute
  async crossCheckBaro(kind, q) {
    const good = (b) => (kind === 'std' ? b.std === true : b.std === false && b.hpa !== null && Math.abs(b.hpa - q) <= 1);
    let b = this.ac.baroOf('cpt');
    if (b.std === null && b.hpa === null) return; // altimètre du commandant illisible : pas de recoupement
    for (let i = 0; i < 20 && !good(b); i++) { await wait(1000); b = this.ac.baroOf('cpt'); }
    if (good(b)) return this.say(kind === 'std' ? 'Standard, checked' : `QNH ${spellDigits(q)}, checked`, kind === 'std' ? 'Altimètres en STD des deux côtés : recoupé.' : `QNH ${q} des deux côtés : recoupé.`);
    const shown = b.std ? 'STD' : `QNH ${b.hpa}`;
    this.warn('Check your altimeter', kind === 'std' ? `Ton altimètre est encore en ${shown} : passe-le en STD.` : `Ton altimètre affiche ${shown}, le QNH est ${q}.`);
  }

  // QNH du départ : après la clairance confirmée ATC LAT, sinon avant le repoussage
  async departureBaro(q, valid) {
    if ((valid ? !valid() : this.flight.depBaro) || !this.settings.auto.baro || this.paused ||
        !this.state?.onGround || !['PARKED', 'TAXI_OUT'].includes(this.phase)) return;
    q = Math.round(q);
    if (!Number.isFinite(q) || q < 800 || q > 1100) return;
    const side = this.baroSide();
    if (!this.ac.qnhReady(side)) {
      if (!this.flight.depBaroPending) this.log(`QNH départ ${q} : en attente d'un affichage Fenix valide`);
      this.flight.depBaroPending = q;
      return;
    }
    delete this.flight.depBaroPending;
    this.flight.depBaro = true;
    const ok = await this.ac.setQnh(q, side, valid);
    if (valid && !valid()) return;
    if (side === 'both') return this.say(ok ? `QNH ${spellDigits(q)} set` : 'Check altimeter setting', ok ? `QNH du départ ${q} affiché` : `QNH ${q} : vérifie l'affichage`);
    this.say(`QNH ${spellDigits(q)}`, ok ? `QNH du départ ${q} affiché de mon côté, à toi.` : `QNH ${q} : je n'ai pas pu régler mon altimètre.`);
    if (ok) this.crossCheckBaro('qnh', q);
  }

  startChecklist(id) { return checklistRunner.start(this,id); }
  _challenge() { return checklistRunner.challenge(this); }
  _checklistPublic() { return checklistRunner.state(this); }
  checklistAnswer(input) { return checklistRunner.answer(this,input); }

  // Annuler le vol (bouton) : le copilote oublie tout le vol en cours (phase, questions, gestes prévus,
  // checklist, infos du MCDU) et repart comme au démarrage, en attendant un simu stable.
  // Ce que l'ATC a déjà donné (niveau, transpondeur, palier) est considéré comme traité.
  cancelFlight() {
    for (const k of Object.keys(this.timers)) { clearTimeout(this.timers[k]); clearInterval(this.timers[k]); }
    this.timers = {};
    this.queue = [];
    if (this.pending) { this.pending = null; this.emit('pending', null); }
    if (this.checklist) { this.checklist = null; this.emit('checklist', null); }
    this.phase = null;
    this.flight = {};
    this.rotationCandidate=null;this.rotationStopped=null;
    this.declined = {}; this.doneAt = {};
    this.busy = false;
    this.mcduInfo = { td: null, sc: null, decel: null, lastScan: 0, onFpln: false };
    const st = this.atcLat;
    this.atcInitialCancelled = st?.initialClearanceAudio?.id || this.atcInitialCancelled;
    this.apuTaxiCancelledAt = st?.lastAtc?.at;
    this.takeoffAutobrakeCancelledAt = st?.lastAtc?.at;
    this.atcLatDepartureSeen = !!st && this.atc === 'atclat';
    this.atcHandledFt = st ? Number(st.clearedFt) : NaN;
    this.atcHandledSquawk = st && st.squawk ? String(st.squawk).padStart(4, '0') : null;
    this.atcHandledStep = st && st.stepOffer ? st.stepOffer.fl : undefined;
    this.atcBusyUntil = 0;
    this.autobrakeWatch = null;
    this.approachMonitor.reset();this._monitorApproach(this.state,true);
    this.log('--- Vol annulé : le copilote repart de zéro ---');
    this.emit('phase', { phase: null, phaseFr: 'En attente du simulateur' });
    this.emit('view', { gsx: this.gsx, view: this.view, phase: null, phaseFr: 'En attente du simulateur', state: this.state ? { ias: this.state.ias, alt: this.state.alt, agl: this.state.agl, vs: this.state.vs, gs: this.state.gs, onGround: this.state.onGround, title: this.state.title } : {} });
    return true;
  }

  stopChecklist() { return checklistRunner.stop(this); }
}

module.exports = { Copilot, DEFAULT_SETTINGS, PHASES, PHASE_FR, CHECKLISTS, mergeSettings };

