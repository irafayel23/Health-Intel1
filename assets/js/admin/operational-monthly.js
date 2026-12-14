(() => {
 'use strict';
 const $=id=>document.getElementById(id),api='/api/admin/operational-predictions';let active=false,timer,statusSequence=0,probabilityTimer,reviewedRun,latestCompletedMonth,loadedReportMonth,reportComplete=false,canPrepare=false,preparing=false,reportSequence=0;
 const node=(tag,cls,text)=>{const e=document.createElement(tag);e.className=cls||'';if(text!==undefined)e.textContent=text;return e;};
 let confirmedCount=null,lastRuns=[],pastRunsKey,progressRun,batchReview,detailReport;
 let reportRows=[],reportWriting=false;
 const selectedReports=new Set();
 const fmt=x=>typeof x==='number'&&Number.isFinite(x)?x.toFixed(2):'Unavailable';
 const lowMemory=text=>text?.startsWith('Insufficient available memory');
 const base=()=>window.HealthIntel?.apiOrigin||'http://localhost:3000';
 async function request(route,body){const response=await fetch(base()+api+route,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const value=await response.json().catch(()=>({}));if(!response.ok||!value.success)throw Error(value.error||'The monthly update service could not complete this request.');return value.data;}
 const message=(text,id='monthly-message')=>{const e=$(id);if(e)e.textContent=text;};
 function button(label,action,primary=false){const b=node('button',primary?'admin-monthly-button admin-monthly-primary':'admin-monthly-button',label);b.type='button';b.addEventListener('click',async()=>{b.disabled=true;try{await action();}catch(e){message(e.message);}finally{b.disabled=false;}});return b;}
 async function approval(title,text){if(window.Swal)return (await window.Swal.fire({icon:'warning',title,text,showCancelButton:true,confirmButtonText:'Confirm',focusCancel:true,customClass:{popup:'hi-dialog'}})).isConfirmed;return window.confirm(title+'\n'+text);}

 const eligibleReport=report=>!report.confirmed&&!report.pending;
 const reportState=report=>report.pending?'Pending disease review':report.stale?'Changed · review again':report.confirmed?'Confirmed':'Awaiting confirmation';
 const quantity=(count,word)=>count+' '+word+(count===1?'':'s');

 function renderReportSelection(){
    const eligible=reportRows.filter(eligibleReport).length;
    const all=$('monthly-report-all'),review=$('monthly-report-review'),count=selectedReports.size;
    all.disabled=reportWriting||eligible===0;
    all.checked=eligible>0&&count===eligible;
    all.indeterminate=count>0&&count<eligible;
    review.disabled=reportWriting||count===0;
    review.textContent=count?'Review selected ('+count+')':'Review selected';
    $('monthly-report-actions').hidden=reportComplete;
    message(count?quantity(count,'report')+' selected':eligible?'Select reports you’ve reviewed.':'Resolve pending classifications before confirming.','monthly-report-selection');
 }

 function clearReports(){
    reportSequence++;
    loadedReportMonth='';
    reportComplete=false;
    confirmedCount=null;
    reportRows=[];
    selectedReports.clear();
    renderSteps();
    $('monthly-reports').replaceChildren();
    $('monthly-report-grid').hidden=true;
    $('monthly-report-count').hidden=true;
    $('monthly-load-reports').disabled=reportWriting;
    message('','monthly-report-feedback');
 }

 function openReportDetail(report){
    detailReport={report,month:loadedReportMonth};
    message(report.barangay,'monthly-report-detail-title');
    message(monthLabel(loadedReportMonth),'monthly-report-detail-month');
    $('monthly-report-detail-values').replaceChildren(...[
        ['Eligible cases',report.total],['Pending classifications',report.pending],
        ['Outside prediction categories',report.other],['Status',reportState(report)]
    ].map(([label,value])=>{
        const row=node('div');
        row.append(node('dt','',label),node('dd','',value));
        return row;
    }));
    $('monthly-report-reopen').hidden=!report.confirmed;
    $('monthly-report-reopen').disabled=reportWriting;
    $('monthly-report-detail').showModal();
 }

 function renderReportTable(){
    const host=$('monthly-reports');
    const rows=reportRows.map(report=>{
        const row=node('tr'),checkCell=node('td'),label=node('label','admin-monthly-checkbox');
        if(eligibleReport(report)){
            const checkbox=node('input');
            checkbox.type='checkbox';
            checkbox.checked=selectedReports.has(report.barangay);
            checkbox.setAttribute('aria-label','Select '+report.barangay+' report');
            checkbox.addEventListener('change',()=>{
                if(checkbox.checked)selectedReports.add(report.barangay);
                else selectedReports.delete(report.barangay);
                renderReportSelection();
            });
            label.append(checkbox);
            checkCell.append(label);
        }
        const name=node('th');
        name.scope='row';
        const details=node('button','admin-monthly-report-link',report.barangay);
        details.type='button';
        details.setAttribute('aria-label','View '+report.barangay+' report');
        details.addEventListener('click',()=>openReportDetail(report));
        name.append(details);
        const status=node('td'),badge=node('span','admin-monthly-badge',reportState(report));
        badge.dataset.state=report.pending||report.stale?'attention':report.confirmed?'confirmed':'waiting';
        status.append(badge);
        row.append(checkCell,name,node('td','',report.total),status);
        return row;
    });
    host.replaceChildren(...rows);
    renderReportSelection();
 }

 async function loadReports(){
    refreshReportingCalendar();
    const month=$('monthly-report-month').value;
    if(!month||month<'1900-01'||month>latestCompletedMonth){
        clearReports();
        message('Choose a completed reporting month.','monthly-report-summary');
        return;
    }
    const sequence=++reportSequence;
    const previous=new Map(loadedReportMonth===month?reportRows.filter(r=>selectedReports.has(r.barangay)).map(r=>[r.barangay,r.digest]):[]);
    loadedReportMonth=month;
    reportComplete=false;
    confirmedCount=null;
    renderSteps();
    const summary=$('monthly-report-summary'),load=$('monthly-load-reports'),grid=$('monthly-report-grid'),badge=$('monthly-report-count');
    summary.textContent='Loading barangay reports…';
    load.disabled=true;
    grid.hidden=true;
    badge.hidden=true;
    try{
        const rows=await request('/reports?month='+encodeURIComponent(month));
        if(sequence!==reportSequence)return;
        if(!Array.isArray(rows))throw Error('Unexpected report response.');
        reportRows=rows.slice().sort((a,b)=>Number(a.confirmed)-Number(b.confirmed));
        selectedReports.clear();
        for(const report of reportRows){
            if(eligibleReport(report)&&previous.has(report.barangay)&&previous.get(report.barangay)===report.digest)selectedReports.add(report.barangay);
        }
        confirmedCount=reportRows.filter(r=>r.confirmed&&!r.pending).length;
        reportComplete=confirmedCount===7;
        renderSteps();
        badge.textContent=confirmedCount+' of 7 confirmed';
        badge.dataset.state=reportComplete?'confirmed':'waiting';
        badge.hidden=false;
        const total=reportRows.reduce((sum,report)=>sum+report.total,0);
        const pending=reportRows.reduce((sum,report)=>sum+report.pending,0);
        summary.textContent=quantity(total,'eligible case')+' · '+quantity(pending,'pending classification')+'. '+(reportComplete?'Reporting is complete for this month.':'Review the reports awaiting confirmation.');
        renderReportTable();
        grid.hidden=false;
    }catch(e){
        if(sequence===reportSequence){
            reportRows=[];
            selectedReports.clear();
            $('monthly-reports').replaceChildren();
            summary.textContent='Could not load reports. '+e.message;
        }
    }finally{
        if(sequence===reportSequence)load.disabled=reportWriting;
    }
 }

 function openBatchReview(){
    if(reportWriting||$('monthly-report-grid').hidden)return;
    const reports=reportRows.filter(r=>eligibleReport(r)&&selectedReports.has(r.barangay));
    if(!reports.length)return;
    batchReview={month:loadedReportMonth,reports};
    const cases=reports.reduce((sum,report)=>sum+report.total,0),zeros=reports.filter(report=>report.total===0).length;
    message('Confirm '+quantity(reports.length,'barangay report'),'monthly-report-dialog-title');
    message(monthLabel(batchReview.month)+' · '+quantity(cases,'eligible case')+' · '+quantity(zeros,'zero-case report'),'monthly-report-dialog-summary');
    $('monthly-report-dialog-list').replaceChildren(...reports.map(report=>node('li','',report.barangay+' · '+quantity(report.total,'eligible case'))));
    $('monthly-report-ack').checked=false;
    $('monthly-report-confirm').disabled=true;
    $('monthly-report-dialog').showModal();
 }

 async function saveReportDecision(body,success){
    if(reportWriting||body.month!==loadedReportMonth||body.month!==$('monthly-report-month').value)return;
    reportWriting=true;
    renderReportSelection();
    $('monthly-load-reports').disabled=true;
    message('Saving report review…','monthly-report-feedback');
    try{
        await request('/reports',body);
        if($('monthly-report-month').value===body.month){
            selectedReports.clear();
            message(success,'monthly-report-feedback');
            await loadReports();
        }
    }catch(error){
        if($('monthly-report-month').value===body.month){
            message(error.message,'monthly-report-feedback');
            await loadReports();
        }
    }finally{
        reportWriting=false;
        $('monthly-load-reports').disabled=false;
        renderReportSelection();
    }
 }

 function initializeReportControls(){
    $('monthly-report-all').addEventListener('change',event=>{
        const checked=event.target.checked;
        selectedReports.clear();
        if(checked)for(const report of reportRows)if(eligibleReport(report))selectedReports.add(report.barangay);
        for(const [index,row] of Array.from($('monthly-reports').children).entries()){
            const checkbox=row.querySelector('input');
            if(checkbox)checkbox.checked=selectedReports.has(reportRows[index].barangay);
        }
        renderReportSelection();
    });
    $('monthly-report-review').addEventListener('click',openBatchReview);
    $('monthly-report-cancel').addEventListener('click',()=>$('monthly-report-dialog').close());
    $('monthly-report-ack').addEventListener('change',event=>{$('monthly-report-confirm').disabled=!event.target.checked;});
    $('monthly-report-confirm').addEventListener('click',()=>{
        if(!$('monthly-report-ack').checked||!batchReview)return;
        const {month,reports}=batchReview;
        $('monthly-report-dialog').close();
        $('monthly-load-reports').focus();
        return saveReportDecision({
            month,complete:true,reports:reports.map(({barangay,digest})=>({barangay,digest}))
        },quantity(reports.length,'report')+' confirmed.');
    });
    $('monthly-report-detail-close').addEventListener('click',()=>$('monthly-report-detail').close());
    $('monthly-report-reopen').addEventListener('click',async()=>{
        if(!detailReport||reportWriting)return;
        const {report,month}=detailReport;
        $('monthly-report-detail').close();
        if(!await approval('Reopen this monthly report?',report.barangay+' · '+monthLabel(month)+'. Confirm it again before using this month in training.'))return;
        $('monthly-load-reports').focus();
        return saveReportDecision({month,barangay:report.barangay,complete:false},report.barangay+' report reopened.');
    });
 }
 const mixedMode='dataset_plus_reports';
 const uploadedVersions=new Map();
 let studyDataset;
 const isStudyDataset=id=>Boolean(id)&&id===studyDataset?.id;
 const csvPreviewLabel=id=>isStudyDataset(id)?'Study dataset preview':(uploadedVersions.get(id)?.label||'Dataset '+id.slice(0,8))+' preview';
 const previewMode=()=>$('monthly-mode-preview').checked;
 const hasTrainingSource=()=>!previewMode()||uploadedVersions.has(uploadId());
 const syncStartButton=()=>$('monthly-create').disabled=!canPrepare||preparing||!hasTrainingSource();
 const uploadId=()=>{
    const source=$('monthly-history-source').value;
    return previewMode()&&source.startsWith('upload:')?source.slice(7):undefined;
 };
 let useHistory=false;
 let coverageRevision=0,coverageTimer;
 function reviewCatalog(start,cutoff,enabled){
    const host=$('training-catalog');
    if(!host)return;
    const key=enabled?start+'|'+cutoff:'';
    if(host.dataset.key===key)return;
    host.dataset.key=key;
    const revision=++coverageRevision;
    clearTimeout(coverageTimer);
    host.hidden=!enabled;
    host.replaceChildren();
    if(!enabled)return;
    const title=node('strong','','Additional monitored diseases');
    const info=node('p','','Checking confirmed reports…');
    const choice=node('label',''),include=document.createElement('input');
    include.type='checkbox';include.id='use-catalog-history';include.checked=useHistory;
    include.onchange=()=>{useHistory=include.checked;delete host.dataset.key;reviewCatalog(start,cutoff,true)};
    choice.append(include,node('span','','Include confirmed Disease Catalog history'));
    host.append(title,choice,info);
    coverageTimer=setTimeout(async()=>{
        try{
            const data=await request('/eligibility?'+new URLSearchParams({start,cutoff,history_enabled:useHistory?'1':'0'}));
            if(revision!==coverageRevision)return;
            host.hidden=!data.extra.length;
            info.textContent=data.confirmed+' of '+data.months+' months confirmed across all seven barangays. Select only diseases tracked throughout this period. Months without cases must be verified zeros.';
            for(const item of data.extra){
                const label=node('label',''),check=document.createElement('input');
                check.type='checkbox';check.disabled=!item.eligible;check.value=item.name;
                label.append(check,node('b','',item.name),node('span','',item.covered+'/'+data.months+' months · '),node('span','',item.eligible?'Ready for review':item.observed?'Incomplete reports':'Collecting data'));
                host.append(label);
            }
        }catch{
            if(revision!==coverageRevision)return;
            info.textContent='Coverage unavailable. Only the original study diseases can be included.';
            host.append(button('Retry coverage',()=>{delete host.dataset.key;reviewCatalog(start,cutoff,true);}));
        }
    },350);
 }
 const trainingMode=()=>previewMode()?mixedMode:'operational';
 function setDatasets(versions, studyPreview){
    studyDataset=studyPreview;
    const source=$('monthly-history-source');
    const selected=source.value;
    uploadedVersions.clear();
    for(const option of [...source.options]){
        if(option.value.startsWith('upload:'))option.remove();
    }
    for(const version of versions){
        if(!version?.trainingRange)continue;
        uploadedVersions.set(version.id,version);
        const {start,cutoff}=version.trainingRange;
        const label=version.label.replace(/^Upload /,'Saved CSV ');
        source.add(new Option(label+' · '+monthLabel(start)+' – '+monthLabel(cutoff),'upload:'+version.id));
    }
    source.value=selected.startsWith('upload:')&&!uploadedVersions.has(selected.slice(7))?'':selected;
    updateRange();
 }
 const monthIndex=value=>Number(value.slice(0,4))*12+Number(value.slice(5))-1;
 const shiftMonth=(month,delta)=>{
    const index=monthIndex(month)+delta;
    return Math.floor(index/12)+'-'+String(index%12+1).padStart(2,'0');
 };
 const monthLabel=value=>new Intl.DateTimeFormat('en',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(value+'-01T00:00:00Z'));
 const firstPredictionMonth=cutoff=>shiftMonth(cutoff,trainingMode()!==mixedMode||$('monthly-prediction-start').value==='2'?2:1);
 function resetCutoff(){
    refreshReportingCalendar();
    $('monthly-cutoff').value=uploadedVersions.get(uploadId())?.trainingRange.cutoff||latestCompletedMonth;
    updateRange();
 }
 function useUploadedDataset(id){
    if(!uploadedVersions.has(id))return;
    const source=$('monthly-history-source');
    $('monthly-mode-preview').checked=true;
    source.value='upload:'+id;
    resetCutoff();
    source.focus();
 }
 function updateRange(){
    refreshReportingCalendar();
    const preview=previewMode(), ready=hasTrainingSource();
    $('monthly-official-source').hidden=preview;
    $('monthly-preview-source').hidden=!preview;
    $('monthly-history-source').disabled=!preview;
    $('monthly-schedule').hidden=!ready;
    syncStartButton();
    if(!ready){renderSteps();return;}
    const upload=uploadedVersions.get(uploadId());
    const start=$('monthly-start'),cutoffField=$('monthly-cutoff'),cutoff=cutoffField.value;
    const predictionStart=$('monthly-prediction-start');
    $('monthly-prediction-start-field').hidden=!upload;
    if(!upload)predictionStart.value='1';
    cutoffField.min=upload?shiftMonth(upload.trainingRange.start,44):'1903-09';
    cutoffField.max=upload?upload.trainingRange.cutoff:latestCompletedMonth;
    start.readOnly=Boolean(upload);
    $('monthly-start-field').hidden=Boolean(upload);
    message(upload?csvPreviewLabel(upload.id):'Official forecast · Review before publishing','monthly-target-source');
    renderSteps();
    $('monthly-use-range').hidden=Boolean(upload);
    message(upload?'Each run fits SARIMA again using the selected CSV. Its last month determines the available prediction dates.':'Use at least 45 consecutive months of confirmed reports from all seven barangays (3 years and 9 months).','monthly-history-description');
    if(upload){
        start.value=upload.trainingRange.start;
        start.min=start.max=start.value;
    }
    if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(cutoff)||cutoff>cutoffField.max||cutoff<cutoffField.min){
        $('monthly-use-range').disabled=true;
        reviewCatalog('','',false);
        predictionStart.disabled=true;
        message('—','monthly-forecast-month');
        message('Choose a valid last completed month.','monthly-range-help');
        return;
    }
    $('monthly-use-range').disabled=false;
    predictionStart.disabled=!upload;
    message(monthLabel(shiftMonth(cutoff,1)),'monthly-prediction-next');
    message(monthLabel(shiftMonth(cutoff,2)),'monthly-prediction-later');
    if(!upload){
        start.min=shiftMonth(cutoff,-119);
        if(start.min<'1900-01')start.min='1900-01';
        start.max=shiftMonth(cutoff,-44);
    }
    const count=start.value?monthIndex(cutoff)-monthIndex(start.value)+1:null;
    reviewCatalog(start.value,cutoff,!upload&&count>=45&&count<=120);
    const picked=count===null?'':count<1?'The first month must come before the last month. ':count+' months selected. ';
    const first=firstPredictionMonth(cutoff);
    message('Prediction period · '+monthLabel(first)+' – '+monthLabel(shiftMonth(first,2)),'monthly-forecast-month');
    message(upload?picked+'Training uses all seven barangays and ten disease categories.':
        picked+'A 45-month range ending '+monthLabel(cutoff)+' starts in '+monthLabel(start.max)+'.','monthly-range-help');
 }
 function closeReview(){
    const run=reviewedRun;
    reviewedRun=undefined;
    clearTimeout(probabilityTimer);
    $('monthly-review').replaceChildren();
    ($('monthly-review-run-'+run)||$('monthly-refresh')).focus();
 }
 async function review(run,focus=false){refreshReportingCalendar();clearTimeout(probabilityTimer);reviewedRun=run;const data=await request('/runs/'+run),host=$('monthly-review');if(!host||reviewedRun!==run)return;host.replaceChildren();const mixed=data.mode===mixedMode;const scopeCount=data.scopes?.length||70;
 const heading=node('h3','text-lg font-semibold',mixed?'Dataset-backed forecast preview':'Candidate review');
 heading.tabIndex=-1;
 const titlebar=node('div','admin-monthly-titlebar');
 titlebar.append(heading,button('Close review',closeReview));
 host.append(titlebar);
 if(focus)heading.focus();
 if(data.dataset_id)host.append(node('p','text-sm',csvPreviewLabel(data.dataset_id)));
 else if(mixed)host.append(node('p','text-sm','Historical dataset through September 2026 and confirmed reports from October 2026 onward. The historical dataset includes generated counts. This preview cannot be published as an operational prediction.'));
 else host.append(node('p','text-sm','Training data · Confirmed barangay reports'));
 if(data.worker?.progress?.state){
  const worker=data.worker.progress;
  const completed=Number.isInteger(worker.completed)?' ('+worker.completed+' of '+(worker.total||70)+' combinations)':'';
  host.append(node('p','text-sm','SARIMA progress: '+worker.state.replaceAll('_',' ')+completed+
   (Number.isInteger(worker.fit_calls)?'. Fit calls: '+worker.fit_calls:'.')));
 }
 if(data.worker?.log){
  const logs=node('details','mt-4');
  logs.append(node('summary','admin-monthly-disclosure','Worker log (latest entries)'),node('pre','overflow-auto whitespace-pre-wrap text-sm',data.worker.log));
  host.append(logs);
 }
 if(!data.overall){
  if(isUpdating(data.run)&&active)probabilityTimer=setTimeout(()=>review(run).catch(e=>message(e.message)),5000);
  host.append(node('p','text-sm',`${data.run.status}: ${data.run.error||'The fitting run has not completed.'}`));return;}
 host.append(node('p','text-sm text-slate-800 dark:text-slate-200',`${data.prediction_start||data.context.main_target}: ${data.available}/${scopeCount} accepted SARIMA predictions. ${data.dataset_id?(data.current_data_matches?'Saved CSV verified.':'The saved CSV could not be verified.'):(data.current_data_matches?'Confirmed input records still match.':'Records changed since fitting; reconfirm and prepare a new version.')}`));
 if(mixed&&!data.dataset_id&&data.current_data_matches)host.append(node('p','text-sm','Review the forecasts by disease and barangay below. This dataset-backed preview stays in Model Training. After the forecast month ends, confirm its reports to prepare the following month’s forecast.'));
 const probability=data.probability;
 if(!mixed)host.append(node('p','text-sm text-slate-800 dark:text-slate-200',probability?.status==='prepared'
  ? `COM-Poisson probabilities ${data.run.status==='published'?'published':'prepared'} for ${probability.available}/${Object.keys(probability.by_horizon||{1:true}).length*scopeCount} estimates.`
  : probability?.status==='invalid'?'The COM-Poisson probability file could not be verified. Ask the maintainer to check it.'
  : ['queued','calculating'].includes(probability?.status)?'Preparing COM-Poisson probabilities. You can leave and return to this version.'
  : ['failed','ineligible'].includes(probability?.status)?(probability.reason||'COM-Poisson probabilities are unavailable for these estimates.')+' You can publish verified SARIMA estimates.'
  : 'COM-Poisson probability unavailable.'));
 if(['queued','calculating'].includes(probability?.status)&&active)probabilityTimer=setTimeout(()=>review(run).catch(e=>message(e.message)),5000);
 if(!mixed&&data.run.status==='ready'&&data.current_data_matches&&data.available>0&&data.context.main_target===shiftMonth(latestCompletedMonth,1)&&!['prepared','invalid','queued','calculating'].includes(probability?.status)&&!probability?.sha256){
  host.append(button('Retry COM-Poisson calibration',async()=>{
   if(!await approval('Confirm genuine reporting history','I verified that the selected months contain complete, genuine case reports and exclude test and demonstration records. I confirm the final target-month outcomes are still unknown.'))return;
   message('Calculating COM-Poisson probabilities…');
   await request('/runs/'+run+'/probability',{genuine_history_reviewed:true,outcomes_unknown:true});
   if(reviewedRun===run)await review(run);
   message('');
  }));
 }
 const reasonLabels={
  SARIMA_unavailable:'No accepted SARIMA estimate',insufficient_prior_prediction_pairs:'Insufficient earlier prediction and actual pairs',
  zero_mean_positive_training_outcome:'A training pair had a zero estimate and a positive count',
  optimizer_failed:'Optimizer failed',boundary_optimum:'Fit reached the parameter boundary',
  optimality_failed:'Fit failed optimality checks',numerical_failure:'Numerical failure',distribution_failed:'Distribution unavailable'
 };
 for(const [reason,count] of Object.entries(probability?.reasons||{})){
  host.append(node('p','text-sm',(reasonLabels[reason]||reason)+': '+count+' estimates.'));
 }
 const reviewStart=data.prediction_start||data.context.main_target;
 const steps=Object.entries(data.overall['80_20']).filter(([h])=>!data.prediction_start||Number(h)>=2);
 const scores=node('div','admin-monthly-results');
 const scoreTable=node('table','w-full text-left text-sm');
 const header=scoreTable.createTHead().insertRow();
 for(const text of ['Horizon','Forecast available','Historical scored','Within tolerance','MAE','RMSE','MAPE','Probabilities']){
    const th=node('th','p-3',text);th.scope='col';header.append(th);
 }
 const body=scoreTable.createTBody();
 for(const [h,m] of steps){
    const row=body.insertRow(), available=data.context.availability?.[h] ?? data.available;
    const probabilityCount=data.probability?.by_horizon?.[h] ?? (h==='1'?data.probability?.available:null);
    for(const value of [h+' month'+(h==='1'?'':'s')+' ahead',available+'/'+scopeCount,m.available+'/'+m.attempted,
       fmt(m.within_tolerance_pct)+'%',fmt(m.MAE),fmt(m.RMSE),fmt(m.MAPE_positive_pct)+'%',probabilityCount==null?'Unavailable':probabilityCount+'/'+scopeCount]){
       row.append(node('td','p-3',value));
    }
 }
 scores.append(scoreTable);
 host.append(node('p','text-sm','Model version '+run+' · Dataset '+(data.run.input_hash||data.dataset_id||'Unavailable')+' · Last observed '+monthLabel(data.context.cutoff)),scores);
 const targetMonths=Array.from({length:Math.min(3,steps.length)},(_,i)=>monthLabel(shiftMonth(reviewStart,i)));
 host.append(node('p','text-sm','Forecast window · '+targetMonths.join(' · ')));
 const technical=node('details','mt-4');
 const disclosure=node('summary','admin-monthly-disclosure');
 disclosure.append(node('span','admin-disclosure-show','Show technical details'),node('span','admin-disclosure-hide','Hide technical details'));
 technical.append(disclosure);
 const wrap=node('div','admin-monthly-results'),table=node('table','w-full text-left text-sm');
 wrap.tabIndex=0;wrap.setAttribute('role','region');wrap.setAttribute('aria-label','Results by disease and barangay');
 const hr=table.createTHead().insertRow();
 for(const text of ['Disease / barangay','First target','Within tolerance','MAE / RMSE / MAPE','Configuration'])hr.append(node('th','p-3',text));
 const rows=table.createTBody();
 for(const s of data.scopes){
    const m=s.metrics,row=rows.insertRow();
    for(const value of [s.disease+' / '+s.barangay,fmt(s.prediction),m.within_tolerance_hits+'/'+m.available,
       fmt(m.MAE)+' / '+fmt(m.RMSE)+' / '+fmt(m.MAPE_positive_pct)+'%',s.configuration+' · '+(s.prediction===null?s.reason:s.annual_supported?'Annual screen supported':'Annual evidence weak or uncertain')+(s.params?' · '+Object.entries(s.params).map(([key,value])=>key+' = '+(typeof value==='number'?value.toFixed(4):value)).join(', '):'')])row.append(node('td','p-3',value));
 }
 wrap.append(table);technical.append(wrap);
 for(const [h,m] of Object.entries(data.overall['70_30']||{})){
    technical.append(node('p','text-sm','70/30 · H'+h+' · '+m.available+'/'+m.attempted+' forecasts scored · MAE '+fmt(m.MAE)+' · RMSE '+fmt(m.RMSE)+' · MAPE '+(m.MAPE_positive_pct==null?'Unavailable':fmt(m.MAPE_positive_pct)+'%')));
 }
 host.append(technical);
 if(!mixed){
  const evaluation=node('section','mt-4');
  evaluation.append(node('h4','font-semibold','COM-Poisson outcome scores'));
  const scored=(data.probability_scores||[]).filter(result=>result.probability_scores);
  if(!scored.length)evaluation.append(node('p','text-sm','Brier score, log loss, RPS and interval coverage require confirmed outcomes paired with issued probabilities.'));
  for(const result of scored){
   const m=result.probability_scores;
   const log=m.zero_probability?'Infinite ('+m.zero_probability+' observed counts had zero saved probability)':fmt(m.log_loss);
   evaluation.append(node('p','text-sm',monthLabel(result.target)+' · '+m.count+' scored · Brier (one or more cases) '+fmt(m.brier_positive)+
    ' · Log loss '+log+' · RPS '+fmt(m.rps)+' · 80% interval coverage '+fmt(m.coverage80*100)+'% · 95% interval coverage '+fmt(m.coverage95*100)+'%'));
  }
  host.append(evaluation);
 }

 const target=data.context.main_target;
 const isPublished=data.run.status==='published';
 const targetEnded=target<shiftMonth(latestCompletedMonth,1);
 if(!mixed&&!isPublished&&targetEnded)host.append(node('p','text-sm','The first prediction month has ended. Prepare a version using newer confirmed reports.'));
 if(isPublished&&activePublication===run)host.append(node('p','text-sm','This forecast is active in Admin and MHO Predictive Analytics.'));
 if(!mixed&&activePublication!==run&&data.current_data_matches&&data.available>0&&(isPublished||(!targetEnded&&!['invalid','queued','calculating'].includes(probability?.status)))){
    const counts=data.context.availability||{1:data.available};
    const coverage=[0,1,2].map(offset=>monthLabel(shiftMonth(reviewStart,offset))+' · '+(counts[offset+(data.prediction_start?2:1)]??0)+'/'+scopeCount+' estimates').join(', ');
    host.append(button(isPublished?'Set as active forecast':'Review and publish this version',async()=>{
        const description=coverage+'. This version will become active in Admin and MHO Predictive Analytics. Available COM-Poisson probabilities appear with the estimates.';
        if(!await approval(isPublished?'Switch the active forecast?':'Publish this operational version?',description))return;
        await request('/publish',{run_id:run,acknowledged:true,probability_sha256:probability?.sha256||null});
        message(isPublished?'Active forecast switched.':'Operational version published.');
        window.dispatchEvent?.(new Event('healthintel:predictions-published'));
        await loadStatus();
        if(reviewedRun===run)await review(run);
    },true));
 }
 if(data.run.status==='published')host.append(button('Assess actual outcomes',async()=>{const outcome=await request('/outcomes/'+run);const m=outcome.metrics;message(`${outcome.target} observed outcomes (${outcome.evaluation_type.replaceAll('_',' ')}): ${m.available}/${m.attempted} predictions available; MAE ${fmt(m.MAE)}, RMSE ${fmt(m.RMSE)}, within proposed limit ${m.within_tolerance_hits}/${m.available}.`);}));
 }

 function showPublication(state){
    const published=Boolean(state.publication?.run_id);
    const badge=$('monthly-publication');
    badge.textContent=published?'Operational predictions published':'No operational version published';
    badge.dataset.state=published?'confirmed':'waiting';
 }
 function showWorkerStatus(state,title,description='',diagnostic=''){
    $('monthly-environment').dataset.state=state;
    message(title,'monthly-worker-title');
    message(description,'monthly-worker-message');
    message(diagnostic,'monthly-worker-diagnostic');
    $('monthly-worker-details').hidden=!diagnostic;
    if(!diagnostic)$('monthly-worker-details').open=false;
    $('monthly-check-worker').hidden=state!=='attention'&&state!=='paused';
 }
 const isUpdating=run=>['queued','running'].includes(run.status);
 function renderSteps(){
    const cutoff=$('monthly-cutoff').value,mode=trainingMode();
    const matching=lastRuns.filter(run=>run.cutoff===cutoff&&(run.mode||'operational')===mode&&(run.dataset_id||undefined)===uploadId()&&(run.prediction_start||shiftMonth(cutoff,1))===firstPredictionMonth(cutoff));
    const activeRun=lastRuns.find(isUpdating),updating=Boolean(activeRun);
    const verified=matching.some(run=>['ready','published'].includes(run.status));
    const reportsDone=Boolean(uploadId())||loadedReportMonth===cutoff&&reportComplete;
    const reportsNeedReview=loadedReportMonth===cutoff&&confirmedCount!==null&&!reportsDone;
    const activeStep=updating?'train':reportsNeedReview?'reports':verified?'review':reportsDone?'train':'reports';
    const savedCsv=updating?Boolean(activeRun.dataset_id):Boolean(uploadId());
    const preview=updating?activeRun.mode===mixedMode||savedCsv:mode===mixedMode;
    const reportStatus=savedCsv?'Saved CSV selected':updating?'Confirmed for run':loadedReportMonth===cutoff&&confirmedCount!==null?confirmedCount+' of 7 confirmed':verified?'Confirmed for run':'Awaiting review';
    message(savedCsv?'Use saved CSV':'Confirm reports','monthly-step-source-label');
    message(preview?'Review results':'Review & publish','monthly-step-review-label');
    message(reportStatus,'monthly-step-report-status');
    message(updating?'In progress':verified?'Complete':reportsDone?'Ready to start':'Confirm reports first','monthly-step-training-status');
    message(verified&&!updating?'Results available':'Awaiting results','monthly-step-review-status');
    for(const step of ['reports','train','review']){
        const item=$('monthly-step-'+step);
        item.setAttribute('aria-current',step===activeStep?'step':'false');
        item.dataset.complete=String(step==='reports'?(updating||reportsDone||(!reportsNeedReview&&verified)):step==='train'&&verified&&!updating);
    }
 }
 function trainingFailure(run){
    const reason=run.progress?.message||run.error||'Training ended before results could be verified.';
    return reason.includes('host_memory_pressure')?'Training stopped because available memory was low.':reason;
 }

 function renderTrainingProgress(unavailable=false){
    progressRun=lastRuns.find(isUpdating)||lastRuns[0];
    const run=progressRun,badge=$('monthly-progress-state'),meter=$('monthly-progress-meter'),progress=$('monthly-progress-value');
    const updating=run&&isUpdating(run),ready=run&&['ready','published'].includes(run.status);
    const total=run?.progress?.total||70;
    const count=run?.progress?.completed,hasCount=Number.isInteger(count)&&count>=0&&count<=total;
    const verifying=updating&&(count===total||run.progress?.state==='complete');
    let label='',countText='',note='';
    badge.hidden=!run;
    meter.hidden=!updating;
    $('monthly-progress-review').hidden=!run;
    message(ready?'Review version':'View training details','monthly-progress-review');
    if(!run){
        message(unavailable?'Training status unavailable':'No training run yet','monthly-progress-context');
        note=unavailable?'Use Check again to refresh training status.':'Start training after selecting a source and history range.';
    }else{
        const source=run.dataset_id?csvPreviewLabel(run.dataset_id):run.mode===mixedMode?'Study baseline + confirmed reports · Preview':'Confirmed barangay reports';
        message(monthLabel(run.prediction_start||shiftMonth(run.cutoff,1))+' first prediction month · '+source,'monthly-progress-context');
        badge.dataset.state=ready?'confirmed':updating?'waiting':'failed';
        if(updating){
            label=verifying?'Verifying results':run.status==='queued'?'Queued':hasCount?'Training and testing':'Starting training';
            countText=hasCount?count+' of '+total+' combinations processed':run.status==='queued'?'Waiting for the training worker to start':'Waiting for the first progress update';
            note=verifying?'The server is checking the saved results before review.':hasCount?'Training and historical testing cover the selected diseases across 7 barangays. Progress updates automatically.':'The request was received. The percentage appears when the worker reports its first count.';
            if(hasCount)progress.value=count;
            else progress.removeAttribute('value');
            message(hasCount?Math.round(count*100/total)+'%':'','monthly-progress-percent');
        }else if(ready){
            label='Ready to review';
            note='Saved results passed verification. Open the version to review its predictions and historical test results.';
        }else{
            label='Training stopped';
            note=trainingFailure(run);
        }
    }
    if(unavailable&&run)note='Showing the last reported status. '+(updating?'Checking again automatically.':'Use Check again to refresh.');
    message(label,'monthly-progress-state');
    message(countText,'monthly-progress-count');
    message(note,'monthly-progress-note');
    const announcement=[label,countText,unavailable?'Training status could not be refreshed.':''].filter(Boolean).join('. ');
    if($('monthly-progress-announcement').textContent!==announcement)message(announcement,'monthly-progress-announcement');
 }

 function isHiddenDraft(run){
    if(run.status!=='ready')return false;
    try{return window.localStorage.getItem('hi-hidden-prediction-draft:'+run.id)==='1';}
    catch{return false;}
 }
 function changeDraftVisibility(run,hidden){
    const key='hi-hidden-prediction-draft:'+run.id;
    try{
        if(hidden)window.localStorage.setItem(key,'1');
        else window.localStorage.removeItem(key);
    }catch{throw Error('This browser could not save your draft visibility setting.');}
    if(hidden&&reviewedRun===run.id){
        reviewedRun=undefined;
        clearTimeout(probabilityTimer);
        $('monthly-review').replaceChildren();
    }
    renderVersionLists();
    if(hidden){
        $('monthly-open-archive').focus();
        message('Draft archived on this browser.');
    }else{
        $('monthly-archive-title').focus();
        message('Draft restored.','monthly-archive-message');
    }
 }
 let activePublication;
 function renderVersionLists(){
    const visible=[],hidden=[];
    for(const run of lastRuns){
        if(isUpdating(run)||run.status==='failed')continue;
        const published=activePublication===run.id;
        if(!published&&isHiddenDraft(run))hidden.push(renderRun(run,false,true));
        else visible.push(renderRun(run,published));
    }
    $('monthly-runs').replaceChildren(...(visible.length?visible:[node('p','text-sm',hidden.length?'No versions to review. You can restore a draft from Archived drafts.':'Verified versions appear here after training.')]));
    message('('+hidden.length+')','monthly-archive-count');
    $('monthly-archived-runs').replaceChildren(...(hidden.length?hidden:[node('p','text-sm','No archived drafts yet.')]));
 }
 function renderRun(run,published,hidden=false){
    const line=node('div','admin-monthly-row'),copy=node('div');
    const badge=node('p','admin-monthly-badge',published?'Currently published':run.status==='published'?'Previously published':run.status==='ready'?'Ready to review':'Failed');
    badge.dataset.state=run.status==='failed'?'attention':'confirmed';
    const first=run.prediction_start||shiftMonth(run.cutoff,1);
    const windowLabel=run.status==='published'?'Forecast starting '+monthLabel(first):monthLabel(first)+' – '+monthLabel(shiftMonth(first,2));
    copy.append(node('p','font-semibold',windowLabel),badge);
    copy.append(node('p','admin-monthly-run-context',(run.dataset_id?csvPreviewLabel(run.dataset_id):run.mode===mixedMode?'Study baseline + confirmed reports · Preview':'Confirmed barangay reports')+' · History through '+monthLabel(run.cutoff)+' · '+run.id.slice(0,8)));
    if(run.status==='failed')copy.append(node('p','text-sm',trainingFailure(run)));
    const actions=node('div','admin-monthly-version-actions');
    if(!hidden){
        const openReview=button(run.status==='failed'?'View failure details':'Review version',()=>review(run.id,true));
        openReview.id='monthly-review-run-'+run.id;
        actions.append(openReview);
    }
    if(run.status==='ready'&&!published)actions.append(button(hidden?'Restore draft':'Archive draft',()=>changeDraftVisibility(run,!hidden)));
    line.append(copy,actions);
    return line;
 }
 async function loadStatus(){
    clearTimeout(timer);
    const sequence=++statusSequence;
    const check=$('monthly-check-worker');
    check.disabled=true;
    try{
        const state=await request('/status');
        if(sequence!==statusSequence)return;
        showPublication(state);
        lastRuns=state.runs;
        renderSteps();
        renderTrainingProgress();
        const updating=lastRuns.some(isUpdating);
        canPrepare=state.python_configured===true&&(state.worker_ready===true||state.worker_ready===undefined&&state.worker_platform==='Windows bounded worker')&&!updating;
        syncStartButton();
        if(updating)showWorkerStatus('running','Update in progress','');
        else if(canPrepare)showWorkerStatus('ready','Training worker ready','');
        else if(lowMemory(state.worker_message))showWorkerStatus('paused','Training temporarily unavailable','You can still review saved predictions.');
        else showWorkerStatus('attention','Training unavailable','You can still confirm monthly reports.',state.worker_message||state.worker_platform||'The server did not report a ready training worker.');
        activePublication=state.publication?.run_id;
        renderVersionLists();
        const failed=lastRuns.filter(run=>run.status==='failed');
        $('monthly-past-attempts').hidden=!failed.length;
        message('('+failed.length+')','monthly-past-count');
        const key=JSON.stringify(failed);
        if(key!==pastRunsKey){
            $('monthly-past-runs').replaceChildren(...failed.map(run=>renderRun(run,false)));
            pastRunsKey=key;
        }
        if(active&&updating)timer=setTimeout(loadStatus,10000);
    }catch(e){
        if(sequence!==statusSequence)return;
        renderTrainingProgress(true);
        const updating=lastRuns.some(isUpdating);
        if(active&&updating)timer=setTimeout(loadStatus,10000);
        canPrepare=false;
        $('monthly-create').disabled=true;
        showWorkerStatus('attention','Training status unavailable','Check again to retry.',e.message);
    }finally{if(sequence===statusSequence)check.disabled=false;}
 }
 function setActive(next, loadConfirmation=true){
    if(active===next)return;
    active=next;
    if(active){
        const catalog=$('training-catalog');
        if(catalog){delete catalog.dataset.key;updateRange();}
        if(loadConfirmation&&!uploadId())loadReports().catch(e=>message(e.message));
        if(reviewedRun)review(reviewedRun).catch(e=>message(e.message));
        return loadStatus();
    }
    statusSequence++;
    clearTimeout(probabilityTimer);clearTimeout(timer);
 }

 function openReports(period){
    const picker=$('monthly-report-month'),latest=refreshReportingCalendar();
    const selected=period||picker.value||latest;
    if(picker.value!==selected)clearReports();
    picker.value=selected;
    return loadReports().catch(error=>message(error.message,'monthly-report-summary'));
 }

 function setOperationalCutoff(period){
    if(period>refreshReportingCalendar())return;
    $('monthly-mode-official').checked=true;
    const cutoff=$('monthly-cutoff');
    cutoff.value=period;
    updateRange();
    const start=$('monthly-start');
    start.value=start.max;
    updateRange();
    cutoff.focus();
 }
 function refreshReportingCalendar(){
    const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit'}).formatToParts(new Date());
    const current=parts.find(part=>part.type==='year').value+'-'+parts.find(part=>part.type==='month').value;
    const latest=shiftMonth(current,-1);
    if(latest!==latestCompletedMonth){
        latestCompletedMonth=latest;
        $('monthly-report-month').max=latest;
        message('Latest completed month is '+monthLabel(latest)+'. Reports follow Philippine time.','monthly-report-calendar');
    }
    return latest;
 }
 function initialize(){
    if(!$('monthly-updates'))return;
    refreshReportingCalendar();
    $('monthly-cutoff').min='1903-09';
    $('monthly-report-month').min='1900-01';
    $('monthly-report-month').value=latestCompletedMonth;
    $('monthly-cutoff').value=latestCompletedMonth;
    updateRange();
    for(const id of ['monthly-mode-official','monthly-mode-preview','monthly-history-source']){
        $(id).addEventListener('change',resetCutoff);
    }
    $('monthly-start').addEventListener('input',updateRange);
    $('monthly-cutoff').addEventListener('input',updateRange);
    $('monthly-prediction-start').addEventListener('change',updateRange);
    $('monthly-use-range').addEventListener('click',()=>{$('monthly-start').value=$('monthly-start').max;updateRange();});
    initializeReportControls();
    const refreshReports=()=>{if(loadedReportMonth&&active&&!reportWriting)loadReports();};
    window.addEventListener?.('health-intel:classification-reviewed',refreshReports);
    $('monthly-report-month').addEventListener('change',()=>{clearReports();return loadReports();});
    $('monthly-load-reports').addEventListener('click',loadReports);
    $('monthly-latest-report-month').addEventListener('click',()=>{
        if(!reportWriting)return openReports(refreshReportingCalendar());
    });
    $('monthly-report-month').addEventListener('focus',refreshReportingCalendar);
    $('monthly-report-month').addEventListener('pointerdown',refreshReportingCalendar);
    window.addEventListener?.('focus',refreshReportingCalendar);
    $('monthly-progress-review').addEventListener('click',()=>review(progressRun.id,true).catch(e=>message(e.message,'monthly-progress-note')));
    $('monthly-refresh').addEventListener('click',loadStatus);
    $('monthly-open-archive').addEventListener('click',()=>{
        message('','monthly-archive-message');
        $('monthly-draft-archive').showModal();
    });
    $('monthly-check-worker').addEventListener('click',loadStatus);
    $('monthly-create').addEventListener('click',async()=>{
        if(!canPrepare||preparing||!hasTrainingSource())return;
        refreshReportingCalendar();
        const tell=text=>message(text,'monthly-prepare-message');
        const b=$('monthly-create'),start=$('monthly-start').value,cutoff=$('monthly-cutoff').value,mode=trainingMode(),dataset_id=uploadId();
        if(!start||!cutoff||start>cutoff||cutoff>latestCompletedMonth){tell('Choose a valid range of completed reporting months.');return;}
        if(!dataset_id&&cutoff!==latestCompletedMonth){tell('Use the latest completed reporting month for an operational update.');return;}
        const first=firstPredictionMonth(cutoff);
        const prediction_start=dataset_id&&first!==shiftMonth(cutoff,1)?first:undefined;
        const count=monthIndex(cutoff)-monthIndex(start)+1;
        if(count<45||count>120){tell('Choose 45 to 120 months in a row. Use the 45-month range button for the minimum.');return;}
        if(!useHistory&&!dataset_id&&loadedReportMonth>=start&&loadedReportMonth<=cutoff&&!reportComplete){
            tell('Finish confirming all seven reports for '+loadedReportMonth+' before preparing this update.');
            return;
        }
        preparing=true;
        b.disabled=true;
        tell('');
        try{
            const description=dataset_id?'Fit and test SARIMA from scratch using the selected CSV. Review this preview in Training Results.':'Confirm that these reports are complete and genuine, exclude demonstration data, and that final outcomes for the current month are still unknown. SARIMA and eligible COM-Poisson calibration will run before your publication review.';
            const catalog=$('training-catalog');
            const selected=()=>dataset_id||!catalog?.querySelectorAll||catalog.dataset.key!==start+'|'+cutoff?[]:
                [...catalog.querySelectorAll('input:checked:not(:disabled)')].filter(input=>input.id!=='use-catalog-history').map(input=>input.value);
            const catalog_diseases=selected();
            const history_enabled=!dataset_id&&useHistory;
            const review=catalog_diseases.length?' I confirm continuous reporting, including verified zero counts, for '+catalog_diseases.join(', ')+' across all seven barangays.':'';
            if(!await approval('Prepare a new SARIMA update?',description+review))return;
            if(JSON.stringify(selected())!==JSON.stringify(catalog_diseases))return;
            if(!hasTrainingSource()||start!==$('monthly-start').value||cutoff!==$('monthly-cutoff').value||mode!==trainingMode()||dataset_id!==uploadId()||first!==firstPredictionMonth(cutoff))return;
            const run=await request('/runs',{start,cutoff,mode,...(history_enabled?{history_enabled}:{}),...(catalog_diseases.length?{catalog_diseases,coverage_reviewed:true}:{}),...(dataset_id?{dataset_id}:{}),...(prediction_start?{prediction_start}:{}),...(!dataset_id?{genuine_history_reviewed:true}:{})});
            if(run.id&&run.cutoff){
                lastRuns=[{...run,mode,dataset_id,prediction_start},...lastRuns.filter(previous=>previous.id!==run.id)];
                renderSteps();
                renderTrainingProgress();
            }
            message(!dataset_id&&['ready','published'].includes(run.status)?'A verified version already exists for this input.':'');
            window.HealthIntelAdminAnalytics?.openTab('results');
            $('monthly-progress-title').focus();
            await loadStatus();
        }catch(e){
            if(lowMemory(e.message)){
                tell('Training is temporarily unavailable. You can still review saved predictions.');
                await loadStatus();
            }else tell(e.message);
        }finally{preparing=false;syncStartButton();}
    });
    window.HealthIntelMonthlyUpdates={setActive,setDatasets,openReports,useUploadedDataset,setOperationalCutoff};
 }

 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',initialize);else initialize();
})();
