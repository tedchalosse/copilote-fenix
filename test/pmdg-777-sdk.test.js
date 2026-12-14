'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PmdgSdk, readData, readCdu } = require('../src/profiles/pmdg-777-sdk');
const { PmdgChecklists } = require('../src/profiles/pmdg-777-checklists');
const { Pmdg777 } = require('../src/profiles/pmdg-777');

function packet() {
  const b = Buffer.alloc(684);
  b[421] = 2;
  b.writeUInt16LE(5000, 316);
  b.writeUInt16LE(90, 314);
  b[547] = 145;
  b[548] = 150;
  b[549] = 155;
  b[557] = 146;
  b.writeUInt16LE(35000, 558);
  b.writeFloatLE(42.5, 568);
  b.writeFloatLE(186, 572);
  return b;
}

test('le bloc 777 lit les paramètres MCP, les volets et les vitesses FMC', () => {
  const value = readData(packet());
  assert.deepEqual([value.altitude, value.heading, value.flaps], [5000, 90, 5]);
  assert.deepEqual([value.v1, value.vr, value.v2, value.vref, value.tod], [145, 150, 155, 146, 42.5]);
  assert.equal(readData(Buffer.alloc(683)), null);
  const bytes = packet();
  bytes.writeFloatLE(NaN, 568);
  assert.equal(readData(bytes).tod, null);
  const pilot = new Pmdg777(() => {});
  pilot.setFmcSpeeds(value);
  assert.deepEqual(pilot.takeoffSpeeds, { v1: 145, vr: 150 });
  pilot.setFmcSpeeds(null);
  assert.equal(pilot.takeoffSpeeds, null);
});

test('CDU droit, lignes par colonne, écran éteint et caractère sur case inutilisée', () => {
  const b = Buffer.alloc(1009);
  assert.equal(readCdu(b), null);
  b[1008] = 1;
  b[0] = 'R'.charCodeAt(0);
  b[42] = 'T'.charCodeAt(0);
  b[3] = 0xa2;
  b[6] = 'X'.charCodeAt(0);
  b[8] = 4;
  const lines = readCdu(b);
  assert.equal(lines.length, 14);
  assert.equal(lines[0].length, 24);
  assert.equal(lines[0].trim(), 'RT');
  assert.equal(lines[1].trim(), '→');
  assert.equal(lines[2].trim(), '');
});

test('sélection du profil, commandes confirmées et refus du train au sol', async () => {
  const b = packet();
  let selected = false;
  const handle = new EventEmitter();
  const maps = [], requests = [], writes = [];
  handle.mapClientDataNameToID = (...args) => maps.push(args);
  handle.addToClientDataDefinition = () => {};
  handle.requestClientData = (...args) => requests.push(args);
  const sendFrame = () => handle.emit('clientData', { requestID: 60, data: { readBytes: () => b } });
  handle.setClientData = (id, def, r, count, size, bytes) => {
    writes.push([id, def, size, bytes.readUInt32LE(0), bytes.readUInt32LE(4)]);
    b.writeUInt16LE(bytes.readUInt32LE(4), 316);
    sendFrame();
  };
  const sim = {
    handle, state: { onGround: true, gearPos: 1, t: Date.now() },
    sendEvent: (id, value) => {
      writes.push([id, value]);
      if (id === '#69753') b[118] = value;
      if (id === '#74708') b[421] = 5;
      sendFrame();
    }
  };
  const sdk = new PmdgSdk({ sim, selected: () => selected, log: () => {} });
  sdk.update();
  assert.equal(handle.listenerCount('clientData'), 0);
  selected = true;
  sdk.update();
  assert.deepEqual(maps.map(([name]) => name), ['PMDG_777X_Data', 'PMDG_777X_CDU_1', 'PMDG_777X_Control']);
  assert.ok(requests.every(args => args[3] === 4 && args[4] === 0));
  assert.equal((await sdk.command('taxi', true)).ok, false);
  sendFrame();
  assert.equal((await sdk.command('taxi', true)).ok, true);
  assert.equal((await sdk.command('taxi', true)).ok, true);
  assert.equal(writes.length, 1, 'ne répète pas un réglage déjà confirmé');
  assert.equal((await sdk.command('flaps', 25)).ok, true);
  assert.equal((await sdk.command('altitude', 7000)).ok, true);
  assert.deepEqual(writes, [['#69753', 1], ['#74708', 0], [62, 62, 8, 84137, 7000]]);
  assert.equal((await sdk.command('gear', 'up')).ok, false);
  assert.equal((await sdk.command('altitude', 7020)).ok, false);
  selected = false;
  assert.equal((await sdk.command('taxi', false)).ok, false);
  sdk.update();
  assert.equal(handle.listenerCount('clientData'), 0);
  assert.equal(sdk.snapshot().panel, null);
});

test('la checklist reste propre au 777 et attend la bonne configuration', () => {
  let panel = { flaps: 0 };
  const publishes = [];
  const lists = new PmdgChecklists({
    state: () => ({ panel, speeds: { v1: 145, vr: 150 } }),
    publish: p => publishes.push(p), announce: () => {}
  });
  assert.equal(lists.start('before-start'), false);
  assert.equal(lists.start('pmdg-before-taxi'), true);
  for (let i = 0; i < 3; i++) assert.equal(lists.answer(), true);
  assert.equal(lists.answer(), false);
  assert.equal(publishes.at(-1).index, 3);
  panel = { flaps: 5 };
  assert.equal(lists.answer(), true);
  assert.equal(publishes.at(-1).done, true);
});
