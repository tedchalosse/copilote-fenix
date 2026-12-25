'use strict';
// Dedicated, read-only iFly profile. Only the six named LVARs documented
// by the official iFly SDK v1.5 PDF are read. No SDK code, native memory
// structures, commands, MCP/FMC integration or flight-control transport.
const PROFILE=require('../profiles/ifly-737-max8.json');
const SDK_VARS=Object.freeze(Object.entries(PROFILE.sdk.vars));
const FLAP_VAR='FLAPS HANDLE INDEX';
const FRAME_AGE=1500,HOLD=500,FRAMES=3;
const PHASES=Object.freeze({UNKNOWN:'Phase non déterminée',PARKED:'Au poste / arrêté',GROUND:'Arrêt au sol',TAXI_OUT:'Roulage départ probable',GROUND_FAST:'Roulage rapide',CLIMB:'Montée observée',LEVEL:'Vol stabilisé',DESCENT:'Descente observée',APPROACH:'Approche possible',LANDING:'Contact sol / roulage',TAXI_IN:'Roulage après contact sol'});
const fresh=(t,now,max=FRAME_AGE)=>Number.isFinite(t)&&Number.isFinite(now)&&t>0&&now>=t&&now-t<=max;
const num=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max?v:null;
const bool=v=>v===true||v===1?true:v===false||v===0?false:null;
const norm=v=>typeof v==='string'?v.normalize('NFKC').replace(/[\x00-\x1f\x7f]/g,'').trim().toLowerCase().replace(/[-_–—\s]+/g,' ').slice(0,256):'';
// Guard ambiguous liveries before any Fenix/A350 transport is created.
const is737Related=t=>/\b(?:i\s?fly|b?737(?:\s*(?:max|ng|[6789]00))?|b3[789]m|b3xm)\b/.test(norm(t));
function identifyIFly(title,titleAt,now=Date.now()){
 const s=norm(title),vendor=/\b(?:ifly|i fly)\b/.test(s),model=/\b(?:b?737\s*max\s*8|b38m)\b/.test(s);
 // Never infer iFly from a Boeing airframe code alone; other MAX variants,
 // PMDG/Asobo and a contradictory product title are unsupported.
 const conflict=/\b(?:asobo|pmdg|fenix|fnx|flybywire|fbw|inibuilds|ini builds|a3[0-9]{2}|b?777|b77w|b?737\s*max\s*(?:7|9|10|8\s*200)|b37m|b39m|b3xm|b?737\s*(?:ng|[6789]00))\b/.test(s);
 return fresh(titleAt,now)&&vendor&&model&&!conflict;
}
function identity(s,now){
 const confirmed=!!s&&!s.paused&&Number.isSafeInteger(s.epoch)&&identifyIFly(s.title,s.titleAt,now);
 return {confirmed,title:confirmed?s.title:null,profileId:PROFILE.id,reason:confirmed?'iFly et MAX 8 identifiés par TITLE ; version installée/SP1 à confirmer.':'Identité iFly MAX 8 fraîche non confirmée.'};
}
function telemetry(s){
 const v=s||{};
 return {ias:num(v.ias,0,500),gs:num(v.gs,0,850),alt:num(v.alt,-1500,60000),agl:num(v.agl,-30,60000),vs:num(v.vs,-12000,12000),
   onGround:bool(v.onGround),eng1:bool(v.eng1),eng2:bool(v.eng2),n1_1:num(v.n1_1,0,125),n1_2:num(v.n1_2,0,125),parkBrake:bool(v.parkBrake),gearPos:num(v.gearPos,0,1)};
}
const validTelemetry=v=>['ias','gs','alt','agl','vs'].every(k=>v[k]!==null)&&v.onGround!==null&&!(v.onGround&&v.agl>100);
const jump=(a,b)=>Math.abs(a.ias-b.ias)>80||Math.abs(a.gs-b.gs)>120||Math.abs(a.alt-b.alt)>1500||Math.abs(a.agl-b.agl)>1000;
const held=(h,t)=>h&&h.count>=FRAMES&&t-h.first>=HOLD;
const event=(code,fr,en,t)=>({code,fr,en,t,kind:'info'});
const blank=()=>({v1:null,vr:null,v2:null,takeoffFlap:null,landingFlap:null,vref:null,flapsHandleIndex:null});
const speed=n=>num(n,60,250);
const flap=n=>Number.isInteger(n)&&n>0&&n<=40?n:null;
function sdkValues(raw){
 const s=raw||{},a=speed(s.v1),b=speed(s.vr),c=speed(s.v2),known=a!==null&&b!==null&&c!==null&&a<=b&&b<=c;
 return {v1:known?a:null,vr:known?b:null,v2:known?c:null,takeoffFlap:flap(s.takeoffFlap),landingFlap:flap(s.landingFlap),vref:speed(s.vref)};
}
function sampleValid(x,s,source,now){
 return !!x&&x.source===source&&x.title===s.title&&x.epoch===s.epoch&&Number.isSafeInteger(x.sequence)&&x.sequence>0&&fresh(x.t,now)&&Math.abs(x.t-s.t)<=FRAME_AGE;
}
function classify(v,landed){
 if(v.onGround){
   if(v.gs<=3)return v.parkBrake===true&&v.eng1===false&&v.eng2===false?'PARKED':'GROUND';
   if(v.gs>=45||v.ias>=60)return landed?'LANDING':'GROUND_FAST';
   return landed?'TAXI_IN':'TAXI_OUT';
 }
 if(v.agl<25)return 'UNKNOWN';
 if(v.vs>=300)return 'CLIMB';
 if(v.vs<=-300)return v.agl<=1500?'APPROACH':'DESCENT';
 if(Math.abs(v.vs)<=250)return 'LEVEL';
 return 'UNKNOWN';
}
function checks(phase,v,p){
 const rows=[];
 const add=(label,value)=>rows.push({label,detail:value||'Non vérifié / contrôler dans l’avion.'});
 add('Frein de parc',v.parkBrake===null?null:v.parkBrake?'Indiqué serré (SimConnect)':'Indiqué desserré (SimConnect)');
 add('Moteurs 1 et 2',v.eng1===null||v.eng2===null?null:'Combustion indiquée : '+(v.eng1?'1 actif':'1 inactif')+' · '+(v.eng2?'2 actif':'2 inactif'));
 add('Train central',v.gearPos===null?null:Math.round(v.gearPos*100)+' % d’extension (SimConnect) ; verrouillage non vérifié');
 if(['PARKED','GROUND','TAXI_OUT','GROUND_FAST'].includes(phase)){
   add('Avant décollage','Confirmer manuellement FMC/EFB, V1/VR/V2, flaps, trim, CG, poussée et autobrake RTO selon la checklist iFly.');
 }else if(['CLIMB','LEVEL'].includes(phase)){
   add('En vol','Confirmer manuellement train, volets, MCP et FMC ; aucune sélection automatique.');
 }else if(['DESCENT','APPROACH'].includes(phase)){
   add('Préparation arrivée','Confirmer approche, VREF, configuration volets, minima et autobrake sur les instruments iFly.');
 }else if(['LANDING','TAXI_IN'].includes(phase)){
   add('Après atterrissage','Contrôler freinage, spoilers et reverse, puis appliquer manuellement la checklist iFly.');
 }else add('Checklist du MAX 8','Suivre la checklist iFly ; phase ou indications insuffisantes.');
 return rows;
}
class IFlyReadOnly{
 constructor(){this.reset();}
 reset(){this.session=null;this.last=null;this.phase='UNKNOWN';this.hold=null;this.sdkHold=null;this.flapHold=null;this.departure=false;this.airborne=false;this.landed=false;this.speedHold=null;this.airAt=null;this.fastBefore=false;this.seen=new Set();this.lastReport=null;}
 lose(){this.last=null;this.phase='UNKNOWN';this.hold=null;this.sdkHold=null;this.flapHold=null;this.departure=false;this.airborne=false;this.landed=false;this.speedHold=null;this.airAt=null;this.fastBefore=false;}
 stable(key,sample,values){
   const sig=JSON.stringify(values),old=this[key];
   if(old&&(sample.sequence<old.seq||sample.t<old.t)){this[key]=null;return false;}
   if(!old||sig!==old.sig||sample.t-old.t>FRAME_AGE)this[key]={sig,seq:sample.sequence,t:sample.t,count:1,first:sample.t};
   else if(sample.sequence>old.seq&&sample.t>old.t)this[key]={...old,seq:sample.sequence,t:sample.t,count:old.count+1};
   return this[key].count>=2&&this[key].t-this[key].first>=200;
 }
 once(events,code,fr,en,t){if(this.seen.has(code))return;this.seen.add(code);events.push(event(code,fr,en,t));}
 result(id,v,p,events,reason){
   const out={identity:id,phase:this.phase,phaseLabel:PHASES[this.phase],telemetry:v,performance:p,events,reason,checklist:checks(this.phase,v,p),sdkVersion:'1.5',readOnly:true,liveVerified:false};
   this.lastReport=out;return out;
 }
 update(state,{now=Date.now(),connected=true,samples=null}={}){
   const s=state||{},id=identity(s,now),session=id.confirmed?s.epoch+':'+s.title:null;
   if(session!==this.session){this.reset();this.session=session;}
   if(!connected||!id.confirmed||!fresh(s.t,now)||!validTelemetry(telemetry(s))){
     this.lose();return this.result(id,telemetry(null),blank(),[],'Indications non disponibles : identité, pause ou trame fraîche requise.');
   }
   const v=telemetry(s),prev=this.last;
   if(prev&&(s.t<prev.t||s.t-prev.t>FRAME_AGE||jump(prev.v,v))){
     this.lose();return this.result(id,v,blank(),[],'Discontinuité des données ; observation à reprendre.');
   }
   const performance=blank();
   const a=samples?.sdk,b=samples?.flaps;
   if(sampleValid(a,s,'ifly-sdk-v1.5-lvar',now)){
     const values=sdkValues(a.values);
     if(this.stable('sdkHold',a,values))Object.assign(performance,values);
   }else this.sdkHold=null;
   if(sampleValid(b,s,'msfs-flaps-handle-index',now)){
     const idx=b.values?.flapsHandleIndex;
     const val=Number.isInteger(idx)&&idx>=0&&idx<=20?idx:null;
     if(this.stable('flapHold',b,{val}))performance.flapsHandleIndex=val;
   }else this.flapHold=null;
   const events=[];
   if(!prev||s.t!==prev.t){
     this.last={t:s.t,v};
     const target=classify(v,this.landed);
     if(target==='UNKNOWN')this.hold=null;
     else this.hold=this.hold?.phase===target?{...this.hold,count:this.hold.count+1}:{phase:target,first:s.t,count:1,agl:v.agl};
     if(held(this.hold,s.t)){
       const priorPhase=this.phase;this.phase=target;
       if(v.onGround){
         if(this.airborne&&!this.landed&&v.agl<=30&&['DESCENT','APPROACH'].includes(priorPhase)){
           this.landed=true;this.phase=v.gs>=45||v.ias>=60?'LANDING':v.gs>3?'TAXI_IN':target;
           this.once(events,'ground-contact','Contact sol indiqué. Vérifie manuellement la configuration après atterrissage.','Ground contact indicated.',s.t);
         }
         if(!this.airborne&&v.ias<55&&v.gs<35)this.departure=true;
         if(this.landed&&target==='PARKED'){this.seen.clear();this.departure=true;this.airborne=false;this.landed=false;this.fastBefore=false;this.airAt=null;}
       }else{
         if(!this.airborne)this.airAt=s.t;
         this.airborne=true;
         if(this.departure&&this.fastBefore&&target==='CLIMB'&&s.t-this.airAt<=15000&&v.agl>=30&&v.agl<=1500&&v.agl-this.hold.agl>=5)
           this.once(events,'positive-climb','Montée positive indiquée. Vérifie le train dans le cockpit.','Positive climb indicated.',s.t);
       }
     }
     const rolling=v.onGround&&this.departure&&!this.airborne&&v.eng1===true&&v.eng2===true&&v.n1_1!==null&&v.n1_2!==null&&v.n1_1>=60&&v.n1_2>=60&&v.gs>=45&&v.ias>=65;
     if(rolling){
       this.fastBefore=true;
       if(v.ias>=80&&v.ias<=110){
         if(!this.speedHold&&prev&&prev.v.ias<80&&v.ias>=80)this.speedHold={first:s.t,count:1};
         else if(this.speedHold&&prev&&v.ias>=prev.v.ias-1)this.speedHold.count++;
         else this.speedHold=null;
         if(held(this.speedHold,s.t))this.once(events,'eighty','80 kt indiqués (SimConnect).','Eighty knots indicated.',s.t);
       }else this.speedHold=null;
     }else this.speedHold=null;
   }
   const known=Object.values(performance).some(x=>x!==null);
   return this.result(id,v,performance,events,known?'Indications reçues ; lecture SDK à confirmer dans iFly SP1. Valeurs FMC brutes, unités/échelle à vérifier.':'Indications SDK non disponibles ou non corroborées : ne pas déduire les vitesses ni les volets.');
 }
}
module.exports={IFlyReadOnly,identifyIFly,is737Related,SDK_VARS,FLAP_VAR,PROFILE,PHASES,sdkValues};
