'use strict';
// Offline Kokoro TTS. The application does not include sherpa-onnx or eSpeak;
// explicit install retrieves two immutable upstream packages, verifies all bytes,
// and runs the isolated upstream CLI. Nothing is sent to a synthesis service.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const INTEGRITY = require('./local-voice-integrity.json');

const RELEASE = 'v1.13.6';
const RUNTIME = Object.freeze({
  root: 'sherpa-onnx-v1.13.6-win-x64-shared-MT-Release',
  size: 24497928,
  sha256: '4a296ee44c0997ab9fd4d30d7196446ab77e0ef34f0ce66b5e01b3339fce4613',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.6/sherpa-onnx-v1.13.6-win-x64-shared-MT-Release.tar.bz2',
});
const MODEL = Object.freeze({
  root: 'kokoro-int8-en-v0_19',
  size: 103248205,
  sha256: 'c9f0dd393615805b0bab050c340834d5e684e732aec91c0e860cd30e982c08bd',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-en-v0_19.tar.bz2',
});
const TOTAL = RUNTIME.size + MODEL.size;
const PACKAGE = 'sherpa-v1.13.6-kokoro-en-v0_19-int8';
const LOCAL_VOICES = Object.freeze([
  Object.freeze({id:'bm_george',name:'George (anglais britannique, local)',label:'George (anglais britannique, local)',sid:9}),
  Object.freeze({id:'bf_emma',name:'Emma (anglais britannique, local)',label:'Emma (anglais britannique, local)',sid:7}),
]);
const BIN_FILES = ['sherpa-onnx-offline-tts.exe','onnxruntime.dll','onnxruntime_providers_shared.dll'];
const MODEL_FILES = ['model.int8.onnx','voices.bin','tokens.txt','espeak-ng-data/phontab','LICENSE'];
const MAX_WAV = 4 * 1024 * 1024;
const MAX_PENDING = 3;
// Only these constant, non-personal cockpit callouts are persisted.
const STATIC_CALLOUTS=Object.freeze(['One hundred knots','V1','Rotate','Positive climb','Gear up?','Reverse green','Go around']);
const spokenText=t=>t==='V1'?'V one':t;

const publicError = s => new Error(s);
const allowedDownloadUrl = url => {
  const u = new URL(url);
  return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
    ['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(u.hostname);
};

async function downloadFixed(asset, file, signal, report, fetchImpl) {
  // Follow only known HTTPS official asset redirects. The expected digest
  // and exact byte count are verified even if Content-Length is absent.
  let url = asset.url;
  let response;
  for (let n = 0; n < 6; n++) {
    if (!allowedDownloadUrl(url)) throw publicError('Destination de téléchargement refusée.');
    response = await fetchImpl(url, {redirect:'manual',signal,credentials:'omit'});
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get('location');
      await response.body?.cancel().catch(()=>{});
      if (!next) throw publicError('Redirection de téléchargement invalide.');
      url = new URL(next,url).href;
      continue;
    }
    break;
  }
  if (!response || response.status !== 200 || !response.body) throw publicError('Téléchargement indisponible.');
  const sizeHeader = response.headers.get('content-length');
  if (sizeHeader !== null && Number(sizeHeader) !== asset.size) {
    await response.body.cancel().catch(()=>{});
    throw publicError('Taille inattendue du téléchargement.');
  }
  const hash = crypto.createHash('sha256');
  let received = 0;
  const fd = await fsp.open(file,'wx');
  try {
    for await (const chunk of response.body) {
      if (signal.aborted) throw publicError('Téléchargement annulé.');
      const b = Buffer.from(chunk);
      received += b.length;
      if (received > asset.size) throw publicError('Taille excessive du téléchargement.');
      hash.update(b);
      await fd.writeFile(b);
      report(received);
    }
    if (received !== asset.size || hash.digest('hex') !== asset.sha256) throw publicError('Intégrité du téléchargement non vérifiée.');
  } finally { await fd.close(); }
}

function verifyArchiveListing(namesText, detailText, root) {
  // bsdtar on Windows and GNU tar both print one name per line on -tf, and
  // file type in the first column on -tvf. Disallow all special files and
  // Windows traversal, alternate streams, aliases/device paths.
  const lines = text => String(text).replace(/\r/g,'').split('\n').filter(Boolean);
  const names = lines(namesText);
  const details = lines(detailText);
  if (!names.length || names.length > 2000 || names.length !== details.length) throw publicError('Archive de voix non reconnue.');
  const seen = new Set();
  for (let i=0;i<names.length;i++) {
    const name=names[i];
    const type=details[i][0];
    if (!['-','d'].includes(type)) throw publicError('Type de fichier interdit dans l’archive.');
    if (name.length>240 || !/^[A-Za-z0-9._! /-]+$/.test(name)) throw publicError('Chemin interdit dans l’archive.');
    const clean = name.replace(/\/$/,'');
    if (clean!==root && !clean.startsWith(root+'/')) throw publicError('Dossier inattendu dans l’archive.');
    const parts=clean.split('/');
    if (parts.some(p=>!p || p==='.' || p==='..' || /[. ]$/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) throw publicError('Chemin Windows interdit dans l’archive.');
    const low=clean.toLowerCase();
    if (seen.has(low)) throw publicError('Chemin d’archive dupliqué.');
    seen.add(low);
    if(type==='-' && name.endsWith('/')) throw publicError('Type de fichier d’archive incohérent.');
  }
  return new Set(names.map(s=>s.replace(/\/$/,'')));
}

function assertWave(buf) {
  if (!Buffer.isBuffer(buf) || buf.length<44 || buf.length>MAX_WAV ||
      buf.toString('ascii',0,4)!=='RIFF' || buf.toString('ascii',8,12)!=='WAVE' ||
      buf.readUInt32LE(4)!==buf.length-8) throw publicError('Fichier audio local non valide.');
  let fmt, data;
  for(let i=12;i+8<=buf.length;) {
    const tag=buf.toString('ascii',i,i+4), size=buf.readUInt32LE(i+4), start=i+8;
    if(size>buf.length-start) throw publicError('Bloc audio local invalide.');
    if(tag==='fmt ') {
      if(size<16) throw publicError('Format local invalide.');
      fmt={format:buf.readUInt16LE(start),channels:buf.readUInt16LE(start+2),rate:buf.readUInt32LE(start+4),bits:buf.readUInt16LE(start+14)};
    }
    if(tag==='data') data=buf.subarray(start,start+size);
    i=start+size+(size%2);
  }
  if(!fmt || fmt.format!==1 || fmt.channels!==1 || fmt.bits!==16 || fmt.rate<8000 || fmt.rate>48000 ||
      !data || data.length%2 || data.length<fmt.rate*0.2 || data.length>fmt.rate*2*45)
    throw publicError('Format ou durée de voix locale inattendus.');
  let peak=0, energy=0;
  for(let i=0;i+1<data.length;i+=2) {const n=data.readInt16LE(i);peak=Math.max(peak,Math.abs(n));energy+=n*n;}
  const rms=Math.sqrt(energy/(data.length/2));
  if(peak<32 || rms<2) throw publicError('Synthèse locale silencieuse.');
  return {sampleRate:fmt.rate,seconds:data.length/(2*fmt.rate),peak,rms};
}

function isSafeFile(file) {
  try{const s=fs.lstatSync(file);return s.isFile()&&!s.isSymbolicLink()&&s.size>0;}catch{return false;}
}
function isSafeDir(dir) {
  try{const s=fs.lstatSync(dir);return s.isDirectory()&&!s.isSymbolicLink();}catch{return false;}
}
function voiceArgs(modelDir,output,voice,text) {
  if(!LOCAL_VOICES.some(v=>v.id===voice.id&&v.sid===voice.sid)) throw publicError('Voix locale inconnue.');
  return ['--kokoro-model='+path.join(modelDir,'model.int8.onnx'),
    '--kokoro-voices='+path.join(modelDir,'voices.bin'),
    '--kokoro-tokens='+path.join(modelDir,'tokens.txt'),
    '--kokoro-data-dir='+path.join(modelDir,'espeak-ng-data'),
    '--num-threads=2','--sid='+voice.sid,'--output-filename='+output,text];
}

class LocalVoice {
  constructor(dir,options={}) {
    this.root = path.resolve(dir,'local-tts');
    this.pack = path.join(this.root,PACKAGE);
    this.runtimeDir=path.join(this.pack,RUNTIME.root,'bin');
    this.modelDir=path.join(this.pack,MODEL.root);
    this.exe=path.join(this.runtimeDir,BIN_FILES[0]);
    this.supported=(options.platform||process.platform)==='win32'&&(options.arch||process.arch)==='x64';
    // Dependencies injected only by Node tests; renderer has no path/URL control.
    this.fetch=options.fetch||globalThis.fetch;
    this.exec=options.exec||exec;
    const windows=process.env.SystemRoot||'C:\\Windows';
    this.tar=options.tar||path.win32.join(windows,'System32','tar.exe');
    this.systemPath=path.win32.join(windows,'System32');
    this.cache=new Map();
    this.integrityCache=new Map();this.integrityFailed=false;
    this.pending=[];this.warmQueue=[];this.warmVoice='';
    this.installing=false;this.progress=0;this.error='';this.closed=false;
    this.installController=null;this.active=null;this.activeController=null;
  }
  _complete(at=this.pack) {
    const bin=path.join(at,RUNTIME.root,'bin'),model=path.join(at,MODEL.root);
    return isSafeDir(at)&&isSafeDir(bin)&&isSafeDir(model)&&isSafeDir(path.join(model,'espeak-ng-data'))&&
      BIN_FILES.every(f=>isSafeFile(path.join(bin,f)))&&MODEL_FILES.every(f=>isSafeFile(path.join(model,f)));
  }
  _ready() {
    if(!this.supported || this.integrityFailed || !this._complete()) return false;
    const mark=path.join(this.pack,'verified.json');
    if(!isSafeFile(mark)) return false;
    try{return fs.statSync(mark).size<512&&JSON.parse(fs.readFileSync(mark,'utf8')).package===PACKAGE;}catch{return false;}
  }
  status() {
    const ready=this._ready();
    return {supported:this.supported,ready,installing:this.installing,
      progress:ready&&!this.installing?100:this.progress,error:this.error,
      downloadBytes:TOTAL,voiceIds:LOCAL_VOICES.map(v=>v.id),voices:LOCAL_VOICES};
  }
  async _verify(at=this.pack,signal=null) {
    // Pin every extracted runtime/model/data file, independently of the local marker.
    // The per-process cache records stat identities; any changed file is rehashed.
    const expected=new Set(Object.keys(INTEGRITY));
    const expectedDirs=new Set();
    for(const f of expected) {let d=path.posix.dirname(f);while(d!=='.'){expectedDirs.add(d);d=path.posix.dirname(d);}}
    const walk=async (dir,prefix='')=>{
      const st=await fsp.lstat(dir);if(!st.isDirectory()||st.isSymbolicLink())throw publicError('Intégrité locale non vérifiée.');
      for(const entry of await fsp.readdir(dir,{withFileTypes:true})) {
        const rel=prefix?prefix+'/'+entry.name:entry.name;
        if(!prefix&&rel==='verified.json')continue;
        if(entry.isSymbolicLink())throw publicError('Intégrité locale non vérifiée.');
        if(entry.isDirectory()) {if(!expectedDirs.has(rel))throw publicError('Intégrité locale non vérifiée.');await walk(path.join(dir,entry.name),rel);}
        else if(!entry.isFile()||!expected.has(rel))throw publicError('Intégrité locale non vérifiée.');
      }
    };
    await walk(at);
    for(const [rel,known] of Object.entries(INTEGRITY)) {
      if(signal?.aborted)throw publicError('Vérification annulée.');
      const file=path.join(at,...rel.split('/'));
      const st=await fsp.lstat(file);
      if(!st.isFile()||st.isSymbolicLink()||st.size!==known.size)throw publicError('Intégrité locale non vérifiée.');
      const sig=[st.size,st.mtimeMs,st.ctimeMs,st.ino].join(':');
      if(this.integrityCache.get(file)!==sig){
        const h=crypto.createHash('sha256');
        for await(const b of fs.createReadStream(file)){if(signal?.aborted)throw publicError('Vérification annulée.');h.update(b);}
        if(h.digest('hex')!==known.sha256)throw publicError('Intégrité locale non vérifiée.');
        this.integrityCache.set(file,sig);
      }
    }
  }
  _env() {
    const env={};
    for(const [k,v] of Object.entries(process.env)) if(/^(SystemRoot|WINDIR|TEMP|TMP|USERPROFILE|LOCALAPPDATA|APPDATA)$/i.test(k)) env[k]=v;
    env.PATH=this.systemPath;
    return env;
  }
  async _tar(args,signal) {
    return this.exec(this.tar,args,{windowsHide:true,shell:false,signal,timeout:120000,maxBuffer:2*1024*1024,env:this._env()});
  }
  async _extract(asset,file,destination,signal,selected) {
    const a=await this._tar(['-tf',file],signal);
    const b=await this._tar(['-tvf',file],signal);
    const paths=verifyArchiveListing(a.stdout,b.stdout,asset.root);
    if(selected?.some(p=>!paths.has(p))) throw publicError('Contenu du moteur non reconnu.');
    await this._tar(['-xf',file,'-C',destination,...(selected||[])],signal);
  }
  async install(onProgress=()=>{}) {
    if(!this.supported) return {ok:false,error:'Voix locale disponible sur Windows x64.'};
    if(this.closed) return {ok:false,error:'Application fermée.'};
    if(this.installing) return {ok:false,error:'Téléchargement déjà en cours.'};
    this.installing=true;this.progress=0;this.error='';
    if(this._ready()) {
      try{await this._verify();this.installing=false;this.progress=100;return {ok:true};}catch{this.integrityFailed=true;this.integrityCache.clear();}
    }
    const controller=new AbortController();this.installController=controller;
    const timer=setTimeout(()=>controller.abort(),12*60*1000);timer.unref?.();
    let staging=null,previous=-1,last=0;
    const progress=(percent,force=false)=>{
      this.progress=Math.min(99,Math.max(0,Math.floor(percent)));
      if(force || this.progress!==previous && Date.now()-last>=250) {
        previous=this.progress;last=Date.now();try{onProgress(this.status());}catch{}
      }
    };
    try {
      await fsp.mkdir(this.root,{recursive:true});
      if(!isSafeDir(this.root)) throw publicError('Dossier local invalide.');
      staging=await fsp.mkdtemp(path.join(this.root,'.install-'));
      const stage=path.join(staging,'pack');await fsp.mkdir(stage);
      const rt=path.join(staging,'runtime.tar.bz2'), model=path.join(staging,'model.tar.bz2');
      progress(0,true);
      await downloadFixed(RUNTIME,rt,controller.signal,n=>progress(n/TOTAL*92),this.fetch);
      await downloadFixed(MODEL,model,controller.signal,n=>progress((RUNTIME.size+n)/TOTAL*92),this.fetch);
      progress(93,true);
      await this._extract(RUNTIME,rt,stage,controller.signal,BIN_FILES.map(f=>RUNTIME.root+'/bin/'+f));
      progress(96,true);
      await this._extract(MODEL,model,stage,controller.signal);
      if(controller.signal.aborted) throw publicError('Téléchargement annulé.');
      if(!this._complete(stage)) throw publicError('Fichiers de voix manquants.');
      await this._verify(stage,controller.signal);
      await fsp.writeFile(path.join(stage,'verified.json'),JSON.stringify({package:PACKAGE,runtime:RUNTIME.sha256,model:MODEL.sha256}),{flag:'wx'});
      // A stale/partial installation is removed only within the dedicated
      // pack directory; never replace the whole user profile.
      await fsp.rm(this.pack,{recursive:true,force:true});
      await fsp.rename(stage,this.pack);
      this.integrityCache.clear();this.integrityFailed=false;this.progress=100;this.error='';return {ok:true};
    } catch(e) {
      this.progress=0;
      // Do not leak archive paths, process arguments, URLs or spoken text.
      this.error=controller.signal.aborted?'Installation annulée ou délai dépassé.':
        /^Téléchargement|^Intégrité|^Taille|^Archive|^Chemin|^Type de fichier|^Dossier|^Fichiers|^Contenu|^Destination|^Redirection/.test(e?.message||'')?String(e.message).slice(0,120):
        'Installation locale impossible. Vérifie la connexion et réessaie.';
      return {ok:false,error:this.error};
    } finally {
      clearTimeout(timer);
      if(staging) await fsp.rm(staging,{recursive:true,force:true}).catch(()=>{});
      this.installing=false;this.installController=null;
      try{onProgress(this.status());}catch{}
    }
  }
  cancel() { this.installController?.abort();return {ok:true}; }
  // A persistent bounded cache for fixed callouts only. Variable flight
  // messages never get written to disk (temp output is removed immediately).
  _staticFile(job) {
    const index=STATIC_CALLOUTS.indexOf(job.text);
    return index<0?null:path.join(this.root,'callouts-'+PACKAGE,job.voice.id+'-'+index+'.wav');
  }
  async _diskRead(job) {
    const f=this._staticFile(job);if(!f||!isSafeDir(path.dirname(f))||!isSafeFile(f)||!isSafeFile(f+'.sha256'))return null;
    try{if((await fsp.stat(f)).size>MAX_WAV||(await fsp.stat(f+'.sha256')).size!==64)return null;
      const b=await fsp.readFile(f),hash=await fsp.readFile(f+'.sha256','utf8');
      if(crypto.createHash('sha256').update(b).digest('hex')!==hash)return null;
      assertWave(b);return b;
    }catch{return null;}
  }
  async _diskWrite(job,buf) {
    const f=this._staticFile(job);if(!f||buf.length>512*1024)return;
    const dir=path.dirname(f);let stage;
    try{await fsp.mkdir(dir,{recursive:true});if(!isSafeDir(dir))return;
      stage=await fsp.mkdtemp(path.join(dir,'.tmp-'));
      const a=path.join(stage,'audio'),h=path.join(stage,'hash');
      await fsp.writeFile(a,buf,{flag:'wx'});await fsp.writeFile(h,crypto.createHash('sha256').update(buf).digest('hex'),{flag:'wx'});
      await fsp.rm(f,{force:true});await fsp.rm(f+'.sha256',{force:true});
      await fsp.rename(a,f);await fsp.rename(h,f+'.sha256');
    }catch{}finally{if(stage)await fsp.rm(stage,{recursive:true,force:true}).catch(()=>{});}
  }
  warm(voiceId='bm_george') {
    const voice=LOCAL_VOICES.find(v=>v.id===voiceId);
    if(this.closed||!voice||!this._ready()||this.installing)return {ok:false};
    if(this.warmVoice===voice.id&&(this.warmQueue.length||this.active?.warm))return {ok:true};
    this.warmVoice=voice.id;
    this.warmQueue=STATIC_CALLOUTS.map(text=>({voice,text,key:crypto.createHash('sha256').update(voice.id+'\n'+text).digest('hex'),warm:true,at:0,resolve:()=>{},reject:()=>{}}));
    if(this.active?.warm&&this.active.voice.id!==voice.id)this.activeController?.abort();
    this._drain();return {ok:true};
  }
  stopWarm() {this.warmVoice='';this.warmQueue=[];if(this.active?.warm)this.activeController?.abort();return {ok:true};}
  speak(text,voiceId='bm_george') {
    if(this.closed || !this._ready() || this.installing) return Promise.reject(publicError('Voix locale non disponible.'));
    const voice=LOCAL_VOICES.find(v=>v.id===voiceId);
    text=typeof text==='string'?text.trim():'';
    // The last positional argument is text, never an option or shell script.
    if(!voice || !text || text.length>500 || text.startsWith('-') || /[\u0000-\u001f\u007f]/.test(text))
      return Promise.reject(publicError('Annonce locale invalide.'));
    const key=crypto.createHash('sha256').update(voice.id+'\n'+text).digest('hex');
    if(this.pending.length>=MAX_PENDING) return Promise.reject(publicError('File de voix locale occupée.'));
    return new Promise((resolve,reject)=>{
      if(this.active?.warm&&this.active.key===key){
        this.active.warm=false;this.active.at=Date.now();this.active.resolve=resolve;this.active.reject=reject;return;
      }
      this.pending.push({voice,text,key,resolve,reject,at:Date.now()});
      if(this.active?.warm)this.activeController?.abort();
      this._drain();
    });
  }
  async _drain() {
    if(this.active || this.closed) return;
    const job=this.pending.shift()||this.warmQueue.shift();
    if(!job) return;
    this.active=job;const controller=new AbortController();this.activeController=controller;
    let temp;
    try {
      if(!job.warm&&Date.now()-job.at>12000) throw publicError('Annonce locale expirée.');
      if(!this._ready()) throw publicError('Voix locale non disponible.');
      try{await this._verify(this.pack,controller.signal);}catch(e){if(!controller.signal.aborted)this.integrityFailed=true;throw e;}
      let cached=this.cache.get(job.key)||await this._diskRead(job);
      if(cached){this.cache.delete(job.key);this.cache.set(job.key,cached);
        while(this.cache.size>16||[...this.cache.values()].reduce((n,b)=>n+b.length,0)>12*1024*1024)this.cache.delete(this.cache.keys().next().value);
        this.error='';if(!job.warm&&Date.now()-job.at>15000)throw publicError('Annonce locale expirée.');job.resolve(Buffer.from(cached));return;}
      temp=await fsp.mkdtemp(path.join(this.root,'.sample-'));
      const wav=path.join(temp,'speech.wav');
      await this.exec(this.exe,voiceArgs(this.modelDir,wav,job.voice,spokenText(job.text)),{
        windowsHide:true,shell:false,cwd:this.runtimeDir,env:this._env(),signal:controller.signal,
        timeout:25000,maxBuffer:512*1024
      });
      if(!isSafeFile(wav)||(await fsp.stat(wav)).size>MAX_WAV) throw publicError('Sortie audio locale absente.');
      const buf=await fsp.readFile(wav);assertWave(buf);
      await this._diskWrite(job,buf);
      this.cache.set(job.key,Buffer.from(buf));
      // A small ephemeral LRU prevents repeated loading on common callouts.
      while(this.cache.size>16||[...this.cache.values()].reduce((n,b)=>n+b.length,0)>12*1024*1024)
        this.cache.delete(this.cache.keys().next().value);
      this.error='';
      if(!job.warm&&Date.now()-job.at>15000)throw publicError('Annonce locale expirée.');
      job.resolve(buf);
    } catch(e) {
      if(job.warm&&!this.integrityFailed){
        // Pre-warming yields to live voice output and retries interrupted work
        // once later, without exposing a spurious synthesis error.
        if(controller.signal.aborted&&!this.closed&&job.voice.id===this.warmVoice&&!job.retried){job.retried=true;this.warmQueue.push(job);}
      } else this.error=controller.signal.aborted?'Synthèse locale annulée.':this.integrityFailed?
        'Intégrité locale non vérifiée. Réinstalle la voix.':
        'Synthèse locale indisponible. Les annonces restent en texte.';
      job.reject(publicError(this.error||'Préparation locale interrompue.'));
    } finally {
      if(temp) await fsp.rm(temp,{recursive:true,force:true}).catch(()=>{});
      this.active=null;this.activeController=null;this._drain();
    }
  }
  close() {
    this.closed=true;this.stopWarm();this.cancel();this.activeController?.abort();
    for(const job of this.pending.splice(0)) job.reject(publicError('Application fermée.'));
    this.cache.clear();this.integrityCache.clear();
  }
}
module.exports={LocalVoice,LOCAL_VOICES,RUNTIME,MODEL,TOTAL,PACKAGE,verifyArchiveListing,assertWave,downloadFixed,voiceArgs};
