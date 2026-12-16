'use strict';
// Liaison avec l'ATC Les Ailes Tricolores : faux serveur ATC sur le port de la liaison.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { AtcLat, PORT } = require('../src/core/atc-lat');
const { Copilot } = require('../src/core/copilot');
const { Aircraft } = require('../src/core/aircraft');
const { DemoFlight } = require('../src/core/demo');
const profile = require('../src/profiles/fenix-a320.json');

test('suit le niveau autorisé et demande le palier', { timeout: 80000 }, async () => {
  const atc = { app: 'ATC', phase: 'cruise', clearedFt: 35000, stepOffer: null, lastAtc: null, squawk: null };
  const demandes = [];
  const srv = http.createServer((req, res) => {
    if (req.method === 'GET') { res.end(JSON.stringify(atc)); return; }
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const d = JSON.parse(b); demandes.push(d);
      atc.stepOffer = null; atc.clearedFt = d.fl * 100; atc.lastAtc = { at: 1, station: 'Paris Contrôle', text: 'montez niveau ' + d.fl };
      res.end('{"ok":true}');
    });
  });
  await new Promise((r) => srv.listen(PORT, '127.0.0.1', r));
  const demo = new DemoFlight(); demo.lv.N_FCU_ALTITUDE = 35000;
  const ac = new Aircraft({ profile, log: () => {} }); ac.demo = demo;
  const co = new Copilot({ aircraft: ac, profile, settings: { timeoutSec: 3 }, log: (m) => process.env.DBG && console.log(m), settleMs: 0 });
  co.onState({ ias: 280, alt: 35000, agl: 34000, vs: 0, onGround: false, gs: 450, zulu: 50000, enginesRunning: 2, lv: demo.lv });
  const link = new AtcLat(() => {});
  link.on('state', (st) => co.setAtcLat(st, link));
  link.start();
  try {
    await new Promise((r) => setTimeout(r, 1500));
    assert.strictEqual(co.atc, 'atclat');
    atc.squawk = '4743';
    atc.stepOffer = { fix: 'MTL', fl: 370 };
    await new Promise((r) => setTimeout(r, 30000));
    assert.deepStrictEqual(demandes, [{ kind: 'level', fl: 370 }]);
    assert.strictEqual(demo.lv.N_FCU_ALTITUDE, 37000);
    assert.strictEqual(demo.lv.N_FREQ_XPDR_SELECTED, 4743, 'transpondeur affiché');
  } finally {
    link.stop();
    srv.close();
  }
});

test('palier MCDU demandé une fois et FCU immobile avant la clairance', async () => {
  const calls = [], writes = [];
  const co = new Copilot({ aircraft: {
    setFcuAltitude: async ft => { writes.push(ft); return true; },
    pullAltitude: async () => true
  }, profile, settings: {atcMode:'atclat'}, settleMs:0 });
  co.phase = 'CRUISE'; co.state = {alt:35000}; co.view = {fcuAlt:35000};
  const link = {request: async (kind, fl) => { calls.push([kind,fl]); return true; }};
  const wait = {phase:'cruise', clearedFt:35000, plan:{callsign:'LAT1'}};
  co.setAtcLat(wait,link);
  const sc = {utc:{h:12,m:0},mins:2,nm:15,alt:37000};
  co._mcduPublic = () => ({sc});
  co.mcduInfo.sc = {seenAt:Date.now()};
  co.mcduInfo.lastScan = Date.now();
  const questions = [];
  co.ask = (id,en,fr,opts) => questions.push(opts);
  co._mcduLogic(co.state);
  co._mcduLogic(co.state);
  assert.strictEqual(questions.length,1);
  assert(questions[0].valid());
  await questions[0].onYes();
  assert.deepStrictEqual(calls, [['level',370]]);
  assert.deepStrictEqual(writes, []);
  co.setAtcLat(wait,link);
  assert.deepStrictEqual(writes, []);
  co.setAtcLat({...wait,clearedFt:37000},link);
  assert(questions[1].valid());
  await questions[1].onYes();
  assert.deepStrictEqual(writes, [37000]);
});

test('FCU Fenix : passe de 35000 à 7000 par crans vérifiés', async () => {
  const ac = new Aircraft({profile});
  const demo = new DemoFlight();
  demo.lv.N_FCU_ALTITUDE = 35000;
  ac.demo = demo;
  assert.equal(await ac.setFcuAltitude(7000), true);
  assert.equal(demo.lv.N_FCU_ALTITUDE, 7000);
  assert.equal(await ac.setFcuAltitude(7600), true);
  assert.equal(demo.lv.N_FCU_ALTITUDE, 7600);
});

test('FCU Fenix : un saut incohérent à 100 ft annule le geste sans osciller', async () => {
  const ac = new Aircraft({profile});
  const demo = new DemoFlight();
  demo.lv.N_FCU_ALTITUDE = 35000;
  ac.demo = demo;
  const write = demo.write.bind(demo);
  const clicks = [];
  demo.write = (name, value) => {
    if (name === 'E_FCU_ALTITUDE') {
      clicks.push(value - demo.lv[name]);
      demo.lv[name] = value;
      demo.lv.N_FCU_ALTITUDE = 100;
    } else write(name, value);
  };
  assert.equal(await ac.setFcuAltitude(7000), false);
  assert.deepEqual(clicks, [-1]);
});

test('clairance Fenix : échec du réglage interdit une confirmation vocale ou un engagement', async () => {
  const called = [];
  let answer;
  const st = { clearedFt: 7000 };
  const ctx = { _mcduPublic: () => ({}), mcduInfo:{},
    settings: {auto:{}}, view:{fcuAlt:35000}, state:{onGround:false,alt:35000}, atcLat:st,
    ac: { setFcuAltitude: async () => false, pullAltitude: async () => { called.push('pull'); return true; } },
    ask: (_id, _en, _fr, { onYes }) => { answer = onYes; },
    say: en => called.push(en),
  };
  Copilot.prototype._atcLatLogic.call(ctx, null, st);
  await answer();
  assert.deepEqual(called, ['Unable to set altitude, check FCU']);
});

test('FCU : en partant de 100 ft accepte le premier millier puis affiche 7000', async () => {
  const ac = new Aircraft({profile});
  const demo = new DemoFlight();
  demo.lv.N_FCU_ALTITUDE = 100;
  ac.demo = demo;
  const write = demo.write.bind(demo);
  const seen = [];
  demo.write = (name, value) => {
    if (name === 'E_FCU_ALTITUDE' && demo.lv.N_FCU_ALTITUDE === 100) {
      assert.equal(value - demo.lv[name], 1);
      demo.lv[name] = value;
      demo.lv.N_FCU_ALTITUDE = 1000;
    } else write(name, value);
    if (name === 'E_FCU_ALTITUDE') seen.push(demo.lv.N_FCU_ALTITUDE);
  };
  assert.equal(await ac.setFcuAltitude(7000), true);
  assert.deepEqual(seen, [1000, 5000, 7000]);
});

test('QNH ATC : aucune écriture à 0 hPa puis réglage à 1019 quand le Fenix est prêt', async () => {
  const ac = new Aircraft({profile});
  const demo = new DemoFlight();
  demo.lv.N_FCU_EFIS2_BARO_HPA = 0;
  demo.lv.I_FCU_EFIS2_QNH = 0;
  ac.demo = demo;
  const writes = [], announcements = [];
  const write = demo.write.bind(demo);
  demo.write = (name, value) => { writes.push([name, value]); write(name, value); };
  const ctx = { flight: {}, state: { onGround: true }, phase: 'PARKED', settings: { auto: {baro:true} }, ac,
    baroSide: () => 'fo', log: () => {}, say: (_en, fr) => announcements.push(fr), crossCheckBaro: () => {} };
  const start = () => Copilot.prototype.departureBaro.call(ctx, 1019);
  await start();
  assert.deepEqual(writes, []);
  assert.deepEqual(announcements, []);
  assert.equal(ctx.flight.depBaroPending, 1019);
  demo.lv.N_FCU_EFIS2_BARO_HPA = 1013;
  await start();
  assert.equal(ctx.flight.depBaroPending, undefined);
  assert.equal(demo.lv.N_FCU_EFIS2_BARO_HPA, 1019);
  assert.equal(demo.lv.I_FCU_EFIS2_QNH, 1);
  assert.deepEqual(writes.filter(([name]) => name.startsWith('E_FCU')), [['E_FCU_EFIS2_BARO', 6]]);
  assert.equal(announcements.length, 1);
  await start();
  assert.equal(announcements.length, 1);
});
