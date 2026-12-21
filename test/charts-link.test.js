'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {ChartsLink,parsePlan,readPlanFile,TTL_MS,MAX_AGE_MS,MAX_BYTES}=require('../src/core/charts-link');
const raw=(patch={})=>JSON.stringify({latChartsVersion:'0.4.0',source:'SimBrief OFP',route:[
  {id:'EDDB',lat:52.36,lon:13.50},{id:'KISUC',lat:52.07,lon:12.32},{id:'LFPG',lat:49.01,lon:2.55}],
  selectedProcedures:[
    {icao:'EDDB',kind:'SID',name:'KISUC1Q',runway:'06R',source:'DFS AIXM',legs:[]},
    {icao:'LFPG',kind:'STAR',name:'VEDUS9W',runway:'26L',source:'SIA',legs:[]},
    {icao:'LFPG',kind:'IAC',name:'ILS 26L',runway:'26L',source:'SIA',legs:[]}],...patch});
const identity={callsign:'LAT5813',origin:'EDDB',dest:'LFPG'};
function st({from=identity,generatedAt=1234,depRwy='06R',arrRwy='26L',sid='KISUC1Q',star='VEDUS9W',status='expected'}={}){
 const row={...from,generatedAt};
 return {app:'ATC',plan:from,phase:'cruise',depRwy,arrRwy,
   runwayAssignment:{dep:{...row,rwy:depRwy,sid},arr:{...row,rwy:arrRwy,star,status}}};
}
test('exact LAT Charts export: route and procedure labels only, no route/leg data retained',()=>{
 const p=parsePlan(raw({callsign:'FORGED',generatedAt:901}));
 assert.equal(p.version,'0.4.0');assert.equal(p.origin,'EDDB');assert.equal(p.dest,'LFPG');
 assert.deepEqual(Object.keys(p.procedures),['SID','STAR','IAC']);
 assert.equal(p.procedures.SID.rwy,'06R');
 assert.equal(p.callsign,undefined);assert.equal(p.route,undefined);assert.equal(p.procedures.IAC.legs,undefined);
 assert.throws(()=>parsePlan(raw({latChartsVersion:'9.0.0'})),/LAT Charts/);
 assert.throws(()=>parsePlan(raw({route:[{id:'EDDB',lat:null,lon:13.5},{id:'LFPG',lat:49,lon:2}]})),/Route/);
 const cases=JSON.parse(raw()).selectedProcedures;
 assert.throws(()=>parsePlan(raw({selectedProcedures:[{...cases[0],icao:'LFPG'}]})),/hors trajet/);
 assert.throws(()=>parsePlan(raw({selectedProcedures:[{...cases[0],runway:'99'}]})),/piste invalide/);
 assert.throws(()=>parsePlan(raw({selectedProcedures:[cases[0],cases[0]]})),/dupliquée/);
 assert.throws(()=>parsePlan(' '.repeat(MAX_BYTES+1)),/volumineux/);
});
test('fresh ATC: compare SID and associated STAR; NEVER assert IAC procedure name',()=>{
 let now=100000;
 const c=new ChartsLink({now:()=>now});c.load(parsePlan(raw()),now);
 assert.equal(c.view().status,'waiting');
 c.updateATC(st());let v=c.view();
 assert.equal(v.status,'partial');assert.equal(v.atcCallsign,'LAT5813');
 assert.equal(v.rows[0].level,'match');assert.match(v.rows[0].detail,/collationnement/);
 assert.equal(v.rows[1].level,'match');assert.match(v.rows[1].detail,/pas une clairance séparée/);
 assert.equal(v.rows[2].level,'partial');assert.equal(v.rows[2].atcName,null);assert.match(v.rows[2].detail,/non exposé/);
 c.updateATC(st({arrRwy:'26R',status:'approach'}));
 v=c.view();assert.equal(v.status,'mismatch');assert.equal(v.rows[2].level,'mismatch');
 assert.match(v.message,/suivre la clairance ATC/);
 c.updateATC(st({sid:'GERGA4B'}));assert.equal(c.view().rows[0].level,'mismatch');
 now+=TTL_MS+1;assert.equal(c.view().status,'waiting');assert.equal(c.view().rows[0].atcRwy,null);
});
test('rotation or different route invalidates a bound file, no automatic rebind',()=>{
 let now=100000;
 const c=new ChartsLink({now:()=>now});c.load(parsePlan(raw()),now);c.updateATC(st());assert.equal(c.view().status,'partial');
 c.updateATC(st({generatedAt:5678}));assert.equal(c.view().status,'stale');
 c.updateATC(st());assert.equal(c.view().status,'stale');
 c.load(parsePlan(raw()),now);assert.equal(c.view().status,'partial');
 c.updateATC(null);assert.equal(c.view().status,'waiting');
 c.updateATC(st({from:{...identity,callsign:'LAT5814'}}));assert.equal(c.view().status,'stale');
 c.load(parsePlan(raw()),now);assert.equal(c.view().status,'partial');
 c.updateATC(st({from:{...identity,dest:'LFPO'}}));assert.equal(c.view().status,'stale');
 now+=MAX_AGE_MS+1;c.load(parsePlan(raw()),100000);assert.equal(c.view().status,'stale');
});
test('wrong route, stale ATC, incompatible rows and unavailable arrival fail conservatively',()=>{
 let now=100000;
 const c=new ChartsLink({now:()=>now});c.load(parsePlan(raw()),now);
 c.updateATC(st({from:{...identity,dest:'LFPO'}}));assert.equal(c.view().status,'mismatch');
 const bad=st();bad.runwayAssignment.dep.generatedAt=555;
 c.updateATC(bad);assert.equal(c.view().status,'waiting');
 c.updateATC(st(),now-TTL_MS-1);assert.equal(c.view().status,'waiting');
 const missing=st();missing.arrRwy=null;missing.runwayAssignment.arr=null;
 missing.runwayAssignment.arrivalUnavailable={...identity,generatedAt:1234,rwy:'26L'};
 c.updateATC(missing);assert.equal(c.view().status,'mismatch');assert.match(c.view().rows[2].detail,/indisponible/);
 c.invalidate();assert.equal(c.view().status,'stale');
 c.clear();assert.equal(c.view().status,'empty');
});
test('bounded local JSON read, no arbitrary path/type/oversized file',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lat-charts-link-'));
 try{
   const file=path.join(dir,'LAT-Charts-EDDB-LFPG.json');await fs.writeFile(file,raw());
   const r=await readPlanFile(file);assert.equal(r.plan.dest,'LFPG');assert(Number.isFinite(r.modifiedAt));
   const c=new ChartsLink();await c.importFile(file);assert.equal(c.view().status,'waiting');
   await fs.writeFile(file,' '.repeat(MAX_BYTES+1));await assert.rejects(readPlanFile(file),/volumineux/);
   await assert.rejects(readPlanFile(path.join(dir,'foo.txt')), /JSON LAT Charts/);
 }finally{await fs.rm(dir,{recursive:true,force:true})}
});
