'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {A350ReadOnly,identifyA350,normalizeTitle,cleanTelemetry,PROFILE}=require('../src/core/a350-readonly');
const NOW=1710000000000;
const TITLE='iniBuilds Airbus A350-900 V2 Air France';
function ident(t,o={}){return identifyA350(t,{now:NOW,titleAt:NOW,...o});}
function fixture(title=TITLE) {
  let t=NOW;
  let fields={title,ias:0,gs:0,alt:500,agl:0,vs:0,onGround:true,eng1:0,eng2:0,parkBrake:true,gearPos:1};
  const adapter=new A350ReadOnly();
  const ev=[];
  const frame=(patch={},opts={})=>{
    fields={...fields,...patch};t+=250;
    const r=adapter.update({...fields,t,titleAt:t},{now:t,...opts});
    ev.push(...r.events);return r;
  };
  return {adapter,frame,ev,hold:(patch={},opts={})=>[frame(patch,opts),frame(patch,opts),frame(patch,opts)].at(-1)};
}
test('Strict identity and V2 proof; manufacturer, -900 variant, title freshness and conflicts',()=>{
  assert.equal(ident(TITLE).status,'confirmed-v2');
  assert.equal(ident('iniBuilds A350-900 Version 2.0.1').confirmed,true);
  assert.equal(ident('iniBuilds A350-900 Air France').status,'candidate');
  assert.equal(ident('iniBuilds A350-900 Air France Livery V2').status,'candidate');
  assert.equal(ident('iniBuilds A350-900 Air France',{manualConfirmedTitle:'INIBUILDS A350-900 Air France'}).versionEvidence,'confirmation-utilisateur');
  assert.equal(ident('iniBuilds A350-900 Air France',{manualConfirmedTitle:'iniBuilds A350-900 Lufthansa'}).confirmed,false);
  assert.equal(ident('Airbus A350-900 V2').status,'candidate');
  assert.equal(ident('Airbus A350-900 V2',{manualConfirmedTitle:'Airbus A350-900 V2'}).versionEvidence,'confirmation-utilisateur');
  for(const t of ['iniBuilds A350 V2','iniBuilds A350-900 ULR V2','iniBuilds A350-1000 V2','iniBuilds A350-900 A350-1000 V2','iniBuilds A350-900 A35K V2','OtherA350-900','Fenix iniBuilds A350-900 V2']){
    assert.equal(ident(t,{manualConfirmedTitle:t}).confirmed,false,t);
  }
  assert.equal(ident('iniBuilds A350-900 V1',{manualConfirmedTitle:'iniBuilds A350-900 V1'}).confirmed,false);
  assert.equal(ident(TITLE,{titleAt:NOW-6501}).status,'stale');
  assert.equal(ident(TITLE,{titleAt:NOW+1}).status,'stale');
  assert.equal(ident(TITLE,{titleAt:undefined}).status,'stale');
});
test('Unknown version remains read-only candidate; generic observations no phase or automatic checklist confirmation',()=>{
  const t='iniBuilds A350-900 Air France';
  const f=fixture(t);
  const a=f.hold();
  assert.equal(a.identity.status,'candidate');
  assert.equal(a.phase,'UNKNOWN');assert.equal(a.events.length,0);
  assert(a.checklist.some(x=>x.id==='identity'&&x.status==='manual'));
  assert(a.checklist.every(x=>['observed','manual','unknown'].includes(x.status)));
  assert.equal(a.diagnostic.writesEnabled,false);
  const b=f.hold({}, {manualConfirmedTitle:t});
  assert.equal(b.phase,'PARKED');
  assert.equal(b.identity.confirmed,true);
  const c=f.hold({title:'iniBuilds A350-1000 V2'},{manualConfirmedTitle:t});
  assert.equal(c.phase,'UNKNOWN');assert.equal(c.events.length,0);
});
test('Stable generic departure, observed 100 knots once, positive climb once, no V-speed or commands',()=>{
  const f=fixture();assert.equal(f.hold().phase,'PARKED');
  assert.equal(f.hold({gs:12,ias:10,eng1:1,eng2:1,parkBrake:false}).phase,'TAXI_OUT');
  assert.equal(f.hold({gs:70,ias:70}).phase,'GROUND_FAST');
  assert.equal(f.hold({gs:102,ias:102}).phase,'GROUND_FAST');
  f.hold({gs:115,ias:115});
  assert.equal(f.ev.filter(x=>x.code==='100-kt-indique').length,1);
  f.frame({onGround:false,gs:145,ias:145,vs:900,agl:35,alt:535});
  f.frame({agl:42,alt:542});const c=f.frame({agl:50,alt:550});
  assert.equal(c.phase,'CLIMB');assert.equal(f.ev.filter(x=>x.code==='montee-positive').length,1);
  f.hold({agl:65,alt:565});assert.equal(f.ev.filter(x=>x.code==='montee-positive').length,1);
  assert.deepEqual(f.ev.map(x=>x.code),['100-kt-indique','montee-positive']);
  assert(f.ev.every(x=>!('command' in x)&&!('action' in x)));
  assert.equal(c.diagnostic.performanceEnabled,false);
  assert(c.checklist.find(x=>x.id==='center-gear').detail.includes('verrouillage non vérifiés'));
});
test('Observed approach/contact/parking and next departure re-arm without invented landing on ground load',()=>{
  const f=fixture();
  assert.equal(f.hold({gs:125,ias:125}).phase,'GROUND_FAST');assert.equal(f.ev.length,0);
  f.hold({onGround:false,gs:140,ias:140,agl:80,alt:580,vs:-700});
  assert.equal(f.hold({agl:45,alt:545}).phase,'APPROACH_POSSIBLE');
  f.hold({onGround:true,agl:0,alt:500,gs:110,ias:110,vs:0,eng1:1,eng2:1,parkBrake:false});
  assert.equal(f.ev.filter(x=>x.code==='contact-sol').length,1);
  f.hold({gs:70,ias:65});assert.equal(f.hold({gs:30,ias:25}).phase,'TAXI_IN');
  assert.equal(f.hold({gs:0,ias:0,eng1:0,eng2:0,parkBrake:true}).phase,'PARKED');
  assert.equal(f.ev.filter(x=>x.code==='parking').length,1);f.hold();assert.equal(f.ev.filter(x=>x.code==='parking').length,1);
  f.hold({gs:10,ias:10,eng1:1,eng2:1,parkBrake:false});
  f.hold({gs:70,ias:70});f.hold({gs:101,ias:101});
  assert.equal(f.ev.filter(x=>x.code==='100-kt-indique').length,1);
});
test('Individual samples must be fresh, distinct, consistent and not paused/disconnected',()=>{
  const a=new A350ReadOnly();
  const base={title:TITLE,titleAt:NOW,t:NOW,ias:10,gs:10,alt:500,agl:0,vs:0,onGround:true,eng1:1,eng2:1,parkBrake:false,gearPos:1};
  assert.equal(a.update(base,{now:NOW}).phase,'UNKNOWN');
  for(let i=0;i<8;i++)assert.equal(a.update(base,{now:NOW+100+i}).phase,'UNKNOWN');
  const stale=a.update(base,{now:NOW+1600});
  assert.equal(stale.phase,'UNKNOWN');assert.equal(stale.checklist[0].status,'unknown');
  for(const opts of [{paused:true},{connected:false}]){
    const r=a.update(base,{now:NOW,...opts});assert.equal(r.phase,'UNKNOWN');assert.equal(r.events.length,0);
    assert(r.checklist.every(x=>x.status!=='observed'));
  }
  const f=fixture();f.hold();f.hold({gs:10,ias:10});f.hold({gs:70,ias:70});
  // sudden jump beyond range invalidates the transition evidence, not a callout
  const j=f.frame({ias:165,gs:165,alt:5000,agl:4500});assert.equal(j.phase,'UNKNOWN');assert.equal(j.events.length,0);
  const impossible=f.hold({ias:NaN});assert.equal(impossible.phase,'UNKNOWN');assert.equal(impossible.events.length,0);
  const tele=cleanTelemetry({gearPos:99,eng1:2,eng2:0,parkBrake:undefined});assert.equal(tele.gearPos,null);assert.equal(tele.eng1,null);assert.equal(tele.eng2,false);assert.equal(tele.parkBrake,null);
  assert.equal(PROFILE.writesEnabled,false);assert.equal(PROFILE.capabilities.lvars,false);assert.equal(PROFILE.capabilities.vSpeeds,false);
});
