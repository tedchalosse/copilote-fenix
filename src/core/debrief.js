'use strict';
// Local-only chronological debrief. Records observed state/announcements and command outcomes,
// not a safety score, compliance verdict, telemetry recorder or diagnosis.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const PHASES = new Set(['PARKED','TAXI_OUT','TAKEOFF','CLIMB','CRUISE','DESCENT','APPROACH','LANDING','TAXI_IN','GO_AROUND']);
const DEPARTURE = new Set(['TAXI_OUT','TAKEOFF','CLIMB']);
const TYPES = new Set(['phase','warning','callout','checklist','command','verified']);
const LIMIT = 300;
const HISTORY = 12;
const FILE_LIMIT = 3 * 1024 * 1024;
const text = (value, limit=180) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0,limit) : '';
const clone = obj => JSON.parse(JSON.stringify(obj));
const isFresh = (s, now) => s && Number.isFinite(s.t) && s.t <= now+500 && now-s.t <= 2500 && typeof s.onGround === 'boolean' && Number.isFinite(s.alt);
const reasonName = new Set(['completed','interrupted','cancelled','closed','demo']);

function safeReport(r) {
  if (!r || r.mode !== 'real' || !Number.isFinite(r.startedAt) || !Number.isFinite(r.endedAt)) return null;
  const events = Array.isArray(r.events) ? r.events.filter(e=>e && TYPES.has(e.type) && typeof e.detail === 'string' && Number.isFinite(e.at)).slice(-LIMIT).map(e=>({at:e.at,type:e.type,detail:text(e.detail),result:text(e.result,70)})) : [];
  return {id:text(r.id,40), mode:'real', startedAt:r.startedAt, endedAt:r.endedAt,
    startedPhase:PHASES.has(r.startedPhase)?r.startedPhase:null, lastPhase:PHASES.has(r.lastPhase)?r.lastPhase:null,
    arrivalObserved:r.arrivalObserved===true, parkedAt:Number.isFinite(r.parkedAt)?r.parkedAt:null,
    reason:reasonName.has(r.reason)?r.reason:'interrupted', truncated:Number.isInteger(r.truncated)&&r.truncated>=0?r.truncated:0, events};
}

class Debrief {
  constructor({file=null, now=Date.now}={}) {
    this.file=file; this.now=now; this.current=null; this.context=null; this.copilot=null;
    this.history=[]; this.lastDemo=null; this.checklistKey=null; this.checklistItems=[]; this.storageOk=true;
    if(file) {
      try {
        if(fs.statSync(file).size>FILE_LIMIT) throw Error('Débrief volumineux');
        const j=JSON.parse(fs.readFileSync(file,'utf8'));
        if(j.version===1&&Array.isArray(j.history))this.history=j.history.map(safeReport).filter(Boolean).slice(0,HISTORY);
      } catch(e) { if(e.code!=='ENOENT')this.storageOk=false; }
    }
  }
  attach(copilot) {
    if(this.copilot) throw Error('Débrief déjà attaché');
    this.copilot=copilot;
    copilot.on('phase', p=>this.phase(p?.phase));
    copilot.on('rotation', ()=>this.rotation());
    copilot.on('bubble', b=>this.bubble(b));
    copilot.on('checklist', c=>this.checklist(c));
  }
  detach(copilot){if(this.copilot===copilot){this.copilot=null;this.checklistKey=null;this.checklistItems=[];}}
  observe(s,{recognized=false,demo=false}={}) {
    const now=this.now(), mode=demo?'demo':'real';
    if (!recognized || !isFresh(s,now)) {
      if(this.context || this.current)this.finish('interrupted');
      return false;
    }
    const before=this.context;
    if(before&&before.mode!==mode)this.finish(before.mode==='demo'?'demo':'interrupted');
    else if(before && (s.t<before.t || s.t-before.t>6000 ||
      Math.abs(s.alt-before.alt)>3000 || (s.onGround!==before.onGround && Math.abs(s.alt-before.alt)>1000)))this.finish('interrupted');
    this.context={mode,t:s.t,alt:s.alt,onGround:s.onGround};
    // Copilot may retain its phase after a short disconnection. The resumed segment is separate.
    if(!this.current&&before&&before.mode===mode&&s.t>=before.t&&s.t-before.t<=6000&&Math.abs(s.alt-before.alt)<=1000&&this.copilot&&!this.copilot.paused&&PHASES.has(this.copilot.phase))this.phase(this.copilot.phase);
    return true;
  }
  fresh() {
    return this.context && this.context.t<=this.now()+500 && this.now()-this.context.t<=2500 &&
      !(this.copilot && this.copilot.paused);
  }
  start(phase) {
    if(!this.fresh())return;
    this.current={id:randomUUID(),mode:this.context.mode,startedAt:this.now(),endedAt:null,
      startedPhase:phase,lastPhase:null,arrivalObserved:false,parkedAt:null,reason:null,truncated:0,events:[]};
    this.checklistKey=null;this.checklistItems=[];
  }
  phase(p) {
    if(p===null) {if(this.current)this.finish('interrupted');return;}
    if(!this.fresh() || !PHASES.has(p))return;
    if(this.current?.parkedAt && DEPARTURE.has(p)) {
      // Retain arrival report; next departure must get its own report, even in autonomous mode.
      const context=this.context; this.finish('completed');this.context=context;
    }
    if(!this.current)this.start(p);
    const r=this.current;
    if(!r||r.lastPhase===p)return;
    if(p!=='PARKED')r.hadNonParking=true;
    const previous=r.lastPhase;
    r.lastPhase=p;
    if(p==='LANDING'&&this.context.onGround===true)r.arrivalObserved=true;
    if(p==='PARKED' && r.arrivalObserved && (previous==='LANDING'||previous==='TAXI_IN') && this.context.onGround===true)r.parkedAt=this.now();
    this.record('phase',p,r.parkedAt&&p==='PARKED'?'parking après atterrissage détecté':'phase du copilote');
  }
  rotation() {
    if(!this.fresh()||this.context.onGround!==true)return;
    const context=this.context;this.finish(this.current?.parkedAt?'completed':'interrupted');this.context=context;
    this.start('PARKED');this.phase('PARKED');
  }
  record(type,detail,result='') {
    if(!this.current || !this.fresh() || !TYPES.has(type))return;
    const d=text(detail); if(!d)return;
    const event={at:this.now(),type,detail:d,result:text(result,70)};
    const events=this.current.events;
    events.push(event);
    if(events.length>LIMIT){events.shift();this.current.truncated++;}
    if(this.current.parkedAt)this.saveArrived();
  }
  bubble(b) {
    if(!b||!this.current)return;
    // Do not retain free-form pilot speech, radio transcripts, ATC identifiers, generic information,
    // settings, weather or raw telemetry. Announcements/alerts describe what the app emitted.
    if(b.kind==='warn')this.record('warning',b.fr||b.en,'alerte émise');
    if(b.kind==='callout')this.record('callout',b.fr||b.en,'annonce émise');
  }
  checklist(c) {
    if(!c) {
      if(this.checklistKey)this.record('checklist',this.checklistKey,'interrompue');
      this.checklistKey=null;this.checklistItems=[];return;
    }
    const name=text(c.name||c.id,70);if(!name||!Array.isArray(c.items))return;
    if(this.current?.parkedAt&&c.id==='before-start'&&name!==this.checklistKey)this.rotation();
    if(!this.current && this.fresh() && PHASES.has(this.copilot?.phase))this.phase(this.copilot.phase);
    if(name!==this.checklistKey) {
      this.checklistKey=name;this.checklistItems=[];this.record('checklist',name,'commencée');
    }
    c.items.slice(0,40).forEach((item,i)=>{
      let result=text(item?.result,40);
      if(result==='ok'&&item.verification==='verified')result='verified';
      if(result==='warn'&&item.verification==='mismatch')result='mismatch';
      if(!result||this.checklistItems[i]===result)return;
      this.checklistItems[i]=result;
      // Preserve exact distinction: old 'ok' is an item accepted by the checklist, not proof of aircraft state.
      this.record('checklist',name+' · '+text(item.c||item.label||'Élément',100),result);
    });
    if(c.done) {this.record('checklist',name,'terminée'); this.checklistKey=null;this.checklistItems=[];}
  }
  gesture(message) {
    // Whitelist only known command logs. No arbitrary log copying (keys/speech/settings not retained).
    if(typeof message!=='string')return;
    const confirmed=message.match(/^(Autobrake (?:LO|MED|MAX) : voyant confirmé\.|FCU APPR : voyant confirmé après un seul appui\.)$/);
    if(confirmed)return this.record('verified',confirmed[1],'voyant constaté');
    const g=message.match(/^Geste : ([A-Za-z][A-Za-z0-9_-]{0,40}) (?:→ ([A-Za-z0-9_-]{1,30})|\(appui\)) (OK|ÉCHEC)$/u);
    if(g)return this.record('command',g[1]+(g[2]?' → '+g[2]:' (appui)'),g[3]==='OK'?'envoi signalé OK · état non vérifié':'écriture échouée');
    const baro=message.match(/^Geste : altimètre(s| copilote)? → (STD|QNH) (OK|ÉCHEC)$/u);
    if(baro)return this.record('command','Altimètre'+(baro[1]||'')+' → '+baro[2],baro[3]==='OK'?'envoi signalé OK · état non vérifié':'écriture échouée');
    const qnh=message.match(/^Geste : QNH \d{3,4} \((?:fo|both|capt)\) OK$/);
    if(qnh)return this.record('verified','QNH · réglage confirmé','lecture vérifiée');
    const t=message.match(/^Geste : transpondeur [0-7]{4} (OK \([^)]{1,40}\)|pas affiché \(lu [^)]{1,40}\))$/);
    if(t)return this.record(t[1].startsWith('OK')?'verified':'command','Transpondeur',t[1].startsWith('OK')?'lecture vérifiée':'affichage non confirmé');
  }
  saveArrived() {
    const r=this.current;
    if(!r||r.mode!=='real'||!r.parkedAt)return;
    this.persist({...r,endedAt:this.now(),reason:'completed'});
  }
  persist(report) {
    const r=safeReport(report); if(!r)return;
    this.history=[r,...this.history.filter(x=>x.id!==r.id)].slice(0,HISTORY);
    if(!this.file)return;
    try {
      fs.mkdirSync(path.dirname(this.file),{recursive:true});
      const tmp=this.file+'.tmp';
      fs.writeFileSync(tmp,JSON.stringify({version:1,history:this.history}),{mode:0o600});
      fs.renameSync(tmp,this.file);this.storageOk=true;
    } catch {this.storageOk=false;}
  }
  finish(reason='interrupted') {
    const r=this.current;this.current=null;this.context=null;this.checklistKey=null;this.checklistItems=[];
    if(!r||!r.events.length)return null;
    const result={...r,endedAt:this.now(),reason:r.parkedAt?'completed':reasonName.has(reason)?reason:'interrupted'};
    // Parking-only sessions with no airborne/departure phase are not saved as flight history.
    if(r.mode==='demo')this.lastDemo=result;
    else if(r.hadNonParking||r.startedPhase!=='PARKED'||r.arrivalObserved||r.events.some(e=>e.type==='phase'&&e.detail!=='PARKED'))this.persist(result);
    return result;
  }
  snapshot() {
    return clone({version:1, storageOk:this.storageOk,current:this.current,lastDemo:this.lastDemo,history:this.history.filter(r=>r.id!==this.current?.id)});
  }
}
module.exports={Debrief,PHASES,LIMIT,HISTORY};
