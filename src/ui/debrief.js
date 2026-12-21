'use strict';
(function(){
  const api=window.copilote;
  if(!api||typeof api.debrief!=='function')return;
  const tabs=document.querySelector('.tabs'), main=document.querySelector('main');
  if(!tabs||!main)return;
  const el=(tag,cls,content)=>{const a=document.createElement(tag);if(cls)a.className=cls;if(content!==undefined)a.textContent=content;return a;};
  const b=el('button','tab','Débrief'); b.type='button'; b.dataset.tab='debrief'; b.setAttribute('role','tab');
  tabs.insertBefore(b,tabs.querySelector('.sound-strip')||null);
  const page=el('section','page debrief-page');page.id='page-debrief';main.appendChild(page);
  const card=el('div','card');
  const head=el('div','cardhead');head.append(el('span','label','DÉBRIEF DU VOL'));
  const select=el('select','debrief-select');select.setAttribute('aria-label','Sélectionner un rapport');
  head.append(select);card.append(head);
  const caption=el('p','debrief-caption','En attente d’un vol Fenix reconnu.');
  card.append(caption);
  card.append(el('p','hint','Historique local · 12 vols maximum · démonstration séparée, non sauvegardée. Pas de score ni de diagnostic automatique.'));
  const stats=el('div','debrief-stats');card.append(stats);
  const scroll=el('div','debrief-scroll');
  const table=el('table','debrief-table');
  const thead=el('thead');const hdr=el('tr');
  for(const name of ['Heure','Type','Événement','Résultat observé']){const th=el('th','',name);th.scope='col';hdr.append(th);}
  thead.append(hdr);table.append(thead);
  const body=el('tbody');table.append(body);scroll.append(table);card.append(scroll);
  const note=el('p','hint','Les annonces et alertes sont les messages effectivement émis ; « envoi signalé OK » ne valide pas l’état de l’avion. Une absence d’alerte ne prouve pas une approche stable.');
  card.append(note);page.append(card);
  const phaseNames={PARKED:'Parking',TAXI_OUT:'Roulage départ',TAKEOFF:'Décollage',CLIMB:'Montée',CRUISE:'Croisière',DESCENT:'Descente',APPROACH:'Approche',LANDING:'Atterrissage',TAXI_IN:'Roulage arrivée',GO_AROUND:'Remise des gaz'};
  const typeNames={phase:'Phase',warning:'Alerte',callout:'Annonce',checklist:'Checklist',command:'Commande',verified:'Confirmation'};
  const outcome={completed:'Arrivée au parking détectée',interrupted:'Suivi interrompu',cancelled:'Vol annulé',closed:'Logiciel fermé',demo:'Démonstration terminée'};
  // Results produced by the checklist, never count a pilot declaration as verified telemetry.
  const resultNames={ok:'Accepté par la checklist',warn:'À vérifier',forced:'Validation manuelle (écart non levé)',verified:'Instrument vérifié',manual:'Déclaration pilote',unknown:'État non disponible',mismatch:'Écart constaté',confirmed:'Confirmé', 'manual-confirmed':'Déclaration pilote'};
  const formatDate=t=>Number.isFinite(t)?new Date(t).toLocaleString('fr-FR'): '—';
  const formatTime=t=>Number.isFinite(t)?new Date(t).toLocaleTimeString('fr-FR'): '—';
  let data={},chosen='',busy=false,stamp='';
  function render(){
    const list=[...(data.current?[data.current]:[]),...(Array.isArray(data.history)?data.history:[]),...(data.lastDemo?[data.lastDemo]:[])];
    const ids=list.map(r=>r.id).join('|');
    if(select.dataset.ids!==ids){
      select.replaceChildren();
      for(const r of list){const opt=el('option','',(`${r.mode==='demo'?'Démonstration': 'Vol'} · ${formatDate(r.startedAt)}`)+(r===data.current?' · suivi actuel':''));opt.value=r.id;select.append(opt);}
      select.dataset.ids=ids;
    }
    const selected=list.find(r=>r.id===chosen)||list[0];chosen=selected?.id||'';select.value=chosen;select.disabled=!list.length;
    const r=selected;const events=Array.isArray(r?.events)?r.events:[];
    const newStamp=JSON.stringify([chosen,r?.reason,r?.parkedAt,r?.truncated,r?.lastPhase,data.storageOk,events]);
    if(newStamp===stamp)return;
    stamp=newStamp;
    if(!r){
      caption.textContent='En attente d’un vol Fenix reconnu.';
      stats.replaceChildren();body.replaceChildren();
      const tr=el('tr');const td=el('td','','Aucun événement enregistré.');td.colSpan=4;tr.append(td);body.append(tr);return;
    }
    const result=r.parkedAt?'Arrivée au parking détectée':outcome[r.reason]||'Suivi en cours';
    caption.textContent=`${r.mode==='demo'?'DÉMONSTRATION · ':''}${result} · début ${formatDate(r.startedAt)} · ${phaseNames[r.lastPhase]||'phase inconnue'}`+(r.startedPhase!=='PARKED'?' · suivi repris en cours de vol':'')+(r.truncated?` · ${r.truncated} événements anciens non conservés`:'')+(data.storageOk===false?' · stockage local indisponible':'');
    const count=t=>events.filter(e=>e.type===t).length;
    stats.replaceChildren();
    for(const [label,n] of [['Alertes émises',count('warning')],['Annonces',count('callout')],['Écritures signalées',count('command')],['Lectures confirmées',count('verified')]]){
      const metric=el('div','debrief-metric');metric.append(el('strong','',String(n)),el('span','',label));stats.append(metric);
    }
    body.replaceChildren();
    for(const e of events){
      const row=el('tr',e.type==='warning'?'debrief-warning':'');
      row.append(el('td','debrief-time',formatTime(e.at)),el('td','',typeNames[e.type]||'Événement'),el('td','',e.type==='phase'?(phaseNames[e.detail]||e.detail):e.detail),el('td','',resultNames[e.result]||e.result||'—'));
      body.append(row);
    }
    if(!events.length){const tr=el('tr');const td=el('td','','Aucun événement enregistré.');td.colSpan=4;tr.append(td);body.append(tr);}
  }
  async function refresh(){
    if(busy)return;busy=true;
    try{data=await api.debrief()||{};render();}
    catch{caption.textContent='Débrief local indisponible.';}
    finally{busy=false;}
  }
  b.addEventListener('click',refresh);
  select.addEventListener('change',()=>{chosen=select.value;render();});
  setInterval(()=>{if(page.classList.contains('active'))refresh();},2000);
})();
