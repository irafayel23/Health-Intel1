'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const D=require('../services/monthly-data');
const {createMonthlyPredictions}=require('../services/monthly-predictions');
const {createAdminAnalytics}=require('../services/admin-analytics');
const name='Additional test category';
function fixture(){
 const cases=[{id:1,barangay:'Alegria',date_recorded:'2026-12-01',disease:name}];
 const db={execute:async(sql,args)=>{
  if(sql.startsWith('SELECT name FROM disease_registry'))return [[{name}]];
  if(sql.includes('FROM health_cases'))return [cases];
  if(sql.includes('FROM prediction_month_reports'))return [D.BARANGAYS.map(b=>D.summarize(cases,b))];
  throw Error(sql);
 }};
 const service=createMonthlyPredictions(db,{now:()=>new Date('2027-01-15')});
 return {db,service,cases};
}
test('operational map counts active additional categories without changing historical data',async()=>{
 const {db,service}=fixture();
 const map=createAdminAnalytics(db,service,{now:()=>new Date('2027-01-15')});
 assert.ok((await map.mapOptions()).diseases.includes(name));
 const find=async(period,source)=>(await map.map({period,source,disease:name})).rows.find(r=>r.barangay==='Alegria').cases;
 assert.equal(await find('2026-12','operational'),1);
 assert.equal(await find('2025-12','study'),null);
 assert.equal((await map.map({period:'2026-12',source:'operational'})).rows.find(r=>r.barangay==='Alegria').cases,1);
});
test('training requires review, recorded cases and 45 confirmed months',async()=>{
 const {service,cases}=fixture();
 const range={start:'2023-04',cutoff:'2026-12'};
 assert.equal((await service.eligibility(range)).extra[0].eligible,true);
 assert.equal((await service.eligibility({...range,start:'2023-05'})).extra[0].eligible,false);
 await assert.rejects(service.start({...range,catalog_diseases:[name]},{}),/continuous reporting/);
 cases.pop();
 assert.equal((await service.eligibility(range)).extra[0].eligible,false);
});
test('eleven diseases require exactly 77 distinct histories and matching worker outputs',()=>{
 const saved=require('../data/seasonal-sarima-6200/snapshot.json');
 const extra=saved.scopes.filter(s=>s.disease===D.DISEASES[0]).map(s=>({...s,disease:name}));
 const scopes=[...saved.scopes,...extra];
 const input={mode:'operational',start:'2023-01',cutoff:'2026-09',target:'2026-10',catalog_diseases:[name],scopes:scopes.map(({disease,barangay,history})=>({disease,barangay,history}))};
 assert.equal(Object.keys(D.validateOutput(input,{input_sha256:D.hash(input),scopes}).views).length,77);
 assert.throws(()=>D.validateInput({...input,catalog_diseases:[]}));
 assert.throws(()=>D.validateInput({...input,scopes:input.scopes.slice(1)}));
 assert.throws(()=>D.cohort({catalog_diseases:['Cough']}));
});

test('both map routes expose active catalog additions and eligibility is Admin-only',async()=>{
 const {db,service}=fixture();
 const routes=new Map();
 const app={get:(url,...handlers)=>routes.set(url,handlers.at(-1)),post:()=>{}};
 require('../routes/monthly-prediction-routes').registerMonthlyPredictionRoutes(app,db,service);
 const call=async(path,role)=>{
  let body;
  const res={set(){return this},status(){return this},json(result){body=result}};
  await routes.get(path)({user:{role},query:{start:'2023-04',cutoff:'2026-12'}},res);
  return body;
 };
 for(const role of ['admin','mho']){
  const result=await call('/api/'+role+'/analytics/heatmap/options',role);
  assert.ok(result.data.diseases.includes(name));
 }
 const path='/api/admin/operational-predictions/eligibility';
 assert.equal((await call(path,'admin')).data.extra[0].eligible,true);
 for(const role of ['bhw','mho'])assert.equal((await call(path,role)).success,false);
});
