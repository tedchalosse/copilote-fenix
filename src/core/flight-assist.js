'use strict';
// Separate, opt-in MSFS advisory services. No simulator transport or command API.
const {identifyPMDG,is777Title,pmdgView}=require('./pmdg-readonly');
const {identifyIFly}=require('./ifly-readonly');
const MAX_BYTES=4*1024*1024, OFP_MAX_AGE=12*3600*1000, LIVE_MAX_AGE=4000, FRAME_MAX_AGE=1500;
const clean=(v)=>typeof v==='string'?v.trim():'';
const finite=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max?v:null;
function scalar(v){if(typeof v==='number'&&Number.isFinite(v))return String(v);return clean(v)}
function code(v,re){const s=scalar(v).toUpperCase();return re.test(s)?s:null}
const icao=v=>code(v,/^[A-Z]{4}$/);
const aircraft=v=>code(v,/^[A-Z0-9]{2,4}$/);
const callsign=v=>code(v,/^[A-Z0-9]{2,12}$/);
const runway=v=>code(scalar(v).replace(/^RW(?:Y)?\s*/i,'').replace(/^(\d)(?=[LRC]?$)/i,'0$1'),/^(?:0[1-9]|[12]\d|3[0-6])[LRC]?$/);
function timestamp(v){
  const s=scalar(v);
  if(/^\d{10}$/.test(s))return Number(s)*1000;
  if(/^\d{13}$/.test(s))return Number(s);
  if(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|\+00:00)$/.test(s)){const t=Date.parse(s);return Number.isFinite(t)?t:null;}
  return null;
}
function numeric(v,min,max){const s=scalar(v);return /^\d+(?:\.\d+)?$/.test(s)?finite(Number(s),min,max):null}
const fresh=(at,now,max)=>Number.isFinite(at)&&Number.isFinite(now)&&at>0&&now>=at&&now-at<=max;
const keyOf=p=>p&&[p.callsign,p.origin,p.dest,p.generatedAt].join(':');
function parseOFP(raw,now=Date.now()){
  const j=typeof raw==='string'?(Buffer.byteLength(raw,'utf8')<=MAX_BYTES?JSON.parse(raw.replace(/^\uFEFF/,'')):null):raw;
  const g=j?.general||{}, alt=j?.alternate||{};
  const origin=icao(j?.origin?.icao_code),dest=icao(j?.destination?.icao_code);
  const c=callsign(j?.atc?.callsign)||callsign(scalar(g.icao_airline)+scalar(g.flight_number));
  const generatedAt=timestamp(j?.params?.time_generated);
  if(!origin||!dest||origin===dest||!c||!fresh(generatedAt,now,OFP_MAX_AGE))throw Error('OFP incomplet, non daté ou âgé de plus de 12 h. Génère le vol actuel dans SimBrief.');
  const ac=aircraft(j?.aircraft?.icaocode);
  if(!ac)throw Error('Type avion manquant dans le plan SimBrief.');
  const initial=numeric(g.initial_altitude,1000,60000);
  return Object.freeze({callsign:c,origin,dest,generatedAt,aircraft:ac,alternate:icao(alt.icao_code),
    departureRunway:runway(j.origin.plan_rwy),arrivalRunway:runway(j.destination.plan_rwy),
    cruiseFt:initial!==null&&Number.isInteger(initial)?initial:null});
}
function spokeCode(v){return v.split('').join(' ')}
function briefing(p){
  if(!p)return null;
  const parts=['Vol '+p.callsign+' : '+p.origin+' → '+p.dest,'Avion prévu '+p.aircraft,
    p.departureRunway?'Piste départ prévue '+p.departureRunway:null,p.arrivalRunway?'Piste arrivée prévue '+p.arrivalRunway:null,
    p.cruiseFt?'Altitude initiale de croisière prévue '+p.cruiseFt+' ft':null,p.alternate?'Dégagement '+p.alternate:null].filter(Boolean);
  // Each local utterance is short enough for the existing 15-second
  // Kokoro freshness budget. No change to its worker, engine or callouts.
  const chunks=[
    'SimBrief flight '+spokeCode(p.callsign)+'.',
    spokeCode(p.origin)+' to '+spokeCode(p.dest)+'.',
    'Planned aircraft '+spokeCode(p.aircraft)+'.',
    p.departureRunway?'Departure runway '+spokeCode(p.departureRunway)+'.':null,
    p.arrivalRunway?'Arrival runway '+spokeCode(p.arrivalRunway)+'.':null,
    p.cruiseFt?'Initial cruise '+p.cruiseFt+' feet.':null,
    p.alternate?'Alternate '+spokeCode(p.alternate)+'.':null,
    'Planning data only, check ATC.'
  ].filter(Boolean);
  return {fr:parts.join(' · ')+'. Données de planification uniquement ; à vérifier avec les instruments et l’ATC.',en:chunks.join(' '),chunks};
}
function pilotParam(input){
  const v=clean(input);
  if(!v||v.length>80||/[\u0000-\u001f\u007f]/.test(v))throw Error('Indique ton alias ou identifiant SimBrief.');
  if(/^\d+$/.test(v)&&!/^\d{1,7}$/.test(v))throw Error('Identifiant pilote SimBrief invalide.');
  return [/^\d{1,7}$/.test(v)?'userid':'username',v];
}
// One explicit import only; the aliases are not persisted, returned or logged.
async function fetchOFP(input,fetchFn=globalThis.fetch,now=Date.now){
  const [param,v]=pilotParam(input);
  const url=new URL('https://www.simbrief.com/api/xml.fetcher.php');
  url.searchParams.set(param,v);url.searchParams.set('client','LAT-Copilote-0.6');url.searchParams.set('json','v2');
  const response=await fetchFn(url,{redirect:'error',signal:AbortSignal.timeout(10000),headers:{Accept:'application/json'}});
  if(!response.ok)throw Error('SimBrief ne répond pas ou aucun OFP n’est disponible.');
  if(Number(response.headers?.get('content-length'))>MAX_BYTES)throw Error('Fichier SimBrief trop volumineux.');
  const chunks=[];let total=0;
  // Limit streamed bytes even for compressed/missing content-length responses.
  for await (const chunk of response.body){total+=chunk.byteLength;if(total>MAX_BYTES)throw Error('Fichier SimBrief trop volumineux.');chunks.push(Buffer.from(chunk));}
  return parseOFP(Buffer.concat(chunks).toString('utf8'),now());
}
function atcIdentity(st,now=Date.now()){
  const p=st?.plan, snap=st?.snapshot;
  if(st?.app!=='ATC'||snap?.telemetryFresh!==true||!fresh(snap.observedAt,now,LIVE_MAX_AGE)||
    !Number.isSafeInteger(snap.rotation)||snap.rotation<0||!p||!callsign(p.callsign)||!icao(p.origin)||!icao(p.dest)||!fresh(p.generatedAt,now,OFP_MAX_AGE))return null;
  return {callsign:callsign(p.callsign),origin:icao(p.origin),dest:icao(p.dest),generatedAt:p.generatedAt,rotation:snap.rotation};
}
function sessionIdentity(s,mode,now){
  if(!s||s.paused||!fresh(s.t,now,FRAME_MAX_AGE)||!fresh(s.titleAt,now,FRAME_MAX_AGE)||!Number.isSafeInteger(s.epoch)||!clean(s.title))return null;
  if(!['fenix','a350-confirmed','pmdg-readonly','ifly-readonly'].includes(mode))return null;
  if(mode==='pmdg-readonly'&&!identifyPMDG(s.title,s.titleAt,now))return null;
  if(mode==='ifly-readonly'&&!identifyIFly(s.title,s.titleAt,now))return null;
  return {key:mode+':'+s.epoch+':'+s.title,mode};
}
function matchesType(p,mode){return mode==='ifly-readonly'?p.aircraft==='B38M':mode==='pmdg-readonly'?p.aircraft==='B77W':mode==='a350-confirmed'?p.aircraft==='A359':mode==='fenix'?['A319','A320','A321'].includes(p.aircraft):false}
function clearance(st,id){
  const a=st?.runwayAssignment;
  if(!a||a.arrivalUnavailable||a.departureUnavailable||st.expect||!id)return null;
  const rows=[a.dep,a.arr].filter(Boolean);
  if(!rows.length||rows.some(r=>keyOf(r)!==keyOf(id)))return null;
  if(a.dep&&(!runway(a.dep.rwy)||runway(a.dep.rwy)!==runway(st.depRwy)))return null;
  if(a.arr&&(!runway(a.arr.rwy)||runway(a.arr.rwy)!==runway(st.arrRwy)||!['expected','approach','landing'].includes(a.arr.status)))return null;
  if(['climb','departure'].includes(st.phase)){
    const c=st.initialClearanceAudio;
    if(!a.dep||typeof c?.id!=='string'||!c.id||c?.status!=='complete'||!['audio','text'].includes(c.mode)||!fresh(c.at,st.snapshot.observedAt,30*60*1000)||c.clearedFt!==st.clearedFt||finite(st.clearedFt,1000,60000)===null)return null;
    return {kind:'climb',key:'climb:'+c.id+':'+c.clearedFt};
  }
  if(st.phase==='descent'){
    const c=st.descentClearance;
    // Indicated altitude cannot be compared to pressure flight levels. Do not
    // diagnose a descent at discretion, an approach, or a stale assignment.
    if(!a.arr||a.arr.status!=='expected'||!c||c.mode!=='immediate'||c.ft!==st.clearedFt||st.clearedLevel!==null||
      !fresh(c.at,st.snapshot.observedAt,30*60*1000)||finite(c.ft,1000,10000)===null||
      finite(st.arrQnh,850,1100)===null)return null;
    return {kind:'descent',key:'descent:'+c.at+':'+c.ft,ft:c.ft};
  }
  return null;
}
class Assist{
  constructor(now=Date.now){this.now=now;this.plan=null;this.atc=null;this.frame=null;this.mode='unknown';this.binding=null;this.holds={};this.notices=[];this.seen=new Set();this.spoken=new Set();this.flightObservation=null;this.controllerAllowed=false;}
  resetBinding(){this.binding=null;this.holds={};this.notices=[];this.seen.clear();}
  controller(allowed){this.controllerAllowed=allowed===true;if(!this.controllerAllowed)this.resetBinding();}
  load(p){if(keyOf(p)!==keyOf(this.plan))this.resetBinding();this.plan=p;}
  clear(){this.plan=null;this.resetBinding();}
  validPlan(){return this.plan&&fresh(this.plan.generatedAt,this.now(),OFP_MAX_AGE)?this.plan:null}
  candidate(){
    const now=this.now(),p=this.validPlan(),id=atcIdentity(this.atc,now),session=sessionIdentity(this.frame,this.mode,now);
    if(!this.controllerAllowed||!p||!id||keyOf(p)!==keyOf(id)||!session||!matchesType(p,session.mode))return null;
    return {key:keyOf(p)+'|'+id.rotation+'|'+session.key,id,session};
  }
  arm(){const c=this.candidate();if(!c)return false;this.resetBinding();this.binding=c.key;return true;}
  disarm(){this.resetBinding();}
  observeATC(st){this.atc=st||null;return this.update();}
  observe(s,mode){if(this.frame&&(!s||this.frame.epoch!==s.epoch||this.frame.title!==s.title||this.mode!==mode)){this.resetBinding();this.flightObservation=null;}this.frame=s||null;this.mode=mode||'unknown';return this.update();}
  update(){
    const c=this.candidate(),f=this.frame;
    if(!this.binding)return;
    if(!c||this.binding!==c.key){this.resetBinding();return;}
    const permission=clearance(this.atc,c.id);
    // New or unavailable clearance clears visual findings; no reminders from
    // a previous instruction. One occurrence per code per clearance.
    this.notices=this.notices.filter(n=>permission&&n.clearance===permission.key);
    if(!permission){this.holds={};return;}
    let condition=null;
    if(f.onGround===false&&permission.kind==='climb'&&finite(f.agl,2500,60000)!==null&&finite(f.vs,500,12000)!==null&&finite(f.gearPos,.8,1)!==null)
      condition={code:'gear',text:'Train central indiqué sorti en montée. Vérifie la configuration sur tes instruments ; une extension peut être volontaire.'};
    if(f.onGround===false&&permission.kind==='descent'&&finite(f.alt,-1500,60000)!==null&&f.alt<permission.ft-700&&finite(f.vs,-12000,-100)!==null&&finite(f.agl,500,60000)!==null)
      condition={code:'altitude',text:'Altitude indiquée '+Math.round(f.alt)+' ft sous l’altitude ATC '+permission.ft+' ft. Vérifie calage altimétrique (non vérifié) et clairance ; aucun ordre.'};
    const k=condition?permission.key+':'+condition.code:null;
    this.notices=this.notices.filter(n=>n.key===k);
    if(!k){this.holds={};return;}
    const h=this.holds[k]||{first:f.t,last:null,count:0};
    if(h.last!==f.t){if(h.last!==null&&(f.t<h.last||f.t-h.last>FRAME_MAX_AGE)){h.first=f.t;h.count=0;}h.last=f.t;h.count++;}
    this.holds={[k]:h};
    if(h.count>=3&&f.t-h.first>=4000&&!this.seen.has(k)){
      this.seen.add(k);this.notices=[{key:k,clearance:permission.key,text:condition.text}];
    }
  }
  view(){
    this.update();
    const p=this.validPlan(),c=this.candidate();
    return {plan:p,briefing:p?briefing(p):null,voiceEligible:this.canSpeak(),stale:!!this.plan&&!p,eligible:!!c,active:!!this.binding,
      clearanceAvailable:!!this.binding&&!!c&&!!clearance(this.atc,c.id),notices:this.notices.map(n=>n.text),
      pmdg:this.mode==='pmdg-readonly'?pmdgView(this.frame,this.now()):null,
      fms:this.mode==='a350-confirmed'&&sessionIdentity(this.frame,this.mode,this.now())?this.flightObservation:null,
      fmsAvailable:this.mode==='a350-confirmed'&&!!sessionIdentity(this.frame,this.mode,this.now())&&parked(this.frame)};
  }
  markSpoken(){const p=this.validPlan();if(!p||this.spoken.has(keyOf(p)))return false;this.spoken.add(keyOf(p));return true;}
  canSpeak(){const p=this.validPlan();return !!p&&!this.spoken.has(keyOf(p))}
  recordFms(value){
    const f=this.frame,now=this.now();
    if(this.mode!=='a350-confirmed'||!sessionIdentity(f,this.mode,now)||!parked(f))return false;
    if(!['visible','unavailable'].includes(value?.state))return false;
    const distance=value.state==='visible'&&value.distance!==''?numeric(value.distance,0,10000):null;
    if(value.state==='visible'&&value.distance!==''&&distance===null)return false;
    this.flightObservation={source:'pilot-manual',state:value.state,distanceNm:distance,at:now,automaticRead:false};
    return true;
  }
}
function parked(f){return !!f&&f.onGround===true&&f.parkBrake===true&&[false,0].includes(f.eng1)&&[false,0].includes(f.eng2)&&finite(f.gs,0,1)!==null&&finite(f.ias,0,3)!==null&&finite(f.agl,-5,15)!==null}
module.exports={Assist,parseOFP,fetchOFP,briefing,keyOf,identifyPMDG,is777Title,pmdgView,atcIdentity,clearance,parked,sessionIdentity,matchesType,MAX_BYTES};
