'use strict';
const {monthRows:readMonthlyCases}=require('./monthly-report-counts');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn,execFile}=require('node:child_process');
const CMP=require('./operational-cmp');
const H=require('./forecast-horizons');
const {metrics}=require('./seasonal6200-sarima-demo');
const {displayRows,probabilityOf}=require('./forecast-overview');
const {loadDataset,loadStudyDataset,SOURCE_HASH,STUDY_DATASET_HASH}=require('./dataset-analytics');
const {readSavedDataset}=require('./admin-analytics');
const D=require('./monthly-data'),{createSystemAudit}=require('./system-audit');
const DIRECTORY=path.join(__dirname,'../data/operational-predictions'),ENGINE=path.join(__dirname,'../forecasting/policy-a');
const PORTABLE=path.join(__dirname,'../forecasting/policy-a-portable');
function probeWorker(python,runner=PORTABLE){return new Promise(resolve=>execFile(python,['-X','utf8','-B',path.join(runner,'preflight.py')],{cwd:runner,windowsHide:true,timeout:15000,maxBuffer:32768,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}},(error,stdout)=>{try{const v=JSON.parse(stdout);resolve(v.ready===true&&!error?v:{ready:false,message:v.message||'Worker preflight failed'});}catch{resolve({ready:false,message:error?.code==='ENOENT'?'Configured Python executable was not found.':'Worker preflight failed or timed out. Check the pinned environment and delegated memory controller.'});}}));}
async function migrateMonthlyPredictions(db){
 await db.query(`CREATE TABLE IF NOT EXISTS prediction_month_reports (month CHAR(7) NOT NULL,barangay VARCHAR(100) NOT NULL,digest CHAR(64) NOT NULL,confirmed_by VARCHAR(50) NOT NULL,confirmed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(month,barangay)) ENGINE=InnoDB`);
 await db.query(`CREATE TABLE IF NOT EXISTS prediction_runs (id CHAR(36) PRIMARY KEY,start_month CHAR(7) NOT NULL,cutoff CHAR(7) NOT NULL,status VARCHAR(20) NOT NULL,input_hash CHAR(64) NOT NULL,output_hash CHAR(64),created_by VARCHAR(50) NOT NULL,worker_pid INT,first_published_epoch BIGINT,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,error VARCHAR(255)) ENGINE=InnoDB`);
 await db.query(`CREATE TABLE IF NOT EXISTS prediction_publications (id INT PRIMARY KEY,run_id CHAR(36),published_by VARCHAR(50),published_at TIMESTAMP NULL) ENGINE=InnoDB`);
 await db.execute('INSERT IGNORE INTO prediction_publications(id) VALUES(1)');
}
function createMonthlyPredictions(db,{directory=DIRECTORY,engine=ENGINE,python=process.env.OPERATIONAL_SARIMA_PYTHON||process.env.PYTHON_PATH||path.join(__dirname,'../.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python'),launch=spawn,probe=probeWorker,calculateProbability=CMP.calculate,now=()=>new Date()}={}){
 const activeRuns=new Set();
 let recoveryTimer=null;
 let probabilityRecovery=null;
 let probabilityJob=null;
 const audit=createSystemAudit(db),frozen=JSON.parse(fs.readFileSync(path.join(engine,'source-manifest.json'),'utf8'));
 const policyHash=D.hash(frozen);
 const id=value=>{if(typeof value!=='string'||!/^[a-f0-9-]{36}$/.test(value))throw D.fail('Invalid prediction version.');return value;};
 const file=(run,name)=>path.join(directory,id(run),name);
 const read=(run,name)=>JSON.parse(fs.readFileSync(file(run,name),'utf8'));
 const write=(run,name,data)=>{const dest=file(run,name);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest+'.tmp',JSON.stringify(data));fs.renameSync(dest+'.tmp',dest);};
 function verifyEngine(){const runtime=JSON.parse(fs.readFileSync(path.join(PORTABLE,'runtime-manifest.json'),'utf8'));for(const [name,digest]of Object.entries(runtime)){if(crypto.createHash('sha256').update(fs.readFileSync(path.join(PORTABLE,name))).digest('hex')!==digest)throw D.fail('The portable runtime failed verification.',503);}for(const [name,digest] of Object.entries(frozen)){if(crypto.createHash('sha256').update(fs.readFileSync(path.join(engine,name))).digest('hex')!==digest)throw D.fail('The operational SARIMA policy files failed verification.',503);}}
 async function locked(work){const c=await db.getConnection();try{const [[r]]=await c.query("SELECT GET_LOCK('health_intel_monthly_predictions',0) AS acquired");if(!r.acquired)throw D.fail('Another monthly update is being prepared. Try again shortly.',409);try{return await work(c);}finally{await c.query("SELECT RELEASE_LOCK('health_intel_monthly_predictions')");}}finally{c.release();}}
 const monthRows=(value,c=db)=>readMonthlyCases(c,value);
 async function activeExtras(c=db){
  const [rows]=await c.execute("SELECT name FROM disease_registry WHERE is_archived=0 AND status='Active' ORDER BY name");
  return rows.map(r=>r.name).filter(name=>!D.DISEASES.includes(name));
 }
 const history=require('./catalog-history');
 const worksheet=history.historyService(db,monthRows,now);
 async function eligibility({start,cutoff,history_enabled}){
  const names=await activeExtras();
  if(!names.length)return {extra:[]};
  if(!start||!cutoff)throw D.fail('Choose a reporting range.');
  const dates=D.months(start,cutoff);
  D.closed(cutoff,now());
  const archive=history_enabled==='1'?await history.load(db,start,cutoff):new Map();
  const covered=new Map(names.map(n=>[n,0]));
  let confirmed=0;
  const seen=new Map(names.map(n=>[n,0]));
  for(const date of dates){
   const rows=await reports(date,db,names);
   const saved=archive.get(date);
   if(history.merge(rows,saved,D.DISEASES).some(r=>!r.confirmed||r.pending))continue;
   confirmed++;
   for(const name of names){
    if(saved?.has(name)&&rows.some(r=>r.counts[name]>0))continue;
    const merged=history.merge(rows,saved,[...D.DISEASES,name]);
    if(merged.some(r=>!r.confirmed))continue;
    covered.set(name,covered.get(name)+1);
    if(merged.some(r=>r.counts[name]>0))seen.set(name,seen.get(name)+1);
   }
  }
  return {confirmed,months:dates.length,extra:names.map(name=>({name,observed:seen.get(name),
   covered:covered.get(name),eligible:covered.get(name)===dates.length&&confirmed>=45&&seen.get(name)>0}))};
 }
 async function recorded(value,c=db,extra=[]){const rows=await monthRows(value,c);return D.BARANGAYS.map(barangay=>D.summarize(rows,barangay,extra));}
 async function reports(value,c=db,extra=[]){const rows=await monthRows(value,c),[saved]=await c.execute('SELECT barangay,digest,confirmed_by,confirmed_at FROM prediction_month_reports WHERE month=?',[value]);return D.BARANGAYS.map(b=>{const current=D.summarize(rows,b,extra),record=saved.find(r=>r.barangay===b);return {...current,confirmed:!!record&&record.digest===current.digest,stale:!!record&&record.digest!==current.digest,confirmed_by:record?.confirmed_by||null,confirmed_at:record?.confirmed_at||null};});}
 async function uploadedInput(start,cutoff,version,predictionStart){
  if(start<D.DATASET_START)throw D.fail('Choose a month from January 2023 onward.');
  const dates=D.months(start,cutoff);
  if(dates.length<45)throw D.fail('A saved CSV needs at least 45 consecutive complete months.');
  const rows=version===STUDY_DATASET_HASH ? loadStudyDataset() :
   (await readSavedDataset(version,path.join(directory,'admin-analytics'))).rows;
  const counts=new Map(rows.map(row=>[[row.Date,row.Barangay,row.Disease].join('|'),row.Cases]));
  const scopes=D.DISEASES.flatMap(disease=>D.BARANGAYS.map(barangay=>({
   disease,barangay,history:dates.map(period=>{
    const value=counts.get([period,barangay,disease].join('|'));
    if(value===undefined)throw D.fail(`The saved CSV is missing ${period} / ${barangay} / ${disease}. Select a complete range or upload the missing rows.`,409);
    return value;
   })
  })));
  const input={mode:D.MIXED,start,cutoff,target:D.next(cutoff),policy_sha256:policyHash,forecast_format:H.FORMAT,
   uploaded_dataset_sha256:version,report_digests:[],scopes,...(predictionStart?{prediction_start:predictionStart}:{})};
  D.validateInput(input);
  return input;
 }

 async function inputFor(start,cutoff,c=db,mode='operational',datasetId,requestedStart,extra=[],useHistory=false){
  if(useHistory&&(mode!=='operational'||datasetId||useHistory!==true))throw D.fail('Choose confirmed reports for catalog history.');
  D.closed(cutoff,now());
  if(!['operational',D.MIXED].includes(mode))throw D.fail('Choose a valid training history source.');
  const mixed=mode===D.MIXED;
  const predictionStart=D.previewPredictionStart(cutoff,mode,requestedStart);
  if(datasetId!==undefined){
   if(!mixed)throw D.fail('Choose saved CSV preview mode to train on an upload.');
   return uploadedInput(start,cutoff,datasetId,predictionStart);
  }
  if(mixed&&(start!==D.DATASET_START||cutoff<D.FIRST_REPORT_MONTH))throw D.fail('Use the dataset from January 2023 and at least one confirmed report month from October 2026 onward.');
  const dates=D.months(start,cutoff);
  if(dates.length<45)throw D.fail('At least 45 consecutive confirmed operational months are required.');
  const historical=mixed?new Map(loadDataset().map(row=>[[row.Date,row.Barangay,row.Disease].join('|'),row.Cases])):null;
  const archive=useHistory?await history.load(c,start,cutoff):new Map();
  const liveReports=new Map();
  for(const month of dates.filter(month=>!mixed||month>=D.FIRST_REPORT_MONTH)){
   const rows=history.merge(await reports(month,c,extra),archive.get(month),[...D.DISEASES,...extra]);
   if(rows.some(row=>!row.confirmed||row.pending))throw Object.assign(D.fail(`Reporting is incomplete or changed for ${month}. Confirm every pilot barangay, including genuinely zero-case reports.`,409),{code:'FORECAST_REPORTS_INCOMPLETE',month,
    confirmed:rows.filter(row=>row.confirmed&&!row.pending).length});
   liveReports.set(month,rows);
  }
  const input={mode,start,cutoff,target:D.next(cutoff),policy_sha256:policyHash,forecast_format:H.FORMAT,
   ...(mixed?{historical_dataset_sha256:SOURCE_HASH}:{}),
   ...(predictionStart?{prediction_start:predictionStart}:{}),
   ...(useHistory?{history_enabled:true}:{}),
   report_digests:[...liveReports].map(([month,rows])=>({month,barangays:rows.map(({barangay,digest})=>({barangay,digest}))})),
   ...(extra.length?{catalog_diseases:extra}:{}),
   scopes:[...D.DISEASES,...extra].flatMap(disease=>D.BARANGAYS.map(barangay=>({disease,barangay,history:dates.map(month=>
    mixed&&month<D.FIRST_REPORT_MONTH?historical.get([month,barangay,disease].join('|')):
    liveReports.get(month).find(row=>row.barangay===barangay).counts[disease])})))
  };
  D.validateInput(input);return input;
 }
 async function getRun(run,c=db){const [[r]]=await c.execute('SELECT * FROM prediction_runs WHERE id=?',[id(run)]);if(!r)throw D.fail('Prediction version was not found.',404);return r;}
 function verified(row){const input=read(row.id,'input.json');if(D.hash(input)!==row.input_hash||input.policy_sha256!==policyHash)throw D.fail('Frozen input integrity check failed.',409);const output=read(row.id,'output.json');if(row.output_hash&&D.hash(output)!==row.output_hash)throw D.fail('Frozen output integrity check failed.',409);const result=D.validateOutput(input,output);return {input,output,result:input.forecast_format===H.FORMAT?H.extend(input,output,result):result};}
 async function finishRun(run, succeeded, connection=db){
  const row=await getRun(run,connection);
  if(!['running','queued'].includes(row.status))return row;
  let outputHash;
  if(succeeded){
   try{
    if(read(run,'progress.json').state!=='complete')throw Error('Incomplete worker output');
    outputHash=D.hash(verified(row).output);
   }catch{ /* Invalid or incomplete output is never marked ready. */ }
  }
  if(outputHash){
   await connection.execute("UPDATE prediction_runs SET status='ready',output_hash=?,worker_pid=NULL WHERE id=? AND status IN ('running','queued')",[outputHash,run]);
   if(probabilityRequest(run))setImmediate(recoverProbabilities);
  }else{
   await connection.execute("UPDATE prediction_runs SET status='failed',error='Training ended without verified completed results',worker_pid=NULL WHERE id=? AND status IN ('running','queued')",[run]);
  }
  return getRun(run,connection);
 }
 async function reconcile(row, connection){
  if(!['running','queued'].includes(row.status))return row;
  if(row.status==='queued'&&!connection){
   try{
    return await locked(async connection=>{
     const current=await getRun(row.id,connection);
     return current.status==='queued' ? reconcile(current,connection) : current;
    });
   }catch(error){
    if(error.status===409)return row;
    throw error;
   }
  }
  if(row.worker_pid){
   try{process.kill(row.worker_pid,0);return row;}catch(error){if(error.code==='EPERM')return row;}
  }
  if(activeRuns.has(row.id))return row;
  let exitedSuccessfully=false;
  try{exitedSuccessfully=read(row.id,'worker-exit.json').succeeded===true;}catch{}
  return finishRun(row.id,exitedSuccessfully,connection);
 }
 async function freshness(input,c=db){try{const current=await inputFor(input.start,input.cutoff,c,input.mode,input.uploaded_dataset_sha256,input.prediction_start,input.catalog_diseases,input.history_enabled);if(!input.forecast_format)delete current.forecast_format;return D.hash(current)===D.hash(input);}catch{return false;}}
 async function list(){const readiness=await probe(python);const [rows]=await db.query('SELECT * FROM prediction_runs ORDER BY created_at DESC LIMIT 30');const result=[];for(const row of rows){const r=await reconcile(row);let progress=null;try{progress=read(row.id,'progress.json');}catch{}let mode,dataset_id,prediction_start;try{const input=read(row.id,'input.json');mode=input.mode;dataset_id=input.uploaded_dataset_sha256;prediction_start=input.prediction_start||(probabilityRequest(row.id)?.managed?D.next(input.target):undefined);}catch{}result.push({...r,progress,mode,dataset_id,prediction_start});}const [[publication]]=await db.query('SELECT * FROM prediction_publications WHERE id=1');return {runs:result,publication,minimum_months:45,source:'Operational database cases only',dataset_history:{start:D.DATASET_START,last_month:'2026-09',first_report_month:D.FIRST_REPORT_MONTH},worker_platform:process.platform==='win32'?'Windows bounded worker':process.platform==='linux'?'Linux cgroup-v2 bounded worker':'Unsupported worker platform',worker_ready:readiness.ready,worker_message:readiness.message||null,python_configured:readiness.ready,diseases:D.DISEASES,barangays:D.BARANGAYS};}
 async function confirm({month,barangay,complete,reports:selection},user){
  D.closed(month,now());
  const batch=selection!==undefined;
  if(batch){
   if(complete!==true||barangay!==undefined||!Array.isArray(selection)||!selection.length||selection.length>D.BARANGAYS.length||
      selection.some(report=>!D.BARANGAYS.includes(report?.barangay)||typeof report.digest!=='string'||!/^[a-f0-9]{64}$/.test(report.digest))||
      new Set(selection.map(report=>report.barangay)).size!==selection.length)throw D.fail('Choose distinct reviewed barangay reports and confirm reporting is complete.');
  }else if(typeof complete!=='boolean'||!D.BARANGAYS.includes(barangay)){
   throw D.fail('Choose a pilot barangay and an explicit completeness decision.');
  }
  const result=await locked(async c=>{
   await c.beginTransaction();
   try{
    const current=batch?await reports(month,c):[D.summarize(await monthRows(month,c),barangay)];
    const selected=batch?selection:[{barangay}];
    const summaries=selected.map(item=>{
     const summary=current.find(report=>report.barangay===item.barangay);
     if(batch&&summary.digest!==item.digest)throw D.fail(item.barangay+' changed after review. Refresh the reports and review the latest counts.',409);
     if(complete&&summary.pending)throw D.fail('Resolve pending disease classifications for '+item.barangay+' before confirming this report.',409);
     return summary;
    });
    const audit=createSystemAudit(c);
    for(const summary of summaries){
     if(batch&&summary.confirmed)continue;
     if(complete)await c.execute('INSERT INTO prediction_month_reports(month,barangay,digest,confirmed_by) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE digest=VALUES(digest),confirmed_by=VALUES(confirmed_by),confirmed_at=CURRENT_TIMESTAMP',[month,summary.barangay,summary.digest,user.system_id]);
     else await c.execute('DELETE FROM prediction_month_reports WHERE month=? AND barangay=?',[month,summary.barangay]);
     await audit.record(user,'Monthly Report Reviewed',{summary:complete?'Completed operational monthly report confirmed':'Operational monthly report reopened',target_type:'Monthly report',target_id:month+' / '+summary.barangay,outcome:'Succeeded'});
    }
    await c.commit();
    return batch?{month,barangays:summaries.map(summary=>summary.barangay),complete}:{month,barangay,complete};
   }catch(e){
    await c.rollback();
    throw e;
   }
  });
  return result;
 }

 function start(selection,user,{managed=false}={}){return startRun(selection,user,managed);}
 async function startRun({start,cutoff,mode,dataset_id,prediction_start,genuine_history_reviewed,catalog_diseases:extra=[],coverage_reviewed,history_enabled},user,managed){
  D.cohort({catalog_diseases:extra});
  if(extra.length&&(dataset_id||mode!=='operational'||coverage_reviewed!==true||genuine_history_reviewed!==true))throw D.fail('Confirm continuous reporting and genuine zeros for each additional disease.');
  const workflow=managed&&(!mode||mode==='operational')&&!dataset_id;
  if(workflow&&cutoff!==H.shift(D.currentMonth(now()),-1)){
   throw D.fail('Use the latest completed Philippine reporting month for an operational update.',409);
  }
  if(mode===D.MIXED&&(!dataset_id||dataset_id===STUDY_DATASET_HASH))throw D.fail('Choose confirmed reports or an uploaded CSV for a new training run.');
  const checkWorker=async ()=>{
   verifyEngine();
   const readiness=await probe(python);
   if(!readiness.ready)throw D.fail(readiness.message||'Scientific worker is not ready.',503);
  };
  await checkWorker();
  return locked(async c=>{
   const [pending]=await c.query("SELECT * FROM prediction_runs WHERE status IN ('running','queued')");
   for(const row of pending){
    const updated=await reconcile(row,c);
    if(['running','queued'].includes(updated.status)){
     throw D.fail('A monthly fitting run is already active. Wait for it to finish.',409);
    }
   }
   await c.beginTransaction();
   let run;
   try{
    if(extra.length){
     const active=await activeExtras(c);
     if(extra.some(name=>!active.includes(name)))throw D.fail('Select active catalog diseases only.');
    }
    const input=await inputFor(start,cutoff,c,mode,dataset_id,prediction_start,extra,history_enabled);
    if(extra.some(name=>!input.scopes.some(scope=>scope.disease===name&&scope.history.some(n=>n>0))))throw D.fail('Additional diseases need recorded cases in the selected period.');
    const digest=D.hash(input);
    if(!dataset_id){
     const statuses=['ready','published'];
     const [existing]=await c.query(
      "SELECT * FROM prediction_runs WHERE input_hash=? AND status IN (?) ORDER BY (status='failed'), created_at DESC LIMIT 1",
      [digest,statuses]
     );
     if(existing.length){
      verified(existing[0]);
      if(workflow&&existing[0].status==='ready'){
       registerProbabilityRequest(existing[0].id,user,genuine_history_reviewed,true);
       setImmediate(recoverProbabilities);
      }
      await c.commit();
      return existing[0];
     }
    }
    if(workflow&&input.target!==D.currentMonth(now()))throw D.fail('The reporting month changed.',409);
    run=crypto.randomUUID();
    write(run,'input.json',input);
    if(workflow)registerProbabilityRequest(run,user,genuine_history_reviewed,true);
    await c.execute("INSERT INTO prediction_runs(id,start_month,cutoff,status,input_hash,created_by) VALUES(?,?,?,'queued',?,?)",
     [run,start,cutoff,digest,user.system_id]);
    const source=input.uploaded_dataset_sha256?'Saved CSV preview':input.mode===D.MIXED?'Dataset-backed preview':'Frozen operational monthly totals';
    await createSystemAudit(c).record(user,'Prediction Update Prepared',{
     summary:source+' prepared for SARIMA',
     target_type:'Prediction version',target_id:run,outcome:'Prepared'
    });
    await c.commit();
   }catch(e){await c.rollback();throw e;}
  activeRuns.add(run);
  try{
   const log=fs.openSync(file(run,'worker.log'),'a');
   let child;
   let completion;
   try{
    child=launch(python,['-X','utf8','-B',path.join(PORTABLE,'monthly-runner.py'),file(run,'input.json'),file(run,'output.json'),file(run,'progress.json'),policyHash,...(dataset_id?['--fresh-fit']:[])],{cwd:PORTABLE,windowsHide:true,env:{...process.env,HEALTH_INTEL_RUNTIME_DIR:path.dirname(file(run,'progress.json')),PYTHONDONTWRITEBYTECODE:'1'},stdio:['ignore',log,log]});
    completion=new Promise(resolve=>{
     child.once('error',()=>resolve(false));
     child.once('exit',(code,signal)=>resolve(code===0&&!signal));
     if(child.exitCode!=null||child.signalCode)resolve(child.exitCode===0&&!child.signalCode);
    });
   }finally{fs.closeSync(log);}
   await c.execute("UPDATE prediction_runs SET status='running',worker_pid=? WHERE id=?",[child.pid||null,run]);
   const finishing=completion.then(succeeded=>{
    write(run,'worker-exit.json',{succeeded});
    return finishRun(run,succeeded);
   }).finally(()=>activeRuns.delete(run));
   if(child.exitCode!=null||child.signalCode)return await finishing;
   finishing.catch(()=>console.error('Could not finalize the monthly prediction run.'));
   return getRun(run,c);
  }catch{
   activeRuns.delete(run);
   await c.execute("UPDATE prediction_runs SET status='failed',error='Worker could not start' WHERE id=? AND status IN ('running','queued')",[run]);
   throw D.fail('The scientific worker could not start; current published predictions were preserved.',503);
  }
 });}
 function workerDetails(row){
  const details={progress:optionalArtifact(row.id,'progress.json'),log:''};
  let fd;
  try{
   fd=fs.openSync(file(row.id,'worker.log'),'r');
   const size=fs.fstatSync(fd).size;
   const tail=Buffer.alloc(Math.min(size,8192));
   fs.readSync(fd,tail,0,tail.length,size-tail.length);
   details.log=tail.toString('utf8');
  }catch(error){if(error.code!=='ENOENT')throw error;}
  finally{if(fd!==undefined)fs.closeSync(fd);}
  return details;
 }
 function probabilityPacket(row, v){
  try {
   return CMP.validatePacket(read(row.id,'experimental-probability.json'),row.id,v);
  } catch(error) {
   if(error.code==='ENOENT')return null;
   throw D.fail('The prepared COM-Poisson probability failed verification.',409);
  }
 }
 function optionalArtifact(run,name){
  try{return read(run,name);}catch(error){if(error.code==='ENOENT')return null;throw error;}
 }
 const probabilityRequest=run=>optionalArtifact(run,'probability-request.json');
 const calibrationState=run=>optionalArtifact(run,'calibration-state.json');
 function registerProbabilityRequest(run,user,approved,managed=false){
  const previous=probabilityRequest(run);
  if(!previous||(!previous.genuine_history_reviewed&&approved===true)||(managed&&!previous.managed)){
   write(run,'probability-request.json',{
    genuine_history_reviewed:approved===true||previous?.genuine_history_reviewed===true,
    reviewed_by:approved===true||!previous?user.system_id:previous.reviewed_by,managed:managed||previous?.managed===true
   });
   if(previous&&!previous.genuine_history_reviewed&&approved===true)write(run,'calibration-state.json',{status:'queued'});
  }
 }
 function processAlive(pid){
  if(!Number.isInteger(pid)||pid<=0)return false;
  try{process.kill(pid,0);return true;}catch(error){return error.code==='EPERM';}
 }
 async function beginCalibration(run,manual=false){
  const claim=await locked(async c=>{
   const row=await getRun(run,c);
   if(row.status!=='ready'||!row.output_hash)return {status:'ineligible',reason:'A verified unpublished SARIMA run is required.'};
   const v=verified(row);
   const previous=calibrationState(run);
   const existing=probabilityPacket(row,v);
   if(existing)return CMP.summary(existing);
   if(previous?.status==='calculating'&&processAlive(previous.pid))return {status:'calculating'};
   if(!manual&&['failed','ineligible'].includes(previous?.status))return previous;
   if(probabilityJob?.status==='calculating')return {status:'queued'};
   const request=probabilityRequest(run);
   let reason;
   if(v.input.mode!=='operational')reason='COM-Poisson requires genuine confirmed operational history.';
   else if(!request?.genuine_history_reviewed)reason='Admin has not attested that the history is genuine and complete.';
   else if(D.currentMonth(now())!==v.input.target)reason='The first internal forecast month has ended. Final outcomes must still be unknown.';
   else if(!v.result.available)reason='No SARIMA estimates passed verification.';
   else if(!await freshness(v.input,c))reason='Confirmed reports changed after training. Reconfirm them and prepare a new version.';
   if(reason){
    const state={status:'ineligible',reason};
    if(request)write(run,'calibration-state.json',state);
    return state;
   }
   const review={genuine_history_reviewed:true,outcomes_unknown:true,reviewed_by:request.reviewed_by,reviewed_at:now().toISOString()};
   write(run,'calibration-state.json',{status:'calculating',pid:process.pid});
   probabilityJob={run,status:'calculating'};
   return {row,v,review};
  });
  if(!claim.row)return claim;
  finishProbability(claim.row,claim.v,claim.review).then(result=>{
   write(run,'calibration-state.json',{status:'complete',available:result.available});
  }).catch(error=>{
   write(run,'calibration-state.json',{status:'failed',reason:error.status?error.message:'The scientific calculator did not return verified results.'});
  }).finally(()=>{
   probabilityJob=null;
   if(recoveryTimer)setImmediate(recoverProbabilities);
  }).catch(()=>console.error('Could not save the COM-Poisson job status.'));
  return {status:'calculating'};
 }

 async function prepareProbability(run,{genuine_history_reviewed,outcomes_unknown},user){
  if(genuine_history_reviewed!==true||outcomes_unknown!==true)throw D.fail('Confirm genuine reporting history and that final target-month outcomes are still unknown.');
  verifyEngine();
  const row=await getRun(run);
  if(row.status!=='ready'||!row.output_hash)throw D.fail('Prepare probabilities for a completed, unpublished SARIMA version.',409);
  const v=verified(row);
  if(v.input.mode!=='operational')throw D.fail('Operational probabilities require genuine reported history throughout.',409);
  if(D.currentMonth(now())!==v.input.target)throw D.fail('Prepare COM-Poisson probabilities during the target month, before final outcomes are known.',409);
  registerProbabilityRequest(run,user,true);
  return beginCalibration(run,true);
 }

 function recoverProbabilities(){
  if(probabilityRecovery||probabilityJob)return;
  probabilityRecovery=(async()=>{
   const [rows]=await db.query("SELECT id FROM prediction_runs WHERE status IN ('queued','running','ready') ORDER BY created_at DESC LIMIT 30");
   for(const row of rows){
    try{
     if(!probabilityRequest(row.id))continue;
     const state=calibrationState(row.id);
     if(['complete','failed','ineligible'].includes(state?.status))continue;
     const current=await reconcile(await getRun(row.id));
     if(current.status!=='ready')continue;
     const result=await beginCalibration(row.id);
     if(result.status==='calculating')break;
    }catch(error){
     // Another operation may own the database lock. Leave the saved job for the next check.
     if(error.status===409&&error.message.startsWith('Another monthly update'))break;
    }
   }
  })().catch(()=>{}).finally(()=>{probabilityRecovery=null;});
 }

 function startCalibrationRecovery(){
  if(!recoveryTimer){
   recoveryTimer=setInterval(recoverProbabilities,15000);
   recoveryTimer.unref();
   recoverProbabilities();
  }
  return async ()=>{
   clearInterval(recoveryTimer);
   recoveryTimer=null;
   await probabilityRecovery;
  };
 }
 async function finishProbability(row,v,review){
   const run=row.id;
   const packet={
    schema:v.input.forecast_format===H.FORMAT?2:1,binding:CMP.binding(run,v),review,
    rows:await calculateProbability(python,CMP.earlierPairs(v)),
   };
   return locked(async c=>{
    const current=await getRun(run,c);
    if(current.status!=='ready'||current.input_hash!==row.input_hash||current.output_hash!==row.output_hash||
       D.currentMonth(now())!==v.input.target||!await freshness(v.input,c)){
     throw D.fail('The prediction version or confirmed reports changed during probability preparation.',409);
    }
    const previous=probabilityPacket(current,v);
    if(previous)return CMP.summary(previous);
    try{CMP.validatePacket(packet,run,v);}catch{throw D.fail('The COM-Poisson probability output failed verification.',503);}
    write(run,'experimental-probability.json',packet);
    return CMP.summary(packet);
   });
 }
 async function publishedProbability(v,view){
  if(view.production['1'].prediction===null)return CMP.unavailable('SARIMA_unavailable');
  try{
   const packet=probabilityPacket(v.row,v);
   if(!packet)return CMP.unavailable('genuine_history_review_required');
   const digest=await CMP.publishedDigest(db,v.row.id);
   if(D.hash(packet)!==digest)return CMP.unavailable('probability_evidence_mismatch');
   const selected=packet.rows.find(r=>r.disease===view.disease&&r.barangay===view.barangay&&(r.horizon??1)===1);
   if(selected.reason)return CMP.unavailable(selected.reason);
   return {schema:1,status:'available',experimental:true,policy:packet.binding.cmp_policy,
    binding:{...packet.binding,probability_sha256:digest},...selected};
  }catch{return CMP.unavailable('probability_evidence_mismatch');}
 }
 async function probabilityReview(row,v){
  try{
   const packet=probabilityPacket(row,v);
   if(!packet){
    const state=calibrationState(row.id);
    if(state?.status==='calculating'&&!processAlive(state.pid))return {status:'queued'};
    return state||(probabilityRequest(row.id)?{status:'queued'}:CMP.summary(null));
   }
   if(row.status==='published'&&D.hash(packet)!==await CMP.publishedDigest(db,row.id))return CMP.summary(null);
   return CMP.summary(packet);
  }catch{return {status:'invalid'};}
 }
 async function review(run){
  const row=await reconcile(await getRun(run));
  if(!['ready','published'].includes(row.status))return {run:row,worker:workerDetails(row)};
  verifyEngine();
  const v=verified(row);
  const prediction_start=v.input.prediction_start||(probabilityRequest(row.id)?.managed?D.next(v.input.target):undefined);
  const firstHorizon=prediction_start&&v.result.context.horizons?2:1;
  return {run:row,worker:workerDetails(row),mode:v.input.mode,dataset_id:v.input.uploaded_dataset_sha256,prediction_start,
   current_data_matches:await freshness(v.input),context:v.result.context,
   available:v.result.context.availability?.[firstHorizon]??v.result.available,
   probability:v.input.mode===D.MIXED?null:await probabilityReview(row,v),
   probability_scores:row.status==='published'?(await compareIssued(row.id)).targets.map(({target,horizon,status,probability_scores})=>({target,horizon,status,probability_scores})):[],
   overall:v.result.overall,
   scopes:Object.values(v.result.views).map(s=>({disease:s.disease,barangay:s.barangay,
    prediction:s.production[firstHorizon].prediction,reason:s.production[firstHorizon].reason,
    metrics:s.protocols['80_20'][firstHorizon].metrics,annual_supported:!s.weak_components,configuration:s.configurations[0],
    params:s.production[1].diagnostics?.usable?s.production[1].diagnostics.params:null}))};
 }
 async function publish({run_id,acknowledged,probability_sha256=null},user){if(acknowledged!==true)throw D.fail('Review the candidate limitations and explicitly approve publication.');return locked(async c=>{await c.beginTransaction();try{verifyEngine();const row=await getRun(run_id,c);if(!['ready','published'].includes(row.status)||!row.output_hash||(row.status==='ready'&&read(row.id,'progress.json').state!=='complete'))throw D.fail('Only a verified completed version can be published.',409);const v=verified(row);if(v.input.mode!=='operational')throw D.fail('A dataset-backed preview cannot be published as an operational forecast.',409);if(row.status==='ready'&&v.input.target<D.currentMonth(now()))throw D.fail('This target month has already ended. Prepare a current update before publishing.',409);const displayed=probabilityRequest(row.id)?.managed&&v.result.context.horizons?[2,3,4]:[1];
  if(!displayed.some(h=>Object.values(v.result.views).some(view=>Number.isFinite(view.production[h]?.prediction))))throw D.fail('No accepted SARIMA prediction is available in the review window.',409);
  if(row.status==='ready'&&probabilityRequest(row.id)?.managed&&['queued','calculating'].includes((await probabilityReview(row,v)).status))throw D.fail('Wait for automatic COM-Poisson calibration to finish before publishing.',409);if(!await freshness(v.input,c))throw D.fail('Monthly records changed. Reconfirm the affected reports and prepare a new version.',409);const packet=row.status==='ready'?probabilityPacket(row,v):null;const digest=packet?D.hash(packet):null;if(digest&&D.currentMonth(now())!==v.input.target)throw D.fail('The target month changed. Prepare a current version before publishing probabilities.',409);if(row.status==='ready'&&digest!==probability_sha256)throw D.fail('COM-Poisson probability preparation changed. Review the candidate again before publishing.',409);const [[prior]]=await c.query('SELECT run_id FROM prediction_publications WHERE id=1 FOR UPDATE');await c.execute('UPDATE prediction_publications SET run_id=?,published_by=?,published_at=CURRENT_TIMESTAMP WHERE id=1',[row.id,user.system_id]);await c.execute("UPDATE prediction_runs SET status='published',first_published_epoch=COALESCE(first_published_epoch,?) WHERE id=?",[Math.floor(now().getTime()/1000),row.id]);await createSystemAudit(c).record(user,'Predictions Published',{summary:'Verified operational prediction version selected',target_type:'Prediction version',target_id:row.id,previous_run_id:prior.run_id,...(digest?{probability_sha256:digest}:{}),outcome:'Succeeded'});await c.commit();return {run_id:row.id,previous_run_id:prior.run_id};}catch(e){await c.rollback();throw e;}});}
 async function published(){const [[p]]=await db.query('SELECT * FROM prediction_publications WHERE id=1');if(!p?.run_id)throw Object.assign(D.fail('No operational prediction version is published. Complete and confirm operational reporting history first. The demonstration remains separate.',409),{code:'OPERATIONAL_PREDICTIONS_UNPUBLISHED'});const row=await getRun(p.run_id);if(row.status!=='published'||!row.output_hash)throw D.fail('The selected publication is unavailable.',503);verifyEngine();const v=verified(row);if(v.input.mode!=='operational')throw D.fail('The selected publication is unavailable.',503);return {...v,row,publication:p};}
 async function options(){const v=await published();return {diseases:D.cohort(v.input),barangays:D.BARANGAYS,context:v.result.context,overall:v.result.overall,provenance:{mode:'verified_operational_monthly_snapshot',synthetic:false,retraining:false,version:v.row.id,dataset_sha256:v.row.input_hash},current_data_matches:await freshness(v.input)};}
 async function forecast(query){const v=await published();if(!D.cohort(v.input).includes(query.disease)||!D.BARANGAYS.includes(query.barangay)||!['80_20','70_30',undefined].includes(query.protocol)||!['1',undefined].includes(query.horizon))throw D.fail('Choose one pilot disease and barangay for a one-month prediction.');const view=v.result.views[query.disease+'\0'+query.barangay];return {context:v.result.context,view,experimental_probability:await publishedProbability(v,view),selection:{disease:query.disease,barangay:query.barangay,protocol:query.protocol||'80_20',horizon:'1'},overall:v.result.overall,provenance:{mode:'verified_operational_monthly_snapshot',synthetic:false,version:v.row.id,dataset_sha256:v.row.input_hash,sarima_output_sha256:v.row.output_hash,sarima_policy_sha256:v.input.policy_sha256},loaded_saved_results:true,retrained:false,current_data_matches:await freshness(v.input)};}
 async function outcomes(run){const row=await getRun(run);if(row.status!=='published')throw D.fail('Only predictions published before outcomes were available can be assessed.',409);const v=verified(row),target=v.input.target;D.closed(target,now());if(!row.first_published_epoch||Number(row.first_published_epoch)>=Date.parse(D.next(target)+'-01T00:00:00+08:00')/1000)throw D.fail('This version was not published before the target month ended. It cannot be reported as a forward-issued prediction.',409);const actual=await reports(target,db,v.input.catalog_diseases);if(actual.some(x=>!x.confirmed||x.pending))throw D.fail('Confirm the target month reporting before assessing prediction errors.',409);const rows=Object.values(v.result.views).map(s=>({disease:s.disease,barangay:s.barangay,actual:actual.find(x=>x.barangay===s.barangay).counts[s.disease],prediction:s.production['1'].prediction,actual_model:s.production['1'].actual_model}));return {target,run_id:row.id,evaluation_type:Number(row.first_published_epoch)<Date.parse(target+'-01T00:00:00+08:00')/1000?'issued_before_target_month':'issued_during_target_month_not_full_month_independent_validation',metrics:require('./seasonal6200-sarima-demo').metrics(rows),rows};}
 async function overview(barangay, version, {live=false}={}){
  let v;
  if(version){
   const row=await getRun(version);
   if(!['ready','published'].includes(row.status)||!row.output_hash)throw D.fail('This version is not ready to review.',409);
   v={...verified(row),row};
  }else v=await published();
  const currentMonth=D.currentMonth(now());
  const predictionStart=v.input.mode==='operational'&&live&&!version?D.next(currentMonth):
   (v.input.prediction_start||(v.input.mode==='operational'&&probabilityRequest(v.row.id)?.managed?D.next(v.input.target):v.input.target));
  const targets=H.windowFrom(v.input.cutoff,predictionStart);
  const closedMonth=H.shift(currentMonth,-1);
  let nextUpdate=null;
  if(!version&&closedMonth>v.input.cutoff){
   let status='pending';
   try{
    const monthReports=await reports(closedMonth);
    status=monthReports.every(row=>row.confirmed&&!row.pending)?'awaiting_publication':'awaiting_confirmation';
   }catch{
    // A reporting status failure must not hide an already-issued prediction.
   }
   nextUpdate={reporting_month:closedMonth,status};
  }
  const issued=v.row.first_published_epoch?new Date(Number(v.row.first_published_epoch)*1000).toISOString():null;
  const probabilities=new Map();
  if(v.input.mode==='operational'){
   try{
    const packet=probabilityPacket(v.row,v);
    if(packet&&(v.row.status==='ready'||D.hash(packet)===await CMP.publishedDigest(db,v.row.id))){
     for(const row of packet.rows)probabilities.set(H.keyFor(row.disease,row.barangay)+'\0'+(row.horizon??1),row);
    }
   }catch{ /* Unverified probability evidence remains unavailable. */ }
  }
  const views=Object.values(v.result.views).filter(view=>!barangay||view.barangay===barangay);
  return {source:v.input.mode==='operational'?'operational':v.input.uploaded_dataset_sha256===STUDY_DATASET_HASH?'study dataset preview':v.input.uploaded_dataset_sha256?'uploaded preview':'dataset-backed preview',
   status:v.row.status==='published'?'published':'draft',cutoff:v.input.cutoff,reference:predictionStart,calendar_month:currentMonth,targets,issued,
   expired:targets.every(target=>target.outside)||targets.at(-1).target<currentMonth,next_update:nextUpdate,dataset_version:v.input.uploaded_dataset_sha256||v.row.input_hash,model_version:v.row.id,
   barangay:barangay??null,rows:displayRows(views,targets,(view,h)=>probabilityOf(probabilities.get(H.keyFor(view.disease,view.barangay)+'\0'+h)))};
 }
 async function publicationVersions(){
  const [rows]=await db.query("SELECT id,cutoff,status,created_at,first_published_epoch FROM prediction_runs WHERE status IN ('ready','published') AND output_hash IS NOT NULL ORDER BY created_at DESC LIMIT 30");
  const {publication}=await publicationStatus();
  const versions=rows.map(({id,cutoff,status,created_at,first_published_epoch})=>{
   let prediction_start;
   try{const input=read(id,'input.json');prediction_start=input.prediction_start||(probabilityRequest(id)?.managed?D.next(input.target):input.target);}catch{}
   return {id,cutoff,status,created_at,prediction_start,issued:first_published_epoch?new Date(Number(first_published_epoch)*1000).toISOString():null};
  });
  return {active:publication?.run_id??null,versions,calendar_month:calendarMonth()};
 }
 async function issuedVersions(){
  const [rows]=await db.query("SELECT id,first_published_epoch FROM prediction_runs WHERE status='published' AND first_published_epoch IS NOT NULL AND output_hash IS NOT NULL ORDER BY first_published_epoch DESC,id DESC");
  const {publication}=await publicationStatus();
  return {active:publication?.run_id??null,versions:rows.map(row=>({
   id:row.id,issued:new Date(Number(row.first_published_epoch)*1000).toISOString()
  }))};
 }
 async function compareIssued(run){
  const row=await getRun(run);
  if(row.status!=='published'||!row.first_published_epoch||!row.output_hash)throw D.fail('Choose an issued operational prediction version.',409);
  const v=verified(row);
  if(v.input.mode!=='operational')throw D.fail('Choose an issued operational prediction version.',409);
  const issued=new Date(Number(row.first_published_epoch)*1000).toISOString();
  const version={issued,model_version:row.id,dataset_version:row.input_hash};
  const targets=[];
  let packet;
  try{
   const candidate=probabilityPacket(row,v);
   if(candidate&&D.hash(candidate)===await CMP.publishedDigest(db,row.id))packet=candidate;
  }catch{}
  for(const horizon of v.result.context.horizons||[1]){
   const target=H.shift(v.input.cutoff,horizon);
   if(horizon>1&&!v.result.context.horizons){targets.push({target,horizon,status:'unavailable',rows:[]});continue;}
   if(target>=D.currentMonth(now())){targets.push({target,horizon,status:'month_open',rows:[]});continue;}
   const forecast=Object.values(v.result.views).map(view=>({disease:view.disease,barangay:view.barangay,horizon,prediction:view.production[horizon]?.prediction??null}));
   const outcome=H.outcomesFor(target,forecast,await reports(target,db,v.input.catalog_diseases),issued);
   const previousYear=H.shift(target,-12);
   const matched=[];
   for(const entry of outcome.rows){
    const view=v.result.views[H.keyFor(entry.disease,entry.barangay)];
    const baseline=view.history[view.dates.indexOf(previousYear)];
    if(Number.isFinite(entry.prediction)&&Number.isInteger(baseline)){
     matched.push({actual:entry.actual,prediction:entry.prediction,baseline});
    }
   }
   const benchmark=matched.length?{
    source_month:previousYear,matched:matched.length,
    sarima_mae:metrics(matched).MAE,
    baseline_mae:metrics(matched.map(({actual,baseline})=>({actual,prediction:baseline}))).MAE
   }:null;
   targets.push({horizon,...outcome,benchmark,matched_errors:H.matchedErrors(outcome.rows,v.result.views,v.input.cutoff,previousYear),probability_scores:CMP.scoreOutcomes(packet,horizon,outcome.rows)});
  }
  return {...version,targets};
 }


 const calendarMonth=()=>D.currentMonth(now());
 async function publicationStatus(){const [[p]]=await db.query('SELECT run_id FROM prediction_publications WHERE id=1');return {publication:p?.run_id?{run_id:p.run_id}:null};}
 return {worksheet,eligibility,activeExtras,reports,recorded,confirm,start,startCalibrationRecovery,calendarMonth,list,review,prepareProbability,publish,options,forecast,outcomes,publicationStatus,overview,publicationVersions,issuedVersions,compareIssued};
}
module.exports={migrateMonthlyPredictions,createMonthlyPredictions,probeWorker};
