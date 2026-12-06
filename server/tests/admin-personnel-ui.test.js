'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rules } = require('../middleware/access-control');

test('Superadmin owns staff onboarding and the separate Admin review routes are retired', () => {
    const allowed = (verb, path) => rules.find(([method, pattern]) => method === verb && pattern.test(path))?.[2];
    for (const endpoint of ['pending-users', 'active-users', 'denied-users', 'registration-evidence/MHO-QA']) {
        assert.deepEqual(allowed('GET', '/admin/' + endpoint), ['superadmin']);
    }
    for (const endpoint of ['approve-user', 'deny-user', 'undo-deny', 'suspend-user', 'restore-suspended']) {
        assert.deepEqual(allowed('POST', '/admin/' + endpoint), ['superadmin']);
    }
    for (const verb of ['GET', 'POST']) {
        assert.equal(allowed(verb, '/staff-admin-reviews'), undefined);
        assert.equal(allowed(verb, '/superadmin/staff-admin-reviews'), undefined);
    }
    assert.deepEqual(allowed('POST', '/superadmin/staff-accounts'), ['superadmin']);
    assert.deepEqual(allowed('POST', '/superadmin/staff-roster'), ['superadmin']);
    assert.deepEqual(allowed('POST', '/activate-staff'), undefined); // Public entry validates the activation code.
    assert.deepEqual(allowed('GET', '/admin/audit-logs'), ['admin', 'superadmin']);
});
