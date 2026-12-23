'use strict';
(()=>{
const api=window.copilote,$=id=>document.getElementById(id);
let view=null,mode='unknown',busy=false;
function status(s){const next=s?.demo?'demo':s?.sim?s.profileMode:'unknown';if(next!==mode){$('assistFmsState').value='unavailable';$('assistFmsDistance').value='';$('assistFmsDistance').disabled=true;}mode=next;
 $('assistPanel').classList.toggle('hidden',mode==='demo');$('pmdgPanel').classList.toggle('hidden',mode!=='pmdg-readonly');$('assistFmsPanel').classList.toggle('hidden',mode!=='a350-confirmed');render(view);}
function render(v){
  view=v||null;
  const p=v?.plan;
  $('assistTag').textContent=v?.active?'Surveillance active':p?'OFP importé':v?.stale?'OFP expiré':'À préparer';
  $('assistPlan').textContent=p?('OFP '+p.callsign+' · '+p.origin+' → '+p.dest+' · '+p.aircraft+' · généré '+new Date(p.generatedAt).toLocaleString('fr-FR')):v?.stale?'OFP expiré, génère puis importe le plan du vol actuel.':'Aucun OFP importé.';
  $('assistBriefText').hidden=!p;$('assistBriefText').textContent=p?v.briefing?.fr||'':'';
  $('assistFetch').disabled=busy||mode==='demo';$('assistFile').disabled=busy||mode==='demo';
  $('assistRead').disabled=!p||v?.voiceEligible===false||busy||mode==='demo';$('assistClear').disabled=(!p&&!v?.stale&&!busy);
  $('assistVoiceState').textContent=v?.voiceState||'Voix sur demande. Pour un Fenix, lire le briefing avant de connecter MSFS.';
  $('assistMonitor').disabled=!v?.eligible&&!v?.active;
  $('assistMonitor').textContent=v?.active?'Désactiver la surveillance':'Confirmer le vol et activer';
  $('assistMonitorState').textContent=v?.active?(v.clearanceAvailable?'Surveillance active · indication de clairance compatible, aucune commande.':'Surveillance active · aucune clairance exploitable actuellement.'):(v?.eligible?'OFP concordant. Confirme ce vol et l’usage exclusif de LAT ATC.':'Désactivée : attends un même OFP actuel, un avion pris en charge et LAT ATC seul, données fraîches.');
  $('assistNotices').replaceChildren();for(const t of v?.notices||[]){const li=document.createElement('li');li.textContent=t;$('assistNotices').append(li);}
  const pm=mode==='pmdg-readonly'?v?.pmdg:null;$('pmdgIdentity').textContent=pm?pm.title+' · type reconnu dans TITLE, SDK non validé.':'En attente d’identité et de trame fraîche.';
  $('pmdgTelemetry').replaceChildren();
  if(pm)for(const [label,val] of [['Vitesse indiquée',pm.ias==null?'—':Math.round(pm.ias)+' kt'],['Vitesse sol',pm.gs==null?'—':Math.round(pm.gs)+' kt'],['Altitude indiquée',pm.alt==null?'—':Math.round(pm.alt)+' ft'],['Vitesse verticale',pm.vs==null?'—':Math.round(pm.vs)+' ft/min'],['Indication sol',pm.onGround==null?'—':pm.onGround?'Au sol':'En vol'],['Train central (indication)',pm.gearPos==null?'—':Math.round(pm.gearPos*100)+' %']]){const cell=document.createElement('div'),name=document.createElement('small'),metric=document.createElement('strong');cell.className='a350-metric';name.textContent=label;metric.textContent=val;cell.append(name,metric);$('pmdgTelemetry').append(cell);}
  $('assistFmsSave').disabled=mode!=='a350-confirmed'||!v?.fmsAvailable;
  const f=mode==='a350-confirmed'?v?.fms:null;
  $('assistFmsNote').textContent=f?('Relevé manuel : '+(f.state==='visible'?'TOD déclaré visible':'TOD non observé')+(f.distanceNm==null?'':' · '+f.distanceNm+' NM déclarés')+' · '+new Date(f.at).toLocaleTimeString('fr-FR')+'. Lecture automatique : indisponible.'):'Lecture automatique : indisponible. Relevé manuel uniquement au parking.';
}
let errorTimer;
function failure(text){clearTimeout(errorTimer);$('assistPlan').textContent=text;errorTimer=setTimeout(()=>render(view),5000);}
async function importPlan(kind){
  if(busy)return;busy=true;render(view);$('assistPlan').textContent='Import du plan en cours…';
  let result;try{result=await api.assistImport({kind,pilot:$('assistPilot').value,voice:$('assistAutoVoice').checked});}catch{result={ok:false};}finally{busy=false;render(view);}
  if(!result?.ok&&!result?.canceled)failure(result?.error||'Import impossible. Vérifie ton plan.');
}
$('assistFetch').onclick=()=>importPlan('simbrief');$('assistFile').onclick=()=>importPlan('file');
$('assistPilot').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();importPlan('simbrief');}});
$('assistClear').onclick=()=>api.assistClear().catch(()=>failure('Retrait indisponible.'));
$('assistRead').onclick=()=>api.assistRead().catch(()=>failure('Lecture indisponible.'));
$('assistMonitor').onclick=async()=>{try{const r=await api.assistMonitor(!view?.active);if(!r?.ok)$('assistMonitorState').textContent='Activation refusée : vérifie les sources et le vol.';}catch{$('assistMonitorState').textContent='Surveillance indisponible.';}};
$('assistFmsState').onchange=()=>{$('assistFmsDistance').disabled=$('assistFmsState').value!=='visible';if($('assistFmsDistance').disabled)$('assistFmsDistance').value='';};
$('assistFmsSave').onclick=async()=>{try{const r=await api.assistFms({state:$('assistFmsState').value,distance:$('assistFmsDistance').value});if(!r?.ok)$('assistFmsNote').textContent='Relevé refusé : vérifier le parking, l’identité et les autres tests.';}catch{$('assistFmsNote').textContent='Relevé indisponible.';}};
api.on('assist:state',render);api.on('status',status);
api.assistStatus().then(render).catch(()=>{});
render(null);
})();