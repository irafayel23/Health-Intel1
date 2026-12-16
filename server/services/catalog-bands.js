'use strict';
const {invalid,plain}=require('./service-errors');
const {DISEASES,currentMonth,month}=require('./monthly-data');

// Proposed local matrix. Weekly references never drive monthly map colors.
const defaults=new Map(Object.entries({
    Cough:[20,40,5,10], 'All types of skin disease':[15,30,4,8],
    URTI:[25,50,6,12], Vertigo:[5,12,2,4], 'Infection all types':[20,35,5,9],
    Influenza:[5,20,2,5], ARI:[25,50,6,12], 'Fever unknown origin':[3,12,1,3],
    Hypertension:[20,40,5,10], 'Acute Gastroenteritis':[5,20,2,5]
}));
function baseline(name){
    if(!defaults.has(name))return null;
    const [moderate,high,weeklyModerate,weeklyHigh]=defaults.get(name);
    return {moderate,high,weeklyModerate,weeklyHigh,source:'Barangay-Level Top 10 Diseases Risk Thresholds · proposed matrix',effective:'2023-01'};
}
function validate(input){
    if(!input || typeof input!=='object')throw invalid('Provide the monthly cutoffs.');
    const {moderate,high,weeklyModerate=null,weeklyHigh=null,effective}=input;
    function pair(a,b,label){
        if(!Number.isInteger(a)||!Number.isInteger(b)||a<1||b<=a||b>2147483647)
            throw invalid(label+' starts must be positive whole numbers with high above moderate.');
    }
    pair(moderate,high,'Monthly');
    if(weeklyModerate!==null||weeklyHigh!==null)pair(weeklyModerate,weeklyHigh,'Weekly');
    if(month(effective)<currentMonth())throw invalid('Choose this month or a future month. Earlier reports retain their original bands.');
    const actions = input.actions == null ? null : Object.fromEntries(['Low','Moderate','High'].map(level =>
        [level,plain(input.actions[level],level+' action',400)]));
    return {...(actions?{actions}:{}),moderate,high,weeklyModerate,weeklyHigh,effective,source:plain(input.source,'source or rationale',240)};
}
async function prepare(db,rule){
    if(rule?.actions && !(await db.execute('SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', ['disease_band_actions']))[0].length)await db.execute('CREATE TABLE IF NOT EXISTS disease_band_actions (version_id INT PRIMARY KEY, low_action VARCHAR(400) NOT NULL, moderate_action VARCHAR(400) NOT NULL, high_action VARCHAR(400) NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    const [tables] = await db.execute(
        'SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
        ['disease_band_versions']
    );
    if (tables.length) return;
    await db.execute(`CREATE TABLE IF NOT EXISTS disease_band_versions (
        id INT AUTO_INCREMENT PRIMARY KEY, disease_id INT NOT NULL, effective CHAR(7) NOT NULL,
        moderate INT NOT NULL, high_start INT NOT NULL, weekly_moderate INT, weekly_high INT,
        source VARCHAR(240) NOT NULL, author VARCHAR(255) NOT NULL, saved_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX disease_period(disease_id,effective,id)) ENGINE=InnoDB`);
}
async function save(c,id,b,user,role="Admin"){
    const [version]=await c.execute(`INSERT INTO disease_band_versions
        (disease_id,effective,moderate,high_start,weekly_moderate,weekly_high,source,author)
        VALUES(?,?,?,?,?,?,?,?)`,[id,b.effective,b.moderate,b.high,b.weeklyModerate,b.weeklyHigh,b.source,user]);
    if(b.actions)await c.execute('INSERT INTO disease_band_actions(version_id,low_action,moderate_action,high_action) VALUES(?,?,?,?)',
        [version.insertId,b.actions.Low,b.actions.Moderate,b.actions.High]);
    await c.execute("INSERT INTO system_audit_logs(user_id,role,action,details) VALUES(?,?,'Registry Updated',?)",
        [user,role,JSON.stringify({summary:(b.actionsOnly?'Updated recommended actions for ':'Saved monthly disease thresholds for ')+b.effective,target_type:'Registry entry',target_id:String(id),outcome:'Succeeded',after:b})]);
}
async function catalog(db,period=currentMonth(),history=false){
    const [rows]=await db.execute('SELECT id,name,is_archived,status FROM disease_registry ORDER BY name');
    let versions=[];
    try {
        [versions]=await db.execute(`SELECT disease_id,effective,moderate,high_start AS high,weekly_moderate AS weeklyModerate,
            weekly_high AS weeklyHigh,source,author,id FROM disease_band_versions ORDER BY effective DESC,id DESC`);
    } catch(e){if(e.code!=='ER_NO_SUCH_TABLE')throw e;}
    if(versions.length){
        try {
            const [actions]=await db.execute('SELECT * FROM disease_band_actions');
            const byId=new Map(actions.map(a=>[a.version_id,{Low:a.low_action,Moderate:a.moderate_action,High:a.high_action}]));
            for(const v of versions)if(byId.has(v.id))v.actions=byId.get(v.id);
        }catch(e){if(e.code!=='ER_NO_SUCH_TABLE')throw e;}
    }
    return rows.map(r=>{
        const list=versions.filter(v=>v.disease_id===r.id);
        const initial=baseline(r.name);
        if(initial)list.push(initial);
        const current=list.find(v=>v.effective<=period);
        const bands=current?{...current}:null;
        if(bands)delete bands.author;
        return {...r,study:DISEASES.includes(r.name),bands,...(history?{history:list}:{})};
    });
}
function level(count,b){
    if(!b||count==null)return 'Unclassified';
    return count>=b.high?'High':count>=b.moderate?'Moderate':'Low';
}

async function forPeriods(db, periods, modeled) {
    const entries=await catalog(db,undefined,true);
    // A saved study can contain a disease absent from the live registry.
    for(const name of defaults.keys()){
        if(!entries.some(entry=>entry.name===name))entries.push({name,history:[baseline(name)]});
    }
    return Object.fromEntries(periods.map(period=>[period,Object.fromEntries(entries.filter(entry=>!modeled || modeled.has(entry.name) ||
        (!entry.is_archived && entry.status==='Active')).map(entry=>{
        const version=entry.history.find(rule=>rule.effective<=period);
        if(!version)return [entry.name,null];
        const {moderate,high,weeklyModerate,weeklyHigh,source,effective}=version;
        return [entry.name,{moderate,high,weeklyModerate,weeklyHigh,source,effective,...(version.actions?{actions:version.actions}:{})}];
    }))]));
}
module.exports={validate,prepare,save,catalog,baseline,level,forPeriods};
