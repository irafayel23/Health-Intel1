'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rules } = require('../middleware/access-control');
const { registerAuthRoutes } = require('../routes/auth-routes');
const { registerIdentityRoutes } = require('../routes/identity-routes');

const retiredRoutes = ['/staff-admin-reviews', '/superadmin/staff-admin-reviews', '/superadmin/pending-admins'];

test('Superadmin owns staff onboarding and the separate Admin review routes are retired', () => {
    const allowed = (verb, path) => rules.find(([method, pattern]) => method === verb && pattern.test(path))?.[2];
    for (const endpoint of ['pending-users', 'active-users', 'denied-users', 'registration-evidence/MHO-QA']) {
        assert.deepEqual(allowed('GET', '/admin/' + endpoint), ['superadmin']);
    }
    for (const endpoint of ['approve-user', 'deny-user', 'undo-deny', 'suspend-user', 'restore-suspended']) {
        assert.deepEqual(allowed('POST', '/admin/' + endpoint), ['superadmin']);
    }
    for (const verb of ['GET', 'POST']) {
        for (const route of retiredRoutes) assert.equal(allowed(verb, route), undefined);
    }
    assert.deepEqual(allowed('POST', '/superadmin/staff-accounts'), ['superadmin']);
    assert.deepEqual(allowed('POST', '/superadmin/staff-roster'), ['superadmin']);
    assert.deepEqual(allowed('POST', '/activate-staff'), undefined); // Public entry validates the activation code.
    assert.deepEqual(allowed('GET', '/admin/audit-logs'), ['admin', 'superadmin']);
});

test('staff account route registration omits retired APIs and keeps roster and activation', () => {
    const registered = new Set();
    const app = Object.fromEntries(['get','post'].map(method => [method, path => {
        registered.add(method.toUpperCase() + ' ' + path);
    }]));
    registerAuthRoutes(app, {}, 'disposable-test-secret');
    registerIdentityRoutes(app, {}, {});

    for (const method of ['GET', 'POST']) {
        for (const route of retiredRoutes) assert.equal(registered.has(method + ' /api' + route), false);
    }
    for (const route of ['GET /api/superadmin/users', 'GET /api/superadmin/staff-roster',
        'POST /api/superadmin/staff-accounts', 'POST /api/activate-staff']) {
        assert.ok(registered.has(route), route);
    }
});
