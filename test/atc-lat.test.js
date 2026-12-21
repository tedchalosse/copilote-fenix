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
  co.phase = 'CRUISE'; co.state = {alt:35000,onGround:false}; co.view = {fcuAlt:35000};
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
  const ctx = new Copilot({profile, aircraft: {
    setFcuAltitude: async () => false,
    pushAltitude: async () => { called.push('push'); return true; },
    pullAltitude: async () => { called.push('pull'); return true; },
  }});
  ctx.phase = 'CRUISE'; ctx.view.fcuAlt = 35000;
  ctx.state = {onGround:false,alt:35000,t:Date.now()}; ctx.atcLat=st;ctx.atcLatRecu=Date.now();
  ctx.ask = (_id, _en, _fr, { onYes }) => { answer = onYes; };
  ctx.say = en => called.push(en);
  ctx._atcLatLogic(null, st);
  await answer();
  assert.deepEqual(called, ['Unable to set altitude. Set seven zero zero zero feet manually on the FCU.']);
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
  assert.deepEqual(seen, [1000, 2000, 3000, 4000, 5000, 6000, 7000]);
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

function managedFixture({ zulu = 36001, selected = 35000, succeeds = true } = {}) {
  const calls = [], notices = [];
  let shown = selected, answer;
  const co = new Copilot({ profile, aircraft: {
    setFcuAltitude: async (ft) => { calls.push(['set',ft]); shown = ft; return true; },
    fcuAltitudeShown: async () => shown,
    pushAltitude: async () => { calls.push(['push']); return succeeds; },
    pullAltitude: async () => { calls.push(['pull']); return true; },
  }});
  co.phase = 'CRUISE';
  co.state = { onGround:false,alt:35000,zulu };
  co.view.fcuAlt = shown;
  co.ask = (_id, _en, _fr, q) => { answer = q.onYes; };
  co.on('bubble', b => notices.push(b.en));
  const allow = (ft) => co.setAtcLat({ clearedFt:ft, plan:{callsign:'LAT5324',origin:'EGCC',dest:'LFPG'} });
  const tod = (seenAt = Date.now()) => { co.mcduInfo.td = { utc:{h:10,m:0}, seenAt }; };
  return { co,calls,notices,allow,tod,answer:()=>answer(),manualAlt:ft=>{shown=ft;} };
}

test('descente gérée : sans clairance pas de push, clairance tardive déclenche même si l’altitude est déjà sélectionnée', async () => {
  const f = managedFixture({selected:12000});
  f.tod();
  await f.co._engageManagedDescent();
  assert.deepEqual(f.calls, []);
  f.allow(12000);
  await f.answer();
  assert.deepEqual(f.calls, [['set',12000],['push']]);
  assert.match(f.notices.at(-1), /check DES/);
  await f.co._engageManagedDescent();
  assert.equal(f.calls.length, 2, 'pas de deuxième poussée');
});

test('descente gérée : T/D illisible ou périmé, aucune poussée ; prise en compte après lecture récente', async () => {
  const f = managedFixture();
  f.allow(11000);
  await f.answer();
  assert.deepEqual(f.calls,[['set',11000]]);
  f.tod(Date.now()-181000);
  await f.co._engageManagedDescent();
  assert.deepEqual(f.calls,[['set',11000]]);
  f.tod();
  await f.co._engageManagedDescent();
  assert.deepEqual(f.calls,[['set',11000],['push']]);
});

test('descente gérée : altitude changée manuellement ou liaison perdue interdit la poussée', async () => {
  const f = managedFixture({zulu:35900});
  f.tod(); f.allow(12000);
  await f.answer();
  f.manualAlt(8000);
  f.co.state.zulu=36000;
  await f.co._engageManagedDescent();
  assert.deepEqual(f.calls,[['set',12000]]);
  assert.match(f.notices.at(-1), /Check the FCU altitude/);

  const g = managedFixture({zulu:35900});
  g.tod(); g.allow(12000);
  await g.answer();
  g.co.setAtcLat(null);
  g.co.state.zulu=36000;
  await g.co._engageManagedDescent();
  assert.deepEqual(g.calls,[['set',12000]]);
  assert(!g.co.flight.descentArmed);
});

test('ATC descent immédiate et rappels : FL200 vers 3000 ft, pas d’attente du TOD ni report radio répété', async () => {
  const f=managedFixture({zulu:35900,selected:20000});
  f.co.state.alt=20000;f.co.state.t=Date.now();f.tod();
  const base={app:'ATC',phase:'descent',clearedFt:3000,plan:{callsign:'LAT5277',origin:'LFPG',dest:'LFQQ'},snapshot:{telemetryFresh:true}};
  const discretion={...base,descentClearance:{ft:3000,mode:'discretion'}};
  f.co.setAtcLat(discretion);await f.answer();
  assert.deepEqual(f.calls,[['set',3000]]);
  f.co.setAtcLat({...base,descentClearance:{ft:3000,mode:'immediate'},lastAtc:{at:Date.now(),station:'Reims Contrôle',text:'Tricolore 5277, vérifiez votre altitude, dernière clairance, poursuivez la descente vers 3000 ft'}});
  const busy=f.co.atcBusyUntil;
  assert.equal(await f.co._engageManagedDescent(),false,'wait for first radio transmission');
  f.co.setAtcLat({...base,descentClearance:{ft:3000,mode:'immediate'},lastAtc:{...f.co.atcLat.lastAtc,at:f.co.atcLat.lastAtc.at+1000}});
  assert.equal(f.co.atcBusyUntil,busy,'duplicate must not reset deadline');
  f.co.atcBusyUntil=Date.now()-1;f.co.state.t=Date.now();
  await f.co._engageManagedDescent();
  assert.deepEqual(f.calls,[['set',3000],['push']]);assert.equal(f.co.phase,'CRUISE');
  await f.co._engageManagedDescent();assert.equal(f.calls.length,2);
});
test('Compatibilité ancien ATC : ordre précis de poursuivre la descente, sans déclenchement si télémétrie périmée', async () => {
  const f=managedFixture({zulu:35900});f.tod();f.allow(11000);await f.answer();
  const base={phase:'descent',clearedFt:11000,plan:f.co.atcLat.plan,lastAtc:{at:Date.now(),station:'Reims',text:'LAT5324, poursuivez la descente vers niveau 110'}};
  f.co.setAtcLat({...base,snapshot:{telemetryFresh:false}});f.co.atcBusyUntil=0;
  await f.co._engageManagedDescent();assert.deepEqual(f.calls,[['set',11000]]);
  f.co.setAtcLat({...base,snapshot:{telemetryFresh:true}});f.co.atcBusyUntil=0;
  await f.co._engageManagedDescent();assert.deepEqual(f.calls,[['set',11000],['push']]);
});

test('descente gérée : échec du push signalé sans repli vers OP DES', async () => {
  const f = managedFixture({succeeds:false});
  f.tod(); f.allow(13000);
  await f.answer();
  assert.deepEqual(f.calls,[['set',13000],['push']]);
  assert.match(f.notices.at(-1), /Unable to push ALT/);
});

test('clairance initiale : QNH et altitude attendent le signal exact, puis ne jouent qu’une fois', async () => {
  const calls=[], questions=[];
  const co=new Copilot({profile,aircraft:{qnhReady:()=>true,setQnh:async(q)=>{calls.push(['QNH',q]);return true;},setFcuAltitude:async(ft)=>{calls.push(['FCU',ft]);return true;}}});
  co.state={onGround:true,alt:360};co.phase='PARKED';co.view.fcuAlt=35000;
  co.ask=(id,_en,_fr,options)=>{if(id.startsWith('atc-alt-initial'))questions.push(options);};
  co.crossCheckBaro=()=>{};
  const base={app:'ATC',phase:'cleared',clearedFt:7000,depQnh:1019,squawk:'1234',lastAtc:{at:1,text:'Clairance longue encore en lecture'}};
  const tx={id:'flight-1-clearance-1',at:Date.now(),depQnh:1019,clearedFt:7000};
  const record=(status,mode,extra={})=>({...base,initialClearanceAudio:{...tx,status,mode,...extra}});
  for(const s of [base,record('pending',null),record('failed',null),record('complete',null),record('complete','audio',{at:Date.now()-1900000}),record('complete','audio',{depQnh:1018,clearedFt:8000})]) {
    co.setAtcLat(s); assert.deepEqual(calls,[]); assert.deepEqual(questions,[]);
  }
  co.paused=true;co.setAtcLat(record('complete','audio'));
  assert.deepEqual(calls,[]);assert.deepEqual(questions,[]);
  co.paused=false;co.setAtcLat(record('complete','audio'));
  assert.deepEqual(calls,[['QNH',1019]]); assert.equal(questions.length,1);
  await questions[0].onYes();
  co.setAtcLat(record('complete','audio'));
  assert.deepEqual(calls,[['QNH',1019],['FCU',7000]]);
  assert.equal(questions.length,1);
  co.cancelFlight();
});

test('clairance initiale : nouveau vol, lien perdu, pause ou réponse trop ancienne invalident une commande programmée', async () => {
  for(const invalidate of [
    (co,s)=>co.setAtcLat({...s,initialClearanceAudio:null}),
    co=>co.setAtcLat(null),
    co=>{co.paused=true;},
    co=>{co.atcLatRecu=Date.now()-5000;},
    co=>{co.phase='TAKEOFF';},
    (co,s)=>co.setAtcLat({...s,phase:'takeoff'}),
    co=>{co.state.onGround=undefined;},
    co=>co.cancelFlight(),
  ]) {
    let q,writes=0;
    const co=new Copilot({profile,settings:{auto:{baro:false}},aircraft:{squawkIs:()=>true,setFcuAltitude:async()=>{writes++;return true;}}});
    co.state={onGround:true,alt:360};co.phase='PARKED';co.view.fcuAlt=35000;
    co.ask=(id,_en,_fr,options)=>{if(id.startsWith('atc-alt-initial'))q=options;};
    const s={app:'ATC',phase:'cleared',clearedFt:7000,depQnh:1019,squawk:'1234',
      initialClearanceAudio:{id:'valid-text',status:'complete',mode:'text',at:Date.now(),depQnh:1019,clearedFt:7000}};
    co.setAtcLat(s); assert.ok(q && q.valid());
    invalidate(co,s);assert.equal(q.valid(),false);
    await q.onYes(); assert.equal(writes,0);
    co.cancelFlight();
  }
});
