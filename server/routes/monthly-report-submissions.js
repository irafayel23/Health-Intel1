'use strict';
const { month, FIRST_REPORT_MONTH, BARANGAYS, summarize, fail } = require('../services/monthly-data');
const { monthRows } = require('../services/monthly-report-counts');
const { todayPeriod } = require('../services/report-periods');
const { respond } = require('../services/service-errors');
const { createSystemAudit } = require('../services/system-audit');

const submissionAction = 'Monthly Barangay Report Submitted';

function registerMonthlyReportSubmissions(app, db, { now = () => new Date() } = {}) {
    function period(value) {
        const selected = month(value);
        if (selected < FIRST_REPORT_MONTH || selected > todayPeriod(now()).start.slice(0, 7)) {
            throw fail('Choose a month with operational reporting coverage.');
        }
        return selected;
    }

    function canSubmit(selected, today) {
        return selected < today.end.slice(0, 7);
    }

    const route = (role, handler) => async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (req.user?.role !== role) return res.status(403).json({error: 'This report is unavailable for your role.'});
        try { res.json(await handler(req)); }
        catch (error) { respond(res, error, 'Monthly reporting is temporarily unavailable. Try again.'); }
    };

    async function assignedBarangay(user) {
        const id = Number(user.barangay_id);
        if (!Number.isSafeInteger(id) || id < 1) throw fail('A valid barangay assignment is required.', 403);
        const [[place]] = await db.execute('SELECT id,name FROM barangays WHERE id=?', [id]);
        if (!BARANGAYS.includes(place?.name)) throw fail('A valid reporting barangay assignment is required.', 403);
        return place;
    }

    async function confirmations(selected) {
        const [rows] = await db.execute('SELECT barangay,digest FROM prediction_month_reports WHERE month=?', [selected]);
        return new Map(rows.map(row => [row.barangay, row.digest]));
    }

    async function submissions(selected, id) {
        // Use the existing append-only audit store for receipts. Read older receipts
        // from the initial release when its table exists. No runtime DDL is needed.
        const [events] = await db.execute(`SELECT details FROM system_audit_logs
            WHERE action=? AND JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(details),details,'{}'),'$.report_month'))=?
            ORDER BY id DESC`, [submissionAction, selected]);
        const receipts = new Map();
        for (const {details} of events) {
            const event = JSON.parse(details);
            const barangayId = Number(event.barangay_id);
            if ((id === undefined || barangayId === Number(id)) && !receipts.has(barangayId)) {
                receipts.set(barangayId, {...event, summary:event.report_summary});
            }
        }
        const [tables] = await db.query("SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='barangay_monthly_submissions'");
        if (tables.length) {
            const scope = id === undefined ? '' : ' AND barangay_id=?';
            const params = id === undefined ? [selected] : [selected, id];
            const [legacy] = await db.execute(`SELECT barangay_id,digest,summary,DATE_FORMAT(submitted_at,'%Y-%m-%dT%H:%i:%sZ') AS submitted_at
                FROM barangay_monthly_submissions WHERE month=?${scope}`, params);
            for (const row of legacy) if (!receipts.has(Number(row.barangay_id))) receipts.set(Number(row.barangay_id), row);
        }
        return [...receipts.values()];
    }

    function receipt(saved, current, confirmedDigest) {
        const summary = typeof saved?.summary === 'string' ? JSON.parse(saved.summary) : saved?.summary;
        const confirmed = confirmedDigest === current.digest;
        return {
            status: confirmed ? 'confirmed' : saved?.digest === current.digest ? 'submitted' : saved || confirmedDigest ? 'changed' : 'unsubmitted',
            submitted_at: saved?.submitted_at ?? null,
            submitted_total: summary?.total ?? null
        };
    }

    async function bhwReport(selected, place) {
        const rows = await monthRows(db, selected, place.id);
        const current = summarize(rows, place.name);
        const byDate = new Map();
        for (const row of rows) {
            if (!byDate.has(row.date_recorded)) byDate.set(row.date_recorded, []);
            byDate.get(row.date_recorded).push(row);
        }
        const days = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, cases]) => {
            const {total, pending, other} = summarize(cases, place.name);
            return {date, total, pending, other};
        });
        const [saved] = await submissions(selected, place.id);
        const confirmed = (await confirmations(selected)).get(place.name);
        const today = todayPeriod(now());
        return {
            month: selected, ...current, days, ...receipt(saved, current, confirmed),
            closed: selected < today.start.slice(0, 7), can_submit: canSubmit(selected, today)
        };
    }

    const bhw = '/api/bhw/reports/monthly-submission';
    app.get(bhw, route('bhw', async req => {
        const selected = period(req.query.month);
        const place = await assignedBarangay(req.user);
        return bhwReport(selected, place);
    }));
    app.post(bhw, route('bhw', async req => {
        const selected = period(req.body?.month);
        if (!canSubmit(selected, todayPeriod(now()))) throw fail('Submission opens on the last day of the month in Philippine time.');
        if (req.body?.reviewed !== true) throw fail('Review and confirm the monthly case totals first.');
        const place = await assignedBarangay(req.user);
        const report = await bhwReport(selected, place);
        if (report.digest !== req.body.digest) throw fail('The case totals changed. Review the refreshed report before submitting.', 409);
        if (report.pending) throw fail('Resolve pending disease classifications before submitting this report.', 409);
        if (report.status === 'confirmed' || report.status === 'submitted') return report;
        const { counts, total, other, digest } = report;
        await createSystemAudit(db).record(req.user, submissionAction, {
            summary: 'BHW reviewed and submitted the monthly case totals.',
            report_summary: {counts, total, other}, report_month: selected, barangay_id: Number(place.id),
            digest, submitted_at: now().toISOString(), target_type: 'Monthly report',
            target_id: selected + ' / ' + place.name, outcome: 'Succeeded'
        });
        return bhwReport(selected, place);
    }));

    app.get('/api/admin/reports/monthly-submissions', route('admin', async req => {
        const selected = period(req.query.month);
        const today = todayPeriod(now());
        if (!canSubmit(selected, today)) throw fail('The inbox opens for this month on its last day.');
        const [[places], cases, saved, confirmed] = await Promise.all([
            db.execute('SELECT id,name FROM barangays'),
            monthRows(db, selected),
            submissions(selected),
            confirmations(selected)
        ]);
        const submitted = new Map(saved.map(row => [Number(row.barangay_id), row]));
        const ids = new Map(places.map(place => [place.name, Number(place.id)]));
        return {month:selected, closed:selected < today.start.slice(0, 7), data: BARANGAYS.map(barangay => {
            const current = summarize(cases, barangay);
            return {barangay, total:current.total, pending:current.pending,
                ...receipt(submitted.get(ids.get(barangay)), current, confirmed.get(barangay))};
        })};
    }));
}

module.exports = { registerMonthlyReportSubmissions };
