'use strict';
const test = require('node:test');
const assert = require('node:assert');
const mcdu = require('../src/core/mcdu');

const FPLN = `<display><title>s FROM          lwAFR7712</title>
<line>s                        </line><line>gATN     w1412  330/FL340</line>
<line>s                        </line><line>g(T/D)   w1415  .78/FL360</line>
<line>s                        </line><line>gMTL     w1419  300/FL310</line>
<line>s                        </line><line>g(S/C)   w1421  .78/FL340</line>
<line>s                        </line><line>gGIPNO   w1427  .78/FL380</line>
<line>s                        </line><line>g(DECEL) w1438  250/ 6000</line>
<scratchpad></scratchpad></display>`;

test('retire les codes de couleur et de taille', () => {
  assert.strictEqual(mcdu.stripCodes('c£ILS36R    3659sM  CRS005lw'), '←ILS36R    3659M  CRS005');
  assert.strictEqual(mcdu.stripCodes('&lt;RETURN'), '<RETURN');
});

test('reconnaît la page F-PLN et ses points', () => {
  const sc = mcdu.parseScreen(FPLN);
  assert.ok(mcdu.isFlightPlanPage(sc));
  const pts = mcdu.findPseudoWaypoints(sc);
  const td = pts.find((p) => p.kind === 'T/D');
  assert.deepStrictEqual(td.utc, { h: 14, m: 15 });
  assert.ok(pts.find((p) => p.kind === 'S/C'));
  assert.deepStrictEqual(pts.find((p) => p.kind === 'DECEL').utc, { h: 14, m: 38 });
  const alts = mcdu.waypointAltitudes(sc).filter((a) => a.lineIndex > pts.find((p) => p.kind === 'S/C').lineIndex);
  assert.strictEqual(alts[0].alt, 38000);
});

test('calcule les minutes restantes, y compris après minuit', () => {
  assert.strictEqual(mcdu.minutesUntil({ h: 14, m: 15 }, 14 * 3600 + 10 * 60), 5);
  assert.strictEqual(mcdu.minutesUntil({ h: 0, m: 5 }, 23 * 3600 + 55 * 60), 10);
});

test('trouve la touche de ligne d\'un mot', () => {
  const lines = Array(12).fill(' '.repeat(24));
  lines[10] = ' ACTIVATE               ';
  lines[11] = '←APPR PHASE    CONFIRM  ';
  const sc = { title: 'CRZ', lines, scratchpad: '' };
  assert.strictEqual(mcdu.findLsk(sc, 'ACTIVATE'), 'LSK6L');
  assert.strictEqual(mcdu.findLsk(sc, 'CONFIRM'), 'LSK6R');
});

test('page PERF APPR : valeurs saisies et champs vides', () => {
  const xml = (q, t, w, mda, dh) => `<display><title>s      APPR</title>
<line>s QNH    FLP RETR    FINAL</line><line>c${q}    wF=146  gILS32R</line>
<line>s TEMP   SLT RETR    BARO</line><line>c${t}    wS=184     c${mda}</line>
<line>s MAG WIND  CLEAN   RADIO</line><line>c${w}  wO=207      c${dh}</line>
<line>s TRANS ALT</line><line>c5000</line>
<line>s VAPP  VLS      LDG CONF</line><line>c137  132     CONF3*</line>
<line>s</line><line>w<PHASE      NEXT PHASE></line>
<scratchpad></scratchpad></display>`;
  const p = mcdu.parsePerfAppr(mcdu.parseScreen(xml('1025', '12°', '270°/010', '[    ]', '200')));
  assert.strictEqual(p.qnh, 1025); assert.strictEqual(p.temp, 12); assert.deepStrictEqual(p.wind, { dir: 270, kt: 10 });
  assert.strictEqual(p.final, 'ILS32R'); assert.strictEqual(p.mda, null); assert.strictEqual(p.dh, '200');
  const e = mcdu.parsePerfAppr(mcdu.parseScreen(xml('[    ]', '---°', '---°/---', '[    ]', '[    ]')));
  assert.strictEqual(e.qnh, null); assert.strictEqual(e.temp, null); assert.strictEqual(e.wind, null); assert.strictEqual(e.dh, null);
  assert.strictEqual(mcdu.parsePerfAppr(mcdu.parseScreen('<display><title>CRZ</title></display>')), null);
});
