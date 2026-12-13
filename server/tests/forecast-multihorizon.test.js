'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const vm = require('node:vm');
const D = require('../services/monthly-data');
const H = require('../services/forecast-horizons');
const CMP = require('../services/operational-cmp');
const { createForecastDemo } = require('../services/forecast-overview');
const baseline = require('../data/seasonal-sarima-6200/snapshot.json');
const q1 = require('../data/mho-study-predictions-2027-q1.json');
const studyTrace = require('../../assets/js/shared/sarima-study-traces-2027-q1.json');
const extension = require('../data/seasonal-sarima-6200/multihorizon-demo.json');
const access = require('../middleware/access-control');
const sample = createForecastDemo();

test('verified demo has all 70 scopes and 280 estimates, with the exact primary baseline and research metrics', () => {
    const normal = sample('demo');
    const delayed = sample('delayed');
    assert.equal(normal.rows.length, 70);
    assert.equal(delayed.rows.length, 70);
    const wanted = [[626,563,.492066],[625,556,.542424],[626,549,.552405],[627,548,.562377]];
    for (const [index, [available,hits,mae]] of wanted.entries()) {
        const h = index+1;
        const rows = normal.rows.flatMap(r => r.performance.find(p => p.horizon===h).rows);
        const result = require('../services/seasonal6200-sarima-demo').metrics(rows);
        assert.equal(result.attempted,630);
        assert.equal(result.available,available);
        assert.equal(result.within_tolerance_hits,hits);
        assert.ok(Math.abs(result.MAE-mae)<1e-6);
    }
    for (const [i,row] of normal.rows.entries()) {
        const other = delayed.rows[i];
        const original = baseline.scopes.find(s => s.disease===row.disease&&s.barangay===row.barangay);
        const expected = extension.rows.find(s => s.disease===row.disease&&s.barangay===row.barangay);
        assert.equal(row.estimates[0].mean,original.outputs.at(-1).sarima.prediction);
        assert.deepEqual([...row.estimates,...other.estimates].map(r => r.mean),[1,2,3,2,3,4].map(h => expected.estimates[h]));
        assert.equal(other.history.at(-1).month,'2026-09');
        assert.equal(other.estimates.at(-1).target,'2027-01');
    }
    const late = sample('delayed','Salvacion','2027-01');
    assert.deepEqual(late.rows[0].estimates.map(e=>e.status),['available','outside','outside']);
    assert.ok(late.rows.every(r => r.estimates.slice(1).every(e=>e.mean===null&&e.probability===null)));
});

test('the previous-month cell reuses Horizon 1 and keeps the missing month out of actual history', () => {
    const normal = sample('demo', 'Alegria');
    const delayed = sample('delayed', 'Alegria');
    assert.equal(normal.previous_target, null);
    assert.deepEqual(delayed.previous_target, { ...normal.targets[0], previous: true });
    assert.equal(delayed.previous_target.target, delayed.missing);
    assert.deepEqual(delayed.targets.map(target => target.horizon), [2, 3, 4]);
    for (const [index, row] of delayed.rows.entries()) {
        assert.deepEqual(row.previous_estimate, normal.rows[index].estimates[0]);
        assert.ok(!row.history.some(observation => observation.month === delayed.missing));
    }
});

test('planning rules use the selected forecast month and leave missing comparisons unavailable', () => {
    const { prediction } = require('../../assets/js/mho/mho-action-guidance');
    const view = { disease: 'Cough', barangay: 'Alegria', production: { 1: { target: '2026-10' } } };
    const original = prediction(view, 4.48, 0);
    assert.deepEqual(original.map(rule => rule.id), ['R2', 'R3', 'R5']);
    assert.match(original[0].reason, /October 2026/);
    const later = prediction(view, 4.56, undefined, '2026-12');
    assert.deepEqual(later.map(rule => rule.id), ['R2']);
    assert.match(later[0].reason, /December 2026/);
    assert.match(later[0].action, /Alegria/);
    assert.deepEqual(prediction(view, null, undefined, '2026-12'), []);
});

test('internal demo scoping remains intact and predictive endpoints authorize Admin and MHO only', () => {
    for (const barangay of D.BARANGAYS) {
        const board = sample('delayed', barangay);
        assert.equal(board.barangay, barangay);
        assert.equal(board.rows.length, 10);
        assert.ok(board.rows.every(row => row.barangay===barangay));
    }
    for (const role of ['admin','mho']) {
        const url='/'+role+'/operational-predictions/overview';
        assert.deepEqual(access.rules.find(([method, regex]) => method==='GET'&&regex.test(url))[2],[role]);
    }
    assert.equal(access.rules.some(([method, pattern])=>method==='GET'&&pattern.test('/bhw/operational-predictions/overview')),false);
});

test('target-month comparisons require complete reports and preserve the original issued estimate', () => {
    const forecast=[{disease:'Cough',barangay:'Alegria',horizon:3,prediction:1.75}];
    const reports=D.BARANGAYS.map(barangay=>({barangay,confirmed:true,pending:0,counts:{Cough:0}}));
    assert.deepEqual(H.outcomesFor('2026-12',forecast,reports.slice(1),'2026-10-10Z').rows,[]);
    assert.equal(H.outcomesFor('2026-12',forecast,reports,'2027-01-02Z').status,'no_prior_issue');
    const comparison=H.outcomesFor('2026-12',forecast,reports,'2026-10-10Z');
    assert.equal(comparison.status,'issued_before_target');
    assert.deepEqual(comparison.rows[0],{...forecast[0],actual:0,absolute_error:1.75,within_tolerance:false});
});

test('new probability versions bind four separate histories to their exact horizons and targets', () => {
    const input={forecast_format:H.FORMAT,policy_sha256:'policy',cutoff:'2026-09',target:'2026-10'};
    const fit={usable:true,prediction:1,forecast_steps:[null,...[2,3,4].map(h=>({horizon:h,prediction:h,raw_prediction:h,lower:0,upper:8}))]};
    const output={scopes:[{disease:'Cough',barangay:'Alegria',history:[1,2,4,5,6,7],outputs:[{n:2,sarima:fit},{n:3,sarima:fit},{n:4,sarima:fit},{n:5,sarima:fit}]}]};
    const forecasts=Object.fromEntries(H.HORIZONS.map(h=>[h,{prediction:h,actual_model:'SARIMA'}]));
    const verified={input,output,result:{views:{[H.keyFor('Cough','Alegria')]:{production:forecasts}}}};
    const pairs=CMP.earlierPairs(verified);
    assert.deepEqual(pairs.map(r=>r.prior_pairs.map(p=>p.y)),[[4,5,6,7],[5,6,7],[6,7],[7]]);
    const packet={schema:2,binding:CMP.binding('fixture',verified),review:{genuine_history_reviewed:true,outcomes_unknown:true,reviewed_by:'Admin fixture',reviewed_at:'2026-10-12T00:00:00Z'},rows:pairs.map(r=>({disease:r.disease,barangay:r.barangay,horizon:r.horizon,target:r.target,mean:r.mean,reason:'insufficient_prior_prediction_pairs'}))};
    CMP.validatePacket(packet,'fixture',verified);
    packet.rows[2].target='2026-11';
    assert.throws(()=>CMP.validatePacket(packet,'fixture',verified),/target/);
});

test('frozen baseline artifacts still match the issued research manifests', () => {
    for(const [dir,file,hash] of [
        ['seasonal-sarima-6200','snapshot.json','bf574e642abdee4813b08d62179daf693c3929d56646afd5d099ed966bb561ac'],
        ['seasonal-sarima-6200','SYNTHETIC_monthly.csv','49b4ca92eff35bc574b61f46cde982a35b4d843b84d71228158e1941829c84e7'],
        ['conditional-cmp-6200','results.json','bcce83fde73fd60017d3a6c5e2c61b8e0bc3b54ded8963c4a68a21a716d4a9e4']
    ]) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(require.resolve('../data/'+dir+'/'+file))).digest('hex'),hash);
});


test('automatic viewer selection replays the demo only with an opt-in and no published version', async () => {
    const { registerMonthlyPredictionRoutes } = require('../routes/monthly-prediction-routes');
    const routes = new Map();
    const app = { get: (url, handler) => routes.set(url, handler), post() {} };
    const code = 'OPERATIONAL_PREDICTIONS_UNPUBLISHED';
    const unavailable = Object.assign(new Error('Unpublished'), { status: 409, code });
    const broken = Object.assign(new Error('Integrity check failed'), { status: 409 });
    const { windowFrom } = require('../services/forecast-horizons');
    const published = { status: 'published', cutoff: '2026-10', targets: windowFrom('2026-10','2026-11') };
    const saved = Object.fromEntries(['NODE_ENV','HOST','ENABLE_SARIMA_DEMO','ENABLE_LOCAL_FORECAST_REPLAY'].map(key => [key,process.env[key]]));
    let result = unavailable;
    const service = { overview: async () => {
        if (result instanceof Error) throw result;
        return result;
    } };
    const db = { execute: async () => [[{ name: 'Alegria' }]] };
    async function load(role, source = 'auto', userRole = role) {
        let response;
        const res = { set() {}, status() { return this; }, json(value) { response = value; } };
        const request = { user: { role: userRole, barangay_id: 1 }, query: { source } };
        await routes.get('/api/' + role + '/operational-predictions/overview')(request, res);
        return response;
    }
    try {
        process.env.NODE_ENV = 'production';
        process.env.ENABLE_SARIMA_DEMO = 'true';
        registerMonthlyPredictionRoutes(app, db, service);
        const mho = (await load('mho')).data;
        assert.equal(mho.status, 'demonstration');
        assert.equal(mho.cutoff, '2026-11');
        assert.equal(mho.issued, null);
        assert.deepEqual(mho.targets.map(({target,horizon}) => [target,horizon]), [['2026-12',1],['2027-01',2],['2027-02',3]]);
        assert.equal(mho.rows.length, 70);
        assert.equal(mho.rows.flatMap(row => row.estimates).filter(estimate =>
            Number.isFinite(estimate.mean) && Array.isArray(estimate.probability?.distribution)).length, 210);
        for (const [index, row] of mho.rows.entries()) {
            const saved = q1.rows[index];
            const december = studyTrace.rows[row.disease + '|' + row.barangay].steps[0];
            assert.equal(row.estimates[0].mean, Math.max(0, december.mean));
            const p = row.estimates[0].probability;
            const mass = p.distribution;
            assert.equal(p.count, Math.round(december.mean));
            assert.equal(p.exact, mass[p.count] || 0);
            assert.ok(Math.abs(mass.reduce((total, value) => total + value, 0) - 1) < 1e-8);
            assert.ok(Math.abs(mass.reduce((total, value, count) => total + count * value, 0) - december.mean) < 1e-8);
            assert.ok(p.range95[0] <= p.range80[0] && p.range95[1] >= p.range80[1]);
            assert.ok(p.nu > 0);
            assert.deepEqual(row.estimates.slice(1), saved.estimates.slice(0, 2));
            assert.deepEqual(row.history, saved.history);
            assert.deepEqual(row.performance, saved.performance);
        }
        assert.equal((await load('bhw')).success,false);

        const mhoStudy = (await load('mho')).data;
        const adminStudy = (await load('admin', 'demo')).data;
        assert.deepEqual(adminStudy, mhoStudy);
        assert.deepEqual(adminStudy.targets.map(row => row.target), ['2026-12', '2027-01', '2027-02']);
        assert.equal(adminStudy.rows.length, 70);
        assert.equal((await load('admin', 'demo', 'mho')).success, false);

        result = published;
        for (const response of [await load('mho'), await load('admin', 'published')]) {
            const { planningBands, ...forecast } = response.data;
            assert.deepEqual(forecast, published);
            assert.deepEqual(Object.keys(planningBands).sort(), published.targets.map(t => t.target));
            for (const bands of Object.values(planningBands)) {
                assert.ok(bands.Cough.moderate < bands.Cough.high);
            }
        }
        assert.deepEqual((await load('admin', 'demo')).data, mhoStudy);
        result = broken;
        assert.equal((await load('mho')).success, false);
        result = unavailable;
        process.env.ENABLE_SARIMA_DEMO = 'false';
        assert.equal((await load('mho')).code, code);

        process.env.NODE_ENV = 'development';
        process.env.HOST = '127.0.0.1';
        process.env.ENABLE_LOCAL_FORECAST_REPLAY = 'true';
        const local = await load('mho');
        assert.deepEqual(local.data.targets, mho.targets);
        assert.deepEqual(local.data.rows, mho.rows);

        result = published;
        for (const role of ['mho','admin']) {
            assert.equal((await load(role,role==='admin'?'published':'auto')).data.status, 'published');
            assert.deepEqual((await load(role,role==='admin'?'published':'auto')).data.targets.map(row => row.target), ['2026-11','2026-12','2027-01']);
        }
        result = broken;
        assert.equal((await load('mho')).success, false);
        result = unavailable;
        process.env.ENABLE_LOCAL_FORECAST_REPLAY = 'false';
        assert.equal((await load('mho')).code, code);
    } finally {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
});

test('April preview requires a later completed cutoff and fits within four months', () => {
    const { previewPredictionStart, MIXED } = require('../services/monthly-data');
    const { windowFrom } = require('../services/forecast-horizons');
    const cutoff='2026-12';
    const first=previewPredictionStart(cutoff,MIXED,'2027-02');
    assert.deepEqual(windowFrom(cutoff,first).map(target=>[target.target,target.horizon,target.outside]),[
        ['2027-02',2,false],['2027-03',3,false],['2027-04',4,false]
    ]);
    assert.throws(()=>previewPredictionStart('2026-11',MIXED,'2027-02'),/one or two months/);
    assert.throws(()=>previewPredictionStart(cutoff,'operational','2027-02'),/preview prediction window/);
    assert.equal(previewPredictionStart(cutoff,MIXED,'2027-01'),undefined);
});

test('issued COM-Poisson scores use only observations with saved distributions',()=>{
    const {scoreOutcomes}=require('../services/operational-cmp');
    const row={disease:'Cough',barangay:'Alegria',horizon:2,positive:.75,range80:[0,2],range95:[0,2],probabilities:[.25,.5,.25]};
    const outcome={disease:'Cough',barangay:'Alegria',actual:1};
    const result=scoreOutcomes({rows:[row]},2,[outcome,{...outcome,barangay:'Minoyan'}]);
    assert.deepEqual(result,{count:1,brier_positive:.0625,log_loss:Math.log(2),zero_probability:0,rps:.125,coverage80:1,coverage95:1});
    assert.equal(scoreOutcomes({rows:[row]},1,[outcome]),null);
    assert.equal(scoreOutcomes({rows:[row]},2,[{...outcome,actual:4}]).zero_probability,1);
});
