const { ageOnDate, todayInManila, textField, validDate, validateSuffix } = require('./patient-validation');
const { positiveId, selectedResident, reviewNewResident } = require('./encoding-residents');
const { guardResidentVisit } = require('./resident-vital');
const { transaction } = require('./database-transaction');
const { invalid, plain } = require('./service-errors');

// Administrative review target only. Preserve the deadline set at submission.
const configuredHours = Number(process.env.REFERRAL_REVIEW_HOURS);
const reviewHours = Number.isInteger(configuredHours) && configuredHours > 0 && configuredHours <= 720 ? configuredHours : 24;
function referralMeasurements(input) {
    if (input.reviewed !== true) throw invalid('Review the patient, reasons and measurements before requesting a referral.');
    const values = input.measurements || {};
    const result = {};
    for (const [key,max] of Object.entries({temperature_c:45,height_cm:300,weight_kg:700})) {
        const raw = values[key];
        if (raw == null || raw === '') { result[key]=null; continue; }
        if (!['number','string'].includes(typeof raw) || !/^\d{1,3}(\.\d{1,2})?$/.test(String(raw)) || Number(raw)<=0 || Number(raw)>max)
            throw invalid('Check '+key.replace('_',' ')+' (positive, up to '+max+', two decimal places).');
        result[key]=Number(raw);
    }
    const bp = values.blood_pressure;
    if (bp != null && bp !== '' && (typeof bp !== 'string' || !/^[1-9]\d{0,2}\/[1-9]\d{0,2}$/.test(bp) ||
        Number(bp.split('/')[0])>300 || Number(bp.split('/')[1])>220)) throw invalid('Check blood pressure in systolic/diastolic format.');
    result.blood_pressure=bp || null;
    if (Object.values(result).includes(null)) result.unavailable=plain(values.unavailable,'reason for missing measurements',250);
    return JSON.stringify(result);
}

async function migratePatientIntakes(db) {
    const [tables]=await db.query("SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='patient_intakes'");
    if(!tables.length){
        await db.query(`CREATE TABLE IF NOT EXISTS patient_intakes (
            id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            request_key CHAR(36) NOT NULL,
            resident_id INT NOT NULL,
            barangay_id INT NOT NULL,
            visit_date DATE NOT NULL,
            concern VARCHAR(1000) NOT NULL,
            recorded_by VARCHAR(50) NOT NULL,
            source_case_id INT NULL,
            destination VARCHAR(120) NULL,
            referral_reason VARCHAR(500) NULL,
            state ENUM('saved','requested','sent','acknowledged','arrived','follow_up','closed') NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            sent_at DATETIME NULL,
            acknowledged_at DATETIME NULL,
            arrived_at DATETIME NULL,
            assessed_at DATETIME NULL,
            assessed_by VARCHAR(50) NULL,
            assigned_mho VARCHAR(50) NULL,
            case_id INT NULL,
            outcome VARCHAR(500) NULL,
            follow_up_due DATE NULL,
            follow_up_result VARCHAR(500) NULL,
            closed_at DATETIME NULL,
            UNIQUE KEY intake_request (recorded_by,request_key),
            INDEX intake_barangay (barangay_id,id),
            INDEX intake_queue (state,id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    }
    const [assignment] = await db.query("SHOW COLUMNS FROM patient_intakes LIKE 'assigned_mho'");
    if (!assignment.length) {
        try {
            await db.query('ALTER TABLE patient_intakes ADD COLUMN assigned_mho VARCHAR(50) NULL');
        } catch (error) {
            if (error.code !== 'ER_DUP_FIELDNAME') throw error;
        }
    }
    const [columns]=await db.query('SHOW COLUMNS FROM patient_intakes');
    for (const [name,type] of Object.entries({bhw_measurements:'TEXT',requested_at:'TIMESTAMP',review_due:'TIMESTAMP'})) {
        if (columns.some(column=>column.Field===name)) continue;
        try { await db.query('ALTER TABLE patient_intakes ADD COLUMN '+name+' '+type+' NULL DEFAULT NULL'); }
        catch (error) { if(error.code!=='ER_DUP_FIELDNAME') throw error; }
    }
}

function demographics(body) {
    try {
        const first_name = textField(body.first_name, 'First name', 100);
        const last_name = textField(body.last_name, 'Family name', 100);
        const suffix = validateSuffix(body.suffix);
        const purok = textField(body.purok, 'Purok / zone', 100).replace(/\s+/gu, ' ');
        const { birthdate, visit_date } = body;
        if (!validDate(birthdate) || birthdate<'1900-01-01') throw Error('Enter a valid birthdate on or after January 1, 1900.');
        if (!validDate(visit_date) || visit_date<'1900-01-01' || visit_date>todayInManila()) throw Error('Enter a visit date from January 1, 1900 through today.');
        if (birthdate>visit_date) throw Error('The visit date must be on or after the patient’s birthdate.');
        if (ageOnDate(birthdate,visit_date)>130) throw Error('The patient must be 130 or younger on the visit date. Check both dates.');
        return { first_name, last_name, suffix, purok, birthdate, visit_date,
            patient_name: [first_name,last_name,suffix].filter(Boolean).join(' ') };
    } catch (error) { throw invalid(error.message); }
}

async function audit(connection, user, id, action, details = {}) {
    await connection.execute('INSERT INTO system_audit_logs (user_id,role,action,details) VALUES (?,?,?,?)',
        [user.system_id, user.role === 'bhw' ? 'BHW' : 'MHO', action, JSON.stringify({ intake_id:id, ...details })]);
}

async function saveIntake(db, user, input) {
    const patient = demographics(input);
    const barangay = positiveId(user.barangay_id, 'assigned barangay');
    const concern = plain(input.concern, 'reason for visit', 1000);
    const reason = input.request_referral === true ? plain(input.referral_reason, 'referral reason', 500) : null;
    const sourceCase = input.source_case_id == null ? null : positiveId(input.source_case_id, 'original case');
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(input.request_key)))
        throw invalid('Reopen the intake form before saving.');
    if (!['new','existing'].includes(input.patient_mode)) throw invalid('Choose a patient profile.');

    return transaction(db, async connection => {
        const [[scope]] = await connection.execute('SELECT id FROM barangays WHERE id=? FOR UPDATE', [barangay]);
        if (!scope) throw invalid('The assigned barangay is unavailable.', 403);
        const [[saved]] = await connection.execute('SELECT id,state FROM patient_intakes WHERE recorded_by=? AND request_key=?',
            [user.system_id,input.request_key]);
        if (saved) return saved;
        const readings=reason ? referralMeasurements(input) : null;
        const resident = await selectedResident(connection,input,patient,barangay);
        let residentId = resident?.id;
        if (residentId) await guardResidentVisit(connection,residentId,patient.visit_date);
        if (sourceCase) {
            const [[original]] = await connection.execute(
                'SELECT id FROM health_cases WHERE id=? AND resident_id=? AND barangay_id=? AND is_archived=0',
                [sourceCase,residentId ?? 0,barangay]);
            if (!original) throw invalid('The original case is unavailable for this patient.',404);
        }
        if (!residentId) {
            await reviewNewResident(connection,input,patient,barangay,'BHW');
            const [created] = await connection.execute(
                'INSERT INTO residents (first_name,last_name,patient_name,birthdate,age,purok,barangay_id,suffix) VALUES (?,?,?,?,?,?,?,?)',
                [patient.first_name,patient.last_name,patient.patient_name,patient.birthdate,
                    ageOnDate(patient.birthdate,todayInManila()),patient.purok,barangay,patient.suffix]);
            residentId = created.insertId;
        }
        const state = reason ? 'requested' : 'saved';
        const [record] = await connection.execute(
            'INSERT INTO patient_intakes (request_key,resident_id,barangay_id,visit_date,concern,recorded_by,source_case_id,destination,referral_reason,state,bhw_measurements,requested_at,review_due) VALUES (?,?,?,?,?,?,?,?,?,?,?,IF(?,NOW(),NULL),IF(?,DATE_ADD(NOW(),INTERVAL ? HOUR),NULL))',
            [input.request_key,residentId,barangay,patient.visit_date,concern,user.system_id,sourceCase,
                reason ? 'Murcia Municipal Health Office / RHU' : null,reason,state,readings,!!reason,!!reason,reviewHours]);
        await audit(connection,user,record.insertId,reason ? 'Referral Requested' : 'Barangay Intake Saved');
        return { id:record.insertId,state };
    }, input.patient_mode === 'new' ? 'new-resident-registration' : undefined);
}

const referralViews = {
    incoming: "i.source_case_id IS NULL AND i.state IN ('requested','sent','acknowledged','arrived')",
    followups: "(i.state='follow_up' OR (i.source_case_id IS NOT NULL AND i.state IN ('requested','sent','acknowledged','arrived')))",
    completed: "i.state='closed'"
};

const workload = {
    to_issue: "i.state='requested'",
    overdue: "i.state='requested' AND i.review_due<=NOW()",
    to_acknowledge: "i.state='sent'",
    awaiting_arrival: "i.state='acknowledged'",
    to_assess: "i.state='arrived' AND i.assessed_at IS NULL",
    to_complete: "i.state='arrived' AND i.assessed_at IS NOT NULL"
};

// Return only the event, location and queue reference. No clinical or patient details.
async function referralNotices(db,user) {
    const bhw=user.role==='bhw';
    const source=" FROM patient_intakes i JOIN barangays b ON b.id=i.barangay_id ";
    const parts=[],params=[];
    function event(kind,time,where,values=[],join=''){
        parts.push(`SELECT i.id,b.name AS barangay,'${kind}' AS kind,UNIX_TIMESTAMP(${time}) AS at_epoch
            ${source} ${join} WHERE ${where} AND ${time} BETWEEN DATE_SUB(NOW(),INTERVAL 7 DAY) AND NOW()`);
        params.push(...values);
    }
    const logJoin=`JOIN system_audit_logs a ON i.id=CAST(JSON_UNQUOTE(JSON_EXTRACT(
        IF(JSON_VALID(a.details),a.details,'{}'),'$.intake_id')) AS UNSIGNED)`;
    let actionable;
    if(bhw){
        const district=positiveId(user.barangay_id,'assigned barangay');
        event('approved','i.sent_at','i.barangay_id=?',[district]);
        event('assessed','i.assessed_at','i.barangay_id=?',[district]);
        event('followup','a.timestamp',"i.barangay_id=? AND i.state='follow_up' AND a.action='Barangay Follow-up Assigned'",[district],logJoin);
    }else{
        event('requested','i.requested_at',workload.to_issue);
        event('soon','DATE_SUB(i.review_due,INTERVAL 1 HOUR)',workload.to_issue+' AND i.review_due>NOW()');
        event('overdue','i.review_due',workload.overdue);
        event('assigned','a.timestamp',`i.state='arrived' AND i.assigned_mho=?
            AND a.action IN ('Referral Assigned','Referral Handed Over')
            AND JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(a.details),a.details,'{}'),'$.assigned_to'))=?`,
            [user.system_id,user.system_id],logJoin);
        const [[row]]=await db.execute(`SELECT COUNT(*) AS n FROM patient_intakes i
            WHERE i.state IN ('requested','sent') OR (${workload.to_assess} AND (i.assigned_mho IS NULL OR i.assigned_mho=?))`,[user.system_id]);
        actionable=Number(row.n);
    }
    const [items]=await db.execute(parts.join(' UNION ALL ')+' ORDER BY at_epoch DESC,id DESC,kind LIMIT 50',params);
    return {account:user.system_id,actionable,items};
}

async function referralSummary(db) {
    const [[row]] = await db.query(`SELECT
        COALESCE(SUM(state='requested'),0) AS to_issue,
        COALESCE(SUM(state='requested' AND review_due<=NOW()),0) AS overdue,
        COALESCE(SUM(state='acknowledged'),0) AS awaiting_arrival,
        COALESCE(SUM(state='sent'),0) AS to_acknowledge,
        COALESCE(SUM(state='arrived' AND assessed_at IS NULL),0) AS to_assess,
        COALESCE(SUM(state='arrived' AND assessed_at IS NOT NULL),0) AS to_complete
        FROM patient_intakes WHERE state IN ('requested','sent','acknowledged','arrived')`);
    return Object.fromEntries(Object.entries(row).map(([key,value])=>[key,Number(value)]));
}

const bhwOpenReferral = "i.state IN ('requested','sent','acknowledged','arrived')";
const bhwAssignedFollowup = "i.state='follow_up'";
const bhwVisitStatuses = {
    saved: "i.state='saved'", open:bhwOpenReferral, follow_up:bhwAssignedFollowup, closed:"i.state='closed'",
    today:bhwAssignedFollowup+' AND i.follow_up_due=?', past:bhwAssignedFollowup+' AND i.follow_up_due<?'
};

async function bhwReferralSummary(db, user) {
    const today=todayInManila();
    const barangay=positiveId(user.barangay_id,'assigned barangay');
    const [[row]]=await db.execute(`SELECT
        COALESCE(SUM(${bhwOpenReferral}),0) AS open_referrals,
        COALESCE(SUM(i.state='requested'),0) AS awaiting_review,
        COALESCE(SUM(i.state='requested' AND i.review_due<=NOW()),0) AS overdue,
        COALESCE(SUM(i.state='acknowledged'),0) AS awaiting_arrival,
        COALESCE(SUM(${bhwAssignedFollowup}),0) AS assigned_followups,
        COALESCE(SUM(${bhwVisitStatuses.today}),0) AS due_today,
        COALESCE(SUM(${bhwVisitStatuses.past}),0) AS past_due
        FROM patient_intakes i WHERE i.barangay_id=?`,[today,today,barangay]);
    return Object.fromEntries(Object.entries(row).map(([key,value])=>[key,Number(value)]));
}

async function bhwVisitActivity(db,user) {
    const barangay=positiveId(user.barangay_id,'assigned barangay');
    const end=todayInManila();
    const day=new Date(end+'T00:00:00Z');
    day.setUTCDate(day.getUTCDate()-13);
    const start=day.toISOString().slice(0,10);
    const [rows]=await db.execute(`SELECT DATE_FORMAT(visit_date,'%Y-%m-%d') AS date, COUNT(*) AS visits
        FROM patient_intakes WHERE barangay_id=? AND visit_date BETWEEN ? AND ?
        GROUP BY visit_date`,[barangay,start,end]);
    const counts=new Map(rows.map(row=>[row.date,Number(row.visits)]));
    return Array.from({length:14},()=>{
        const date=day.toISOString().slice(0,10);
        day.setUTCDate(day.getUTCDate()+1);
        return {date,visits:counts.get(date)??0};
    });
}

async function listIntakes(db,user,page,{view,barangay,resident,status,q,pageSize,focus}={}) {
    const bhw = user.role === 'bhw';
    const conditions = [bhw ? 'i.barangay_id=?' : "i.state<>'saved'"];
    const params = bhw ? [positiveId(user.barangay_id,'assigned barangay')] : [];
    const patientHistory = bhw && resident !== undefined;
    if (patientHistory) {
        conditions.push('i.resident_id=?');
        params.push(positiveId(resident,'resident'));
    }
    if (bhw && !patientHistory) {
        if (status !== undefined && status !== '') {
            if (typeof status!=='string' || !Object.hasOwn(bhwVisitStatuses,status)) throw invalid('Choose a valid visit status.');
            conditions.push(bhwVisitStatuses[status]);
            if (status==='today' || status==='past') params.push(todayInManila());
        }
        if (q !== undefined) {
            if (typeof q!=='string' || q.length>100) throw invalid('Enter a name or visit ID up to 100 characters.');
            const term=q.trim();
            const visitId=/^#?INT-(\d+)$/i.exec(term);
            if (visitId) {
                conditions.push('i.id=?');
                params.push(positiveId(visitId[1],'visit'));
            } else if (term) {
                conditions.push("r.patient_name LIKE ? ESCAPE '!'");
                params.push('%'+term.replace(/[!%_]/g,character=>'!'+character)+'%');
            }
        }
    }
    if(!bhw && focus!==undefined){
        conditions.push('i.id=?');
        params.push(positiveId(focus,'referral'));
    }
    if(!bhw && status!==undefined && status!==''){
        if(typeof status!=='string'||!Object.hasOwn(workload,status))throw invalid('Choose a valid referral status.');
        conditions.push(workload[status]);
    }
    if(!bhw && view!==undefined) {
        if(typeof view!=='string'||!Object.hasOwn(referralViews,view))throw invalid('Choose a valid referral list.');
        conditions.push(referralViews[view]);
    }
    if(!bhw && barangay!==undefined && barangay!=='all') {
        conditions.push('i.barangay_id=?');
        params.push(positiveId(barangay,'barangay'));
    }
    const pageSizes = bhw ? ['5','10','15'] : ['5','10','15','20','50'];
    if (pageSize !== undefined && !pageSizes.includes(pageSize))
        throw invalid(bhw ? 'Choose 5, 10, or 15 visits per page.' : 'Choose 5, 10, 15, 20, or 50 referrals per page.');
    const limit = pageSize === undefined ? 20 : Number(pageSize);
    const offset = (page-1)*limit;
    const orderByView = {
        // Keep an incoming referral in place as its status changes.
        incoming: 'i.id DESC',
        followups: "(i.state='follow_up'),i.follow_up_due,i.id DESC",
        completed: 'i.closed_at DESC,i.id DESC'
    };
    const order = patientHistory ? "i.visit_date DESC,i.id DESC" :
        (bhw && ['follow_up','today','past'].includes(status) ? orderByView.followups : !bhw && view && orderByView[view]) ||
        "(i.state IN ('saved','closed')),i.visit_date DESC,i.id DESC";
    const milestones = ['sent_at','acknowledged_at','arrived_at','assessed_at','closed_at'];
    // Interpret NOW() values in the MySQL session that owns their clock, before mysql2 converts DATETIME values.
    const milestoneColumns = milestones.map(column => `UNIX_TIMESTAMP(i.${column}) AS ${column}`).join(',');
    // Older Azure user tables use a different collation from patient_intakes.
    const [rows] = await db.execute(`SELECT i.id,i.resident_id,i.barangay_id,i.source_case_id,i.state,
        DATE_FORMAT(i.visit_date,'%Y-%m-%d') AS visit_date,i.concern,i.destination,i.referral_reason,
        i.bhw_measurements,UNIX_TIMESTAMP(i.requested_at) AS request_epoch,UNIX_TIMESTAMP(i.review_due) AS due_epoch, (i.review_due<=NOW()) AS review_overdue,
        ${milestoneColumns},i.case_id,i.outcome,
        DATE_FORMAT(i.follow_up_due,'%Y-%m-%d') AS follow_up_due,i.follow_up_result,
        r.patient_name,b.name AS barangay_name
        ${bhw ? '' : ", i.assigned_mho, i.recorded_by AS referring_bhw_id, NULLIF(TRIM(CONCAT_WS(' ', owner.first_name, owner.last_name)), '') AS assigned_mho_name, (i.assigned_mho <=> ?) AS assigned_to_me"}
        FROM patient_intakes i JOIN residents r ON r.id=i.resident_id JOIN barangays b ON b.id=i.barangay_id
        ${bhw ? '' : 'LEFT JOIN users owner ON owner.system_id=CONVERT(i.assigned_mho USING utf8mb4) COLLATE utf8mb4_general_ci'}
        WHERE ${conditions.join(' AND ')} ORDER BY ${order} LIMIT ${limit+1} OFFSET ${offset}`,bhw ? params : [user.system_id,...params]);
    const result = { data:rows.slice(0,limit), has_more:rows.length>limit };
    for (const row of result.data) {
        row.bhw_measurements=row.bhw_measurements ? JSON.parse(row.bhw_measurements) : null;
        for (const column of milestones) {
            if (row[column] !== null) row[column] = new Date(Number(row[column])*1000).toISOString();
        }
    }
    if (!bhw || (bhw && !patientHistory && pageSize !== undefined)) {
        const [[{total}]] = await db.execute(`SELECT COUNT(*) AS total
            FROM patient_intakes i JOIN residents r ON r.id=i.resident_id JOIN barangays b ON b.id=i.barangay_id
            WHERE ${conditions.join(' AND ')}`,params);
        result.total_pages = Math.ceil(Number(total)/limit);
        result.total = Number(total);
    }
    if (!bhw && result.data.some(row => row.state === 'arrived' && (!row.assigned_mho || row.assigned_to_me))) {
        const [staff] = await db.execute(`SELECT system_id, NULLIF(TRIM(CONCAT_WS(' ', first_name, last_name)), '') AS name
            FROM users WHERE role='mho' AND status='approved' ORDER BY last_name,first_name,system_id`);
        result.assignment_staff = staff;
    }
    if (patientHistory && page === 1) {
        const [[referral]] = await db.execute(`SELECT i.state,i.assessed_at FROM patient_intakes i
            WHERE ${conditions.join(' AND ')} AND i.state<>'saved'
            ORDER BY (i.state='closed'),i.visit_date DESC,i.id DESC LIMIT 1`,params);
        result.current_referral = referral ?? null;
    }
    return result;
}

const actions = {
    issue: { from:'requested', to:'sent', time:'sent_at', audit:'Referral Issued' },
    acknowledge: { from:'sent', to:'acknowledged', time:'acknowledged_at', audit:'Referral Acknowledged' },
    arrive: { from:'acknowledged', to:'arrived', time:'arrived_at', audit:'Referral Arrival Recorded' },
    complete: { from:'arrived', to:'closed', time:'closed_at', audit:'Referral Completed' },
    follow_up: { from:'arrived', to:'follow_up', audit:'Barangay Follow-up Assigned' },
    follow_up_done: { from:'follow_up', to:'closed', time:'closed_at', audit:'Barangay Follow-up Completed' },
    follow_up_note: { from:'follow_up', to:'follow_up', audit:'Barangay Follow-up Updated' },
    request: { from:'saved', to:'requested', audit:'Referral Requested' }
};
function requireAssignedMho(record, systemId) {
    if (!record.assigned_mho) throw invalid('Claim this referral before continuing.',409);
    if (record.assigned_mho !== systemId) throw invalid('This referral is assigned to another MHO staff member. Refresh the referral list.',409);
}

async function changeAssignment(connection,user,record,input) {
    if (record.state !== 'arrived') throw invalid('This referral is no longer awaiting MHO action. Refresh the list.',409);
    const previous = record.assigned_mho;
    if (input.action === 'claim') {
        if (previous) throw invalid('This referral has already been claimed. Refresh the list.',409);
        await connection.execute('UPDATE patient_intakes SET assigned_mho=? WHERE id=?',[user.system_id,record.id]);
        await audit(connection,user,record.id,'Referral Claimed',{assigned_to:user.system_id});
        return;
    }
    if (input.action==='assign') {
        if(previous) throw invalid('This referral already has an assignee. Refresh the list.',409);
    } else {
        requireAssignedMho(record,user.system_id);
        if (input.expected_assignee !== previous) throw invalid('The assignment changed. Refresh the list before handing it over.',409);
    }
    const target = plain(input.assignee,'MHO staff account',50);
    const reason = plain(input.reason,'handover reason',500);
    if (target === previous) throw invalid('Choose a different MHO staff member.');
    const [[staff]] = await connection.execute("SELECT system_id FROM users WHERE system_id=? AND role='mho' AND status='approved' FOR UPDATE",[target]);
    if (!staff || staff.system_id === previous) throw invalid('Choose a different active MHO staff member.');
    await connection.execute('UPDATE patient_intakes SET assigned_mho=? WHERE id=?',[staff.system_id,record.id]);
    await audit(connection,user,record.id,previous?'Referral Handed Over':'Referral Assigned',{assigned_from:previous,assigned_to:staff.system_id,reason});
}

async function changeIntake(db,user,id,input) {
    const name = input.action;
    const action = Object.hasOwn(actions,name) && actions[name];
    const barangayAction = ['request','follow_up_done','follow_up_note'].includes(name);
    const assignmentAction = name === 'claim' || name === 'handover' || name === 'assign';
    if (assignmentAction ? user.role !== 'mho' : !action || user.role !== (barangayAction ? 'bhw' : 'mho')) {
        throw invalid('This action is unavailable for your role.',403);
    }
    return transaction(db,async connection => {
        const [[record]] = await connection.execute('SELECT * FROM patient_intakes WHERE id=? FOR UPDATE',[id]);
        if (!record || (barangayAction && Number(record.barangay_id)!==Number(user.barangay_id)))
            throw invalid('The intake is unavailable.',404);
        if (assignmentAction) return changeAssignment(connection,user,record,input);
        if (record.state!==action.from) throw invalid('The referral changed. Refresh the list before continuing.',409);
        const fields = ['state=?'];
        const params = [action.to];
        if (action.time) fields.push(action.time+'=NOW()');
        if (name==='complete'||name==='follow_up') {
            requireAssignedMho(record,user.system_id);
            fields.push('outcome=?');params.push(plain(input.note,'outcome or follow-up instructions',500));
            if (!record.assessed_at) {
                fields.push('assessed_at=NOW()','assessed_by=?');
                params.push(user.system_id);
            }
        }
        if (name==='follow_up') {
            if (!validDate(input.due_date)||input.due_date<todayInManila()) throw invalid('Select a valid follow-up date.');
            fields.push('follow_up_due=?');params.push(input.due_date);
        }
        if (name==='follow_up_done'||name==='follow_up_note') {
            fields.push('follow_up_result=?');params.push(plain(input.note,'follow-up note',500));
        }
        if (name==='request') {
            fields.push('bhw_measurements=?','requested_at=NOW()','review_due=DATE_ADD(NOW(),INTERVAL ? HOUR)');
            params.push(referralMeasurements(input),reviewHours);
            fields.push('destination=?','referral_reason=?');
            params.push('Murcia Municipal Health Office / RHU',plain(input.note,'referral reason',500));
        }
        await connection.execute('UPDATE patient_intakes SET '+fields.join(',')+' WHERE id=?',[...params,id]);
        await audit(connection,user,id,action.audit);
    });
}

async function lockReferralAssessment(connection,input,barangay,actorRole,systemId) {
    if (input.intake_id == null) return null;
    if (actorRole !== 'MHO') throw invalid('Only MHO clinical entry can assess a referral.',403);
    const id = positiveId(input.intake_id,'referral');
    const [[record]] = await connection.execute('SELECT * FROM patient_intakes WHERE id=? FOR UPDATE',[id]);
    if (!record || Number(record.barangay_id)!==barangay || Number(record.resident_id)!==Number(input.resident_id))
        throw invalid('The patient and barangay must match the original referral.',409);
    if (record.state!=='arrived'||record.assessed_at) throw invalid('Only an arrived referral awaiting assessment can be assessed.',409);
    requireAssignedMho(record,systemId);
    return record;
}

async function linkReferralAssessment(connection,id,caseId,systemId) {
    if (!id) return;
    await connection.execute('UPDATE patient_intakes SET case_id=?,assessed_at=NOW(),assessed_by=? WHERE id=?',[caseId,systemId,id]);
    await audit(connection,{role:'mho',system_id:systemId},id,'Referral Assessment Recorded');
}

module.exports = { referralNotices,migratePatientIntakes,saveIntake,listIntakes,changeIntake,lockReferralAssessment,linkReferralAssessment,referralSummary,bhwReferralSummary,bhwVisitActivity };
