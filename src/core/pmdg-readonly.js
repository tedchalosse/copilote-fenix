'use strict';
// Independent PMDG observational profile. Generic SimConnect fields only;
// no aircraft-specific SDK definitions, transport or event calls.
const PROFILE=require('../profiles/pmdg-777-300er.json');
const clean=v=>typeof v==='string'?v.trim():'';
const finite=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max?v:null;
const FRAME_MAX_AGE=1500;
const fresh=(at,now,max)=>Number.isFinite(at)&&Number.isFinite(now)&&at>0&&now>=at&&now-at<=max;
function normalizeTitle(v){return clean(v).normalize('NFKC').toLowerCase().replace(/[-_–—\s]+/g,' ').slice(0,256)}
function is777Title(title){return /\b(?:b?777(?:\s*300|\s*200)?(?:\s*er|\s*lr|\s*f)?|b77w|b772|b77l|b77f)\b/.test(normalizeTitle(title))}
function identifyPMDG(title,titleAt,now=Date.now()){
  const name=normalizeTitle(title);
  return fresh(titleAt,now,FRAME_MAX_AGE)&&/\bpmdg\b/.test(name)&&/\b(?:b?777\s*300\s*er|b77w)\b/.test(name)&&
    !/\b(?:b?777\s*200(?:\s*(?:er|lr))?|b772|b77l|b77f|b?777\s*f|fenix|fnx|a35[09k]|a320|a319|a321|a330)\b/.test(name);
}
function pmdgView(s,now=Date.now()){
  if(!s||s.paused||!fresh(s.t,now,FRAME_MAX_AGE)||!identifyPMDG(s.title,s.titleAt,now))return null;
  return {profileId:PROFILE.id,title:s.title,ias:finite(s.ias,0,550),gs:finite(s.gs,0,850),alt:finite(s.alt,-1500,60000),vs:finite(s.vs,-12000,12000),
    onGround:typeof s.onGround==='boolean'?s.onGround:null,gearPos:finite(s.gearPos,0,1),
    sdk:'Non validé dans MSFS : aucune lecture propriétaire FMS/MCP/EICAS, aucune commande.'};
}
module.exports={identifyPMDG,is777Title,pmdgView,PROFILE};
