'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pmdg777, match } = require('../src/profiles/pmdg-777');
const { Aircraft } = require('../src/core/aircraft');
const fenixProfile = require('../src/profiles/fenix-a320.json');

function flight() {
  const calls = [];
  const pilot = new Pmdg777((en, fr) => calls.push({ en, fr }));
  let state = { t: 0, onGround: true, alt: 400, agl: 0, ias: 0, gs: 0, vs: 0 };
  const frame = patch => {
    state = { ...state, t: state.t + 500, ...patch };
    return pilot.update(state);
  };
  const warmup = patch => { for (let i = 0; i < 6; i++) frame(patch); };
  return { calls, pilot, frame, warmup };
}

test('reconnaît la famille PMDG 777 sans reconnaître les autres Boeing', () => {
  for (const title of ['PMDG 777-300ER Air France', 'PMDG 777F Federal Express', 'Boeing 777-200LR PMDG']) assert.equal(match(title), true);
  for (const title of ['Fenix A320', 'PMDG 737-800', 'Captain Sim Boeing 777-300ER', '']) assert.equal(match(title), false);
});

test('V1, Rotate et vario positif une seule fois après un départ observé au sol', () => {
  const { calls, pilot, frame, warmup } = flight();
  warmup();
  assert.equal(pilot.setSpeeds(150, 140).ok, false);
  assert.equal(pilot.setSpeeds(140, 145).ok, true);
  frame({ ias: 65, gs: 65 });
  frame({ ias: 81, gs: 81 });
  frame({ ias: 146, gs: 146 });
  frame({ ias: 144, gs: 144 });
  frame({ ias: 147, gs: 147 });
  assert.equal(frame({ onGround: false, alt: 450, agl: 50, vs: 990 }), 'CLIMB');
  frame({ alt: 470, agl: 70 });
  assert.deepEqual(calls.map(c => c.en), ['Eighty knots', 'V one', 'Rotate', 'Positive rate']);
  assert.equal(pilot.setSpeeds(140, 145).ok, false);
});

test('en approche, n’annonce que les hauteurs franchies et les réarme après la remise de gaz', () => {
  const { calls, frame, warmup } = flight();
  warmup({ onGround: false, alt: 1630, agl: 1230, ias: 145, gs: 150, vs: -700 });
  frame({ agl: 975, alt: 1375 });
  frame({ agl: 1005, alt: 1405 });
  frame({ agl: 980, alt: 1380 });
  frame({ agl: 495, alt: 895 });
  frame({ agl: 905, alt: 1305, vs: 1500 });
  frame({ agl: 1220, alt: 1620 });
  frame({ agl: 980, alt: 1380, vs: -650 });
  frame({ agl: 500, alt: 900 });
  frame({ agl: 20, alt: 420 });
  frame({ onGround: true, agl: 0, alt: 400, gs: 130, ias: 125 });
  frame({ gs: 76, ias: 79 });
  frame({ gs: 74, ias: 78 });
  assert.deepEqual(calls.map(c => c.en), ['One thousand', 'Five hundred', 'One thousand', 'Five hundred', 'Eighty knots']);
});

test('un départ interrompu peut être recommencé, une téléportation ne déclenche pas d’annonce', () => {
  const { calls, pilot, frame, warmup } = flight();
  warmup();
  assert.equal(pilot.setSpeeds(140, 150).ok, true);
  frame({ ias: 85, gs: 85 });
  frame({ ias: 20, gs: 20 });
  frame({ ias: 85, gs: 85 });
  frame({ alt: 3300, agl: 2500, onGround: false, ias: 140, gs: 140, vs: 1200 });
  assert.deepEqual(calls.map(c => c.en), ['Eighty knots', 'Eighty knots']);
  assert.equal(pilot.speeds, null);
});

test('une session non Fenix ne transmet aucune écriture Fenix au simulateur', async () => {
  const forbidden = () => assert.fail('Le profil Fenix ne doit pas écrire sur un autre avion');
  const aircraft = new Aircraft({
    profile: fenixProfile, fenix: { writeInt: forbidden },
    sim: { connected: true, writeLvar: forbidden, sendEvent: forbidden },
    canWrite: () => false
  });
  assert.equal(await aircraft.write('S_MIP_GEAR', 1), false);
  assert.equal(await aircraft.writeCounter('E_FCU_ALTITUDE', 4000), false);
  assert.equal(await aircraft.mcduKey('PERF'), false);
  assert.equal(await aircraft.setSquawk('4743'), false);
});
