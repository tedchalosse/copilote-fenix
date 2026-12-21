'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Aircraft}=require('../src/core/aircraft');
const {Copilot}=require('../src/core/copilot');
const {DemoFlight}=require('../src/core/demo');
const profile=require('../src/profiles/fenix-a320.json');

function rig() {
  const demo = new DemoFlight();
  const ac = new Aircraft({profile});
  ac.demo=demo;
  const calls=[];
  const orig=demo.write.bind(demo);
  demo.write=(name,value)=>{calls.push([name,value]);orig(name,value);};
  return {demo,ac,calls};
}
for(const behavior of ['works','stays','unexpected','revoked','manual']) {
  test('FCU 100 ft, premier cran de 1000 immobile : '+behavior,async()=>{
    const {ac,demo}=rig();
    const c=profile.controls.fcuAltitude;
    demo.lv[c.display]=100;
    let valid=true;
    const steps=[];
    const write=demo.write.bind(demo);
    demo.write=(name,value)=>{
      if(name===c.scale && value===c.scale100 && behavior==='manual') demo.lv[c.display]=700;
      if(name!==c.encoder)return write(name,value);
      steps.push([demo.lv[c.scale],value-demo.lv[name]]);
      if(steps.length===1) {
        demo.lv[name]=value; // contrepartie exacte du journal du vol
        if(behavior==='revoked') valid=false;
        return;
      }
      if(steps.length===2 && ['stays','unexpected'].includes(behavior)) {
        demo.lv[name]=value;
        if(behavior==='unexpected')demo.lv[c.display]=300;
        return;
      }
      write(name,value);
    };
    assert.equal(await ac.setFcuAltitude(7000,()=>valid),behavior==='works');
    assert.deepEqual(steps[0],[c.scale1000,1]);
    if(['revoked','manual'].includes(behavior))assert.equal(steps.length,1);
    else assert.deepEqual(steps[1],[c.scale100,1]);
    if(behavior==='works')assert.equal(demo.lv[c.display],7000);
    if(['stays','unexpected'].includes(behavior))assert.equal(steps.length,2);
  });
}
test('Autobrake MAX : préserver un voyant actif et ne rien écrire si inconnu',async()=>{
  for (const lamp of [1,null]) {
    const {ac,demo,calls}=rig();
    demo.lv.I_MIP_AUTOBRAKE_MAX_L=lamp;
    assert.equal(await ac.setAutobrake('MAX'),lamp===1);
    assert.deepEqual(calls,[]);
  }
});
test('Autobrake MAX : un seul appui et vérification, jamais de seconde impulsion',async()=>{
  for (const responds of [true,false]) {
    const {ac,demo,calls}=rig();
    const button='S_MIP_AUTOBRAKE_MAX';
    const write=demo.write.bind(demo);
    demo.write=(name,value)=>{
      if(name!==button||value===0)return write(name,value);
      calls.push([name,value]);
      if(responds)demo.lv.I_MIP_AUTOBRAKE_MAX_L=1-demo.lv.I_MIP_AUTOBRAKE_MAX_L;
    };
    assert.equal(await ac.setAutobrake('MAX'),responds);
    assert.deepEqual(calls,[ [button,0],[button,1],[button,0] ]);
  }
});
test('Autobrake MAX : armement par le pilote pendant la préparation → aucun appui',async()=>{
  const {ac,demo,calls}=rig();
  const button='S_MIP_AUTOBRAKE_MAX';
  const write=demo.write.bind(demo);
  demo.write=(name,value)=>{write(name,value);if(name===button&&value===0)demo.lv.I_MIP_AUTOBRAKE_MAX_L=1;};
  assert.equal(await ac.setAutobrake('MAX'),true);
  assert.deepEqual(calls,[[button,0]]);
});
test('After Start : aucun appel « MAX confirmé » quand le voyant ne répond pas',async()=>{
  const {ac,demo}=rig();
  delete demo.lv.I_MIP_AUTOBRAKE_MAX_L;
  const co=new Copilot({profile,aircraft:ac});
  co.phase='TAXI_OUT';
  co.state={onGround:true,enginesRunning:2,ias:0,gs:0,t:Date.now(),lv:demo.lv};
  const bubbles=[];
  co.on('bubble',m=>bubbles.push(m.fr));
  await co.flowTaxi();
  assert.ok(bubbles.some(m=>m.includes('Vérifie l’autobrake MAX')));
  assert.ok(bubbles.every(m=>!m.includes('MAX confirmé')));
});

test('FCU : tous les crans sont unitaires, même du plancher au plafond', async () => {
  const {ac,demo}=rig();
  const c=profile.controls.fcuAltitude;
  demo.lv[c.display]=100;
  const write=demo.write.bind(demo);
  const clicks=[];
  demo.write=(name,value)=>{
    if(name===c.encoder) clicks.push(value-demo.lv[name]);
    write(name,value);
  };
  assert.equal(await ac.setFcuAltitude(49000),true);
  assert.equal(demo.lv[c.display],49000);
  assert.equal(clicks.length,57);
  assert.ok(clicks.every(click=>click===1));
});

test('clairance FL340 : saut 32000 → 42000, alerte explicite sans autre geste', async () => {
  const {ac,demo}=rig();
  const c=profile.controls.fcuAltitude;
  demo.lv[c.display]=15000;
  const write=demo.write.bind(demo);
  const clicks=[];
  demo.write=(name,value)=>{
    if(name===c.encoder) {
      clicks.push(value-demo.lv[name]);
      if(demo.lv[c.display]===32000) {
        demo.lv[name]=value; demo.lv[c.display]=42000;
        return;
      }
    }
    write(name,value);
  };
  let answer;
  const co=new Copilot({profile,aircraft:ac});
  const st={clearedFt:34000};
  co.phase='CLIMB'; co.state={onGround:false,alt:16000}; co.atcLat=st;
  co.view.fcuAlt=15000;
  co.ask=(_id,_en,_fr,q)=>{answer=q.onYes;};
  const bubbles=[];
  co.on('bubble',b=>bubbles.push(b));
  ac.pullAltitude=()=>assert.fail('pas de traction après un saut');
  ac.pushAltitude=()=>assert.fail('pas de poussée après un saut');
  co._atcLatLogic(null,st);
  await answer();
  assert.equal(demo.lv[c.display],42000);
  assert.deepEqual(clicks,Array(18).fill(1));
  assert.equal(bubbles.length,1);
  assert.equal(bubbles[0].kind,'warn');
  assert.match(bubbles[0].fr,/42\s000 ft.*34\s000 ft.*à la main/);
});

test('FCU : affichage plausible sans confirmation du compteur, aucun autre cran', async () => {
  const {ac,demo}=rig();
  const c=profile.controls.fcuAltitude;
  demo.lv[c.display]=32000;
  let writes=0;
  const write=demo.write.bind(demo);
  demo.write=(name,value)=>{
    if(name!==c.encoder) return write(name,value);
    writes++;
    demo.lv[c.display]=33000; // le compteur n’a pas confirmé le cran
  };
  assert.equal(await ac.setFcuAltitude(34000),false);
  assert.equal(writes,1);
});

test('FCU : consigne remplacée au premier cran, pas de cran ni d’alerte pour l’ancienne', async () => {
  const {ac,demo}=rig();
  const c=profile.controls.fcuAltitude;
  demo.lv[c.display]=32000;
  let valid=true, writes=0;
  const write=demo.write.bind(demo);
  demo.write=(name,value)=>{
    write(name,value);
    if(name===c.encoder) { writes++; valid=false; }
  };
  assert.equal(await ac.setFcuAltitude(34000,()=>valid,()=>assert.fail('ancienne consigne')),false);
  assert.equal(writes,1);
});
