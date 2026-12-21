'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const {Debrief,LIMIT,HISTORY}=require('../src/core/debrief');
const fixture=(file=null)=>{
  let now=Date.now();
  const cp=new EventEmitter();cp.phase=null;cp.paused=false;
  const d=new Debrief({file,now:()=>now});d.attach(cp);
  const state=(onGround=true, alt=100, demo=false,recognized=true)=>{
    now+=200;return d.observe({onGround,alt,t:now,title:'Fenix A320',x:10,y:20},{demo,recognized});
  };
  const phase=p=>{cp.phase=p;cp.emit('phase',{phase:p});};
  return {d,cp,state,phase,advance:ms=>{now+=ms;}};
};
test('real report only starts from valid state; observed arrival and rotation stay separate',()=>{
 const f=fixture();f.phase('PARKED');assert.equal(f.d.snapshot().current,null);
 f.state();f.phase('PARKED');f.state();f.phase('TAXI_OUT');
 f.cp.emit('bubble',{kind:'atc',fr:'sensitive radio transcript'});
 f.cp.emit('bubble',{kind:'warn',fr:'Alerte approche'});
 f.state(false,200);f.phase('CLIMB');f.state(false,600);f.phase('APPROACH');f.state(true,100);f.phase('LANDING');
 f.state();f.phase('TAXI_IN');f.phase('PARKED');
 let r=f.d.snapshot().current;assert.equal(r.arrivalObserved,true);assert.ok(r.parkedAt);assert.equal(r.events.filter(e=>e.type==='warning').length,1);
 assert.ok(!JSON.stringify(r).includes('sensitive'));assert.ok(!JSON.stringify(r).includes('"title"'));
 f.cp.emit('rotation',{});const s=f.d.snapshot();assert.equal(s.history.length,1);assert.equal(s.history[0].reason,'completed');assert.notEqual(s.current.id,r.id);assert.equal(s.current.startedPhase,'PARKED');
});
test('checklist statuses and narrow action logs preserve proof levels and no clear data',()=>{
 const f=fixture();f.state();f.phase('APPROACH');
 f.cp.emit('checklist',{id:'landing',name:'Landing',items:[{c:'Gear',result:'warn',verification:'mismatch'},{c:'Flaps',result:null}]});
 f.cp.emit('checklist',{id:'landing',name:'Landing',items:[{c:'Gear',result:'ok',verification:'verified'},{c:'Flaps',result:'manual',verification:'unknown'}],done:true});
 f.d.gesture('Geste : landingLights → on OK');f.d.gesture('Autobrake LO : voyant confirmé.');f.d.gesture('Geste : transpondeur 1234 OK (test)');
 f.d.gesture('API password abc123');f.cp.emit('bubble',{kind:'info',fr:'Données à exclure'});
 const r=f.d.snapshot().current;
 for(const expected of ['mismatch','verified','manual','terminée'])assert(r.events.some(e=>e.type==='checklist'&&e.result===expected));
 assert(r.events.some(e=>e.type==='command'&&e.result.includes('non vérifié')));
 assert.equal(r.events.filter(e=>e.type==='verified').length,2);
 for(const secret of ['1234','abc123','Données à exclure'])assert(!JSON.stringify(r).includes(secret));
});
test('demo stays separate and unsaved; bounded history survives restart',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'copilote-debrief-'));try{
 const file=path.join(tmp,'debriefs.json');const f=fixture(file);
 f.state(true,100,true);f.phase('TAKEOFF');f.cp.emit('bubble',{kind:'warn',fr:'démo'});
 f.d.finish('demo');assert.equal(f.d.snapshot().lastDemo.mode,'demo');assert.equal(fs.existsSync(file),false);
 for(let i=0;i<HISTORY+2;i++){f.state();f.phase('TAKEOFF');f.state(false,200);f.phase('CLIMB');f.d.finish('closed');}
 const stored=JSON.parse(fs.readFileSync(file));assert.equal(stored.history.length,HISTORY);assert(stored.history.every(r=>r.mode==='real'));assert(!JSON.stringify(stored).includes('démo'));
 const resumed=new Debrief({file});assert.equal(resumed.snapshot().history.length,HISTORY);
 }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('stale or unrecognized samples and cancelled flight never claim completion',()=>{
 const f=fixture();f.state();f.phase('TAKEOFF');f.advance(6000);f.cp.emit('bubble',{kind:'warn',fr:'Stale'});
 f.state(true,100,false,false);let r=f.d.snapshot().history[0];assert.equal(r.reason,'interrupted');assert.equal(r.arrivalObserved,false);assert(!r.events.some(e=>e.detail==='Stale'));
 f.state();f.phase('TAKEOFF');f.d.finish('cancelled');r=f.d.snapshot().history[0];assert.equal(r.reason,'cancelled');assert.equal(r.parkedAt,null);
});
test('bound events and mark truncation explicitly',()=>{
 const f=fixture();f.state();f.phase('TAKEOFF');
 for(let i=0;i<LIMIT+2;i++)f.cp.emit('bubble',{kind:'callout',fr:String(i)});
 const r=f.d.snapshot().current;assert.equal(r.events.length,LIMIT);assert.equal(r.truncated,3);
});
