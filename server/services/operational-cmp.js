'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const D = require('./monthly-data');
const H = require('./forecast-horizons');
const { validateRow } = require('./conditional-pooled-cmp');

const POLICY = 'conditional-pooled-CMP';
const POLICY_HASH = '0cbff37d20f6aaa6b2f494b227c1792dc3eef5b465e2e2ef425e32acf25a9e58';
const MATH_HASH = '89b77ff5ac90875462a39f8e73eba621d75ad377374faf513601e9da1cff9915';
const MODE = 'verified_operational_monthly_snapshot';
const WORKER = path.join(__dirname, '../forecasting/conditional-cmp');
const REASONS = new Set([
    'SARIMA_unavailable', 'insufficient_prior_prediction_pairs', 'zero_mean_positive_training_outcome',
    'optimizer_failed', 'boundary_optimum', 'optimality_failed', 'numerical_failure', 'distribution_failed',
]);

function unavailable(reason) {
    return { schema: 1, status: 'unavailable', experimental: true, policy: POLICY, reason };
}

// validateOutput has checked each date, actual, training prefix, and accepted SARIMA fit.
function earlierPairs({ input, output, result }) {
    const extended = input?.forecast_format === H.FORMAT;
    return output.scopes.flatMap(scope => (extended ? H.HORIZONS : [1]).map(horizon => ({
        disease: scope.disease,
        barangay: scope.barangay,
        ...(extended ? { horizon, target: H.shift(input.cutoff, horizon) } : {}),
        mean: result.views[H.keyFor(scope.disease, scope.barangay)].production[horizon].prediction,
        prior_pairs: scope.outputs.filter(o => o.n + horizon - 1 < scope.history.length)
            .map(o => ({ step: H.step(o.sarima, horizon), o }))
            .filter(({ step }) => step)
            .map(({ step, o }) => ({ mu: step.prediction, y: scope.history[o.n + horizon - 1], j: o.n, barangay: scope.barangay })),
    })));
}


function binding(run, verified) {
    const { input, output } = verified;
    return {
        mode: MODE, sarima_version: run, dataset_sha256: D.hash(input), sarima_output_sha256: D.hash(output),
        sarima_policy_sha256: input.policy_sha256, cmp_policy: POLICY, cmp_policy_sha256: POLICY_HASH,
        cmp_source_sha256: MATH_HASH, cutoff: input.cutoff, target: input.target,
        ...(input.forecast_format === H.FORMAT ? { horizons: H.HORIZONS } : {}),
    };
}

function validatePacket(packet, run, verified) {
    const expected = binding(run, verified);
    const extended = !!expected.horizons;
    if (packet.schema !== (extended ? 2 : 1) || D.hash(packet.binding) !== D.hash(expected) ||
        packet.review?.genuine_history_reviewed !== true || packet.review.outcomes_unknown !== true || !packet.review.reviewed_by ||
        !Number.isFinite(Date.parse(packet.review.reviewed_at)) ||
        D.currentMonth(new Date(packet.review.reviewed_at)) !== expected.target ||
        !Array.isArray(packet.rows) || packet.rows.length !== Object.keys(verified.result.views).length * (extended ? 4 : 1)) {
        throw Error('Operational probability binding is invalid');
    }
    const seen = new Set();
    for (const row of packet.rows) {
        const horizon = extended ? row.horizon : 1;
        const scope = H.keyFor(row.disease, row.barangay);
        const key = scope + '\0' + horizon;
        if (extended && (!H.HORIZONS.includes(horizon) || row.target !== H.shift(expected.cutoff, horizon))) throw Error('Invalid probability target');
        const forecast = verified.result.views[scope]?.production[horizon];
        if (!forecast || seen.has(key) || row.mean !== forecast.prediction ||
            (forecast.actual_model !== 'SARIMA' && row.reason !== 'SARIMA_unavailable')) {
            throw Error('Operational probability scope or mean is invalid');
        }
        seen.add(key);
        if (row.reason) {
            if (!REASONS.has(row.reason) || Object.hasOwn(row, 'probabilities') ||
                (row.reason === 'SARIMA_unavailable') !== (forecast.prediction === null)) {
                throw Error('Invalid unavailable probability');
            }
        } else {
            validateRow(row);
        }
    }
    return packet;
}

async function calculate(python, scopes) {
    const source = fs.readFileSync(path.join(WORKER, 'frozen_math.py'), 'utf8').replace(/\r\n/g, '\n');
    if (crypto.createHash('sha256').update(source).digest('hex') !== MATH_HASH) {
        throw Error('Frozen COM-Poisson calculation failed integrity verification');
    }
    return new Promise((resolve, reject) => {
        const child = execFile(python, ['-I', '-X', 'utf8', '-B', path.join(WORKER, 'calculate.py')], {
            cwd: WORKER, windowsHide: true, timeout: 300000, maxBuffer: 16 * 1024 * 1024,
        }, (error, stdout) => {
            if (error) return reject(error);
            try { resolve(JSON.parse(stdout)); } catch (parseError) { reject(parseError); }
        });
        child.stdin.on('error', reject);
        child.stdin.end(JSON.stringify(scopes));
    });
}

function summary(packet) {
    if (!packet) return { status: 'unavailable' };
    const available = packet.rows.filter(row => !row.reason);
    const reasons = {};
    for (const row of packet.rows) {
        if (row.reason) reasons[row.reason] = (reasons[row.reason] || 0) + 1;
    }
    return { status: available.length ? 'prepared' : 'ineligible', available: available.length, reasons,
        sha256: D.hash(packet), ...(packet.schema === 2 ? {
            by_horizon: Object.fromEntries(H.HORIZONS.map(h => [h, available.filter(row => row.horizon === h).length]))
        } : {}) };
}

function scoreOutcomes(packet, horizon, outcomes) {
    if (!packet || !outcomes.length) return null;
    const byScope = new Map(packet.rows.filter(row => (row.horizon ?? 1) === horizon && !row.reason)
        .map(row => [H.keyFor(row.disease,row.barangay),row]));
    let count = 0, brier = 0, logLoss = 0, rps = 0, coverage80 = 0, coverage95 = 0, zeroProbability = 0;
    for (const outcome of outcomes) {
        const row = byScope.get(H.keyFor(outcome.disease,outcome.barangay));
        if (!row) continue;
        const actual = outcome.actual;
        const probabilities = row.probabilities;
        count++;
        brier += (row.positive - Number(actual > 0)) ** 2;
        const observed = probabilities[actual] || 0;
        if (observed > 0) logLoss -= Math.log(observed);
        else zeroProbability++;
        let cdf = 0;
        for (let threshold = 0; threshold < probabilities.length; threshold++) {
            cdf += probabilities[threshold];
            rps += (Math.min(1,cdf) - Number(actual <= threshold)) ** 2;
        }
        rps += Math.max(0,actual-probabilities.length);
        coverage80 += Number(actual >= row.range80[0] && actual <= row.range80[1]);
        coverage95 += Number(actual >= row.range95[0] && actual <= row.range95[1]);
    }
    return count ? { count, brier_positive: brier/count, log_loss: zeroProbability ? null : logLoss/count,
        zero_probability: zeroProbability, rps: rps/count, coverage80: coverage80/count, coverage95: coverage95/count } : null;
}

async function publishedDigest(db, run) {
    const [[event]] = await db.execute(
        `SELECT details FROM system_audit_logs
         WHERE action='Predictions Published'
           AND CASE WHEN JSON_VALID(details) THEN JSON_UNQUOTE(JSON_EXTRACT(details,'$.target_id')) END=?
         ORDER BY id LIMIT 1`, [run],
    );
    const digest = event && JSON.parse(event.details).probability_sha256;
    return /^[a-f0-9]{64}$/.test(digest || '') ? digest : null;
}

module.exports = { earlierPairs, binding, validatePacket, calculate, summary, scoreOutcomes, unavailable, publishedDigest };
