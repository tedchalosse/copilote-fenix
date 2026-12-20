'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {Copilot} = require('../src/core/copilot');
const profile = require('../src/profiles/fenix-a320.json');
const MASTER='S_OH_ELEC_APU_MASTER', BLEED='S_OH_PNEUMATIC_APU_BLEED';
function rig({failedBleed=false, stopEngine=false}={}) {
  const calls=[], messages=[], lv={[MASTER]:1,[BLEED]:1};
  const co = new Copilot({profile, settings:{atcMode:'atclat'}, aircraft:{
    async read(name){return lv[name];},
    async set(key,value){
      calls.push([key,value]);
      if(key==='apuBleed' && failedBleed)return false;
      lv[key==='apuBleed'?BLEED:MASTER]=0;
      if(stopEngine && key==='apuBleed')co.state.enginesRunning=1;
      return true;
    }
  }});
  co.on('bubble',m=>messages.push(m.fr));
  co.phase='PARKED';
  co.state={onGround:true,enginesRunning:2,n1_1:20,n1_2:20,ias:0,t:Date.now(),lv};
  co.atcLat={phase:'taxi',plan:{callsign:'LAT5403',origin:'LFPG',dest:'EDDB'},depRwy:'26R',
    lastAtc:{at:Date.now(),text:'Tricolore 5403, roulez point d’arrêt piste 26R'}};
  co.atcLatRecu=Date.now();
  const refresh=()=>{co.state.t=Date.now();co.atcLatRecu=Date.now();};
  const timer=setInterval(refresh,100);
  return {co,calls,messages,lv,close:()=>clearInterval(timer),refresh};
}
test('APU : attend clairance, radio, fin du repoussage et deux moteurs ; puis ordre BLEED, MASTER une seule fois',async t=>{
  const f=rig();t.after(f.close);const {co,calls,messages}=f;
  co.atcLat.phase='push';await co.maybeDepartureApuOff();
  co.atcLat.phase='taxi';co.atcBusyUntil=Date.now()+10000;await co.maybeDepartureApuOff();
  co.atcBusyUntil=0;co.gsx.pushStatus=8;await co.maybeDepartureApuOff();
  co.gsx.pushStatus=11;co.state.enginesRunning=1;await co.maybeDepartureApuOff();
  co.state.enginesRunning=2;co.state.n1_2=5;await co.maybeDepartureApuOff();
  assert.deepEqual(calls,[]);
  co.state.n1_2=20;
  await co.maybeDepartureApuOff();
  await co.maybeDepartureApuOff();
  assert.deepEqual(calls,[['apuBleed','off'],['apuMaster','off']]);
  assert.ok(messages.includes('APU BLEED et MASTER sur OFF'));
});
test('APU : pas de geste sur clairance absente, arrivée, pause, état périmé ou option décochée',async t=>{
  const f=rig();t.after(f.close);const {co,calls}=f;
  const last=co.atcLat.lastAtc;
  co.atcLat.lastAtc={at:Date.now(),text:'attendez'};await co.maybeDepartureApuOff();
  co.atcLat.lastAtc=last;
  co.phase='TAXI_IN';await co.maybeDepartureApuOff();
  co.phase='PARKED';co.paused=true;await co.maybeDepartureApuOff();
  co.paused=false;co.state.t=Date.now()-4000;await co.maybeDepartureApuOff();
  co.state.t=Date.now();co.settings.auto.apuDeparture=false;await co.maybeDepartureApuOff();
  assert.deepEqual(calls,[]);
});
test('APU : si BLEED non confirmé ou moteur arrêté, aucun MASTER et aucun nouvel essai',async t=>{
  for(const opts of [{failedBleed:true},{stopEngine:true}]){
    const f=rig(opts);t.after(f.close);
    await f.co.maybeDepartureApuOff();
    f.co.state.enginesRunning=2;
    await f.co.maybeDepartureApuOff();
    assert.deepEqual(f.calls,[['apuBleed','off']]);
    assert.ok(f.messages.some(m=>m.includes('Vérifie l’APU')));
  }
});
test('Autobrake : journal passif des changements confirmés ; une lecture manquante ne vaut pas OFF',()=>{
  const journal=[], co=new Copilot({profile,aircraft:{},log:m=>journal.push(m)});
  co.phase='TAXI_OUT';
  const base=Date.now()-1000;
  let i=0;
  const sample=(max,med=0,lo=0,brake=0)=>{
    const t=base+ ++i*100;
    co.watchAutobrake({t,lv:{I_MIP_AUTOBRAKE_MAX_L:max,I_MIP_AUTOBRAKE_MED_L:med,I_MIP_AUTOBRAKE_LO_L:lo,A_FC_SPEEDBRAKE:0},
      onGround:true,gs:4,parkBrake:false,enginesRunning:2,brakes:{left:brake,right:0,t}});
  };
  sample(1);sample(1);sample(0,0,0,40);sample(0,0,0,42);
  assert.ok(journal.some(m=>m.includes('MAX → OFF')&&m.includes('"freinG_pct":42')));
  sample(null);sample(1);sample(1);
  assert.ok(journal.some(m=>m.includes('lecture voyants interrompue')));
  assert.equal(journal.filter(m=>m.includes('MAX → OFF')).length,1);
});
