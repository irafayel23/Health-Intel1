// Read-only distribution of the exact aggregate response used by the map.
(() => {
    const count = value => value !== null && !(typeof value === 'string' && !value.trim()) && typeof value !== 'boolean' &&
        Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
    const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const number = value => value.toLocaleString('en-PH');

    function prepare(rows) {
        const diseases = new Map();
        let total = 0, missing = 0, omitted = 0;
        for (const row of Array.isArray(rows) ? rows : []) {
            const cases = count(row?.cases);
            if (cases === null) { omitted++; continue; }
            total += cases;
            const details = Array.isArray(row.diseases) ? row.diseases : [];
            const entries = details.map(item => [String(item?.disease ?? '').trim() || 'Disease not recorded', count(item?.cases)]);
            const detailed = entries.reduce((sum, [, n]) => sum + n, 0);
            if (entries.some(([, n]) => n === null) || detailed > cases) {
                missing += cases;
                continue;
            }
            for (const [name, n] of entries) {
                if (!n) continue;
                if (!diseases.has(name)) diseases.set(name, {name, cases:0, unavailable:false});
                diseases.get(name).cases += n;
            }
            missing += cases - detailed;
        }
        const items = [...diseases.values()];
        if (missing) items.push({name:'Disease detail unavailable', cases:missing, unavailable:true});
        items.sort((a,b) => b.cases-a.cases || a.name.localeCompare(b.name));
        items.forEach(item => {item.percent = total ? item.cases / total * 100 : 0;});
        const segments = items.slice(0,6).map((item,index) => ({...item, color:index}));
        if (items.length > 6) {
            const cases = items.slice(6).reduce((sum,item) => sum + item.cases,0);
            segments.push({name:'Other diseases / categories', cases, percent:cases/total*100, color:6});
        }
        return {total, missing, omitted, barangays:(Array.isArray(rows)?rows.length:0)-omitted, items, segments};
    }

    function render(data, refreshedAt, stale) {
        let offset = 0;
        const rings = data.segments.map(item => {
            const start=offset; offset+=item.percent;
            return `<circle class="map-distribution-color-${item.color}" cx="120" cy="120" r="91" pathLength="100" stroke-dasharray="${item.percent} ${100-item.percent}" stroke-dashoffset="${-start}"></circle>`;
        }).join('');
        const legend = data.segments.map(item => `<li><span class="map-distribution-swatch map-distribution-color-${item.color}" aria-hidden="true"></span><span>${escape(item.name)}</span><strong>${item.percent.toFixed(1)}%</strong></li>`).join('');
        const rows = data.items.map((item,index) => `<tr><th scope="row"><span class="map-distribution-rank">${index+1}</span>${escape(item.name)}</th><td>${number(item.cases)}</td><td>${item.percent.toFixed(1)}%</td></tr>`).join('');
        return `<p class="map-distribution-scope">${data.barangays} ${data.barangays===1?'barangay':'barangays'} in the current map · Active, non-archived cases</p>
            ${stale?'<p class="map-distribution-warning" role="status">Refresh failed. These are the last successfully loaded totals.</p>':''}
            ${data.omitted?`<p class="map-distribution-warning">${data.omitted} barangay ${data.omitted===1?'total is':'totals are'} unavailable and excluded. This is a partial breakdown.</p>`:''}
            ${data.total?`<div class="map-distribution-grid"><div class="map-distribution-chart"><svg viewBox="0 0 240 240" role="img" aria-label="${number(data.total)} active cases. Disease counts and shares are in the adjacent table."><circle class="map-distribution-track" cx="120" cy="120" r="91"></circle><g class="map-distribution-rings">${rings}</g><text class="map-distribution-total" x="120" y="116">${number(data.total)}</text><text class="map-distribution-caption" x="120" y="142">active cases</text></svg><ul class="map-distribution-key" aria-label="Chart categories">${legend}</ul></div>
            <div class="map-distribution-table-wrap" tabindex="0" role="region" aria-label="Disease counts and percentages"><table class="map-distribution-table"><caption>Active cases by disease</caption><thead><tr><th scope="col">Disease / condition</th><th scope="col">Cases</th><th scope="col">Share</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><th scope="row">Total</th><td>${number(data.total)}</td><td>100%</td></tr></tfoot></table></div></div>`:
            `<div class="map-distribution-empty"><strong>${data.omitted?'No usable totals available':'No active cases recorded'}</strong><p>${data.omitted?'Refresh the map to try again.':'The breakdown will appear when active case records are available.'}</p></div>`}
            ${data.missing?`<p class="map-distribution-warning">Disease detail is unavailable or inconsistent for ${number(data.missing)} cases. They remain included in the total; no disease category is inferred.</p>`:''}
            <footer class="map-distribution-footer"><p>Share = disease cases ÷ total active cases × 100. Displayed shares are rounded; all counts are retained.</p><p>Recorded cases only — not predictions or outbreak-risk ratings.${refreshedAt?' Updated '+escape(refreshedAt)+' (Philippine time).':''}</p></footer>`;
    }

    function bind(container, {onOpen=()=>{}}={}) {
        let rows=[], refreshedAt='', stale=false;
        const button=document.createElement('button');
        button.type='button'; button.className='heatmap-breakdown-control'; button.textContent='Case Breakdown'; button.disabled=true;
        if(['murciaMap','bhwMap'].includes(container.id)){
            button.innerHTML="<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M10 3a9 9 0 1 0 11 11H10z\"/><path d=\"M14 3v7h7a9 9 0 0 0-7-7z\"/></svg>";
            button.setAttribute('aria-label','Case breakdown');button.dataset.mhoHint='Case breakdown';
        }
        const dialog=document.createElement('dialog'); dialog.className='heatmap-case-dialog'; dialog.id=container.id+'-case-breakdown';
        dialog.setAttribute('aria-labelledby',dialog.id+'-title');
        button.setAttribute('aria-haspopup','dialog'); button.setAttribute('aria-controls',dialog.id); button.setAttribute('aria-expanded','false');
        dialog.innerHTML=`<header class="map-distribution-header"><div><p>MAP INSIGHTS</p><h2 id="${dialog.id}-title">Case Breakdown</h2></div><button type="button" class="map-distribution-close" aria-label="Close case breakdown">×</button></header><div class="map-distribution-body"></div>`;
        container.append(button,dialog);
        L.DomEvent.disableClickPropagation(button); L.DomEvent.disableScrollPropagation(dialog); L.DomEvent.disableClickPropagation(dialog);
        const body=dialog.querySelector('.map-distribution-body'),close=dialog.querySelector('.map-distribution-close');
        const draw=()=>{body.innerHTML=render(prepare(rows),refreshedAt,stale);};
        button.addEventListener('click',()=>{onOpen();draw();dialog.showModal();button.setAttribute('aria-expanded','true');close.focus();});
        close.addEventListener('click',()=>dialog.close());
        dialog.addEventListener('close',()=>{button.setAttribute('aria-expanded','false');button.focus({preventScroll:true});});
        dialog.addEventListener('click',event=>{if(event.target===dialog){const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dialog.close();}});
        return {
            button,
            update(data, timestamp){
                rows=Array.isArray(data)?data:[];refreshedAt=timestamp;stale=false;button.disabled=false;
                if(dialog.open){
                    const scroll=body.scrollTop, table=body.querySelector('.map-distribution-table-wrap');
                    const focused=table===document.activeElement, left=table?.scrollLeft||0;
                    draw();body.scrollTop=scroll;
                    const replacement=body.querySelector('.map-distribution-table-wrap');
                    if(replacement){replacement.scrollLeft=left;if(focused)replacement.focus({preventScroll:true});}
                    else if(focused)close.focus({preventScroll:true});
                }
            },
            markStale(){stale=true;if(dialog.open)draw();}
        };
    }
    window.HealthIntelMapBreakdown={prepare,render,bind};
})();
