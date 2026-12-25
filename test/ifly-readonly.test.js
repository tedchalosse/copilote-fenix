'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {IFlyReadOnly,identifyIFly,is737Related,SDK_VARS,PROFILE,sdkValues}=require('../src/core/ifly-readonly');
const {Sim,SIMVARS}=require('../src/core/sim');
const {sessionIdentity,matchesType}=require('../src/core/flight-assist');
const title='iFly Boeing 737 MAX8 Les Ailes Tricolores F-HLAW',start=Date.parse('2026-12-25T13:00:00Z');
const expected={v1:142,vr:145,v2:150,takeoffFlap:5,landingFlap:30,vref:137};
const frame=(t,patch={})=>({title,titleAt:t,t,epoch:1,paused:false,ias:0,gs:0,alt:400,agl:0,vs:0,onGround:true,eng1:0,eng2:0,n1_1:0,n1_2:0,parkBrake:true,gearPos:1,...patch});
const sample=(t,seq,values=expected,patch={})=>({title,epoch:1,t,sequence:seq,source:'ifly-sdk-v1.5-lvar',values,...patch});
const flaps=(t,seq,flapsHandleIndex=2)=>({title,epoch:1,t,sequence:seq,source:'msfs-flaps-handle-index',values:{flapsHandleIndex}});
function samplePair(t,seq,values=expected){return {sdk:sample(t,seq,values),flaps:flaps(t,seq+1)};}
function fixtureReport(){
 const i=new IFlyReadOnly();
 i.update(frame(start),{now:start,samples:samplePair(start,1)});
 i.update(frame(start+250),{now:start+250,samples:samplePair(start+250,3)});
 return i.update(frame(start+500),{now:start+500,samples:samplePair(start+500,5)});
}
test('iFly exact titre MAX8 B38M seulement ; SP1 non prétendu, autres 737 et titres ambigus exclus',()=>{
 for(const t of ['iFly 737 MAX8 F-HLAW','iFly Boeing 737 MAX 8','iFly B737-MAX8','iFly B38M LAT'])assert(identifyIFly(t,start,start),t);
 for(const t of ['Asobo Boeing 737 MAX 8','Boeing B38M','PMDG 737-800','iFly 737 MAX','iFly 737 NG','iFly MAX 8','iFly 737 MAX 7','iFly 737 MAX 9','iFly 737 MAX 10','iFly 737 MAX8-200','iFly B38M PMDG','iFly B38M Asobo','iFly B38M Fenix A320','iFly B38M A350-900','Fenix A320',''])assert(!identifyIFly(t,start,start),t);
 assert(!identifyIFly(title,start,start+1600));assert(!identifyIFly(title,start+1,start));assert(is737Related('Fenix iFly B38M'));
 assert.equal(PROFILE.sdk.liveVerified,false);assert.deepEqual(PROFILE.controls,{});
 assert.deepEqual(SDK_VARS.map(([k,v])=>v),['iFly737MAX_Lvar_V1_VAL','iFly737MAX_Lvar_VR_VAL','iFly737MAX_Lvar_V2_VAL','iFly737MAX_Lvar_TO_FLAP_VAL','iFly737MAX_Lvar_LDG_FLAP_VAL','iFly737MAX_Lvar_LDG_VREF_VAL']);
});
test('SDK V1 VR V2 cohérents et stables seulement ; zéros, absences, valeurs contradictoires ou trames anciennes inconnues',()=>{
 const i=new IFlyReadOnly();
 let t=start,r=i.update(frame(t),{now:t,samples:samplePair(t,1)});
 assert(Object.values(r.performance).every(x=>x===null));
 t+=250;r=i.update(frame(t),{now:t,samples:samplePair(t,3)});
 assert.deepEqual(r.performance,{...expected,flapsHandleIndex:2});
 t+=250;r=i.update(frame(t),{now:t,samples:samplePair(t,5,{...expected,vr:130})});
 assert.equal(r.performance.v1,null);assert.equal(r.performance.v2,null);
 t+=250;r=i.update(frame(t),{now:t,samples:samplePair(t,7,{...expected,vr:130})});
 assert.equal(r.performance.vr,null);assert.equal(r.performance.takeoffFlap,5);
 assert.deepEqual(sdkValues({v1:0,vr:-1,v2:0,takeoffFlap:-1,landingFlap:999,vref:0}),{v1:null,vr:null,v2:null,takeoffFlap:null,landingFlap:null,vref:null});
 for(const patch of [{epoch:2},{title:'Asobo MAX 8'},{source:'external'},{t:t-1600},{t:t+1}]){
   const x=i.update(frame(t),{now:t,samples:{sdk:sample(t,9,expected,patch)}});
   assert(Object.values(x.performance).every(v=>v===null));
 }
 assert( fixtureReport().identity.confirmed);assert.equal(fixtureReport().phase,'PARKED');
 r=i.update(frame(t),{now:t+1600,samples:samplePair(t,10)});assert(Object.values(r.performance).every(x=>x===null));assert.equal(r.phase,'UNKNOWN');assert.equal(r.events.length,0);
 r=i.update(frame(t+250,{paused:true}),{now:t+250,samples:samplePair(t+250,11)});assert(!r.identity.confirmed);assert.equal(r.events.length,0);
});
test('phases génériques et annonces opt-in voix seulement observées : 80 kt, montée positive, contact sol, jamais V1/Rotate automatiques',()=>{
 const i=new IFlyReadOnly(),all=[];let t=start;
 const push=(p,n=1)=>{let r;for(let j=0;j<n;j++){r=i.update(frame(t,p),{now:t,samples:null});all.push(...r.events);t+=250;}return r;};
 assert.equal(push({},3).phase,'PARKED');
 const running={eng1:1,eng2:1,n1_1:25,n1_2:25,parkBrake:false,ias:10,gs:12};
 assert.equal(push(running,3).phase,'TAXI_OUT');
 const roll={...running,n1_1:91,n1_2:90};
 for(const n of [55,68,76,80,85,90,94])push({...roll,ias:n,gs:n});
 assert.equal(all.filter(e=>e.code==='eighty').length,1);
 for(const agl of [25,35,45,55,65,75])push({...roll,ias:145,gs:145,onGround:false,agl,alt:400+agl,vs:1200});
 assert.equal(all.filter(e=>e.code==='positive-climb').length,1);
 for(const agl of [150,130,110,90,70,50])push({...running,ias:138,gs:138,onGround:false,agl,alt:400+agl,vs:-650});
 assert.equal(push({...running,ias:125,gs:130,alt:400,agl:0,vs:0},3).phase,'LANDING');
 assert.equal(all.filter(e=>e.code==='ground-contact').length,1);
 assert(!all.some(e=>/\bV1\b|\bRotate\b/i.test(e.en)));
 assert(all.every(e=>/indicated/i.test(e.en)));
 const mid=new IFlyReadOnly();for(let j=0;j<5;j++)assert.equal(mid.update(frame(start+250*j,{...roll,ias:110,gs:110}),{now:start+250*j}).events.length,0);
});
test('Assist consultatif type B38M et identité fraîche seulement, aucun autre profil réassigné',()=>{
 assert(sessionIdentity(frame(start),'ifly-readonly',start));
 assert(!sessionIdentity(frame(start,{title:'Asobo 737 MAX8'}),'ifly-readonly',start));
 assert(!sessionIdentity(frame(start),'ifly-readonly',start+1600));
 assert(matchesType({aircraft:'B38M'},'ifly-readonly'));assert(!matchesType({aircraft:'B738'},'ifly-readonly'));assert(!matchesType({aircraft:'B38M'},'pmdg-readonly'));
});
test('Transport SimConnect : lectures iFly bornées au titre frais/epoch, aucune commande ni LVAR Fenix ; autres profils inchangés',()=>{
 let now=start;const real=Date.now;Date.now=()=>now;
 try{
  const req=[],defs=[],writes=[],events=[],subscriptions=new Map(),h=new EventEmitter();
  Object.assign(h,{addToDataDefinition(id,name){defs.push({id,name});},requestDataOnSimObject(id,def){req.push({id,def});},
    setDataOnSimObject(...a){writes.push(a)},mapClientEventToSimEvent(){},transmitClientEvent(...a){events.push(a)},
    subscribeToSystemEvent(id,n){subscriptions.set(n,id);}});
  const s=new Sim(()=>{},{isFenixTitle:t=>/Fenix A320/.test(t),isA350Title:t=>/A350-900/.test(t)});
  s.setLvars(['S_FCU_ALTITUDE']);s.handle=h;s.connected=true;s._define();s._subscribeIdentityEvents(h);
  const last=def=>req.filter(r=>r.def===def).at(-1);
  function pkt(p,t,arr){let values=[...arr];s._onData({requestID:p.id,defineID:p.def,data:{readFloat64(){if(!values.length)throw Error('short');return values.shift()},readString256:()=>t}});}
  const nums=SIMVARS.map(([k])=>['onGround','parkBrake'].includes(k)?1:k==='alt'?400:k==='gearPos'?1:0);
  const g=t=>{s._request();pkt(last(7),t,nums);};
  g('Asobo 737 MAX8');assert(req.every(x=>x.def===7));assert(!defs.some(x=>x.name.startsWith('L:')));
  g(title);const epoch=s.epoch,first=last(9),f1=last(10);
  assert(first&&f1);assert.deepEqual(defs.filter(x=>x.id===9).map(x=>x.name),[...SDK_VARS.map(([,n])=>'L:'+n),'TITLE']);
  assert.deepEqual(defs.filter(x=>x.id===10).map(x=>x.name),['FLAPS HANDLE INDEX','TITLE']);
  assert(!defs.some(x=>x.name==='L:S_FCU_ALTITUDE'));assert(!s.canWriteFenix());
  pkt(first,title,[142,145,150,5,30,137]);pkt(f1,title,[2]);
  assert.deepEqual(s.getIFlySamples(epoch).sdk.values,expected);assert.equal(s.getIFlySamples(epoch).flaps.values.flapsHandleIndex,2);
  assert.throws(()=>s.writeLvar('S_FCU_ALTITUDE',1000));assert.throws(()=>s.sendEvent('XPNDR_SET',1000));assert.throws(()=>s.setA350Light(epoch,'nav',true));assert.equal(writes.length,0);assert.equal(events.length,0);
  now+=500;g(title);const stale=last(9);g('PMDG Boeing 777-300ER');assert.equal(s.getIFlySamples(epoch),null);
  pkt(stale,title,[100,101,102,5,30,137]);assert.equal(s.getIFlySamples(),null);
  const count=req.filter(x=>x.def===9).length;g('iniBuilds A350-900 V2');assert.equal(req.filter(x=>x.def===9).length,count);
  g('Fenix A320 Test');const detail=last(1);pkt(detail,'Fenix A320 Test',[...nums,5]);assert(s.canWriteFenix());
  const fenixEpoch=s.epoch,oldDetailCount=req.filter(x=>x.def===1).length;
  g('iFly 737 MAX8 Fenix A320 contradictory');assert(!s.canWriteFenix(fenixEpoch));assert.equal(req.filter(x=>x.def===1).length,oldDetailCount);assert.equal(s.getIFlySamples(),null);
  now+=500;g(title);let bad=last(9);pkt(bad,title,[1]);assert.equal(s.getIFlySamples().sdk,null);assert.equal(s.genericState.title,title);
  now+=500;g(title);let wrong=last(9);pkt(wrong,'Asobo MAX8',[142,145,150,5,30,137]);assert.equal(s.title,'');assert.equal(s.getIFlySamples(),null);
  now+=500;g(title);const pending=last(9);h.emit('event',{clientEventId:subscriptions.get('Pause_EX1'),data:1});pkt(pending,title,[142,145,150,5,30,137]);assert.equal(s.getIFlySamples(),null);
  assert.equal(writes.length,0);assert.equal(events.length,0);
 }finally{Date.now=real;}
});
module.exports={fixtureReport};
