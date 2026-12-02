const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../../assets/js/shared/staff-access.js'), 'utf8');
const superadminUsers = fs.readFileSync(path.join(__dirname, '../../assets/js/superadmin/superadmin-users.js'), 'utf8');

test('the reissue roster check identifies missing employee IDs and exact field differences', () => {
    const context = vm.createContext({});
    vm.runInContext(superadminUsers, context);
    const staff = {employee_id:' emp-42 ',first_name:'Fixture',last_name:'Worker',role:'bhw',barangay_id:2,assigned_barangay:'North'};
    const roster = {...staff,employee_id:'EMP-42',barangay_id:3,barangay:'South',assigned_barangay:undefined};
    assert.equal(context.activationRosterCheck(staff, []).rosterEntry, undefined);
    const mismatch = context.activationRosterCheck(staff, [roster]);
    assert.equal(mismatch.rosterEntry, roster);
    assert.equal(JSON.stringify(mismatch.mismatches),JSON.stringify([['Assignment','North','South']]));
    roster.barangay_id = '2';
    assert.equal(context.activationRosterCheck(staff, [roster]).mismatches.length, 0);
    roster.last_name = 'worker';
    assert.equal(context.activationRosterCheck(staff, [roster]).mismatches[0][0], 'Last name');
});

function dialog({load}) {
    const confirm = {disabled:false};
    const status = {textContent:'Loading…', hidden:false};
    const form = {isConnected:true, hidden:true, innerHTML:'', addEventListener() {}, elements:{role:{addEventListener() {}}}};
    const popup = {querySelector: selector => selector === 'form' ? form : status};
    const requests = [];
    const window = {};
    const Swal = {
        getConfirmButton: () => confirm,
        async fire(options) {
            options.willOpen();
            assert.equal(confirm.disabled, true);
            await options.didOpen(popup);
            return {isConfirmed:false};
        }
    };
    vm.runInNewContext(source, {
        AbortSignal, Swal, window, HealthIntelText:{escape:String},
        fetch: async url => {
            requests.push(new URL(url).pathname);
            const data = await load(url);
            return {ok:true,json:async () => ({success:true,data})};
        }
    });
    return {staff:window.HealthIntelStaffAccess, confirm, status, form, requests};
}

test('roster entry and Admin review dialogs finish setup with the published SweetAlert API', async () => {
    const roster = dialog({load:async () => [{id:1,name:'Fixture barangay'}]});
    await roster.staff.addRosterEntry();
    assert.deepEqual(roster.requests, ['/api/superadmin/staff-barangays']);
    assert.match(roster.form.innerHTML, /First name/);
    assert.match(roster.form.innerHTML, /<option value="" selected disabled hidden>Choose role<\/option>/);
    assert.match(roster.form.innerHTML, /Fixture barangay/);
    assert.match(roster.form.innerHTML, /<option value="" selected disabled hidden>Select a barangay<\/option>/);
    assert.equal(roster.form.hidden, false);
    assert.equal(roster.status.hidden, true);
    assert.equal(roster.confirm.disabled, false);

    const reviews = dialog({load:async () => []});
    await reviews.staff.reviewAdminAccess(true);
    assert.deepEqual(reviews.requests, ['/api/staff-admin-reviews']);
    assert.match(reviews.form.innerHTML, /Request Admin review/);
    assert.equal(reviews.confirm.disabled, false);
});

test('a timeout replaces the loading message and keeps submission disabled', async () => {
    const reviews = dialog({load:async () => {throw new DOMException('Timed out', 'TimeoutError');}});
    await reviews.staff.reviewAdminAccess(true);
    assert.match(reviews.status.textContent, /timed out.*try again/i);
    assert.equal(reviews.form.hidden, true);
    assert.equal(reviews.confirm.disabled, true);
});
