const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../../assets/js/mho/mho-walkins.js'),'utf8');
const marker="form.addEventListener('submit',async event=>{";
const body=source.slice(source.indexOf(marker)+marker.length,source.lastIndexOf('        });'));
async function submit(result,ok=true,{changes={},invalidCondition=false,activeReferral=null}={}){
    const popups=[],statuses=[],payloads=[],destinations=[];
    const input={hidden:false,querySelector:()=>null,dispatchEvent(){}};
    const values={'walkin-last':'Fixture','walkin-first':'Test','walkin-purok':'Test zone','walkin-date':'2026-10-30','walkin-age':'26','walkin-barangay':'1',...changes};
    const context={patientPicker:null,step:3,isSaving:false,save:{disabled:false},optionsReady:true,returnCase:null,openVersion:0,activeReferral,draftEdited:false,
        returning:()=>values['walkin-nature']==='Follow-up visit',
        clearFieldErrors(){},value:id=>values[id]||'',field:()=>input,
        fail:(_id,message)=>{throw Error(message);},HealthIntelDate:{parseBirthdate:()=> '2000-01-01'},todayInManila:()=> '2026-10-30',
        consultation:()=>{if(invalidCondition)throw Object.assign(Error('Select a condition or enter its reported wording and source.'),{field:'walkin-disease'});return {
            condition:{disease:'Cough'},
            visit:{transaction_mode:values['walkin-transaction']||'Walk-in',
                case_id:values['walkin-nature']==='Follow-up visit'?123:null}
        };},api:'http://fixture.invalid',
        fetch:async(_url,request)=>{payloads.push(JSON.parse(request.body));return {ok,json:async()=>result};},form:{reset(){}},date:{},Event:class{},
        updateAge(){},renderCategories(){},visitFields(){},scheduleMatches(){},loadRecent:async()=>{},
        routeFollowup:mode=>destinations.push(mode),
        showStatus:(...args)=>statuses.push(args),fieldError(){},Swal:{fire:args=>{popups.push(args);return Promise.resolve({isConfirmed:true});}},window:{dispatchEvent(){},HealthIntelModal:{close(){}}}};
    await vm.runInNewContext(`(async event=>{${body}})`,context)({preventDefault(){}});
    return {popups,statuses,payloads,destinations,save:context.save,activeReferral:context.activeReferral};
}
test('MHO confirms a saved new case and preserves pending-review wording',async()=>{
    const r=await submit({success:true,id:123,review_status:'Pending'});
    assert.equal(r.popups.length,1);assert.equal(r.popups[0].icon,'success');assert.match(r.popups[0].text,/#REC-123/);assert.match(r.popups[0].text,/appears in Condition Classification/);
});
test('MHO fixes follow-up arrival to Walk-in or linked Referral and keeps manual referrals for new assessments',()=>{
    const visitFields=source.slice(source.indexOf('    function visitFields()'),source.indexOf('    function scheduleMatches()'));
    for(const [nature,activeReferral,arrival,editable] of [
        ['Follow-up visit',null,'Walk-in',false],
        ['Follow-up visit',{id:14,concern:'Synthetic referral'},'Referral',false],
        ['New consultation/case',null,'Referral',true]
    ]){
        const fields=new Map();
        const field=id=>{
            if(!fields.has(id))fields.set(id,{dataset:{},value:'Referral'});
            return fields.get(id);
        };
        vm.runInNewContext(visitFields+'visitFields()',{
            field,activeReferral,returnCase:null,value:()=>nature,updateComparison(){},
            returning:()=>nature==='Follow-up visit',updateSummary(){}
        });
        assert.equal(field('walkin-transaction').value,arrival);
        assert.equal(field('walkin-transaction').disabled,!editable);
        assert.equal(field('walkin-linked-transaction-field').hidden,editable);
        assert.equal(field('walkin-referral-fields').hidden,arrival==='Walk-in');
        assert.equal(field('walkin-referral-reason').required,editable);
        assert.equal(field('walkin-referral-reason').readOnly,Boolean(activeReferral));
    }
});
test('MHO routes a saved follow-up by its arrival method and retains the original case',async()=>{
    for (const mode of ['Walk-in','Referral']) {
        const activeReferral=mode==='Referral'?{id:14}:null;
        const changes={'walkin-nature':'Follow-up visit','walkin-transaction':mode};
        const r=await submit({success:true,id:123,new_case:false},true,{changes,activeReferral});
        assert.equal(r.payloads[0].intake_id,activeReferral?.id);
        assert.deepEqual(r.destinations,[mode]);
        assert.equal(r.payloads[0].visit.case_id,123);
        assert.equal(r.popups[0].titleText,'Assessment saved');assert.match(r.popups[0].text,/totals are unchanged/);
    }
});
test('MHO attaches the referral ID to the clinical submission and clears it after success',async()=>{
    const result=await submit({success:true,id:123},true,{activeReferral:{id:14}});
    assert.equal(result.payloads[0].intake_id,14);
    assert.equal(Object.hasOwn(result.payloads[0], 'severity'), false);
    assert.equal(result.activeReferral,null);
});
test('MHO never shows success for an HTTP failure or unsuccessful save',async()=>{
    for(const [result,ok] of [[{success:false,error:'Save rejected'},false],[{success:false,error:'Save rejected'},true]]){
        const r=await submit(result,ok);assert.equal(r.popups.length,0);assert.equal(r.statuses.at(-1)[1],'error');assert.equal(r.save.disabled,false);
    }
});

test('MHO final Save does not submit until all required earlier fields and condition are complete',async()=>{
 for(const id of ['walkin-last','walkin-first','walkin-purok','walkin-date','walkin-age','walkin-barangay']){
  const r=await submit({success:true,id:123},true,{changes:{[id]:''}});assert.equal(r.popups.length,0,id);assert.equal(r.statuses.at(-1)[1],'error',id);
 }
 const r=await submit({success:true,id:123},true,{invalidCondition:true});assert.equal(r.popups.length,0);assert.equal(r.statuses.at(-1)[1],'error');
});

test('MHO compares only complete valid readings and preserves systolic and diastolic order',()=>{
    const change=vm.runInNewContext(source.slice(source.indexOf('    function measurementChange('),
        source.indexOf('    function updateComparison('))+'measurementChange');
    assert.equal(change('120/80','125/75',[300,220],'mmHg'),'+5 / -5 mmHg');
    assert.equal(change('120/80','125/',[300,220],'mmHg'),'—');
    assert.equal(change(38.5,'39',[45],'°C'),'+0.5 °C');
    assert.equal(change(165,'165.0',[300],'cm'),'No change');
    assert.equal(change(null,'60',[700],'kg'),'—');
    assert.equal(change(37,'46',[45],'°C'),'—');
});
