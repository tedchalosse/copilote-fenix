'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {proof}=require('../src/core/fcu-appr-proof');
const {Copilot}=require('../src/core/copilot');
const {Aircraft}=require('../src/core/aircraft');
const profile=require('../src/profiles/fenix-a320.json');
const plan={callsign:'LAT5813',origin:'EDDB',dest:'LFPG'};
const st={app:'ATC',plan,phase:'approach',expect:null,arrRwy:'26L',runwayAssignment:{arr:{...plan,status:'approach',rwy:'26L',generatedAt:44}}};
const sample=(t,patch={})=>({t,agl:3500,ias:180,vs:-100,onGround:false,title:'Fenix A320',appr:{t,locLamp:1,apprLamp:0,counter:42,power:1,captured:1,navLock:1,gpsNav1:0,hasLoc:1,hasGs:1,cdi:8,runway:26,designator:1,airport:'LFPG',...patch}});
test('LOC capturé confirmé par télémétrie concordante et clairance ILS; rejette armement seul, LOC sans GS, autre piste, APPR déjà actif et données périmées',()=>{
 const t=Date.now();assert(proof(sample(t),st,t,t));
 for(const patch of [{captured:0},{locLamp:0},{hasGs:0},{gpsNav1:1},{cdi:50},{apprLamp:1},{airport:'LFPO'},{designator:2},{counter:43}])assert.equal(proof(sample(t,patch),st,t,t),null);
 assert.equal(proof(sample(t-3000),st,t,t),null);
 assert.equal(proof({...sample(t),vs:1200},st,t,t),null);
 assert.equal(proof({...sample(t),onGround:true},st,t,t),null);
 assert.equal(proof({...sample(t),title:'Generic A320'},st,t,t),null);
 assert.equal(proof(sample(t),{...st,expect:true},t,t),null);
 assert.equal(proof(sample(t),{...st,runwayAssignment:{arr:{...st.runwayAssignment.arr,status:'expected'}}},t,t),null);
});
test('question après plusieurs relevés, accord par défaut et annulation si LOC perdu',async()=>{
 const q=[],actions=[];
 const co=new Copilot({profile,aircraft:{setFcuAppr:async valid=>{if(valid())actions.push('APPR');return true;}},settings:{atcMode:'atclat',timeoutSec:9}});
 co.phase='APPROACH';co.atcLat=st;co.atcLatRecu=Date.now();
 co.ask=(id,en,fr,options)=>q.push(options);
 const t=Date.now()-1050;
 for(const n of [0,500,1050]){co.state=sample(t+n);co._maybeFcuAppr(co.state);}
 assert.equal(q.length,1);assert.equal(q[0].auto,true);assert.equal(q[0].valid(),true);
 await q[0].onYes();assert.deepEqual(actions,['APPR']);
 co._maybeFcuAppr(co.state);assert.equal(q.length,1,'no repeat');
 co.state=sample(Date.now(),{captured:0});assert.equal(q[0].valid(),false);
 await q[0].onYes();assert.deepEqual(actions,['APPR']);
});
test('APPR déjà armé ou option automatique décochée : aucun appui par défaut',()=>{
 const q=[];const co=new Copilot({profile,aircraft:{},settings:{atcMode:'atclat',auto:{fcuAppr:false}}});
 co.phase='APPROACH';co.atcLat=st;co.atcLatRecu=Date.now();co.ask=(id,en,fr,o)=>q.push(o);
 const t=Date.now()-1050;
 for(const n of [0,500,1050]){co.state=sample(t+n,{apprLamp:1});co._maybeFcuAppr(co.state);}
 assert.equal(q.length,0);
 for(const n of [0,500,1050]){co.state=sample(t+n);co._maybeFcuAppr(co.state);}
 assert.equal(q.length,1);assert.equal(q[0].auto,false);
});
test('FCU APPR un seul appui compteur puis relâché et voyant confirmé; pas de toggle à l’aveugle',async t=>{
 const writes=[], sim={appr:{t:Date.now(),counter:42,power:1,locLamp:1,apprLamp:0},
  writeLvar(name,value){writes.push([name,value]);this.appr.counter=value;if(value===43)this.appr.apprLamp=1;this.appr.t=Date.now();}};
 const timer=setInterval(()=>sim.appr.t=Date.now(),100);t.after(()=>clearInterval(timer));
 const ac=new Aircraft({profile,sim});
 assert.equal(await ac.setFcuAppr(()=>true),true);
 assert.deepEqual(writes,[['S_FCU_APPR',43],['S_FCU_APPR',44]]);
 assert.equal(await ac.setFcuAppr(()=>true),false);assert.equal(writes.length,2);
 sim.appr.apprLamp=0;sim.appr.counter=45;
 assert.equal(await ac.setFcuAppr(()=>true),false);assert.equal(writes.length,2);
});
