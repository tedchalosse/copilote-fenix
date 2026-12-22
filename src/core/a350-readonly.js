'use strict';
// Observational adapter for MSFS 2024 only. No dependency on aircraft
// control classes, proprietary L: vars, FMS, commands or Fenix profiles.
const PROFILE=require('../profiles/inibuilds-a350-900-v2.json');
const TITLE_AGE=6500, SAMPLE_AGE=1500, FRAME_GAP=1500, HOLD_MS=500, HOLD_FRAMES=3;
const PHASE_LABELS=Object.freeze({
  UNKNOWN:'Phase inconnue',
  PARKED:'Au sol, arrêté',
  GROUND_STOPPED:'Arrêt au sol',
  TAXI_OUT:'Roulage au sol (départ possible)',
  TAXI_IN:'Roulage après contact sol observé',
  GROUND_FAST:'Roulage rapide (intention inconnue)',
  CLIMB:'Montée observée',
  LEVEL:'Vol en palier observé',
  DESCENT:'Descente observée',
  APPROACH_POSSIBLE:'Descente près du sol (approche possible)',
  LANDING_ROLL:'Contact sol puis roulage observés',
});
function normalizeTitle(title) {
  if(typeof title!=='string')return '';
  return title.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g,'').trim().toLowerCase().replace(/[-_–—\s]+/g,' ').slice(0,256);
}
const fresh=(t,now,max)=>Number.isFinite(t)&&Number.isFinite(now)&&t>0&&now>=t&&now-t<=max;
function identifyA350(title,{manualConfirmedTitle='',titleAt,now=Date.now()}={}) {
  const clean=normalizeTitle(title);
  const base={title:clean,recognized:false,confirmed:false,versionEvidence:null,profileId:PROFILE.id,mode:'read-only'};
  if(!clean)return {...base,status:'unsupported',reason:'Titre de l’avion indisponible.'};
  if(!fresh(titleAt,now,TITLE_AGE))return {...base,status:'stale',reason:'Identité avion périmée ou non datée.'};
  const vendor=/\b(?:inibuilds|ini builds)\b/.test(clean);
  const model=/\b(?:a350\s*900|a359)\b/.test(clean);
  const conflicting=/\b(?:a350\s*1000|a35k|350\s*1000|a350\s*1041|ulr|fenix|fnx|a318|a319|a320|a321|a330|a380)\b/.test(clean);
  if(!model||conflicting)return {...base,status:'unsupported',reason:'Titre non reconnu comme A350-900 ou variante ambiguë.'};
  const recognized={...base,recognized:true,vendorInTitle:vendor};
  // Product version must appear next to its model designation (or Airliner
  // name), not elsewhere in an airline/livery suffix.
  const product=/\b(?:a350\s*900|a359|a350\s+airliner)(?:\s+airliner)?\s+v(?:ersion\s*)?([12])\b/;
  const versions=[...clean.matchAll(new RegExp(product.source,'g'))].map(m=>m[1]);
  if(versions.includes('1'))return {...recognized,status:'unsupported',reason:'Titre indiquant V1 ; variante V2 non confirmée.'};
  if(vendor&&versions.includes('2'))return {...recognized,status:'confirmed-v2',confirmed:true,versionEvidence:'titre-produit',reason:'V2 indiqué par le titre du produit ; version installée non vérifiée par iniManager.'};
  if(normalizeTitle(manualConfirmedTitle)===clean && clean) return {...recognized,status:'confirmed-v2',confirmed:true,versionEvidence:'confirmation-utilisateur',reason:'Version V2 confirmée manuellement pour ce titre actuel.'};
  return {...recognized,status:'candidate',reason:vendor?'A350-900 iniBuilds reconnu ; version V2 non indiquée. Confirmation manuelle nécessaire.':'Titre A350-900 détecté ; confirme toi-même iniBuilds et la version V2 dans iniManager.'};
}
const num=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max?v:null;
const bool=v=>v===true||v===1?true:v===false||v===0?false:null;
function cleanTelemetry(s) {
  const v=s||{};
  return {
    t:typeof v.t==='number'&&Number.isFinite(v.t)?v.t:null,
    ias:num(v.ias,0,500),gs:num(v.gs,0,850),alt:num(v.alt,-1500,55000),
    agl:num(v.agl,-30,60000),vs:num(v.vs,-12000,12000),
    onGround:bool(v.onGround),eng1:bool(v.eng1),eng2:bool(v.eng2),
    parkBrake:bool(v.parkBrake),gearPos:num(v.gearPos,0,1),
  };
}
const enough=v=>v.ias!==null&&v.gs!==null&&v.alt!==null&&v.agl!==null&&v.vs!==null&&v.onGround!==null&&
  !(v.onGround&&v.agl>150);
function jump(a,b) {
  if(!a||!b)return false;
  return Math.abs(a.ias-b.ias)>80||Math.abs(a.gs-b.gs)>120||Math.abs(a.alt-b.alt)>1500||
    Math.abs(a.agl-b.agl)>1000;
}
function classify(v,landed,hadDepartureGround) {
  if(v.onGround) {
    if(v.gs<=3){
      return v.parkBrake===true&&v.eng1===false&&v.eng2===false?'PARKED':'GROUND_STOPPED';
    }
    if(v.gs>=45||v.ias>=60)return landed?'LANDING_ROLL':'GROUND_FAST';
    return landed?'TAXI_IN':'TAXI_OUT';
  }
  if(v.agl<25)return 'UNKNOWN';
  if(v.vs>=300)return 'CLIMB';
  if(v.vs<=-300)return v.agl<=1500?'APPROACH_POSSIBLE':'DESCENT';
  if(Math.abs(v.vs)<=250)return 'LEVEL';
  return 'UNKNOWN';
}
function observation(id,label,known,detail) {
  return {id,label,status:known?'observed':'unknown',detail:known?detail:'Valeur générique non fiable ou indisponible.'};
}
function manual(id,label,detail) { return {id,label,status:'manual',detail}; }
function checklist(v,phase,confirmed) {
  // Indications only; no automatic check-off, no aircraft checklist claims.
  const r=[
    observation('eng1','Moteur 1 : indication de combustion',v.eng1!==null,v.eng1?'Combustion indiquée active':'Combustion indiquée inactive'),
    observation('eng2','Moteur 2 : indication de combustion',v.eng2!==null,v.eng2?'Combustion indiquée active':'Combustion indiquée inactive'),
    observation('parking-brake','Frein de parc : indication SimConnect',v.parkBrake!==null,v.parkBrake?'Indiqué serré':'Indiqué desserré'),
    observation('center-gear','Train central : extension indiquée',v.gearPos!==null,v.gearPos===null?'':Math.round(v.gearPos*100)+' % ; état des autres trains et verrouillage non vérifiés'),
  ];
  if(!confirmed) return r.concat(manual('identity','Confirmer la variante V2','Vérifie la version dans iniManager pour cet avion.'));
  if(['PARKED','GROUND_STOPPED','TAXI_OUT'].includes(phase))r.push(manual('ground-check','Vérification manuelle avant départ','Utiliser les checklists et performances de l’A350 ; freins, configuration, systèmes et vitesses restent à vérifier.'));
  if(phase==='GROUND_FAST')r.push(manual('rapid-roll','Surveiller les indications cockpit','Aucune vitesse de décision, de rotation ou de sécurité n’est déterminée ici.'));
  if(['CLIMB','LEVEL'].includes(phase))r.push(manual('flight-check','Vérification manuelle en vol','Train, volets, configuration, trajectoire et modes FMS/FCU à contrôler sur les instruments de l’avion.'));
  if(['DESCENT','APPROACH_POSSIBLE'].includes(phase))r.push(manual('arrival-check','Vérifier la préparation d’arrivée','Approche, configuration, vitesses et minima à confirmer avec les procédures et les instruments de l’A350.'));
  if(['LANDING_ROLL','TAXI_IN'].includes(phase))r.push(manual('after-landing','Vérification manuelle après atterrissage','Utiliser la procédure de l’avion ; aucune action du copilote sur les systèmes.'));
  return r;
}
const call=(code,fr,en,at,kind='info')=>({code,message:fr,fr,en,kind,at});
class A350ReadOnly {
  constructor(){this.reset();}
  reset(){
    this.title='';this.last=null;this.phase='UNKNOWN';this.hold=null;
    this.hadGround=false;this.hadDepartureGround=false;this.airborne=false;this.landed=false;
    this.eventsSeen=new Set();this.speedHold=null;this.groundReference=null;this.airReference=null;
    this.versionEvidence=null;
  }
  _loseEvidence() {
    this.last=null;this.phase='UNKNOWN';this.hold=null;this.speedHold=null;
    this.hadGround=false;this.hadDepartureGround=false;this.airborne=false;this.landed=false;
    this.groundReference=null;this.airReference=null;
  }
  _result(identity,telemetry,events=[],reason='') {
    return {
      identity,profileId:PROFILE.id,phase:this.phase,phaseLabel:PHASE_LABELS[this.phase],
      telemetry,events,checklist:checklist(telemetry,this.phase,identity.confirmed),
      diagnostic:{mode:'read-only',reason:reason||identity.reason,identityStatus:identity.status,versionEvidence:identity.versionEvidence,
        phase:this.phase,phaseLabel:PHASE_LABELS[this.phase],fresh:!reason&&identity.confirmed,vendorInTitle:identity.vendorInTitle===true,
        genericTelemetry:Object.fromEntries(Object.entries(telemetry).filter(([k])=>k!=='t')),
        writesEnabled:false,lvarEnabled:false,fmsEnabled:false,performanceEnabled:false},
    };
  }
  _once(events,code,fr,en,t,kind='info'){
    if(this.eventsSeen.has(code))return;
    this.eventsSeen.add(code);events.push(call(code,fr,en,t,kind));
  }
  update(state,{now=Date.now(),manualConfirmedTitle='',connected=true,paused=false}={}) {
    const s=state||{};
    const identity=identifyA350(s.title,{manualConfirmedTitle,titleAt:s.titleAt,now});
    const v=cleanTelemetry(s);
    // Title/version transitions invalidate all prior session evidence. A
    // disconnect/stale sample suppresses all phase transitions and callouts.
    if(identity.title!==this.title||identity.versionEvidence!==this.versionEvidence){this.reset();this.title=identity.title;this.versionEvidence=identity.versionEvidence;}
    if(!connected||paused||s.paused===true||!identity.confirmed||!fresh(v.t,now,SAMPLE_AGE)||!enough(v)){
      this._loseEvidence();
      const reason=!connected?'SimConnect déconnecté.':paused||s.paused===true?'Surveillance en pause.':!identity.confirmed?identity.reason:!fresh(v.t,now,SAMPLE_AGE)?'Télémétrie périmée.':'Télémétrie incomplète ou incohérente.';
      // A stale frame must not present old values as observations.
      const display=connected&&!paused&&!s.paused&&fresh(v.t,now,SAMPLE_AGE)&&identity.recognized?v:cleanTelemetry(null);
      return this._result(identity,display,[],reason);
    }
    const p=this.last;
    if(p&&v.t===p.t)return this._result(identity,v,[]);
    if(p&&(v.t<p.t||v.t-p.t>FRAME_GAP||jump(p,v))){this._loseEvidence();return this._result(identity,v,[],'Discontinuité des données ; observation à reprendre.');}
    this.last=v;
    if(v.onGround){
      this.groundReference=v;
      // Do not infer departure from a flight loaded while fast/moving.
      if(v.gs<35&&v.ias<60&&!this.airborne&&this.hadGround)this.hadDepartureGround=true;
    }else if(!this.airReference)this.airReference=v;
    const target=classify(v,this.landed,this.hadDepartureGround);
    if(target==='UNKNOWN'){
      this.hold=null;return this._result(identity,v,[],'Mouvement ou phase encore indéterminé.');
    }
    if(this.hold?.phase===target){this.hold.count++;}
    else this.hold={phase:target,first:v.t,count:1,firstAgl:v.agl};
    const stable=this.hold.count>=HOLD_FRAMES&&v.t-this.hold.first>=HOLD_MS;
    const ev=[];
    if(stable){
      const previous=this.phase;
      this.phase=target;
      if(v.onGround){
        const validLanding=this.airborne&&['DESCENT','APPROACH_POSSIBLE','LANDING_ROLL','TAXI_IN','GROUND_STOPPED','PARKED'].includes(previous)&&v.agl<=50;
        if(!this.landed&&validLanding){
          this.landed=true;this.phase=v.gs>=45||v.ias>=60?'LANDING_ROLL':v.gs>3?'TAXI_IN':target;
          this._once(ev,'contact-sol','Contact sol observé par SimConnect.','Ground contact observed.',v.t);
        }
        if(!this.airborne)this.hadGround=true;
        this.airReference=null;
        if(target==='PARKED'&&this.landed&&this.airborne){
          this._once(ev,'parking','Avion arrêté, frein de parc serré et combustion inactive indiqués.','Aircraft stopped. Parking brake and engine indications checked.',v.t);
          // The next observed ground departure starts a new flight cycle.
          this.eventsSeen.clear();this.airborne=false;this.landed=false;this.hadDepartureGround=false;this.hadGround=true;
        }
      } else {
        const observedDeparture=this.hadGround&&this.hadDepartureGround&&this.groundReference&&this.airReference&&
          v.t-this.airReference.t<=15000&&v.agl>=30&&v.agl<=1500&&v.vs>=300&&v.agl-this.hold.firstAgl>=5;
        // If a valid climb was first recognized without a sufficient AGL change,
        // wait for actual subsequent movement, but only on the observed departure.
        if(target==='CLIMB'&&observedDeparture)this._once(ev,'montee-positive','Montée positive observée.','Positive climb',v.t);
        this.airborne=true;
      }
    }
    if(v.onGround&&this.hadDepartureGround&&!this.airborne&&v.ias>=100&&v.gs>=45){
      if(this.speedHold)this.speedHold.count++;else this.speedHold={first:v.t,count:1};
      if(this.speedHold.count>=HOLD_FRAMES&&v.t-this.speedHold.first>=HOLD_MS)
        this._once(ev,'100-kt-indique','Cent nœuds indiqués.','One hundred knots',v.t);
    }else this.speedHold=null;
    return this._result(identity,v,ev);
  }
}
module.exports={A350ReadOnly,identifyA350,normalizeTitle,cleanTelemetry,PHASE_LABELS,PROFILE};
