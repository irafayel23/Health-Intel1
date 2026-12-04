const {test}=require('node:test');
const assert=require('node:assert/strict');
const PDFDocument=require('pdfkit');
const express=require('express');
const {todayPeriod,dailyPeriod}=require('../services/report-periods');
const {dailyReportPdf}=require('../services/daily-report');
const {registerDailyReportRoutes}=require('../routes/daily-reports');

test('today follows the Manila day, including midnight, leap days and year boundaries',()=>{
    for(const [instant,start,end] of [
        ['2026-10-13T15:59:59.999Z','2026-10-13','2026-10-14'],
        ['2026-10-13T16:00:00Z','2026-10-14','2026-10-15'],
        ['2026-12-31T16:00:00Z','2027-01-01','2027-01-02'],
        ['2028-02-28T16:00:00Z','2028-02-29','2028-03-01']
    ])assert.deepEqual(todayPeriod(new Date(instant)),{start,end,timeZone:'Asia/Manila'});
});

test('selected daily periods validate calendar dates and reject future dates using the Manila day',()=>{
 const now=new Date('2026-10-17T16:00:00Z');
 assert.deepEqual(dailyPeriod(undefined,now),todayPeriod(now));
 for(const [start,end] of [['2024-02-29','2024-03-01'],['2025-12-31','2026-01-01'],['2026-10-18','2026-10-19']])assert.deepEqual(dailyPeriod(start,now),{start,end,timeZone:'Asia/Manila'});
 for(const value of ['',null,[],{},'2026-10-19','2026-02-29','2024-02-30','2026-1-01','1899-12-31','2026-10-17T00:00:00Z'])assert.throws(()=>dailyPeriod(value,now),error=>error.status===400);
});

test('date controls default to Manila today, reset to Today, validate dates and send the selected day for each role',async()=>{
 const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
 for(const role of ['bhw','mho']){
  const input={value:'',max:'',focus(){},addEventListener(){}},button={disabled:false,setAttribute(){},removeAttribute(){}},events={},notices=[],downloads=[];let reset;
  const sandbox={window:{},document:{addEventListener:(name,fn)=>events[name]=fn,getElementById:id=>id===role+'-report-date'?input:id===role+'-daily-download'?button:null,querySelector:selector=>selector.includes('"'+role+'"')?{addEventListener:(_name,fn)=>reset=fn}:null},Date,URLSearchParams,HealthIntelDate:{todayInManila:()=> '2026-10-18'},HealthIntel:{download:async(...args)=>downloads.push(args)},Swal:{fire:async notice=>notices.push(notice),showLoading(){}}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../assets/js/shared/daily-report-controls.js'),'utf8'),sandbox);
  events.DOMContentLoaded();assert.equal(input.value,'2026-10-18');assert.equal(input.max,'2026-10-18');
  input.value='2026-10-16';await sandbox.window.HealthIntelDailyReports.download(role);assert.match(downloads[0][0],new RegExp('/'+role+'/reports/daily\\?date=2026-10-16'));assert.equal(downloads[0][2],role.toUpperCase()+'_Daily_2026-10-16.pdf');assert.equal(button.disabled,false);
  reset();assert.equal(input.value,'2026-10-18');
  for(const invalid of ['','2026-02-30','2026-10-19']){input.value=invalid;await sandbox.window.HealthIntelDailyReports.download(role);}assert.equal(downloads.length,1);assert.equal(notices.at(-1).title,'Choose a report date');
 }
});

test('daily PDFs paginate both sections, retain every row and label zero activity honestly',async()=>{
    const original=PDFDocument.prototype.text,events=[];
    PDFDocument.prototype.text=function(value,x,y,options){
        if(!this.qaPage){this.qaPage=1;this.on('pageAdded',()=>this.qaPage++);}
        events.push({text:String(value),page:this.qaPage,y:typeof y==='number'?y:this.y,height:this.heightOfString(String(value),options),bottom:this.page.height-this.page.margins.bottom});
        return original.call(this,value,x,y,options);
    };
    try {
        for(const count of [0,45]){
            events.length=0;
            const cases=Array.from({length:count},(_,i)=>({barangay:'Synthetic Barangay',condition_label:`Case fixture ${i+1} - long recorded condition requiring text to wrap in its table column`,status:'Cleared',severity:'High Risk',count:1}));
            const visits=Array.from({length:count},(_,i)=>({barangay:'Synthetic Barangay',condition_label:`Visit fixture ${i+1}`,nature_of_visit:'Follow-up visit',transaction_mode:'Referral',count:2}));
            const pdf=await dailyReportPdf({cases,visits,scopeLabel:'All barangays',caseCount:count,visitCount:count*2},todayPeriod(new Date('2026-10-13T00:00:00Z')),'mho');
            assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
            for(const [label,total] of [['Recorded disease cases',count],['Clinical assessments',count*2]]){
                const index=events.findIndex(event=>event.text===label);
                assert.ok(index>=0);
                assert.equal(events[index+1].text,String(total));
            }
            assert.match(pdf.toString('latin1'),/\/Subtype \/Image/);
            assert.equal(events.filter(e=>e.text.startsWith('Case fixture ')).length,count);
            assert.equal(events.filter(e=>e.text.startsWith('Visit fixture ')).length,count);
            assert.ok(!events.some(e=>e.text==='Severity'||e.text==='High Risk'));
            assert.ok(events.some(e=>e.text==='Arrival method'));
            assert.ok(events.some(e=>e.text.includes('The original case stays on its recorded date.')));
            for(const e of events.filter(e=>/^(Case|Visit) fixture /.test(e.text))){
                assert.ok(e.y+e.height<=e.bottom,'Wrapped rows must remain inside the page margin');
                assert.ok(events.some(header=>header.page===e.page&&header.text==='Recorded condition'));
            }
            for(const page of new Set(events.map(e=>e.page)))assert.ok(events.some(e=>e.page===page&&e.text==='ACADEMIC SAMPLE - NOT FOR OFFICIAL SUBMISSION'));
            if(!count){assert.ok(events.some(e=>e.text.startsWith('No disease cases')));assert.ok(events.some(e=>e.text.startsWith('No clinical assessments')));}
            else assert.ok(new Set(events.map(e=>e.page)).size>2);
        }
        events.length=0;
        const bhw=await dailyReportPdf({cases:[],visits:[],scopeLabel:'Synthetic barangay',caseCount:0,visitCount:0,barangayVisitCount:3},todayPeriod(new Date('2026-10-13T00:00:00Z')),'bhw',{daily:true});
        assert.equal(bhw.subarray(0,5).toString(),'%PDF-');
        assert.equal(events[events.findIndex(event=>event.text==='BHW visits')+1].text,'3');
        assert.ok(events.some(event=>event.text.startsWith('BHW visits are counted separately')));

        events.length=0;
        const legacyCases = ['Mild','Monitored'].map(severity => ({
            barangay:'Synthetic barangay',condition_label:'Legacy fixture condition',status:'Active',age_group:'18-59',severity,count:1
        }));
        await dailyReportPdf({cases:legacyCases,visits:[],scopeLabel:'Synthetic barangay',caseCount:2,visitCount:0,barangayVisitCount:3},
            todayPeriod(new Date('2026-10-13T00:00:00Z')),'bhw',{daily:true});
        assert.equal(events.filter(event=>event.text==='Legacy fixture condition').length,1);
        const conditionIndex=events.findIndex(event=>event.text==='Legacy fixture condition');
        assert.equal(events[conditionIndex+3].text,'2');
        assert.ok(!events.some(event=>['Severity','Mild','Monitored'].includes(event.text)));
    }finally{PDFDocument.prototype.text=original;}
});

test('failed daily reports return an honest error and audit failure without database details',async()=>{
    const app=express(),audits=[];
    app.use((req,_res,next)=>{req.user={system_id:'QA-BHW',role:'bhw',barangay_id:1};next();});
    registerDailyReportRoutes(app,{execute:async(sql,params)=>{
        if(sql.startsWith('INSERT INTO system_audit_logs')){audits.push(params);return [{}];}
        throw Error('Synthetic private database error');
    }});
    const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
    try{
        const response=await fetch(`http://127.0.0.1:${server.address().port}/api/bhw/reports/today`);
        assert.equal(response.status,503);assert.doesNotMatch(JSON.stringify(await response.json()),/private database/);
        assert.equal(audits[0][2],'Report Export Failed');
    }finally{await new Promise(r=>server.close(r));}
});

test('BHW dashboard previews the current Philippine date and reflects report status',async()=>{
    const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
    const controls=new Map(), events={}, calls=[];
    const element=()=>({value:'',dataset:{},classList:{contains:()=>false},addEventListener(){}});
    const ids=['view-dashboard','bhw-report-date','daily-submission-send','daily-submission-status','bhw-dashboard-report-status','bhw-dashboard-report-date'];
    ids.forEach(id=>controls.set(id,element()));
    controls.get('bhw-report-date').value='2026-11-25';
    const date='2026-11-27', current={case_count:2,consultation_count:3,bhw_visit_count:4,fingerprint:'new'},saved={...current,submitted_at:'2026-11-27T04:19:00Z'};
    let submission=null,responseOk=true;
    const sandbox={URLSearchParams,Intl,Date,location:{hash:'#view-dashboard'},
        document:{getElementById:id=>controls.get(id),querySelector:element},
        window:{addEventListener:(name,fn)=>events[name]=fn},
        HealthIntelDate:{todayInManila:()=>date,formatCaseDate:value=>value},
        fetch:async(url)=>{calls.push(url);return {ok:responseOk,json:async()=>({...current,submission})};}
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../assets/js/shared/daily-submissions.js'),'utf8'),sandbox);
    const status=controls.get('bhw-dashboard-report-status');
    for(const [version,expected] of [[null,'Awaiting submission'],[saved,'Submitted'],[{...saved,fingerprint:'old'},'Update ready to submit'],[{...saved,withdrawn_at:saved.submitted_at},'Withdrawn']]){
        submission=version;await events.focus();assert.equal(status.textContent,expected);
    }
    assert.ok(calls.every(url=>url.endsWith('?date='+date)));
    assert.equal(controls.get('bhw-dashboard-report-date').textContent,date);
    assert.equal(controls.get('bhw-report-date').value,'2026-11-25');
    responseOk=false;await events.focus();assert.equal(status.textContent,'Status unavailable');
});
