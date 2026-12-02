'use strict';

const { BARANGAYS, fail, month } = require('./monthly-data');
const { createSystemAudit } = require('./system-audit');

async function migrateForecastPopulation(db) {
    await db.query("CREATE TABLE IF NOT EXISTS forecast_population_approvals (" +
        "barangay VARCHAR(100) NOT NULL, as_of DATE NOT NULL, residents INT UNSIGNED NOT NULL, " +
        "source VARCHAR(255) NOT NULL, approved_by VARCHAR(50) NOT NULL, " +
        "approved_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (barangay, as_of)) ENGINE=InnoDB");
}

function role(user, expected) {
    if (user?.role !== expected) throw fail(expected === 'mho' ? 'MHO access is required.' : 'Admin access is required.', 403);
}
function required(value, label, limit) {
    if (typeof value !== 'string' || value.trim().length === 0 || value.trim().length > limit)
        throw fail(label + ' must contain 1–' + limit + ' characters.');
    return value.trim();
}
function dateOnly(value) {
    const valid = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        value >= '1900-01-01' && value <= '2199-12-31' &&
        Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
    if (!valid) throw fail('Enter a valid population reference date.');
    return value;
}

function createForecastPopulation(db) {
    async function transaction(work) {
        const c = await db.getConnection();
        try {
            await c.beginTransaction();
            try {
                const result = await work(c);
                await c.commit();
                return result;
            } catch (error) {
                await c.rollback();
                if (error.code === 'ER_DUP_ENTRY') throw fail('This record changed. Reload it before trying again.', 409);
                throw error;
            }
        } finally {
            c.release();
        }
    }
    async function populations(user, targets) {
        if (!['admin','mho'].includes(user?.role)) throw fail('Population review access is required.', 403);
        if (targets.length < 1 || targets.length > 4) throw fail('Choose up to four forecast months.');
        targets.forEach(month);
        const [rows] = await db.execute("SELECT barangay, DATE_FORMAT(as_of,'%Y-%m-%d') AS asOf, residents, source " +
            "FROM forecast_population_approvals WHERE as_of<=? ORDER BY as_of DESC",
            [targets.slice().sort().at(-1) + '-01']);
        return Object.fromEntries(targets.map(target => [target, Object.fromEntries(BARANGAYS.flatMap(name => {
            const entry = rows.find(row => row.barangay === name && row.asOf <= target + '-01');
            return entry ? [[name, { ...entry, residents: Number(entry.residents) }]] : [];
        }))]));
    }
    async function approvePopulation(user, body) {
        role(user, 'admin');
        const { barangay, residents, asOf, acknowledged } = body || {};
        if (!BARANGAYS.includes(barangay) || !Number.isSafeInteger(residents) || residents < 1 || residents > 4294967295 || acknowledged !== true)
            throw fail('Select a barangay, enter a positive population and confirm its approved source.');
        const date = dateOnly(asOf);
        const source = required(body.source, 'Source', 255);
        return transaction(async c => {
            await c.execute("INSERT INTO forecast_population_approvals (barangay,as_of,residents,source,approved_by) VALUES (?,?,?,?,?) " +
                "ON DUPLICATE KEY UPDATE residents=?, source=?, approved_by=?, approved_at=CURRENT_TIMESTAMP",
                [barangay, date, residents, source, user.system_id, residents, source, user.system_id]);
            await createSystemAudit(c).record(user, 'Forecast Population Approved',
                { target_type: 'Barangay population', target_id: barangay, outcome: 'Succeeded',
                    summary: barangay + ' · ' + date + ' · ' + residents + ' residents · ' + source });
            return { barangay, asOf: date, residents, source };
        });
    }
    return { populations, approvePopulation };
}

module.exports = { createForecastPopulation, migrateForecastPopulation };
