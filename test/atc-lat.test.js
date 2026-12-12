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
