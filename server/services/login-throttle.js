const crypto = require('node:crypto');
const { transaction } = require('./database-transaction');

const WAIT_SECONDS = [60, 300, 900];
const FAILURE_WINDOW_MS = 15 * 60_000;

async function migrateLoginThrottle(db) {
    await db.query(`CREATE TABLE IF NOT EXISTS login_attempt_limits (
        account_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
        failure_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
        lock_level TINYINT UNSIGNED NOT NULL DEFAULT 0,
        blocked_until BIGINT UNSIGNED NOT NULL DEFAULT 0,
        window_started_at BIGINT UNSIGNED NOT NULL DEFAULT 0
    ) ENGINE=InnoDB`);
}

function accountKey(systemId) {
    return crypto.createHash('sha256').update(systemId.toUpperCase()).digest('hex');
}

function waitResponse(seconds) {
    return {
        status: 429,
        retryAfter: seconds,
        body: { success: false, code: 'ACCOUNT_COOLDOWN', error: `Too many incorrect login attempts. Please wait ${seconds} seconds before trying again.`, retry_after_seconds: seconds }
    };
}

function createLoginThrottle(db, { now = Date.now } = {}) {
    let ready;
    // Existing production storage needs only normal SELECT/INSERT/UPDATE/DELETE rights.
    // Local installs can create missing storage with their existing migration privileges.
    const initialize = () => ready || (ready = db.query('SELECT account_key,failure_count,lock_level,blocked_until,window_started_at FROM login_attempt_limits LIMIT 0')
        .catch(async error => {
            if (error.code === 'ER_NO_SUCH_TABLE') return migrateLoginThrottle(db);
            if (error.code !== 'ER_BAD_FIELD_ERROR') throw error;
            try {
                await db.query('ALTER TABLE login_attempt_limits ADD COLUMN window_started_at BIGINT UNSIGNED NOT NULL DEFAULT 0');
            } catch (migrationError) {
                if (migrationError.code !== 'ER_DUP_FIELDNAME') throw migrationError;
            }
        })
        .catch(error => { ready = null; throw error; }));
    return {
        // Serialize verification and counter updates across requests and server instances.
        // The database preserves waits through refreshes, IP changes and server restarts.
        async attempt(systemId, verify) {
            await initialize();
            const key = accountKey(systemId);
            return transaction(db, async connection => {
                const [rows] = await connection.execute('SELECT failure_count,lock_level,blocked_until,window_started_at FROM login_attempt_limits WHERE account_key = ? FOR UPDATE', [key]);
                const state = rows[0] || { failure_count: 0, lock_level: 0, blocked_until: 0, window_started_at: 0 };
                if (Number(state.blocked_until) > now()) {
                    return { ...waitResponse(Math.max(1, Math.ceil((Number(state.blocked_until) - now()) / 1000))), alreadyBlocked: true };
                }
                const outcome = await verify(connection);
                if (outcome.body.success) {
                    await connection.execute('DELETE FROM login_attempt_limits WHERE account_key = ?', [key]);
                } else if (outcome.wrongCredentials) {
                    const attemptedAt = now();
                    const previousBlock = Number(state.blocked_until);
                    if (!previousBlock || attemptedAt - previousBlock >= FAILURE_WINDOW_MS) {
                        state.lock_level = 0;
                        state.blocked_until = 0;
                    }
                    if (!Number(state.window_started_at) || attemptedAt - Number(state.window_started_at) >= FAILURE_WINDOW_MS) {
                        state.failure_count = 0;
                        state.window_started_at = attemptedAt;
                    }
                    state.failure_count += 1;
                    let wait;
                    if (state.failure_count >= 5) {
                        state.failure_count = 0;
                        state.lock_level = Math.min(state.lock_level + 1, WAIT_SECONDS.length);
                        wait = WAIT_SECONDS[state.lock_level - 1];
                        state.blocked_until = attemptedAt + wait * 1000;
                        state.window_started_at = 0;
                    }
                    await connection.execute(`INSERT INTO login_attempt_limits (account_key,failure_count,lock_level,blocked_until,window_started_at)
                        VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE failure_count=VALUES(failure_count),lock_level=VALUES(lock_level),
                        blocked_until=VALUES(blocked_until),window_started_at=VALUES(window_started_at)`,
                    [key, state.failure_count, state.lock_level, state.blocked_until, state.window_started_at]);
                    if (wait) return waitResponse(wait);
                }
                return outcome;
            }, 'login:' + key);
        }
    };
}

module.exports = { createLoginThrottle, migrateLoginThrottle, accountKey };
