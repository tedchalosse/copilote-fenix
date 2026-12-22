'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {Sim,SIMVARS,A350_LIGHT_VARS}=require('../src/core/sim');
const TITLE='iniBuilds Airbus A350-900 V2';
function fixture(){
  const req=[],defs=[],mapped=[],sent=[],subs=new Map(),writes=[];
  const h=new EventEmitter();
  Object.assign(h,{
    addToDataDefinition(id,name){defs.push({id,name});},
    requestDataOnSimObject(id,def){req.push({id,def});},
    mapClientEventToSimEvent(id,name){mapped.push({id,name});},
    transmitClientEvent(...args){sent.push(args);},
    setDataOnSimObject(...args){writes.push(args);},
    subscribeToSystemEvent(id,n){subs.set(n,id);},
  });
  const s=new Sim(()=>{}, {isFenixTitle:t=>t.startsWith('Fenix'),isA350Title:t=>t===TITLE});
  s.handle=h;s.connected=true;s._define();s._subscribeIdentityEvents(h);
  const base={gs:0,ias:0,agl:0,onGround:1,parkBrake:1,eng1:0,eng2:0,navRaw:0,mask:0,navExists:1};
  const packet=(p,vars,over={},title=TITLE)=>{const a=vars.map(([key])=>({...base,...over})[key]??0);
    s._onData({requestID:p.id,defineID:p.def,data:{readFloat64:()=>a.shift(),readString256:()=>title}});};
  const last=def=>req.filter(r=>r.def===def).at(-1);
  const generic=(over={},title=TITLE)=>{s._request();packet(last(7),SIMVARS,over,title);};
  const lights=(over={},title=TITLE)=>packet(last(8),A350_LIGHT_VARS,over,title);
  const poll=(over={})=>{generic(over);lights(over);};
  const sys=(n,data)=>h.emit('event',{clientEventId:subs.get(n),data});
  return {s,h,req,defs,mapped,sent,writes,last,packet,generic,lights,poll,sys};
}
function fakeTime(run){const real=Date.now;let t=100000;Date.now=()=>t;try{return run(ms=>{t+=ms;});}finally{Date.now=real;}}
test('NAV explicit session, same-frame 3 samples and parked engine-off brake proof, no Fenix or other event',()=>fakeTime(advance=>{
  const f=fixture(),s=f.s;
  f.generic();const e=s.epoch;
  assert.equal(f.defs.some(d=>d.id===8),false);
  assert.throws(()=>s.setA350Light(e,'nav',true));
  assert.equal(s.enableA350GroundLights(e,'Wrong'),false);
  assert.equal(s.enableA350GroundLights(e,TITLE),true);
  assert.equal(s.getA350LightStatus(e),null);
  assert(f.defs.some(d=>d.name==='ELECTRICAL CIRCUIT EXISTS:20'));
  f.poll();advance(250);f.poll();
  assert.throws(()=>s.setA350Light(e,'nav',true));
  advance(250);f.poll();
  assert.equal(s.setA350Light(e,'nav',false),false);
  assert.throws(()=>s.setA350Light(e,'taxi',true));
  assert.throws(()=>s.setA350Light(e,'logo',true));
  assert.throws(()=>s.setA350Light(e,'nav',1));
  assert.equal(s.setA350Light(e,'nav',true),true);
  assert.deepEqual(f.mapped,[{id:8201,name:'NAV_LIGHTS_ON'}]);
  assert.equal(f.sent.length,1);assert.equal(f.sent[0][2],0);
  assert.equal(f.writes.length,0);
  assert(f.defs.every(d=>!d.name.startsWith('L:')));
  f.poll({navRaw:0,mask:0});advance(250);f.poll();advance(250);f.poll();
  assert.throws(()=>s.setA350Light(e,'nav',true),/déjà tentée/);
  assert.equal(f.sent.length,1);
}));
test('No write with unknown light, absent circuit, mismatched mask, movement, engine, park brake or stale frame',()=>fakeTime(advance=>{
  for(const override of [{navExists:0},{navRaw:1,mask:0},{navRaw:NaN},{gs:2},{ias:4},{agl:20},{eng1:1},{eng2:1},{parkBrake:0},{onGround:0}]){
    const f=fixture(),s=f.s;f.generic();const e=s.epoch;s.enableA350GroundLights(e,TITLE);
    f.poll(override);advance(250);f.poll(override);advance(250);f.poll(override);
    assert.throws(()=>s.setA350Light(e,'nav',true));
    assert.equal(f.sent.length,0);
  }
  const f=fixture(),s=f.s;f.generic();const e=s.epoch;s.enableA350GroundLights(e,TITLE);
  f.poll();advance(250);f.poll();advance(250);f.poll();advance(1600);
  assert.throws(()=>s.setA350Light(e,'nav',true));assert.equal(f.sent.length,0);
}));
test('Pending old light readback discarded after send and identity/pause invalidates consent',()=>fakeTime(advance=>{
  const f=fixture(),s=f.s;f.generic();const e=s.epoch;s.enableA350GroundLights(e,TITLE);
  f.poll();advance(250);f.poll();advance(250);f.poll();
  f.generic();const old=f.last(8);const before=s.getA350LightStatus(e).sequence;
  assert.equal(s.setA350Light(e,'nav',true),true);
  f.packet(old,A350_LIGHT_VARS,{navRaw:1,mask:1});
  assert.equal(s.getA350LightStatus(e).sequence,before);
  advance(250);f.poll({navRaw:1,mask:1});
  assert.equal(s.getA350LightStatus(e).nav,true);
  assert(s.getA350LightStatus(e).sequence>before);
  f.sys('Pause_EX1',4);assert.equal(s.getA350LightStatus(e),null);
  f.sys('Pause_EX1',0);f.generic();assert.throws(()=>s.setA350Light(s.epoch,'nav',false));
  assert.equal(f.sent.length,1);
  const newEpoch=s.epoch;s.enableA350GroundLights(newEpoch,TITLE);
  f.generic();const old2=f.last(8);f.generic({},'Fenix A320');
  f.packet(old2,A350_LIGHT_VARS,{navRaw:1,mask:1});
  assert.equal(s.getA350LightStatus(newEpoch),null);
  assert.equal(s.enableA350GroundLights(s.epoch,'Fenix A320'),false);
}));
test('Bounded qualification ON/OFF then preparation ON only after fresh opposite readback',()=>fakeTime(advance=>{
  const f=fixture(),s=f.s;f.generic();const e=s.epoch;s.enableA350GroundLights(e,TITLE);
  const settle=on=>{for(let i=0;i<3;i++){advance(250);f.poll({navRaw:Number(on),mask:Number(on)});}};
  settle(false);assert.equal(s.setA350Light(e,'nav',true),true);
  settle(true);assert.equal(s.setA350Light(e,'nav',false),true);
  settle(false);assert.equal(s.setA350Light(e,'nav',true),true);
  settle(true);assert.throws(()=>s.setA350Light(e,'nav',false),/déjà tentée/);
  assert.deepEqual(f.sent.map(x=>x[1]),[8201,8202,8201]);
}));
test('Manual evidence only explicit, fixed group, same-frame identity, sanitized finite read-only values',async()=>{
  const f=fixture(),s=f.s;f.generic();const e=s.epoch;
  assert(f.defs.every(d=>d.id<20));
  const pending=s.readA350ManualEvidence(e,'flaps');
  const req=f.last(21);
  assert.deepEqual(await s.readA350ManualEvidence(e,'apu'),{status:'busy',kind:'apu',values:{}});
  const emit=(p,values,title=TITLE)=>f.h.emit('simObjectData',{requestID:p.id,defineID:p.def,data:{readFloat64:()=>values.shift(),readString256:()=>title}});
  emit({...req,id:req.id+1},[4]);
  emit(req,[2]);
  const result=await pending;
  assert.deepEqual(result.values,{flapsHandleIndex:2});
  assert.equal(result.status,'observed');assert.equal(result.title,undefined);
  const a=s.readA350ManualEvidence(e,'fcu');emit(f.last(23),[NaN,400]);
  assert.deepEqual((await a).values,{altitude:null,heading:null});
  const b=s.readA350ManualEvidence(e,'gear');emit(f.last(22),[-1,.75]);
  assert.deepEqual((await b).values,{gearHandle:true,gearCenter:.75});
  const c=s.readA350ManualEvidence(e,'apu');emit(f.last(25),[1,.9]);
  assert.deepEqual((await c).values,{apuSwitch:true,apuRpm:.9});
  assert.equal((await s.readA350ManualEvidence(e,'L:private')).status,'unsupported');
  const d=s.readA350ManualEvidence(e,'nav');f.sys('Pause_EX1',4);
  assert.deepEqual(await d,{status:'identity-changed',kind:'nav',values:{}});
  assert.equal(f.h.listenerCount('simObjectData'),0);
  assert.equal(f.sent.length,0);assert.equal(f.writes.length,0);
});
