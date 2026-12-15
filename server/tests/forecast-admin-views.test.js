const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const board = fs.readFileSync(path.join(__dirname, '../../assets/js/shared/forecast-board.js'), 'utf8');
const draft = { id: '11111111-1111-4111-8111-111111111111', status: 'ready', cutoff: '2026-10', prediction_start: '2026-12' };
const current = { id: '22222222-2222-4222-8222-222222222222', status: 'published', cutoff: '2026-09' };
const earlier = { id: '33333333-3333-4333-8333-333333333333', status: 'published', cutoff: '2026-08' };
const settle = () => new Promise(resolve => setImmediate(resolve));

function workspace(role, response, predictionSource, hidden = new Set()) {
    const calls = [], navigation = [], events = {};
    let poll;
    class Element {
        constructor(tag = 'div') {
            Object.assign(this, { tag, children: [], handlers: {}, dataset: {}, value: '', hidden: false, classes: new Set() });
            this.classList = { add: name => this.classes.add(name), remove: name => this.classes.delete(name) };
        }
        querySelector(){return null;}
        createTHead(){return this;}
        createTBody(){return this;}
        insertRow(){const tr=new Element('tr');this.append(tr);return tr;}
        append(...nodes) { this.children.push(...nodes); }
        replaceChildren(...nodes) { this.children = nodes; }
        add(option) { if (!this.children.length) this.value = option.value; this.append(option); }
        addEventListener(type, fn) { this.handlers[type] = fn; }
        focus() { this.focused = true; }
        setAttribute() {}
        removeAttribute() {}
        hasAttribute() { return false; }
        getClientRects() { return [{}]; }
        closest() { return this; }
    }
    const host = new Element();
    const nav=new Element();
    nav.append(new Element('button'),new Element('button'));
    if(role==='mho'||predictionSource==='current')host.querySelector=q=>q==='[data-validation-nav]'?nav:null;
    host.dataset.forecastBoard = role;
    if (predictionSource) host.dataset.predictionSource = predictionSource;
    vm.runInNewContext(board, {
        window: {
            addEventListener: (name, fn) => { events[name] = fn; },
            setInterval: (fn, delay) => { assert.equal(delay, 30000); poll = fn; },
            localStorage: { getItem: key => hidden.has(key.split(':').at(-1)) ? '1' : null },
            HealthIntelAdminAnalytics: { openTab: tab => navigation.push(tab) }
        },
        document: { querySelectorAll: () => [host], createElement: tag => new Element(tag) },
        Option: function(text, value) { return { text, value }; },
        MutationObserver: class { observe() {} }, URLSearchParams, AbortSignal,
        fetch: async rawUrl => {
            const url = new URL(rawUrl);
            calls.push(url);
            const result = await response(url);
            return { ok: !result.error, status: result.status || 200, json: async () => result };
        }
    });
    return {
        host, nav, calls, navigation, events, poll: () => poll(),
        toolbar: () => host.children[0],
        source: () => host.children[0].children[0].children[0],
        version: () => host.children[0].children[1],
        meta: () => host.children[0].children.at(-1),
        panel: () => host.children[1].children[0],
        actions: () => host.children[1].children[0].children[2].children
    };
}

test('an absent publication links to Training Results and still allows viewing the saved draft', async () => {
    const view = workspace('admin', url => url.pathname.endsWith('/versions')
        ? { success: true, data: { active: null, versions: [draft] } }
        : { success: false, error: 'Fixture boundary', status: 503 });
    await settle();
    assert.equal(view.calls.length, 1, 'an absent publication needs no overview request');
    assert.equal(view.panel().children[0].textContent, 'No predictions published yet');
    assert.equal(view.panel().dataset.state, 'empty');
    assert.equal(view.version().hidden, true);
    assert.deepEqual(view.actions().map(action => action.textContent), ['Open Training Results', 'View predictive preview']);
    await view.actions()[0].handlers.click();
    assert.deepEqual(view.navigation, ['results']);
    view.source().value = 'draft';
    view.source().handlers.change();
    await settle();
    assert.match(view.version().children[0].children[0].text,/Dec 2026 – Feb 2027/);
    assert.equal(view.calls.at(-1).searchParams.get('source'), 'published');
    assert.equal(view.calls.at(-1).searchParams.get('version'), draft.id);
});

test('without saved drafts Admin can open training or the explicitly labelled demonstration', async () => {
    const view = workspace('admin', url => url.pathname.endsWith('/versions')
        ? { success: true, data: { active: null, versions: [] } }
        : { success: false, error: 'Fixture boundary', status: 503 });
    await settle();
    assert.deepEqual(view.actions().map(action => action.textContent), ['Go to Model Training', 'View predictive preview']);
    view.actions()[0].handlers.click();
    assert.deepEqual(view.navigation, ['training']);
    await view.actions()[1].handlers.click();
    assert.equal(view.source().value, 'demo');
    assert.equal(view.calls.at(-1).searchParams.get('source'), 'demo');
});

test('main Admin analytics follows publication and uses the study only before the first release', async () => {
    let published = false;
    const view = workspace('admin', url => {
        if (url.searchParams.get('source') === 'published' && !published)
            return { success: false, error: 'Unpublished', code: 'OPERATIONAL_PREDICTIONS_UNPUBLISHED', status: 409 };
        return { success: false, error: 'Fixture boundary', status: 503 };
    }, 'current');
    await settle();
    assert.deepEqual(view.calls.map(url => url.searchParams.get('source')), ['published', 'demo']);
    assert.equal(view.toolbar().children.length, 1, 'only forecast metadata belongs in the main toolbar');
    published = true;
    view.events['healthintel:predictions-published']();
    await settle();
    assert.deepEqual(view.calls.map(url => url.searchParams.get('source')), ['published', 'demo', 'published']);
});

test('open main prediction pages check their publication and reload the shared forecast when it changes', async () => {
    for (const role of ['admin', 'mho']) {
        let active = null;
        const view = workspace(role, url => {
            if (url.pathname.endsWith('/versions')) return { success: true, data: { active, versions: [] } };
            if (url.pathname.endsWith('/publication')) return { success: true, data: { publication: active ? { run_id: active } : null } };
            return { success: false, error: 'Fixture boundary', status: 503 };
        }, role === 'admin' ? 'current' : undefined);
        await settle();
        await view.poll();
        assert.equal(view.calls.length, 2, 'no new forecast request while the publication pointer is unchanged');
        active = current.id;
        await view.poll();
        assert.match(view.calls.at(-2).pathname, role === 'admin' ? /versions$/ : /publication$/);
        assert.equal(view.calls.at(-1).searchParams.get('source'), role === 'admin' ? 'published' : 'auto');
    }
});

test('a hidden draft stays out of the dropdown while published versions remain available', async () => {
    const hidden = new Set([draft.id, earlier.id]);
    const view = workspace('admin', url => url.pathname.endsWith('/versions')
        ? { success: true, data: { active: current.id, versions: [draft, current, earlier] } }
        : { success: false, error: 'Fixture boundary', status: 503 }, undefined, hidden);
    await settle();
    assert.deepEqual(view.version().children[0].children.map(item => item.value), ['', earlier.id]);
    view.source().value = 'draft';
    view.source().handlers.change();
    await settle();
    assert.equal(view.panel().children[0].textContent, 'No visible saved drafts');
    hidden.delete(draft.id);
    view.source().handlers.change();
    await settle();
    assert.equal(view.calls.at(-1).searchParams.get('version'), draft.id);
});

test('Forecast Versions can open the current study preview directly without changing a saved version', async () => {
    const view = workspace('admin', url => url.pathname.endsWith('/versions')
        ? { success: true, data: { active: null, versions: [draft] } }
        : { success: false, error: 'Fixture boundary', status: 503 });
    await settle();
    assert.equal(view.source().children.find(option => option.value === 'demo').text, 'Current study preview');
    view.source().value = 'demo';
    view.source().handlers.change();
    await settle();
    assert.equal(view.calls.length, 2);
    assert.equal(view.calls.at(-1).searchParams.toString(), 'source=demo');
    assert.equal(view.version().hidden, true);
});

test('published views retain the active pointer and only list other previously issued versions', async () => {
    const view = workspace('admin', url => url.pathname.endsWith('/versions')
        ? { success: true, data: { active: current.id, versions: [draft, current, earlier] } }
        : { success: false, error: 'Fixture boundary', status: 503 });
    await settle();
    assert.equal(view.version().hidden, false);
    const versionSelect = view.version().children[0];
    assert.deepEqual(versionSelect.children.map(item => item.value), ['', earlier.id]);
    assert.equal(view.calls.at(-1).searchParams.toString(), 'source=published');
    versionSelect.value = earlier.id;
    versionSelect.handlers.change();
    await settle();
    assert.equal(view.calls.at(-1).searchParams.get('version'), earlier.id);
});

test('a real read failure provides retry, and non-Admin publication requests keep automatic source selection', async () => {
    let available = false;
    const view = workspace('admin', () => available
        ? { success: true, data: { active: null, versions: [] } }
        : { success: false, error: 'Fixture dependency failed', status: 503 });
    await settle();
    assert.equal(view.panel().dataset.state, 'error');
    assert.deepEqual(view.actions().map(action => action.textContent), ['Retry']);
    available = true;
    view.actions()[0].handlers.click();
    await settle();
    assert.equal(view.panel().dataset.state, 'empty');
    for (const role of ['mho', 'bhw']) {
        const scoped = workspace(role, () => ({ success: false, error: 'No publication', code: 'OPERATIONAL_PREDICTIONS_UNPUBLISHED', status: 409 }));
        await settle();
        assert.equal(scoped.calls.length, 1);
        assert.equal(scoped.calls[0].searchParams.toString(), 'source=auto');
        assert.equal(scoped.meta().textContent, 'No operational predictions are published yet.');
    }
});

test('Validation opens independently of the study preview for Admin and MHO',async()=>{
    for(const role of ['admin','mho']){
        let published=false;
        const issued='2026-11-29T00:00:00Z';
        const view=workspace(role,url=>{
            if(url.searchParams.get('history')==='issued')return {success:true,data:{active:current.id,versions:published?[{...current,issued}]:[]}};
            if(url.pathname.endsWith('/compare/'+current.id))return {success:true,data:{
                issued,dataset_version:'example',targets:[
                    {target:'2026-12',horizon:1,status:'issued_before_target',rows:[
                        {disease:'A',barangay:'B',prediction:1,actual:3,absolute_error:2,within_tolerance:false}],
                        probability_scores:{count:1,coverage80:0,coverage95:1}},
                    {target:'2027-01',horizon:2,status:'month_open',rows:[]}
                ]}};
            return {success:false,error:'No fixture preview',status:503};
        },role==='admin'?'current':undefined);
        const slot=view.host.children[2];
        const text=node=>typeof node==='string'?node:[node.textContent,...(node.children||[]).map(text)].join(' ');
        view.nav.children[1].onclick();
        await settle();
        assert.match(text(slot),/No operational forecasts/);
        published=true;
        view.nav.children[1].onclick();
        await settle();
        assert.match(text(slot),/2 cases below/);
        assert.match(text(slot),/100%/);
        const months=slot.children[0].children[2].children[1];
        months.children[1].onclick();
        assert.match(text(slot),/Reporting month still open/);
        assert.doesNotMatch(text(slot),/2 cases below/);
    }
});

test('January history and prior-year context do not change saved scores or fill SARIMA gaps', () => {
    const { rows } = require('../data/mho-study-predictions-2027-q1.json');
    const extract = (from, to) => board.slice(board.indexOf(from), board.indexOf(to, board.indexOf(from)));
    const source = extract('function shiftMonth(', 'function verifiedCalculation(')
        + extract('function comparisonCalendar(', 'function seriesChart(')
        + extract('function baselineRows(', 'function performanceComparison(');
    const api = vm.runInNewContext(source + '({ comparisonCalendar, scopedBenchmarkRows, isMatched })',
        { scopes: () => rows, scopeSize: () => rows.length });
    for (const horizon of [1, 2, 3]) {
        const tests = api.scopedBenchmarkRows(null, null, horizon);
        const calendar = api.comparisonCalendar(tests, rows, rows.length);
        assert.equal(calendar.length, 11);
        assert.equal(calendar[0].target, '2026-01');
        assert.equal(calendar[0].actual, 119);
        assert.equal(calendar[0].seasonal, 124);
        assert.equal(calendar[0].prediction, null);
        assert.equal(tests[0].target, '2026-02');
        assert.equal(calendar.filter(api.isMatched).length, tests.filter(api.isMatched).length);
        if (horizon === 1) {
            assert.equal(tests.filter(api.isMatched).length, 7);
            assert.equal(calendar[5].seasonal, 141);
            for (const month of [5, 7, 8]) assert.equal(calendar[month - 1].prediction, null);
        }
        assert.equal(api.comparisonCalendar(tests, rows.slice(1), rows.length)[0].actual, null);
    }
});
