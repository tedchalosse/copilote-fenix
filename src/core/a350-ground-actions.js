'use strict';
// MSFS 2024 simulation only. This controller never touches the Fenix,
// proprietary variables, flight controls, or unknown A350 event mappings.
const KEYS=Object.freeze(['nav']);
const safe=s=>!!s&&s.onGround===true&&s.parkBrake===true&&(s.eng1===false||s.eng1===0)&&(s.eng2===false||s.eng2===0)&&Number.isFinite(s.gs)&&s.gs>=0&&s.gs<=1&&Number.isFinite(s.ias)&&s.ias>=0&&s.ias<=3&&Number.isFinite(s.agl)&&s.agl>=-5&&s.agl<=15;
const fresh=(s,now)=>!!s&&Number.isFinite(s.t)&&s.t<=now&&now-s.t<=1500;
class A350GroundActions{
  constructor(sim,{clock=Date.now,onChange=()=>{}}={}){this.sim=sim;this.clock=clock;this.onChange=onChange;this.reset();}
  reset(reason='Désactivé : indications seulement.',retainHistory=false){
    const history=retainHistory?(this.history||[]).slice(-16):[];
    this.sim.disableA350GroundLights?.();
    this.epoch=null;this.title=null;this.enabled=false;this.stable=0;this.last=null;this.pending=null;this.visual=null;
    this.validated={};this.queue=null;this.history=history;this.note=reason;this._emit();
  }
  _emit(){this.onChange(this.snapshot());}
  _record(status,key,target,note){this.note=note;this.history.push({status,key,target,note,at:this.clock()});if(this.history.length>16)this.history.shift();this._emit();}
  snapshot(){
    return {enabled:this.enabled,ready:this.enabled&&this.stable>=3&&fresh(this.last,this.clock())&&safe(this.last),
      values:Object.fromEntries(KEYS.map(k=>[k,typeof this.last?.[k]==='boolean'?this.last[k]:null])),
      validated:{...this.validated},pending:this.pending?{key:this.pending.key,target:this.pending.target}:null,
      visual:this.visual?{key:this.visual.key,target:this.visual.target}:null,automatic:!!this.queue,note:this.note,
      history:this.history.slice(-16)};
  }
  enable(epoch,title){
    if(this.enabled)return false;
    if(!Number.isInteger(epoch)||!title||!this.sim.enableA350GroundLights?.(epoch,title))return false;
    this.enabled=true;this.enabledAt=this.clock();this.epoch=epoch;this.title=title;this.stable=0;this.last=null;this.pending=null;this.visual=null;
    this.validated={};this.queue=null;this.history=[];this.note='Attente de 3 mesures cohérentes au parking, moteurs arrêtés et frein de parc serré.';this._emit();return true;
  }
  _halt(reason){this.reset(reason,true);}
  tick(){
    if(!this.enabled)return;
    const now=this.clock(),s=this.sim.getA350LightStatus?.(this.epoch);
    if(!s||s.epoch!==this.epoch||s.title!==this.title||!fresh(s,now)||!safe(s)){
      if(this.last||this.pending||this.visual||this.queue||now-this.enabledAt>5000){this._halt('Arrêt immédiat : avion, fraîcheur ou conditions de parking non confirmés. Réactivation manuelle nécessaire.');}
      return;
    }
    if(this.pending&&now>this.pending.deadline){
      const p=this.pending;this.pending=null;this.queue=null;delete this.validated[p.key];
      this._record('unconfirmed',p.key,p.target,'Aucun retour d’état cohérent avant délai. Pas de nouvel envoi ; désactive et examine le cockpit.');
      this._halt('Test interrompu : retour MSFS non confirmé. Aucune relance automatique.');
      return;
    }
    if(!this.last||s.t>this.last.t){
      if(this.last&&s.t-this.last.t>1500){this._halt('Mesures interrompues : réactivation manuelle nécessaire.');return;}
      this.last=s;this.stable=Math.min(3,this.stable+1);
      const p=this.pending;
      if(p&&s.t>p.frame&&s.t>p.lastSeen&&Number.isFinite(s.requestAt)&&s.requestAt>=p.sentAt&&Number.isFinite(s.sequence)&&s.sequence>p.sequence){p.lastSeen=s.t;p.matches=s[p.key]===p.target?p.matches+1:0;
        if(p.matches>=2){
          this.pending=null;
          if(p.kind==='test'){
            this.visual={key:p.key,target:p.target,at:now};
            this._record('readback',p.key,p.target,'MSFS indique le changement. Confirme à l’écran du cockpit que le sélecteur et le feu a réellement changé.');
          }else{
            this._record('readback-auto',p.key,p.target,'Préparation : état MSFS confirmé. Vérifie le cockpit.');
            this._advance();
          }
        }
      }
      if(this.visual&&s[this.visual.key]!==this.visual.target){this.visual=null;this._record('visual-lost',null,null,'État changé avant confirmation visuelle : test non validé.');}
    }
    if(this.visual&&now-this.visual.at>30000){const v=this.visual;this.visual=null;this._record('visual-expired',v.key,v.target,'Confirmation visuelle expirée. Test non validé.');}
    this._emit();
  }
  _dispatch(key,target,kind){
    if(!KEYS.includes(key)||typeof target!=='boolean'||this.pending||this.visual||!this.snapshot().ready)return false;
    const s=this.last;
    if(typeof s[key]!=='boolean'){this._record('unknown',key,target,'État du feu inconnu : aucun envoi.');return false;}
    if(s[key]===target){this._record('already',key,target,'Le feu est déjà indiqué dans cet état ; aucun ordre, aucun test de compatibilité.');return kind==='auto';}
    try{
      if(!this.sim.setA350Light(this.epoch,key,target)){this._record('blocked',key,target,'Ordre non transmis : état ou autorisation changé.');return false;}
      const sentAt=this.clock();
      this.pending={key,target,kind,frame:s.t,lastSeen:s.t,sequence:s.sequence,sentAt,matches:0,deadline:sentAt+4500};
      this._record('sent',key,target,'Ordre SET unique transmis. Attente du retour MSFS, pas de confirmation anticipée.');return true;
    }catch{this._record('blocked',key,target,'Ordre bloqué ou indisponible : aucune relance.');return false;}
  }
  test(key,target){if(this.queue)return false;return this._dispatch(key,target,'test');}
  confirmVisual(ok){
    const v=this.visual;
    if(!v||this.clock()-v.at>30000||typeof ok!=='boolean'||!this.snapshot().ready||this.last[v.key]!==v.target)return false;
    this.visual=null;
    if(ok){this.validated={...this.validated,[v.key]:{...(this.validated[v.key]||{}),[v.target?'on':'off']:true}};this._record('visual-confirmed',v.key,v.target,'Changement indiqué et confirmé par le pilote dans MSFS.');}
    else{delete this.validated[v.key];this._record('visual-rejected',v.key,v.target,'Le cockpit ne confirme pas le changement. Commande non qualifiée.');}
    return true;
  }
  prepare(){
    if(this.pending||this.visual||this.queue||!this.snapshot().ready)return false;
    const keys=KEYS.filter(k=>this.validated[k]?.on===true);
    if(!keys.length){this.note='Valide d’abord au moins un allumage dans le cockpit.';this._emit();return false;}
    this.queue=keys.slice();this._advance();return true;
  }
  _advance(){
    while(this.queue?.length){
      const key=this.queue.shift();
      if(this.last?.[key]===true)continue;
      if(!this._dispatch(key,true,'auto')){this.queue=null;this._record('stopped',key,true,'Préparation interrompue ; aucune autre commande.');return;}
      return;
    }
    this.queue=null;this.note='Préparation au parking terminée pour les feux qualifiés uniquement. Aucun ordre en vol.';this._emit();
  }
}
module.exports={A350GroundActions,KEYS,safe,fresh};
