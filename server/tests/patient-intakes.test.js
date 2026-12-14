const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mysql = require('mysql2/promise');
const express = require('express');
const { registerDailyReportRoutes } = require('../routes/daily-reports');
const { registerCaseRoutes } = require('../routes/case-routes');
const { migratePatientIntakes } = require('../services/patient-intakes');
const { registerPatientIntakeRoutes } = require('../routes/patient-intake-routes');
const { registerFollowupTracking } = require('../routes/followup-tracking');
const { rules } = require('../middleware/access-control');
const { createMhoPatients } = require('../services/mho-patients');
const { migrateCaseVisits } = require('../services/case-visits');
const { migrateResidentVital } = require('../services/resident-vital');
const { todayInManila } = require('../services/patient-validation');
require('../config/security-config').loadEnvironment();

async function createFixture() {
    const config={host:process.env.DB_HOST||'127.0.0.1',port:Number(process.env.DB_PORT||3306),
        user:process.env.DB_USER||'root',password:process.env.DB_PASSWORD||''};
    const name='health_intel_intake_verify_'+process.pid;
    const root=await mysql.createConnection(config);
    let db,server,created=false;
    const close=async()=>{
        if(server)await new Promise(resolve=>server.close(resolve));
        if(db)await db.end();
        try {
            if(created && /^health_intel_intake_verify_\d+$/.test(name) && name!==process.env.DB_NAME)
                await root.query('DROP DATABASE `'+name+'`');
        }finally{await root.end();}
    };
    try {
        assert.notEqual(name,process.env.DB_NAME);
        await root.query('CREATE DATABASE `'+name+'`');created=true;
        db=mysql.createPool({...config,database:name});
        await db.query('CREATE TABLE barangays (id INT PRIMARY KEY,name VARCHAR(100))');
        await db.query("INSERT INTO barangays VALUES (1,'Synthetic one'),(2,'Synthetic two')");
        await db.query('CREATE TABLE residents (id INT AUTO_INCREMENT PRIMARY KEY,first_name VARCHAR(100),last_name VARCHAR(100),patient_name VARCHAR(255),birthdate DATE,age INT,purok VARCHAR(100),barangay_id INT,suffix VARCHAR(20))');
        await db.query('CREATE TABLE disease_registry (id INT PRIMARY KEY,name VARCHAR(100),status VARCHAR(20),is_archived BOOLEAN)');
        await db.query("INSERT INTO disease_registry VALUES (1,'Synthetic disease','Active',0)");
        await db.query(`CREATE TABLE health_cases (id INT AUTO_INCREMENT PRIMARY KEY,resident_id INT,first_name VARCHAR(100),last_name VARCHAR(100),patient_name VARCHAR(255),birthdate DATE,age INT,purok VARCHAR(100),disease VARCHAR(255),remarks TEXT,status VARCHAR(20),encoded_by VARCHAR(50),barangay_id INT,date_recorded DATE,severity VARCHAR(20),disease_id INT,disease_review_status VARCHAR(30),disease_reported VARCHAR(255),condition_source VARCHAR(500),suffix VARCHAR(20),is_archived BOOLEAN DEFAULT 0,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`);
        await db.query('CREATE TABLE system_audit_logs (id INT AUTO_INCREMENT PRIMARY KEY,timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,user_id VARCHAR(50),role VARCHAR(30),action VARCHAR(100),details TEXT)');
        await db.query('CREATE TABLE users (system_id VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci PRIMARY KEY,first_name VARCHAR(50),last_name VARCHAR(50),role VARCHAR(20),status VARCHAR(20))');
        await db.query("INSERT INTO users VALUES ('QA-mho','First','Clinician','mho','approved'),('QA-mho-other','Second','Clinician','mho','approved'),('QA-suspended','Suspended','Clinician','mho','suspended')");
        await migratePatientIntakes(db);
        await db.query('ALTER TABLE patient_intakes MODIFY assigned_mho VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL');
        await migrateResidentVital(db);
        await migrateCaseVisits(db);
        const app=express();
        app.use(express.json());
        app.use('/api',(req,res,next)=>{
            const role=req.get('X-Test-Role');
            const rule=rules.find(([method,regex])=>req.method===method&&regex.test(req.path));
            if(!rule?.[2].includes(role))return res.status(403).json({error:'Access denied'});
            req.user={role,system_id:role==='bhw'?'BHW-001':'QA-'+role+(req.get('X-Test-Mho')==='other'?'-other':''),barangay_id:req.get('X-Test-Scope')==='other'?2:1};
            next();
        });
        registerCaseRoutes(app,db,{get(){},save(){}});
        registerPatientIntakeRoutes(app,db);
        registerFollowupTracking(app,db);
        registerDailyReportRoutes(app,db);
        server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});
        return {db,base:'http://127.0.0.1:'+server.address().port,own:1,close};
    }catch(error){await close();throw error;}
}

test('BHW intake, MHO assessment and barangay follow-up share a single referral', async () => {
    const f = await createFixture();
    try {
        async function request(role, path, method='GET', body) {
            const response=await fetch(f.base+'/api'+path,{method,headers:{
                'X-Test-Role':role==='other-bhw'?'bhw':role==='other-mho'?'mho':role,
                ...(role==='other-mho'?{'X-Test-Mho':'other'}:{}),
                ...(role==='other-bhw'?{'X-Test-Scope':'other'}:{}),
                ...(body?{'Content-Type':'application/json'}:{})
            },body:body?JSON.stringify(body):undefined});
            return {status:response.status,...await response.json()};
        }
        const summary=async(role='bhw')=>(await request(role,'/bhw/intakes/summary')).counts;
        assert.deepEqual(await summary(),{awaiting_review:0,overdue:0,awaiting_arrival:0,open_referrals:0,assigned_followups:0,due_today:0,past_due:0});
        assert.equal((await request('mho','/bhw/intakes/summary')).status,403);
        const date=todayInManila();
        const activity=async(role='bhw',query='')=>(await request(role,'/bhw/intakes/activity'+query)).days;
        assert.equal((await request('mho','/bhw/intakes/activity')).status,403);
        const empty=await activity();
        assert.equal(empty.length,14);
        assert.equal(empty.at(-1).date,date);
        assert.ok(empty.every(day=>day.visits===0));
        const patient={patient_mode:'new',first_name:'Synthetic Intake',last_name:'Test Profile',birthdate:'1990-06-11',purok:'Purok 1'};
        const input={...patient,request_key:randomUUID(),visit_date:date,concern:'Synthetic visit',request_referral:true,reviewed:true,measurements:{temperature_c:37,height_cm:160,weight_kg:55,blood_pressure:'120/80'},referral_reason:'Assessment requested'};
        const count=async()=>Number((await f.db.query('SELECT COUNT(*) AS total FROM health_cases'))[0][0].total);
        const before=await count();
        assert.equal((await request('bhw','/patients','POST',{...input,severity:'High Risk'})).status,403);
        assert.equal((await request('bhw','/bhw/intakes','POST',{...input,reviewed:false})).status,400);
        assert.equal((await request('bhw','/bhw/intakes','POST',{...input,measurements:{}})).status,400);
        const saved=await request('bhw','/bhw/intakes','POST',input);
        assert.equal(saved.status,201,saved.error);
        assert.equal(saved.state,'requested');
        assert.deepEqual(await summary(),{awaiting_review:1,overdue:0,awaiting_arrival:0,open_referrals:1,assigned_followups:0,due_today:0,past_due:0});
        assert.deepEqual(await summary('other-bhw'),{awaiting_review:0,overdue:0,awaiting_arrival:0,open_referrals:0,assigned_followups:0,due_today:0,past_due:0});
        assert.equal((await request('bhw','/bhw/intakes','POST',input)).id,saved.id);
        const search=async(query,role='bhw')=>(await request(role,'/bhw/intakes?'+query)).data.map(row=>row.id);
        assert.deepEqual(await search('q=Test+Profile&status=open'),[saved.id]);
        assert.deepEqual(await search('q=INT-'+saved.id),[saved.id]);
        assert.deepEqual(await search('q=%25'),[]);
        assert.deepEqual(await search('q=INT-'+saved.id+'&barangay_id=1','other-bhw'),[]);
        assert.equal((await request('bhw','/bhw/intakes?status=invalid')).status,400);
        assert.equal((await request('bhw','/bhw/intakes?q=one&q=two')).status,400);
        const invalidAge=await request('bhw','/bhw/intakes','POST',{...input,birthdate:'1900-01-01',visit_date:'2031-01-01'});
        assert.equal(invalidAge.status,400);
        const reversed=await request('bhw','/bhw/intakes','POST',{...input,visit_date:'1989-12-31'});
        assert.equal(reversed.status,400);assert.match(reversed.error,/on or after the patient/);
        assert.deepEqual((await activity()).at(-1),{date,visits:1});
        assert.deepEqual(await activity('other-bhw','?barangay_id=1'),empty);
        await f.db.execute('UPDATE patient_intakes SET visit_date=DATE_SUB(?, INTERVAL 14 DAY) WHERE id=?',[date,saved.id]);
        assert.deepEqual(await activity(),empty);
        await f.db.execute('UPDATE patient_intakes SET visit_date=? WHERE id=?',[date,saved.id]);
        assert.equal(await count(),before);
        assert.equal((await request('bhw','/mho/referrals')).status,403);
        assert.equal((await request('bhw','/mho/referrals/summary')).status,403);
        assert.equal((await request('mho','/bhw/intakes')).status,403);
        assert.deepEqual((await request('other-bhw','/bhw/intakes')).data,[]);
        assert.equal((await request('other-bhw','/bhw/intakes/'+saved.id,'PUT',{action:'request',note:'Cross-barangay'})).status,404);
        const queue=await request('mho','/mho/referrals?view=incoming&barangay_id=1');
        assert.equal(queue.status,200,queue.error);
        const record=queue.data.find(row=>row.id===saved.id);
        const directory=createMhoPatients(f.db);
        const directorySearch={q:'RES-'+record.resident_id};
        assert.equal((await directory.list(directorySearch)).total,0);
        assert.ok(record);
        assert.equal(record.barangay_id,f.own);
        const profilePath='/bhw/intakes?resident_id='+record.resident_id;
        const profile=await request('bhw',profilePath);
        assert.deepEqual(profile.data.map(row=>row.id),[saved.id]);
        assert.equal(profile.current_referral.state,'requested');
        const other=await request('other-bhw',profilePath);
        assert.deepEqual(other.data,[]);
        assert.equal(other.current_referral,null);
        assert.equal((await request('bhw','/bhw/intakes?resident_id=invalid')).status,400);
        assert.deepEqual((await request('mho','/mho/referrals?view=incoming&barangay_id=2')).data,[]);
        assert.equal((await request('mho','/mho/referrals?view=invalid')).status,400);
        const counts=async()=> (await request('mho','/mho/referrals/summary')).counts;
        assert.deepEqual(await counts(),{overdue:0,awaiting_arrival:0,to_issue:1,to_acknowledge:0,to_assess:0,to_complete:0});
        const pending=(await request('mho','/mho/referrals?view=incoming')).data[0];
        assert.equal(pending.bhw_measurements.height_cm,160);
        assert.ok(pending.due_epoch>pending.request_epoch);
        const notices=async (role='mho')=>{
            const result=await request(role,(role.includes('bhw')?'/bhw/intakes':'/mho/referrals')+'/summary?notices=1');
            assert.equal(result.status,200,result.error);
            return result.notices;
        };
        assert.equal((await notices()).actionable,1);
        assert.equal((await notices()).items[0].kind,'requested');
        assert.deepEqual(Object.keys((await notices()).items[0]).sort(),['at_epoch','barangay','id','kind']);
        assert.equal((await request('mho','/mho/referrals?status=to_issue')).total,1);
        assert.equal((await request('mho','/mho/referrals?status=bad')).status,400);
        assert.equal((await request('mho','/mho/referrals?focus='+saved.id)).data[0].id,saved.id);
        await f.db.query('UPDATE patient_intakes SET review_due=DATE_ADD(NOW(),INTERVAL 30 MINUTE) WHERE id=?',[saved.id]);
        assert.ok((await notices()).items.some(x=>x.kind==='soon'));
        await f.db.query('UPDATE patient_intakes SET review_due=DATE_SUB(NOW(),INTERVAL 1 MINUTE) WHERE id=?',[saved.id]);
        assert.equal((await counts()).overdue,1);
        assert.equal((await notices()).actionable,1);
        assert.ok((await notices()).items.some(x=>x.kind==='overdue'));
        assert.equal((await request('mho','/mho/referrals?status=overdue')).total,1);
        assert.equal((await summary()).overdue,1);
        const receive=action=>request('mho','/mho/referrals/'+saved.id,'PUT',{action});
        assert.equal((await receive('arrive')).status,409);
        const beforeIssue=Date.now();
        assert.equal((await receive('issue')).status,200);
        assert.equal((await notices('bhw')).items[0].kind,'approved');
        assert.deepEqual((await notices('other-bhw')).items,[]);
        for(const [role,path] of [['bhw',profilePath],['mho','/mho/referrals?view=incoming']]) {
            const row=(await request(role,path)).data.find(item=>item.id===saved.id);
            assert.match(row.sent_at,/Z$/);
            assert.ok(Date.parse(row.sent_at)>=beforeIssue-1000 && Date.parse(row.sent_at)<=Date.now(),row.sent_at);
            assert.equal(row.acknowledged_at,null);
        }
        assert.equal((await counts()).to_acknowledge,1);
        assert.equal((await receive('acknowledge')).status,200);
        assert.equal((await directory.list(directorySearch)).total,0);
        assert.deepEqual(await counts(),{overdue:0,awaiting_arrival:1,to_issue:0,to_acknowledge:0,to_assess:0,to_complete:0});
        assert.equal((await receive('arrive')).status,200);
        assert.equal((await counts()).to_assess,1);
        const assessment={...patient,patient_mode:'existing',resident_id:record.resident_id,barangay_id:f.own,
            intake_id:saved.id,date_recorded:date,disease:'Synthetic disease',
            visit:{transaction_mode:'Referral',nature_of_visit:'New consultation/case',referral_reason:input.referral_reason,
                consultation_time:'10:00',blood_pressure:'120/80',temperature_c:'36.5',height_cm:'160',weight_kg:'55'}};
        const assignmentUrl='/mho/referrals/'+saved.id;
        const claim=role=>request(role,assignmentUrl,'PUT',{action:'claim'});
        assert.equal((await request('mho','/mho/walk-in-cases','POST',assessment)).status,409,'claim required');
        assert.equal((await request('bhw','/bhw/intakes/'+saved.id,'PUT',{action:'claim'})).status,403);
        const claims=await Promise.all([claim('mho'),claim('other-mho')]);
        assert.deepEqual(claims.map(result=>result.status).sort(),[200,409]);
        const claimOwner=claims[0].status===200?'mho':'other-mho';
        const assignmentQueue=await request(claimOwner,'/mho/referrals?view=incoming');
        const assigned=assignmentQueue.data.find(item=>item.id===saved.id);
        assert.ok(assigned.assigned_mho_name.endsWith('Clinician'));
        assert.equal(assignmentQueue.assignment_staff.length,2);
        const secondHandler=claimOwner==='mho'?'other-mho':'mho';
        assert.equal((await request(secondHandler,'/mho/walk-in-cases','POST',assessment)).status,409,'only owner can assess');
        const handover=(actor,assignee,expected_assignee)=>request(actor,assignmentUrl,'PUT',
            {action:'handover',assignee,expected_assignee,reason:'Synthetic shift handover'});
        assert.equal((await handover(claimOwner,'QA-suspended',assigned.assigned_mho)).status,400);
        const next=claimOwner==='mho'?'QA-mho-other':'QA-mho';
        const otherQueue=await request(secondHandler,'/mho/referrals?view=incoming');
        assert.equal(otherQueue.assignment_staff,undefined,'only the owner receives handover choices');
        assert.equal((await handover(secondHandler,next,assigned.assigned_mho)).status,409,'non-owner cannot transfer');
        assert.equal((await handover(claimOwner,next,assigned.assigned_mho)).status,200);
        assert.equal((await handover(secondHandler,assigned.assigned_mho,assigned.assigned_mho)).status,409,'stale handover blocked');
        assert.equal((await request(claimOwner,'/mho/walk-in-cases','POST',assessment)).status,409,'former owner cannot save');
        const finalOwner=secondHandler;
        assert.equal((await notices(finalOwner)).items[0].kind,'assigned');
        assert.equal((await notices(claimOwner)).actionable,0);
        assert.equal((await notices(finalOwner)).actionable,1);
        const assessed=await request(finalOwner,'/mho/walk-in-cases','POST',assessment);
        const [assignmentAudit]=await f.db.execute("SELECT action FROM system_audit_logs WHERE action IN ('Referral Claimed','Referral Handed Over') ORDER BY id");
        assert.deepEqual(assignmentAudit.map(event=>event.action),['Referral Claimed','Referral Handed Over']);
        assert.equal(assessed.status,201,assessed.error);
        const firstDirectoryEntry=(await directory.list({page_size:'5'})).data[0];
        assert.equal(firstDirectoryEntry.id,record.resident_id);
        assert.equal(firstDirectoryEntry.case_count,1);
        assert.equal((await request('mho','/mho/walk-in-cases','POST',assessment)).status,409);
        assert.equal(await count(),before+1);
        assert.equal((await counts()).to_complete,1);
        assert.ok((await notices('bhw')).items.some(x=>x.kind==='assessed'));
        // A walk-in can schedule a return without creating a referral or barangay task.
        const {intake_id, ...walkIn}=assessment;
        const scheduled=await request('mho','/mho/walk-in-cases','POST',{
            ...walkIn,patient_mode:'new',resident_id:undefined,first_name:'Synthetic Walk-in',
            last_name:'Return Test',birthdate:'1991-06-11',
            visit:{...walkIn.visit,transaction_mode:'Walk-in',next_followup_date:date}
        });
        assert.equal(scheduled.status,201,scheduled.error);
        for (const saved of [assessed, scheduled]) {
            const [[stored]] = await f.db.execute(
                'SELECT h.severity AS case_severity, v.severity AS visit_severity FROM health_cases h JOIN case_visits v ON v.case_id=h.id WHERE h.id=? AND v.id=?',
                [saved.id, saved.visit_id]
            );
            assert.deepEqual(stored, {case_severity:null, visit_severity:null});
        }
        const clinic=await request('mho','/mho/followups?bucket=today');
        assert.equal(clinic.data[0].case_id,scheduled.id);
        assert.deepEqual((await request('mho','/mho/referrals?view=followups')).data,[]);
        const follow=await request(finalOwner,'/mho/referrals/'+saved.id,'PUT',{action:'follow_up',note:'Synthetic follow-up',due_date:date});
        assert.equal(follow.status,200,follow.error);
        assert.deepEqual(await summary(),{awaiting_review:0,overdue:0,awaiting_arrival:0,open_referrals:0,assigned_followups:1,due_today:1,past_due:0});
        assert.ok((await notices('bhw')).items.some(x=>x.kind==='followup'));
        assert.deepEqual((await request('mho','/mho/referrals?view=incoming')).data,[]);
        assert.equal((await request('mho','/mho/referrals?view=followups')).data[0].id,saved.id);
        assert.deepEqual(await search('status=today'),[saved.id]);
        assert.deepEqual(await search('status=past'),[]);
        await f.db.execute('UPDATE patient_intakes SET follow_up_due=DATE_SUB(?,INTERVAL 1 DAY) WHERE id=?',[date,saved.id]);
        assert.deepEqual(await summary(),{awaiting_review:0,overdue:0,awaiting_arrival:0,open_referrals:0,assigned_followups:1,due_today:0,past_due:1});
        assert.deepEqual(await search('status=past'),[saved.id]);
        assert.deepEqual(await search('status=past','other-bhw'),[]);
        const close=await request('bhw','/bhw/intakes/'+saved.id,'PUT',{action:'follow_up_done',note:'Synthetic follow-up complete'});
        assert.equal(close.status,200,close.error);
        assert.deepEqual(await summary(),{awaiting_review:0,overdue:0,awaiting_arrival:0,open_referrals:0,assigned_followups:0,due_today:0,past_due:0});
        const completed=(await request('bhw','/bhw/intakes')).data.find(row=>row.id===saved.id);
        assert.equal(completed.state,'closed');
        assert.equal(completed.case_id,assessed.id);
        const closedProfile=await request('bhw',profilePath);
        assert.equal(closedProfile.current_referral.state,'closed');
        assert.equal(closedProfile.data[0].follow_up_result,'Synthetic follow-up complete');
        const laterVisit=await request('bhw','/bhw/intakes','POST',{
            ...input,patient_mode:'existing',resident_id:record.resident_id,request_key:randomUUID(),request_referral:false
        });
        assert.equal(laterVisit.status,201,laterVisit.error);
        const differentPatient=await request('bhw','/bhw/intakes','POST',{
            ...input,first_name:'Another Synthetic',birthdate:'1996-01-15',request_key:randomUUID()
        });
        assert.equal(differentPatient.status,201,differentPatient.error);
        const latestProfile=await request('bhw',profilePath);
        assert.deepEqual(latestProfile.data.map(row=>row.id),[laterVisit.id,saved.id]);
        assert.equal(latestProfile.current_referral.state,'closed');
        assert.deepEqual((await request('mho','/mho/referrals?view=followups')).data,[]);
        assert.equal((await request('mho','/mho/referrals?view=completed')).data[0].id,saved.id);
        const linkedFollowup=await request('bhw','/bhw/intakes','POST',{
            ...input,patient_mode:'existing',resident_id:record.resident_id,request_key:randomUUID(),
            source_case_id:assessed.id,referral_reason:'Original BHW follow-up reason'
        });
        assert.equal(linkedFollowup.status,201,linkedFollowup.error);
        const followupReferral=async view=>(await request('mho','/mho/referrals?view='+view)).data.some(row=>row.id===linkedFollowup.id);
        assert.equal(await followupReferral('incoming'),false);
        assert.equal(await followupReferral('followups'),true);
        const linkedQueue=await request('mho','/mho/referrals?view=followups');
        assert.equal(linkedQueue.data.find(row=>row.id===linkedFollowup.id).referring_bhw_id,'BHW-001');
        for(const action of ['issue','acknowledge','arrive']) {
            const updated=await request('mho','/mho/referrals/'+linkedFollowup.id,'PUT',{action});
            assert.equal(updated.status,200,updated.error);
        }
        const assign=assignee=>request('other-mho','/mho/referrals/'+linkedFollowup.id,'PUT',{action:'assign',assignee,reason:'Coverage'});
        assert.equal((await assign('QA-suspended')).status,400);
        assert.equal((await assign('QA-mho')).status,200);
        assert.equal((await assign('QA-mho-other')).status,409);
        const visitPayload={...assessment,intake_id:linkedFollowup.id,disease:'Synthetic disease',
            visit:{...assessment.visit,consultation_time:'10:25',referred_by:'Altered sender',referral_reason:'Altered reason'}};
        assert.equal((await request('mho','/mho/walk-in-cases','POST',visitPayload)).status,409);
        const followupVisit={...visitPayload.visit,nature_of_visit:'Follow-up visit',case_id:assessed.id};
        const unlinked=await request('mho','/mho/walk-in-cases','POST',{
            ...visitPayload,intake_id:null,visit:followupVisit
        });
        assert.equal(unlinked.status,400,unlinked.error);
        assert.match(unlinked.error,/linked BHW referral/);
        const referralVisit=await request('mho','/mho/walk-in-cases','POST',{
            ...visitPayload,visit:followupVisit
        });
        assert.equal(referralVisit.status,201,referralVisit.error);
        assert.equal(referralVisit.new_case,false);
        assert.equal(referralVisit.id,assessed.id);
        const [[recordedReferral]]=await f.db.execute('SELECT referred_by,referral_reason FROM case_visits WHERE id=?',[referralVisit.visit_id]);
        assert.deepEqual(recordedReferral,{referred_by:'Synthetic one · BHW-001',referral_reason:'Original BHW follow-up reason'});
        await f.db.query(`INSERT INTO patient_intakes (request_key,resident_id,barangay_id,visit_date,concern,recorded_by,state)
            VALUES ?`,[Array.from({length:11},()=>[randomUUID(),record.resident_id,f.own,date,'Synthetic paging','QA-bhw','requested'])]);
        const firstPage=await request('mho','/mho/referrals?view=incoming&page_size=10');
        const nextPage=await request('mho','/mho/referrals?view=incoming&page_size=10&page=2');
        const largePage=await request('mho','/mho/referrals?view=incoming&page_size=50');
        assert.equal(firstPage.data.length,10);
        const smallPage=await request('mho','/mho/referrals?view=incoming&page_size=5');
        const mediumPage=await request('mho','/mho/referrals?view=incoming&page_size=15');
        assert.equal(smallPage.data.length,5);
        assert.equal(smallPage.total_pages,3);
        assert.equal(smallPage.total,mediumPage.data.length);
        assert.equal(mediumPage.total_pages,1);
        assert.equal(firstPage.has_more,true);
        assert.equal(firstPage.total_pages,2);
        assert.equal(nextPage.total_pages,2);
        assert.equal(largePage.total_pages,1);
        assert.equal(nextPage.has_more,false);
        assert.deepEqual([...firstPage.data,...nextPage.data].map(item=>item.id),largePage.data.map(item=>item.id));
        const latest=firstPage.data[0].id;
        for(const action of ['issue','acknowledge']){
            assert.equal((await request('mho','/mho/referrals/'+latest,'PUT',{action})).status,200);
        }
        const acknowledgedPage=await request('mho','/mho/referrals?view=incoming&page_size=10');
        assert.deepEqual(acknowledgedPage.data.map(item=>item.id),firstPage.data.map(item=>item.id));
        assert.equal(acknowledgedPage.data[0].state,'acknowledged');
        assert.equal((await request('mho','/mho/referrals?page_size=1000')).status,400);
        const bhwFirst=await request('bhw','/bhw/intakes?status=open&page_size=5');
        const bhwNext=await request('bhw','/bhw/intakes?status=open&page_size=5&page=2');
        const bhwAll=await request('bhw','/bhw/intakes?status=open&page_size=15');
        assert.equal(bhwFirst.data.length,5);
        assert.equal(bhwFirst.total_pages,3);
        assert.equal(bhwFirst.total,bhwAll.data.length);
        assert.deepEqual([...bhwFirst.data,...bhwNext.data].map(item=>item.id),bhwAll.data.slice(0,10).map(item=>item.id));
        assert.equal((await request('bhw','/bhw/intakes?page_size=1000')).status,400);
        const convert=measurements=>request('bhw','/bhw/intakes/'+laterVisit.id,'PUT',{
            action:'request',note:'Synthetic referral',reviewed:true,measurements
        });
        assert.equal((await convert({temperature_c:'invalid'})).status,400);
        assert.equal((await convert({temperature_c:'37',unavailable:'No equipment'})).status,200);
        const converted=(await request('mho','/mho/referrals?view=incoming&page_size=15')).data.find(item=>item.id===laterVisit.id);
        assert.equal(converted.bhw_measurements.temperature_c,37);
        assert.equal(converted.bhw_measurements.height_cm,null);
        assert.equal(converted.bhw_measurements.unavailable,'No equipment');
        assert.ok(converted.due_epoch>converted.request_epoch);
    } finally { await f.close(); }
});

test('BHW report counts, same-count revisions and Admin PDF use the saved daily snapshot',async()=>{
    const f=await createFixture();
    const date=todayInManila();
    const report='/bhw/reports/daily-submission';
    const admin='/admin/reports/daily-submissions';
    async function request(role,path,body,other=false) {
        const response=await fetch(f.base+'/api'+path,{method:body?'POST':'GET',headers:{
            'X-Test-Role':role,'X-Test-Scope':other?'other':'own','Content-Type':'application/json'
        },body:body?JSON.stringify(body):undefined});
        return [response.status,response.headers.get('content-type')?.includes('application/pdf')
            ? Buffer.from(await response.arrayBuffer()) : await response.json()];
    }
    try {
        const visit={patient_mode:'new',first_name:'Synthetic',last_name:'Report Test',birthdate:'1990-06-11',
            purok:'Purok 1',request_key:randomUUID(),visit_date:date,concern:'Synthetic report fixture'};
        assert.equal((await request('bhw','/bhw/intakes',visit))[0],201);
        const [,zero]=await request('bhw',report+'?date='+date,undefined,true);
        assert.equal(zero.bhw_visit_count,0);
        await f.db.execute("INSERT INTO health_cases(barangay_id,date_recorded,disease,status,severity) VALUES(?,?,'Synthetic condition','Active','Mild')",[f.own,date]);
        const saved=async body=>request('bhw',report,body);
        const [,before]=await request('bhw',report+'?date='+date);
        assert.deepEqual([before.bhw_visit_count,before.consultation_count,before.case_count],[1,0,1]);
        const [status,first]=await saved({date,fingerprint:before.fingerprint});
        assert.equal(status,200,first.error);
        await f.db.execute("UPDATE daily_report_submissions SET submitted_at='2020-01-01 00:00:00' WHERE report_date=?",[date]);
        const [[savedRow]]=await f.db.execute('SELECT report_snapshot FROM daily_report_submissions WHERE report_date=? AND barangay_id=?',[date,f.own]);
        const olderSnapshot=typeof savedRow.report_snapshot==='string'?JSON.parse(savedRow.report_snapshot):savedRow.report_snapshot;
        olderSnapshot.cases[0].severity='Mild';
        const olderFingerprint='a'.repeat(64);
        olderSnapshot.fingerprint=olderFingerprint;
        await f.db.execute('UPDATE daily_report_submissions SET report_snapshot=? WHERE report_date=? AND barangay_id=?',
            [JSON.stringify(olderSnapshot),date,f.own]);
        const [,sameReport]=await request('bhw',report+'?date='+date);
        assert.equal(sameReport.fingerprint,olderFingerprint);
        assert.equal(sameReport.submission.fingerprint,olderFingerprint);
        assert.ok(!Object.hasOwn(sameReport.submission,'snapshot'));
        const [,retry]=await saved({date,fingerprint:olderFingerprint});
        assert.equal(retry.submission.submitted_at,'2020-01-01T00:00:00Z');
        const [,adminBefore]=await request('admin',admin+'?date='+date);
        assert.equal(adminBefore.data.find(row=>row.id===f.own).bhw_visit_count,1);
        const pdfPath=admin+'/pdf?date='+date+'&barangay_id='+f.own;
        const [pdfStatus,pdf]=await request('admin',pdfPath);
        assert.equal(pdfStatus,200);assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
        assert.equal((await request('bhw',pdfPath))[0],403);
        await f.db.execute("UPDATE health_cases SET severity='Monitored' WHERE barangay_id=? AND date_recorded=?",[f.own,date]);
        const [,legacyEdit]=await request('bhw',report+'?date='+date);
        assert.equal(legacyEdit.fingerprint,olderFingerprint);
        await f.db.execute("UPDATE health_cases SET disease='Corrected synthetic condition' WHERE barangay_id=? AND date_recorded=?",[f.own,date]);
        const [,after]=await request('bhw',report+'?date='+date);
        assert.deepEqual([after.bhw_visit_count,after.consultation_count,after.case_count],[1,0,1]);
        assert.notEqual(after.fingerprint,olderFingerprint);
        assert.equal(after.submission.fingerprint,olderFingerprint);
        assert.equal((await saved({date,fingerprint:olderFingerprint}))[0],409);
        const [updatedStatus,updated]=await saved({date,fingerprint:after.fingerprint});
        assert.equal(updatedStatus,200,updated.error);
        assert.equal(updated.submission.first_submitted_at,first.submission.first_submitted_at);
        assert.equal(updated.submission.fingerprint,after.fingerprint);
        const [[row]]=await f.db.execute('SELECT report_snapshot FROM daily_report_submissions WHERE report_date=? AND barangay_id=?',[date,f.own]);
        const snapshot=typeof row.report_snapshot==='string'?JSON.parse(row.report_snapshot):row.report_snapshot;
        assert.equal(snapshot.cases[0].condition_label,'Corrected synthetic condition');
        assert.ok(!Object.hasOwn(snapshot.cases[0],'severity'));
        assert.equal((await request('bhw',report+'/withdraw',{date,submitted_at:updated.submission.submitted_at,fingerprint:before.fingerprint}))[0],409);
        assert.equal((await request('bhw',report+'/withdraw',{date,submitted_at:updated.submission.submitted_at,fingerprint:after.fingerprint}))[0],200);
        assert.equal((await request('admin',pdfPath))[0],404);
        assert.equal((await saved({date,fingerprint:after.fingerprint}))[0],200);
    } finally {await f.close();}
});
