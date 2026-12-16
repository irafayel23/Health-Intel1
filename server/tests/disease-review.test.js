const {test,before,after}=require('node:test');
const assert=require('node:assert/strict'),crypto=require('crypto');
const mysql=require('mysql2/promise'),bcrypt=require('bcrypt'),jwt=require('jsonwebtoken');
const {sessionVersion}=require('../config/security-config');
const {migrateDiseaseReview,PENDING_DISEASE}=require('../services/disease-review');
const source={host:process.env.DB_HOST||'127.0.0.1',port:Number(process.env.DB_PORT||3306),user:process.env.DB_USER||'root',password:process.env.DB_PASSWORD||'',database:process.env.DB_NAME||'health_intel'};
const name='health_intel_disease_verify_'+process.pid,secret=crypto.randomBytes(32).toString('hex'),tokens={};
let root,db,appDb,server,base,own,other,diseaseId;
before(async()=>{
    root=await mysql.createConnection(source);
    await root.query('CREATE DATABASE `'+name+'` CHARACTER SET utf8mb4');
    await root.query('USE `'+name+'`');await root.query('SET FOREIGN_KEY_CHECKS=0');
    const [tables]=await root.query('SHOW TABLES FROM `'+source.database+'`');
    for(const table of tables){const t=Object.values(table)[0];const [[ddl]]=await root.query('SHOW CREATE TABLE `'+source.database+'`.`'+t+'`');await root.query(ddl['Create Table']);}
    await root.query('SET FOREIGN_KEY_CHECKS=1');db=mysql.createPool({...source,database:name});
    await migrateDiseaseReview(db);await migrateDiseaseReview(db);
    const [b]=await db.execute("INSERT INTO barangays(name,latitude,longitude) VALUES('Review Fixture A',10,123),('Review Fixture B',11,123)");own=b.insertId;other=own+1;
    const hash=await bcrypt.hash('Disposable-review-2026',10);
    for(const role of ['bhw','mho','admin','superadmin']){const id='REVIEW-'+role.toUpperCase();await db.execute("INSERT INTO users(system_id,first_name,last_name,role,barangay_id,password_hash,status) VALUES(?,'Disposable','Review',?,?,?,'approved')",[id,role,role==='bhw'?own:null,hash]);tokens[role]=jwt.sign({system_id:id,password_version:sessionVersion(hash,secret)},secret,{expiresIn:'1h'});}
    const [d]=await db.execute("INSERT INTO disease_registry(name,status,is_archived) VALUES('Review Known Disease','Active',0),('Review Archived Disease','Archived',1)");diseaseId=d.insertId;
    process.env.DB_NAME=name;process.env.DB_HOST=source.host;process.env.JWT_SECRET=secret;require('nodemailer').createTransport=()=>({sendMail:async()=>({})});
    const app=require('../server');appDb=app.db;server=app.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{if(server)await new Promise(r=>server.close(r));if(appDb)await appDb.end();if(db)await db.end();if(root){try{assert.match(name,/^health_intel_disease_verify_\d+$/);assert.notEqual(name,source.database);await root.query('DROP DATABASE `'+name+'`');}finally{await root.end();}}});
async function request(route,role='mho',body,method){const response=await fetch(base+'/api'+route,{method:method||(body?'PUT':'GET'),headers:{Authorization:'Bearer '+tokens[role],...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:response.status,result:await response.json()};}
const bands={moderate:4,high:12,effective:require('../services/monthly-data').currentMonth(),source:'Test fixture'};
const patient=(last='One')=>require('./helpers/consultation-fixture').withConsultation({first_name:'Disposable',last_name:last,birthdate:'2000-01-01',date_recorded:'2025-09-01',purok:'Fixture Zone',severity:'Mild',condition_not_listed:true,reported_condition:'Unlisted fixture condition',condition_source:'Synthetic clinic referral'});
async function save(data=patient(),role='bhw'){const response=await request(role==='mho'?'/mho/walk-in-cases':'/patients',role,{...data,...(role==='mho'?{barangay_id:own}:{})},'POST');assert.equal(response.status,201,JSON.stringify(response.result));return response.result.id;}
async function queue(id){return (await request('/mho/disease-reviews')).result.data.find(row=>row.id===id);}


test('unlisted encoding requires a source, saves a stable ID/resident/audit, and stays visible in totals and maps',async()=>{
    for(const change of [{condition_source:''},{reported_condition:''},{reported_condition:'<script>'}])assert.equal((await request('/patients','bhw',{...patient(),...change},'POST')).status,400);
    const id=await save();const [[row]]=await db.query('SELECT * FROM health_cases WHERE id=?',[id]);assert.equal(row.disease,PENDING_DISEASE);assert.equal(row.disease_review_status,'Pending');assert.ok(row.resident_id);assert.equal(row.disease_id,null);
    assert.equal((await request('/patients','bhw')).result.data[0].id,id);
    const map=(await request('/heatmap-data','bhw')).result.data.find(b=>b.id===own);assert.equal(map.cases,1);assert.equal(map.pending_classification,1);assert.deepEqual(map.diseases_by_severity.mild,[{disease:PENDING_DISEASE,cases:1}]);
    assert.equal((await request('/patients','bhw',patient(),'POST')).status,409);
    await save({...patient(),reported_condition:'Different unlisted condition'});
    assert.equal((await request('/predict?disease=Pending%20classification&barangay=Review%20Fixture%20A')).status,410);
    const walkin=await save(patient('Unlisted Walkin'),'mho');assert.equal((await queue(walkin)).disease_review_status,'Pending');
    const edit=(await request('/patients/'+id+'/correction','admin')).result.data;
    assert.equal((await request('/patients/'+id+'/correction','admin',{version:edit.version,date_recorded:'2025-09-02',disease:PENDING_DISEASE,reason:'Synthetic case date checked'})).status,200);
    const [[corrected]]=await db.query("SELECT DATE_FORMAT(date_recorded,'%Y-%m-%d') AS date_recorded,severity,disease_review_status FROM health_cases WHERE id=?",[id]);
    assert.equal(corrected.date_recorded,'2025-09-02');assert.equal(corrected.severity,row.severity);assert.equal(corrected.disease_review_status,'Pending');
});
test('approved selection uses a stable registry ID; historical-only or archived choices cannot seed new cases',async()=>{
    const id=await save({...patient('Known'),condition_not_listed:false,disease:'Review Known Disease'});const [[row]]=await db.query('SELECT disease_id,disease_review_status FROM health_cases WHERE id=?',[id]);assert.equal(row.disease_id,diseaseId);assert.equal(row.disease_review_status,'Recorded');
    for(const disease of ['Never registered','Review Archived Disease',PENDING_DISEASE])assert.equal((await request('/patients','bhw',{...patient('Bad'),condition_not_listed:false,disease},'POST')).status,400);
    const options=(await request('/bhw/encoding-options','bhw')).result.data;assert.deepEqual(options.map(o=>o.name),['Review Known Disease']);
});
test('MHO classification retains identity/source/status/severity, updates the same case and links its Admin audit history',async()=>{
    const id=await save(patient('Resolve'));const [[before]]=await db.query('SELECT * FROM health_cases WHERE id=?',[id]);const response=await review(id,{action:'existing',disease_id:diseaseId});assert.equal(response.status,200,JSON.stringify(response.result));
    const [[after]]=await db.query('SELECT * FROM health_cases WHERE id=?',[id]);for(const field of ['id','resident_id','status','severity','disease_reported','condition_source'])assert.equal(after[field],before[field]);assert.equal(after.disease,'Review Known Disease');assert.equal(after.disease_review_status,'Reviewed');assert.equal(after.disease_id,diseaseId);assert.ok(!(await queue(id)));
    const detail=(await request('/admin/cases/'+id,'admin')).result;assert.ok(detail.history.some(log=>log.action==='Disease Classification Reviewed'&&log.case_id===id));
    for(const role of ['bhw','admin','superadmin']){assert.equal((await request('/mho/disease-reviews',role)).status,403);assert.equal((await request('/mho/disease-reviews/'+id,role,{action:'new'})).status,403);}
});
test('new category approval is atomic, prevents duplicates, becomes selectable, and cannot silently resolve another pending case',async()=>{
    const id=await save(patient('New'),'mho');const name='Review Newly Approved';assert.equal((await review(id,{action:'new',name})).status,400);assert.equal((await review(id,{action:'new',bands,name})).status,200);const options=(await request('/bhw/encoding-options','bhw')).result.data;assert.ok(options.some(d=>d.name===name));
    const next=await save(patient('Still Pending'),'mho');assert.equal((await review(next,{action:'new',bands,name:name.toLowerCase()})).status,409);assert.equal((await queue(next)).disease_review_status,'Pending');
    assert.equal((await review(next,{action:'new',bands,name:PENDING_DISEASE})).status,400);
});
test('clarification returns to the same BHW case; other barangays and stale reviewers cannot overwrite it',async()=>{
    const id=await save(patient('Clarify')),stale=await queue(id);assert.equal((await review(id,{action:'clarification',note:'Please identify the source of the reported condition'})).status,200);
    await db.query('UPDATE users SET barangay_id=? WHERE system_id=?',[other,'REVIEW-BHW']);assert.equal((await request('/patients/'+id+'/condition-clarification','bhw',{reported_condition:'Updated condition',condition_source:'Synthetic source'})).status,404);
    await db.query('UPDATE users SET barangay_id=? WHERE system_id=?',[own,'REVIEW-BHW']);assert.equal((await request('/patients/'+id+'/condition-clarification','bhw',{reported_condition:'Updated condition',condition_source:'Synthetic source'})).status,200);assert.equal((await queue(id)).disease_review_status,'Pending');
    assert.equal((await request('/mho/disease-reviews/'+id,'mho',{version:stale.version,action:'existing',disease_id:diseaseId,note:'Stale reviewer decision'})).status,409);
    assert.equal((await review(id,{action:'existing',disease_id:diseaseId})).status,200);
});
test('concurrent reviewers have one winner; duplicate or archived cases cannot be resolved and partial registry additions roll back',async()=>{
    const id=await save(patient('Concurrent')),row=await queue(id),body={version:row.version,action:'existing',disease_id:diseaseId,note:'Checked original fixture information'};
    const results=await Promise.all([request('/mho/disease-reviews/'+id,'mho',body),request('/mho/disease-reviews/'+id,'mho',body)]);assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    const duplicate=await save({...patient('Concurrent'),reported_condition:'Possible duplicate condition'});assert.equal((await review(duplicate,{action:'existing',disease_id:diseaseId})).status,409);
    const archived=await save(patient('Archived'));await request('/patients/'+archived+'/archive','bhw',{},'PUT');assert.equal((await review(archived,{action:'new',bands,name:'Must not survive archive refusal'})).status,409);const [[count]]=await db.query("SELECT COUNT(*) n FROM disease_registry WHERE name='Must not survive archive refusal'");assert.equal(count.n,0);
    const collision=await save(patient('Collision'));
    await db.query("INSERT INTO health_cases(patient_name,first_name,last_name,birthdate,resident_id,barangay_id,purok,disease,date_recorded,severity,status,encoded_by) SELECT patient_name,first_name,last_name,birthdate,resident_id,barangay_id,purok,'Collision category',date_recorded,severity,status,encoded_by FROM health_cases WHERE id=?",[collision]);
    assert.equal((await review(collision,{action:'new',bands,name:'Collision category'})).status,409);
    const [[rolledBack]]=await db.query("SELECT COUNT(*) n FROM disease_registry WHERE name='Collision category'");assert.equal(rolledBack.n,0);assert.equal((await queue(collision)).disease_review_status,'Pending');
});

test('disease choices rank recorded cases in the authorized scope, keep the full catalog and exclude pending classification',async()=>{
    const names=Array.from({length:12},(_,i)=>'Ranked Fixture '+String(i+1).padStart(2,'0'));
    for(const disease of [...names,'Ranked Unused'])await db.execute("INSERT INTO disease_registry(name,status,is_archived) VALUES(?,'Active',0)",[disease]);
    for(let i=0;i<names.length;i++)for(let j=0;j<30-i;j++)await db.execute("INSERT INTO health_cases(patient_name,barangay_id,disease,date_recorded,severity,status,encoded_by,disease_review_status) VALUES('Synthetic ranking fixture',?,?,'2025-01-01','Mild','Active','REVIEW-BHW','Recorded')",[own,names[i]]);
    for(let j=0;j<50;j++)await db.execute("INSERT INTO health_cases(patient_name,barangay_id,disease,date_recorded,severity,status,encoded_by,disease_review_status) VALUES('Synthetic other barangay',?,?,'2025-01-01','Mild','Active','REVIEW-MHO','Recorded')",[other,names[11]]);
    for(const [disease,review] of [[names[0],'Pending'],[names[0],'Clarification'],['Review Archived Disease','Recorded']])await db.execute("INSERT INTO health_cases(patient_name,barangay_id,disease,date_recorded,severity,status,encoded_by,disease_review_status) VALUES('Synthetic excluded ranking',?,?,'2025-01-01','Mild','Active','REVIEW-BHW',?)",[own,disease,review]);
    const local=(await request('/bhw/encoding-options','bhw')).result.data;
    assert.equal(local[0].name,names[0]);assert.equal(local[0].recorded_count,30);
    assert.deepEqual(local.filter(d=>d.top_rank).map(d=>d.name),names.slice(0,10));assert.equal(local.find(d=>d.name===names[11]).top_rank,null);
    assert.equal(local.find(d=>d.name==='Ranked Unused').recorded_count,0);assert.ok(!local.some(d=>d.name==='Review Archived Disease'));
    const municipal=(await request('/mho/walk-in-options','mho')).result.data.diseases;assert.equal(municipal[0].name,names[11]);assert.equal(municipal[0].recorded_count,69);
    assert.equal((await request('/bhw/encoding-options?barangay_id='+other,'bhw')).status,403);
    const [[candidate]]=await db.execute('SELECT id FROM health_cases WHERE barangay_id=? AND disease=? LIMIT 1',[own,names[0]]);
    for(let day=1;day<=5;day++)await db.execute("INSERT INTO case_visits(case_id,consultation_date,transaction_mode,nature_of_visit,blood_pressure,temperature_c,height_cm,weight_kg,severity,encoded_by) VALUES(?,?,'Walk-in','Follow-up visit','120/80',36.5,165,60,'Mild','REVIEW-BHW')",[candidate.id,'2025-02-0'+day]);
    assert.equal((await request('/bhw/encoding-options','bhw')).result.data.find(d=>d.name===names[0]).recorded_count,30,'Consultations must not inflate disease-case rankings');
});

test('catalog entries with mandatory thresholds reach both consultation forms; archive retains cases and restore re-enables choices',async()=>{
    const name='Catalog Name Only Fixture';
    assert.equal((await request('/diseases','admin',{name},'POST')).status,400);
    const created=await request('/diseases','admin',{bands,name},'POST');
    assert.equal(created.status,200,JSON.stringify(created.result));
    const [[entry]]=await db.query('SELECT * FROM disease_registry WHERE name=?',[name]);
    assert.equal(entry.category,'morbidity');assert.equal(entry.classification,'Standard');
    const choices=async()=>[
        (await request('/bhw/encoding-options','bhw')).result.data,
        (await request('/mho/walk-in-options')).result.data.diseases
    ];
    for(const list of await choices())assert.ok(list.some(row=>row.id===entry.id||row.name===name));
    const id=await save({...patient('Catalog'),condition_not_listed:false,disease:name},'mho');
    assert.equal((await request('/diseases','admin',{bands,name:' '+name.toLowerCase()+' '},'POST')).status,409);
    assert.equal((await request('/diseases/'+entry.id+'/archive','admin',{},'PUT')).status,200);
    for(const list of await choices())assert.ok(!list.some(row=>row.name===name));
    const [[retained]]=await db.query('SELECT disease,severity,is_archived FROM health_cases WHERE id=?',[id]);
    assert.equal(retained.disease,name);assert.equal(retained.severity,'Mild');assert.equal(Number(retained.is_archived),0);
    assert.equal((await request('/diseases','admin',{bands,name},'POST')).status,409);
    assert.equal((await request('/diseases/'+entry.id+'/restore','admin',{},'PUT')).status,200);
    for(const list of await choices())assert.ok(list.some(row=>row.name===name));
    await request('/diseases/'+entry.id+'/archive','admin',{},'PUT');
});
async function review(id,body){const current=await queue(id);return request('/mho/disease-reviews/'+id,'mho',{version:current.version,note:'Checked the synthetic source information',...body});}


test('mandatory cutoffs for both disease creation routes',async()=>{
 const actions={Low:'Low plan',Moderate:'Middle plan',High:'High plan'};
 const rule={actions,moderate:4,high:12,effective:require('../services/monthly-data').currentMonth(),source:'Synthetic test'};
 const [c]=await db.execute("INSERT INTO health_cases(patient_name,barangay_id,disease,date_recorded,status,severity,encoded_by,disease_review_status,disease_reported,condition_source) VALUES('Synthetic',?,?,'2026-01-01','Active','Mild','REVIEW-MHO','Pending','Fixture','Test')",[own,PENDING_DISEASE]);
 const version=(await request('/mho/disease-reviews')).result.data.find(r=>r.id===c.insertId).version;
 for(const role of ['admin','mho']){
 const send=bands=>role==='admin'?request('/diseases',role,{name:'Test admin',bands},'POST'):request('/mho/disease-reviews/'+c.insertId,role,{name:'Test mho',action:'new',version,note:'Fixture note',bands});
 for(const bad of [undefined,{...rule,actions:{Low:'Incomplete'}},{...rule,high:3},{...rule,source:''}])assert.equal((await send(bad)).status,400);
 const ok=await send(rule);assert.equal(ok.status,200,JSON.stringify(ok.result));
 }
 const [rules]=await db.query("SELECT moderate,high_start FROM disease_band_versions WHERE source='Synthetic test'");
 assert.equal(rules.length,2);
 const plans=await require('../services/catalog-bands').forPeriods(db,[rule.effective]);
 assert.deepEqual(plans[rule.effective]['Test admin'].actions,actions);
 assert.deepEqual(plans[rule.effective]['Test mho'].actions,actions);
 const catalog=()=>require('../services/catalog-bands').catalog(db).then(list=>list.find(d=>d.name==='Test admin'));
 const original=await catalog();
 const update=actions=>request('/diseases/'+original.id+'/thresholds','admin',{actionsOnly:true,version:original.bands.id,actions},'PUT');
 assert.equal((await update({Low:'partial'})).status,400);
 const edited={...actions,High:'Updated plan'};
 const saved=await update(edited);
 assert.equal(saved.status,200,JSON.stringify(saved.result));
 const after=(await catalog()).bands;
 assert.deepEqual(after,{...original.bands,id:after.id,actions:edited});
 assert.equal((await update(actions)).status,409);
});

test('staff notices respect role boundaries',async()=>{
 await db.query('CREATE TABLE IF NOT EXISTS prediction_runs(id VARCHAR(36),status VARCHAR(30),start_month VARCHAR(7),created_at TIMESTAMP)');
 await db.query('CREATE TABLE IF NOT EXISTS staff_activations(system_id VARCHAR(30),created_at TIMESTAMP)');
 await db.query("INSERT INTO users(system_id,first_name,last_name,role,barangay_id,password_hash,status) SELECT 'TEST-PENDING','Synthetic','Test','bhw',barangay_id,password_hash,'pending' FROM users WHERE role='bhw' LIMIT 1");
 await db.query("INSERT INTO system_audit_logs(user_id,role,action,details) VALUES('REVIEW-MHO','MHO','Session Replaced','Test')");

 for(const role of ['admin','superadmin']){
    const response=await request('/staff-notices',role);
    assert.equal(response.status,200);
    assert.ok(response.result.items.every(([target])=>(role==='admin'?['diseases','admin-analytics']:['audit','users']).includes(target)));
    assert.equal(response.result.partial,false);
    if(role==='superadmin'){
        assert.ok(response.result.items.some(([target])=>target==='users'));
        assert.ok(response.result.items.some(([target])=>target==='audit'));
    }
 }
 for(const role of ['bhw','mho'])assert.equal((await request('/staff-notices',role)).status,403);
});
