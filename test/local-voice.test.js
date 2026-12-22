'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {LocalVoice,LOCAL_VOICES,RUNTIME,MODEL,TOTAL,verifyArchiveListing,assertWave,downloadFixed,voiceArgs}=require('../src/core/local-voice');
function wav(amplitude=5000) {
  const count=24000,b=Buffer.alloc(44+count*2);
  b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);
  b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);
  b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);
  b.write('data',36);b.writeUInt32LE(count*2,40);
  for(let i=0;i<count;i++)b.writeInt16LE(i%2?-amplitude:amplitude,44+i*2);
  return b;
}
test('Pinned pack, canonical British voice IDs, local CLI fixed arguments',()=>{
  assert.equal(TOTAL,127746133);
  assert.match(RUNTIME.url,/v1\.13\.6/);assert.match(MODEL.url,/kokoro-int8-en-v0_19/);
  assert.deepEqual(LOCAL_VOICES.map(v=>[v.id,v.sid]),[['bm_george',9],['bf_emma',7]]);
  const a=voiceArgs('C:/fixed model','C:/out.wav',LOCAL_VOICES[0],'Gear up?');
  assert(a.includes('--sid=9'));assert.equal(a.at(-1),'Gear up?');
  assert(a.some(v=>v.includes('model.int8.onnx')));
  assert.throws(()=>voiceArgs('x','x',{id:'bm_george',sid:99},'X'));
});
test('Reject unsafe archive names, links, duplicate aliases and special paths',()=>{
  assert.equal(verifyArchiveListing('root/\nroot/bin/\nroot/bin/app.exe\n','drwxr-xr-x details\ndrwxr-xr-x details\n-rw-r--r-- details','root').size,3);
  for(const name of ['../foo','root/../foo','root/C:foo','/root/foo','root/CON.txt','root/file.','root/a\\b','else/a'])assert.throws(()=>verifyArchiveListing(name,'-rw-r--r--','root'));
  assert.throws(()=>verifyArchiveListing('root/a','lrwxrwxrwx','root'));
  assert.throws(()=>verifyArchiveListing('root/A\nroot/a','- details\n- details','root'));
});
test('Require playable non-silent PCM WAV and reject malformed or silent media',()=>{
  assert.equal(assertWave(wav()).seconds,1);
  assert.throws(()=>assertWave(wav(0)));assert.throws(()=>assertWave(Buffer.from('not audio')));
  const b=wav();b.writeUInt32LE(99,40);assert.throws(()=>assertWave(b.subarray(0,50)));
});
test('Verified download uses fixed hash and length, rejects wrong payload and unapproved redirect',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cop26-unit-'));
  const signal=new AbortController().signal;
  const bytes=Buffer.from('abc');
  const asset={url:'https://github.com/x/y',size:3,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};
  try{
    await downloadFixed(asset,path.join(dir,'good'),signal,()=>{},async()=>new Response(bytes));
    assert.deepEqual(await fs.readFile(path.join(dir,'good')),bytes);
    await assert.rejects(downloadFixed(asset,path.join(dir,'bad'),signal,()=>{},async()=>new Response('xyz')),/Intégrité/);
    await assert.rejects(downloadFixed(asset,path.join(dir,'redirect'),signal,()=>{},async()=>new Response(null,{status:302,headers:{location:'https://example.com/evil'}})),/refusée/);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('Local voice status never silently installs or synthesizes unavailable pack',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cop26-empty-'));let fetched=0;
  const local=new LocalVoice(dir,{platform:'win32',arch:'x64',fetch:async()=>{fetched++;throw Error('offline')}});
  try{
    assert.equal(local.status().ready,false);assert.equal(local.status().supported,true);
    await assert.rejects(local.speak('Rotate','bm_george'),/non disponible/);
    assert.equal(local.warm().ok,false);assert.equal(fetched,0);
    const r=await local.install();assert.equal(r.ok,false);assert.equal(fetched,1);assert.equal(local.status().installing,false);
  }finally{local.close();await fs.rm(dir,{recursive:true,force:true});}
});
