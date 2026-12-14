(()=>{
'use strict';
const months='Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const problem=m=>{throw Error(m)};
async function workbook(file){
 const zip=await JSZip.loadAsync(await file.arrayBuffer());
 if(Object.keys(zip.files).length>200||Object.keys(zip.files).filter(x=>/^xl\/worksheets\/sheet\d+\.xml$/.test(x)).length!==1)problem('Use one worksheet with the template headings.');
 async function xml(path){
  const f=zip.file(path);
  if(!f||f._data.uncompressedSize>500000)problem('Use a small, single-sheet Excel workbook.');
  const doc=new DOMParser().parseFromString(await f.async('string'),'application/xml');
  if(doc.querySelector('parsererror'))problem('Invalid Excel worksheet.');
  return doc;
 }
 const names=zip.file('xl/sharedStrings.xml')?[...(await xml('xl/sharedStrings.xml')).querySelectorAll('si')].map(n=>n.textContent):[];
 const doc=await xml('xl/worksheets/sheet1.xml');
 if(doc.querySelector('f'))problem('Paste values only. Formulas are not accepted.');
 const rows=Array.from({length:8},()=>Array(13).fill(''));
 for(const c of doc.querySelectorAll('c')){
  const type=c.getAttribute('t');
  let v=c.querySelector('v')?.textContent??'';
  if(type==='s')v=names[Number(v)];
  if(type==='inlineStr')v=c.querySelector('is')?.textContent;
  if(!v)continue;
  const m=/^([A-M])([1-8])$/.exec(c.getAttribute('r'));
  if(!m||!['s','inlineStr',null,'n','str'].includes(type))problem('Use the template layout with plain values in A1–M8.');
  rows[m[2]-1][m[1].charCodeAt(0)-65]=v.trim();
 }
 return rows;
}
function parse(text){
 const lines=text.replace(/^\uFEFF/,'').replace(/\r/g,'').replace(/\n+$/,'').split('\n');
 const delimiter=lines[0].includes('\t')?'\t':',';
 return lines.map(row=>row.split(delimiter).map(x=>x.trim().replace(/^"(.*)"$/,'$1')));
}
function number(s){
 if(!s)return null;
 if(!/^\d{1,7}$/.test(s))problem('Use whole counts from 0 to 9,999,999. Leave unknown values blank.');
 return Number(s);
}
window.openCatalogHistory=async entry=>{
 const modal=document.createElement('dialog');
 modal.className='catalog-sheet';modal.setAttribute('aria-labelledby','history-title');
 modal.innerHTML='<header><div><small>DISEASE CATALOG &nbsp; / &nbsp; HISTORICAL DATA</small><h2 id="history-title"></h2></div><button data-close aria-label="Close worksheet">×</button></header>'+
 '<main><fieldset><div class="hs-tools"><label>Reporting year <select></select></label><div><button data-template>Download template</button> <button data-upload>Import CSV or Excel</button><input hidden type="file" accept=".xlsx,.csv"></div></div>'+
 '<div class="hs-summary"><div><strong></strong><p>Enter monthly cases or paste cells from Excel. A blank means unknown. Enter 0 only for a verified zero.</p></div><span></span></div>'+
 '<div class="hs-grid"><table aria-label="Monthly case counts by barangay"></table></div>'+
 '<p class="hs-help">Use one sheet per disease and year. Import the template with its headings. Only completed months are editable. Scroll across to see all months.</p>'+
 '<label class="hs-source">Source of counts<input maxlength="250" placeholder="e.g. Municipal register, volume 3, pages 12–18"></label>'+
 '<p class="hs-help">Use aggregate counts only. Leave out patient names, test records and cases already recorded in Health-Intel.</p></fieldset>'+
 '<section hidden><h3>Review before confirming</h3><p></p><label><input type="checkbox"> I verified these totals and all zero counts against the source. They do not duplicate case records.</label></section>'+
 '<div role="status" aria-live="polite"></div></main>'+
 '<footer><button data-dismiss>Close</button><div><button data-draft>Save draft</button> <button class="hs-primary" data-next>Validate records</button></div></footer>';
 const $=s=>modal.querySelector(s),year=$('select'),source=$('.hs-source input'),table=$('table'),status=$('[role=status]'),review=$('section'),next=$('[data-next]'),draft=$('[data-draft]'),file=$('[type=file]');
 let data,dirty=false,busy=false,token=null,inputs=[];
 const older=document.createElement('div');
 older.hidden=true;older.className='hs-earlier';
 older.innerHTML='<label>Earlier year <input type="number" min="1900" max="2022" step="1" placeholder="2020"></label> <button type="button">Open year</button> <button type="button">Cancel</button>';
 $('.hs-tools').after(older);
 const custom=older.querySelector('input');
 const today=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Manila',year:'numeric'}).format(new Date());
 for(let y=+today;y>=2023;y--)year.add(new Option(y,y));
 year.add(new Option('Earlier year…','earlier'));
 $('h2').textContent=entry.name;
 document.body.append(modal);modal.showModal();
 const tell=(s,error=false)=>{status.textContent=s;status.classList.toggle('hs-error',error);if(s)status.scrollIntoView({block:'nearest'})};
 const leave=()=>!dirty||confirm('Discard unsaved changes to this worksheet?');
 const close=()=>{if(!busy&&leave())modal.close()};
 modal.oncancel=e=>{e.preventDefault();close()};modal.onclose=()=>modal.remove();
 $('[data-close]').onclick=close;$('[data-dismiss]').onclick=close;
 async function task(fn){
  if(busy)return;
  busy=true;modal.setAttribute('aria-busy','true');$('fieldset').disabled=true;next.disabled=draft.disabled=true;
  try{await fn()}catch(e){tell(e.message,true)}
  finally{busy=false;modal.removeAttribute('aria-busy');$('fieldset').disabled=!!token||!data;next.disabled=draft.disabled=!data}
 }
 async function request(action){
  const url=(window.HealthIntel?.apiOrigin||'http://localhost:3000')+'/api/admin/operational-predictions/history';
  const res=await fetch(url+(action?'':'?'+new URLSearchParams({id:entry.id,year:year.value})),action?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    id:entry.id,year:data.year,name:data.name,revision:data.revision,source:source.value,action,token,verified:$('section input').checked,
    values:inputs.map(row=>row.map(cell=>number(cell.value)))})}:{cache:'no-store'});
  const body=await res.json().catch(()=>({}));
  if(!res.ok||!body.success)problem(body.error||'Unable to load historical data. Try again.');
  return body.data;
 }
 function summarize(){
  let full=0,confirmed=0,total=0;
  months.forEach((m,i)=>{
   const col=inputs.map(row=>row[i].value);
   const valid=col.filter(v=>/^\d{1,7}$/.test(v));
   if(valid.length===7)full++;
   if(data.locked[i])confirmed++;
   const sum=valid.reduce((a,n)=>a+Number(n),0);
   total+=sum;
   table.tFoot.rows[0].cells[i+1].textContent=valid.length===7?sum:'—';
  });
  $('.hs-summary strong').textContent=full+' complete month'+(full===1?'':'s')+' · '+confirmed+' confirmed';
  $('.hs-summary span').textContent=total.toLocaleString()+(total===1?' case entered':' cases entered');
 }
 function render(value){
  data=value;dirty=false;$('main').scrollTop=0;token=null;review.hidden=true;next.textContent='Validate records';draft.textContent='Save draft';
  year.value=data.year;source.value=data.source;
  table.replaceChildren();
  const head=table.createTHead().insertRow(),body=table.createTBody(),foot=table.createTFoot().insertRow();
  for(const [j,name] of ['Barangay',...months].entries()){
   const th=document.createElement('th');th.scope='col';th.textContent=name;
   if(data.locked[j-1]){
    const proof=data.locked[j-1];th.className='hs-locked';th.textContent+=' ✓';th.title=proof.source+' · '+proof.by+' · '+proof.at;
   }
   head.append(th);foot.insertCell().textContent=j?'—':'Monthly total';
  }
  inputs=data.barangays.map((name,j)=>{
   const row=body.insertRow(),th=document.createElement('th');th.scope='row';th.textContent=name;row.append(th);
   return months.map((m,i)=>{
    const input=document.createElement('input');
    input.value=data.values[j][i]??'';input.inputMode='numeric';input.autocomplete='off';
    input.setAttribute('aria-label',name+' '+m+' '+data.year);
    input.disabled=!!data.locked[i]||data.year+'-'+String(i+1).padStart(2,'0')>=data.current;
    input.placeholder=input.disabled?'—':' ';
    input.onpaste=e=>{e.preventDefault();try{apply(parse(e.clipboardData.getData('text')),j,i,false)}catch(err){tell(err.message,true)}};
    row.insertCell().append(input);return input;
   });
  });
  summarize();
 }
 $('fieldset').oninput=e=>{if(e.target!==year&&e.target!==custom){dirty=true;tell('');summarize()}};
 older.lastElementChild.onclick=()=>{older.hidden=true;year.focus()};
 older.querySelector('button').onclick=()=>{
  if(!custom.value||!custom.checkValidity()){custom.required=true;custom.reportValidity();return}
  const value=String(Number(custom.value));
  if(!Array.from(year.options).some(o=>o.value===value))year.add(new Option(value,value),year.options.length-1);
  year.value=value;year.onchange();
 };
 custom.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();older.querySelector('button').click()}};
 year.onchange=()=>task(async()=>{
  if(year.value==='earlier'){year.value=data.year;older.hidden=false;queueMicrotask(()=>requestAnimationFrame(()=>custom.focus()));return}
  older.hidden=true;
  try{if(leave()){render(await request());tell('')}}finally{year.value=data.year}
 });
 function apply(rows,j,i,importing){
  if(rows[0]?.[0]?.toLowerCase()==='barangay'){
   if(rows.length!==8||rows[0].map(x=>x.toLowerCase()).join('|')!==['barangay',...months.map(m=>m.toLowerCase())].join('|'))problem('Use the template headings from January to December.');
   rows=rows.slice(1);
   if(new Set(rows.map(r=>r[0])).size!==7||rows.some(r=>r.length!==13||!data.barangays.includes(r[0])))problem('Include each pilot barangay once, with twelve monthly cells.');
   rows=data.barangays.map(n=>rows.find(r=>r[0]===n).slice(1));j=i=0;
  }else if(importing)problem('Download the template first. Keep the Barangay and month headings.');
  const changes=[];
  rows.forEach((row,y)=>row.forEach((v,x)=>{
   const cell=inputs[j+y]?.[i+x];if(!cell)problem('The pasted range exceeds the worksheet.');
   const n=number(v);if(n===null)return;
   if(String(n)===cell.value)return;
   if(cell.disabled||cell.value!=='')problem('A value would overwrite an existing or locked cell at '+cell.getAttribute('aria-label')+'. No cells changed.');
   changes.push([cell,n]);
  }));
  for(const [cell,n] of changes)cell.value=n;
  dirty=dirty||!!changes.length;summarize();tell(changes.length+' values added. Review the disease, year and totals before saving.');
 }
 $('[data-upload]').onclick=()=>file.click();
 file.onchange=()=>task(async()=>{
  const f=file.files[0];file.value='';if(!f)return;
  if(f.size>1000000)problem('Use a CSV or XLSX file smaller than 1 MB.');
  if(!/\.(xlsx|csv)$/i.test(f.name))problem('Choose a CSV or XLSX file.');
  apply(/\.xlsx$/i.test(f.name)?await workbook(f):parse(await f.text()),0,0,true);
 });
 $('[data-template]').onclick=()=>{
  const a=document.createElement('a');a.download='Monthly-counts-'+entry.id+'-'+year.value+'.csv';
  a.href=URL.createObjectURL(new Blob([['Barangay',...months].join(',')+'\r\n'+data.barangays.map(b=>b+','.repeat(12)).join('\r\n')],{type:'text/csv'}));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
 };
 draft.onclick=()=>task(async()=>{
  if(token){token=null;review.hidden=true;draft.textContent='Save draft';next.textContent='Validate records';tell('');return}
  render(await request('draft'));tell('Draft saved. Only confirmed months can be used for training.');
 });
 next.onclick=()=>task(async()=>{
  if(!token){
   const result=await request('validate');token=result.token;
   review.hidden=false;$('section input').checked=false;
   $('section p').textContent=data.name+' · '+data.year+' · '+result.ready.map(i=>months[i]).join(', ')+'. These months will be locked. Incomplete months remain drafts.';
   draft.textContent='Edit';next.textContent='Confirm records';tell('');review.scrollIntoView({block:'nearest'});$('section input').focus();return;
  }
  if(!$('section input').checked)problem('Verify the source and zero counts before confirming.');
  render(await request('confirm'));tell('Records confirmed. In Prediction Management, include catalog history and check eligibility. No model has been trained.');
  document.getElementById('training-catalog')?.removeAttribute('data-key');
 });
 tell('Loading worksheet…');await task(async()=>{render(await request());tell('')});
};
})();
