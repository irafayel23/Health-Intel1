(() => {
    const api='http://localhost:3000/api',field=id=>document.getElementById(id),safe=HealthIntelEncoding.escape;
    let rows=[],refreshId=0;
    async function request(url,body){const response=await fetch(api+url,{method:body?'PUT':'GET',cache:'no-store',headers:body?{'Content-Type':'application/json'}:{},...(body?{body:JSON.stringify(body)}:{})});const result=await response.json();if(!response.ok||!result.success)throw Error(result.error||'The request could not be completed.');return result;}
    function filterRows(){
        const form=field('case-filters');
        const {query,place,state,start,end,archive}=Object.fromEntries(new FormData(form));
        const term=query.trim().toLowerCase().replace(/^#/,'');
        const invalid=start && end && start>end;
        let count=0;
        const body=field('disease-review-body');
        rows.forEach((row,i)=>{
            const match=!invalid && (!term || String(row.patient_name).toLowerCase().includes(term) ||
                ('rec-'+row.id).includes(term)) && (!place || row.barangay_name===place) &&
                (!state || row.disease_review_status===state) &&
                (!start || row.date_recorded>=start) && (!end || row.date_recorded<=end) &&
                (!archive || Boolean(row.is_archived)===(archive==='archived'));
            body.rows[i].hidden=!match;
            if(match)count++;
        });
        field('disease-review-status').textContent=invalid?'Choose an end date on or after the start date.':
            !count && rows.length?'No cases match these filters.': 'Showing '+count+' of '+rows.length+' cases';
    }
    function updateAlerts(){
        const pending=rows.filter(row=>!row.is_archived && row.disease_review_status==='Pending');
        const badge=field('classification-pending');
        badge.hidden=!pending.length;
        badge.textContent=String(pending.length);
        badge.title=pending.length+' awaiting MHO classification';
        const nav=badge.closest('button');
        nav.setAttribute('aria-label','Condition Classification, '+badge.title);
        const items=pending.slice().reverse().map(row=>({
            kind:'classification',id:Number(row.id),barangay:row.barangay_name,
            version:row.version,date:HealthIntelDate.formatCaseDate(row.date_recorded)
        }));
        window.dispatchEvent(new CustomEvent('health-intel:classification-notices',{detail:items}));
    }
    async function refresh(background=false){
        const id=++refreshId,button=field('disease-review-refresh');
        button.disabled=true;
        field('disease-review-body').setAttribute('aria-busy','true');
        try{const result=await request('/mho/disease-reviews');if(id!==refreshId)return;if(background===true && JSON.stringify(rows)===JSON.stringify(result.data))return;
            rows=result.data;
            updateAlerts();
            const places=field('case-filters').elements.place;
            const current=places.value;
            places.replaceChildren(new Option('All barangays',''));
            for(const name of [...new Set(rows.map(row=>row.barangay_name).filter(Boolean))].sort())places.add(new Option(name,name));
            places.value=current;
            if(places.selectedIndex<0)places.selectedIndex=0;
            field('disease-review-count').textContent=rows.length;field('disease-review-count').hidden=!rows.length;field('disease-review-status').textContent=`${rows.length} ${rows.length===1?'case needs':'cases need'} classification review.`;

            field('disease-review-body').innerHTML=rows.length?rows.map(row=>{
                const id=Number(row.id),caseLabel=`#REC-${id}`;
                const action=!row.is_archived&&Number.isSafeInteger(id)&&id>0;
                const identity=action?`<button type="button" class="mho-patient-open" aria-label="Review case ${caseLabel}">${caseLabel}</button>`:`<strong>${caseLabel}</strong>`;
                return `<tr${action?` data-review="${id}" data-mho-hint="Review case"`:''}>
                    <td>${identity}<br>${safe(row.patient_name)}</td>
                    <td>${safe(row.barangay_name)}<br>${safe(HealthIntelDate.formatCaseDate(row.date_recorded))}</td>
                    <td><strong>${safe(row.disease_reported)}</strong><br><small>${safe(row.condition_source)}</small></td>
                    <td><span class="hi-review-badge">${row.disease_review_status==='Clarification'?'Clarification requested':'Needs review'}</span>${row.disease_review_note?`<small class="hi-review-note">${safe(row.disease_review_note)}</small>`:''}${row.is_archived?'<small class="hi-review-note">Archived — restore before review</small>':''}</td>
                </tr>`;
            }).join(''):'<tr><td colspan="4">No cases are awaiting classification review.</td></tr>';
            filterRows();
            return true;
        }catch(error){if(id===refreshId)field('disease-review-status').textContent=error.message;}
        finally{if(id===refreshId){button.disabled=false;field('disease-review-body').setAttribute('aria-busy','false');}}
    }
    async function review(id){
        const row=rows.find(item=>Number(item.id)===id);if(!row||row.is_archived)return;
        let registry;try{registry=(await request('/diseases')).data.filter(d=>d.status==='Active'&&!d.is_archived);}catch(error){Swal.fire('Choices unavailable',error.message,'error');return;}
        const controls=[];
        await Swal.fire({title:`Review case #REC-${id}`,width:650,customClass:{popup:'hi-dialog'},showCloseButton:true,closeButtonAriaLabel:'Close case review',showCancelButton:true,confirmButtonText:'Save review',showLoaderOnConfirm:true,allowOutsideClick:()=>!Swal.isLoading(),
            html:`<div class="hi-review-dialog"><div class="hi-review-summary"><strong>${safe(row.patient_name)}</strong> · ${safe(row.barangay_name)}<br>Reported condition: <strong>${safe(row.disease_reported)}</strong><br>Source: ${safe(row.condition_source)}</div><label for="review-action">Review action *</label><select id="review-action"><option value="existing">Use existing disease</option><option value="new">Approve new disease category</option><option value="clarification">Request clarification</option></select><div id="review-existing"><label for="review-disease">Approved condition *</label><select id="review-disease"><option value="">Select existing condition</option>${registry.map(d=>`<option value="${d.id}">${safe(d.name)}</option>`).join('')}</select></div><div id="review-new" hidden><label for="review-name">New approved condition name *</label><input id="review-name" maxlength="255" value="${safe(row.disease_reported)}"><p class="hi-field-help">This adds a shared category. It does not automatically enable prediction or establish an official reporting mapping.</p>${catalogEditor({})}</div><label for="review-note">Review note / clarification request *</label><textarea id="review-note" maxlength="1000" rows="3" placeholder="Explain the classification decision or the information needed"></textarea></div>`,
            didOpen:()=>{bindCatalogEditor(field('review-new'));controls.push(HealthIntelEncoding.enhanceSelect(field('review-action')),HealthIntelEncoding.enhanceSelect(field('review-disease'),{searchable:true}));field('review-action').addEventListener('change',()=>{field('review-existing').hidden=field('review-action').value!=='existing';field('review-new').hidden=field('review-action').value!=='new';});},
            willClose:()=>controls.forEach(control=>control.destroy()),
            preConfirm:async()=>{try{const body={version:row.version,action:field('review-action').value,disease_id:Number(field('review-disease').value),name:field('review-name').value.trim(),note:field('review-note').value.trim()};if(!body.note)throw Error('Explain the review decision or request.');if(body.action==='existing'&&!body.disease_id)throw Error('Select an approved condition.');if(body.action==='new')body.bands=readCatalogEditor(field('review-new'));const result=await request('/mho/disease-reviews/'+id,body);return result;}catch(error){Swal.showValidationMessage(error.message);return false;}}
        }).then(result=>{if(result.isConfirmed){window.dispatchEvent(new Event('health-intel:classification-reviewed'));window.dispatchEvent(new Event('health-intel:cases-changed'));Swal.fire({icon:'success',title:'Review saved',text:result.value.review_status==='Clarification'?'The case remains pending. The barangay worker can see your note and supply clarification.':'The same case now uses the reviewed category.'});}});
    }
    let openingNotice=false;
    window.addEventListener('health-intel:open-classification',async event=>{
        openingNotice=true;
        try{document.querySelector('[data-target="view-review-center"]').click();}finally{openingNotice=false;}
        if(!await refresh())return;
        if(rows.some(row=>Number(row.id)===event.detail && !row.is_archived && row.disease_review_status==='Pending')){
            review(event.detail);
        }
    });
    document.addEventListener('DOMContentLoaded',()=>{if(!field('disease-review-body'))return;
        const filters=field('case-filters');
        filters.oninput=filterRows;
        filters.onsubmit=e=>e.preventDefault();
        filters.onreset=()=>queueMicrotask(filterRows);
        const poll=()=>{if(!document.hidden && !field('disease-review-refresh').disabled)refresh(true);};
        setInterval(poll,60000);
        document.addEventListener('visibilitychange',poll);
        refresh();field('disease-review-refresh').addEventListener('click',refresh);document.querySelector('[data-target="view-review-center"]')?.addEventListener('click',event=>{if(!openingNotice)refresh();});field('disease-review-body').addEventListener('click',event=>{const button=event.target.closest('[data-review]');if(button)review(Number(button.dataset.review));});window.addEventListener('health-intel:cases-changed',refresh);});
})();
