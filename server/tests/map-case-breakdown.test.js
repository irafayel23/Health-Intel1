const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const context={window:{}};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../assets/js/shared/map-case-breakdown.js'),'utf8'),context);
const {prepare,render}=context.window.HealthIntelMapBreakdown;
const row=(cases,diseases=[])=>({cases,diseases});
test('disease counts are summed across barangays and percentages reconcile',()=>{
 const data=prepare([row(10,[{disease:'Cough',cases:8},{disease:'ARI',cases:2}]),row(5,[{disease:'ARI',cases:5}])]);
 assert.equal(data.total,15);assert.equal(data.missing,0);assert.equal(data.barangays,2);
 assert.equal(data.items.find(item=>item.name==='Cough').cases,8);assert.equal(data.items.find(item=>item.name==='ARI').cases,7);
 assert.equal(data.items.reduce((sum,item)=>sum+item.percent,0),100);
 assert.doesNotMatch(render(data,'',false),/severity|High Risk/);
});
test('unavailable disease detail remains in the denominator without inventing a disease',()=>{
 for (const [details, missing] of [[[ {disease:'Cough',cases:6} ],4], [[ {disease:'Cough',cases:11} ],10], [null,10], [[ {disease:'Cough',cases:-1} ],10]]){
  const data=prepare([row(10,details)]);assert.equal(data.total,10);assert.equal(data.missing,missing);
  assert.equal(data.items.find(item=>item.unavailable).percent,missing*10);
 }
});
test('zero states and invalid totals are distinct; no fabricated zero or percentage',()=>{
 const z=prepare([row(0)]);assert.equal(z.total,0);assert.equal(z.items.length,0);assert.match(render(z,'',false),/No active cases recorded/);
 const d=prepare([row(null),row(''),row(' '),row(false),row(-1),row(1.2)]);assert.equal(d.omitted,6);assert.match(render(d,'',false),/No usable totals available/);assert.doesNotMatch(render(d,'',false),/NaN|Infinity/);
});
test('long distributions retain all categories, grouping only chart segments as Other',()=>{
 const entries=Array.from({length:10},(_,i)=>({disease:'Disease '+i,cases:i+1}));const d=prepare([row(55,entries)]);
 assert.equal(d.items.length,10);assert.equal(d.segments.length,7);assert.equal(d.segments.reduce((s,x)=>s+x.cases,0),55);assert.equal(d.segments.at(-1).cases,10);
 assert.equal((render(d,'',false).match(/scope="row"/g)||[]).length,11);
});
test('API names are escaped, stale state is explicit, and percentages describe recorded shares',()=>{
 const html=render(prepare([row(2,[{disease:'<img src=x onerror=alert(1)>',cases:2}])]),'<time>',true);
 assert.doesNotMatch(html,/<img|<time>/);assert.match(html,/&lt;img/);assert.match(html,/last successfully loaded totals/);assert.match(html,/not predictions/);assert.match(html,/100\.0%/);
});
