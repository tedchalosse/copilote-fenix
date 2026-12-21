'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Aircraft}=require('../src/core/aircraft');
const {Copilot}=require('../src/core/copilot');
const {DemoFlight}=require('../src/core/demo');
const profile=require('../src/profiles/fenix-a320.json');
function rig(phase='APPROACH'){
 const demo=new DemoFlight(), writes=[], spoken=[];
 const write=demo.write.bind(demo);demo.write=(k,v)=>{writes.push([k,v]);write(k,v)};
 const ac=new Aircraft({profile});ac.demo=demo;
 const co=new Copilot({profile,aircraft:ac,settings:{watchMcdu:false,auto:{flows:false}},settleMs:0});
 co.phase=phase;co.state={title:'Fenix A320',onGround:false,gs:150,ias:150,vs:-700,agl:900,alt:1000,enginesRunning:2,n1_1:40,n1_2:40,lv:demo.lv,t:Date.now()};
 co.view=co._buildView(co.state);co.on('bubble',v=>spoken.push(v));
 return {co,ac,demo,writes,spoken};
}
test('positions vérifiées : aucune écriture si déjà réglé, inconnu ou contexte annulé',async()=>{
 const{ac,demo,writes}=rig();
 const nose='S_OH_EXT_LT_NOSE';
 assert(await ac.setVerified('noseLight','off'));assert.deepEqual(writes,[]);
 assert(await ac.setVerified('noseLight','taxi'));assert.deepEqual(writes,[[nose,1]]);
 assert(await ac.setVerified('noseLight','taxi'));assert.deepEqual(writes,[[nose,1]]);
 delete demo.lv[nose];assert.equal(await ac.setVerified('noseLight','off'),false);
 demo.lv[nose]=1;assert.equal(await ac.setVerified('noseLight','off',()=>false),false);
 assert.deepEqual(writes,[[nose,1]]);
});
test('go-around confirmé : aucun ancien geste et cycle approche/atterrissage réarmé',()=>{
 const{co,spoken}=rig();
 co.flight={minAgl:350,apprActivated:true,c1000:true,config1500:true,fcuApprEvidence:{},realLanding:true,descentArmed:{ft:3000},tdT:1,rev:true};
 co.atcLat={clearedFt:3000};
 co.pending={id:'gear-down',en:'Gear down?',onYes:()=>assert.fail('stale')};
 co.queue=[{id:'flaps-3-dn'},{id:'fcu-appr-old'}];
 co.state={...co.state,agl:800,vs:1100,n1_1:70,n1_2:70,t:Date.now()};
 co._updatePhase(co.state);assert.equal(co.phase,'APPROACH');
 co.timers.hold_ga=Date.now()-4000;
 co._updatePhase(co.state);assert.equal(co.phase,'CLIMB');
 assert.equal(co.pending,null);assert.deepEqual(co.queue,[]);
 assert.equal(co.flight.c1000,undefined);assert.equal(co.flight.realLanding,undefined);assert.equal(co.flight.descentArmed,undefined);
 assert.equal(co.flight.goAroundCount,1);assert.equal(co.atcHandledFt,3000);
 assert.equal(spoken.filter(x=>x.en==='Go around').length,1);
 clearTimeout(co.timers.next);
});
test('un rebond ou remontée momentanée ne déclenche pas de remise de gaz',()=>{
 const{co}=rig('LANDING');
 for(let i=0;i<5;i++){co.state={...co.state,agl:20+i,vs:150,ias:135};co._updatePhase(co.state);}
 assert.equal(co.phase,'LANDING');assert.equal(co.flight.goAroundCount,undefined);
});
test('changement de piste annule ancienne approche sans écriture de commande',()=>{
 const{co,writes,spoken}=rig();
 const plan={callsign:'LAT1',origin:'LFPG',dest:'EDDB'};
 const st={plan,phase:'approach',arrRwy:'24L'};
 co.setAtcLat(st);co.flight.fcuApprOffer='old';co.flight.fcuApprEvidence={};
 co.pending={id:'fcu-appr-old',en:'Arm?',onYes:()=>assert.fail('stale')};
 co.queue=[{id:'flaps-2-dn'},{id:'unrelated'}];
 co.setAtcLat({...st,arrRwy:'24R'});
 assert.equal(co.pending,null);assert.deepEqual(co.queue,[{id:'unrelated'}]);
 assert.equal(co.flight.fcuApprOffer,undefined);assert.equal(co.flight.approachRevision,1);assert.deepEqual(writes,[]);
 assert(spoken.some(b=>b.fr.includes('24L → 24R')));
 clearTimeout(co.timers.next);
});
test('réponse au délai avec état périmé : l’ancienne question ne commande rien',()=>{
 const{co}=rig();let calls=0;
 co.ask('gear-down','Gear?','Train ?', {onYes:()=>calls++});
 co.state.t=Date.now()-3000;co.answer(true);assert.equal(calls,0);
 assert.equal(co.pending,null);clearTimeout(co.timers.next);
});
test('flow après atterrissage ne rentre jamais les volets en vol ; au sol déjà configuré aucun doublon',async()=>{
 const{co,demo,writes}=rig();
 demo.lv.S_FC_FLAPS=4;assert.equal(await co.flowAfterLanding(),false);assert.equal(demo.lv.S_FC_FLAPS,4);
 co.state={...co.state,gs:4,onGround:true};co.phase='TAXI_IN';co.flight.realLanding=true;co.settings.apuAfterLanding=false;
 assert.equal(await co.flowAfterLanding(),true);
 const n=writes.length;assert.equal(await co.flowAfterLanding(),true);assert.equal(writes.length,n);
});
test('après atterrissage : les positions vérifiées sont annoncées avant le démarrage APU différé',async()=>{
 const{co,demo,spoken}=rig();
 co.phase='TAXI_IN';co.flight.realLanding=true;
 co.state={...co.state,onGround:true,gs:10,t:Date.now()};
 co.settings.apuAfterLanding=true;demo.lv.S_FC_FLAPS=4;
 co._apuStart=async valid=>{
   assert(valid());
   assert(spoken.some(b=>b.en==='After landing flow complete'));
   co.phase='PARKED';
   assert(!valid(),'le départ vers parking annule la séquence APU');
   return false;
 };
 assert.equal(await co.flowAfterLanding(false),true);
 assert.equal(demo.lv.S_FC_FLAPS,0);
});
