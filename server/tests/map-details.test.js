const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const context={window:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../assets/js/shared/map-details.js'),'utf8'),context);
const api=context.window.HealthIntelMapDetails;
const render=(changes={})=>api.render({name:'Blumentritt',cases:19,diseases:[{disease:'Dengue',cases:9},{disease:'Hypertension',cases:6},{disease:'Influenza',cases:4}],...changes},'10/17/2026, 11:18 AM','details');
test('active case details show disease counts and omit patient classification',()=>{
 const html=render();
 for (const [name,cases] of [['Dengue',9],['Hypertension',6],['Influenza',4]]) assert.ok(html.includes(name+'</th><td>'+cases+'</td>'));
 assert.match(html,/Not assessed/);assert.match(html,/Close barangay details/);
 assert.doesNotMatch(html,/severity|Monitored|High Risk/);
});
test('missing and inconsistent disease detail keeps all active cases in the total',()=>{
 assert.match(render({cases:21}),/Disease details are unavailable for 2 cases/);
 const html=render({cases:1,pending_classification:1});
 assert.match(html,/1 active case needs disease classification review/);assert.doesNotMatch(html,/Dengue/);
 assert.match(render({cases:0}),/No active disease cases recorded/);
});
test('case and place labels are escaped and empty markers stay valid',()=>{
 const html=render({name:'<img>',diseases:[{disease:'<script>',cases:19}]});
 assert.doesNotMatch(html,/<img|<script>/);assert.match(html,/&lt;img&gt;/);assert.match(html,/&lt;script&gt;/);
 const marker=api.marker({name:'A',cases:0});assert.match(marker,/heatmap-ring-none/);assert.match(marker,/>0<\/text>/);assert.doesNotMatch(marker,/NaN|Infinity/);
});
test('historical views show monthly case counts with neutral markers',()=>{
 const historical={name:'Salvacion',cases:18,historical:{period:'April 2024',diseases:[{disease:'Cough',cases:18}]}};
 const html=api.render(historical,'','details',false);
 assert.match(html,/April 2024/);assert.match(html,/Cough/);assert.match(api.marker(historical,false),/heatmap-ring-none/);
 assert.doesNotMatch(html,/Currently active|severity|21 or more cases/);
});
test('live activity colors all three bands and explains source counts separately from active cases',()=>{
 const {assess}=require('../services/map-activity');
 for(const [n,tone] of [[10,'low'],[11,'medium'],[21,'high']]){
  const rows=[['2026-10-20',1],['2026-10-27',2],['2026-10-30',3],['2026-11-16',n]].map(([date_recorded,cases])=>({barangay_id:2,disease:'URTI',date_recorded,cases}));
  const activity=assess(rows,2,'',new Date('2026-11-16T14:00:00Z'));
  const data={name:'Sample',cases:1,activity};
  const marker=context.window.HealthIntelMapDetails.marker(data),html=render(data);
  assert.match(marker,new RegExp('heatmap-ring-'+tone));assert.match(marker,/>this month<\/text>/);
  assert.match(html,/2026-11-01 to 2026-11-16/);assert.doesNotMatch(html,/sample SD|zero baseline|mean \+ 1 SD/);assert.match(html,/not official outbreak-risk thresholds/);
  assert.match(html,/Why this color/);assert.match(html,/Currently active case/);
 }
});
