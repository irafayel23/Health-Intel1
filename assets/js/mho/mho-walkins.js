(() => {
    const api='http://localhost:3000',field=id=>document.getElementById(id),value=id=>field(id).value.trim();
    const todayInManila=()=>HealthIntelDate.todayInManila();
    let categories=[],matches=[],optionsReady=false,isSaving=false,matchTimer,matchRequest,matchVersion=0,returnCase=null,openVersion=0;
    const assessments = {
        recent: { rows:[], version:0, archived:false, label:'Recent assessment pages' },
        archive: { rows:[], version:0, archived:true, label:'Archived case pages' }
    };
    const returning=()=>returnCase!==null||['New admission','Follow-up visit'].includes(value('walkin-nature'));
    let step=0,patientPicker,activeReferral=null,draftEdited=false;
    const stepLabels=['Patient','Assessment','Measurements','Condition & remarks'];
    function showStep(index,focus=false){
        step=index;
        const sections=[...field('mho-walkin-form').querySelectorAll(':scope > .walkin-section')];
        sections.forEach((section,i)=>section.hidden=i!==step);
        field('walkin-step-status').textContent=`Step ${step+1} of 4 · ${stepLabels[step]}`;
        field('walkin-progress').querySelectorAll('li').forEach((item,i)=>{item.dataset.stage=i===step?'current':i<step?'complete':'pending';if(i===step)item.setAttribute('aria-current','step');else item.removeAttribute('aria-current');});
        field('walkin-back').hidden=step===0;field('walkin-next').hidden=step===3;field('walkin-save').hidden=step!==3;
        if(focus){
            field('walkin-progress').scrollIntoView({block:'start'});
            [...sections[step].querySelectorAll('input:not([readonly]):not([type=hidden]):not(:disabled),.hi-select-trigger:not(:disabled)')]
                .find(control=>!control.closest('[hidden]'))?.focus({preventScroll:true});
        }
    }
    function advanceStep(){
        try{
            clearFieldErrors();patientPicker?.validate();
            if(step===0){
                for(const [id,label] of [['walkin-last','family name'],['walkin-first','first name'],['walkin-purok','purok / zone']])if(!value(id))fail(id,`Enter the patient's ${label}.`);
                const birthdate=HealthIntelDate.parseBirthdate(value('walkin-birthdate'));
                if(!birthdate||birthdate>todayInManila())fail('walkin-birthdate','Enter a real birthdate as MM/DD/YYYY, on or before today.');
                updateAge();if(value('walkin-age')==='')fail('walkin-birthdate','Check the birthdate and assessment date; age must be between 0 and 130.');
                if(!value('walkin-barangay'))fail('walkin-barangay','Select the resident barangay.');
            }
            if(step===1){
                consultationTime();updateAge();
                if(!value('walkin-date')||value('walkin-date')<'1900-01-01'||value('walkin-date')>todayInManila()||value('walkin-age')==='')fail('walkin-date','Check the assessment date and birthdate; the age must be between 0 and 130.');
                if(!['Walk-in','Referral'].includes(value('walkin-transaction')))fail('walkin-transaction','Select an arrival method.');
                if(!['New consultation/case','New admission','Follow-up visit'].includes(value('walkin-nature')))fail('walkin-nature','Select a visit type.');
                if(returning()&&!matches.some(row=>String(row.id)===value('walkin-existing-case')))fail('walkin-existing-case','Select the original disease case.');
                if(value('walkin-transaction')==='Referral'&&!value('walkin-referral-reason'))fail('walkin-referral-reason','Enter the referral reason.');
            }
            if(step===2)HealthIntelVisits.validateMeasurements('walkin');
            showStatus('');showStep(Math.min(3,step+1),true);
        }catch(error){showStatus(error.message,'error');if(error.field)fieldError(error.field,error.message);}
    }
    function showStatus(message,state='info') {
        const status=field('walkin-status');status.textContent=message;status.dataset.state=state;status.hidden=!message;
    }
    function fail(id,message){const error=Error(message);error.field=id;throw error;}
    function focusField(id){const input=field(id);(input?.parentElement.querySelector('.hi-select-trigger')||input)?.focus();}
    function clearFieldErrors() {
        field('mho-walkin-form').querySelectorAll('.walkin-field-error').forEach(node=>node.remove());
        field('mho-walkin-form').querySelectorAll('[aria-invalid="true"]').forEach(input=>{
            input.removeAttribute('aria-invalid');
            const described=(input.getAttribute('aria-describedby')||'').split(' ').filter(id=>id&&!id.endsWith('-error'));
            described.length?input.setAttribute('aria-describedby',described.join(' ')):input.removeAttribute('aria-describedby');
        });
    }
    function fieldError(id,message) {
        const input=field(id);if(!input)return;
        const sections=[...field('mho-walkin-form').querySelectorAll(':scope > .walkin-section')];
        const index=sections.indexOf(input.closest('.walkin-section'));if(index>=0&&index!==step)showStep(index);
        const parent=input.closest('.walkin-field')||input.parentElement,note=document.createElement('p');note.id=id+'-error';note.className='walkin-field-error';note.textContent=message;parent.append(note);
        for(const control of [input,parent.querySelector('.hi-select-trigger')].filter(Boolean)){
            control.setAttribute('aria-invalid','true');control.setAttribute('aria-describedby',((control.getAttribute('aria-describedby')||'')+' '+note.id).trim());
        }
        focusField(id);
    }
    function updateAge() {
        const birthdate=HealthIntelDate.parseBirthdate(value('walkin-birthdate')),date=value('walkin-date');
        field('walkin-age').value='';
        if(!birthdate||!date||birthdate>date)return;
        const [by,bm,bd]=birthdate.split('-').map(Number),[cy,cm,cd]=date.split('-').map(Number);
        const age=cy-by-(cm<bm||(cm===bm&&cd<bd)?1:0);
        if(age>=0&&age<=130)field('walkin-age').value=String(age);
    }
    function addOption(select,value,label){const option=document.createElement('option');option.value=String(value);option.textContent=label;select.append(option);}
    function renderCategories(){HealthIntelEncoding.populateConditions('walkin',categories);}
    async function loadOptions() {
        const response=await fetch(`${api}/api/mho/walk-in-options`),result=await response.json();
        if(!response.ok||!result.success)throw Error(result.error||'Form choices could not be loaded.');
        const barangay=field('walkin-barangay'),previous=barangay.value;
        barangay.replaceChildren();addOption(barangay,'','Select resident barangay');
        for(const item of result.data.barangays)addOption(barangay,item.id,item.name);
        if(result.data.barangays.some(row=>String(row.id)===previous))barangay.value=previous;
        categories=result.data.diseases;renderCategories();barangay._hiSelect?.refresh();
        optionsReady=!!result.data.barangays.length;field('walkin-save').disabled=!optionsReady||isSaving;
        field('walkin-retry-options').hidden=true;showStatus('');scheduleMatches();
    }
    function optionsFailed(error) {
        optionsReady=false;field('walkin-save').disabled=true;field('walkin-retry-options').hidden=false;
        field('walkin-disease-note').textContent='Choices could not be loaded. Use Retry loading choices before saving.';
        showStatus(error.message||'Form choices could not be loaded.','error');
    }
    function updateSummary() {
        const selected=matches.find(row=>String(row.id)===value('walkin-existing-case'));
        field('walkin-save-summary').textContent=returning()
            ?selected?value('walkin-nature')?`Saving a ${value('walkin-nature').toLowerCase()} under #REC-${selected.id} · ${HealthIntelEncoding.conditionLabel(selected)}. The original disease case count and status stay unchanged.`
                :`Choose Follow-up Visit for #REC-${selected.id} · ${HealthIntelEncoding.conditionLabel(selected)}. Enter measurements and notes from this visit.`
                :'Select the original disease case. This assessment will appear in resident history without adding another disease case.'
            :'Saving one new disease case and its assessment details to the selected resident barangay.';
        if(returning()&&selected)field('walkin-existing-case-note').textContent=HealthIntelEncoding.caseSummary(selected,value('walkin-nature'));
    }
    function matchChoices(label,rows=[]) {
        const select=field('walkin-existing-case');select.replaceChildren();addOption(select,'',label);
        for(const row of rows)select.add(HealthIntelEncoding.caseOption(row));
        select.disabled=!rows.length;select._hiSelect?.refresh();updateSummary();
    }
    const comparisonFields = [
        ['bp','blood_pressure','mmHg',[300,220]],
        ['temperature','temperature_c','°C',[45]],
        ['height','height_cm','cm',[300]],
        ['weight','weight_kg','kg',[700]]
    ];
    function measurementChange(before,after,limits,unit) {
        const parse = raw => {
            const parts=String(raw ?? '').trim().split(/\s*\/\s*/);
            const pattern=limits.length===2 ? /^\d{1,3}$/ : /^\d+(?:\.\d{1,2})?$/;
            return parts.length===limits.length && parts.every((v,i)=>pattern.test(v)&&+v>0&&+v<=limits[i])
                ? parts.map(Number) : null;
        };
        const previous=parse(before), current=parse(after);
        if(!previous || !current)return '—';
        const changes=current.map((v,i)=>Math.round((v-previous[i])*100)/100);
        if(changes.every(v=>v===0))return 'No change';
        return changes.map(v=>v>0?'+'+v:String(v)).join(' / ')+' '+unit;
    }
    function updateComparison(){
        const grid=field('assessment-readings');
        const readings=activeReferral?.bhw_measurements;
        grid.classList.toggle('compare-readings',!!readings);
        for(const [id,key,unit,limits] of comparisonFields){
            const input=field('walkin-'+id);
            const row=input.closest('.walkin-field');
            const reference=row.querySelector('.ref-value');
            const change=row.querySelector('output');
            reference.hidden=change.hidden=!readings;
            const original=readings?.[key];
            const available=original!=null&&original!=='';
            reference.querySelector('strong').textContent=!readings?'':available?String(original):'Unavailable';
            reference.querySelector('small').textContent=available?' '+unit:'';
            change.lastElementChild.textContent=readings?measurementChange(original,input.value,limits,unit):'';
        }
    }
    function setupComparison(){
        const grid=field('assessment-readings');
        for(const [id] of comparisonFields){
            const row=field('walkin-'+id).closest('.walkin-field');
            const controls=Array.from(row.querySelectorAll('input:not([type=hidden])'));
            const ref=document.createElement('div');
            ref.className='ref-value';
            ref.id='ref-'+id;
            ref.innerHTML='<span>BHW reading </span><strong></strong><small></small>';
            const caption=document.createElement('span');
            caption.className='reading-entry-label';
            caption.textContent='MHO reading';
            caption.id='mho-reading-'+id;
            const change=document.createElement('output');
            change.setAttribute('for',controls.map(el=>el.id).join(' '));
            change.innerHTML='<span>Change</span><strong></strong>';
            for(const el of controls)el.setAttribute('aria-describedby',((el.getAttribute('aria-describedby')||'')+' '+ref.id).trim());
            row.append(ref,change,caption);
        }
        grid.addEventListener('input',updateComparison);
        grid.addEventListener('change',updateComparison);
    }

    function updateReferralSummary(){
        const box=field('bhw-summary'),note=field('assessment-source');
        const referral=activeReferral,readings=referral?.bhw_measurements;
        if(!referral||box.dataset.referral!==String(referral.id))box.open=false;
        box.dataset.referral=referral?String(referral.id):'';
        box.hidden=!referral;
        const sent=Number(referral?.request_epoch);
        const requested=sent>0?new Date(sent*1000).toLocaleString('en-PH',{
            timeZone:'Asia/Manila',year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'
        })+' PHT':'';
        const fields={
            meta:referral?['#INT-'+referral.id,referral.barangay_name].filter(Boolean).join(' · '):'',
            visit:referral?.concern,
            reason:referral?.referral_reason,
            worker:referral?.referring_bhw_id,
            time:requested
        };
        for(const [key,text] of Object.entries(fields)){
            field('bhw-summary-'+key).textContent=referral?(text||'Not recorded'):'';
        }
        note.textContent=!referral?'':!readings?'No BHW measurements were recorded for this referral.':
            readings.unavailable?'Missing readings · '+readings.unavailable:'';
        note.hidden=!note.textContent;
    }
    function visitFields() {
        updateReferralSummary();
        updateComparison();
        const linkedReferral=Boolean(activeReferral);
        const directFollowup=!linkedReferral && value('walkin-nature')==='Follow-up visit';
        const fixedArrival=linkedReferral || directFollowup;
        const transaction=field('walkin-transaction');
        if(fixedArrival)transaction.value=linkedReferral?'Referral':'Walk-in';
        transaction.disabled=fixedArrival;
        transaction._hiSelect?.refresh();
        field('walkin-transaction-field').hidden=fixedArrival;
        field('walkin-linked-transaction-field').hidden=!fixedArrival;
        field('walkin-linked-transaction').value=transaction.value;
        field('walkin-followup-arrival-help').hidden=!directFollowup;
        field('walkin-referral-source-help').hidden=linkedReferral;
        const referral=transaction.value==='Referral';
        field('walkin-linked-referral-context').hidden=!linkedReferral;
        field('walkin-linked-intake').textContent=linkedReferral?'Linked referral · INT-'+activeReferral.id:'';
        field('walkin-linked-concern').textContent=linkedReferral?'Patient reports: '+activeReferral.concern:'';
        field('walkin-visit-type').value=returning()?'Follow-up Visit':'New Assessment / Case';
        const picker=field('walkin-patient-picker');
        if(picker)picker.dataset.fixedPatient=String(linkedReferral||returnCase!==null);
        field('walkin-dialog-title').textContent=returning()?'Record Follow-up Visit':linkedReferral?'Record referral assessment':'Add Patient';
        field('walkin-referral-source-label').textContent=linkedReferral?'Referral source':'Referring health worker / facility (optional)';
        field('walkin-referral-fields').hidden=!referral;
        field('walkin-referred-by').readOnly=linkedReferral;
        field('walkin-referral-reason').readOnly=linkedReferral;
        field('walkin-referral-reason').required=referral&&!linkedReferral;
        field('walkin-existing-case-fields').hidden=!returning();field('walkin-condition-fields').hidden=returning();
        field('walkin-save').textContent=returning()?'Save Assessment':'Save disease case';updateSummary();
    }
    function scheduleMatches() {
        clearTimeout(matchTimer);matchRequest?.abort();const version=++matchVersion;matches=[];
        field('walkin-retry-matches').hidden=true;matchChoices('Enter patient details to find a case');
        if(!returning())return;
        const birthdate=HealthIntelDate.parseBirthdate(value('walkin-birthdate'));
        if(!value('walkin-first')||!value('walkin-last')||!birthdate||!value('walkin-barangay')){
            field('walkin-existing-case-note').textContent='Enter the family name, first name, suffix, birthdate and resident barangay above.';return;
        }
        matchChoices('Finding matching cases…');field('walkin-existing-case-note').textContent='Looking up this patient in the selected barangay…';
        const identity={first_name:value('walkin-first'),last_name:value('walkin-last'),suffix:value('walkin-suffix'),birthdate,barangay_id:value('walkin-barangay'),consultation_date:value('walkin-date')};
        const target=returnCase;if(target!==null)identity.case_id=target;
        if(patientPicker?.selected)identity.resident_id=Number(patientPicker.selected.id);
        matchTimer=setTimeout(async()=>{
            matchRequest=new AbortController();
            try {
                const response=await fetch(`${api}/api/mho/walk-in-matches`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(identity),signal:matchRequest.signal}),result=await response.json();
                if(version!==matchVersion)return;
                if(!response.ok||!result.success)throw Error(result.error||'Matching cases could not be loaded.');
                matches=result.data;matchChoices(matches.length?'Select the original disease case':'No matching available case',matches);
                if(target!==null){
                    const selected=matches.find(row=>Number(row.id)===target&&row.date_recorded<=identity.consultation_date);
                    if(selected){field('walkin-existing-case').value=String(target);field('walkin-existing-case')._hiSelect?.refresh();updateSummary();}
                    else{matches=[];matchChoices('Selected case unavailable');}
                }
                field('walkin-existing-case-note').textContent=matches.length?'Up to 50 matching cases, newest original case first. Compare the case ID, original date, status and last assessment before choosing. The system does not choose automatically.':'No available case matches these details. Check the identity and barangay, or record the original disease case first.';
                if(target!==null)field('walkin-existing-case-note').textContent=matches.length?HealthIntelEncoding.caseSummary(matches.find(row=>Number(row.id)===target),value('walkin-nature')):'The selected case no longer matches this identity or visit date, or is archived. Check the details before saving.';
            }catch(error){
                if(version!==matchVersion||error.name==='AbortError')return;
                matchChoices('Matching cases unavailable');field('walkin-retry-matches').hidden=false;
                field('walkin-existing-case-note').textContent='Matching cases could not be loaded. Use Retry matching cases.';
            }
        },250);
    }
    function consultationTime() {
        const hour=value('walkin-time-hour'),minute=value('walkin-time-minute'),period=value('walkin-time-period');let time=null;
        {
            if(!/^\d{1,2}$/.test(hour)||Number(hour)<1||Number(hour)>12||!/^\d{1,2}$/.test(minute)||Number(minute)>59||!['AM','PM'].includes(period))fail('walkin-time-hour','Complete the hour (1–12), minutes (00–59) and AM/PM; assessment time is required.');
            time=String(Number(hour)%12+(period==='PM'?12:0)).padStart(2,'0')+':'+minute.padStart(2,'0');
        }
        return time;
    }
    function consultation() {
        const mode=value('walkin-transaction'),nature=value('walkin-nature');
        if(!['Walk-in','Referral'].includes(mode))fail('walkin-transaction','Select an arrival method.');
        if(!['New consultation/case','New admission','Follow-up visit'].includes(nature))fail('walkin-nature','Select a visit type.');
        const time=consultationTime();
        const original=returning()?matches.find(row=>String(row.id)===value('walkin-existing-case')):null;
        if(returning()&&!original)fail('walkin-existing-case','Select a matching original disease case before saving this visit.');
        if(mode==='Referral'&&!value('walkin-referral-reason'))fail('walkin-referral-reason','Enter why the patient was referred. If verbal, indicate “Verbal referral.”');
        HealthIntelVisits.validateMeasurements('walkin');
        let condition;
        try {condition=original?{disease:original.disease}:HealthIntelEncoding.conditionPayload('walkin');}
        catch(error){error.field='walkin-disease';throw error;}
        return {visit:{transaction_mode:mode,nature_of_visit:nature,consultation_time:time,case_id:original?Number(original.id):null,
            ...HealthIntelVisits.followupPayload('walkin',value('walkin-date')),
            referred_by:mode==='Referral'?value('walkin-referred-by'):'',referral_reason:mode==='Referral'?value('walkin-referral-reason'):'',
            blood_pressure:value('walkin-bp'),temperature_c:value('walkin-temperature'),height_cm:value('walkin-height'),weight_kg:value('walkin-weight')},
            condition};
    }
    function renderAssessments(key, page=1) {
        const { rows, archived, label, size = mhoDefaultPageSize } = assessments[key];
        const body=field('walkin-'+key+'-body'),pager=field('walkin-'+key+'-pager');
        body.replaceChildren();
        if(!rows.length){
            const cell=body.insertRow().insertCell();
            cell.colSpan=6;cell.textContent=archived?'No archived cases entered by this account.':'No assessments or older cases entered by this account yet.';
            pager.replaceChildren();return;
        }
        for(const {item,isVisit} of rows.slice((page-1)*size,page*size)){
            const row=body.insertRow(),date=HealthIntelDate.formatCaseDate(isVisit?item.consultation_date:item.date_recorded);
            const caseId=isVisit?item.case_id:item.id;
            const id=Number(item.resident_id ?? caseId),kind=item.resident_id==null?'legacy':'resident';
            if(Object.hasOwn(item,'resident_id') && Number.isSafeInteger(id) && id>0){
                row.dataset.historyKind=kind;row.dataset.historyId=String(id);row.dataset.caseId=String(caseId);row.dataset.mhoHint='Show history';
            }
            const dateCell = row.insertCell();
            dateCell.textContent = date;
            function detail(cell, text) {
                const note = document.createElement('small');
                note.textContent = text;
                cell.append(note);
            }
            if (isVisit && item.consultation_time) detail(dateCell, HealthIntelVisits.formatTime(item.consultation_time));

            const patientCell = row.insertCell();
            const patient = item.patient_name || 'Not recorded';
            if (row.dataset.historyId) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'mho-patient-open';
                button.textContent = patient;
                button.setAttribute('aria-label', 'Open case REC-' + caseId + ' for ' + patient);
                patientCell.append(button);
            } else patientCell.textContent = patient;
            detail(patientCell, '#REC-' + caseId);

            row.insertCell().textContent = item.barangay_name || 'Not recorded';
            const visitCell = row.insertCell();
            const visitLabels = { 'New consultation/case': 'New case', 'Follow-up visit': 'Follow-up Visit', 'New admission': 'Admission' };
            visitCell.textContent = isVisit ? (visitLabels[item.nature_of_visit] || item.nature_of_visit || 'Visit details unavailable') : item.has_visits ? 'Case record' : 'Visit details unavailable';
            if (isVisit && item.transaction_mode) detail(visitCell, item.transaction_mode);
            row.insertCell().textContent = HealthIntelEncoding.conditionLabel(item);

            const badge = document.createElement('span');
            const status = Number(item.is_archived) ? 'Archived' : item.status === 'Deceased' ? 'Historical outcome' : item.status || 'Not recorded';
            badge.className = 'walkin-case-status';
            if (status === 'Active') badge.dataset.status = 'active';
            if (['Cleared', 'Recovered'].includes(status)) badge.dataset.status = 'cleared';
            badge.textContent = status;
            row.insertCell().append(badge);
        }
        renderMhoPages(pager,page,Math.ceil(rows.length/size),label,size);
    }

    const loadRecent = () => loadAssessments('recent');

    async function loadAssessments(key) {
        const state = assessments[key], version = ++state.version;
        const body = field('walkin-'+key+'-body'), pager = field('walkin-'+key+'-pager');
        const status = state.archived ? field('walkin-archive-status') : null;
        const label = state.archived ? 'archived cases' : 'recent assessments';
        state.rows = [];
        pager.replaceChildren();
        const message = text => {
            body.replaceChildren();
            const cell = body.insertRow().insertCell();
            cell.colSpan = 6;
            cell.textContent = text;
            if (status) status.textContent = text;
        };
        message('Loading '+label+'…');
        try {
            const response = await fetch(api+'/api/mho/walk-in-cases'+(state.archived ? '?archived=true' : ''));
            const result = await response.json();
            if (version !== state.version) return;
            if (!response.ok || !result.success) throw Error(result.error || 'Could not load '+label+'.');
            state.rows = [...(result.visits || []).map(item => ({item,isVisit:true})),
                ...result.data.filter(row => state.archived || !row.has_visits).map(item => ({item,isVisit:false}))];
            if (status) status.textContent = state.rows.length === 1 ? '1 archived case' : state.rows.length+' archived cases';
            renderAssessments(key);
        } catch(error) {
            if (version === state.version) message(error.message || 'Could not load '+label+'.');
        }
    }
    function closeEntry(){
        if(isSaving)return;
        window.HealthIntelModal.close(field('walkin-record-panel'));
    }
    function bindBirthdatePicker() {
        const input=field('walkin-birthdate'),picker=field('walkin-birthdate-picker'),button=field('walkin-birthdate-calendar');
        if(typeof picker.showPicker!=='function')return;
        button.hidden=false;
        input.parentElement.classList.add('has-picker');
        button.addEventListener('click',()=>{
            picker.max=todayInManila();
            picker.value=HealthIntelDate.parseBirthdate(input.value)||'';
            picker.showPicker();
        });
        picker.addEventListener('change',()=>{
            const [year,month,day]=picker.value.split('-');
            input.value=year?month+'/'+day+'/'+year:'';
            input.dispatchEvent(new Event('input',{bubbles:true}));
        });
    }
    function bindViews() {
        const modal=field('walkin-record-panel');
        field('walkin-record-tab').addEventListener('click',()=>openWalkIn(modal));
        field('walkin-recent-tab').addEventListener('click',loadRecent);
        const archive = field('walkin-archive-panel');
        field('walkin-archive-tab').addEventListener('click', () => {
            HealthIntelModal.open(archive);
            void loadAssessments('archive');
        });
        for (const id of ['walkin-archive-close','walkin-archive-done']) {
            field(id).addEventListener('click', () => HealthIntelModal.close(archive));
        }
        window.addEventListener('health-intel:cases-changed', () => {
            void loadRecent();
            if (!archive.classList.contains('hidden')) void loadAssessments('archive');
        });
        for (const key of ['recent','archive']) {
            const body = field('walkin-'+key+'-body'), pager = field('walkin-'+key+'-pager');
            body.addEventListener('click', event => {
                const row = event.target.closest('[data-history-id]');
                if (row) window.HealthIntelMhoPatients.open(row.dataset.historyKind, Number(row.dataset.historyId),
                    { walkInCaseId:Number(row.dataset.caseId) });
            });
            pager.addEventListener('change', event => {
                if (!event.target.hasAttribute('data-mho-page-size')) return;
                const size = Number(event.target.value);
                if (!mhoPageSizes.includes(size)) return;
                assessments[key].size = size;
                renderAssessments(key);
                pager.querySelector('[data-mho-page-size]')?.focus({preventScroll:true});
            });
            pager.addEventListener('click', event => {
                const button = event.target.closest('[data-mho-page]');
                if (!button || button.disabled || button.getAttribute('aria-current') === 'page') return;
                renderAssessments(key, Number(button.dataset.mhoPage));
                globalThis.HealthIntelPagination?.showStart(body, key === 'archive' ? field('walkin-archive-scroll') : undefined);
            });
        }
        field('walkin-dialog-close').addEventListener('click',closeEntry);
        field('walkin-cancel').addEventListener('click',closeEntry);
    }
    async function canReplaceDraft(label) {
        if(!draftEdited)return true;
        const choice=await Swal.fire({
            titleText:'Replace unfinished assessment?',
            text:'You have unsaved entries. Continuing will discard them.',
            showCancelButton:true,focusCancel:true,
            confirmButtonText:label,cancelButtonText:'Keep draft',
            confirmButtonColor:'#047857',customClass:{popup:'hi-dialog'}
        });
        return choice.isConfirmed;
    }
    async function openWalkIn(modal) {
        if(isSaving)return;
        if(activeReferral||returnCase!==null){
            if(!await canReplaceDraft('Start walk-in'))return;
            ++openVersion;
            activeReferral=null;returnCase=null;
            field('mho-walkin-form').reset();patientPicker?.reset();
            field('walkin-date').value=todayInManila();
            field('walkin-nature').value='New consultation/case';
            field('walkin-unlisted').hidden=true;
            updateAge();visitFields();scheduleMatches();
            draftEdited=false;
        }
        if(!draftEdited){
            try{await loadOptions();}catch(error){optionsFailed(error);}
        }
        window.HealthIntelModal.open(modal);
        showStep(step,true);
    }
    async function openReferral(referral) {
        if (isSaving || !referral || referral.state!=='arrived') return;
        const form=field('mho-walkin-form');
        if(Number(activeReferral?.id)===Number(referral.id)){
            window.HealthIntelModal.open(field('walkin-record-panel'));
            showStep(step,true);
            return;
        }
        const current=++openVersion;
        if(!await canReplaceDraft('Open referral')||current!==openVersion||isSaving)return;
        try {
            await loadOptions();
            if(current!==openVersion||isSaving)return;
            activeReferral=null;returnCase=null;
            form.reset();patientPicker.reset();
            field('walkin-date').value=todayInManila();
            field('walkin-barangay').value=String(referral.barangay_id);
            await patientPicker.useExisting(Number(referral.resident_id));
            if(current!==openVersion||isSaving)return;
            if(Number(patientPicker.selected?.id)!==Number(referral.resident_id))throw Error('The referral patient could not be loaded.');
            activeReferral=referral;
            field('walkin-transaction').value='Referral';
            field('walkin-referred-by').value=referral.referring_bhw_id?referral.barangay_name+' · '+referral.referring_bhw_id:referral.barangay_name+' BHW';
            field('walkin-referral-reason').value=referral.referral_reason;
            field('walkin-remarks').value='';
            returnCase=referral.source_case_id?Number(referral.source_case_id):null;
            field('walkin-nature').value=returnCase?'Follow-up visit':'New consultation/case';
            field('walkin-barangay')._hiSelect?.refresh();
            updateAge();visitFields();scheduleMatches();
            draftEdited=false;
            if(returnCase)window.HealthIntelReferrals.open('mho','followups');
            window.HealthIntelModal.open(field('walkin-record-panel'));
            showStep(1,true);
            showStatus('');
        }catch(error){
            Swal.fire({icon:'error',titleText:'Could not open referral',text:error.message,customClass:{popup:'hi-dialog'}});
        }
    }
    function routeFollowup(arrivalMethod) {
        if (arrivalMethod === 'Referral') {
            if (field('view-referrals').classList.contains('hidden') ||
                document.querySelector('[data-referral-view="followups"]')?.getAttribute('aria-pressed') !== 'true') {
                window.HealthIntelReferrals.open('mho', 'followups');
            }
        } else if (arrivalMethod === 'Walk-in' && field('view-history').classList.contains('hidden')) {
            document.querySelector('[data-target="view-history"]')?.click();
        }
    }

    async function openReturnVisit(detail){
        const current=++openVersion,person=detail?.person,caseId=detail?.caseId;
        if(isSaving||!person||person.is_deceased||!Number.isSafeInteger(caseId)||caseId<1)return;
        if(!activeReferral&&returnCase===caseId){
            routeFollowup(value('walkin-transaction'));
            window.HealthIntelModal.open(field('walkin-record-panel'));
            showStep(step,true);
            return;
        }
        if(!await canReplaceDraft('Open follow-up')||current!==openVersion||isSaving)return;
        if(!optionsReady){try{await loadOptions();}catch(error){optionsFailed(error);return;}}
        if(current!==openVersion||isSaving)return;
        clearTimeout(matchTimer);matchRequest?.abort();++matchVersion;clearFieldErrors();
        activeReferral=null;returnCase=null;patientPicker?.reset();field('mho-walkin-form').reset();field('walkin-unlisted').hidden=true;
        for(const [id,entry] of [['walkin-first',person.first_name],['walkin-last',person.last_name],['walkin-suffix',person.suffix||''],['walkin-purok',person.purok||'']])field(id).value=entry||'';
        const birth=String(person.birthdate||'').slice(0,10).split('-');field('walkin-birthdate').value=birth.length===3?`${birth[1]}/${birth[2]}/${birth[0]}`:'';
        field('walkin-date').max=todayInManila();field('walkin-date').value=field('walkin-date').max;field('walkin-age').value='';
        showStatus('Enter the measurements and notes for this visit.');
        try{
            if(current!==openVersion)return;
            field('walkin-barangay').value=String(person.barangay_id);
            for(const id of ['walkin-suffix','walkin-barangay','walkin-transaction','walkin-time-period','walkin-disease'])field(id)._hiSelect?.refresh();
            await patientPicker?.useExisting(Number(person.id));
            if(current!==openVersion||Number(patientPicker?.selected?.id)!==Number(person.id))return;
            returnCase=caseId;
            field('walkin-transaction').value='Walk-in';
            field('walkin-nature').value='Follow-up visit';
            updateAge();visitFields();scheduleMatches();draftEdited=false;
            routeFollowup('Walk-in');
            window.HealthIntelModal.open(field('walkin-record-panel'));
            showStep(1,true);
        }catch(error){optionsFailed(error);}
    }
    document.addEventListener('DOMContentLoaded',()=>{
        const form=field('mho-walkin-form');if(!form)return;
        field('walkin-next').addEventListener('click',advanceStep);
        field('walkin-back').addEventListener('click',()=>{if(!isSaving){showStatus('');showStep(Math.max(0,step-1),true);}});
        form.addEventListener('reset',()=>{draftEdited=false;showStep(0);});showStep(0);
        for(const type of ['input','change'])form.addEventListener(type,event=>{
            if(field('walkin-record-panel').getClientRects().length&&event.target.matches('input:not([readonly]),select,textarea:not([readonly])'))
                draftEdited=true;
        });
        HealthIntelVisits.bindBloodPressure('walkin');
        setupComparison();
        field('walkin-followup-plan').innerHTML=HealthIntelVisits.followupMarkup('walkin');
        bindViews();
        patientPicker=HealthIntelPatientPicker.bind({prefix:'walkin',section:form.querySelector('.walkin-section'),fields:field('walkin-patient-fields'),identity:{first_name:'walkin-first',last_name:'walkin-last',suffix:'walkin-suffix',birthdate:'walkin-birthdate',purok:'walkin-purok',barangay:'walkin-barangay'},barangay:'walkin-barangay',busy:()=>isSaving,onChange:()=>{updateAge();visitFields();scheduleMatches();}});
        const save=field('walkin-save'),date=field('walkin-date');date.max=todayInManila();date.value=date.max;
        for(const name of ['input','change'])form.addEventListener(name,()=>{clearFieldErrors();if(field('walkin-status').dataset.state==='error')showStatus('');});
        HealthIntelDate.bindNumericBirthdate(field('walkin-birthdate'));
        bindBirthdatePicker();
        field('walkin-birthdate').addEventListener('input',updateAge);date.addEventListener('change',updateAge);
        date.addEventListener('change',scheduleMatches);
        const barangay=field('walkin-barangay');
        const purokSuggestions=HealthIntelEncoding.bindPurokSuggestions(field('walkin-purok'),()=>barangay.value?barangay.selectedOptions[0]?.textContent:'');
        barangay.addEventListener('change',purokSuggestions.close);
        form.addEventListener('reset',purokSuggestions.close);
        HealthIntelEncoding.bindCondition('walkin');HealthIntelEncoding.enhanceSelect(barangay,{searchable:true});
        for(const id of ['walkin-transaction','walkin-time-period','walkin-existing-case','walkin-suffix'])HealthIntelEncoding.enhanceSelect(field(id),{allowEmpty:id==='walkin-suffix',searchable:id==='walkin-existing-case',searchPlaceholder:'Search case ID, disease or date…'});
        field('walkin-transaction').addEventListener('change',()=>{
            visitFields();
            if (!isSaving && !activeReferral && returnCase !== null) routeFollowup(value('walkin-transaction'));
        });
        const identityChanged=()=>{
            if(!field('walkin-record-panel').getClientRects().length)return;
            returnCase=null;++openVersion;visitFields();scheduleMatches();
        };
        for(const id of ['walkin-first','walkin-last','walkin-birthdate'])field(id).addEventListener('input',identityChanged);
        for(const id of ['walkin-suffix','walkin-barangay'])field(id).addEventListener('change',identityChanged);
        window.addEventListener('health-intel:record-return-visit',event=>openReturnVisit(event.detail));
        window.addEventListener('health-intel:assess-referral',event=>openReferral(event.detail));
        field('walkin-existing-case').addEventListener('change',updateSummary);
        for(const id of ['walkin-time-hour','walkin-time-minute','walkin-bp','walkin-temperature','walkin-height','walkin-weight']){
            const allowed=id==='walkin-bp'?/[^\d/]/:id.startsWith('walkin-time-')?/[^\d]/:/[^\d.]/;
            field(id).addEventListener('beforeinput',event=>{if(event.inputType==='insertText'&&event.data&&allowed.test(event.data))event.preventDefault();});
        }
        window.addEventListener('health-intel:classification-reviewed',()=>{loadOptions().catch(optionsFailed);loadRecent();});
        field('walkin-retry-options').addEventListener('click',()=>loadOptions().catch(optionsFailed));
        field('walkin-retry-matches').addEventListener('click',scheduleMatches);
        document.querySelector('[data-target="view-history"]')?.addEventListener('click',loadRecent);
        visitFields();loadOptions().catch(optionsFailed);loadRecent();
        form.addEventListener('submit',async event=>{
            event.preventDefault();if(isSaving)return;if(step<3){advanceStep();return;}if(save.disabled)return;clearFieldErrors();
            let payload;
            try {
                patientPicker?.validate();
                for(const [id,label] of [['walkin-last','family name'],['walkin-first','first name'],['walkin-purok','purok / zone']])if(!value(id))fail(id,`Enter the patient's ${label}.`);
                const birthdate=HealthIntelDate.parseBirthdate(value('walkin-birthdate'));
                if(!birthdate)fail('walkin-birthdate','Enter a real birthdate as MM/DD/YYYY.');
                if(!value('walkin-date')||value('walkin-date')<'1900-01-01'||value('walkin-date')>todayInManila()||value('walkin-age')==='')fail('walkin-date','Check the assessment date and birthdate; the age must be between 0 and 130.');
                if(!value('walkin-barangay'))fail('walkin-barangay','Select the resident barangay.');
                const details=consultation();
                payload={...patientPicker?.payload(),first_name:value('walkin-first'),last_name:value('walkin-last'),suffix:value('walkin-suffix'),birthdate,
                    date_recorded:value('walkin-date'),barangay_id:Number(value('walkin-barangay')),purok:value('walkin-purok'),
                    ...details.condition,visit:details.visit,remarks:value('walkin-remarks'),status:'Active',
                    ...(activeReferral?{intake_id:activeReferral.id}:{})};
            }catch(error){showStatus(error.message,'error');if(error.field)fieldError(error.field,error.message);return;}
            isSaving=true;save.disabled=true;showStatus('Saving case / assessment…');
            try {
                const response=await fetch(`${api}/api/mho/walk-in-cases`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}),result=await response.json();
                if(result.code==='RESIDENT_REVIEW_REQUIRED'){
                    showStep(0);showStatus('');patientPicker.showReview(result);return;
                }
                if(!response.ok||!result.success)throw Error(result.error||'The assessment could not be saved.');
                const wasFollowup=returning();
                activeReferral=null;returnCase=null;++openVersion;form.reset();patientPicker?.reset();field('walkin-nature').value='New consultation/case';field('walkin-unlisted').hidden=true;date.value=todayInManila();
                for(const id of ['walkin-disease','walkin-barangay','walkin-suffix','walkin-transaction','walkin-time-period'])field(id).dispatchEvent(new Event('change',{bubbles:true}));
                updateAge();renderCategories();visitFields();scheduleMatches();
                showStatus(result.new_case===false?`Assessment saved under #REC-${result.id}. Disease case totals are unchanged.`:`Case #REC-${result.id} and its assessment saved.${result.review_status==='Pending'?' The condition needs catalog classification.':' Assigned to the selected barangay.'}`,'success');
                window.HealthIntelModal.close(field('walkin-record-panel'));
                draftEdited=false;
                if(wasFollowup)routeFollowup(payload.visit.transaction_mode);
                Swal.fire({
                    icon:'success',
                    titleText:result.new_case===false?'Assessment saved':'Patient case saved',
                    text:result.new_case===false?`The assessment was added to Case #REC-${result.id}. Disease case totals are unchanged.`:
                        `Case #REC-${result.id} and its assessment were saved.${result.review_status==='Pending'?' The reported condition appears in Condition Classification.':' The case is linked to the selected barangay.'}`,
                    confirmButtonText:'Done',confirmButtonColor:'#047857',customClass:{popup:'hi-dialog'}
                });
                window.dispatchEvent(new Event('health-intel:cases-changed'));
                if(typeof window.updateDynamicChart==='function')window.updateDynamicChart();
            }catch(error){showStatus(error.message||'The assessment could not be saved. Please try again.','error');}
            finally{isSaving=false;save.disabled=!optionsReady;}
        });
    });
})();
