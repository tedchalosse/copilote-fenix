'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CHECKLISTS, responsesFor, evaluate } = require('../src/core/checklists');
const R = require('../src/core/checklist-runner');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
function fixture() {
  const now = Date.now(), messages = [], events = [];
  const co = { messages, events, checklist:null, phase:'APPROACH', paused:false,
    state:{t:now, gearPos:1, lv:{}}, settings:{ landingFlaps:'FULL', autobrakeLanding:'LO' },
    atc:'atclat', atcLatRecu:now, atcLat:{depQnh:1018,arrQnh:1018},
    say(...v){messages.push(v)}, warn(...v){messages.push(v)}, info(...v){messages.push(v)}, log(...v){messages.push(v)}, emit(ev,c){events.push({ev,c})} };
  return co;
}
const answer = (co, r) => R.answer(co, { token:R.state(co).token, source:'voice', response:r });
function item(id, challenge) { return CHECKLISTS.find(c=>c.id === id).items.find(v=>v.c === challenge); }
test('réponses spécifiques, identifiant de ligne et aucune action avion pendant une checklist', () => {
  const co=fixture();
  R.start(co,'before-start');
  const initial=R.state(co).token;
  assert.equal(answer(co,'checked'),false); assert.equal(answer(co,'yes'),false);
  assert.equal(co.checklist.index,0);
  assert.equal(R.command(co, `checklist response ${initial} completed`),true);
  assert.equal(co.checklist.index,1);
  assert.equal(R.state(co).items[0].result,'manual');
  assert.equal(R.command(co, `checklist response ${initial} removed`),true);
  assert.equal(co.checklist.index,1, 'une ancienne réponse ne valide pas la nouvelle ligne');
  assert.equal(answer(co,'removed'),true);
  assert.equal(co.checklist.index,2);
});
test('absence LVar : non vérifié, confirmation explicite requise et étiquetée pilote', () => {
  const co=fixture();
  R.start(co,'approach'); answer(co,'confirmed');answer(co,'checked');
  assert.equal(co.checklist.index,2);
  assert.equal(answer(co,'on'),false); assert.equal(R.state(co).items[2].result,'unknown');
  assert.equal(answer(co,'on'),false); assert.equal(co.checklist.index,2);
  assert.equal(answer(co,'confirm manually'),true);
  assert.equal(R.state(co).items[2].result,'manual');
  assert.equal(R.state(co).items[2].verification,'unknown');
});
test('écart capteur : pas de deuxième réponse forcée, absence suivante ne masque pas un écart', () => {
  const co=fixture(); R.start(co,'approach'); answer(co,'confirmed'); answer(co,'checked');
  co.state.lv.S_OH_SIGNS=0; assert.equal(answer(co,'on'),false); assert.equal(R.state(co).items[2].verification,'mismatch');
  assert.equal(answer(co,'on'),false); assert.equal(answer(co,'confirm manually'),false);
  delete co.state.lv.S_OH_SIGNS; assert.equal(answer(co,'on'),false); assert.equal(R.state(co).items[2].manualFallback,false);
  assert.equal(answer(co,'confirm manually'),false);
  co.state.lv.S_OH_SIGNS=1; co.state.t=Date.now(); assert.equal(answer(co,'on'),true); assert.equal(R.state(co).items[2].result,'ok');
});
test('train : levier/position réellement lus, pas de promesse sur les trains principaux', () => {
  const co=fixture();R.start(co,'landing');answer(co,'landing no blue');
  co.state.lv.S_MIP_GEAR=0;co.state.gearPos=0;
  assert.equal(answer(co,'down'),false); assert.equal(R.state(co).items[1].verification,'mismatch');
  co.state.lv.S_MIP_GEAR=1;co.state.gearPos=1;
  assert.equal(answer(co,'down'),false);assert.equal(R.state(co).items[1].verification,'unknown');assert.match(R.state(co).items[1].detail,/autres trains/);
  assert.equal(answer(co,'confirm manually'),true);assert.equal(R.state(co).items[1].result,'manual');
});
test('frâicheur, valeurs distinctes et consignes configurées', () => {
  const now=10000,ctx={phase:'APPROACH',landingFlaps:'FULL',landingAutobrake:'LO',arrQnh:1018};
  let s={t:now,lv:{S_FC_FLAPS:4,I_MIP_AUTOBRAKE_LO_L:1,I_MIP_AUTOBRAKE_MED_L:0,I_MIP_AUTOBRAKE_MAX_L:0}};
  assert.equal(evaluate(item('landing','Flaps'),s,ctx,now).status,'verified');
  assert.equal(evaluate(item('landing','Flaps'),s,ctx,now+1501).status,'unknown');
  assert.equal(evaluate(item('landing','Flaps'),s,ctx,now-1).status,'unknown');
  assert.equal(evaluate(item('landing','Flaps'),s,{...ctx,landingFlaps:'3'},now).status,'mismatch');
  assert.equal(evaluate(item('landing','Autobrake'),s,ctx,now).status,'verified');
  delete s.lv.I_MIP_AUTOBRAKE_MAX_L;
  assert.equal(evaluate(item('landing','Autobrake'),s,ctx,now).status,'unknown');
  s.lv={I_FCU_EFIS1_QNH:1,I_FCU_EFIS2_QNH:1,N_FCU_EFIS1_BARO_HPA:1018,N_FCU_EFIS2_BARO_HPA:1018};
  assert.equal(evaluate(item('approach','Baro ref'),s,ctx,now).status,'verified');
  delete s.lv.N_FCU_EFIS2_BARO_HPA;
  assert.equal(evaluate(item('approach','Baro ref'),s,ctx,now).status,'unknown');
  s.lv={N_MISC_PERF_TO_V1:140,N_MISC_PERF_TO_VR:144,N_MISC_PERF_TO_V2:0};
  assert.equal(evaluate(item('before-takeoff','V1, VR, V2'),s,ctx,now).status,'mismatch');
  s.lv.N_MISC_PERF_TO_V2=150;assert.equal(evaluate(item('before-takeoff','V1, VR, V2'),s,ctx,now).status,'verified');
  assert.equal(evaluate(item('parking','Engines'),{t:now,enginesRunning:0},ctx,now).status,'unknown');
  assert.equal(evaluate(item('parking','Engines'),{t:now,eng1:0,eng2:1},ctx,now).status,'mismatch');
});
test('fallback bouton est explicite et ne valide pas une nouvelle contradiction', () => {
  const co=fixture();R.start(co,'approach');answer(co,'confirmed');answer(co,'checked');
  assert.equal(R.answer(co,{token:R.state(co).token,source:'button',manual:true}),false);
  assert.equal(R.answer(co,{token:R.state(co).token,source:'button'}),false);
  co.state.lv.S_OH_SIGNS=0;
  assert.equal(R.answer(co,{token:R.state(co).token,source:'button',manual:true}),false);
  assert.equal(R.state(co).items[2].result,'warn');
  co.state.lv.S_OH_SIGNS=1;
  assert.equal(R.answer(co,{token:R.state(co).token,source:'button'}),true);
});
test('fin de checklist : distinctions mesures et contrôles pilote', () => {
  const co=fixture(); R.start(co,'after-start');
  for(const response of ['as required','checked','set','zero']) assert.equal(answer(co,response),true);
  const final=co.events.at(-1).c;
  assert.equal(final.done,true);assert.equal(final.token,null);assert(final.items.every(x=>x.result==='manual'));
  assert.equal(co.checklist,null); assert.match(co.messages.at(-1)[1],/0 mesure\(s\) conforme\(s\), 4 contrôle/);
});
test('Vosk : grammaire des réponses, challenge périmé et propre synthèse exclus', async () => {
  const instances=[],commands=[];let now=1000;
  class Recognizer { constructor(_rate,grammar){this.grammar=JSON.parse(grammar);instances.push(this)} on(ev,fn){if(ev==='result')this.result=t=>fn({result:{text:t}})} remove(){this.removed=true} }
  class AudioContext {constructor(){this.sampleRate=16000;this.destination={}} createMediaStreamSource(){return {connect(){}}} createScriptProcessor(){return {connect(){},disconnect(){}}} close(){} }
  const box={window:{Vosk:{createModel:async()=>({KaldiRecognizer:Recognizer})}}, navigator:{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[]})}},AudioContext,
    Date:{now:()=>now},setTimeout:()=>0,console};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/ui/voice.js'),'utf8'),box);
  const voice=box.window.CopiloteVoice;
  await voice.init('fake',{onCommand:cmd=>commands.push(cmd)});
  for(const def of CHECKLISTS)for(const it of def.items)for(const r of responsesFor(it))assert(instances[0].grammar.includes(r),r);
  voice.setChecklistContext('cl-1-0');voice.setContinuous(true);let old=instances.at(-1);old.result('standard');
  assert.deepEqual(commands,['checklist response cl-1-0 standard']);
  voice.setChecklistContext('cl-1-1');old.result('checked');assert.equal(commands.length,1);
  instances.at(-1).result('yes');assert.equal(commands.at(-1),'yes');
  old=instances.at(-1);voice.setSpeaking(true);old.result('gear up');assert.equal(commands.length,2);
  voice.setSpeaking(false);old.result('gear up');instances.at(-1).result('gear up');assert.equal(commands.length,2);
  now+=400;instances.at(-1).result('gear up');assert.equal(commands.at(-1),'gear up');
  voice.setChecklistContext(null);instances.at(-1).result('checked');assert.equal(commands.length,3,'checked hors checklist ne déclenche pas une action');
});
test('intégration Copilot.cmd : réponse de checklist et question de geste restent séparées', async () => {
  const { Copilot }=require('../src/core/copilot');
  const profile=require('../src/profiles/fenix-a320.json');
  const c=new Copilot({ aircraft:{},profile,log:()=>{} });
  c.phase='APPROACH';c.state={ t:Date.now(), lv:{S_OH_SIGNS:1} };
  let gestures=0;c.pending={id:'gear'};c.answer=yes=>{if(yes)gestures++};
  await c.cmd('approach checklist');
  const t=c._checklistPublic().token;
  await c.cmd('checked'); assert.equal(gestures,0); assert.equal(c.checklist.index,0);
  await c.cmd('yes');assert.equal(gestures,0);assert.equal(c.checklist.index,0); c.answer(true);assert.equal(gestures,1);
  await c.cmd(`checklist response ${t} confirmed`);assert.equal(c.checklist.index,1);assert.equal(gestures,1);
  await c.cmd(`checklist response ${t} checked`);assert.equal(c.checklist.index,1);
  assert.equal(c.checklistAnswer({token:c._checklistPublic().token,source:'button'}),true);
  assert.equal(c.checklist.index,2);
  await c.cmd(`checklist response ${c._checklistPublic().token} on`);assert.equal(c._checklistPublic().items[2].result,'ok');
  c.stopChecklist(); assert.equal(c.checklist,null);
});
