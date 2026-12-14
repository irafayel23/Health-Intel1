const test=require('node:test');
const assert=require('node:assert/strict');
const D=require('../services/monthly-data');
const H=require('../services/forecast-horizons');
test('Published comparisons are role restricted',()=>{
    const {rules}=require('../middleware/access-control');
    for(const role of ['admin','mho','bhw']){
        const path='/'+role+'/operational-predictions/compare/'+'a'.repeat(36);
        const entry=rules.find(([method,route])=>method==='GET'&&route.test(path));
        assert.deepEqual(entry?.[2],role==='bhw'?undefined:[role]);
    }
});
test('Only score confirmed outcomes, keeping missing forecasts separate',()=>{
    const rows=D.BARANGAYS.map(barangay=>({barangay,confirmed:true,counts:{Cough:3}}));
    const forecast=rows.map(({barangay},i)=>({barangay,disease:'Cough',prediction:i?2:null}));
    const score=()=>H.outcomesFor('2026-11',forecast,rows,'2026-10-20T00:00:00Z');
    assert.equal(score().rows[0].absolute_error,null);
    assert.equal(score().rows[1].absolute_error,1);
    delete rows[3].counts.Cough;
    assert.equal(score().status,'awaiting_confirmation');
    rows[3].counts.Cough=0;
    assert.equal(score().rows[3].actual,0);
    rows[2].confirmed=false;
    assert.equal(score().status,'awaiting_confirmation');
});

test('validation benchmarks compare only complete matched pairs and retain verified zeros',()=>{
    const views = {};
    const rows = [0,1,2].map(i=>{
        views[H.keyFor('A',String(i))]={dates:['2025-12','2026-11'],history:[i===1?null:2,0]};
        return {disease:'A',barangay:String(i),actual:0,prediction:i===2?null:1};
    });
    const compare = rows=>H.matchedErrors(rows,views,'2026-11','2025-12');
    const result=compare(rows);
    assert.equal(result.count,1);
    assert.deepEqual(result.forecast,{MAE:1,RMSE:1});
    assert.deepEqual(result.seasonal,{MAE:2,RMSE:2});
    assert.deepEqual(result.last,{MAE:0,RMSE:0});
    assert.equal(compare(rows.slice(1)),null);
});
