'use strict';
// Chaque ordre du copilote doit bouger la bonne commande du Fenix, avec la bonne valeur.
const test = require('node:test');
const assert = require('node:assert');
const { DemoFlight } = require('../src/core/demo');
const { Aircraft } = require('../src/core/aircraft');
const { Copilot } = require('../src/core/copilot');
const profile = require('../src/profiles/fenix-a320.json');

function setup(air) {
  const demo = new DemoFlight();
  const writes = [];
  const w = demo.write.bind(demo);
  demo.write = (n, v) => { writes.push([n, v]); w(n, v); };
  const ac = new Aircraft({ profile, log: () => {} }); ac.demo = demo;
  const co = new Copilot({ aircraft: ac, profile, settings: {}, log: () => {}, settleMs: 0 });
  const said = []; co.on('bubble', (b) => said.push(b.en || b.fr));
  co.onState({ ias: air ? 250 : 0, alt: air ? 8000 : 120, agl: air ? 7900 : 0, vs: 0, onGround: !air, gs: air ? 250 : 0, zulu: 50000, enginesRunning: 2, lv: demo.lv, slp: 1009 });
  return { demo, co, writes, said };
}

test('ordres du pilote', { timeout: 60000 }, async () => {
  const { demo, co, writes, said } = setup(true);
  const lv = demo.lv;
  const check = async (cmd, fn) => { await co.cmd(cmd); assert.ok(fn(), `ordre « ${cmd} » : ${JSON.stringify(writes.slice(-4))}`); };
  await check('gear down', () => lv.S_MIP_GEAR === 1);
  await check('gear up', () => lv.S_MIP_GEAR === 0);
  for (const [c, v] of [['flaps 1', 1], ['flaps 2', 2], ['flaps 3', 3], ['flaps full', 4], ['flaps 0', 0]]) await check(c, () => lv.S_FC_FLAPS === v);
  await check('spoilers arm', () => lv.A_FC_SPEEDBRAKE === 0);
  await check('spoilers disarm', () => lv.A_FC_SPEEDBRAKE === 1);
  await check('landing lights on', () => lv.S_OH_EXT_LT_LANDING_L === 2 && lv.S_OH_EXT_LT_LANDING_R === 2);
  await check('landing lights off', () => lv.S_OH_EXT_LT_LANDING_L === 0 && lv.S_OH_EXT_LT_LANDING_R === 0);
  await check('seatbelts off', () => lv.S_OH_SIGNS === 0);
  await check('seatbelts on', () => lv.S_OH_SIGNS === 1);
  // comme au vrai : le copilote ne règle que son altimètre (côté droit, EFIS 2)
  await check('set standard', () => lv.I_FCU_EFIS2_QNH === 0);
  await check('set qnh', () => lv.I_FCU_EFIS2_QNH === 1 && lv.N_FCU_EFIS2_BARO_HPA === 1009);
  for (const [c, n] of [['autobrake low', 'LO'], ['autobrake medium', 'MED'], ['autobrake max', 'MAX']]) {
    await check(c, () => lv[`I_MIP_AUTOBRAKE_${n}_L`] === 1);
    const seq = writes.filter(([k]) => k === `S_MIP_AUTOBRAKE_${n}`).map(([, v]) => v);
    assert.deepStrictEqual(seq.slice(-3), [0, 1, 0], 'appui = relâché, appuyé, relâché');
  }
  await check('apu off', () => lv.S_OH_ELEC_APU_MASTER === 0 && lv.S_OH_PNEUMATIC_APU_BLEED === 0);
  await check('apu start', () => lv.S_OH_ELEC_APU_MASTER === 1 && writes.some(([k, v]) => k === 'S_OH_ELEC_APU_START' && v === 1));
  const ground = setup(false);
  assert.strictEqual(await ground.co.cmd('line up flow'), true);
  assert.strictEqual(ground.demo.lv.S_OH_EXT_LT_STROBE, 2);
  assert.strictEqual(ground.demo.lv.S_OH_EXT_LT_NOSE, 2);
  assert.strictEqual(ground.demo.lv.S_OH_EXT_LT_RWY_TURNOFF, 1);
  // Les flows d'arrivée ne doivent plus être exécutés en vol.
  ground.co.phase='TAXI_IN';ground.co.state.gs=0;
  assert.equal(await ground.co.cmd('after landing flow'),true);
  assert.equal(ground.demo.lv.S_FC_FLAPS,0);
  assert.equal(ground.demo.lv.S_OH_EXT_LT_STROBE,1);
  assert.equal(ground.demo.lv.S_OH_EXT_LT_NOSE,1);
  ground.co.phase='PARKED';ground.co.state.enginesRunning=0;ground.co.state.parkBrake=true;
  assert.equal(await ground.co.cmd('shutdown flow'),true);
  assert.equal(ground.demo.lv.S_OH_SIGNS,0);assert.equal(ground.demo.lv.S_OH_EXT_LT_BEACON,0);assert.equal(ground.demo.lv.S_OH_EXT_LT_STROBE,0);
  // FCU : de 36000 à 7000 ft, puis montée tirée
  await co.ac.setFcuAltitude(7000); assert.strictEqual(lv.N_FCU_ALTITUDE, 7000);
  await co.ac.setFcuAltitude(12300); assert.strictEqual(lv.N_FCU_ALTITUDE, 12300);
  assert.ok(!said.some((x) => /pas pu|non compris/.test(x)), said.join('\n'));
});

test('pas de train rentré au sol', async () => {
  const { demo, co, said } = setup(false);
  await co.cmd('gear up');
  assert.strictEqual(demo.lv.S_MIP_GEAR, 1);
  assert.ok(said.some((x) => /au sol|on ground/i.test(x)));
});

test('MCDU : trouve le T/D même si la flèche défile dans l\'autre sens', { timeout: 30000 }, async () => {
  const { demo, co } = setup(true);
  demo.arrowsReversed = true;
  demo.tdNeedsScroll = true;
  demo.td = demo.zulu + 600; demo.sc = null;
  const pressed = [];
  co.phase = 'CRUISE';
  demo.on('screen', (side, xml) => co.onMcduScreen(side, xml));
  // on part du bas de la liste : la bonne flèche est l'autre
  const realKey = demo.mcduKey.bind(demo);
  demo.mcduKey = (k) => { pressed.push(k); realKey(k); };
  co.busy = false; co.mcduInfo.lastScan = Date.now();
  await co._scanFlightPlan();
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(co.mcduInfo.td, 'T/D trouvé');
  assert.ok(pressed.includes('ARROW_DOWN'), 'l\'autre flèche a été essayée : ' + pressed.join(' '));
  assert.strictEqual(co.mcduArrow, 'ARROW_DOWN', 'le bon sens est retenu');
});

test('ceinture : jamais pendant le plein, allumée au repoussage', async () => {
  const { demo, co } = setup(false);
  co.settings.auto.seatbelts = true;
  demo.lv.S_OH_SIGNS = 0;
  const st = (gsx) => co.onState({ ias: 0, alt: 120, agl: 0, vs: 0, onGround: true, gs: 0, zulu: 50000, enginesRunning: 0, lv: { ...demo.lv, FSDT_GSX_COUATL_STARTED: 1, ...gsx } });
  st({ FSDT_GSX_REFUELING_STATE: 5, FSDT_GSX_DEPARTURE_STATE: 1 });
  st({ FSDT_GSX_REFUELING_STATE: 6, FSDT_GSX_DEPARTURE_STATE: 1 });
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(demo.lv.S_OH_SIGNS, 0, 'fin du plein : la ceinture reste éteinte');
  st({ FSDT_GSX_REFUELING_STATE: 6, FSDT_GSX_DEPARTURE_STATE: 4 });
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(demo.lv.S_OH_SIGNS, 1, 'repoussage demandé : ceinture allumée');
  assert.strictEqual(demo.lv.S_OH_EXT_LT_BEACON, 1);
});

test('ceinture : case décochée, le copilote demande avant d\'allumer', async () => {
  const { demo, co } = setup(false);
  co.settings.auto.seatbelts = false;
  demo.lv.S_OH_SIGNS = 0;
  const askedAll = []; co.on('pending', (p) => { if (p) askedAll.push(p); });
  co.onState({ ias: 0, alt: 120, agl: 0, vs: 0, onGround: true, gs: 0, zulu: 50000, enginesRunning: 0, lv: { ...demo.lv, FSDT_GSX_COUATL_STARTED: 1, FSDT_GSX_REFUELING_STATE: 6, FSDT_GSX_DEPARTURE_STATE: 1 } });
  co.onState({ ias: 0, alt: 120, agl: 0, vs: 0, onGround: true, gs: 0, zulu: 50000, enginesRunning: 0, lv: { ...demo.lv, FSDT_GSX_COUATL_STARTED: 1, FSDT_GSX_REFUELING_STATE: 6, FSDT_GSX_DEPARTURE_STATE: 4 } });
  co.settings.auto.apuDeparture = false;
  await new Promise((r) => setTimeout(r, 50));
  co.answer(false); // APU : non
  await new Promise((r) => setTimeout(r, 900));
  const asked = askedAll.find((p) => /Seat belts on/.test(p.en));
  assert.ok(asked && !asked.auto, 'question posée, sans action automatique');
  assert.strictEqual(demo.lv.S_OH_SIGNS, 0);
  co.answer(true);
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(demo.lv.S_OH_SIGNS, 1);
});

test('APU démarré à la fin de l\'embarquement, puis APU bleed', { timeout: 30000 }, async () => {
  const { demo, co, said } = setup(false);
  demo.lv.S_OH_ELEC_APU_MASTER = 0; demo.lv.I_OH_ELEC_APU_START_U = 0; demo.lv.S_OH_PNEUMATIC_APU_BLEED = 0;
  co.settings.timeoutSec = 3;
  const st = (b) => co.onState({ ias: 0, alt: 120, agl: 0, vs: 0, onGround: true, gs: 0, zulu: 50000, enginesRunning: 0, lv: { ...demo.lv, FSDT_GSX_COUATL_STARTED: 1, FSDT_GSX_BOARDING_STATE: b } });
  st(5); st(6);
  const timer = setInterval(() => st(6), 250);
  await new Promise((r) => setTimeout(r, 14000)); // 3 s de question + démarrage (4 s en démo)
  clearInterval(timer);
  assert.strictEqual(demo.lv.S_OH_ELEC_APU_MASTER, 1, 'APU master');
  assert.strictEqual(demo.lv.S_OH_PNEUMATIC_APU_BLEED, 1, 'APU bleed ouvert : ' + said.join(' / '));
});

test('chargement du simulateur : aucune procédure lancée', { timeout: 30000 }, async () => {
  const demo = new DemoFlight();
  const ac = new Aircraft({ profile, log: () => {} }); ac.demo = demo;
  const co = new Copilot({ aircraft: ac, profile, settings: { timeoutSec: 3 }, log: () => {} });
  co.timeScale = 4;
  const asked = []; co.on('pending', (p) => { if (p) asked.push(p.en); });
  const said = []; co.on('bubble', (b) => said.push(b.en || b.fr));
  const t0 = Date.now();
  // écran « Prêt à voler » : valeurs qui sautent (en l'air, puis au sol, moteurs coupés, frein serré)
  const frames = [
    { onGround: false, alt: 0, agl: 0, ias: 0 }, { onGround: false, alt: 5000, agl: 5000, ias: 120 },
    { onGround: true, alt: 15, agl: 0, ias: 0 }, { onGround: false, alt: 15, agl: 0, ias: 0 }, { onGround: true, alt: 15, agl: 0, ias: 0 },
  ];
  let i = 0;
  const tick = setInterval(() => {
    const f = frames[Math.min(i++, frames.length - 1)];
    co.onState({ vs: 0, gs: 0, zulu: 50000, enginesRunning: 0, parkBrake: true, lv: demo.lv, t: Date.now(), ...f });
  }, 250);
  await new Promise((r) => setTimeout(r, 6000));
  clearInterval(tick);
  assert.ok(!asked.some((q) => /After landing|Shutdown/.test(q)), 'aucune procédure d\'atterrissage : ' + asked.join(' / '));
  assert.ok(!said.some((x) => /flow complete/.test(x)), said.join(' / '));
  assert.strictEqual(co.phase, 'PARKED');
});

test('fin du repoussage : GSX revient à « disponible » sans passer par « terminé »', { timeout: 20000 }, async () => {
  const { demo, co } = setup(false);
  co.settings.auto.apuDeparture = false; co.settings.auto.seatbelts = true;
  const asked = []; co.on('pending', (p) => { if (p) asked.push(p.en); });
  const said = []; co.on('bubble', (b) => said.push(b.en || b.fr));
  const st = (dep, push, gs) => co.onState({ ias: 0, alt: 120, agl: 0, vs: 0, onGround: true, gs, zulu: 50000, enginesRunning: 0, lv: { ...demo.lv, FSDT_GSX_COUATL_STARTED: 1, FSDT_GSX_DEPARTURE_STATE: dep, FSDT_GSX_PUSHBACK_STATUS: push } });
  st(1, 0, 0); st(4, 0, 0); st(5, 3, 2); st(5, 5, 3); st(1, 0, 0);
  await new Promise((r) => setTimeout(r, 900));
  assert.ok(said.includes('Pushback complete'), said.join(' / '));
  co.answer(false); // question APU éventuelle
  await new Promise((r) => setTimeout(r, 900));
  assert.ok(asked.includes('After start flow?') || co.queue.some((q) => q.en === 'After start flow?'), asked.join(' / '));
});

test('descente autorisée avant le T/D : niveau affiché, descente lancée au T/D', { timeout: 30000 }, async () => {
  const { demo, co } = setup(true);
  co.settings.timeoutSec = 3;
  co.timeScale = 20; // réaction et fin du message raccourcies
  const z0 = 50000;
  const st = (zulu) => co.onState({ ias: 280, alt: 35000, agl: 34500, vs: 0, onGround: false, gs: 450, zulu, enginesRunning: 2, lv: demo.lv, t: Date.now() });
  co.phase = 'CRUISE'; co.settings.watchMcdu = true;
  co.mcduInfo.td = { utc: { h: Math.floor((z0 + 300) / 3600), m: Math.floor(((z0 + 300) % 3600) / 60) }, mins: 5, seenAt: Date.now() };
  co.mcduInfo.lastScan = Date.now() + 1e9; // pas de lecture du MCDU de démo
  co.atcLink = { request: async () => true };
  demo.lv.N_FCU_ALTITUDE = 35000;
  const knob0 = demo.lv.S_FCU_ALTITUDE || 0;
  co.setAtcLat({ app: 'ATC', clearedFt: 35000, lastAtc: null });
  co.setAtcLat({ app: 'ATC', clearedFt: 10000, lastAtc: { at: 1, station: 'Paris Contrôle', text: 'descendez à votre discrétion niveau 100' } });
  for (let i = 0; i < 30; i++) { st(z0); co.setAtcLat({ app: 'ATC', clearedFt: 10000, lastAtc: { at: 1, station: 'Paris Contrôle', text: 'descendez à votre discrétion niveau 100' } }); await new Promise((r) => setTimeout(r, 200)); }
  assert.strictEqual(demo.lv.N_FCU_ALTITUDE, 10000, 'FL100 affiché');
  assert.strictEqual(demo.lv.S_FCU_ALTITUDE || 0, knob0, 'pas encore de descente avant le T/D');
  assert.strictEqual(co.flight.descentArmed.ft, 10000);
  st(z0 + 360); // T/D passé
  await new Promise((r) => setTimeout(r, 400));
  assert.strictEqual(demo.lv.S_FCU_ALTITUDE, knob0 - 1, 'bouton poussé au T/D (descente gérée)');
});

test('annuler le vol : tout repart de zéro, l\'ATC déjà traité n\'est pas refait', { timeout: 20000 }, async () => {
  const { demo, co, said } = setup(true);
  co.ask('q-test', 'Test?', 'Question de test', { auto: false, onYes: () => {} });
  co.ask('q-test2', 'Test 2?', 'Deuxième question', { auto: false, onYes: () => {} });
  co.flight.descentArmed = 10000;
  co.atcLat = { app: 'ATC', clearedFt: 10000, squawk: '4743', lastAtc: null };
  assert(co.pending && co.phase);
  co.cancelFlight();
  assert.strictEqual(co.pending, null); assert.strictEqual(co.queue.length, 0);
  assert.strictEqual(co.phase, null); assert.deepStrictEqual(co.flight, {});
  // nouveau vol : le copilote reprend une phase quand le simu envoie de nouveau des données
  co.onState({ ias: 0, alt: 120, agl: 0, vs: 0, onGround: true, gs: 0, zulu: 50100, enginesRunning: 0, lv: demo.lv, slp: 1013 });
  assert(co.phase, 'phase reprise');
  const n = said.length;
  co.setAtcLat({ app: 'ATC', clearedFt: 10000, squawk: '4743', lastAtc: null });
  await new Promise((r) => setTimeout(r, 300));
  assert(!said.slice(n).some((t) => /Squawk|10000|one zero thousand/i.test(String(t))), 'pas de geste ATC refait : ' + said.slice(n).join(' | '));
});

test('contrôle de la PERF APPR remplie par le pilote', { timeout: 20000 }, async () => {
  const mcdu = require('../src/core/mcdu');
  const { co } = setup(true);
  const frs = []; co.on('bubble', (b) => frs.push(b.fr));
  const page = (q, t, w, fin, dh) => mcdu.parseScreen(`<display><title>APPR</title><line>QNH    FLP RETR   FINAL</line><line>c${q}    wF=146  g${fin}</line>
<line>TEMP   SLT RETR   BARO</line><line>c${t}    wS=184  c[    ]</line><line>MAG WIND  CLEAN  RADIO</line><line>c${w}  wO=207   c${dh}</line>
<line></line><line></line><line></line><line></line><line></line><line></line><scratchpad></scratchpad></display>`);
  let screen = null;
  const keys = [];
  co.ac.mcduKey = async (k) => { keys.push(k); if (k === 'PERF') co.mcduScreen = mcdu.parseScreen('<display><title>CRZ</title></display>'); if (k === 'LSK6R') co.mcduScreen = screen; if (k === 'FPLN') co.mcduScreen = mcdu.parseScreen('<display><title>F-PLN</title></display>'); return true; };
  co.atcLat = { arrAtis: { letter: 'K', rwy: '26L', qnh: 1018, temp: 9, wind: { dir: 250, kt: 12 } } };
  screen = page('1018', '9°', '248°/012', 'ILS26L', '200');
  await co.checkPerfAppr();
  assert(/PERF APPR contrôlée\. QNH 1018.*conforme à l’ATIS K/.test(frs[frs.length - 1]), frs[frs.length - 1]);
  assert.strictEqual(keys[keys.indexOf('PERF') + 1], 'LSK6R', 'NEXT PHASE jusqu’à APPR'); assert.strictEqual(keys[keys.length - 1], 'FPLN', 'MCDU remis sur F-PLN');
  screen = page('1013', '9°', '248°/012', 'ILS27R', '[    ]');
  await co.checkPerfAppr();
  const m = frs[frs.length - 1];
  assert(/QNH 1013 entré, l’ATIS donne 1018/.test(m) && /la piste en service est la 26L/.test(m) && /minimums/.test(m), m);

  co.phase = 'DESCENT';
  const wx = co.atcLat.arrAtis;
  const read = () => co._reviewArrivalPerf(co.state, null, Date.now());
  const keysBeforeReview = keys.length;
  co.mcduScreen = page('[ ]', '[ ]', '[ ]', 'ILS26L', '200');
  read();
  assert.match(frs.at(-1), /QNH non renseigné, ATIS 1018.*température non renseignée, ATIS 9°.*vent non renseigné, ATIS 250° à 12 kt/);
  co.mcduScreen = { ...page('1018', '[ ]', '250°/012', 'ILS26L', '200'), scratchpad: '9' };
  const n = frs.length;
  read();
  assert.strictEqual(frs.length, n);
  co.mcduScreen.scratchpad = '';
  read();
  assert.strictEqual(frs.at(-1), 'PERF APPR à corriger. température non renseignée, ATIS 9°.');
  read();
  assert.strictEqual(frs.length, n + 1);
  co.mcduScreen = page('1018', '9°', '250°/012', 'ILS26L', '200');
  read();
  assert.match(frs.at(-1), /PERF APPR contrôlée.*Minimums saisis à vérifier avec la carte/);
  wx.qnh = 1021;
  read();
  assert.match(frs.at(-1), /QNH 1018 entré, l’ATIS donne 1021/);
  assert.strictEqual(keys.length, keysBeforeReview, 'aucune touche pendant la lecture de la page ouverte');
});

test('altimètres : le copilote recoupe celui du commandant', { timeout: 40000 }, async () => {
  const { co } = setup(true);
  const frs = []; co.on('bubble', (b) => frs.push(b.fr));
  co.ac.baroOf = () => ({ std: false, hpa: 1022 });
  await co.crossCheckBaro('qnh', 1022);
  assert(/QNH 1022 des deux côtés/.test(frs[frs.length - 1]), frs[frs.length - 1]);
  co.ac.baroOf = () => ({ std: false, hpa: 1013 });
  await co.crossCheckBaro('qnh', 1022);
  assert(/Ton altimètre affiche QNH 1013, le QNH est 1022/.test(frs[frs.length - 1]), frs[frs.length - 1]);
});

test('chargement du Fenix au-dessus du niveau de la mer', () => {
  const { co } = setup(false);
  co.phase = null;
  co.settleMs = 8000;
  const frame = { ...co.state, onGround: false, alt: 1500, agl: 0, ias: 0 };
  const stable = (s) => {
    co.onState(s);
    co.timers.hold_init = Date.now() - 9000;
    co.onState(s);
  };
  stable(frame);
  assert.strictEqual(co.phase, null);
  co.paused = true;
  stable({ ...frame, agl: 1200, ias: 200 });
  assert.strictEqual(co.phase, null);
  co.paused = false;
  stable({ ...frame, onGround: true });
  assert.strictEqual(co.phase, 'PARKED');
});

function departure(v1, vr) {
  const { co, said } = setup(false);
  const logs = [];
  co.log = (line) => logs.push(line);
  co.flowLineUp = () => {};
  co.phase = 'TAXI_OUT';
  const lv = { ...co.state.lv, N_MISC_PERF_TO_V1: v1, N_MISC_PERF_TO_VR: vr };
  const roll = (ias) => co.onState({ ...co.state, lv, n1_1: 90, n1_2: 90, gs: ias, ias });
  const calls = () => said.filter(x => ['One hundred knots', 'V1', 'Rotate'].includes(x));
  roll(50);
  return { co, lv, roll, calls, logs };
}

test('départ avec V1 et VR égales puis nouvelle tentative', () => {
  const { co, roll, calls, logs } = departure(142, 142);
  roll(141);
  assert.deepStrictEqual(calls(), ['One hundred knots']);
  roll(142);
  roll(143);
  const expected = ['One hundred knots', 'V1', 'Rotate'];
  assert.deepStrictEqual(calls(), expected);
  assert.ok(logs.some(l => l.includes('Seuil Rotate | IAS=142.0 kt, V1=142, VR=142')));
  co.phaseSince -= 6000;
  roll(20);
  assert.strictEqual(co.phase, 'TAXI_OUT');
  roll(60);
  roll(142);
  assert.deepStrictEqual(calls(), [...expected, ...expected]);
});

test('départ avec seuils distincts et saut de mesure', () => {
  const { roll, calls } = departure(140, 145);
  roll(140);
  assert.deepStrictEqual(calls(), ['One hundred knots', 'V1']);
  roll(145);
  assert.deepStrictEqual(calls(), ['One hundred knots', 'V1', 'Rotate']);
  const other = departure(140, 145);
  other.roll(146);
  assert.deepStrictEqual(other.calls(), calls());
});

test('départ sans V1 disponible avant Rotate', () => {
  const { roll, lv, calls } = departure(0, 145);
  roll(145);
  lv.N_MISC_PERF_TO_V1 = 140;
  roll(146);
  assert.deepStrictEqual(calls(), ['One hundred knots', 'Rotate']);
});

test('les feux du départ attendent la clairance de roulage et la fin du repoussage', async () => {
  const { demo, co, writes } = setup(false);
  const nose = 'S_OH_EXT_LT_NOSE', turnoff = 'S_OH_EXT_LT_RWY_TURNOFF';
  const lightWrites = () => writes.filter(([key]) => key === nose || key === turnoff);
  const refresh = async () => {
    co.onState({ ...co.state, lv: demo.lv });
    await new Promise(resolve => setImmediate(resolve));
  };
  co.updateSettings({ auto: { gsx: false } });
  await co.cmd('after start flow');
  assert.deepStrictEqual(lightWrites(), [], 'After Start sans clairance de roulage');
  co.setAtcLat({ phase: 'push' });
  await refresh();
  assert.deepStrictEqual(lightWrites(), [], 'autorisation de repoussage seulement');

  demo.lv.FSDT_GSX_DEPARTURE_STATE = 5;
  demo.lv.FSDT_GSX_PUSHBACK_STATUS = 8;
  co.setAtcLat({ phase: 'taxi', lastAtc: { at: 1, station: 'Paris Sol', text: 'Roulez point d’arrêt piste 26 droite' } });
  await refresh();
  assert.deepStrictEqual(lightWrites(), [], 'clairance en cours de transmission et tracteur attelé');
  co.atcBusyUntil = 0;
  await refresh();
  assert.deepStrictEqual(lightWrites(), [], 'le tracteur est encore attelé');

  demo.lv.FSDT_GSX_DEPARTURE_STATE = 6;
  demo.lv.FSDT_GSX_PUSHBACK_STATUS = 10;
  await refresh();
  await refresh();
  assert.deepStrictEqual(lightWrites(), [[nose, 1], [turnoff, 1]], 'allumage une seule fois après détachement');
  assert.strictEqual(co.state.gs, 0, 'les feux sont déjà allumés à l’arrêt');
});

test('la clairance confirmée manuellement allume les feux sans liaison ATC', async () => {
  const { demo, co } = setup(false);
  co.updateSettings({ auto: { lights: false } });
  co.setAtcLat({ phase: 'taxi' });
  co.onState(co.state);
  assert.strictEqual(demo.lv.S_OH_EXT_LT_RWY_TURNOFF, 0, 'automatisation des feux désactivée');
  co.setAtcLat(null);
  await co.cmd('taxi clearance received');
  assert.strictEqual(demo.lv.S_OH_EXT_LT_NOSE, 1);
  assert.strictEqual(demo.lv.S_OH_EXT_LT_RWY_TURNOFF, 1);
});

test('surveillance à 1000 ft intégrée : mesures, écarts et inconnues sans double annonce', () => {
  for (const [lever, gearPos, flaps, expectedFlaps, gearStatus, flapsStatus] of [
    [1, 1, 4, 'FULL', 'ok', 'ok'],
    [1, 1, 3, '3', 'ok', 'ok'],
    [1, 1, 2, 'FULL', 'ok', 'issue'],
    [1, 1, 4, '3', 'ok', 'issue'],
    [0, 0, 2, 'FULL', 'issue', 'issue'],
    [1, 0.55, 4, 'FULL', 'issue', 'ok'],
    [1, undefined, undefined, 'FULL', 'unknown', 'unknown']
  ]) {
    const { co, demo } = setup(true);
    const messages = [], reports = [];
    co.on('bubble', message => messages.push(message));
    co.on('approach-monitor', report => reports.push(report));
    co.ask = () => {}; // uniquement surveillance
    co.updateSettings({ landingFlaps: expectedFlaps, auto:{perfApprCheck:false} });
    co.phase = 'APPROACH';
    let now=Date.now()-1000;co.approachMonitor.now=()=>now;
    const lv = { ...demo.lv, S_MIP_GEAR: lever, S_FC_FLAPS: flaps,
      A_FC_SPEEDBRAKE:0,I_MIP_AUTOBRAKE_LO_L:1,I_MIP_AUTOBRAKE_MED_L:0,I_MIP_AUTOBRAKE_MAX_L:0 };
    const sample=h=>({ ...co.state,title:'Fenix A320',t:now,alt:1500,agl:h,vs:-700,ias:160,gearPos,lv,monitor:{t:now,ra:h,gearLeft:gearPos,gearRight:gearPos} });
    co.onState(sample(1010));now+=250;
    co.onState(sample(990));now+=250;
    co.onState(sample(980));
    const calls = messages.filter(message => message.fr.startsWith('1000 pieds'));
    assert.strictEqual(calls.length, 1);
    const r=reports.at(-1),gear=r.checks.find(c=>c.id==='gear'),flap=r.checks.find(c=>c.id==='flaps');
    assert.strictEqual(gear.state,gearStatus);assert.strictEqual(flap.state,flapsStatus);
    if(gearStatus==='issue'||flapsStatus==='issue')assert.strictEqual(calls[0].kind,'warn');
    assert.ok(r.unknown.length>0, 'VAPP/ILS non lues ne sont pas inventées');
    assert.doesNotMatch(calls[0].fr,/approche stabilisée/i);
  }
});

test('rappel à 1500 ft uniquement si la configuration est incomplète', () => {
  for (const ready of [false, true]) {
    const { co, demo } = setup(true);
    const messages = [];
    co.on('bubble', message => messages.push(message));
    co.ask = () => {};
    co.phase = 'APPROACH';
    co.updateSettings({ landingFlaps: 'FULL', auto: { perfApprCheck: false } });
    const lv = { ...demo.lv, S_MIP_GEAR: ready ? 1 : 0, S_FC_FLAPS: ready ? 4 : 2 };
    co.onState({ ...co.state, agl: 1510, vs: -700, ias: 160, gearPos: ready ? 1 : 0, lv });
    co.onState({ ...co.state, agl: 1490 });
    co.onState({ ...co.state, agl: 1470 });
    const warnings = messages.filter(message => message.fr.startsWith('Vérifie la configuration avant mille pieds'));
    assert.strictEqual(warnings.length, ready ? 0 : 1);
    if (!ready) assert.match(warnings[0].fr, /train.*volets sur 2, FULL attendu/);
  }
});

test('GSX : délai After Start sans PERF, aucun mouvement des volets', async () => {
  const { demo, co, writes } = setup(false);
  const logs = [];
  co.log = (line) => logs.push(line);
  co.settings.takeoffFlaps = '3'; // Une ancienne préférence enregistrée ne vaut pas une PERF de ce vol.
  co.flight.pushSeen = true;
  co._gsxLogic({active:true, departure:5, pushStatus:9}, {active:true, departure:1, pushStatus:10}, co.state);
  assert.strictEqual(co.pending.id, 'taxi-flow');
  assert.strictEqual(co.pending.auto, true);
  co._resolve(true, true); // Même chemin que l’expiration du délai, sans attente réelle.
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.ok(logs.some((line) => line.includes('Pas de réponse') && line.includes('After start flow')));
  assert.ok(logs.some((line) => line.includes('volets inchangés')));
  assert.strictEqual(demo.lv.S_FC_FLAPS, 0);
  assert.ok(!writes.some(([name]) => name === 'S_FC_FLAPS'));
  assert.ok(writes.some(([name, value]) => name === 'A_FC_SPEEDBRAKE' && value === 0));
  assert.ok(writes.some(([name, value]) => name === profile.controls.autobrakeMax.lvar && value === 1));
  await co.cmd('flaps 2'); // Consigne explicite du pilote après sa PERF.
  assert.strictEqual(demo.lv.S_FC_FLAPS, 2);
  writes.length = 0;
  await co.cmd('after start flow');
  assert.strictEqual(demo.lv.S_FC_FLAPS, 2, 'le flow respecte également une position déjà sélectionnée');
  assert.ok(!writes.some(([name]) => name === 'S_FC_FLAPS'));
});
