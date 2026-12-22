'use strict';
const {safe,fresh}=require('./a350-ground-actions');
const KINDS=Object.freeze(['nav','flaps','gear','fcu','appr','apu']);
const FIELDS=Object.freeze({nav:['nav','navExists','lightMask'],flaps:['flapsIndex','flapsHandleIndex','flapsLeft','flapsRight'],gear:['gearHandle','gearCenter','gearLeft','gearRight'],fcu:['selectedAltitude','selectedHeading','selectedSpeed','altitude','heading','speed'],appr:['approachHold','approachActive','locHold','glideslopeHold'],apu:['apuSwitch','apuRpm','apuPercent','apuPct']});
class A350ManualDiagnostic{
  constructor(sim,{clock=Date.now,onChange=()=>{}}={}){this.sim=sim;this.clock=clock;this.onChange=onChange;this.serial=0;this.reset();}
  _emit(){this.onChange(this.snapshot());}
  reset(){this.serial++;this.pending=null;this.records=[];this.note='Choisis une commande et capture son état avant/après.';this._emit();}
  snapshot(){return {pending:this.pending?{kind:this.pending.kind,ready:!!this.pending.before}:null,records:this.records.slice(-12),note:this.note};}
  _parked(epoch,title){const s=this.sim.genericState;return s?.epoch===epoch&&s?.title===title&&safe(s)&&fresh(s,this.clock());}
  _clean(result,kind){
    if(result?.status!=='observed'||result?.kind!==kind||!Number.isFinite(result.t))return {status:String(result?.status||'unsupported').replace(/[^a-z-]/g,'').slice(0,40)||'unsupported',values:{}};
    const values={};
    for(const k of FIELDS[kind]){const v=result?.values?.[k];if(v===null||typeof v==='boolean'||(Number.isFinite(v)&&Math.abs(v)<100000))values[k]=v;}
    return {status:Object.values(values).some(v=>v!==null)?'observed':'unknown',values};
  }
  async before(kind,epoch,title){
    if(!KINDS.includes(kind)||this.pending||!this._parked(epoch,title))return false;
    const generation=++this.serial;this.pending={kind,epoch,title,before:null};this.note='Lecture avant en cours.';this._emit();
    const r=await this.sim.readA350ManualEvidence(epoch,kind).catch(()=>null);
    if(generation!==this.serial)return false;
    if(!this._parked(epoch,title)){this.cancel();return false;}
    const before=this._clean(r,kind);
    if(before.status!=='observed'){this.pending=null;this.note='État avant non disponible : aucune observation confirmée.';this._emit();return false;}
    this.pending.before=before;this.note='État avant capturé. Effectue uniquement le geste manuel possible au parking, puis capture l’état après.';this._emit();return true;
  }
  async after(){
    const p=this.pending;if(!p?.before||p.reading||!this._parked(p.epoch,p.title))return false;
    const generation=this.serial;p.reading=true;this.note='Lecture après en cours.';this._emit();
    const r=await this.sim.readA350ManualEvidence(p.epoch,p.kind).catch(()=>null);
    if(generation!==this.serial)return false;
    if(!this._parked(p.epoch,p.title)){this.cancel();return false;}
    const after=this._clean(r,p.kind);const before=p.before;
    const changed=Object.keys(before.values).filter(k=>before.values[k]!==null&&after.values[k]!=null&&before.values[k]!==after.values[k]);
    this.records.push({kind:p.kind,before,after,changed});this.records=this.records.slice(-12);
    this.pending=null;this.note=changed.length?'Différences génériques observées. Ce relevé n’identifie pas un événement constructeur.':'Aucune différence générique confirmée ; résultat non concluant.';this._emit();return true;
  }
  cancel(){this.serial++;this.pending=null;this.note='Capture annulée. Aucune commande envoyée.';this._emit();}
}
module.exports={A350ManualDiagnostic,KINDS,FIELDS};
