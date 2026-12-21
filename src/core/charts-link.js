'use strict';
// LAT Charts v0.4.x export is a route reference, not an FMS/ATC clearance.
// No network or simulator writes. Keep only the selected runway/procedure labels.
const fs = require('node:fs/promises');
const path = require('node:path');
const TTL_MS = 4000;
const MAX_AGE_MS = 12 * 60 * 60 * 1000;
const MAX_BYTES = 2 * 1024 * 1024;
const airport = v => typeof v === 'string' && /^[A-Z0-9]{4}$/.test(v.toUpperCase()) ? v.toUpperCase() : null;
const runway = v => {
  if(typeof v !== 'string') return null;
  const r=v.trim().toUpperCase().replace(/^RW(?:Y)?\s*/,'').replace(/^(\d)(?=[LRC]?$)/,'0$1');
  return /^(?:0[1-9]|[12]\d|3[0-6])[LRC]?$/.test(r)?r:null;
};
const label = v => typeof v==='string' && v.trim().length>0 && v.trim().length<=100 && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : null;
const code = v => typeof v==='string' && /^[A-Z0-9]{2,12}$/.test(v.trim().toUpperCase()) ? v.trim().toUpperCase() : null;
const callsign = v => typeof v==='string' && /^[A-Z0-9][A-Z0-9-]{1,14}$/.test(v.trim().toUpperCase()) ? v.trim().toUpperCase() : null;
const integerTime = v => Number.isSafeInteger(v) && v>0;
const fresh = (at, now) => Number.isFinite(at) && now>=at && now-at<=TTL_MS;
const fail = msg => {throw new Error(msg);};

function parsePlan(raw) {
  if (typeof raw!=='string' || Buffer.byteLength(raw,'utf8')>MAX_BYTES) fail('Fichier JSON trop volumineux (2 Mo maximum).');
  let data;
  try { data=JSON.parse(raw.replace(/^\uFEFF/,'')); } catch { fail('Fichier JSON illisible.'); }
  if(!data || typeof data!=='object' || Array.isArray(data) || typeof data.latChartsVersion!=='string' ||
    !/^0\.4\.\d{1,3}$/.test(data.latChartsVersion)) fail('Export LAT Charts 0.4.x requis.');
  if(!Array.isArray(data.route)||data.route.length<2||data.route.length>2500||
    data.route.some(p=>!p||!label(p.id)||!Number.isFinite(p.lat)||Math.abs(p.lat)>90||!Number.isFinite(p.lon)||Math.abs(p.lon)>180))
    fail('Route LAT Charts invalide.');
  const origin=airport(data.route[0].id),dest=airport(data.route[data.route.length-1].id);
  if(!origin||!dest||origin===dest)fail('Départ et arrivée ICAO distincts requis.');
  if(!Array.isArray(data.selectedProcedures)||data.selectedProcedures.length>3)fail('Procédures LAT Charts invalides.');
  const procedures={};
  for(const p of data.selectedProcedures){
    if(!p||!['SID','STAR','IAC'].includes(p.kind)||Object.hasOwn(procedures,p.kind))fail('Procédure LAT Charts inconnue ou dupliquée.');
    const icao=airport(p.icao), rwy=runway(p.runway),name=label(p.name);
    if(!icao||icao!==(p.kind==='SID'?origin:dest)||!rwy||!name)fail('Procédure LAT Charts hors trajet ou piste invalide.');
    if(p.transition!=null && p.transition!=='' && !label(p.transition))fail('Transition LAT Charts invalide.');
    procedures[p.kind]={kind:p.kind,icao,rwy,name,transition:label(p.transition),source:label(p.source)};
  }
  // LAT Charts current export does not contain callsign or generatedAt. Ignore any
  // extra keys: equality of endpoints does not prove OFP identity (nor clearance).
  return {version:data.latChartsVersion,origin,dest,procedures};
}
async function readPlanFile(file){
  if(typeof file!=='string'||path.extname(file).toLowerCase()!=='.json')fail('Choisis un export JSON LAT Charts.');
  const handle=await fs.open(file,'r');
  try{
    const stat=await handle.stat();
    if(!stat.isFile()||stat.size<2||stat.size>MAX_BYTES)fail('Fichier JSON invalide ou trop volumineux.');
    const buffer=Buffer.alloc(stat.size+1);let n=0;
    while(n<buffer.length){
      const r=await handle.read(buffer,n,buffer.length-n,n);
      if(!r.bytesRead)break;n+=r.bytesRead;
    }
    const after=await handle.stat();
    if(n!==stat.size||after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)fail('Le fichier a changé pendant sa lecture.');
    return {plan:parsePlan(buffer.subarray(0,n).toString('utf8')),modifiedAt:stat.mtimeMs};
  }finally{await handle.close()}
}

function atcIdentity(st) {
  if(st?.app!=='ATC')return null;
  const p=st.plan;
  const out={callsign:callsign(p?.callsign),origin:airport(p?.origin),dest:airport(p?.dest),generatedAt:null};
  return out.callsign&&out.origin&&out.dest&&out.origin!==out.dest?out:null;
}
function sameRoute(a,b){return !!a&&!!b&&a.origin===b.origin&&a.dest===b.dest}
function sameBase(a,b){return sameRoute(a,b)&&a.callsign===b.callsign}
function assignmentState(st,id){
  const a=st.runwayAssignment;
  if(!a || typeof a!=='object'||Array.isArray(a))return {valid:false};
  const rows=[a.dep,a.arr,a.arrivalUnavailable].filter(v=>v!=null);
  if(!rows.length)return {valid:true,dep:null,arr:null,arrivalUnavailable:null,generatedAt:null};
  if(a.arr&&a.arrivalUnavailable)return {valid:false};
  let generated;
  for(const r of rows){
    if(!r||!sameBase(id,{callsign:callsign(r.callsign),origin:airport(r.origin),dest:airport(r.dest)})||
      !runway(r.rwy)||!Object.hasOwn(r,'generatedAt')||(r.generatedAt!==null&&!integerTime(r.generatedAt)))return {valid:false};
    if(generated!==undefined&&generated!==r.generatedAt)return {valid:false};
    generated=r.generatedAt;
  }
  if(a.dep && runway(st.depRwy)!==runway(a.dep.rwy))return {valid:false};
  if(a.arr && (!['expected','approach','landing'].includes(a.arr.status)||runway(st.arrRwy)!==runway(a.arr.rwy)))return {valid:false};
  if(a.arrivalUnavailable&&st.arrRwy!=null)return {valid:false};
  return {valid:true,generatedAt:generated??null,
    dep:a.dep?{rwy:runway(a.dep.rwy),procedure:code(a.dep.sid),status:'cleared'}:null,
    arr:a.arr?{rwy:runway(a.arr.rwy),procedure:code(a.arr.star),status:a.arr.status}:null,
    arrivalUnavailable:a.arrivalUnavailable?{rwy:runway(a.arrivalUnavailable.rwy)}:null};
}
const statuses={cleared:'Clairance départ',expected:'Arrivée attendue',approach:'Approche autorisée',landing:'Atterrissage autorisé'};
function comparison(p,a,unavailable=false){
  if(!p)return null;
  const row={...p,atcRwy:a?.rwy??null,atcName:p.kind==='IAC'?null:a?.procedure??null,atcStatus:statuses[a?.status]??null,level:'unknown',detail:''};
  if(unavailable){row.level='mismatch';row.detail='Piste arrivée ATC indisponible : vérifie la nouvelle clairance.';return row}
  if(!a){row.detail='Pas d’affectation ATC confirmée pour ce rôle.';return row}
  if(p.rwy!==a.rwy){row.level='mismatch';row.detail='Pistes différentes : suivre uniquement l’ATC.';return row}
  if(p.kind==='IAC'){row.level='partial';row.detail='Piste concordante ; type/nom de l’approche non exposé par ATC.';return row}
  if(!code(p.name)||!a.procedure){row.level='partial';row.detail='Piste concordante ; procédure non comparable.';return row}
  if(code(p.name)!==a.procedure){row.level='mismatch';row.detail='Procédures différentes : suivre uniquement l’ATC.';return row}
  row.level='match';row.detail=p.kind==='STAR'?'Piste et STAR associée concordantes ; la STAR n’est pas une clairance séparée.':'Piste et SID concordantes ; vérifier le collationnement.';
  return row;
}
class ChartsLink{
  constructor({now=Date.now}={}){this.now=now;this.clear();this.atc=null;this.atcAt=0}
  clear(){this.plan=null;this.importedAt=null;this.modifiedAt=null;this.bound=null;this.invalidReason=null}
  invalidate(reason='Vol réinitialisé : réimporte le plan LAT Charts.'){if(this.plan)this.invalidReason=reason;this.atc=null;this.atcAt=0}
  updateATC(st,at=this.now()){
    // A disconnected or expired stream cannot match anything. Retain the binding,
    // so a reconnection to a different flight cannot silently reuse the plan.
    this.atc=st||null;this.atcAt=st?at:0;
    const id=atcIdentity(st), a=id&&assignmentState(st,id);
    if(this.plan&&this.bound&&fresh(at,this.now())){
      if(st?.app==='ATC'&&!id&&st.phase==='noplan')this.invalidReason='ATC : plan de vol retiré. Réimporte pour le nouveau vol.';
      if(id&&(!sameBase(this.bound,id)||(a?.valid&&a.generatedAt!==null&&this.bound.generatedAt!==null&&this.bound.generatedAt!==a.generatedAt)))
        this.invalidReason='Nouveau plan ATC détecté. Réimporte le plan LAT Charts de la rotation en cours.';
    }
    this.bindIfPossible();
  }
  bindIfPossible(){
    if(!this.plan||this.invalidReason||!fresh(this.atcAt,this.now()))return;
    const id=atcIdentity(this.atc),a=id&&assignmentState(this.atc,id);
    if(!sameRoute(this.plan,id)||!a?.valid||(!a.dep&&!a.arr&&!a.arrivalUnavailable))return;
    if(!this.bound)this.bound={...id,generatedAt:a.generatedAt};
    else if(this.bound.generatedAt===null&&a.generatedAt!==null&&sameBase(this.bound,id))this.bound.generatedAt=a.generatedAt;
  }
  load(plan,modifiedAt=null){
    this.plan=plan;this.importedAt=this.now();this.modifiedAt=Number.isFinite(modifiedAt)?modifiedAt:null;
    this.bound=null;this.invalidReason=null;this.bindIfPossible();return this.view();
  }
  async importFile(file){
    const {plan,modifiedAt}=await readPlanFile(file);
    return this.load(plan,modifiedAt);
  }
  view(now=this.now()){
    if(!this.plan)return {status:'empty',message:'Importe un plan JSON depuis LAT Charts.',plan:null,rows:[]};
    const p=this.plan,id=atcIdentity(this.atc);
    const rows=()=>Object.values(p.procedures).map(q=>comparison(q,null));
    const base={plan:p,importedAt:this.importedAt,modifiedAt:this.modifiedAt,atcCallsign:id?.callsign??null,rows:rows()};
    const result=(status,message,extra={})=>({...base,status,message,...extra});
    if(this.invalidReason)return result('stale',this.invalidReason);
    if(now<this.importedAt||now-this.importedAt>MAX_AGE_MS||(this.modifiedAt!==null&&now-this.modifiedAt>MAX_AGE_MS))
      return result('stale','Plan importé ou fichier de plus de 12 h : réexporte et réimporte le plan.');
    if(this.modifiedAt!==null&&this.modifiedAt>now+5*60*1000)
      return result('stale','Date du fichier incohérente : vérifie l’horloge et réexporte le plan.');
    if(!fresh(this.atcAt,now)||!id)return result('waiting','ATC LAT non relié ou état périmé. Aucun rapprochement actif.');
    if(!sameRoute(p,id))return result('mismatch','Trajet LAT Charts différent du plan ATC actuel. Aucun rapprochement actif.');
    const a=assignmentState(this.atc,id);
    if(!a.valid)return result('waiting','Affectation ATC incohérente ou illisible. Aucun rapprochement actif.');
    if(!this.bound||!sameBase(this.bound,id))return result('waiting','Même trajet, en attente des affectations de piste ATC.');
    const checks=Object.values(p.procedures).map(q=>comparison(q,q.kind==='SID'?a.dep:a.arr,q.kind!=='SID'&&!!a.arrivalUnavailable));
    const mismatch=checks.some(x=>x.level==='mismatch');
    const incomplete=!checks.length||checks.some(x=>x.level==='unknown'||x.level==='partial');
    const status=mismatch?'mismatch':incomplete?'partial':'match';
    return result(status,mismatch?'Écart avec ATC LAT : suivre la clairance ATC, vérifier le plan.':incomplete?
      'Même trajet ; comparaison partielle avec les affectations ATC.':
      'Même trajet ; pistes et procédures comparables concordantes.',{rows:checks});
  }
}
module.exports={ChartsLink,parsePlan,readPlanFile,atcIdentity,assignmentState,TTL_MS,MAX_AGE_MS,MAX_BYTES};
