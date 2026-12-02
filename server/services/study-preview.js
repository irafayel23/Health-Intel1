'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const D = require('./monthly-data');
const H = require('./forecast-horizons');
const { displayRows, probabilityOf } = require('./forecast-overview');
const { validateRow } = require('./conditional-pooled-cmp');
const { createSystemAudit } = require('./system-audit');

const DIRECTORY = path.join(__dirname, '../data/operational-predictions/study-preview');
const EDITION = 'health-intel-demo-47m-202611-v1';
const RUN = 'e7ca389c-94ec-4223-9200-948c03cc50ed';
const DATA = '2848814806ffac51b2365b9b90697df3a4b5b399776ed9351bf3f68f034077d7';
const OUTPUT = '6f04a1a4782efcb0aab6c214a2ec26a423969625fe4c750f62d2183c0b4ee63d';
const PROBABILITY = 'c6cbfbadd72484e35670ad6b764b7e5699985ba0dd3fa91a7fbea728c449216c';
const REFERENCE = '2026-12';
const APPROVED = 'Study Prediction Version Approved';
const PUBLISHED = 'Study Prediction Version Published';

function createStudyPreview(db, { directory = DIRECTORY, now = () => new Date() } = {}) {
    let saved;
    function file(name, expected) {
        const bytes = fs.readFileSync(path.join(directory, name));
        if (expected && crypto.createHash('sha256').update(bytes).digest('hex') !== expected)
            throw D.fail('The stored study evidence failed verification.', 503);
        return bytes;
    }

    function load() {
        if (saved) return saved;
        if (!fs.existsSync(path.join(directory, 'execution.json'))) return null;
        const execution = JSON.parse(file('execution.json'));
        const input = JSON.parse(file('input.json'));
        const output = JSON.parse(file('output.json', OUTPUT));
        const packet = JSON.parse(file('distributions.json', PROBABILITY));
        file('combined_historical_cases.csv', DATA);
        if (execution.state !== 'validated' || execution.dataset !== EDITION || execution.dataset_sha256 !== DATA ||
            execution.output_sha256 !== OUTPUT || execution.input_sha256 !== D.hash(input) ||
            input.mode !== D.MIXED || input.report_digests?.length !== 0 || input.start !== '2023-01' ||
            input.cutoff !== '2026-11' || input.forecast_format !== H.FORMAT ||
            packet.status !== 'research_draft' || packet.edition !== EDITION ||
            packet.csv_sha256 !== DATA || packet.sarima_output_sha256 !== OUTPUT || packet.rows.length !== 280)
            throw D.fail('The stored study evidence did not match the training version.', 503);
        const checked = H.extend(input, output, D.validateOutput(input, output));
        const probabilities = new Map();
        for (const row of packet.rows) {
            const scope = H.keyFor(row.disease, row.barangay);
            const key = scope + '|' + row.horizon;
            const step = checked.views[scope]?.production[row.horizon];
            if (!H.HORIZONS.includes(row.horizon) || probabilities.has(key) || step?.prediction !== row.mean ||
                row.target !== H.shift(input.cutoff, row.horizon))
                throw D.fail('The study distribution differs from the saved SARIMA estimate.', 503);
            validateRow(row);
            probabilities.set(key, row);
        }
        saved = { execution, input, checked, probabilities };
        return saved;
    }

    async function events(c = db) {
        const [rows] = await c.execute(
            'SELECT action, details FROM system_audit_logs WHERE action IN (?, ?) ORDER BY id DESC',
            [APPROVED, PUBLISHED]);
        const result = {};
        for (const row of rows) {
            const detail = JSON.parse(row.details);
            if (detail.target_id === RUN && detail.output_sha256 === OUTPUT && detail.probability_sha256 === PROBABILITY)
                result[row.action] ??= detail;
        }
        return result;
    }

    async function overview(barangay, review = false) {
        const evidence = load();
        if (!evidence) return null;
        const state = await events();
        const published = state[PUBLISHED];
        if (!review && !published) return null;

        const { input, execution, checked, probabilities } = evidence;
        const actualReference = D.currentMonth(now());
        const reference = actualReference < REFERENCE ? REFERENCE : actualReference;
        const targets = H.upcoming(input.cutoff, reference);
        const views = Object.values(checked.views).filter(v => !barangay || v.barangay === barangay);
        return {
            source: 'demo', status: 'demonstration', cutoff: input.cutoff, reference,
            simulated_reference: actualReference < REFERENCE,
            targets, issued: published?.issued ?? null,
            study: { approval: published ? 'published' : state[APPROVED] ? 'approved' : 'awaiting_approval',
                training_completed: execution.end, dataset: EDITION, prediction_count: probabilities.size,
                cmp_version: PROBABILITY, ...(review && { review_digest: PROBABILITY }) },
            model_version: RUN, dataset_version: DATA, barangay: barangay ?? null,
            rows: displayRows(views, targets, (view, h) => {
                const fit = probabilities.get(H.keyFor(view.disease, view.barangay) + '|' + h);
                return { ...probabilityOf(fit), nu: fit.nu, zero: fit.probabilities[0],
                    adjacent: fit.probabilities.slice(Math.max(0, fit.count - 1), fit.count + 2) };
            })
        };
    }

    async function transition(action, body, user) {
        if (user.role !== 'admin') throw D.fail('Admin access is required.', 403);
        if (!load()) throw D.fail('The study version is unavailable.', 404);
        if (body?.acknowledged !== true || body?.review_digest !== PROBABILITY)
            throw D.fail('Review this study version before confirming.', 409);
        const c = await db.getConnection();
        try {
            const [[lease]] = await c.query("SELECT GET_LOCK('health_intel_monthly_predictions', 0) AS acquired");
            if (!lease?.acquired) throw D.fail('Another prediction update is in progress.', 409);
            try {
                await c.beginTransaction();
                try {
                    const state = await events(c);
                    if (action === PUBLISHED && !state[APPROVED])
                        throw D.fail('Approve this preview before publication.', 409);
                    if (!state[action]) {
                        const audit = createSystemAudit(c);
                        const detail = { target_type: 'Study prediction version', target_id: RUN, dataset: EDITION,
                            dataset_sha256: DATA, output_sha256: OUTPUT, probability_sha256: PROBABILITY,
                            outcome: 'Succeeded', issued: now().toISOString() };
                        if (action === APPROVED) {
                            await audit.record(user, 'Study Dataset Registered', { ...detail, target_type: 'Study dataset', target_id: EDITION });
                            await audit.record(user, 'Study Prediction Version Registered', detail);
                        }
                        await audit.record(user, action, detail);
                    }
                    await c.commit();
                } catch (error) {
                    await c.rollback();
                    throw error;
                }
            } finally {
                await c.query("SELECT RELEASE_LOCK('health_intel_monthly_predictions')");
            }
        } finally {
            c.release();
        }
        return { status: action === APPROVED ? 'approved' : 'published' };
    }

    return { overview,
        approve: (body, user) => transition(APPROVED, body, user),
        publish: (body, user) => transition(PUBLISHED, body, user) };
}

module.exports = { createStudyPreview };
