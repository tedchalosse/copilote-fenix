'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Copilot}=require('../src/core/copilot');
const profile=require('../src/profiles/fenix-a320.json');
function rig(){
  const calls=[],notices=[];
  const co=new Copilot({profile,settings:{atcMode:'atclat'},aircraft:{
    set:async(k,v)=>{calls.push([k,v]);return true;},
    setAutobrake:async(mode,valid)=>{if(!valid())return false;calls.push(['autobrake',mode]);return true;}
  }});
  co.on('bubble',m=>notices.push(m.fr));
  co.phase='TAXI_OUT';co.state={onGround:true,enginesRunning:2,n1_1:20,n1_2:20,gs:0,ias:5,t:Date.now()};
  co.atcLat={phase:'taxi',plan:{callsign:'LAT1',origin:'LFPG',dest:'EDDB'},depRwy:'26R',lastAtc:{at:Date.now(),text:'roulez point d’arrêt piste 26R'}};
  co.atcLatRecu=Date.now();return{co,calls,notices};
}
test('LAT : après démarrage aucun MAX ; transfert Tour ne suffit pas ; demande prête avec mise en attente puis clairance, un seul MAX',async()=>{
  const{co,calls,notices}=rig();
  await co.flowTaxi();assert.ok(!calls.some(c=>c[0]==='autobrake'));
  co.atcLat.phase='holding';co.atcLat.lastAtc.text='contactez la Tour';await co.maybeTakeoffAutobrake();
  assert.ok(!calls.some(c=>c[0]==='autobrake'));
  co.atcLat.lastAtc.text='maintenez avant piste 26R, trafic en finale';
  co.atcBusyUntil=Date.now()+10000;await co.maybeTakeoffAutobrake();
  co.atcBusyUntil=0;await co.maybeTakeoffAutobrake();
  co.atcLat.phase='takeoff';co.atcLat.lastAtc.text='piste 26R, autorisé décollage';await co.maybeTakeoffAutobrake();
  assert.deepEqual(calls.filter(c=>c[0]==='autobrake'),[['autobrake','MAX']]);assert.ok(notices.includes('Autobrake MAX confirmé pour le décollage'));
});
test('LAT : clairance immédiate en anglais, pas en mouvement, en mise en puissance, en pause ou données périmées',async()=>{
  const{co,calls}=rig();co.atcLat.phase='takeoff';co.atcLat.lastAtc.text='runway 26R, cleared for takeoff';
  co.state.gs=8;await co.maybeTakeoffAutobrake();
  co.state.gs=0;co.state.n1_1=60;await co.maybeTakeoffAutobrake();
  co.state.n1_1=20;co.paused=true;await co.maybeTakeoffAutobrake();
  co.paused=false;co.state.t=Date.now()-4000;await co.maybeTakeoffAutobrake();
  co.state.t=Date.now();co.atcLatRecu=Date.now()-8000;await co.maybeTakeoffAutobrake();
  co.atcLatRecu=Date.now();co.phase='TAKEOFF';await co.maybeTakeoffAutobrake();
  assert.deepEqual(calls,[]);
  co.phase='TAXI_OUT';co.state.t=Date.now();await co.maybeTakeoffAutobrake();
  assert.deepEqual(calls,[['autobrake','MAX']]);
});
test('sans liaison LAT, flow traditionnel au démarrage conservé',async()=>{
  const{co,calls}=rig();co.atcLat=null;co.settings.atcMode='autonome';await co.flowTaxi();
  assert.ok(calls.some(c=>c[0]==='autobrake'&&c[1]==='MAX'));
});
