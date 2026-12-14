(() => {
    const labels = {
        saved:'Visit saved', requested:'Awaiting approval', sent:'Sent', acknowledged:'Awaiting arrival',
        arrived:'Awaiting assessment', follow_up:'Barangay follow-up', closed:'Completed'
    };
    async function request(url,method='GET',body) {
        const options = body === undefined ? {method} : {
            method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
        };
        const response = await fetch(url,options);
        const result = await response.json();
        if ((!response.ok || !result.success) && result.code!=='RESIDENT_REVIEW_REQUIRED')
            throw Object.assign(Error(result.error || 'The request could not be completed. Try again.'),{status:response.status});
        return result;
    }
    function add(parent,tag,text,className) {
        const node=document.createElement(tag);
        node.textContent=text;
        if(className)node.className=className;
        parent.append(node);
        return node;
    }
    const referralTime = new Intl.DateTimeFormat('en-PH',{
        timeZone:'Asia/Manila',month:'short',day:'numeric',year:'numeric',
        hour:'numeric',minute:'2-digit',second:'2-digit',hour12:true
    });
    const formatDate=value=>referralTime.format(new Date(value))+' PHT';
    const formatDay=value=>new Date(value+'T00:00:00Z').toLocaleDateString('en-PH',
        {month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
    const buttonStyle='hi-referral-action';
    const measurementsForm=`<fieldset class="hi-encode-grid hi-encode-wide review-fields">
        <legend>Measurements at referral</legend>
        <p class="hi-encode-wide hi-field-help">Use observed readings only. Leave unavailable readings blank and explain below. Do not delay urgent care to take measurements.</p>
        <div class="hi-encode-wide reading-progress" role="status"></div>
        <div><label for="bhw-temp">Temperature (°C)</label><input id="bhw-temp" inputmode="decimal" maxlength="6"></div>
        <div><label for="bhw-bp">Blood pressure (mmHg)</label><input id="bhw-bp" placeholder="Systolic/diastolic" maxlength="7"></div>
        <div><label for="bhw-height">Height (cm)</label><input id="bhw-height" inputmode="decimal" maxlength="6"></div>
        <div><label for="bhw-weight">Weight (kg)</label><input id="bhw-weight" inputmode="decimal" maxlength="6"></div>
        <div class="hi-encode-wide"><label for="bhw-missing">Reason if any reading is unavailable</label><input id="bhw-missing" maxlength="250"></div>
        <div class="hi-encode-wide"><label for="bhw-reviewed"><input type="checkbox" id="bhw-reviewed"> I checked the patient, symptoms, measurements and reason for referral to Murcia MHO / RHU.</label></div>
    </fieldset>`;
    function watchReview(popup){
        function updateReadings(){
            const status=popup.querySelector('.reading-progress');
            if(!status)return;
            const fields={temp:'temperature',bp:'blood pressure',height:'height',weight:'weight'};
            const missing=Object.keys(fields).filter(id=>!popup.querySelector('#bhw-'+id).value.trim());
            const reason=popup.querySelector('#bhw-missing');
            reason.setAttribute('aria-required',String(!!missing.length));
            const text=missing.length
                ? (4-missing.length)+' of 4 entered. Missing '+missing.map(id=>fields[id]).join(', ')+'. '+(reason.value.trim()?'Reason entered.':'Give a reason for unavailable readings.')
                : '4 of 4 entered. Check values and units before sending.';
            if(status.textContent!==text)status.textContent=text;
        }
        updateReadings();
        const clear=event=>{
            updateReadings();
            const review=popup.querySelector('#bhw-reviewed');
            if(review && event.target!==review)review.checked=false;
        };
        popup.addEventListener('input',clear);
        popup.addEventListener('change',clear);
    }
    function readMeasurements(){
        const get=id=>document.getElementById('bhw-'+id).value.trim();
        for(const [key,label,max] of [['temp','Temperature',45],['height','Height',300],['weight','Weight',700]]){
            const value=get(key);
            if(value&&(!/^\d{1,3}(\.\d{1,2})?$/.test(value)||Number(value)<=0||Number(value)>max))
                throw Error(label+' must be positive, at most '+max+' and have up to two decimal places.');
        }
        if(get('bp')&&!/^[1-9]\d{0,2}\/[1-9]\d{0,2}$/.test(get('bp')))throw Error('Enter blood pressure as systolic/diastolic.');
        const measurements={temperature_c:get('temp'),height_cm:get('height'),weight_kg:get('weight'),blood_pressure:get('bp')};
        if(Object.values(measurements).includes('')&&!get('missing'))throw Error('Explain any missing readings before sending.');
        if(!document.getElementById('bhw-reviewed').checked)throw Error('Review the referral and check the confirmation box.');
        return {measurements:{...measurements,unavailable:get('missing')},reviewed:true};
    }
    const staffLabel=(id,name)=>[id,name].filter(Boolean).join(' · ');
    function stateLabel(row) {
        return row.state==='arrived' && row.assessed_at ? 'Awaiting outcome' : labels[row.state];
    }
    function mountQueue(root,{role,firstPage=1,filters=()=>({}),emptyMessage=()=>'No records on this page.',patientHistory=false,visitDialog=null}) {
        const mho=role==='mho',base=mho?'/api/mho/referrals':'/api/bhw/intakes';
        const find=selector=>root.querySelector(selector);
        const status=find('[data-referral-status]');
        const list=find('[data-referral-list]');
        const pages=find('[data-referral-pages]');
        const pageSize=find('[data-referral-page-size]');
        const pager=pageSize?.closest('.bhw-referral-pager');
        const range=find('[data-referral-range]');
        const visitError=visitDialog?.querySelector('[data-visit-error]');
        let page=firstPage,revision=0,assignmentStaff=[],mhoPageSize;
        function action(parent,label,run,errorStatus=status) {
            const button=add(parent,'button',label,buttonStyle);
            button.type='button';
            button.onclick=async()=>{
                button.disabled=true;
                try { await run(); }
                catch (error) { errorStatus.textContent=error.message; }
                finally { button.disabled=false; }
            };
            return button;
        }
        async function save(row,action,extra={}) {
            await request(base+'/'+row.id,'PUT',{action,...extra});
            window.dispatchEvent(new CustomEvent('health-intel:referrals-changed',{detail:root}));
        }
        async function handover(row) {
            const initial=!row.assigned_mho;
            const result=await Swal.fire({
                titleText:initial?'Assign referral':'Hand over referral',customClass:{popup:'hi-dialog hi-referral-handover'},
                html:`<div class="hi-referral-handover-fields">
                    <div class="hi-referral-assignment">
                        <span class="hi-referral-assignment-label">Current assignee</span>
                        <strong data-current-assignee></strong>
                    </div>
                    <div><label for="referral-assignee">New assignee</label><select id="referral-assignee"></select></div>
                    <div><label for="referral-handover-reason">Reason for assignment or transfer</label>
                        <textarea id="referral-handover-reason" maxlength="500" rows="3"></textarea>
                    </div>
                </div>`,
                showCancelButton:true,confirmButtonText:initial?'Assign':'Hand over',confirmButtonColor:'#047857',
                showLoaderOnConfirm:true,focusConfirm:false,allowOutsideClick:()=>!Swal.isLoading(),
                allowEscapeKey:()=>!Swal.isLoading(),
                didOpen:popup=>{
                    popup.querySelector('[data-current-assignee]').textContent=staffLabel(row.assigned_mho,row.assigned_mho_name)||'Unassigned';
                    const select=popup.querySelector('#referral-assignee');
                    const placeholder=new Option('Choose MHO staff','',true,true);
                    placeholder.disabled=true;
                    select.add(placeholder);
                    for(const staff of assignmentStaff){
                        if(staff.system_id!==row.assigned_mho)
                            select.add(new Option(staffLabel(staff.system_id,staff.name),staff.system_id));
                    }
                    select.focus();
                },
                preConfirm:async()=>{
                    const assignee=document.getElementById('referral-assignee').value;
                    const reason=document.getElementById('referral-handover-reason').value.trim();
                    if(!assignee||!reason){
                        Swal.showValidationMessage('Choose a staff member and enter a reason.');
                        return false;
                    }
                    try {
                        await save(row,initial?'assign':'handover',{assignee,reason,expected_assignee:row.assigned_mho});
                        return true;
                    }catch(error){Swal.showValidationMessage(error.message);return false;}
                }
            });
            if(result.isConfirmed)await load();
        }
        function note(row,key,title,caption) {
            Swal.fire({
                titleText:title,customClass:{popup:'hi-dialog'},
                html:'<div class="hi-encode"><p id="visit-review"></p><label for="referral-note">'+caption+'</label><textarea id="referral-note" maxlength="500" rows="3"></textarea>'+(key==='request'?measurementsForm:'')+'</div>',
                didOpen:popup=>{
                    if(key==='request'){
                        popup.querySelector('#visit-review').textContent=row.patient_name+' · '+formatDay(row.visit_date)+' · '+row.concern;
                        watchReview(popup);
                    }
                },
                showCancelButton:true,confirmButtonText:'Save',showLoaderOnConfirm:true,
                allowOutsideClick:()=>!Swal.isLoading(),allowEscapeKey:()=>!Swal.isLoading(),
                confirmButtonColor:'#047857',
                preConfirm:async()=>{
                    try {
                        await save(row,key,{note:document.getElementById('referral-note').value,...(key==='request'?readMeasurements():{})});
                        return true;
                    }catch(error){Swal.showValidationMessage(error.message);return false;}
                }
            }).then(result=>{
                if(!result.isConfirmed)return;
                if(visitDialog)HealthIntelModal.close(visitDialog);
                load(patientHistory);
            });
        }
        function showVisit(row,button) {
            const name=row.patient_name?.trim()||'Name not recorded';
            const initials=name.trim().split(/\s+/).map(part=>part[0]);
            visitDialog.querySelector('[data-visit-initials]').textContent=(initials[0]+(initials.length>1?initials.at(-1):'')).toUpperCase();
            visitDialog.querySelector('[data-visit-name]').textContent=name;
            visitDialog.querySelector('[data-visit-meta]').textContent=[ '#INT-'+row.id, formatDay(row.visit_date), row.barangay_name ].filter(Boolean).join(' · ');
            const badge=visitDialog.querySelector('[data-visit-status]');
            badge.textContent=stateLabel(row);
            badge.dataset.state=row.state;
            const details=visitDialog.querySelector('[data-visit-details]');
            details.replaceChildren();
            visitError.textContent='';
            renderDetails(details,row,visitError);
            details.parentElement.scrollTop=0;
            button.focus({preventScroll:true});
            HealthIntelModal.open(visitDialog);
        }
        function render(row) {
            if(visitDialog){
                const button=add(list,'button','','bhw-visit-row');
                button.type='button';
                button.dataset.visitId=String(row.id);
                button.setAttribute('aria-haspopup','dialog');
                button.setAttribute('aria-controls',visitDialog.id);
                const identity=add(button,'span',row.patient_name||'Name not recorded','bhw-visit-row-name');
                add(identity,'small','#INT-'+row.id);
                add(button,'span',formatDay(row.visit_date),'bhw-visit-row-date');
                add(button,'span',stateLabel(row),'hi-referral-badge').dataset.state=row.state;
                add(button,'span','','bhw-visit-row-chevron').setAttribute('aria-hidden','true');
                button.onclick=()=>showVisit(row,button);
                return;
            }
            const card=add(list,'article','','hi-referral-card');
            const header=add(card,'div','','hi-referral-card-header');
            const identity=add(header,'div','');
            add(identity,'h3',patientHistory?formatDay(row.visit_date):row.patient_name);
            add(identity,'p',patientHistory?'#INT-'+row.id:'#INT-'+row.id+' · '+row.barangay_name+' · '+formatDay(row.visit_date),'hi-referral-meta');
            add(header,'span',stateLabel(row),'hi-referral-badge').dataset.state=row.state;
            if(mho&&(row.assigned_mho||row.state==='arrived')){
                const assignment=add(card,'div','','hi-referral-assignment');
                add(assignment,'span','Assigned MHO','hi-referral-assignment-label');
                const identity=add(assignment,'div','','hi-referral-assignment-person');
                add(identity,'strong',row.assigned_mho ? staffLabel(row.assigned_mho,row.assigned_mho_name) : 'Unassigned');
                if(row.assigned_to_me)add(identity,'span','You','hi-referral-assignment-self');
            }
            renderDetails(card,row);
        }
        function renderDetails(card,row,errorStatus=status) {
            const concern=add(card,'div','','hi-referral-concern');
            const reason=mho?add(concern,'div',''):concern;
            add(reason,'strong','Reason for visit');
            add(reason,'p',row.concern);
            if(mho && row.referral_reason){
                const details=add(concern,'div','');
                add(details,'strong','Referral reason');
                add(details,'p',row.referral_reason);
                if(row.destination)add(details,'small',row.destination,'hi-referral-meta');
            }
            if(row.bhw_measurements){
                const m=row.bhw_measurements;
                const reading=(value,unit)=>value==null?'Unavailable':value+' '+unit;
                const box=add(card,'section','',mho?'ref-vitals':'review-readings');
                add(box,'h4','BHW measurements');
                const readings=add(box,'dl','',mho?'':'review-metrics');
                for(const [label,value,unit] of [['Temperature',m.temperature_c,'°C'],['Blood pressure',m.blood_pressure,'mmHg'],['Height',m.height_cm,'cm'],['Weight',m.weight_kg,'kg']]){
                    const item=add(readings,'div','');
                    add(item,'dt',label);
                    add(item,'dd',reading(value,unit));
                }
                if(m.unavailable)add(box,'p','Missing readings · '+m.unavailable,'hi-field-help');
            }
            if(row.state==='requested'){
                const due=Number(row.due_epoch)*1000;
                const deadline=add(card,'p',due?(row.review_overdue?'Review overdue · ':'Review by ')+formatDate(due):'Awaiting review · No deadline recorded','review-deadline');
                deadline.dataset.overdue=String(!!row.review_overdue);
            }
            if(!mho&&row.referral_reason)add(card,'p','Referral · '+row.destination+' · '+row.referral_reason,'hi-field-help');
            if(mho&&row.case_id)add(card,'p','Linked clinical case · #REC-'+row.case_id,'hi-field-help');
            if(row.outcome)add(card,'p',(row.follow_up_due?'Follow-up instructions · ':'Referral outcome · ')+row.outcome,'mt-2');
            if(row.follow_up_due)add(card,'p','Follow-up due · '+formatDay(row.follow_up_due),'hi-field-help');
            if(row.follow_up_result)add(card,'p',(patientHistory?'Follow-up outcome':'Follow-up note')+' · '+row.follow_up_result,'hi-field-help');
            const milestones=[['sent_at','Sent'],['acknowledged_at','Acknowledged'],['arrived_at','Arrived'],['assessed_at','Assessed'],['closed_at','Completed']];
            if(row.request_epoch) {row.requested_at=Number(row.request_epoch)*1000;milestones.unshift(['requested_at','Requested']);}
            const events=milestones.filter(([key])=>row[key]);
            if(events.length){
                const history=add(card,'details','','hi-referral-history');
                add(history,'summary','Referral timeline');
                const timeline=add(history,'ol','','hi-referral-timeline');
                for(const [key,label] of events){
                    const item=add(timeline,'li','');
                    add(item,'strong',label);
                    add(item,'span',formatDate(row[key]));
                }
            }
            const buttons=add(card,'div','','hi-referral-actions');
            function primary(label,run){action(buttons,label,run,errorStatus).classList.add('hi-referral-primary');}
            const transition=(key,label)=>primary(label,async()=>{await save(row,key);await load();});
            if(mho) {
                if(row.state==='requested')transition('issue','Issue referral');
                if(row.state==='sent')transition('acknowledge','Acknowledge receipt');
                if(row.state==='acknowledged')transition('arrive','Mark patient arrived');
                if(row.state==='arrived'&&!row.assigned_mho)primary('Claim referral',async()=>{
                    try {await save(row,'claim');}
                    catch(error){
                        if(error.status===409)await load();
                        throw error;
                    }
                    await load();
                });
                if(row.state==='arrived'&&!row.assigned_mho&&assignmentStaff.length)
                    action(buttons,'Assign to MHO',()=>handover(row));
                if(row.state==='arrived'&&row.assigned_to_me) {
                    if(!row.assessed_at)primary(row.source_case_id?'Record follow-up visit':'Record clinical assessment',()=>{
                        window.dispatchEvent(new CustomEvent('health-intel:assess-referral',{detail:row}));
                    });
                    action(buttons,'Complete referral',()=>note(row,'complete','Complete referral','Assessment outcome or reason no case was recorded'));
                }
                if(row.state==='arrived'&&row.assigned_to_me&&assignmentStaff.some(staff=>staff.system_id!==row.assigned_mho))
                    action(buttons,'Hand over',()=>handover(row));
            } else if(!patientHistory||root.dataset.readOnly!=='true') {
                if(row.state==='saved')primary('Request referral',()=>note(row,'request','Request referral to Murcia MHO / RHU','Reason for referral'));
                if(row.state==='follow_up') {
                    action(buttons,'Record follow-up note',()=>note(row,'follow_up_note','Record follow-up note','Contact attempted or needs review'));
                    primary('Record follow-up outcome',()=>note(row,'follow_up_done','Complete follow-up','Outcome of the assigned follow-up'));
                }
            }
        }
        function summarize(visit, referral) {
            if (!patientHistory) return;
            find('[data-profile-summary]').hidden = !visit;
            if (!visit) return;
            find('[data-profile-latest-visit]').textContent=visit;
            const status=find('[data-profile-referral]');
            status.replaceChildren();
            if (typeof referral==='string') status.textContent=referral;
            else add(status,'span',stateLabel(referral),'hi-referral-badge').dataset.state=referral.state;
        }
        function renderBhwPages(result) {
            const limit=Number(pageSize.value);
            range.textContent=result.total
                ? 'Showing '+((page-1)*limit+1)+'–'+((page-1)*limit+result.data.length)+' of '+result.total+' visits'
                : 'Showing 0 visits';
            pager.hidden=false;
            const total=Math.max(1,result.total_pages);
            const first=Math.max(1,Math.min(page-2,total-4));
            function pageButton(label,target,disabled=false) {
                const button=add(pages,'button',label);
                button.type='button';
                button.disabled=disabled;
                button.dataset.referralPage=target;
                return button;
            }
            pageButton('Previous',page-1,page===1);
            for(let number=first;number<=Math.min(total,first+4);number++){
                const button=pageButton(number,number);
                button.setAttribute('aria-label','Page '+number);
                if(number===page)button.setAttribute('aria-current','page');
            }
            pageButton('Next',page+1,page===total);
        }
        async function load(reset=false,targetPage=reset?1:page,targetSize=mhoPageSize) {
            if(reset){page=1;list.replaceChildren();pages.replaceChildren();}
            const current=++revision;
            const query=new URLSearchParams({page:targetPage,...filters()});
            if(mho)query.set('page_size',targetSize??mhoDefaultPageSize);
            if(pageSize)query.set('page_size',pageSize.value);
            status.textContent=patientHistory?'Loading visits…':'Loading…';
            if(targetPage===1)summarize();
            list.setAttribute('aria-busy','true');
            try {
                const result=await request(base+'?'+query);
                if(!root.isConnected||revision!==current)return;
                if(!result.data.length&&targetPage>1)
                    return load(false,Math.max(1,Math.min(targetPage-1,result.total_pages ?? targetPage-1)),targetSize);
                const focusedVisit=visitDialog ? document.activeElement?.closest('.bhw-visit-row')?.dataset.visitId : null;
                const restoreSizeFocus=mho && document.activeElement===pages.querySelector('[data-mho-page-size]');
                page=targetPage;
                list.replaceChildren();pages.replaceChildren();
                status.textContent=result.data.length?'':emptyMessage();
                if(targetPage===1)summarize(result.data.length?formatDay(result.data[0].visit_date):null,result.current_referral || 'No referral recorded');
                assignmentStaff=result.assignment_staff || [];
                result.data.forEach(render);
                if(focusedVisit)(list.querySelector('button[data-visit-id="'+focusedVisit+'"]')||refresh).focus({preventScroll:true});
                if(mho){
                    mhoPageSize=targetSize??mhoDefaultPageSize;
                    const total=Number(result.total);
                    const offset=(page-1)*mhoPageSize;
                    const range=Number.isSafeInteger(total) ? {
                        first:result.data.length ? offset+1 : 0, last:offset+result.data.length, total
                    } : undefined;
                    renderMhoPages(pages,page,Math.max(page,result.total_pages),'Referral pages',mhoPageSize,range);
                    if(restoreSizeFocus)pages.querySelector('[data-mho-page-size]')?.focus({preventScroll:true});
                } else if(pageSize) {
                    renderBhwPages(result);
                } else {
                    if(page>1)action(pages,'Previous',()=>load(false,page-1)).setAttribute('aria-label','Previous page');
                    if(result.has_more)action(pages,'Next',()=>load(false,page+1)).setAttribute('aria-label','Next page');
                }
                return result.data.length;
            }catch(error){
                if(revision===current){
                    status.textContent=patientHistory?'Visit history could not be loaded. Use Refresh to try again.':error.message;
                    if(mho){
                        const control=pages.querySelector('[data-mho-page-size]');
                        if(control)control.value=String(mhoPageSize??mhoDefaultPageSize);
                    }
                    if(targetPage===1)summarize();
                }
            }finally{
                if(revision===current)list.setAttribute('aria-busy','false');
            }
        }
        pageSize?.addEventListener('change',()=>load(true));
        if(pageSize)pages.addEventListener('click',async event=>{
            const button=event.target.closest('[data-referral-page]');
            if(!button||button.disabled||button.getAttribute('aria-current')==='page'||list.getAttribute('aria-busy')==='true')return;
            if(await load(false,Number(button.dataset.referralPage))){
                pages.querySelector('[aria-current="page"]')?.focus({preventScroll:true});
            }
        });
        if(mho)pages.addEventListener('change',event=>{
            if(!event.target.hasAttribute('data-mho-page-size'))return;
            const size=Number(event.target.value);
            if(mhoPageSizes.includes(size))load(false,1,size);
        });
        if(mho)pages.addEventListener('click',async event=>{
            const button=event.target.closest('[data-mho-page]');
            if(!button||button.disabled||button.getAttribute('aria-current')==='page'||list.getAttribute('aria-busy')==='true')return;
            if(await load(false,Number(button.dataset.mhoPage)))list.focus();
        });
        const refresh=action(find('[data-referral-tools]'),'',()=>load(patientHistory));
        refresh.classList.add('hi-referral-icon-action');
        refresh.setAttribute('aria-label',mho?'Refresh referrals':'Refresh visits and referrals');
        refresh.title='Refresh';
        const icon=document.createElement('i');
        icon.setAttribute('data-lucide','refresh-cw');
        icon.setAttribute('aria-hidden','true');
        refresh.append(icon);
        window.lucide?.createIcons();
        return {load};
    }
    function mountPatientHistory(root) {
        return mountQueue(root,{
            role:'bhw',patientHistory:true,filters:()=>({resident_id:root.dataset.residentId}),
            emptyMessage:()=> 'No visits or referrals recorded yet.'
        });
    }
    function open(role, view='incoming') {
        if(role==='bhw'){
            openBhwDashboardView('view-patients');
            return;
        }
        document.querySelector('[data-target="view-referrals"]')?.click();
        document.querySelector(view==='followups'?'[data-referral-view="followups"]':'[data-referral-view="incoming"]')?.click();
    }
    function initializeBhwVisitHistory() {
        const root=document.getElementById('bhw-visit-history');
        if(!root)return;
        const workspace=document.getElementById('view-patients');
        const visitDialog=document.getElementById('bhw-visit-detail-modal');
        visitDialog?.querySelector('[data-visit-close]').addEventListener('click',()=>HealthIntelModal.close(visitDialog));
        const form=document.getElementById('bhw-visit-filters');
        const search=document.getElementById('bhw-visit-search');
        const status=document.getElementById('bhw-visit-status');
        const queue=mountQueue(root,{
            role:'bhw',visitDialog,filters:()=>({q:search.value.trim(),status:status.value}),
            emptyMessage:()=>search.value.trim()||status.value?'No visits match these filters.':'No visits or referrals recorded for your barangay yet.'
        });
        form.addEventListener('submit',event=>{event.preventDefault();queue.load(true);});
        form.addEventListener('reset',()=>queueMicrotask(()=>queue.load(true)));
        status.addEventListener('change',()=>queue.load(true));
        search.addEventListener('search',()=>queue.load(true));
        document.querySelector('[data-target="view-patients"]').addEventListener('click',()=>queue.load(true));
        for(const shortcut of document.querySelectorAll('[data-bhw-followup-shortcut]')) {
            shortcut.addEventListener('click',()=>{
                search.value='';
                status.value=shortcut.dataset.bhwFollowupShortcut;
                openBhwDashboardView('view-patients');
                status.focus();
            });
        }
        window.addEventListener('health-intel:referrals-changed',event=>{
            if(event.detail!==root&&!workspace.classList.contains('hidden'))queue.load(true);
        });
    }
    function notificationBell(navigate){
        const button=document.getElementById('ref-bell');
        const panel=document.getElementById('ref-notices');
        if(!button||!panel)return ()=>{};
        const counter=button.querySelector('span'),list=panel.querySelector('ul');
        const mark=panel.querySelector('[data-mark-read]');
        const titles={requested:'New referral',approved:'Referral approved',assessed:'Assessment recorded',
            followup:'Follow-up requested',assigned:'Assigned to you',soon:'Review due within an hour',overdue:'Review overdue'};
        let feed=[],key='',read=new Set(),expanded=false;
        const token=item=>[item.id,item.kind,item.at_epoch].join('.');
        function restore(){
            try{read=new Set(JSON.parse(localStorage.getItem(key)||'[]'));}catch{read=new Set();}
        }
        function seen(items){
            for(const item of items)read.add(token(item));
            try{localStorage.setItem(key,JSON.stringify([...read].slice(-400)));}catch{/* Session only */}
        }
        function draw(){
            const n=feed.filter(item=>!read.has(token(item))).length;
            counter.hidden=!n;
            counter.textContent=String(n);
            button.setAttribute('aria-label','Referral notifications, '+n+' unread');
            mark.disabled=!n;
            list.replaceChildren();
            if(!feed.length)add(list,'li',key?'No updates in the last 7 days.':'Updates unavailable.','notice-empty');
            for(const item of feed.slice(0,expanded?50:5)){
                const row=add(add(list,'li',''),'button','','notice-item');
                row.type='button';
                row.dataset.unread=String(!read.has(token(item)));
                const title=add(row,'strong',titles[item.kind]);
                if(row.dataset.unread==='true')title.setAttribute('aria-label','Unread · '+titles[item.kind]);
                add(row,'span','#INT-'+item.id+' · '+item.barangay);
                add(row,'small',new Date(item.at_epoch*1000).toLocaleString('en-PH',{
                    timeZone:'Asia/Manila',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'
                })+' PHT');
                row.onclick=()=>{seen([item]);panel.hidePopover();draw();navigate(item.id);};
            }
            more.hidden=feed.length<=5;
            more.textContent=expanded?'Show fewer':'View all updates ('+feed.length+')';
        }
        const more=panel.querySelector('[data-all-notices]');
        more.onclick=()=>{expanded=!expanded;draw();};
        mark.onclick=()=>{seen(feed);draw();button.focus();};
        function position(){
            const rect=button.getBoundingClientRect();
            const width=document.documentElement.clientWidth;
            panel.style.width=Math.min(370,width-20)+'px';
            panel.style.right=Math.max(10,Math.min(width-rect.right,width-380))+'px';
            panel.style.top=(rect.bottom+10)+'px';
        }
        panel.addEventListener('beforetoggle',event=>{
            button.setAttribute('aria-expanded',String(event.newState==='open'));
            if(event.newState==='open'){expanded=false;position();draw();}
        });
        window.addEventListener('resize',position);
        window.addEventListener('storage',event=>{if(event.key===key){restore();draw();}});
        return notices=>{
            const next=notices?'hi.referrals.read.'+notices.account:'';
            const items=notices?.items||[];
            if(next&&next===key&&JSON.stringify(items)===JSON.stringify(feed))return;
            if(key!==next){key=next;restore();}
            feed=items;
            draw();
        };
    }
    function initializeMunicipalReferrals() {
        const section=document.getElementById('view-referrals');
        if(!section)return;
        const barangay=document.getElementById('mho-referral-barangay');
        const procedures={
            incoming:['Incoming referrals','Review the request, issue and acknowledge it. Once the patient arrives, mark arrival and claim or assign the referral. Review deadlines are administrative only.','No incoming referrals for this selection.'],
            followups:['Referral follow-ups','Referrals for existing cases and tasks assigned to BHWs.','No referral follow-ups for this selection.'],
            completed:['Completed referrals','Referrals with a recorded outcome and any required barangay follow-up completed.','No completed referrals for this selection.']
        };
        let view='incoming';
        const statusFilter=document.getElementById('ref-work-status');
        const clear=document.getElementById('ref-clear-focus');
        let focus=null;
        function setFilter(status='',id=null){
            focus=id;
            statusFilter.value=status;
            statusFilter._hiSelect?.refresh();
            clear.hidden=!focus;
            clear.textContent=focus?'Clear #INT-'+id:'';
            document.querySelectorAll('[data-workload]').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.workload===status)));
        }
        function showAll(status='',id=null){
            barangay.value='all';
            barangay._hiSelect?.refresh();
            setFilter(status,id);
            selectView();
        }
        const updateBell=notificationBell(id=>{
            open('mho');
            showAll('',id);
            clear.focus();
        });
        clear.onclick=()=>showAll();
        statusFilter.onchange=()=>{setFilter(statusFilter.value);selectView();};

        const buttons=[...section.querySelectorAll('[data-referral-view]')];
        const queue=mountQueue(document.getElementById('mho-referral-queue'),{
            role:'mho',filters:()=>({...(focus?{focus}:statusFilter.value?{status:statusFilter.value}:{view}),barangay_id:barangay.value}),emptyMessage:()=>focus||statusFilter.value?'No matching referrals.':procedures[view][2]
        });
        const clinical=document.getElementById('mho-followup-panel');
        const heading=document.getElementById('mho-referral-list-title');
        const help=document.getElementById('mho-referral-list-help');
        let choicesLoaded=false,loadingChoices=false;
        async function loadChoices(){
            if(choicesLoaded||loadingChoices)return;
            loadingChoices=true;
            try {
                const result=await request('/api/mho/walk-in-options');
                for(const option of result.data.barangays)barangay.add(new Option(option.name,option.id));
                choicesLoaded=true;
            }catch{ /* The queue is usable across all barangays when choices are temporarily unavailable. */ }
            finally{loadingChoices=false;}
        }
        function selectView(){
            const filtered=!!(focus||statusFilter.value);
            [heading.textContent,help.textContent]=filtered?
                [focus?'Referral #INT-'+focus:statusFilter.selectedOptions[0].textContent,'Across referral lists. Select a tab to return to its queue.']:procedures[view];
            for(const button of buttons)button.setAttribute('aria-pressed',String(!filtered&&button.dataset.referralView===view));
            clinical.hidden=filtered||view!=='followups';
            if(!clinical.hidden)window.dispatchEvent(new Event('health-intel:return-consultations-opened'));
            queue.load(true);
        }
        for(const button of buttons)button.addEventListener('click',()=>{
            const next=button.dataset.referralView;
            if(view===next&&!focus&&!statusFilter.value)return;
            setFilter();
            view=next;
            selectView();
        });
        barangay.addEventListener('change',()=>{if(focus)setFilter();selectView();});
        document.querySelector('[data-target="view-referrals"]').addEventListener('click',()=>{
            setFilter();
            loadChoices();
            refreshSummary();
            selectView();
        });
        const total=document.getElementById('mho-referrals-action-total');
        const summary=document.getElementById('mho-referrals-action-summary');
        const badge=add(document.querySelector('[data-target="view-referrals"]'),'span','','review-nav-count');
        badge.hidden=true;
        const stamp=document.getElementById('mho-counts-updated');
        section.querySelector('#mho-referral-queue [data-referral-tools] .hi-referral-icon-action')?.addEventListener('click',refreshSummary);
        let summaryVersion=0, previousSummary;
        async function refreshSummary(){
            if (!total || !summary) return;
            const current=++summaryVersion;
            try{
                const {counts,notices}=await request('/api/mho/referrals/summary?notices=1');
                if(current!==summaryVersion)return;
                updateBell(notices);
                const labels={to_issue:'Awaiting approval',to_acknowledge:'To acknowledge',to_assess:'To assess',overdue:'Overdue'};
                const pending=notices?.actionable??(counts.to_issue+counts.to_acknowledge);
                badge.hidden=!pending;
                badge.textContent=String(pending);
                badge.title=pending+(notices?' to approve, acknowledge or assess (unassigned or yours)':' to approve or acknowledge');
                badge.setAttribute('aria-label',badge.title);
                total.textContent=String(counts.to_issue+counts.to_acknowledge+counts.to_assess+counts.awaiting_arrival+counts.to_complete);
                stamp.textContent='Updated '+new Date().toLocaleTimeString('en-PH',{timeZone:'Asia/Manila',hour:'numeric',minute:'2-digit'})+' PHT';
                for(const [key,label] of Object.entries(labels)){
                    let item=summary.querySelector('[data-workload="'+key+'"]');
                    if(!item){
                        if(!summary.querySelector('button'))summary.replaceChildren();
                        item=add(summary,'button','','work-chip');
                        item.type='button';
                        item.dataset.workload=key;
                        add(item,'strong','');
                        add(item,'span',label);
                        item.onclick=()=>showAll(statusFilter.value===key?'':key);
                    }
                    item.setAttribute('aria-pressed',String(statusFilter.value===key));
                    item.querySelector('strong').textContent=String(counts[key]);
                    item.dataset.attention=String(key==='overdue'&&counts[key]>0);
                }
                const snapshot=JSON.stringify(counts);
                if(previousSummary && previousSummary!==snapshot && !section.classList.contains('hidden') &&
                    !window.Swal?.isVisible() && !section.contains(document.activeElement))void queue.load();
                previousSummary=snapshot;
            }catch{
                if(current!==summaryVersion)return;
                updateBell(null);total.textContent='—';
                badge.hidden=true;
                if(stamp)stamp.textContent='Update failed';
                summary.textContent='Counts unavailable. Refresh the queue.';
            }
        }
        document.querySelector('[data-target="view-analytics"]')?.addEventListener('click',refreshSummary);
        window.addEventListener('health-intel:referrals-changed',refreshSummary);
        window.addEventListener('health-intel:cases-changed',()=>{
            refreshSummary();
            if(!section.classList.contains('hidden'))queue.load();
        });
        window.addEventListener('focus',refreshSummary);
        setInterval(()=>{if(!document.hidden)refreshSummary();},60000);
        refreshSummary();
    }
    function initializeBhwReferralSummary() {
        const openCount=document.getElementById('bhw-open-referrals');
        if(!openCount)return;
        const followups=document.getElementById('bhw-assigned-followups');
        const status=document.getElementById('bhw-referral-summary-status');
        const badge=add(document.querySelector('[data-target="view-patients"]'),'span','','review-nav-count');
        badge.hidden=true;
        const updateBell=notificationBell(id=>{
            open('bhw');
            document.getElementById('bhw-visit-search').value='INT-'+id;
            const status=document.getElementById('bhw-visit-status');
            status.value='';
            status._hiSelect?.refresh();
            document.getElementById('bhw-visit-filters').requestSubmit();
            document.getElementById('bhw-visit-search').focus();
        });
        const due=document.getElementById('bhw-dashboard-followup-today');
        const past=document.getElementById('bhw-dashboard-followup-past');
        const followupStatus=document.getElementById('bhw-dashboard-followup-status');
        let version=0;
        async function refresh() {
            const current=++version;
            try {
                const {counts,notices}=await request('/api/bhw/intakes/summary?notices=1');
                if(current!==version)return;
                updateBell(notices);
                badge.hidden=!counts.assigned_followups;
                badge.textContent=String(counts.assigned_followups);
                badge.setAttribute('aria-label',counts.assigned_followups+' assigned follow-ups');
                const values=[counts?.open_referrals,counts?.assigned_followups,counts?.due_today,counts?.past_due];
                if(values.some(value=>!Number.isSafeInteger(value)||value<0))throw Error('Referral counts unavailable.');
                [openCount.textContent,followups.textContent,due.textContent,past.textContent]=values.map(value=>value.toLocaleString('en-PH'));
                const updates=[counts.awaiting_review+' awaiting approval',counts.awaiting_arrival+' awaiting arrival',
                    (counts.open_referrals-counts.awaiting_review-counts.awaiting_arrival)+' sent or in assessment'];
                if(counts.overdue)updates.push(counts.overdue+' past review time');
                if(status.textContent!==updates.join(' · '))status.textContent=updates.join(' · ');
                status.hidden=!counts.open_referrals;
                status.dataset.attention=String(counts.overdue>0);
                followupStatus.textContent='';
            } catch {
                if(current!==version)return;
                updateBell(null);badge.hidden=true;
                openCount.textContent=followups.textContent=due.textContent=past.textContent='—';
                status.hidden=false;
                status.textContent='Counts unavailable.';
                followupStatus.textContent='Follow-up counts unavailable.';
            }
        }
        document.querySelector('[data-target="view-dashboard"]')?.addEventListener('click',refresh);
        window.addEventListener('health-intel:referrals-changed',refresh);
        window.addEventListener('focus',refresh);
        setInterval(()=>{if(!document.hidden)refresh();},60000);
        refresh();
    }
    document.addEventListener('DOMContentLoaded',()=>{
        initializeBhwVisitHistory();
        initializeBhwReferralSummary();
        initializeMunicipalReferrals();
    });
    window.HealthIntelReferrals={request,open,mountPatientHistory,measurementsForm,readMeasurements,watchReview};
})();
