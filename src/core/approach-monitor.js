'use strict';
// MSFS/Fenix simulation only. This is a read-only partial instrument cross-check,
// not a complete stabilization assessment, FMA reader, flight instruction or go-around command.
// Inspiration for gate heights and speed/sink-rate advisory: Airbus Safety First
// https://safetyfirst.airbus.com/control-your-speed-during-descent-approach-and-landing/
// https://safetyfirst.airbus.com/hard-landing-a-case-study-for-crews-and-maintenance-personnel/
// Additional simulator evidence (standard, optional; Fenix may not populate every SimVar):
// https://docs.flightsimulator.com/msfs2024/flighting/programming-apis/simvars/aircraft-simvars/aircraft-radio-navigation-variables/
// https://docs.flightsimulator.com/msfs2024/flighting/programming-apis/simvars/aircraft-simvars/aircraft-brake-and-landing-gear-variables/
const { parsePerfAppr } = require('./mcdu');

const MONITOR_VARS = [
  ['ra', 'RADIO HEIGHT', 'feet'],
  ['gearLeft', 'GEAR LEFT POSITION', 'percent over 100'],
  ['gearRight', 'GEAR RIGHT POSITION', 'percent over 100'],
  ['gsi', 'NAV GSI:1', 'number'],
  ['hasNav', 'NAV HAS NAV:1', 'bool'],
  ['navCodes', 'NAV CODES:1', 'number'],
];
const GATES = [1000, 500];
const MAX_VAPP_AGE = 120000;
const finite = Number.isFinite;
const inRange = (v, min, max) => finite(v) && v >= min && v <= max;
const fresh = (at, now, max = 1500) => finite(at) && now >= at && now - at <= max;
const exactBit = n => n === 0 || n === 1;
const normRwy = x => /^(?:0[1-9]|[12][0-9]|3[0-6])[LRC]?$/.test(String(x || '')) ? String(x) : null;
const runwayName = p => Number.isInteger(p?.runway) && p.runway >= 1 && p.runway <= 36 && [0,1,2,3].includes(p.designator)
  ? String(p.runway).padStart(2,'0') + ['', 'L', 'R', 'C'][p.designator] : null;
const contextKey = ({atc} = {}) => atc
  ? JSON.stringify([atc.plan?.callsign || null, atc.plan?.origin || null, atc.plan?.dest || null, atc.arrRwy || null, atc.runwayAssignment?.arr?.rwy || null])
  : '';

function observedHeight(s, now) {
  if (!fresh(s?.t, now) || s.onGround !== false) return null;
  const agl = inRange(s.agl, 1, 20000) ? s.agl : null;
  const extra = fresh(s.monitor?.t, now, 1200) ? s.monitor : null;
  // A zero or implausible radio altitude in flight may indicate a SimVar not supplied by
  // a custom aircraft. Fall back only to a valid AGL sample, never indicated altitude.
  const ra = inRange(extra?.ra, 1, 2500) ? extra.ra : null;
  if (ra !== null && agl !== null && Math.abs(ra - agl) > 180) return null;
  if (ra !== null) return { feet: ra, source: 'RA' };
  return agl !== null ? { feet: agl, source: 'AGL' } : null;
}

// Label/content pair must be unambiguous. Never interpret VLS, retreat speed, text
// in another field, scratchpad input, a different MCDU page, or a stale reference.
function parseDisplayedVapp(screen) {
  if (!screen || !/^(?:PERF\s+)?APPR$/.test(String(screen.title || '').trim().replace(/\s+/g,' ')) || String(screen.scratchpad || '').trim()) return null;
  const rows = Array.isArray(screen.lines) ? screen.lines : [];
  const labels = [];
  for (let i=0; i<rows.length-1; i++) {
    if (/^\s*VAPP(?:\s+VLS(?:\s+LDG\s+CONF)?|\s+LDG\s+CONF|\s*)$/i.test(String(rows[i] || '').trim())) labels.push(i);
  }
  if (labels.length !== 1) return null;
  const row = String(rows[labels[0] + 1] || '').trim();
  const m = /^(\d{3})(?=\s|$)/.exec(row);
  if (!m || !inRange(Number(m[1]), 90, 220)) return null;
  const p = parsePerfAppr(screen);
  const final = p?.final || '';
  const r = /(?:^|[^0-9])((?:0[1-9]|[12][0-9]|3[0-6])[LRC]?)(?:[^A-Z0-9]|$)/i.exec(final);
  return { speed: Number(m[1]), runway: r ? normRwy(r[1].toUpperCase()) : null };
}

function check(id,label,state,fr,en) { return {id,label,state,fr,en}; }
function checkGear(s, extra) {
  const lever = s.lv?.S_MIP_GEAR;
  const pos = [s.gearPos, extra?.gearLeft, extra?.gearRight];
  const known = pos.filter(n => inRange(n,0,1));
  if (lever === 0 || known.some(n => n < 0.99)) return check('gear','Train','issue','train non complètement sorti (indications lues)','check landing gear');
  if (lever !== 1 || known.length !== 3) return check('gear','Train','unknown','position des trois trains non confirmée','gear positions not confirmed');
  return check('gear','Train','ok','levier DOWN et trois positions sorties (SimVars)','gear extension indications checked');
}

function checkFlaps(s, requested) {
  const f = s.lv?.S_FC_FLAPS;
  const target = requested === 'FULL' ? 4 : requested === '3' ? 3 : null;
  if (!Number.isInteger(f) || !inRange(f,0,4) || target === null) return check('flaps','Volets','unknown','sélecteur de volets ou réglage d’atterrissage non confirmé','landing flap selection not confirmed');
  if (f !== target) return check('flaps','Volets','issue', 'sélecteur volets ' + (f===4?'FULL':f) + ', attendu ' + requested,'check flap selection');
  return check('flaps','Volets','ok','sélecteur sur ' + requested + ' (extension réelle non lue)','flap selector checked');
}

function checkSpoilers(s) {
  const v = s.lv?.A_FC_SPEEDBRAKE;
  // Existing Fenix profile: arm/retract selector mapping, not a sensor for actual surface positions.
  if (!exactBit(v)) return check('spoilers','Spoilers','unknown','indication levier spoilers indisponible','spoiler lever not confirmed');
  return v===0 ? check('spoilers','Spoilers','ok','indication de levier armé selon le profil Fenix','spoiler lever indication armed')
    : check('spoilers','Spoilers','issue','indication levier spoilers non armé','check spoiler lever');
}

function checkAutobrake(s, expected) {
  const lamps = ['I_MIP_AUTOBRAKE_LO_L','I_MIP_AUTOBRAKE_MED_L','I_MIP_AUTOBRAKE_MAX_L'].map(k => s.lv?.[k]);
  if (!['LO','MED','OFF'].includes(expected) || !lamps.every(exactBit) || lamps.filter(x=>x===1).length>1)
    return check('autobrake','Autobrake','unknown','voyants autobrake non confirmés','autobrake indication not confirmed');
  const actual = ['LO','MED','MAX'][lamps.indexOf(1)] || 'OFF';
  if(actual!==expected) return check('autobrake','Autobrake','issue','voyant autobrake '+actual+', réglage souhaité '+expected,'check autobrake selection');
  return check('autobrake','Autobrake','ok','voyant conforme au réglage '+expected,'autobrake indication checked');
}

function checkSpeed(s,vapp) {
  if (!inRange(s.ias, 60, 350) || !inRange(vapp,90,220)) return check('speed','Vitesse / VAPP','unknown','VAPP MCDU récente ou IAS indisponible (pas d’estimation)','V APP comparison unavailable');
  const diff = s.ias - vapp;
  const label = Math.round(s.ias)+' kt / VAPP '+vapp+' kt';
  // This is a comparison with displayed VAPP, not a readback of current managed target
  // (which may be modified by GS mini), and it never commands an action.
  return diff < -5 || diff > 10
    ? check('speed','Vitesse / VAPP','issue',label+' : écart à la VAPP de référence','check speed against V APP')
    : check('speed','Vitesse / VAPP','ok',label+' : écart surveillé dans la marge','V APP comparison checked');
}
function checkVs(s) {
  if (!inRange(s.vs,-6000,6000)) return check('vs','Vario','unknown','vitesse verticale indisponible','vertical speed unavailable');
  if (s.vs < -1000) return check('vs','Vario','issue','vario '+Math.round(s.vs)+' ft/min','check descent rate');
  if (s.vs >= 0) return check('vs','Vario','unknown','pas de descente confirmée','descent not confirmed');
  return check('vs','Vario','ok','vario '+Math.round(s.vs)+' ft/min','descent rate checked');
}

function checkIls(s,extra,ctx,now) {
  const a = ctx.atc?.runwayAssignment?.arr, p = s.appr, plan = ctx.atc?.plan;
  // Verify currently assigned ILS runway instead of assuming that a tuned needle is the
  // intended procedure. Neither NAV nor the FCU lamps identify the active FMA modes.
  const alt = check('ils','LOC / GS','unknown','déviations ILS non confirmées (signal, piste ou type d’approche) ; contrôle visuel/FMA laissé au pilote','I L S deviations not confirmed');
  if (!fresh(ctx.atcAt,now,4000) || !['approach','final'].includes(ctx.atc?.phase) || ctx.atc.expect ||
      !['approach','landing'].includes(a?.status) || !plan?.callsign || !plan?.origin || !plan?.dest ||
      a.callsign!==plan.callsign || a.origin!==plan.origin || a.dest!==plan.dest ||
      !normRwy(a.rwy) || a.rwy!==ctx.atc.arrRwy ||
      !fresh(p?.t,now,1200) || !extra || Math.abs(p.t-extra.t)>500 ||
      p.airport!==a.dest || runwayName(p)!==a.rwy ||
      p.gpsNav1!==0 || p.hasLoc!==1 || p.hasGs!==1 || extra.hasNav!==1 ||
      p.power!==1 || (p.locLamp!==1 && p.apprLamp!==1) || p.captured!==1 || p.navLock!==1 ||
      !Number.isInteger(extra.navCodes) || extra.navCodes<0 || extra.navCodes>255 ||
      (extra.navCodes&8)!==0 || (extra.navCodes&128)===0 || (extra.navCodes&64)===0 ||
      !inRange(p.cdi,-127,127) || !inRange(extra.gsi,-119,119)) return alt;
  // SDK raw needle units, not official A320 PFD dots. Use a simulation-only
  // conservative normalized-deflection indication. Never announce mode/capture.
  const cdi=Math.round(Math.abs(p.cdi)/127*100), gsi=Math.round(Math.abs(extra.gsi)/119*100);
  const detail='ILS '+a.rwy+' : aiguilles LOC '+cdi+' %, GS '+gsi+' % de la pleine échelle SimVar';
  return Math.abs(p.cdi)>31 || Math.abs(extra.gsi)>59
    ? check('ils','LOC / GS','issue',detail+' : écart mesuré, vérifier le FMA','check I L S needle deviation')
    : check('ils','LOC / GS','ok',detail+' (capture FMA non vérifiée)','I L S needle indications checked');
}

class ApproachMonitor {
  constructor({now=Date.now}={}) { this.now=now; this.reset(); }
  reset() {
    this.flight=null; this.flightRevision=0; this.key=''; this.vapp=null; this.prev=null;
    this.gates=new Set(); this.alerted=new Set(); this.pendingIssues=new Map();
    this.criticalSince=new Map(); this.recommended=new Set();
    this.lastSample=null; this.active=false; this.lastIssueAt=0;
  }
  _context(ctx) {
    const key=contextKey(ctx);
    const revision=ctx.flight?.approachRevision||0;
    if(this.flight!==ctx.flight || this.flightRevision!==revision || key!==this.key) {
      this.reset(); this.flight=ctx.flight; this.flightRevision=revision; this.key=key;
    }
  }
  _clearEpisode({dropVapp=false}={}) {
    this.prev=null; this.lastSample=null; this.gates.clear();this.alerted.clear();
    this.pendingIssues.clear(); this.criticalSince.clear();this.recommended.clear();this.active=false;this.lastIssueAt=0;
    if(dropVapp)this.vapp=null;
  }
  observeMcdu(screen,ctx={},now=this.now()) {
    this._context(ctx);
    if (!/^(?:PERF\s+)?APPR$/.test(String(screen?.title || '').trim().replace(/\s+/g,' '))) return;
    this.vapp=null; // a newer malformed/changed PERF APPR supersedes a prior display
    const v=parseDisplayedVapp(screen);
    if(v) {
      const expected=normRwy(ctx.atc?.arrRwy);
      if ((expected && (!fresh(ctx.atcAt,now,4000) || v.runway!==expected))) return;
      this.vapp={speed:v.speed,runway:v.runway,at:now};
    }
  }
  update(s,ctx={},now=this.now()) {
    this._context(ctx);
    const inactive=(state='inactive')=>({report:{active:false,state,heightFt:null,heightSource:null,gateFt:null,vapp:null,checks:[],issues:[],unknown:[],at:now},callout:null});
    const applicable=ctx.phase==='APPROACH' && !ctx.paused && s?.onGround===false && /fenix|fnx/i.test(s.title||'');
    if(!applicable){
      if(this.active) this._clearEpisode({dropVapp:true});
      return inactive();
    }
    const height=observedHeight(s,now);
    if(!height || !inRange(s.ias,60,350)) {
      // No call on missing, stale or incompatible samples. A gap does NOT establish
      // a height crossing or clear gates already spoken.
      this.prev=null;this.lastSample=null;this.pendingIssues.clear();this.criticalSince.clear();
      return {report:{...inactive('partial').report,active:true,unknown:['Hauteur radio/AGL, IAS ou fraîcheur des données non confirmées'],at:now},callout:null};
    }
    this.active=true;
    const h=height.feet;
    const extra=fresh(s.monitor?.t,now,1200)?s.monitor:null;
    const vapp=fresh(this.vapp?.at,now,MAX_VAPP_AGE)?this.vapp.speed:null;
    // Leave flare and touchdown to existing landing callouts.
    if(h <= 50 || h>1500) {
      this.prev=null;this.lastSample=null;this.pendingIssues.clear();this.criticalSince.clear();
      return {report:{...inactive('pending').report,active:true,heightFt:Math.round(h),heightSource:height.source,vapp,at:now},callout:null};
    }
    const checks=[checkGear(s,extra),checkFlaps(s,ctx.landingFlaps),checkSpoilers(s),checkAutobrake(s,ctx.autobrakeLanding),checkSpeed(s,vapp),checkVs(s),checkIls(s,extra,ctx,now)];
    const issues=checks.filter(c=>c.state==='issue'), unknown=checks.filter(c=>c.state==='unknown');
    const state=issues.length?'unstable':unknown.length?'partial':'checks-ok';
    const gateFt=h<=500?500:h<=1000?1000:null;
    const report={active:true,state,heightFt:Math.round(h),heightSource:height.source,gateFt,vapp,checks,issues:issues.map(c=>c.fr),unknown:unknown.map(c=>c.fr),at:now};
    // Distinct in-sequence samples and coherent downward motion required. Never synthesize
    // crossings across an initial low-altitude attachment, telemetry jump or climb.
    const distinct = this.lastSample===null || s.t>this.lastSample;
    if(!distinct) return {report,callout:null};
    const prev=this.prev;
    this.lastSample=s.t; this.prev={h,t:s.t,source:height.source};
    const coherent=prev && s.t-prev.t>0 && s.t-prev.t<=1500 && prev.source===height.source &&
      prev.h>=h && prev.h-h<=150 && inRange(s.vs,-6000,-10);
    // Critical measured criteria only, and sustained for at least 1.5 seconds.
    // Missing information, selected autobrake/spoilers alone, and a modest
    // overspeed versus VAPP (GS mini is not directly available) do not trigger it.
    if(!coherent){this.pendingIssues.clear();this.criticalSince.clear();}
    const critical=issues.filter(c=>['gear','flaps','vs','ils'].includes(c.id)||c.id==='speed'&&finite(vapp)&&(s.ias<vapp-5||s.ias>vapp+20));
    const idsCritical=new Set(critical.map(c=>c.id));
    for(const id of this.criticalSince.keys())if(!idsCritical.has(id))this.criticalSince.delete(id);
    for(const c of critical)if(!this.criticalSince.has(c.id))this.criticalSince.set(c.id,s.t);
    const readyCritical=critical.filter(c=>s.t-this.criticalSince.get(c.id)>=1500);
    if(!coherent)return{report,callout:null};
    const advise=(gate,callout)=>{
      if(!gate||!readyCritical.length||this.recommended.has(gate))return callout;
      this.recommended.add(gate);
      return {kind:'warn',en:callout.en+'. Unstable indications, go around recommended',
        fr:callout.fr+' ; écarts persistants. Remise des gaz recommandée (simulation ; décision au pilote).'};
    };
    const crossed=GATES.find(g=>!this.gates.has(g)&&prev.h>g&&h<=g);
    if(crossed) {
      this.gates.add(crossed);
      const n=crossed===1000?'One thousand':'Five hundred';
      const head=crossed+' pieds '+height.source+' : ';
      const relevant=issues.length?issues:unknown;
      for(const i of issues)this.alerted.add(i.id);
      this.pendingIssues.clear();this.lastIssueAt=s.t;
      return {report,callout:advise(crossed,{kind:issues.length?'warn':'callout',
        en:n+(issues.length?', check approach. '+issues.map(c=>c.en).join('. '):unknown.length?', monitored checks incomplete':', monitored checks consistent'),
        fr:head+(issues.length?'écarts mesurés : '+issues.map(c=>c.fr).join(' ; ')+(unknown.length?' · autres données non confirmées':''):unknown.length?'contrôle partiel, '+relevant.map(c=>c.fr).join(' ; '):'critères surveillés cohérents (contrôle partiel de simulation, vérifier le reste)')})};
    }
    // A sustained new observed deviation below the gate deserves one advisory callout per
    // item/attempt. Simultaneous deviations are grouped, with a quiet interval.
    if(h<=1000 && this.gates.size>0){
      const ids=new Set(issues.map(c=>c.id));
      for(const id of this.pendingIssues.keys())if(!ids.has(id))this.pendingIssues.delete(id);
      for(const c of issues) if(!this.alerted.has(c.id)) {
        if(!this.pendingIssues.has(c.id))this.pendingIssues.set(c.id,s.t);
      }
      const ready=issues.filter(c=>!this.alerted.has(c.id)&&s.t-this.pendingIssues.get(c.id)>=1500);
      const gate=this.gates.has(500)?500:this.gates.has(1000)?1000:null;
      const recommend=gate&&readyCritical.length&&!this.recommended.has(gate);
      if((ready.length||recommend)&&s.t-this.lastIssueAt>=2500){
        for(const c of ready){this.alerted.add(c.id);this.pendingIssues.delete(c.id);}
        this.lastIssueAt=s.t;
        const measured=ready.length?ready:readyCritical;
        return {report,callout:advise(gate,{kind:'warn',en:'Check approach. '+measured.map(c=>c.en).join('. '),fr:'Approche, '+(ready.length?'nouvel écart mesuré : ':'écart persistant : ')+measured.map(c=>c.fr).join(' ; ')})};
      }
    }
    return {report,callout:null};
  }
}
module.exports={ApproachMonitor,MONITOR_VARS,parseDisplayedVapp,observedHeight,checkIls};

