const {createForecastDemo,mhoStudyOverview}=require('../services/forecast-overview');
const D=require('../services/monthly-data');
const {createMonthlyPredictions}=require('../services/monthly-predictions');
const {registerAdminAnalyticsRoutes}=require('./admin-analytics-routes');
function registerMonthlyPredictionRoutes(app,db,service){
 // Lazy construction keeps existing demonstration and ordinary modules available before local migration/configuration.
 let cached=service;const get=()=>cached||(cached=createMonthlyPredictions(db));
 const handle=(role,work)=>async(req,res)=>{if(req.user?.role!==role)return res.status(403).json({success:false,error:(role==='admin'?'Admin':'MHO')+' access is required.'});try{res.set('Cache-Control','no-store');res.json({success:true,data:await work(get(),req)});}catch(e){res.status(e.status||503).json({success:false,error:e.status?e.message:'The operational monthly workflow is unavailable. Ask the maintainer to check its migration and scientific environment.',code:e.code||'MONTHLY_WORKFLOW_UNAVAILABLE'});}};
 registerAdminAnalyticsRoutes(app, db, { activeExtras: () => get().activeExtras?.()??[], reports: (...args) => get().reports(...args), recorded: (...args) => get().recorded(...args), list: (...args) => get().list(...args), review: (...args) => get().review(...args), start: (...args) => get().start(...args), publicationStatus: (...args) => get().publicationStatus(...args), forecast: (...args) => get().forecast(...args) });
 const mho='/api/mho/operational-predictions';
 const admin='/api/admin/operational-predictions';
 const denyBhw=(_req,res)=>res.status(403).json({success:false,error:'Predictive Analytics is available to Admin and MHO only.'});
 for(const endpoint of ['overview','status','options','prediction'])app.get('/api/bhw/operational-predictions/'+endpoint,denyBhw);
 const demo=createForecastDemo();
 const overview=async(s,r,b,allowVersions=false)=>{
  if(Object.keys(r.query).some(key=>!['source','reference',...(b?['barangay_id']:[]),...(allowVersions?['version']:[])].includes(key)))throw D.fail('Unsupported prediction filters.');
  const {source='published',reference,version}=r.query;
  if(b&&!D.BARANGAYS.includes(b))throw D.fail('Assigned barangay unavailable.',403);
  if(!['published','demo','delayed',...(allowVersions?[]:['auto'])].includes(source)||(['published','auto'].includes(source)&&reference!==undefined)||(source!=='published'&&version!==undefined))throw D.fail('Choose a valid prediction source.');
  if(source==='auto'){
   const localReplay=process.env.NODE_ENV!=='production'&&['127.0.0.1','::1','localhost'].includes(process.env.HOST)&&process.env.ENABLE_LOCAL_FORECAST_REPLAY!=='false';
   try{return await s.overview(b,undefined,{live:true});}
   catch(error){
    if(error.code!=='OPERATIONAL_PREDICTIONS_UNPUBLISHED'||(!localReplay&&process.env.ENABLE_SARIMA_DEMO!=='true'))throw error;
    return r.user.role === 'mho' ? mhoStudyOverview() : demo('demo',b);
   }
  }
  if(allowVersions&&source==='demo'&&reference===undefined)return mhoStudyOverview();
  return source==='published'?s.overview(b,version,{live:true}):demo(source,b,reference===undefined?undefined:D.month(reference));
 };
 async function planning(s,r,admin=false){
  const data=await overview(s,r,undefined,admin);
  if(!data?.targets)return data;
  try{
   const planningBands=await require('../services/catalog-bands').forPeriods(db,data.targets.map(t=>t.target),new Set(data.rows.map(row=>row.disease)));
   return {...data,planningBands};
  }catch(error){
   console.warn('Monthly cutoffs unavailable',error.code||'unknown');
   return {...data,planningBands:null};
  }
 }
 // Only aggregate readiness is shared. Never return individual reports or drafts.
 let pendingStatus;
 function catalogStatus(service){
  if(pendingStatus)return pendingStatus;
  const current=D.currentMonth();
  const back=n=>{const d=new Date(current+'-01T00:00:00Z');d.setUTCMonth(d.getUTCMonth()-n);return d.toISOString().slice(0,7);};
  const start=back(45),cutoff=back(1);
  pendingStatus=service.eligibility({start,cutoff,history_enabled:'1'})
   .then(({extra})=>({start,cutoff,extra})).finally(()=>{pendingStatus=null;});
  return pendingStatus;
 }
 app.get(mho+'/catalog-status',handle('mho',catalogStatus));
 app.get(admin+'/catalog-status',handle('admin',catalogStatus));
 app.get(mho+'/overview',handle('mho',(s,r)=>planning(s,r)));
 app.get(admin+'/overview',handle('admin',(s,r)=>planning(s,r,true)));
 app.get(admin+'/versions',handle('admin',(s,r)=>r.query?.history==='issued'?s.issuedVersions():s.publicationVersions()));
 app.get(mho+'/compare/:id',handle('mho',(s,r)=>s.compareIssued(r.params.id)));
 app.get(admin+'/compare/:id',handle('admin',(s,r)=>s.compareIssued(r.params.id)));

 app.get(mho+'/publication',handle('mho',async (s,r)=>r.query?.history==='issued'?s.issuedVersions():({...await s.publicationStatus(),calendar_month:s.calendarMonth?.()})));
 app.get(admin+'/status',handle('admin',s=>s.list()));
 app.get(admin+'/history',handle('admin',(s,r)=>s.worksheet(r.query,r.user)));
 app.post(admin+'/history',handle('admin',(s,r)=>s.worksheet(r.body,r.user,true)));
 app.get(admin+'/eligibility',handle('admin',(s,r)=>s.eligibility(r.query)));
 app.get(admin+'/reports',handle('admin',(s,r)=>s.reports(r.query.month)));
 app.post(admin+'/reports',handle('admin',(s,r)=>s.confirm(r.body,r.user)));
 app.post(admin+'/runs',handle('admin',(s,r)=>s.start(r.body,r.user,{managed:true})));
 app.get(admin+'/runs/:id',handle('admin',(s,r)=>s.review(r.params.id)));
 app.post(admin+'/runs/:id/probability',handle('admin',(s,r)=>s.prepareProbability(r.params.id,r.body||{},r.user)));
 app.post(admin+'/publish',handle('admin',(s,r)=>s.publish(r.body,r.user)));
 app.get(admin+'/outcomes/:id',handle('admin',(s,r)=>s.outcomes(r.params.id)));
 app.get(mho+'/options',handle('mho',s=>s.options()));
 app.get(mho+'/prediction',handle('mho',(s,r)=>s.forecast(r.query)));
 return {startCalibrationRecovery:()=>get().startCalibrationRecovery()};
}
module.exports={registerMonthlyPredictionRoutes};
