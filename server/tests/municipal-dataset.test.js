const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {create}=require('../../assets/js/mho/municipal-dataset');
const {loadDataset,aggregateDataset,descriptiveDataset}=require('../services/dataset-analytics');
const rows=loadDataset();
function fixture(){let requests=0,fail=false;const read=create(async url=>{requests++;if(fail)return {ok:false,json:async()=>({success:false})};return {ok:true,json:async()=>aggregateDataset(rows,Object.fromEntries(new URL(url,'http://fixture').searchParams))};});return {read,count:()=>requests,fail:value=>{fail=value;}};}
test('existing six Municipal charts share the same 6200 counts and only five initial CSV requests',async()=>{
 const f=fixture(),q={year:'all',barangay:'all',age:'all',category:'morbidity'};
 const [kpi,profile,trend,distribution,breakdown,comparison]=await Promise.all(['kpi','stats','trend','disease-distribution','breakdown','year-comparison'].map(p=>f.read(p,q)));
 assert.equal(kpi.total,6200);assert.equal(kpi.months,45);assert.equal(kpi.diseases,10);assert.equal(kpi.barangays,7);
 assert.equal(profile.data.reduce((s,r)=>s+r.cases,0),6200);assert.equal(trend.data.reduce((s,r)=>s+r.cases,0),6200);assert.equal(distribution.data.reduce((s,r)=>s+r.count,0),6200);assert.equal(breakdown.barangays.reduce((s,r)=>s+r.cases,0),6200);
 assert.deepEqual(breakdown.ages,[]);assert.equal(comparison.through,'2026-09-30');assert.equal(f.count(),5);
 for(const item of comparison.data){const expected=aggregateDataset(rows,{year:String(item.year),disease:item.disease}).total;assert.equal(item.cases,expected);}
 await f.read('kpi',q);assert.equal(f.count(),5);
});
test('all seven barangays and four years match dataset exactly; trend disease selection is preserved',async()=>{
 const f=fixture();for(const barangay of [...new Set(rows.map(r=>r.Barangay))])for(const year of ['2023','2024','2025','2026']){const q={year,barangay};const d=aggregateDataset(rows,q);const k=await f.read('kpi',q);assert.equal(k.total,d.total);assert.equal(k.months,year==='2026'?9:12);}
 const t=await f.read('trend',{year:'2026',barangay:'Caliban',disease:'Influenza'});assert.equal(t.data.length,9);assert.equal(t.data.reduce((s,r)=>s+r.cases,0),aggregateDataset(rows,{year:'2026',barangay:'Caliban',disease:'Influenza'}).total);
});
test('failures are retryable, invalid dimensions refused, unknown chart rejected',async()=>{
 const f=fixture();f.fail(true);await assert.rejects(f.read('kpi',{}));f.fail(false);assert.equal((await f.read('kpi',{})).total,6200);
 await assert.rejects(f.read('kpi',{age:'18-59'}));await assert.rejects(f.read('stats',{category:'mortality'}));await assert.rejects(f.read('unknown',{}));await assert.rejects(f.read('year-comparison',{years:'2027'}));
});
test('month selection matches recorded dates across the dataset panels and live SQL scope',async()=>{
    const {analyticsFilters,caseWhere}=require('../services/mho-analytics');
    const {read}=fixture();
    const filters={year:'2026',month:'09',barangay:'Caliban',age:'all'};
    const expected=rows.filter(row=>row.Date==='2026-09'&&row.Barangay==='Caliban').reduce((sum,row)=>sum+row.Cases,0);
    const [kpi,stats,breakdown,distribution,trend,comparison]=await Promise.all(
        ['kpi','stats','breakdown','disease-distribution','trend','year-comparison'].map(panel=>read(panel,filters)));
    assert.equal(kpi.total,expected);
    assert.equal(stats.summary.total_cases,expected);
    assert.equal(breakdown.total_cases,expected);
    assert.equal(distribution.data.reduce((sum,row)=>sum+row.count,0),expected);
    assert.deepEqual(trend.data,[{period:9,cases:expected}]);
    assert.deepEqual(comparison,await read('year-comparison',{...filters,month:undefined}));
    const sameMonth=await read('year-comparison',{...filters,comparisonMonth:'10'});
    assert.equal(sameMonth.month,'10');
    assert.ok(sameMonth.data.length);
    assert.ok(sameMonth.years.includes(2026));
    assert.ok(!sameMonth.data.some(row=>row.year===2026));
    for (const row of sameMonth.data) {
        assert.equal(row.cases,aggregateDataset(rows,{year:String(row.year),month:'10',barangay:'Caliban',disease:row.disease}).total);
    }
    assert.equal((await read('kpi',{...filters,month:'10'})).total,0);
    const allYears={...filters,year:'all'};
    const allSeptembers=rows.filter(row=>row.Date.endsWith('-09')&&row.Barangay==='Caliban');
    const acrossYears=await read('trend',allYears);
    assert.equal(acrossYears.granularity,'annual');
    assert.equal(acrossYears.data.length,4);
    assert.equal(acrossYears.data.reduce((sum,row)=>sum+row.cases,0),allSeptembers.reduce((sum,row)=>sum+row.Cases,0));
    assert.match(caseWhere(analyticsFilters(allYears)).sql,/MONTH\(date_recorded\) = \?/);
    assert.deepEqual(caseWhere(analyticsFilters(allYears)).params,[9,'Caliban']);
    for(const invalid of [{month:'00'},{year:'2026',month:'13'},{year:'2026',month:['09']}]) {
        assert.throws(()=>analyticsFilters(invalid),{status:400});
        assert.throws(()=>aggregateDataset(rows,invalid),{status:400});
    }
    const december=analyticsFilters({year:'2026',month:'12'});
    assert.deepEqual(caseWhere(december).params,['2026-12-01','2027-01-01']);
    assert.deepEqual(caseWhere(december,{includeYear:false}).params,[]);
});

test('MHO organizes descriptive panels into four views and keeps Predictions',()=>{
    const html=fs.readFileSync(require('node:path').join(__dirname,'../../mho.html'),'utf8');
    for (const id of ['descriptive-heatmap','descriptive-season','descriptive-diseases','descriptive-years',
        'descriptive-barangays','descriptive-matrix','descriptive-share-scope','descriptive-trends']) assert(html.includes('id="'+id+'"'),id);
    assert.match(html, /id="mho-descriptive-title">Mun\. Analytics<\/h1>/);
    assert.match(html, /data-forecast-board="mho"/);
    const analytics=html.slice(html.indexOf('id="view-analytics"'),html.indexOf('id="daily-bhw-template"'));
    assert.equal((analytics.match(/<select\b/g)||[]).length,4);
    assert.doesNotMatch(analytics,/dashboard barangay|Same as page filter/i);
    assert.equal((analytics.match(/class="mho-chart-takeaway"/g)||[]).length,10);
    assert.doesNotMatch(analytics, /How to read these charts|Export CSV|descriptive-export/);
    for (const [chart, note] of [['trajectory','trajectory'], ['stats','stats'], ['year-table','year-table'], ['season','heatmap'], ['diseases','diseases'], ['years','years'], ['barangays','barangays'], ['matrix','matrix'], ['trends','trends']]) {
        const panel = analytics.slice(analytics.indexOf('id="descriptive-' + chart + '"'));
        const footer = panel.slice(0, panel.indexOf('</footer>'));
        assert.match(footer, /<footer class="mho-descriptive-panel-body mho-descriptive-reading"/);
        assert.ok(footer.includes('id="descriptive-' + note + '-takeaway"'));
    }
    assert.equal((analytics.match(/role="tab"/g)||[]).length,4);
    assert.equal((analytics.match(/role="tabpanel"/g)||[]).length,4);
    assert.match(analytics, /class="mho-descriptive-source-label">Historical study dataset<\/span>/);
    assert.match(analytics, /Select a barangay name for its full disease breakdown/);
    assert.doesNotMatch(analytics, /<details|<summary|data-lucide="chevron/);
    assert.doesNotMatch(html, /id="(?:analytics-scope|stat-risk|stat-total|descriptive-source|dataset-analytics)"|Export Filtered CSV|Display Metric|Dataset Audit/);
});

test('descriptive selection uses the historical dataset and keeps uncovered months distinct from zero cases',async()=>{
    const vm=require('node:vm'),path=require('node:path');
    const elements=new Map();
    const get=id=>{
        if(!elements.has(id))elements.set(id,{value:'all',innerHTML:'',textContent:'',children:[],options:[{}],events:{},attributes:{},classList:{contains:()=>false},add(){},
            setAttribute(name,value){this.attributes[name]=value;},focus(){},
            replaceChildren(){this.children=[];this.innerHTML="";},addEventListener(name,fn){this.events[name]=fn;},querySelector(){return {getContext(){return {};}};},contains:()=>false});
        return elements.get(id);
    };
    const chartConfigs=[];
    const dialogs=[];

    const window={addEventListener(){}};
    const history=descriptiveDataset();
    const document={getElementById:get,addEventListener(){},querySelector:()=>null};
    const scope={window,document,Swal:{fire: options => dialogs.push(options)},setInterval:()=>1,URLSearchParams,Intl,Date,Option:class{},Chart:class{constructor(_ctx,config){chartConfigs.push(config);}},
        fetch:async url=>{
            assert.equal(url,'/api/mho/descriptive-analytics');
            return {ok:true,json:async()=>({success:true,...history})};
        }};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../assets/js/mho/mho-analytics.js'),'utf8'),scope);
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(get('descriptive-summary').innerHTML, /6,450/);
    assert.match(get('descriptive-summary').innerHTML, /Jan–Nov 2025 vs. 2026/);
    assert.match(get('descriptive-status').textContent, /47 covered months/);
    assert.match(get('descriptive-summary').innerHTML, /Median monthly cases<\/span><strong>138<\/strong><small>SD · 16\.2 cases/);
    assert.match(get('descriptive-stats').innerHTML, /All study diseases.*47.*6,450/s);
    get('descriptive-tab-overview').events.keydown({key:'ArrowRight',preventDefault(){}});
    assert.equal(get('descriptive-tab-seasonality').attributes['aria-selected'],'true');
    assert.equal(get('descriptive-view-overview').hidden,true);
    assert.equal(get('descriptive-view-seasonality').hidden,false);
    assert.match(get('descriptive-heatmap-takeaway').textContent, /190 cases in August 2023/);
    assert.match(get('descriptive-trajectory-takeaway').textContent, /peak was 190 cases in August 2023.*November 2026 had 118 cases, down from 132 cases in October 2026/);
    assert.match(get('descriptive-stats-takeaway').textContent, /median was 138 cases.*middle half/);
    assert.match(get('descriptive-year-table-takeaway').textContent, /Cough had the highest count in January–November 2026 at 348 cases/);
    assert.match(get('descriptive-season-takeaway').textContent, /January–November.*highest monthly average/);
    assert.match(get('descriptive-diseases-takeaway').textContent, /Cough.*1,421 cases.*22%/);
    assert.match(get('descriptive-years-takeaway').textContent, /1,450 cases in January–November 2026/);
    assert.match(get('descriptive-barangays-takeaway').textContent, /Blumentritt.*947 cases/);
    assert.match(get('descriptive-matrix-takeaway').textContent, /219 cases for Cough in Blumentritt/);
    const trendNotes = get('descriptive-trends').innerHTML;
    assert.equal((trendNotes.match(/class="mho-card-takeaway"/g) || []).length, 10);
    assert.match(trendNotes, /Monthly counts ranged from 23 to 37 cases\. In November 2026, cases fell from 33 to 30\./);
    const matrix = get('descriptive-matrix').innerHTML;
    assert.match(matrix, /<tfoot>.*1,421.*6,450.*<\/tfoot>/s);
    assert.equal((matrix.match(/data-matrix-place=/g)||[]).length,7);
    assert.match(matrix, /data-matrix-place="Salvacion" aria-haspopup="dialog"/);
    assert.match(get('descriptive-share-scope').textContent, /All study diseases/);
    assert.match(get('descriptive-years').innerHTML, /^<div class="mho-descriptive-chart mho-year-comparison-chart">/);
    assert.doesNotMatch(get('descriptive-years').innerHTML, /mho-descriptive-chart-scroll/);
    const yearly = () => chartConfigs.filter(config=>config.type==='bar').at(-1);
    assert.equal(yearly().data.labels.length,10);
    assert.equal(yearly().data.datasets.length,4);
    assert.equal(yearly().options.scales.x.ticks.maxRotation,0);
    const resizeConfig = yearly();
    resizeConfig.options.onResize({config: resizeConfig}, {width: 510});
    assert.equal(resizeConfig.options.indexAxis, 'y');
    assert.equal(resizeConfig.options.scales.y.ticks.callback(0).join(' '), resizeConfig.data.labels[0]);
    resizeConfig.options.onResize({config: resizeConfig}, {width: 900});
    assert.equal(resizeConfig.options.indexAxis, 'x');
    for (const [index, disease] of yearly().data.labels.entries()) {
        const label = yearly().options.scales.x.ticks.callback(index);
        assert.equal(label.join(' '),disease);
    }
    const dashboard = get('descriptive-summary').innerHTML;
    const click = dataset => {
        const button={dataset,closest:()=>({querySelectorAll:()=>[]})};
        get('descriptive-results').events.click({target:{closest:()=>button}});
    };
    click({disease:'Cough'});
    assert.equal(yearly().data.labels.join(','),'Cough');
    assert.match(get('descriptive-years-takeaway').textContent, /^Cough had /);
    assert.match(get('descriptive-trajectory-takeaway').textContent, /November 2026 had 30 cases, down from 33 cases/);
    assert.match(get('descriptive-summary').innerHTML,/1,421/);
    assert.equal(get('descriptive-disease').value,'Cough');
    assert.match(get('descriptive-share-scope').textContent, /Cough/);
    assert.match(get('descriptive-barangays').innerHTML, /Blumentritt.*219.*15\.4%/s);
    click({disease:'Cough'});
    assert.match(get('descriptive-share-scope').textContent, /All study diseases/);
    assert.equal(get('descriptive-summary').innerHTML,dashboard);
    assert.equal(get('descriptive-disease').value,'all');
    click({barangay:'Blumentritt'});
    const distribution = get('descriptive-barangays').innerHTML;
    assert.match(distribution, /data-barangay="Blumentritt"\s+aria-haspopup="dialog" data-selected="true"/);
    assert.equal(dialogs[0].titleText, 'Blumentritt');
    assert.match(dialogs[0].html, /947.*14\.7%/s);
    assert.match(dialogs[0].html, /Cases by disease/);
    click({disease:'URTI',barangay:'Caliban'});
    assert.match(get('descriptive-share-scope').textContent, /URTI/);
    assert.match(get('descriptive-barangays').innerHTML, /data-barangay="Caliban"\s+aria-haspopup="dialog" data-selected="true"/);
    assert.equal(yearly().data.labels.length,10);
    assert.equal(dialogs.at(-1).titleText,'Caliban');
    assert.match(dialogs.at(-1).html,/URTI/);
    assert.equal(get('filter-barangay').value,'all');
    get('filter-year').value='2023';get('filter-month').value='11';get('filter-barangay').value='Blumentritt';
    get('filter-year').events.change();
    assert.equal(yearly().data.labels.length,10);
    assert.match(get('descriptive-summary').innerHTML, /<strong>18<\/strong>/);
    assert.match(get('descriptive-summary').innerHTML, /SD · Unavailable/);
    assert.match(get('descriptive-trends').innerHTML,/Cough/);
    assert.equal((get('descriptive-trends').innerHTML.match(/mho-descriptive-trend-title/g)||[]).length,10);
    get('filter-year').value='2026';
    get('filter-barangay').value='all';
    for (const [month, cases] of [['10', 132], ['11', 118]]) {
        get('filter-month').value=month;
        window.updateDynamicChart();
        assert.ok(get('descriptive-summary').innerHTML.includes('<strong>' + cases + '</strong>'));
        assert.match(get('descriptive-trajectory-takeaway').textContent, /one covered month/);
        assert.match(get('descriptive-stats-takeaway').textContent, /at least two months/);
        assert.match(get('descriptive-season-readout').textContent, /2026 count is synthetic/);
    }
    get('filter-month').value='12';
    window.updateDynamicChart();
    assert.match(get('descriptive-status').textContent,/No historical coverage/);
    for (const name of ['diseases', 'barangays', 'matrix', 'trajectory', 'stats']) {
        assert.equal(get('descriptive-' + name + '-takeaway').textContent, 'No historical coverage for this period.');
    }
    assert.match(get('descriptive-summary').innerHTML, /<strong>—<\/strong>/);
    assert.match(get('descriptive-year-table-takeaway').textContent, /No historical coverage for December 2026/);
    assert.equal((get('descriptive-matrix').innerHTML.match(/class="mho-heatmap-missing"/g)||[]).length,70);
    assert.match(get('descriptive-heatmap').innerHTML, /aria-label="November · 2023 · 141 cases"[^>]*>141<\/button>/);
    assert.match(get('descriptive-heatmap').innerHTML, /data-heat-readout/);
    for (const id of ['descriptive-heatmap','descriptive-matrix','descriptive-season','descriptive-years','descriptive-trends']) {
        assert.doesNotMatch(get(id).innerHTML, /<details|View chart data|View exact counts/);
    }
    assert.match(get('descriptive-trends').innerHTML, /Latest · November 2026/);
    assert.match(get('descriptive-trends').innerHTML, /Peak · /);
    assert.match(get('descriptive-season-readout').textContent, /2023/);
    get('descriptive-median-details').onclick();
    assert.equal(dialogs.at(-1).titleText, 'Median monthly cases');
    assert.match(dialogs.at(-1).html, /no covered months.*at least two covered months/s);
    get('descriptive-reset').events.click();
    get('descriptive-median-details').onclick();
    assert.match(dialogs.at(-1).html, /138 cases across 47 covered months.*16\.2 cases/s);
    get('descriptive-stats-guide').onclick();
    assert.match(dialogs.at(-1).html, /6,450 cases ÷ 47 covered months gives a mean of 137\.2 cases per month/);
    assert.match(dialogs.at(-1).html, /<dt>Q1<\/dt>.*<dt>Q3<\/dt>/s);
});
