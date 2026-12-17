'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Aircraft } = require('../src/core/aircraft');
const { Copilot } = require('../src/core/copilot');
const profile = require('../src/profiles/fenix-a320.json');

const L = 'S_OH_EXT_LT_LANDING_L', R = 'S_OH_EXT_LT_LANDING_R', N = 'S_OH_EXT_LT_NOSE';
const ST = 'S_OH_EXT_LT_STROBE', RW = 'S_OH_EXT_LT_RWY_TURNOFF';
const all = { [L]:2, [R]:2, [N]:2, [ST]:2, [RW]:1 };
function setup(initial = {}, ignore = []) {
  const values = {...all,...initial}, writes = [], said = [], logs = [];
  const ac = new Aircraft({ profile, log: x => logs.push(x) });
  ac.demo = {
    read: k => values[k] ?? null,
    write: (k,v) => { writes.push([k,v]); if (!ignore.includes(k)) values[k] = v; }
  };
  const co = new Copilot({ aircraft: ac, profile, settleMs: 0, log: x=>logs.push(x) });
  co.phase = 'TAXI_OUT';
  co.state = {onGround:true, enginesRunning:2, ias:4, gs:4};
  co.on('bubble', b=>said.push(b));
  return { co, values, writes, said, logs };
}
test('journal reproduit : LAND gauche déjà allumé ne masque pas LAND droit, NOSE et strobes', async () => {
  const {co,values,writes,said} = setup({[R]:0,[N]:1,[ST]:1});
  assert.ok(profile.watch.includes(R), 'la vraie télémétrie doit lire aussi LAND droite');
  co.view.landingLights = 'on';
  co.phase = 'TAKEOFF';
  co._onPhaseEnter('TAKEOFF', 'TAXI_OUT');
  await co.flight.lineUpLightsPending;
  assert.deepEqual(values,all);
  assert.deepEqual(writes,[[ST,2],[R,2],[N,2]]);
  assert.ok(said.some(b => b.en === 'Takeoff lights checked'));
});
test('tous les feux déjà réglés : aucune écriture à la course', async () => {
  const {co,writes} = setup();
  co.phase='TAKEOFF';
  assert.equal(await co.flowLineUp('roll'),true);
  assert.deepEqual(writes,[]);
});
test('écriture qui ne change pas le bouton : prévenir au lieu de déclarer les feux vérifiés', async () => {
  const {co,writes,said,logs} = setup({[R]:0}, [R]);
  assert.equal(await co.cmd('line up flow'),false);
  assert.deepEqual(writes,[[R,2]]);
  assert.ok(said.some(b=>b.kind==='warn' && b.fr.includes('LAND R')));
  assert.ok(!said.some(b=>b.en==='Takeoff lights checked'));
  assert.ok(logs.some(l=>l.includes('non confirmés : LAND R')));
});
test('ATC : après la clairance au sol, sans attendre 40 kt ; pas aux points d’attente', async () => {
  const {co,writes} = setup({[N]:1});
  const st = { plan:{callsign:'LAT5324',origin:'LFPG',dest:'LFBD'}, depRwy:'09R', phase:'holding',
    lastAtc:{at:Date.now(),text:'Tricolore 5324, maintenez avant piste 09R',station:'Tour'} };
  co.atcLat=st;
  co.maybeLineUpFromAtc();
  assert.equal(co.flight.lineUpLightsPending,undefined);
  co.atcLat={...st,phase:'takeoff',lastAtc:{...st.lastAtc,text:'Tricolore 5324, piste 09R, autorisé décollage'}};
  co.maybeLineUpFromAtc();
  assert.equal(co.phase,'TAXI_OUT');
  await co.flight.lineUpLightsPending;
  assert.deepEqual(writes,[[N,2]]);
  co.maybeLineUpFromAtc();
  assert.equal(co.flight.lineUpLightsPending,undefined);
});
test('pas de feu automatique avec option coupée, en vol ou pendant pause', async () => {
  const {co,writes} = setup({[N]:1});
  co.phase = 'TAKEOFF';
  co.settings.auto.lights = false;
  assert.equal(await co.flowLineUp('roll'),false);
  co.settings.auto.lights = true;
  co.state.onGround = false;
  assert.equal(await co.flowLineUp('roll'),false);
  co.state.onGround = true;
  co.paused = true;
  assert.equal(await co.flowLineUp('roll'),false);
  assert.deepEqual(writes,[]);
});
