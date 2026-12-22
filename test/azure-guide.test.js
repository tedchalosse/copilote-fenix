'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {openGuidePage}=require('../src/core/azure-guide');
test('guide Azure : seuls les trois identifiants connus ouvrent les URL Microsoft exactes',async()=>{
 const urls=[],open=async url=>urls.push(url);
 for(const id of ['portal','docs','pricing']) assert.deepEqual(await openGuidePage(id,open),{ok:true});
 assert.deepEqual(urls,[
 'https://portal.azure.com/',
 'https://learn.microsoft.com/fr-fr/azure/ai-services/speech-service/get-started-text-to-speech',
 'https://azure.microsoft.com/fr-fr/pricing/details/speech/'
 ]);
 for(const id of ['__proto__','constructor','toString','https://evil.invalid','file:///c:/secret','portal?key=x','javascript:alert(1)',null,{},['portal']]){
  assert.deepEqual(await openGuidePage(id,open),{ok:false});
 }
 assert.equal(urls.length,3);
 assert.deepEqual(await openGuidePage('portal',async()=>{throw Error('failure')}),{ok:false});
});
test('voix locale : jamais de repli Azure, même si pack indisponible ou erreur',async()=>{
 const {SpeechOutput}=require('../src/core/speech-output');
 const events=[];let ready=false;
 const out=new SpeechOutput({ready:true,speak:async(t,v)=>{events.push(['azure',t,v]);return Buffer.from('mp3')}},{status:()=>({ready}),speak:async(t,v)=>{events.push(['local',t,v]);if(t==='error')throw Error('offline');return Buffer.from('wav')}});
 assert.equal(await out.speak('hello',{engine:'local'}),null);
 assert.deepEqual(events,[]);
 ready=true;const x=await out.speak('gear up',{engine:'local',localVoice:'bf_emma'});assert.equal(x.mime,'audio/wav');assert.equal(x.engine,'local');
 await assert.rejects(out.speak('error',{engine:'local'}));
 assert.deepEqual(events,[['local','gear up','bf_emma'],['local','error','bm_george']]);
 const old=await out.speak('old profile',{});assert.equal(old.engine,'azure');assert.equal(old.mime,'audio/mpeg');
});
