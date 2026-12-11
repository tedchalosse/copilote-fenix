'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Voice, readAtcKey, ssml } = require('../src/core/voice');

test('reprend la clé Azure de l\'ATC et parle anglais', async () => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'cop-'));
  assert.strictEqual(readAtcKey(appData), null);
  fs.mkdirSync(path.join(appData, 'ATC'));
  fs.writeFileSync(path.join(appData, 'ATC', 'reglages.json'), JSON.stringify({ azureKey: 'abc', azureRegion: 'westeurope' }));
  assert.deepStrictEqual(readAtcKey(appData), { key: 'abc', region: 'westeurope' });
  const calls = [];
  const v = new Voice(appData, { fetch: async (url, o) => { calls.push({ url, o }); return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }; } });
  v.setKey('abc', 'westeurope', 'ATC');
  const buf = await v.speak('Gear up', 'fr-FR-RemyMultilingualNeural');
  assert.strictEqual(buf.length, 3);
  assert.match(calls[0].url, /westeurope\.tts\.speech\.microsoft\.com/);
  assert.match(calls[0].o.body, /<lang xml:lang="en-US">.*Gear up/);
  await v.speak('Gear up', 'fr-FR-RemyMultilingualNeural');
  assert.strictEqual(calls.length, 1, 'phrase déjà dite : reprise du cache');
  assert.match(ssml('A & B', 'en-GB-RyanNeural'), /A &amp; B/);
});
