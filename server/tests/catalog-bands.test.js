'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {level,validate,baseline,catalog,forPeriods}=require('../services/catalog-bands');
const {DISEASES,BARANGAYS,currentMonth}=require('../services/monthly-data');
const rule={moderate:3,high:6,effective:currentMonth(),source:'Local review'};
test('Each study disease uses inclusive monthly boundaries and optional weekly references',()=>{
    for(const name of DISEASES){
        const b=baseline(name);
        assert.ok(b);
        assert.equal(level(b.moderate-1,b),'Low');
        assert.equal(level(b.moderate,b),'Moderate');
        assert.equal(level(b.high-1,b),'Moderate');
        assert.equal(level(b.high,b),'High');
        assert.equal(level(null,b),'Unclassified');
    }
    assert.equal(level(12,baseline('Extra')),'Unclassified');
});
test('Invalid bands and incomplete sources cannot be saved',()=>{
    assert.equal(validate(rule).weeklyHigh,null);
    for(const bad of [{moderate:0},{moderate:1.5},{high:3},{weeklyHigh:2},{source:''},{effective:'2023-02'}]){
        assert.throws(()=>validate({...rule,...bad}));
    }
});
test('Past periods retain previous rules and author is restricted to history',async()=>{
    const db={execute:async sql=>sql.includes('FROM disease_registry')?[[{id:1,name:'Cough'}]]:[[{...rule,disease_id:1,author:'fixture'}]]};
    assert.equal((await catalog(db,'2023-01'))[0].bands.moderate,20);
    assert.equal((await catalog(db))[0].bands.moderate,3);
    assert.equal((await catalog(db))[0].bands.author,undefined);
    assert.equal((await catalog(db,undefined,true))[0].history.length,2);
});
const {preparedness,tasksForBand}=require('../../assets/js/mho/mho-action-guidance');
const D=require('../services/monthly-data');


test('Ten distinct checklists at each volume level and correct boundary handling',()=>{
    const rule={moderate:20,high:40};
    const actions=new Set();
    for(const name of D.DISEASES){
        for(const [n,band] of [[19,'Low'],[20,'Moderate'],[39,'Moderate'],[40,'High']]){
            const plan=preparedness(name,n,rule);
            assert.equal(plan.band,band);
            assert.deepEqual(tasksForBand(name,plan.band),plan.tasks);
            assert.equal(plan.tasks.length,3);
            assert.ok(plan.tasks.every(task=>typeof task==='string' && task.trim().length>15));
            assert.equal(plan.action,plan.tasks.join(' '));
            actions.add(plan.action);
        }
    }
    assert.equal(actions.size,30);
    assert.equal(preparedness('Cough',null,rule),null);
    assert.equal(preparedness('Cough',30,null).band,'Unclassified');
    assert.match(preparedness('New category',35,rule).action,/No disease-specific/);
});

test('Preparing an existing threshold table only needs read privileges', async () => {
    const {prepare} = require('../services/catalog-bands');
    const calls = [];
    const db = {
        async execute(sql, params) {
            calls.push(params);
            assert.match(sql, /information_schema\.TABLES/i);
            return [[{exists: 1}]];
        },
    };
    await prepare(db);
    assert.deepEqual(calls, [['disease_band_versions']]);
});

test('catalog planning keeps modeled history and adds active diseases without predictions',async()=>{
    const db={execute:async sql=>[sql.includes('FROM disease_registry')?[
        {id:1,name:'Extra',status:'Active',is_archived:0},
        {id:2,name:'Archived',status:'Archived',is_archived:1},
        {id:3,name:'Historical',status:'Archived',is_archived:1}
    ]:[]]};
    const result=await forPeriods(db,['2027-01'],new Set(['Cough','Historical']));
    assert.deepEqual(Object.keys(result['2027-01']).sort(),['Cough','Extra','Historical']);
    assert.equal(result['2027-01'].Extra,null);
});
