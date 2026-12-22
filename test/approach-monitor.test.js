'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {ApproachMonitor,parseDisplayedVapp,observedHeight,MONITOR_VARS}=require('../src/core/approach-monitor');
const {parseScreen}=require('../src/core/mcdu');
const plan={callsign:'LAT22',origin:'LFBO',dest:'LFPG'};
const atc={plan,phase:'approach',expect:null,arrRwy:'26L',runwayAssignment:{arr:{...plan,status:'approach',rwy:'26L'}}};
const lv={S_MIP_GEAR:1,S_FC_FLAPS:4,A_FC_SPEEDBRAKE:0,I_MIP_AUTOBRAKE_LO_L:1,I_MIP_AUTOBRAKE_MED_L:0,I_MIP_AUTOBRAKE_MAX_L:0};
const context=(t,flight={})=>({flight,atc,atcAt:t,phase:'APPROACH',paused:false,landingFlaps:'FULL',autobrakeLanding:'LO'});
const screen=(value='137',final='ILS26L')=>parseScreen('<display><title> APPR </title><line> QNH        FINAL</line><line>c1018     '+final+'</line><line>TEMP</line><line>c12</line><line>MAG WIND</line><line>250°/015</line><line>TRANS ALT</line><line>5000</line><line> VAPP  VLS      LDG CONF</line><line>c'+value+' 132     CONF FULL</line><scratchpad></scratchpad></display>');
const sample=(t,h,patch={})=>({t,title:'Fenix A320',onGround:false,agl:h,ias:139,vs:-700,gearPos:1,lv:{...lv},
  monitor:{t,ra:h,gearLeft:1,gearRight:1,gsi:12,hasNav:1,navCodes:192},
  appr:{t,airport:'LFPG',runway:26,designator:1,gpsNav1:0,hasLoc:1,hasGs:1,power:1,locLamp:1,apprLamp:1,captured:1,navLock:1,cdi:8},...patch});
const get=(r,id)=>r.report.checks.find(c=>c.id===id);
test('VAPP is read only from the actual identified PERF APPR field, rejects wrong/ambiguous/edited display',()=>{
  assert.deepEqual(parseDisplayedVapp(screen()),{speed:137,runway:'26L'});
  assert.equal(parseDisplayedVapp(screen('[ ]')),null);
  assert.equal(parseDisplayedVapp(screen('250')),null);
  assert.equal(parseDisplayedVapp(screen('137A')),null);
  assert.equal(parseDisplayedVapp({...screen(),scratchpad:'150'}),null);
  assert.equal(parseDisplayedVapp({...screen(),title:'CRZ'}),null);
  const x=screen();x.lines[10]='VAPP VLS';x.lines[11]='140 133';
  assert.equal(parseDisplayedVapp(x),null);
});
test('read-only monitor emits coherent 1000 and 500 ft simulation gate advisories once, never a certified stability or capture',()=>{
  const m=new ApproachMonitor(), flight={}, t=100000;
  m.observeMcdu(screen(),context(t,flight),t);
  const c=n=>context(t+n,flight);
  const first=m.update(sample(t,1010),c(0),t);
  assert.equal(first.callout,null);
  let r=m.update(sample(t+250,990),c(250),t+250);
  assert.equal(r.report.state,'checks-ok');assert.equal(r.report.heightSource,'RA');assert.equal(r.report.vapp,137);
  assert.equal(r.report.gateFt,1000);assert.match(r.callout.fr,/1000 pieds RA/);assert.doesNotMatch(r.callout.en,/stabili[sz]ed|captured/i);
  assert.equal(get(r,'gear').state,'ok');assert.equal(get(r,'ils').state,'ok');assert.match(get(r,'ils').fr,/capture FMA non vérifiée/);
  assert.equal(m.update(sample(t+250,980),c(250),t+250).callout,null); // identical sample
  for(let i=1;i<=5;i++)m.update(sample(t+250+i*350,990-i*90),c(250+i*350),t+250+i*350);
  r=m.update(sample(t+2100,490),c(2100),t+2100);
  assert.equal(r.report.gateFt,500);assert.match(r.callout.fr,/500 pieds RA/);
  assert.equal(m.update(sample(t+2350,470),c(2350),t+2350).callout,null);
});
test('known deviations differ from unknowns and are grouped; no guessed speeds, missing controls or ILS data',()=>{
  const m=new ApproachMonitor(), flight={}, t=10000;
  m.update(sample(t,1010),context(t,flight),t);
  const s=sample(t+250,990,{vs:-1200,gearPos:0.5,lv:{S_FC_FLAPS:2},monitor:null,appr:null});
  const r=m.update(s,context(t+250,flight),t+250);
  // Source changed from RA to AGL, so no fictitious threshold crossing.
  assert.equal(r.callout,null);assert.equal(r.report.state,'unstable');
  assert.equal(get(r,'gear').state,'issue');assert.equal(get(r,'flaps').state,'issue');assert.equal(get(r,'vs').state,'issue');
  for(const id of ['speed','autobrake','spoilers','ils'])assert.equal(get(r,id).state,'unknown',id);
  const n=new ApproachMonitor();
  n.update(sample(t,1010,{monitor:null}),context(t,flight),t);
  const result=n.update(s,context(t+250,flight),t+250);
  assert.equal(result.callout.kind,'warn');assert.match(result.callout.fr,/vario -1200/);assert.match(result.callout.fr,/autres données non confirmées/);
});
test('only fresh displayed VAPP on the same procedure is compared; runway change, elapsed time and approach revision clear it',()=>{
  const m=new ApproachMonitor(), flight={}, t=10000, c=context(t,flight);
  m.observeMcdu(screen(),c,t);
  let r=m.update(sample(t,1010,{ias:153}),c,t);
  assert.equal(get(r,'speed').state,'issue');assert.match(get(r,'speed').fr,/VAPP 137/);
  r=m.update(sample(t+121000,990,{ias:153}),context(t+121000,flight),t+121000);
  assert.equal(get(r,'speed').state,'unknown');
  m.observeMcdu(screen('137','ILS26R'),context(t+121000,flight),t+121000);
  r=m.update(sample(t+121250,980),context(t+121250,flight),t+121250);
  assert.equal(get(r,'speed').state,'unknown');
  m.observeMcdu(screen(),context(t+121250,flight),t+121250);
  flight.approachRevision=1;
  r=m.update(sample(t+121500,970),context(t+121500,flight),t+121500);
  assert.equal(get(r,'speed').state,'unknown');
});
test('raw LOC/GS deviation only with fresh intended runway, matching plan, valid signal and no GPS drive',()=>{
 const t=100000, m=new ApproachMonitor(), f={}, c=context(t,f);
 const fresh=sample(t,990);
 const bad=[
  {...fresh,appr:{...fresh.appr,designator:2}},
  {...fresh,appr:{...fresh.appr,t:t-1300}},
  {...fresh,appr:{...fresh.appr,gpsNav1:1}},
  {...fresh,appr:{...fresh.appr,locLamp:0,apprLamp:0}},
  {...fresh,appr:{...fresh.appr,captured:0}},
  {...fresh,appr:{...fresh.appr,airport:'LFBO'}},
  {...fresh,monitor:{...fresh.monitor,hasNav:0}},
  {...fresh,monitor:{...fresh.monitor,navCodes:200}},
  {...fresh,monitor:{...fresh.monitor,gsi:120}},
  {...fresh,appr:{...fresh.appr,cdi:128}},
 ];
 for(const s of bad) assert.equal(get(m.update(s,c,t),'ils').state,'unknown');
 assert.equal(get(m.update(fresh,{...c,atcAt:t-4500},t),'ils').state,'unknown');
 const s={...fresh,monitor:{...fresh.monitor,gsi:90},appr:{...fresh.appr,cdi:50}};
 const r=m.update(s,c,t);assert.equal(get(r,'ils').state,'issue');assert.match(get(r,'ils').fr,/pleine échelle SimVar/);
});
test('stale, incoherent RA/AGL, paused, flare, unrecognized aircraft and jumps do not generate fake gate calls',()=>{
  const m=new ApproachMonitor(), flight={}, t=100000;
  const c=n=>context(t+n,flight);
  assert.deepEqual(observedHeight(sample(t,1000,{monitor:null}),t),{feet:1000,source:'AGL'});
  assert.equal(observedHeight(sample(t,1000,{monitor:{t,ra:10}}),t),null);
  assert.equal(observedHeight(sample(t,1000),t+1600),null);
  m.update(sample(t,1010),c(0),t);
  assert.equal(m.update(sample(t+500,700),c(500),t+500).callout,null); // unrealistic jump
  assert.equal(m.update(sample(t+750,550),{...c(750),paused:true},t+750).callout,null);
  assert.equal(m.update(sample(t+1000,510,{title:'Generic A320'}),c(1000),t+1000).report.active,false);
  assert.equal(m.update(sample(t+1250,490),c(1250),t+1250).callout,null); // not a real crossing
  assert.equal(m.update(sample(t+1500,20),c(1500),t+1500).callout,null);
});
test('sustained new below-gate issue gets a grouped advisory once; clearing and retrying an attempt resets gate state',()=>{
  const m=new ApproachMonitor(), flight={}, t=100000;
  const c=n=>context(t+n,flight);
  m.observeMcdu(screen(),c(0),t);
  m.update(sample(t,1020),c(0),t);
  const r=m.update(sample(t+250,995),c(250),t+250);assert.match(r.callout.fr,/1000 pieds/);
  const calls=[];
  for(let n=500;n<=4000;n+=250){
    let u=m.update(sample(t+n,995-n/30,{ias:170}),c(n),t+n);
    if(u.callout)calls.push(u.callout);
  }
  assert.equal(calls.length,1);assert.match(calls[0].fr,/VAPP/);
  m.update(sample(t+4250,850),{...c(4250),phase:'CLIMB'},t+4250);
  const before=m.update(sample(t+5000,1010),c(5000),t+5000);assert.equal(before.callout,null);assert.equal(before.report.vapp,null);
  const after=m.update(sample(t+5250,990),c(5250),t+5250);assert.match(after.callout.fr,/1000 pieds/);
});
test('optional read-only extra telemetry is isolated from base flight/LOC packet definitions',()=>{
  const {Sim,SIMVARS}=require('../src/core/sim');
  const sim=new Sim(()=>{});let defs=[],requests=[];
  sim.handle={addToDataDefinition:(id,n)=>defs.push([id,n]),requestDataOnSimObject:(r,d)=>requests.push([r,d])};
  sim._define();sim._request();
  assert.equal(defs.filter(([id])=>id===6).length,MONITOR_VARS.length);
  assert(requests.some(([r,d])=>r===6&&d===6));
  const packet=nums=>{let i=0;return {readFloat64(){if(i>=nums.length)throw Error('short');return nums[i++];}}};
  sim._onData({requestID:6,data:packet([950,1,1,4,1,192])});
  const main=()=>sim._onData({requestID:1,data:packet(SIMVARS.map(([k])=>k==='onGround'?0:0))});
  main();assert.equal(sim.state.monitor.ra,950);
  sim._onData({requestID:6,data:packet([950])});
  main();assert.equal(sim.state.monitor,undefined); // malformed optional packet cannot suppress main telemetry
  const unsupported=new Sim(()=>{});unsupported.handle={addToDataDefinition(id){if(id===6)throw Error('not supported');},requestDataOnSimObject(){}};
  unsupported._define();assert.equal(unsupported.monitorDefined,false);unsupported._request();
});


test('persistent measured critical deviations cause one go-around recommendation per gate; no flight control is commanded',()=>{
 const m=new ApproachMonitor(),flight={},t=100000,ctx=n=>context(t+n,flight);
 m.observeMcdu(screen(),ctx(0),t);
 const calls=[];
 for(let n=0;n<=6000;n+=500){const h=1050-n/15;const r=m.update(sample(t+n,h,{vs:-1200,lv:{...lv,S_FC_FLAPS:2}}),ctx(n),t+n);if(r.callout)calls.push(r.callout);}
 assert.equal(calls.filter(x=>/Remise des gaz recommandée/.test(x.fr)).length,1);assert.match(calls.find(x=>/recommandée/.test(x.fr)).fr,/décision au pilote/);
 for(let n=6500;n<=10000;n+=500){const h=1050-n/15;const r=m.update(sample(t+n,h,{vs:-1200,lv:{...lv,S_FC_FLAPS:2}}),ctx(n),t+n);if(r.callout)calls.push(r.callout);}
 assert.equal(calls.filter(x=>/Remise des gaz recommandée/.test(x.fr)).length,2);
});
test('unknown measurements and single transients never produce a go-around recommendation',()=>{
 const m=new ApproachMonitor(),flight={},t=100000,ctx=n=>context(t+n,flight);
 const calls=[];
 for(let n=0;n<=5000;n+=500){const patch=n===500?{vs:-1200,lv:{...lv,S_FC_FLAPS:2}}:{monitor:null,appr:null,lv:{}}; // missing RA switch also prevents false crossing
 const r=m.update(sample(t+n,1050-n/20,patch),ctx(n),t+n);if(r.callout)calls.push(r.callout);}
 assert.equal(calls.filter(x=>/Remise des gaz recommandée/.test(x.fr)).length,0);
});
