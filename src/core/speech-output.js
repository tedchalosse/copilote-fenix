'use strict';
const AZURE_DEFAULT='fr-FR-RemyMultilingualNeural';
const LOCAL_DEFAULT='bm_george';
function engineFor(sp) { return sp?.engine === 'local' ? 'local' : 'azure'; }
function voiceForLocal(sp) { return sp?.localVoice === 'bf_emma' ? 'bf_emma' : LOCAL_DEFAULT; }
class SpeechOutput {
  constructor(azure, local) {this.azure=azure;this.local=local;}
  ready(sp) { return engineFor(sp)==='local' ? !!this.local?.status().ready : !!this.azure?.ready; }
  async speak(text, sp) {
    if(!this.ready(sp)||typeof text!=='string'||!text.trim())return null;
    const engine=engineFor(sp);
    if(engine==='local'){
      const buf=await this.local.speak(text,voiceForLocal(sp));
      return buf?{buf,mime:'audio/wav',engine}:null;
    }
    const buf=await this.azure.speak(text,sp.voice||AZURE_DEFAULT);
    return buf?{buf,mime:'audio/mpeg',engine}:null;
  }
}
module.exports={SpeechOutput,engineFor,voiceForLocal};
