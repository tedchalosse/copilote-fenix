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
