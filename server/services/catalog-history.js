'use strict';
const D=require('./monthly-data');
const {transaction}=require('./database-transaction');
const {BARANGAYS,fail}=D;
const period=(year,i)=>year+'-'+String(i+1).padStart(2,'0');
const blank=()=>BARANGAYS.map(()=>Array(12).fill(null));
const schema=`CREATE TABLE IF NOT EXISTS catalog_history (
 disease_id INT NOT NULL, report_year SMALLINT NOT NULL, revision INT NOT NULL,
 payload TEXT NOT NULL, author VARCHAR(100) NOT NULL, recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(disease_id,report_year,revision))`;

function validate(values,year,current,prior,source,action){
 if(year<1900)throw fail('Choose a valid reporting year.');
 if(!Array.isArray(values)||values.length!==BARANGAYS.length||
    values.some(row=>!Array.isArray(row)||row.length!==12))throw fail('Expected seven rows and twelve months.');
 if(typeof source!=='string'||source.length>250||(!source.trim()&&action!=='draft'))throw fail('Provide the register or report source (up to 250 characters).');
 const ready=[];
 for(let i=0;i<12;i++){
  const month=period(year,i);
  const column=values.map(row=>row[i]);
  for(const n of column)if(n!==null&&(!Number.isSafeInteger(n)||n<0||n>9999999||month>=current))
   throw fail('Use whole counts from 0 to 9,999,999 for completed months only.');
  if(prior.locked[i]){
   if(column.some((n,j)=>prior.values[j][i]!==n))throw fail('Confirmed months cannot be overwritten.',409);
   continue;
  }
  if(column.every(n=>n!==null))ready.push(i);
 }
 if(action!=='draft'&&!ready.length)throw fail('Complete all seven barangays for at least one new month. Use zero only for a verified zero.');
 return ready;
}
function historyService(db,monthRows,now){
 return async(params,user,write=false)=>{
  const id=Number(params.id),year=Number(params.year),current=D.currentMonth(now());
  if(!Number.isSafeInteger(id)||id<1||!Number.isInteger(year)||year<1900||year>Number(current.slice(0,4)))throw fail('Invalid disease or year.');
  const action=write?params.action:'read';
  if(!['read','draft','validate','confirm'].includes(action))throw fail('Invalid action.');
  if(write)await db.execute(schema);
  const work=async c=>{
   const [[item]]=await c.execute("SELECT name FROM disease_registry WHERE id=? AND status='Active' AND is_archived=0"+(write?' FOR UPDATE':''),[id]);
   if(!item)throw fail('Choose an active disease.',404);
   let record;
   try{[[record]]=await c.execute('SELECT payload,revision FROM catalog_history WHERE disease_id=? AND report_year=? ORDER BY revision DESC LIMIT 1',[id,year]);}
   catch(e){if(write||e.code!=='ER_NO_SUCH_TABLE')throw e;}
   const prior=record?JSON.parse(record.payload):{values:blank(),locked:Array(12).fill(null),source:''};
   const revision=record?.revision||0;
   const view={name:item.name,year,current,barangays:BARANGAYS,revision,...prior};
   if(!write)return view;
   if(params.revision!==revision||params.name!==item.name)throw fail('The worksheet changed. Reopen it before saving.',409);
   const {values,source}=params;
   const ready=validate(values,year,current,prior,source,action);
   if(action!=='draft')for(const i of ready){
    const rows=await monthRows(period(year,i),c);
    if(rows.some(r=>BARANGAYS.includes(r.barangay)&&(r.disease===item.name||['Pending','Clarification'].includes(r.disease_review_status))))
      throw fail(period(year,i)+' overlaps recorded cases or unresolved classifications. Use monthly reports for this month.',409);
   }
   const token=D.hash([id,year,revision,item.name,values,source,ready,user.system_id]);
   if(action==='validate')return {ready,token};
   if(action==='confirm'){
    if(params.token!==token||params.verified!==true)throw fail('Review the current worksheet and verify the source first.');
    for(const i of ready)prior.locked[i]={source:source.trim(),by:user.system_id,at:now().toISOString()};
   }
   const payload={values,source:source.trim(),locked:prior.locked};
   await c.execute('INSERT INTO catalog_history(disease_id,report_year,revision,payload,author) VALUES(?,?,?,?,?)',[id,year,revision+1,JSON.stringify(payload),user.system_id]);
   return {...view,...payload,revision:revision+1};
  };
  return write?transaction(db,work,'catalog-history'):work(db);
 };
}
async function load(c,start,cutoff){
 let rows;
 try{[rows]=await c.execute(`SELECT d.name,h.report_year,h.payload FROM catalog_history h
 JOIN disease_registry d ON d.id=h.disease_id AND d.is_archived=0 AND d.status='Active'
 JOIN (SELECT disease_id,report_year,MAX(revision) AS rev FROM catalog_history WHERE report_year BETWEEN ? AND ? GROUP BY disease_id,report_year) v
 ON v.disease_id=h.disease_id AND v.report_year=h.report_year AND v.rev=h.revision`,[start.slice(0,4),cutoff.slice(0,4)]);}
 catch(e){if(e.code==='ER_NO_SUCH_TABLE')return new Map();throw e;}
 const data=new Map();
 for(const r of rows){
  const {values,locked}=JSON.parse(r.payload);
  locked.forEach((proof,i)=>{
   if(!proof)return;
   const month=period(r.report_year,i);
   if(!data.has(month))data.set(month,new Map());
   data.get(month).set(r.name,{counts:values.map(row=>row[i]),proof});
  });
 }
 return data;
}
// Training only. Never turn historical totals into patients or observed outcomes.
function merge(rows,month,names){
 if(!month)return rows;
 return rows.map((r,j)=>{
  const counts={...r.counts},used=[];
  for(const name of names){
   const saved=month.get(name);
   if(!saved)continue;
   if(rows.some(row=>row.counts[name]>0))throw fail('History overlaps recorded cases for '+name+'. Review the source before training.',409);
   counts[name]=saved.counts[j];
   used.push([name,counts[name],saved.proof]);
  }
  if(!used.length)return r;
  return {...r,counts,confirmed:r.confirmed||used.length===names.length,digest:D.hash([r.digest,used])};
 });
}
module.exports={historyService,load,merge,validate,blank};
