'use strict';
// Vol complet accéléré : vérifie que les annonces et les gestes principaux ont lieu.
const test = require('node:test');
const assert = require('node:assert');
const { DemoFlight } = require('../src/core/demo');
const { Aircraft } = require('../src/core/aircraft');
const { Copilot } = require('../src/core/copilot');
const profile = require('../src/profiles/fenix-a320.json');

test('vol de démonstration complet', { timeout: 200000 }, async () => {
  const demo = new DemoFlight();
  demo.speed = 6;
  const ac = new Aircraft({ profile, log: () => {} });
  ac.demo = demo;
  const co = new Copilot({ aircraft: ac, profile, settings: { timeoutSec: 3 }, log: () => {}, settleMs: 0 });
  co.timeScale = demo.speed;
  const said = [];
  co.on('bubble', (b) => said.push(b.en || b.fr));
  demo.on('state', (s) => co.onState(s));
  demo.on('screen', (side, xml) => co.onMcduScreen(side, xml));
  await new Promise((resolve) => { demo.on('finished', resolve); demo.start(); });
  await new Promise((r) => setTimeout(r, 4000));
  const has = (re) => said.some((x) => re.test(x));
  for (const re of [/Refueling complete/, /Boarding complete/, /Pushback requested/, /Pushback complete/, /Deboarding complete/, /^V1$/, /^Rotate$/, /^Positive climb$/, /^Gear lever up$/, /Transition altitude, standard/, /Standard, checked/, /Step climb/, /Top of descent in/,
    /Transition level, QNH/, /QNH .*, checked/, /Approach phase activated/, /^Gear lever down$/, /Ground spoilers armed/, /^Seventy knots$/, /After landing flow complete/]) {
    assert.ok(has(re), `annonce manquante : ${re} \n${said.join('\n')}`);
  }
  assert.strictEqual(demo.lv.N_FCU_ALTITUDE, 36000, 'palier affiché au FCU');
  assert.strictEqual(demo.lv.N_FCU_EFIS1_BARO_HPA, 1013, 'QNH affiché');
  assert.strictEqual(demo.lv.S_FC_FLAPS, 0, 'volets rentrés après atterrissage');
});
