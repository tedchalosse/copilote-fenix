'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {Assist,parseOFP,fetchOFP,briefing,keyOf,identifyPMDG,pmdgView,is777Title,clearance,atcIdentity,parked}=require('../src/core/flight-assist');
const T=Date.parse('2026-12-23T23:00:00Z');
const ofp=(overrides={})=>({params:{time_generated:String(T/1000)},origin:{icao_code:'LFPG',plan_rwy:'26R'},destination:{icao_code:'LFMN',plan_rwy:'04L'},alternate:{icao_code:'LFML'},aircraft:{icaocode:'A320'},general:{icao_airline:'LAT',flight_number:'123',initial_altitude:35000},atc:{callsign:'LAT123'},...overrides});
const id={callsign:'LAT123',origin:'LFPG',dest:'LFMN',generatedAt:T};
const st=(now,more={})=>({app:'ATC',plan:{...id},snapshot:{rotation:4,telemetryFresh:true,observedAt:now},phase:'climb',initialClearanceAudio:{id:'initial-123',at:now,status:'complete',mode:'audio',clearedFt:7000},clearedFt:7000,clearedLevel:null,depRwy:'26R',arrRwy:'04L',runwayAssignment:{dep:{...id,rwy:'26R'},arr:{...id,rwy:'04L',status:'expected'}},expect:null,...more});
const frame=(now,more={})=>({title:'Fenix A320',titleAt:now,t:now,epoch:1,onGround:false,agl:3300,alt:5600,gs:200,ias:180,vs:650,gearPos:1,parkBrake:false,eng1:1,eng2:1,...more});
const ground=(now,more={})=>frame(now,{onGround:true,agl:0,parkBrake:true,eng1:0,eng2:0,gs:0,ias:0,gearPos:1,...more});
function harness(){let t=T;const a=new Assist(()=>t);const load=()=>a.load(parseOFP(ofp(),t));load();a.controller(true);const feed=(more={},state={})=>{a.observe(frame(t,more),'fenix');a.observeATC(st(t,state));};feed();return {a,feed,load,get now(){return t},advance:ms=>{t+=ms}};}

test('OFP v1 timestamp and v2 ISO date match ATC to the millisecond',()=>{
  const p1=parseOFP(ofp(),T),p2=parseOFP(ofp({params:{time_generated:'2026-12-23T23:00:00Z'}}),T);
  assert.equal(keyOf(p1),keyOf(p2));assert.equal(keyOf(p1),keyOf(id));
  assert.equal(p1.cruiseFt,35000);assert.equal(p1.departureRunway,'26R');
  assert.match(briefing(p1).fr,/prévue 26R/);assert.match(briefing(p1).en,/Planning data only/);assert(briefing(p1).chunks.length>1&&briefing(p1).chunks.every(c=>c.length<60));
  assert.throws(()=>parseOFP(ofp({params:{time_generated:''}}),T));
  assert.throws(()=>parseOFP(ofp(),T+12*3600*1000+1));
  assert.throws(()=>parseOFP(ofp(),T-1));
  assert.throws(()=>parseOFP(ofp({aircraft:{icaocode:'bad<script>'}}),T));
  const unknown=parseOFP(ofp({general:{icao_airline:'LAT',flight_number:123},origin:{icao_code:'LFPG',plan_rwy:'abc'}}),T);
  assert.equal(unknown.departureRunway,null);assert.equal(unknown.cruiseFt,null);
  assert.doesNotMatch(briefing(unknown).fr,/Piste départ/);
});

test('one shot official SimBrief JSON fetch, input encoded and data bounded',async()=>{
  let calls=0;
  const fn=async(url,opt)=>{calls++;assert.equal(url.origin,'https://www.simbrief.com');assert.equal(url.searchParams.get('username'),'a&b');
    assert.equal(url.searchParams.get('client'),'LAT-Copilote-0.6');assert.equal(url.searchParams.get('json'),'v2');assert.equal(opt.redirect,'error');
    return {ok:true,headers:new Map(),body:(async function*(){yield Buffer.from(JSON.stringify(ofp()));})()};};
  const p=await fetchOFP('a&b',fn,()=>T);assert.equal(p.callsign,'LAT123');assert.equal(calls,1);
  await assert.rejects(()=>fetchOFP('12345678',fn,()=>T));
  await assert.rejects(()=>fetchOFP('123',async()=>({ok:true,headers:new Map(),body:(async function*(){yield Buffer.alloc(4*1024*1024+1);})()}),()=>T));
  await assert.rejects(()=>fetchOFP('123',async()=>({ok:false}),()=>T));
});
test('PMDG identity on fresh exact model and vendor only, generic indication not vendor FMS',()=>{
  assert.equal(identifyPMDG('PMDG Boeing 777-300ER Air France',T,T),true);
  assert.equal(identifyPMDG('PMDG B77W',T,T),true);
  for(const name of ['PMDG 777-200ER','PMDG 777F','PMDG 777-300','Boeing 777-300ER','PMDG 777-300ER Fenix A320','PMDG 777-300ER 777-200LR'])
    assert.equal(identifyPMDG(name,T,T),false,name);
  assert(is777Title('PMDG 777-300ER Fenix'));
  assert.equal(identifyPMDG('PMDG 777-300ER',T-1501,T),false);
  const v=pmdgView(frame(T,{title:'PMDG B77W',alt:Infinity,gearPos:2}),T);
  assert.equal(v.alt,null);assert.equal(v.gearPos,null);assert.match(v.sdk,/aucune commande/);
  assert.equal(pmdgView(frame(T,{title:'PMDG B77W',paused:true}),T),null);
});
test('monitor requires opt-in, exact flight and live rotation plus allowed controller',()=>{
  const h=harness(),a=h.a;
  assert.equal(a.view().active,false);assert.equal(a.view().eligible,true);
  a.controller(false);assert(!a.arm());a.controller(true);assert(a.arm());
  a.observeATC(st(T,{plan:{...id,generatedAt:T-1000}}));assert.equal(a.view().active,false);
  h.feed();assert(a.view().eligible&&!a.view().active);
  assert(a.arm());a.observeATC(st(T,{snapshot:{rotation:5,telemetryFresh:true,observedAt:T}}));assert(!a.view().active);
  assert(!atcIdentity(st(T,{snapshot:{rotation:null,telemetryFresh:true,observedAt:T}}),T));
  h.feed();assert(a.arm());h.advance(1501);assert(!a.view().active);
  assert(!a.view().eligible);
});
test('departure omission requires sustained distinct fresh observations, dedupe and clear on new clearance',()=>{
  const h=harness(), a=h.a;assert(a.arm());
  for(let i=0;i<5;i++){h.advance(1000);h.feed();}
  assert.equal(a.view().notices.length,1);assert.match(a.view().notices[0],/Train central indiqué/);
  h.advance(1000);h.feed({gearPos:.1});assert.equal(a.view().notices.length,0);
  for(let i=0;i<5;i++){h.advance(1000);h.feed();}
  assert.equal(a.view().notices.length,0,'same clearance cannot repeat');
  h.advance(1000);h.feed({}, {initialClearanceAudio:{id:'new',at:h.now,status:'pending',mode:null,clearedFt:7000}});
  assert(!a.view().clearanceAvailable);
  a.observeATC(null);assert(!a.view().active);
});
test('descent advisory only structured immediate altitude, not FL, discretion, stale or approach',()=>{
  const h=harness(),a=h.a;const descent=more=>({phase:'descent',clearedFt:4000,clearedLevel:null,arrQnh:1012,descentClearance:{ft:4000,mode:'immediate',at:T},...more});
  h.feed({alt:3000,vs:-300},descent());assert(a.arm());
  for(let i=0;i<5;i++){h.advance(1000);h.feed({alt:3000,vs:-300},descent());}
  assert.equal(a.view().notices.length,1);assert.match(a.view().notices[0],/calage altimétrique \(non vérifié\)/);
  for(const unsafe of [descent({clearedLevel:40}),descent({descentClearance:{ft:4000,mode:'discretion',at:T}}),descent({phase:'approach'}),descent({arrQnh:null}),descent({runwayAssignment:{dep:{...id,rwy:'26R'},arr:{...id,rwy:'04L',status:'expected'},arrivalUnavailable:{...id,rwy:'04L'}}}),descent({expect:{kind:'level'}})]){
    h.feed({alt:3000,vs:-300},unsafe);assert.equal(a.view().notices.length,0);assert(!a.view().clearanceAvailable);
  }
  assert.equal(clearance(st(T,{runwayAssignment:{dep:{...id,generatedAt:T-1000,rwy:'26R'}}}),id),null);
});
test('A350 V2 manual observation only at parking, no proprietary FMS or automatic value',()=>{
  let t=T;const a=new Assist(()=>t);const f=ground(t,{title:'iniBuilds A350-900 V2'});
  a.observe(f,'a350-candidate');assert(!a.recordFms({state:'visible',distance:'12'}));
  a.observe(f,'a350-confirmed');assert(parked(f));assert(a.view().fmsAvailable);
  assert(a.recordFms({state:'visible',distance:'12.5'}));assert.deepEqual(a.view().fms,{source:'pilot-manual',state:'visible',distanceNm:12.5,at:t,automaticRead:false});
  assert(!a.recordFms({state:'visible',distance:'-1'}));assert(a.recordFms({state:'unavailable',distance:''}));assert.equal(a.view().fms.distanceNm,null);
  t+=1501;assert(!a.view().fmsAvailable);assert.equal(a.view().fms,null);
  a.observe(frame(t,{title:'iniBuilds A350-900 V2',epoch:2}),'a350-confirmed');assert(!a.recordFms({state:'visible',distance:'1'}));
});
test('briefing cannot replay same OFP or stale plan; no monitor bound to wrong aircraft type',()=>{
  let t=T;const a=new Assist(()=>t);a.load(parseOFP(ofp(),t));assert(a.canSpeak());assert(a.markSpoken());assert(!a.markSpoken());
  a.clear();a.load(parseOFP(ofp(),t));assert(!a.canSpeak());
  a.controller(true);a.observe(frame(t,{title:'PMDG B77W'}),'pmdg-readonly');a.observeATC(st(t));assert(!a.arm());
  t+=12*3600*1000+1;assert(a.view().stale);assert(!a.canSpeak());assert.equal(a.view().briefing,null);
});
