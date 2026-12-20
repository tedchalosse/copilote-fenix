'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Copilot}=require('../src/core/copilot');
const profile=require('../src/profiles/fenix-a320.json');
const old={plan:{callsign:'LAT5403',origin:'LFPG',dest:'EDDB'},phase:'parking'};
const newPlan=(t)=>({plan:{callsign:'LAT5813',origin:'EDDB',dest:'LFPG'},phase:'cleared',clearedFt:7000,depQnh:996,squawk:'1262',
 initialClearanceAudio:{id:'new-clearance',at:t,status:'complete',mode:'audio',depQnh:996,clearedFt:7000}});
function rig(phase='TAXI_IN'){
 const co=new Copilot({profile,aircraft:{qnhReady:()=>true,squawkIs:()=>true},settings:{atcMode:'atclat'}});
 co.phase=phase;co.state={onGround:true,gs:0,parkBrake:false,enginesRunning:0,t:Date.now()};
 co.view.fcuAlt=2000;
 co.setAtcLat(old);
 co.flight={realLanding:true,taxiFlowDone:true,beforePushDone:true,apuDepDone:true,takeoffAutobrake:{ready:true}};
 co.atcHandledFt=7000;co.atcHandledSquawk='1262';co.atcInitialAltitude='old-clearance';
 co.setAtcLat(null);
 return co;
}
const sample=(co,t,changes={})=>{
 co.atcLatRecu=t;
 co.state={...co.state,t,...changes};
 return co._maybeStartRotation(co.state,t);
};
test('Paris-Berlin puis Berlin-Paris: la reconnexion conserve le dernier OFP et la nouvelle clairance',()=>{
 const co=rig(),t=Date.now(),st=newPlan(t), asked=[],baro=[];
 co.ask=(id,en,fr,opt)=>asked.push({id,opt});co.departureBaro=async(q)=>baro.push(q);
 co.pending={id:'old-landing'};co.queue=[{id:'old-shutdown'}];
 co.setAtcLat(st);assert.equal(co.pending,null);assert.deepEqual(co.queue,[]);assert.equal(co.phase,'TAXI_IN');
 assert.equal(sample(co,t),false);assert.equal(sample(co,t+1000),false);
 assert.equal(sample(co,t+2000),true);assert.equal(co.phase,'PARKED');
 assert.deepEqual(co.flight,{});assert.equal(co.atcInitialCancelled,undefined);
 assert.equal(co.atcHandledSquawk,undefined);
 co.atcLatRecu=Date.now();
 co.setAtcLat(st);
 assert.deepEqual(baro,[996]);
 assert(asked.some(q=>q.id==='atc-alt-initial-new-clearance'));
 assert.equal(co.rotationCandidate,null);
 assert.equal(sample(co,t+3000),false);
});
test('reconnexion au même vol, même après interruption prolongée, jamais de réinitialisation',()=>{
 const co=rig(),t=Date.now();
 co.setAtcLat(old);
 assert.equal(co.rotationCandidate,undefined);
 assert.equal(sample(co,t),false);
 assert.equal(co.phase,'TAXI_IN');assert(co.flight.realLanding);
});
test('nouveau plan mais avion en mouvement, en vol ou données périmées : aucun réarmement',()=>{
 const co=rig(),t=Date.now();
 co.setAtcLat(newPlan(t));
 assert.equal(sample(co,t,{gs:10}),false);
 assert.equal(sample(co,t+1000,{gs:0,onGround:false}),false);
 assert.equal(sample(co,t+2000,{onGround:true,enginesRunning:2,parkBrake:false}),false);
 assert.equal(co._maybeStartRotation({...co.state,t:t-3000},t+2000),false);
 assert.equal(co.phase,'TAXI_IN');
 assert.equal(sample(co,t+3000,{enginesRunning:0}),false);
 assert.equal(sample(co,t+4000),false);assert.equal(sample(co,t+5000),true);
 assert.equal(co.phase,'PARKED');
});
test('GSX en repoussage ou plan sans correspondance aéroport : pas de transition forcée',()=>{
 const co=rig(),t=Date.now();
 co.setAtcLat({...newPlan(t),plan:{callsign:'OTHER',origin:'LFBO',dest:'LFPG'}});
 assert.equal(co.rotationCandidate,null);assert.equal(sample(co,t),false);
 const next=rig();next.setAtcLat(newPlan(t));next.gsx.pushStatus=4;
 assert.equal(sample(next,t),false);assert.equal(sample(next,t+1000),false);
 assert.equal(next.phase,'TAXI_IN');
});
test('phase approche restée affichée au sol : rotation autorisée seulement après arrêt confirmé',()=>{
 const co=rig('APPROACH'),t=Date.now();
 co.setAtcLat(newPlan(t));
 assert.equal(sample(co,t),false);assert.equal(sample(co,t+1000),false);assert.equal(sample(co,t+2000),true);
 assert.equal(co.phase,'PARKED');
});
