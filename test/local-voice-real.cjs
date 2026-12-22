'use strict';
// Dedicated CI check: explicit download in a test-owned folder, actual
// Windows executable and model, same application voice router as production.
const assert=require('node:assert/strict');
const fsp=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {LocalVoice,assertWave,MODEL}=require('../src/core/local-voice');
const {SpeechOutput}=require('../src/core/speech-output');
(async()=>{
  assert.equal(process.platform,'win32');assert.equal(process.arch,'x64');
  const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'cop26-real-'));
  const local=new LocalVoice(dir);
  const out=path.resolve('voice-samples');
  try{
    assert.equal(local.status().ready,false);
    const installed=await local.install(s=>console.log('Installateur de la voix locale:',s.progress+'%'));
    assert.equal(installed.ok,true,installed.error);
    assert.equal(local.status().ready,true);
    // Air-gapped synthesis path: no fetch and no Azure after pack installation.
    local.fetch=async()=>{throw Error('Unexpected network request during local synthesis')};
    const router=new SpeechOutput({ready:true,speak:()=>{throw Error('Azure should not be called')}},local);
    await fsp.mkdir(out,{recursive:true});
    for(const id of ['bm_george','bf_emma']){
      const r=await router.speak('One hundred knots. V one. Rotate. Positive climb. Gear up.',{engine:'local',localVoice:id});
      assert.equal(r.mime,'audio/wav');assert.equal(r.engine,'local');
      const info=assertWave(r.buf);
      assert(info.seconds>1&&info.peak>50);
      await fsp.writeFile(path.join(out,id+'.wav'),r.buf);
      console.log(id,info);
    }
    // Changing even the token data must fail closed before audio is generated.
    await fsp.appendFile(path.join(local.pack,MODEL.root,'tokens.txt'),'\n');
    await assert.rejects(local.speak('Rotate','bm_george'),/Intégrité/);
    assert.equal(local.status().ready,false);
    console.log('Offline runtime, two real WAV files and tamper rejection verified.');
  }finally{local.close();await fsp.rm(dir,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
