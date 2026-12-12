'use strict';
// Liaison SimConnect (simulateur simulé) : les écouteurs « connection » et « state » doivent survivre à la connexion.
const test = require('node:test');
const assert = require('node:assert');
const EE = require('events');
const ns = require.resolve('node-simconnect');
const real = require('node-simconnect');

test('connexion : état transmis à l\'appli et reconnexion', { timeout: 20000 }, async () => {
  const handles = [];
  require.cache[ns].exports = Object.assign({}, real, {
    open: () => {
      const h = new EE();
      h.addToDataDefinition = () => {}; h.requestDataOnSimObject = () => {}; h.close = () => {};
      handles.push(h);
      return Promise.resolve({ recvOpen: { applicationName: 'MSFS' }, handle: h });
    },
  });
  delete require.cache[require.resolve('../src/core/sim')];
  const { Sim } = require('../src/core/sim');
  try {
    const s = new Sim(() => {});
    const seen = []; let states = 0;
    s.on('connection', (v) => seen.push(v));
    s.on('state', () => { states++; });
    s.start();
    await new Promise((r) => setTimeout(r, 100));
    assert.deepStrictEqual(seen, [true], 'connexion annoncée');
    assert.strictEqual(s.listenerCount('state'), 1, 'écouteur « state » toujours là');
    handles[0].emit('close');
    assert.deepStrictEqual(seen, [true, false], 'déconnexion annoncée');
    await new Promise((r) => setTimeout(r, 5300));
    assert.deepStrictEqual(seen, [true, false, true], 'reconnexion automatique');
    s.stop();
  } finally {
    require.cache[ns].exports = real;
    delete require.cache[require.resolve('../src/core/sim')];
  }
});
