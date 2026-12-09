'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { registerMonthlyReportSubmissions } = require('../routes/monthly-report-submissions');

test('monthly reports open on the last Philippine calendar day and detect later changes', async () => {
    const places = [{id:1,name:'Salvacion'}, {id:2,name:'Alegria'}];
    const cases = [
        {id:1, barangay:'Salvacion', date_recorded:'2026-12-31', disease:'Cough'},
        {id:2, barangay:'Alegria', date_recorded:'2026-12-31', disease:'URTI'}
    ];
    const saved = new Map();
    const audit = [];
    let legacyTable = false;
    const confirmations = [];
    let writes = 0;
    let clock = new Date('2026-12-30T15:59:59Z');
    const db = {
        async query(sql) {
            assert.match(sql, /information_schema/);
            return [legacyTable ? [{exists:1}] : []];
        },
        async execute(sql, params = []) {
            if (sql.startsWith('SELECT id,name FROM barangays')) return [params.length ? places.filter(p => p.id === params[0]) : places];
            if (sql.includes('FROM health_cases')) {
                return [cases.filter(row => row.date_recorded >= params[0] && row.date_recorded < params[1] &&
                    (params[2] === undefined || places[params[2]-1]?.name === row.barangay))];
            }
            if (sql.includes('FROM prediction_month_reports')) return [confirmations];
            if (sql.includes('FROM system_audit_logs')) {
                return [audit.filter(row => JSON.parse(row.details).report_month === params[1]).slice().reverse()];
            }
            if (sql.includes('FROM barangay_monthly_submissions')) {
                return [[...saved.values()].filter(row => row.month === params[0] && (params[1] === undefined || params[1] === row.barangay_id))];
            }
            if (sql.includes('INSERT INTO system_audit_logs')) {
                const [user, role, action, details] = params;
                assert.deepEqual([user, role, action], ['BHW-TEST','BHW','Monthly Barangay Report Submitted']);
                ++writes;
                audit.push({details});
                return [{affectedRows:1}];
            }
            throw Error('Unexpected fixture query');
        }
    };
    const handlers = new Map();
    registerMonthlyReportSubmissions({
        get(url, handle) { handlers.set('GET ' + url, handle); },
        post(url, handle) { handlers.set('POST ' + url, handle); }
    }, db, {now:() => clock});
    const bhw = {role:'bhw',barangay_id:1,system_id:'BHW-TEST'};
    const admin = {role:'admin',system_id:'ADM-TEST'};
    const month = '2026-12';
    const bhwPath = '/api/bhw/reports/monthly-submission';
    const adminPath = '/api/admin/reports/monthly-submissions';
    async function call(method, path, user, payload = {}) {
        let status = 200, body;
        await handlers.get(method + ' ' + path)({
            user, query:{month,barangay_id:2}, body:{month,...payload}
        }, {set(){return this;}, status(value){status=value;return this;}, json(value){body=value;return this;}});
        return {status,body};
    }

    assert.equal((await call('GET', adminPath, bhw)).status,403);
    assert.equal((await call('GET', bhwPath, admin)).status,403);
    const preview = (await call('GET', bhwPath, bhw)).body;
    assert.equal(preview.closed,false);
    assert.equal(preview.can_submit,false);
    assert.equal(preview.barangay,'Salvacion');
    assert.equal(preview.counts.Cough,1);
    assert.equal(preview.counts.URTI,0);
    assert.deepEqual(preview.days,[{date:'2026-12-31',total:1,pending:0,other:0}]);
    const currentMonthInbox = await call('GET', adminPath, admin);
    assert.equal(currentMonthInbox.status,200);
    assert.equal(currentMonthInbox.body.closed,false);
    assert.equal(currentMonthInbox.body.can_submit,false);
    assert.equal(currentMonthInbox.body.data.find(r=>r.barangay==='Salvacion').total,1);
    assert.equal((await call('POST', bhwPath, bhw, {reviewed:true,digest:preview.digest})).status,400);
    clock = new Date('2026-12-30T16:00:00Z');
    const finalDay = (await call('GET', bhwPath, bhw)).body;
    assert.equal(finalDay.closed,false);
    assert.equal(finalDay.can_submit,true);
    assert.equal((await call('POST', bhwPath, bhw, {digest:preview.digest})).status,400);
    assert.equal((await call('POST', bhwPath, bhw, {reviewed:true,digest:'outdated'})).status,409);
    const submitted = await call('POST', bhwPath, bhw, {reviewed:true,digest:preview.digest,barangay_id:2});
    assert.equal(submitted.body.status,'submitted');
    assert.equal(JSON.parse(audit[0].details).barangay_id,1);
    assert.equal((await call('POST', bhwPath, bhw, {reviewed:true,digest:preview.digest})).body.status,'submitted');
    assert.equal(writes,1);
    const inbox = (await call('GET', adminPath, admin)).body;
    assert.equal(inbox.closed,false);
    assert.equal(inbox.can_submit,true);
    assert.equal(inbox.data.find(r=>r.barangay==='Salvacion').submitted_total,1);
    const legacy = (await call('GET', bhwPath, {...bhw,barangay_id:2})).body;
    legacyTable = true;
    saved.set(month+':2',{month,barangay_id:2,digest:legacy.digest,summary:'{"total":1}',submitted_at:clock.toISOString()});
    assert.equal((await call('GET', bhwPath, {...bhw,barangay_id:2})).body.status,'submitted');

    cases.push({id:3,barangay:'Salvacion',date_recorded:'2026-12-31',disease:'Cough',disease_review_status:'Pending'});
    const changed = (await call('GET', bhwPath, bhw)).body;
    assert.equal(changed.status,'changed');
    assert.equal(changed.pending,1);
    assert.equal((await call('POST', bhwPath, bhw, {reviewed:true,digest:changed.digest})).status,409);
    clock = new Date('2026-12-31T16:00:00Z');
    cases.at(-1).disease_review_status = 'Recorded';
    const fresh = (await call('GET', bhwPath, bhw)).body;
    assert.equal((await call('POST', bhwPath, bhw, {reviewed:true,digest:fresh.digest})).body.submitted_total,2);
    confirmations.push({barangay:'Salvacion',digest:fresh.digest});
    assert.equal((await call('GET', bhwPath, bhw)).body.status,'confirmed');
    assert.equal((await call('GET', adminPath, admin)).body.closed,true);
});
