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
