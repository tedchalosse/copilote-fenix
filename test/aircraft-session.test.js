'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const crypto=require('node:crypto');
const path=require('node:path');
const {AircraftSessionGate,fenixTitle,sharedSettingsPatch,readOnlyPrefs,patchReadOnlyPrefs}=require('../src/core/aircraft-session');
const {Aircraft}=require('../src/core/aircraft');
const profile=require('../src/profiles/fenix-a320.json');
test('Profil Fenix A320 conservé au byte près',()=>{
 const bytes=fs.readFileSync(path.join(__dirname,'../src/profiles/fenix-a320.json'));
 assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),'4e3ca0e2a612a3003ede528e1b7a40e4986d12d61409696615752362b4edf094');
 assert(fenixTitle('Fenix A320 Air France',profile.match));
 assert(fenixTitle('FNX A321',profile.match));
 for(const name of ['iniBuilds A350-900 V2','Fenix A350-900','Fenix A35K','Unknown'])assert(!fenixTitle(name,profile.match));
});
test('Capacité Fenix unique et fraîche, tous les points de sortie coupés après changement A350 puis retour',async()=>{
 let epoch=1,ready=true,writes=[];const sim={connected:true,state:{title:'Fenix A320'},appr:{t:Date.now()},canWriteFenix:e=>ready&&e===epoch,readLvar:()=>5,writeLvar:(...a)=>writes.push(['lvar',...a]),sendEvent:(...a)=>writes.push(['event',...a])};
 const fenix={writeInt:async(...a)=>writes.push(['graphql',...a]),readSwitch:async()=>2};
 const g=new AircraftSessionGate(sim,fenix),t1=g.open(1),a=g.transports(t1);
 assert.equal(a.sim.connected,true);assert.equal(a.sim.appr,sim.appr);assert.equal(a.sim.readLvar('x'),5);
 a.sim.writeLvar('x',1);a.sim.sendEvent('event',2);await a.fenix.writeInt('y',3);
 assert.equal(writes.length,3);
 ready=false;epoch=2;g.revoke(); // explicit A350 transition
 assert.equal(a.sim.connected,false);assert.equal(a.sim.appr,null);assert.equal(a.sim.readLvar('x'),null);
 assert.throws(()=>a.sim.writeLvar('x',0));assert.throws(()=>a.sim.sendEvent('event',0));await assert.rejects(a.fenix.writeInt('y',0));
 const oldAircraft=new Aircraft({profile,sim:a.sim,fenix:a.fenix,log:()=>{}});
 assert.equal(await oldAircraft.write('S_TEST',1),false);
 assert.equal(await oldAircraft.mcduKey('A'),false);
 epoch=3;ready=true;const t2=g.open(3),b=g.transports(t2);
 assert.throws(()=>a.sim.writeLvar('x',9));await assert.rejects(a.fenix.writeInt('y',9));
 b.sim.writeLvar('new',4);assert.deepEqual(writes.at(-1),['lvar','new',4]);assert.equal(writes.length,4);
 ready=false;assert.throws(()=>b.sim.sendEvent('stale',1));
});
test('Une mutation depuis le mode A350 ne change aucun réglage avion Fenix',()=>{
 assert.deepEqual(sharedSettingsPatch({auto:{gear:false},watchMcdu:false,approachMonitor:false,voice:{enabled:true},transAlt:9999,sounds:false,testChannel:true,speech:{engine:'local',localVoice:'bf_emma',enabled:true,other:'drop'}}),{sounds:false,testChannel:true,speech:{engine:'local',localVoice:'bf_emma',enabled:true}});
});

test('Voix et sons consultatifs stockés séparément des réglages et clé Fenix',()=>{
 const fenix={speech:{enabled:true,engine:'azure',voice:'old',key:'private',region:'francecentral'},sounds:true,auto:{gear:true}};
 const prefs=readOnlyPrefs(fenix,null);
 assert.equal(prefs.speech.key,'');assert.equal(prefs.speech.engine,'azure');
 const changed=patchReadOnlyPrefs(prefs,{speech:{engine:'local',localVoice:'bf_emma'},sounds:false,auto:{gear:false}});
 assert.equal(changed.speech.engine,'local');assert.equal(changed.speech.localVoice,'bf_emma');assert.equal(changed.sounds,false);
 assert.equal(fenix.speech.engine,'azure');assert.equal(fenix.speech.key,'private');assert.equal(fenix.sounds,true);assert.equal(fenix.auto.gear,true);
 assert.equal(changed.auto,undefined);
});
