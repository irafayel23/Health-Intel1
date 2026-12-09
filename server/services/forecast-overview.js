'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const D = require('./monthly-data');
const H = require('./forecast-horizons');
const { createLowCountSarimaDemo, metrics } = require('./seasonal6200-sarima-demo');
const { createConditionalCmp } = require('./conditional-pooled-cmp');

const DEMO_HASH = 'b939526a39eea1d888c74f7794f0b93b9972ab91d2bbf03e5c832ef26db8eddb';

function probabilityOf(row) {
    if (!row || row.reason) return null;
    return { count: row.count, exact: row.exact, nearby: row.nearby, range80: row.range80, range95: row.range95,
        ...(Array.isArray(row.probabilities) ? { distribution: row.probabilities } : {}) };
}

function detail(fit) {
    if (!fit?.usable) return null;
    return { order: fit.order, seasonal_order: fit.seasonal_order, params: fit.params,
        seasonal_evidence: fit.annual?.grade, roots: fit.minimum_finite_root, residuals: fit.ljung_box,
        selection: fit.selection_status, converged: fit.converged };
}

function displayRows(views, board, probabilities, previousTarget) {
    return views.map(view => {
        const estimate = ({ target, horizon, outside }) => {
            const forecast = outside ? null : view.production[horizon];
            return { target, horizon, status: outside ? 'outside' : forecast?.prediction != null ? 'available' : 'unavailable',
                mean: forecast?.prediction ?? null, lower: forecast?.lower ?? null, upper: forecast?.upper ?? null,
                probability: forecast?.prediction != null ? probabilities(view, horizon) : null, validation: 'exploratory_probability' };
        };
        const estimates = board.map(estimate);
        const performance = H.HORIZONS.map(horizon => {
            const record = view.protocols['80_20'][horizon];
            return record && { horizon, metrics: record.metrics, rows: record.rows.map(({ target, cutoff, actual, prediction }) => ({ target, cutoff, actual, prediction })) };
        }).filter(Boolean);
        return { disease: view.disease, barangay: view.barangay, estimates,
            ...(previousTarget && { previous_estimate: estimate(previousTarget) }),
            history: view.dates.map((month, index) => ({ month, cases: view.history[index] })),
            model: detail(view.production[1].diagnostics), performance };
    });
}

function createForecastDemo() {
    const baseline = createLowCountSarimaDemo();
    const cmp = createConditionalCmp();
    let evidence;
    function load() {
        const options = baseline.options();
        if (evidence) return evidence;
        const raw = fs.readFileSync(path.join(__dirname, '../data/seasonal-sarima-6200/multihorizon-demo.json'));
        if (crypto.createHash('sha256').update(raw).digest('hex') !== DEMO_HASH) throw D.fail('The demonstration forecasts failed verification.', 503);
        const packet = JSON.parse(raw);
        if (packet.schema !== 1 || packet.cutoff !== options.context.cutoff ||
            packet.baseline !== options.provenance.version || packet.dataset_sha256 !== options.provenance.dataset_sha256 ||
            packet.rows.length !== 70) throw D.fail('The demonstration forecasts failed verification.', 503);
        evidence = { packet, extras: new Map(packet.rows.map(row => [H.keyFor(row.disease, row.barangay), row])) };
        return evidence;
    }
    return function demo(source, barangay, requested) {
        const { packet, extras } = load();
        const reference = requested || H.shift(packet.cutoff, source === 'delayed' ? 2 : 1);
        if (reference <= packet.cutoff) throw D.fail('Choose a month after the demonstration cutoff.');
        const targets = H.windowFrom(packet.cutoff, reference);
        const probabilities = new Map();
        const savedScopes = D.DISEASES.flatMap(disease => (barangay ? [barangay] : D.BARANGAYS).map(place =>
            baseline.forecast({ disease, barangay: place })
        ));
        const views = cmp.augmentMany(savedScopes).map(saved => {
            const view = saved.view;
            const fileKey = H.keyFor(view.disease, view.barangay);
            const extra = extras.get(fileKey);
            if (!extra || extra.estimates[1] !== view.production[1].prediction) throw D.fail('The demonstration scope failed verification.', 503);
            if (cmp.enabled) {
                const original = saved.experimental_probability;
                probabilities.set(fileKey, { ...extra.probabilities, 1: original?.status === 'available' ? original : null });
            }
            for (const horizon of H.HORIZONS.slice(1)) {
                const interval = extra.intervals?.[horizon - 1];
                view.production[horizon] = { prediction: extra.estimates[horizon], lower: interval?.[0] ?? null, upper: interval?.[1] ?? null };
                const rows = extra.replay[horizon];
                view.protocols['80_20'][horizon] = { rows, metrics: metrics(rows) };
            }
            return view;
        });
        const firstTarget = H.shift(packet.cutoff, 1);
        const previousTarget = reference > firstTarget
            ? { target: firstTarget, horizon: 1, previous: true, outside: false } : null;
        return {
            source, status: 'demonstration', cutoff: packet.cutoff, reference,
            targets, previous_target: previousTarget, missing: previousTarget?.target ?? null,
            issued: null, dataset_version: packet.dataset_sha256, model_version: packet.baseline, barangay: barangay ?? null,
            rows: displayRows(views, targets, (view, horizon) => {
                const row = probabilities.get(H.keyFor(view.disease, view.barangay))?.[horizon];
                return probabilityOf(row?.lo80 !== undefined ? { ...row, range80: [row.lo80, row.hi80], range95: [row.lo95, row.hi95] } : row);
            }, previousTarget)
        };
    };
}

// Aggregate projection of the verified November 2026 study run.
const MHO_STUDY_HASH = '13ef407e57eb507a4f6f5b5927eaa8714fb4b9e6dcf081b83e60a3b7f1a7ac8a';
// December (lead time 1) extracted from the same frozen 47-month study run.
const DECEMBER_CMP_HASH = 'c4a74185d68dc9c7d607b5400b07218e75c36d83455894b13bba173944111565';
let mhoStudy;
function mhoStudyOverview() {
    if (!mhoStudy) {
        const bytes = fs.readFileSync(path.join(__dirname, '../data/mho-study-predictions-2027-q1.json'));
        if (crypto.createHash('sha256').update(bytes).digest('hex') !== MHO_STUDY_HASH)
            throw D.fail('The saved MHO study predictions failed verification.', 503);
        const study = JSON.parse(bytes);
        // Check the canonical Git text so Windows and Linux checkouts agree.
        const traceText = fs.readFileSync(path.join(__dirname, '../../assets/js/shared/sarima-study-traces-2027-q1.json'), 'utf8').replace(/\r\n/g, '\n');
        const traceHash = crypto.createHash('sha256').update(traceText).digest('hex');
        if (traceHash !== '2cad1b549acf3e15569002e342a292afdfbabf650754b2cb85973ed539de0891')
            throw D.fail('The saved study calculation traces failed verification.', 503);
        const trace = JSON.parse(traceText);
        const firstTarget = H.shift(study.cutoff, 1);
        if (trace.cutoff !== study.cutoff || trace.model_version !== study.model_version || trace.dataset_version !== study.dataset_version)
            throw D.fail('The saved study calculation traces do not match the prediction version.', 503);
        const cmpText = fs.readFileSync(path.join(__dirname, '../data/mho-study-cmp-2026-12.json'), 'utf8').replace(/\r\n/g, '\n');
        if (crypto.createHash('sha256').update(cmpText).digest('hex') !== DECEMBER_CMP_HASH)
            throw D.fail('The December study probabilities failed verification.', 503);
        const december = JSON.parse(cmpText);
        if (december.model_version !== study.model_version || december.dataset_version !== study.dataset_version ||
            december.cutoff !== study.cutoff || december.target !== firstTarget || december.rows.length !== study.rows.length)
            throw D.fail('The December probabilities do not match the saved study version.', 503);
        const probabilities = new Map(december.rows.map(row => [H.keyFor(row.disease, row.barangay), row]));
        if (probabilities.size !== study.rows.length)
            throw D.fail('The December study probability scope is invalid.', 503);
        const rows = study.rows.map(row => {
            const firstStep = trace.rows[row.disease + '|' + row.barangay]?.steps[0];
            if (firstStep?.month !== firstTarget || !Number.isFinite(firstStep.mean))
                throw D.fail('The saved first-month study prediction is unavailable.', 503);
            const mean = Math.max(0, firstStep.mean);
            const probability = probabilities.get(H.keyFor(row.disease, row.barangay));
            if (!probability || probability.target !== firstTarget || probability.horizon !== 1 ||
                Math.abs(probability.mean - mean) > 1e-10)
                throw D.fail('A December study probability does not match its SARIMA estimate.', 503);
            const first = { target:firstTarget, horizon:1, status:'available', mean, lower:null, upper:null,
                probability: { ...probabilityOf(probability), nu:probability.nu, zero:probability.probabilities[0],
                    adjacent:probability.probabilities.slice(Math.max(0, probability.count-1), probability.count+2) },
                validation:'exploratory_probability' };
            return { ...row, estimates:[first, ...row.estimates.slice(0, 2)] };
        });
        const targets = H.windowFrom(study.cutoff, firstTarget);
        mhoStudy = { ...study, reference:firstTarget, targets, rows };
    }
    return { ...mhoStudy, expired: D.currentMonth(new Date()) > mhoStudy.targets.at(-1).target };
}

module.exports = { createForecastDemo, displayRows, probabilityOf, mhoStudyOverview };
