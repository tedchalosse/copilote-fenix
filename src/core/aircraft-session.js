'use strict';
// Each real Fenix controller receives its own non-reusable capability. A
// delayed step from an old aircraft cannot regain permission after A→B→A.
// The supplied simulator additionally verifies current, fresh Fenix identity.
class AircraftSessionGate {
  constructor(sim,fenix){this.sim=sim;this.fenix=fenix;this.current=null;}
  open(epoch){this.current=Object.freeze({epoch});return this.current;}
  revoke(){this.current=null;}
  active(token){return !!token&&token===this.current&&this.sim.canWriteFenix(token.epoch)===true;}
  transports(token){
    const g=this,requireActive=()=>{if(!g.active(token))throw new Error('Profil Fenix inactif : action ignorée.');};
    const sim={
      get connected(){return g.active(token)&&g.sim.connected;},
      get state(){return g.active(token)?g.sim.state:{};},
      get appr(){return g.active(token)?g.sim.appr:null;},
      readLvar(name){return g.active(token)?g.sim.readLvar(name):null;},
      writeLvar(...args){requireActive();return g.sim.writeLvar(...args);},
      sendEvent(...args){requireActive();return g.sim.sendEvent(...args);},
    };
    const fenix={
      async readSwitch(...args){requireActive();const v=await g.fenix.readSwitch(...args);return g.active(token)?v:null;},
      async writeInt(...args){requireActive();return g.fenix.writeInt(...args);},
    };
    return {sim,fenix};
  }
}
function fenixTitle(title,patterns) {
  const name=String(title||'').toLowerCase();
  // Never send Fenix controls to an A350 even if its livery also happens to
  // include a Fenix matching word. Keep the existing Fenix list unchanged.
  if(/\ba350\b|\ba35[9k]\b|\ba350[-_ ]?(?:900|1000)\b/i.test(name))return false;
  return !!name&&patterns.some(p=>name.includes(p));
}
function sharedSettingsPatch(s){
  const out={};
  if(!s||typeof s!=='object'||Array.isArray(s))return out;
  // A read-only profile cannot alter Fenix flight/automation/microphone
  // settings. Only shared output voice, sounds and update preference.
  if(typeof s.sounds==='boolean')out.sounds=s.sounds;
  if(typeof s.testChannel==='boolean')out.testChannel=s.testChannel;
  if(s.speech&&typeof s.speech==='object'&&!Array.isArray(s.speech)){
    const speech={};
    for(const k of ['enabled','engine','voice','localVoice','key','region']){
      const v=s.speech[k];if((k==='enabled'&&typeof v==='boolean')||(k!=='enabled'&&typeof v==='string'&&v.length<=200))speech[k]=v;
    }
    if(Object.keys(speech).length)out.speech=speech;
  }
  return out;
}
function readOnlyPrefs(fenix,saved){
  const valid=sharedSettingsPatch(saved),base=fenix||{};
  return {sounds:typeof valid.sounds==='boolean'?valid.sounds:base.sounds!==false,
    speech:{...(base.speech||{}),key:'',...(valid.speech||{})}};
}
function patchReadOnlyPrefs(prefs,patch){
  const p=sharedSettingsPatch(patch);
  return {...prefs,...(typeof p.sounds==='boolean'?{sounds:p.sounds}:{}),speech:{...prefs.speech,...(p.speech||{})}};
}
module.exports={AircraftSessionGate,fenixTitle,sharedSettingsPatch,readOnlyPrefs,patchReadOnlyPrefs};
