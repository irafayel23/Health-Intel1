function catalogEditor(entry){
    const month=new Date(Date.now()+8*3600000).toISOString().slice(0,7);
    const b=entry.history?.[0] || entry.bands || {};
    const field=(key,label)=>`<label>${label}<input type="number" step="1" min="1" ${key.startsWith("weekly")?"":"required"} data-cut="${key}" value="${b[key]??''}"></label>`;
    return `<section class="catalog-editor">
      <strong>Monthly case counts per barangay · Required</strong>
      <div class="catalog-pair">${field('moderate','Moderate starts at')}${field('high','High starts at')}</div>
      <output aria-live="polite"></output>
      <details class="weekly-reference" ${b.weeklyModerate!=null?"open":""}><summary>Weekly reference · optional</summary>
      <div class="catalog-pair">${field('weeklyModerate','Moderate starts at')}${field('weeklyHigh','High starts at')}</div>
      </details>
      <div class="catalog-basis"><label>Effective month<input type="month" required data-cut="effective" value="${b.effective>month?b.effective:month}" min="${month}"></label>
      <label>Source or rationale<input required data-cut="source" maxlength="240" placeholder="Guideline or local review basis"></label></div>
      <fieldset class="volume-actions"><legend>Recommended actions</legend>
        <small>Write a preparedness instruction for each monthly volume. Leave all three blank to use default guidance where available.</small>
        ${['Low','Moderate','High'].map(level=>`<label data-volume="${level}"><span>${level}</span><textarea rows="2" maxlength="400" data-action-level="${level}" placeholder="What should staff prepare?"></textarea></label>`).join('')}
      </fieldset>
      <small>Applies to Heatmap and forecast planning from this month. Saving again for the same month replaces the cutoffs. Forecast values stay unchanged.</small>
      ${entry.history?.length?`<details><summary>Threshold history (${entry.history.length})</summary>${entry.history.map(v=>`<p><b>${escapeText(v.effective)}</b> · Monthly ${v.moderate} / ${v.high} · Weekly ${v.weeklyModerate==null?'—':v.weeklyModerate+' / '+v.weeklyHigh}<br>${escapeText(v.source)} · ${escapeText(v.author||'Proposed default')}</p>`).join('')}</details>`:''}
    </section>`;
}
function readCatalogEditor(host,preview=false){
    const data={};
    for(const input of host.querySelectorAll('[data-cut]')){
        data[input.dataset.cut]=input.type==='number'?(input.value===''?null:input.valueAsNumber):input.value.trim();
    }
    function pair(a,b,label){
        if(!Number.isInteger(a)||!Number.isInteger(b)||a<1||b<=a)throw Error(label+' starts must be positive integers. High must exceed moderate.');
    }
    pair(data.moderate,data.high,'Monthly');
    if(data.weeklyModerate!==null||data.weeklyHigh!==null)pair(data.weeklyModerate,data.weeklyHigh,'Weekly');
    if(!preview&&(!data.effective||!data.source))throw Error('Enter an effective month and source or rationale.');
    if(!preview)data.actions=readCatalogActions(host);
    return data;
}
function readCatalogActions(host){
        const fields=Array.from(host.querySelectorAll('[data-action-level]'));
        if(fields.some(el=>el.value.trim())){
            if(fields.some(el=>!el.value.trim()))throw Error('Complete all three recommended actions or leave all three blank.');
            return Object.fromEntries(fields.map(el=>[el.dataset.actionLevel,el.value.trim().replace(/\s+/g,' ')]));
        }
    return null;
}
function bindCatalogEditor(host,entry={}){
    for(const field of host.querySelectorAll('[data-action-level]'))field.value=(entry.history?.[0]||entry.bands)?.actions?.[field.dataset.actionLevel]||'';
    const editor=host.querySelector('.catalog-editor');
    const output=editor.querySelector('output');
    editor.oninput=()=>{
        try{
            const {moderate:m,high:h}=readCatalogEditor(editor,true);
            output.className='catalog-ranges';
            output.replaceChildren();
            for(const [label,range] of [['Low','0\u2013'+(m-1)],['Moderate',m+'\u2013'+(h-1)],['High',h+'+']]){
                const chip=document.createElement('span');
                const count=document.createElement('b');
                count.textContent=range;
                chip.append(label+' ',count);
                output.append(chip);
            }
        }catch(e){
            output.className='catalog-prompt';
            output.textContent=!editor.querySelector('[data-cut="moderate"]').value||!editor.querySelector('[data-cut="high"]').value
                ?'Enter both cutoffs to preview low, moderate and high ranges.':e.message;
        }
    };
    editor.oninput();
}
