'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const mysql=require('mysql2/promise');
const D=require('../services/monthly-data');
const H=require('../services/catalog-history');
const {createMonthlyPredictions}=require('../services/monthly-predictions');
const name='Additional condition';
const user={system_id:'TEST-ADMIN',role:'admin'};
test('history rejects unknown months, fractions, negatives and future counts, but allows verified zeros',()=>{
 const v=H.blank(),p={locked:[]};
 assert.deepEqual(H.validate(v,2020,'2026-12',p,'register','draft'),[]);
 assert.throws(()=>H.validate(v,1899,'2026-12',p,'register','draft'),/year/);
 const check=()=>H.validate(v,2026,'2026-12',p,'register','validate');
 assert.throws(check,/seven barangays/);
 v.forEach(row=>row[0]=0);
 assert.deepEqual(check(),[0]);
 for(const n of [-1,1.2,'',1e9]){v[0][1]=n;assert.throws(check,/whole/)}
 v[0][1]=null;v[0][11]=0;assert.throws(check,/completed/);
});
test('confirmed totals never add onto live cases or fill incomplete cohorts',()=>{
 const rows=D.BARANGAYS.map(barangay=>({...D.summarize([],barangay),confirmed:false}));
 const saved=new Map([[name,{counts:rows.map(()=>3),proof:'a'}]]);
 const merged=H.merge(rows,saved,[...D.DISEASES,name]);
 assert.equal(merged[0].confirmed,false);assert.equal(merged[0].counts[name],3);
 assert.notEqual(merged[0].digest,rows[0].digest);
 rows[0].counts[name]=1;assert.throws(()=>H.merge(rows,saved,[name]),/overlaps/);
});
test('Admin only for worksheet reads and writes',()=>{
 const {rules}=require('../middleware/access-control');
 for(const method of ['GET','POST']){
  const rule=rules.find(([m,re])=>m===method&&re.test('/admin/operational-predictions/history'));
  assert.deepEqual(rule[2],['admin']);
 }
});
test('disposable local SQL worksheet and training readiness',{skip:process.env.HISTORY_SQL!=='1'},async()=>{
 const cfg={host:'127.0.0.1',user:'root',password:process.env.DB_PASSWORD||''};
 const key='health_history_test_'+require('crypto').randomBytes(8).toString('hex');
 const admin=await mysql.createConnection(cfg);
 let db,created=false;
 try{
  await admin.query('CREATE DATABASE '+key);created=true;
  db=mysql.createPool({...cfg,database:key});
  for(const schema of ['barangays(id INT PRIMARY KEY,name VARCHAR(100))','disease_registry(id INT PRIMARY KEY,name VARCHAR(100),status VARCHAR(20),is_archived INT)','health_cases(id INT PRIMARY KEY,date_recorded DATE,disease VARCHAR(100),disease_id INT,barangay_id INT,disease_review_status VARCHAR(30))','system_audit_logs(id INT AUTO_INCREMENT PRIMARY KEY,user_id VARCHAR(50),role VARCHAR(30),action VARCHAR(100),details TEXT)','prediction_month_reports(month CHAR(7),barangay VARCHAR(100),digest CHAR(64),confirmed_by VARCHAR(50),confirmed_at DATETIME)'])await db.query('CREATE TABLE '+schema);
  await db.query("INSERT INTO disease_registry VALUES(1,?,'Active',0)",[name]);
  await db.query('INSERT INTO barangays VALUES(1,?)',[D.BARANGAYS[0]]);
  const service=createMonthlyPredictions(db,{now:()=>new Date('2026-12-15')});
  const save=p=>service.worksheet(p,user,true);
  const initial=await service.worksheet({id:1,year:2023},user);
  const p={...initial,id:1,source:'Register A',action:'draft'};
  p.values.forEach(r=>r[0]=1);
  const draft=await save(p);
  await assert.rejects(save(p),/changed/);
  assert.equal((await H.load(db,'2023-01','2023-12')).size,0);
  p.revision=draft.revision;p.action='validate';
  const {token}=await save(p);
  Object.assign(p,{token,verified:true,action:'confirm'});
  await assert.rejects(save({...p,source:'changed'}),/Review/);
  const saved=await save(p);
  assert.equal(saved.locked[0].by,user.system_id);
  p.revision=saved.revision;p.values[0][0]=4;await assert.rejects(save(p),/overwritten/);
  p.values[0][0]=1;p.values.forEach(r=>r[1]=2);
  await db.query("INSERT INTO health_cases VALUES(1,'2023-02-01',?,1,1,NULL)",[name]);
  await assert.rejects(save({...p,action:'validate'}),/overlaps/);
  await db.query('DELETE FROM health_cases WHERE id=1');
  const range={start:'2023-01',cutoff:'2026-09',history_enabled:'1'};
  assert.equal((await service.eligibility(range)).extra[0].eligible,false);
  for(const [index,disease] of [name,...D.DISEASES].entries()){
   if(index)await db.query("INSERT INTO disease_registry VALUES(?,?,'Active',0)",[index+1,disease]);
   for(let year=2023;year<=2026;year++){
    const v={...await service.worksheet({id:index+1,year},user),id:index+1,action:'validate',source:'Paper register'};
    v.values.forEach(row=>row.fill(1,0,year===2026?9:12));
    const check=await save(v);
    await save({...v,action:'confirm',token:check.token,verified:true});
   }
  }
  const item=(await service.eligibility(range)).extra[0];
  assert.equal(item.eligible,true);assert.equal(item.observed,45);
  assert.equal((await service.eligibility({...range,history_enabled:'0'})).extra[0].eligible,false);
  assert.equal((await service.reports('2023-01'))[0].confirmed,false);
  await require('../services/monthly-predictions').migrateMonthlyPredictions(db);
  const fs=require('node:fs'),path=require('node:path');
  const directory=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'catalog-qa-'));
  let frozen;
  try{
   const testService=createMonthlyPredictions(db,{directory,now:()=>new Date('2026-12-15'),
    probe:async()=>({ready:true}),launch:(_python,args)=>{
     frozen=JSON.parse(fs.readFileSync(args.find(f=>f.endsWith('input.json')),'utf8'));
     return Object.assign(new (require('node:events').EventEmitter)(),{exitCode:1});
    }});
   const opts={...range,history_enabled:true,mode:'operational',catalog_diseases:[name],coverage_reviewed:true,genuine_history_reviewed:true};
   await testService.start(opts,user);
   assert.equal(frozen.scopes.length,77);
   assert.ok(frozen.scopes.every(s=>s.history.length===45&&s.history.every(n=>n===1)));
   assert.equal(frozen.history_enabled,true);
   assert.equal(frozen.report_digests.length,45);
  }finally{fs.rmSync(directory,{recursive:true,force:true})}
 }finally{if(db)await db.end();if(created&&/^health_history_test_[a-f0-9]{16}$/.test(key))await admin.query('DROP DATABASE '+key);await admin.end()}
});
