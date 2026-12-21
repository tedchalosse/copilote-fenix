'use strict';
// LAT Charts import is advisory only. Deliberately never invokes cmd/answer or
// navigation controls; all labels are inserted as text, not markup.
(function(){
  const api=window.copilote;
  if(!api?.chartsChoose||!api?.chartsClear||!api?.chartsStatus)return;
  const side=document.querySelector('#page-vol aside.col.side');
  if(!side)return;
  const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text)n.textContent=text;return n};
  const card=el('section','card charts-link');
  card.setAttribute('aria-label','Coordination LAT Charts');
  const head=el('div','cardhead');head.append(el('span','label','LAT CHARTS · AIDE AU CONTRÔLE'));
  const tag=el('span','tag','Non importé');head.append(tag);card.append(head);
  const controls=el('div','charts-link-controls');
  const choose=el('button','btn','Importer le plan JSON');choose.type='button';
  const clear=el('button','btn ghost-dark','Retirer');clear.type='button';
  controls.append(choose,clear);card.append(controls);
  const status=el('div','charts-link-status','Importe le plan exporté depuis LAT Charts.');status.setAttribute('role','status');card.append(status);
  const route=el('div','charts-link-route');card.append(route);
  const list=el('ul','charts-link-list');card.append(list);
  const hint=el('p','hint','Plan de référence seulement. Le fichier 0.4.x ne prouve pas l’identité du vol SimBrief ni la date d’export. ATC et MCDU restent prioritaires ; aucun réglage avion.');
  card.append(hint);
  const error=el('p','charts-link-error');error.setAttribute('role','alert');error.hidden=true;card.append(error);
  side.prepend(card);
  const labels={empty:'Non importé', waiting:'En attente', stale:'À réimporter', mismatch:'Écart à vérifier', partial:'Partiel', match:'Concordance'};
  let busy=false;
  function show(v){
    if(!v||!Object.hasOwn(labels,v.status))return;
    tag.textContent=labels[v.status];tag.className='tag charts-tag-'+v.status;
    status.textContent=v.message||'—';
    route.textContent='';
    list.replaceChildren();
    clear.disabled=busy||!v.plan;
    if(v.plan){
      route.append(el('strong','',v.plan.origin+' → '+v.plan.dest));
      if(v.atcCallsign)route.append(el('small','',' · ATC '+v.atcCallsign+' (identité OFP non vérifiée)'));
    }
    for(const r of v.rows||[]){
      const row=el('li','charts-row charts-row-'+r.level);
      const n=el('strong','',r.kind+' '+r.name+' · '+r.rwy);
      row.append(n);
      const atcInfo=[r.atcStatus,r.atcRwy?'piste '+r.atcRwy:null,r.atcName].filter(Boolean).join(' · ');
      if(atcInfo)row.append(el('span','charts-row-atc','ATC : '+atcInfo));
      row.append(el('small','',r.detail));list.append(row);
    }
    if(v.plan&&!(v.rows||[]).length)list.append(el('li','charts-row','Aucune procédure sélectionnée dans ce plan.'));
  }
  async function action(fn){
    if(busy)return;busy=true;choose.disabled=true;clear.disabled=true;error.hidden=true;
    try{
      const r=await fn();if(r?.ok===false&&!r.canceled){error.textContent=r.error||'Impossible de lire ce plan.';error.hidden=false}
    }catch{error.textContent='Coordination LAT Charts indisponible.';error.hidden=false}
    finally{busy=false;choose.disabled=false;try{show(await api.chartsStatus())}catch{clear.disabled=false}}
  }
  choose.addEventListener('click',()=>action(()=>api.chartsChoose()));
  clear.addEventListener('click',()=>action(()=>api.chartsClear()));
  api.on('charts:state',show);api.chartsStatus().then(show).catch(()=>{});
})();
