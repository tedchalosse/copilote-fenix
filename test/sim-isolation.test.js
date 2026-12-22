'use strict';
// SimConnect identity isolation for production copilot. No MSFS, Fenix or network.
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {Sim,SIMVARS}=require('../src/core/sim');

function fixture(){
  const req=[],defs=[],writes=[],events=[],subscriptions=new Map(),inputRequests=[];
  const h=new EventEmitter();
  Object.assign(h,{
    addToDataDefinition(id,name){defs.push({id,name});},
    requestDataOnSimObject(id,def){req.push({id,def});},
    setDataOnSimObject(...args){writes.push(args);},
    mapClientEventToSimEvent(){},
    transmitClientEvent(...args){events.push(args);},
    subscribeToSystemEvent(id,n){subscriptions.set(n,id);},
    enumerateInputEvents(id){inputRequests.push(id);},
    getInputEvent(){throw Error('must never read an unvalidated event');},
  });
  const s=new Sim(()=>{}, {isFenixTitle:t=>/^Fenix A320\b/.test(t),isA350Title:t=>/^A350-900\b/.test(t)});
  s.setLvars(['S_FCU_ALTITUDE','S_MIP_GEAR']);
  s.handle=h;s.connected=true;s._define();s._subscribeIdentityEvents(h);
  const generic=[],details=[],identity=[];
  s.on('genericState',f=>generic.push(f));s.on('state',f=>details.push(f));s.on('identity',f=>identity.push(f));
  const packet=(p,title,extra=[],numbers=SIMVARS.map(([k])=>['onGround','parkBrake','eng1','eng2'].includes(k)?1:100))=>{
    const ds=[...numbers,...extra];
    s._onData({requestID:p.id,defineID:p.def,data:{readFloat64:()=>{if(!ds.length)throw Error('truncated');return ds.shift();},readString256:()=>title}});
  };
  const last=def=>req.filter(r=>r.def===def).at(-1);
  const genericPoll=title=>{s._request();const r=last(7);packet(r,title);return r;};
  const fenixPoll=title=>{genericPoll(title);const r=last(1);packet(r,title,[7,8]);return r;};
  const system=(name,data)=>h.emit('event',{clientEventId:subscriptions.get(name),data});
  const loaded=(name)=>h.emit('eventFilename',{clientEventId:subscriptions.get(name),fileName:'private-local-path'});
  return {s,h,req,defs,events,writes,subscriptions,generic,details,identity,packet,last,genericPoll,fenixPoll,system,loaded,inputRequests};
}
test('generic A350/unknown telemetry is same-frame titled and does not define or request Fenix LVARs',()=>{
  const f=fixture();
  f.genericPoll('iniBuilds Airbus A350-900 V2');
  f.genericPoll('Unidentified');
  assert.equal(f.generic.length,2);
  assert.equal(f.generic[0].title,'iniBuilds Airbus A350-900 V2');
  assert.equal(f.generic[0].detailed,false);
  assert.equal(Object.hasOwn(f.generic[0],'lv'),false);
  assert.equal(f.generic[0].onGround,true);
  assert.equal(f.generic[0].enginesRunning,2);
  assert.equal(f.details.length,0);
  assert(f.req.every(r=>r.def===7));
  assert(f.defs.every(d=>!d.name.startsWith('L:')));
  assert.equal(f.s.canWriteFenix(),false);
  assert.throws(()=>f.s.writeLvar('S_FCU_ALTITUDE',5),/interdite/);
  assert.throws(()=>f.s.sendEvent('XPNDR_SET',1000),/interdit/);
  assert.equal(f.writes.length,0);assert.equal(f.events.length,0);
  assert.deepEqual(f.s.inputDiagnostics(),{supported:true,enumerationPerformed:false,readOnly:true,reason:'API disponible ; aucun événement avion validé.'});
});
test('Fenix requires complete fresh title-matched detail and epoch; switching does not request controls or emit detailed',()=>{
  const f=fixture();
  f.genericPoll('Fenix A320 Test');
  const first=f.last(1);
  assert.equal(f.s.canWriteFenix(),false);
  f.packet(first,'Fenix A320 Test',[4,5]);
  assert.equal(f.details.length,1);
  const epoch=f.s.epoch;
  assert.equal(f.s.canWriteFenix(epoch),true);
  assert.equal(f.s.state.lv.S_MIP_GEAR,5);
  f.s.writeLvar('S_FCU_ALTITUDE',9,epoch);
  f.s.sendEvent('XPNDR_SET',1000,epoch);
  assert.equal(f.writes.length,1);assert.equal(f.events.length,1);
  f.genericPoll('Fenix A320 Test');
  const stale=f.last(1);
  f.genericPoll('A350-900');
  assert.equal(f.s.canWriteFenix(epoch),false);
  assert.equal(f.s.readLvar('S_MIP_GEAR'),null);
  const count=f.req.filter(r=>r.def===1).length;
  f.genericPoll('A350-900');
  assert.equal(f.req.filter(r=>r.def===1).length,count);
  f.packet(stale,'Fenix A320 Test',[99,99]);
  assert.equal(f.details.length,1);
  f.fenixPoll('Fenix A320 Test');
  assert.equal(f.details.length,2);
  assert.equal(f.s.canWriteFenix(epoch),false);
  assert.equal(f.s.canWriteFenix(f.s.epoch),true);
  assert.throws(()=>f.s.writeLvar('S_MIP_GEAR',1,epoch),/interdite/);
});
test('mismatched detail, loading events, pause and stale/incomplete responses cannot restore a previous session',()=>{
  const f=fixture();
  f.fenixPoll('Fenix A320 Test');
  assert.equal(f.s.canWriteFenix(),true);
  f.genericPoll('Fenix A320 Test');
  let detail=f.last(1);
  f.packet(detail,'A350-900',[4,5]);
  assert.equal(f.s.canWriteFenix(),false);
  assert.equal(f.s.title,'');
  f.fenixPoll('Fenix A320 Test');
  const epoch=f.s.epoch;
  f.genericPoll('Fenix A320 Test');detail=f.last(1);
  f.loaded('AircraftLoaded');
  assert.equal(f.s.canWriteFenix(),false);
  assert.equal(f.s.title,'');
  assert(!JSON.stringify(f.identity).includes('private-local-path'));
  f.packet(detail,'Fenix A320 Test',[4,5]);
  assert.equal(f.s.canWriteFenix(),false);
  f.fenixPoll('Fenix A320 Test');
  assert.equal(f.s.canWriteFenix(),true);assert.equal(f.s.canWriteFenix(epoch),false);
  f.system('SimStop',0);
  assert.equal(f.s.canWriteFenix(),false);
  const oldCount=f.details.length;
  f.genericPoll('Fenix A320 Test');
  assert.equal(f.details.length,oldCount);
  f.system('SimStart',0);
  f.fenixPoll('Fenix A320 Test');
  assert.equal(f.s.canWriteFenix(),true);
  f.system('Pause_EX1',4);
  assert.equal(f.s.canWriteFenix(),false);
  f.genericPoll('Fenix A320 Test');
  assert.equal(f.s.canWriteFenix(),false);
  f.system('Pause_EX1',0);
  f.fenixPoll('Fenix A320 Test');
  assert.equal(f.s.canWriteFenix(),true);
  f.s.state.t-=2000;
  assert.equal(f.s.canWriteFenix(),false);
  f.genericPoll('Fenix A320 Test');detail=f.last(1);
  f.s._guardRequests.get(detail.id).at-=2000;
  f.packet(detail,'Fenix A320 Test',[4,5]);
  assert.equal(f.s.canWriteFenix(),false);
  f.genericPoll('Fenix A320 Test');detail=f.last(1);
  f.packet(detail,'Fenix A320 Test',[]); // not enough LVAR values
  assert.equal(f.s.canWriteFenix(),false);
});
test('out-of-order same-epoch frames cannot overwrite new generic or detailed evidence',()=>{
  const f=fixture();
  f.fenixPoll('Fenix A320 Test');
  f.s._request();const g1=f.last(7);
  f.s._request();const g2=f.last(7);
  f.packet(g2,'Fenix A320 Test');
  const n=f.generic.length;
  f.packet(g1,'Fenix A320 Test');
  assert.equal(f.generic.length,n);
  const d1=f.last(1);
  f.genericPoll('Fenix A320 Test');const d2=f.last(1);
  f.packet(d2,'Fenix A320 Test',[8,9]);
  f.packet(d1,'Fenix A320 Test',[1,2]);
  assert.equal(f.s.state.lv.S_MIP_GEAR,9);
});

test('generic SDK Bool -1 is true and missing engine evidence stays unknown',()=>{
  const f=fixture();
  f.s._request();const r=f.last(7);
  f.packet(r,'A350-900',[],SIMVARS.map(([k])=>{
    if(k==='eng2')return NaN;
    if(['onGround','parkBrake','eng1'].includes(k))return -1;
    return 100;
  }));
  const g=f.generic.at(-1);
  assert.equal(g.onGround,true);
  assert.equal(g.parkBrake,true);
  assert.equal(g.eng1,1);
  assert.equal(g.eng2,null);
  assert.equal(g.enginesRunning,null);
});

test('InputEvent explicit diagnostic uses zero-based paged name-only accumulation, not automatic queries or writes',async()=>{
  const f=fixture();
  f.genericPoll('A350-900');
  assert.equal(f.inputRequests.length,0);
  const p=f.s.enumerateInputsReadOnly(f.s.epoch);
  const id=f.inputRequests[0];
  const emit=(requestID,entryNumber,names)=>f.h.emit('inputEventsList',{requestID,entryNumber,outOf:2,arraySize:names.length,
    inputEventDescriptors:names.map(name=>({name,inputEventIdHash:123n,type:0}))});
  emit(id+1,0,['WrongRequest']);
  emit(id,1,['Zulu','/private/path']);
  emit(id,1,['DuplicatePage']);
  emit(id,0,['Alpha','Zulu','bad name']);
  assert.deepEqual(await p,{status:'enumerated',names:['Alpha','Zulu'],truncated:false});
  assert.equal(f.h.listenerCount('inputEventsList'),0);
  assert.equal(f.events.length,0);assert.equal(f.writes.length,0);
});
test('InputEvent diagnostic is discarded on load/epoch change, never enumerates in Fenix, rejects bad paging',async()=>{
  const f=fixture();
  f.fenixPoll('Fenix A320 Test');
  assert.equal((await f.s.enumerateInputsReadOnly(f.s.epoch)).status,'identity-changed');
  assert.equal(f.inputRequests.length,0);
  f.genericPoll('A350-900');
  const a=f.s.enumerateInputsReadOnly(f.s.epoch);
  assert.equal((await f.s.enumerateInputsReadOnly(f.s.epoch)).status,'busy');
  f.loaded('AircraftLoaded');
  assert.deepEqual(await a,{status:'identity-changed',names:[]});
  assert.equal(f.h.listenerCount('inputEventsList'),0);
  f.genericPoll('A350-900');
  const b=f.s.enumerateInputsReadOnly(f.s.epoch),id=f.inputRequests.at(-1);
  f.h.emit('inputEventsList',{requestID:id,entryNumber:2,outOf:2,arraySize:0,inputEventDescriptors:[]});
  assert.equal((await b).status,'invalid-data');
  f.h.enumerateInputEvents=undefined;
  assert.equal((await f.s.enumerateInputsReadOnly(f.s.epoch)).status,'not-supported');
});
test('InputEvent diagnostic times out and never exposes a partially paged list', {timeout: 5000}, async()=>{
  const f=fixture();
  f.genericPoll('A350-900');
  const p=f.s.enumerateInputsReadOnly(f.s.epoch),id=f.inputRequests[0];
  f.h.emit('inputEventsList',{requestID:id,entryNumber:0,outOf:2,arraySize:1,inputEventDescriptors:[{name:'PartialOnly'}]});
  const keepAlive=setInterval(()=>f.genericPoll('A350-900'),300);
  try{
    assert.deepEqual(await p,{status:'timeout',names:[]});
    assert.equal(f.h.listenerCount('inputEventsList'),0);
  }finally{clearInterval(keepAlive);}
});
