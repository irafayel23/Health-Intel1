const {createConditionalCmp}=require('../services/conditional-pooled-cmp');
const {createLowCountSarimaDemo}=require('../services/seasonal6200-sarima-demo');
function registerBalancedSarimaRoutes(app,service=createLowCountSarimaDemo(),probability=createConditionalCmp()){
 const respond=work=>(req,res)=>{
  if(req.user?.role!=='mho')return res.status(403).json({success:false,error:'MHO access is required.',code:'ACCESS_DENIED'});
  try{res.set('Cache-Control','no-store').json({success:true,data:work(req)});}
  catch(error){res.status(error.status||503).json({success:false,error:error.status?error.message:'The saved SARIMA demonstration is unavailable.',code:error.code||'DEMO_UNAVAILABLE'});}
 };
 app.get('/api/mho/sarima-demo/options',respond(()=>({...service.options(),...(probability.enabled?{experimental_probability_enabled:true}:{})})));
 app.get('/api/mho/sarima-demo',respond(req=>probability.augment(service.forecast(req.query))));
}

function registerBhwSarimaRoutes(app) {
    const deny = (_req, res) => res.status(403).json({ success: false, error: 'Predictive Analytics is available to Admin and MHO only.' });
    app.get('/api/bhw/sarima-demo', deny);
    app.get('/api/bhw/sarima-demo/options', deny);
}

module.exports={registerBalancedSarimaRoutes,registerBhwSarimaRoutes};
