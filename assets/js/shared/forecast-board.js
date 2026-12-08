document.querySelectorAll('[data-forecast-board]').forEach(function mountForecastBoard(host) {
    'use strict';

    const role = host.dataset.forecastBoard;
    const isAdminAnalytics = role === 'admin' && host.dataset.predictionSource === 'current';
    const usesMhoLayout = role === 'mho' || role === 'admin';
    if (usesMhoLayout) host.classList.add('forecast-prediction-layout');
    const endpoint = '/api/' + role + '/operational-predictions';
    const number = (value, digits = 0) => value == null ? 'Unavailable' : Number(value).toLocaleString('en-PH', { maximumFractionDigits: digits });
    const monthLabel = (period, month = 'short') => new Intl.DateTimeFormat('en-PH', { month, year: 'numeric', timeZone: 'UTC' }).format(new Date(period + '-01T00:00:00Z'));
    const issueLabel = value => new Date(value).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila' });
    const percentage = value => value == null ? 'Unavailable' : number(100 * value, 1) + '%';
    const cases = count => count === 1 ? 'case' : 'cases';
    let sequence = 0;
    let disposeDrawer = () => {};
    let visible = false;
    let lastPredictionResponse = null;
    let displayedPublication = null;
    let displayedCalendarMonth = null;
    let checkingPublication = false;
    let readPredictionSelection = () => ({});

    function element(tag, text, cls) {
        const node = document.createElement(tag);
        if (text !== undefined) node.textContent = text;
        if (cls) node.className = cls;
        return node;
    }

    function table(headers, rows, options = {}) {
        const result = element('table', undefined, 'forecast-table');
        const head = result.createTHead().insertRow();
        for (const header of headers) {
            const cell = element('th');
            cell.scope = 'col';
            cell.append(header);
            head.append(cell);
        }
        const body = result.createTBody();
        for (const row of rows) {
            const tr = body.insertRow();
            row.forEach((value, index) => {
                const cell = element(index === 0 ? 'th' : 'td');
                if (index === 0) cell.scope = 'row';
                if (options.scroll) cell.dataset.column = typeof headers[index] === 'string' ? headers[index] : headers[index].textContent;
                cell.append(value);
                tr.append(cell);
            });
        }
        const wrap = element('div', undefined, 'forecast-table-wrap' + (options.scroll ? ' forecast-scroll' : ''));
        if (options.scroll) {
            wrap.tabIndex = 0;
            wrap.setAttribute('role', 'region');
            wrap.setAttribute('aria-label', options.scroll);
        }
        wrap.append(result);
        return { wrap, body };
    }

    function control(label, options, change) {
        const wrapper = element('label', label, 'forecast-control');
        const select = element('select');
        select.setAttribute('aria-label', label);
        for (const [value, title] of options) select.add(new Option(title, value));
        select.addEventListener('change', () => change(select.value));
        wrapper.append(select);
        return { wrapper, select };
    }

    function disclosure(label, content, open) {
        const details = element('details');
        details.open = !!open;
        details.append(element('summary', label), content);
        return details;
    }

    async function request(route) {
        const base = window.HealthIntel?.apiOrigin || 'http://localhost:3000';
        const response = await fetch(base + endpoint + route, { cache: 'no-store', signal: AbortSignal.timeout(30000) });
        const result = await response.json();
        if (!response.ok || !result.success) throw Object.assign(Error(result.error || 'Could not load predictions.'), { status: response.status, code: result.code });
        return result.data;
    }

    const forecastBody = element('div', undefined, 'forecast-board');
    const toolbar = element('div', undefined, 'forecast-toolbar');
    const meta = element('div', undefined, 'forecast-meta forecast-metadata');
    meta.setAttribute('role', 'status');
    const source = control('Prediction source', [
        ['published', 'Published predictions'],
        ['draft', 'Saved drafts'],
        ['demo', 'Current study preview'],
    ], value => selectAdminSource(value));
    const history = control('Version', [], () => load({ refresh: false }));
    const focusSource = () => (source.select.parentElement?.querySelector('.hi-select-trigger') || source.select).focus({ preventScroll: true });
    history.wrapper.hidden = true;
    if (role === 'admin' && !isAdminAnalytics) {
        source.select.id = 'admin-forecast-source';
        history.select.id = 'admin-forecast-version';
        const sourceHelp = ['Operational predictions approved and published by Admin', 'Completed training runs available for review', 'Predictions from the study dataset'];
        [...(source.select.options || source.select.children)].forEach((option, index) => {
            if (!option.dataset) return;
            option.dataset.title = option.textContent;
            option.dataset.detail = sourceHelp[index];
        });
        toolbar.append(source.wrapper, history.wrapper);
    }
    toolbar.append(meta);
    const pageHeading = usesMhoLayout ? host.querySelector?.('.mho-prediction-heading') : null;
    (pageHeading || host).append(toolbar);
    host.append(forecastBody);
    if (role === 'admin' && !isAdminAnalytics) {
        window.HealthIntelEncoding?.enhanceSelect(source.select);
        window.HealthIntelEncoding?.enhanceSelect(history.select, { allowEmpty: true });
    }

    function fitExplanation(model) {
        const box = element('div');
        if (!model) {
            box.append(element('p', 'The saved version has no accepted fit for this selection.'));
            return box;
        }
        const [p, d, q] = model.order;
        const [P, D, Q, season] = model.seasonal_order;
        const coefficient = (symbol, prefix, n, lag, sign) => {
            const terms = Array.from({ length: n }, (_, i) => [model.params[prefix + (i + 1) * lag], (i + 1) * lag]);
            return terms.every(([v]) => Number.isFinite(v)) ? '(' + ['1', ...terms.map(([value, l]) => {
                const signed = sign * value;
                return (signed < 0 ? ' − ' : ' + ') + number(Math.abs(signed), 6) + 'B' + (l === 1 ? '' : '^' + l);
            })].join('') + ')' : symbol;
        };
        const ar = coefficient('φ(B)', 'ar.L', p, 1, -1);
        const sar = coefficient('Φ(B^12)', 'ar.S.L', P, season, -1);
        const ma = coefficient('θ(B)', 'ma.L', q, 1, 1);
        const sma = coefficient('Θ(B^12)', 'ma.S.L', Q, season, 1);
        const diff = (d ? '(1 − B)^' + d + ' ' : '') + (D ? '(1 − B^' + season + ')^' + D + ' ' : '');
        box.append(element('p', 'SARIMA (' + model.order.join(', ') + ') × (' + model.seasonal_order.join(', ') + ')'));
        box.append(element('p', ar + ' ' + sar + ' ' + diff + 'yₜ = ' + number(model.params.intercept ?? 0, 6) + ' + ' + ma + ' ' + sma + 'εₜ', 'forecast-info'));
        box.append(element('p', 'B shifts the series back one month. The annual terms use lag ' + season + '. Forecasts use the fitted state and the expected value of future errors, which is zero. Equation coefficients are rounded here for readability.', 'forecast-info'));
        const diagnostics = [
            ['Convergence', model.converged ? 'Passed' : 'Unavailable'],
            ['Annual evidence', String(model.seasonal_evidence || 'Unavailable').replaceAll('_', ' ')],
            ['Selection', String(model.selection || 'Unavailable').replaceAll('_', ' ')],
            ['Minimum finite root', number(model.roots, 5)],
            ['Residual checks', (model.residuals || []).map(r => 'Lag ' + r.lag + ' · p ' + number(r.pvalue, 4)).join(', ') || 'Unavailable'],
        ];
        box.append(table(['Diagnostic', 'Saved value'], diagnostics).wrap);
        box.append(table(['Coefficient', 'Value'], Object.entries(model.params).map(([key, value]) => [key, String(value)])).wrap);
        return box;
    }

    function seasonalTable(history, target, mean, studyHistory, calculation) {
        const month = target.slice(5);
        const matches = history.filter(r => r.month < target && r.month.slice(5) === month && Number.isFinite(r.cases));
        const box = element('div');
        box.append(element('p', matches.length
            ? 'SARIMA used the historical counts below and the other months in the full training series to fit the model. This table shows the same calendar month across years.'
            : 'SARIMA was fitted on the full monthly training series.', 'forecast-info'));
        const annualInput = calculation?.lags.find(input => input.lag === 12 && matches.some(row => row.month === input.month));
        if (annualInput) {
            box.append(element('p', 'For this forecast, the calculation directly uses the count from ' +
                monthLabel(annualInput.month, 'long') + ' as the 12-month input.', 'forecast-info'));
        }
        if (!matches.length) box.append(element('p', 'No saved counts for the same calendar month.', 'forecast-info'));
        box.append(table(['Month', 'Cases'], [
            ...matches.map(r => [monthLabel(r.month, 'long') + (studyHistory ? ' · Study count' : ' · Recorded'), number(r.cases)]),
            [monthLabel(target, 'long') + ' · SARIMA estimate', number(mean, 4)]
        ]).wrap);
        if (!usesMhoLayout) return disclosure('Historical seasonal patterns', box);
        box.prepend(element('h4', 'Historical seasonal patterns'));
        return box;
    }

    function combinedHistory(rows, expectedCount = 7) {
        const months = new Map();
        for (const row of rows) {
            for (const { month, cases } of row.history) {
                if (!Number.isFinite(cases)) continue;
                const values = months.get(month) || [];
                values.push(cases);
                months.set(month, values);
            }
        }
        return [...months].filter(([, values]) => values.length === expectedCount)
            .map(([month, values]) => ({ month, cases: values.reduce((sum, cases) => sum + cases, 0) }))
            .sort((a, b) => a.month.localeCompare(b.month));
    }

    function municipalCalculation(rows, month, aggregate) {
        const box = element('div');
        const raw = value => value == null ? 'Unavailable' : String(value);
        box.append(table(['Barangay', 'Unrounded SARIMA estimate'], rows.map(place =>
            [place.barangay, raw(place.estimates[month].mean)])).wrap);
        box.append(element('p', 'Unrounded total · ' + raw(aggregate.mean), 'forecast-info'),
            element('p', 'Rounded prediction across 7 barangays · ' + number(aggregate.mean == null ? null : Math.round(aggregate.mean)), 'forecast-info'));
        if (aggregate.mean == null) box.append(element('p', 'A total across 7 barangays requires all seven estimates.', 'forecast-info'));
        return box;
    }

    function shiftMonth(month, shift) {
        const date = new Date(month + '-01T00:00:00Z');
        date.setUTCMonth(date.getUTCMonth() + shift);
        return date.toISOString().slice(0, 7);
    }

    function verifiedCalculation(row, selected, cutoff) {
        if (!Number.isFinite(selected.mean)) return null;
        const { order, seasonal_order: seasonalOrder, params } = row.model;
        const seasonalAR = seasonalOrder.join(',') === '1,0,0,12';
        const combined = order.join(',') === '1,0,0';
        const pureAR = order.join(',') === '0,0,0' || combined;
        // With one MA lag, the error term is zero in expectation beyond the first step.
        // This shortcut needs an observed annual lag, so it applies through step 12.
        const futureErrorIsZero = order.join(',') === '0,0,1' && selected.horizon > 1 &&
            selected.horizon <= 12 && Number.isFinite(params['ma.L1']);
        const inputs = new Map(row.history.map(({month, cases}) => [month, cases]));
        const phi = params['ar.L1'];
        const seasonal = params['ar.S.L12'];
        const intercept = params.intercept;
        let calculation;
        if (seasonalAR && (pureAR || futureErrorIsZero) &&
            [intercept, seasonal, ...(combined ? [phi] : [])].every(Number.isFinite)) {
            for (let n = futureErrorIsZero ? selected.horizon : 1; n <= selected.horizon; n++) {
                const target = shiftMonth(cutoff, n);
                const terms = [[12, seasonal]];
                if (combined) terms.unshift([1, phi]);
                if (combined) terms.push([13, -phi * seasonal]);
                const lags = terms.map(([lag, factor]) => {
                    const month = shiftMonth(target, -lag);
                    return { lag, month, factor, count: inputs.get(month) };
                });
                const value = lags.reduce((sum, input) => sum + input.factor * input.count, intercept);
                inputs.set(target, value);
                calculation = { target, lags, value };
            }
        }
        const value = calculation?.value;
        if (calculation?.target === selected.target && Number.isFinite(value) &&
            Math.abs(Math.max(0, value) - selected.mean) <= 1e-9 * Math.max(1, Math.abs(selected.mean))) {
            return { intercept, lags: calculation.lags, value, futureErrorIsZero };
        }
        return null;
    }

    let studyTraceRequest;
    function loadStudyTrace() {
        studyTraceRequest ??= fetch('/assets/js/shared/sarima-study-traces-2027-q1.json?v=1', {signal:AbortSignal.timeout(12000)})
            .then(response => {
                if (!response.ok) throw Error('The study calculation trace could not load.');
                return response.json();
            }).catch(error => { studyTraceRequest = null; throw error; });
        return studyTraceRequest;
    }

    function matchesStudyTrace(trace, data) {
        return trace.model_version === data.model_version && trace.dataset_version === data.dataset_version && trace.cutoff === data.cutoff;
    }

    async function studyTrace(data, row, estimate) {
        const trace = await loadStudyTrace();
        if (!matchesStudyTrace(trace, data)) return null;
        const series = trace.rows[row.disease + '|' + row.barangay];
        const target = series?.steps[estimate.horizon - 1];
        if (target?.month !== estimate.target || !Number.isFinite(estimate.mean) ||
            Math.abs(Math.max(0, target.mean) - estimate.mean) > 1e-9 * Math.max(1, Math.abs(estimate.mean))) return null;
        return { steps:series.steps.slice(0, estimate.horizon), recent:series.recent, cmp:target.cmp };
    }

    function replayProbability(probability, parameters) {
        const masses = probability.distribution;
        if (!Array.isArray(masses) || !masses.length || masses.some(mass => !Number.isFinite(mass) || mass < 0)) return null;
        const logMass = masses.map(mass => Math.log(mass));
        let {lambda, logZ, nu} = parameters || {};
        let logLambda = Math.log(lambda);
        if (!parameters) {
            // Recover the parameters only when the stored masses support a checked reconstruction.
            const peak = masses.reduce((best, mass, k) => mass > masses[best] ? k : best, 0);
            if (peak === 0 && masses[0] === 1 && masses.slice(1).every(mass => mass === 0)) {
                logLambda = -Infinity;
                logZ = 0;
                nu = probability.nu;
            } else {
                const usable = masses.slice(1, -1).map((mass, index) => [mass, index + 1])
                    .filter(([, k]) => [logMass[k-1], logMass[k], logMass[k+1]].every(Number.isFinite));
                const center = usable.reduce((best, item) => best && best[0] >= item[0] ? best : item, null)?.[1];
                if (center == null) return null;
                nu = probability.nu ?? (2*logMass[center] - logMass[center-1] - logMass[center+1]) / Math.log1p(1/center);
                logLambda = logMass[center] - logMass[center-1] + nu * Math.log(center);
                let logFactorial = 0;
                for (let k=2; k<=center; k++) logFactorial += Math.log(k);
                logZ = center*logLambda - nu*logFactorial - logMass[center];
            }
        }
        if (!Number.isFinite(logZ) || (logLambda !== -Infinity && (!Number.isFinite(logLambda) || !Number.isFinite(nu) || nu <= 0))) return null;
        let logFactorial = 0;
        let cumulative = 0;
        const distribution = [];
        for (let k=0; k<masses.length; k++) {
            if (k > 1) logFactorial += Math.log(k);
            const reconstructed = Math.exp(k === 0 ? -logZ : logLambda === -Infinity ? -Infinity : k*logLambda - nu*logFactorial - logZ);
            if (Math.abs(reconstructed - masses[k]) > 1e-9) return null;
            cumulative += masses[k];
            distribution.push(cumulative);
        }
        if (Math.abs(cumulative - 1) > 1e-9) return null;
        const count = probability.count;
        if (!Number.isSafeInteger(count) || count < 0 || count >= masses.length) return null;
        const neighbors = masses.slice(Math.max(0,count-1),count+2);
        if (![probability.exact, probability.nearby].every(Number.isFinite) ||
            Math.abs(masses[count] - probability.exact) > 1e-9 ||
            Math.abs(neighbors.reduce((sum, mass) => sum + mass, 0) - probability.nearby) > 1e-9) return null;
        const bounds = [.10,.90,.025,.975].map(level => {
            const k = distribution.findIndex(probability => probability >= level);
            return {level,k,before:distribution[k-1] ?? 0,at:distribution[k]};
        });
        const ranges = [...(probability.range80 || []), ...(probability.range95 || [])];
        if (ranges.length !== 4 || !bounds.every(({k}, index) => k >= 0 && k === ranges[index])) return null;
        return {logLambda, logZ, nu, bounds, neighbors};
    }

    function traceDetails(trace) {
        const box = element('div');
        const precise = value => Number(value.toPrecision(9)).toString();
        box.append(element('p', 'The saved coefficients were applied to the original training series. Each forecast step adds the intercept and the weighted state components shown below. The first step uses the state after the last observed month. Subsequent steps use the propagated state from the preceding forecast.'));
        box.append(table(['Forecast month','Intercept and weighted state components','Unrounded forecast'], trace.steps.map(step => [
            monthLabel(step.month, 'long'),
            [precise(step.constant), ...step.terms.map(([index, state, weight]) =>
                '(' + precise(weight) + ' × ' + precise(state) + ', state ' + index + ')')].join(' + '),
            precise(step.mean)
        ])).wrap);
        box.append(disclosure('View recent one-step errors used in filtering', table([
            'Month', 'Historical count', 'One-step fitted estimate', 'Error (count − estimate)'
        ], trace.recent.map(([month, count, prediction, error]) => [
            monthLabel(month, 'long'), String(count), precise(prediction), precise(error)
        ])).wrap));
        return box;
    }

    function probabilityDetails(probability, mean, parameters) {
        const box = element('div');
        const replay = replayProbability(probability, parameters);
        const precise = value => Number.isFinite(value) ? Number(value.toPrecision(9)).toString() : 'Unavailable';
        const p = value => number(100 * value, 6) + '%';
        if (replay) {
            const {logLambda, logZ, nu, bounds, neighbors} = replay;
            const lambda = Math.exp(logLambda), normalizer = Math.exp(logZ);
            const count = probability.count;
            box.append(element('p', 'SARIMA expected count = ' + precise(mean) + ' · COM-Poisson λ = ' + precise(lambda) +
                ' · dispersion ν = ' + precise(nu) + ' · normalization constant Z = ' + precise(normalizer)));
            if (logLambda === -Infinity) box.append(element('p','The distribution assigns all probability to zero cases.'));
            else {
                box.append(element('p', 'P(X = k) = λᵏ / ((k!)ᵛ × Z), where the exponent is ν and Z is the sum of the unnormalized weights.', 'mathFormula'));
                box.append(element('p', Number.isFinite(lambda) && Number.isFinite(normalizer)
                    ? 'P(X = ' + count + ') = ' + precise(lambda) + '^' + count + ' / ((' + count + '!)^' +
                        precise(nu) + ' × ' + precise(normalizer) + ') ≈ ' + p(probability.exact)
                    : 'Using logarithms, log λ = ' + precise(logLambda) + ' and log Z = ' + precise(logZ) +
                        '. Substituting k = ' + count + ' gives P(X = ' + count + ') ≈ ' + p(probability.exact), 'mathFormula'));
            }
            box.append(element('p', 'Nearby probability = ' + neighbors.map(p).join(' + ') + ' ≈ ' + p(probability.nearby)));
            box.append(disclosure('View probability cutoffs for the intervals', table(['Percentile','First count reaching it','Cumulative before','Cumulative at count'],
                bounds.map(({level,k,before,at}) => [p(level), String(k), p(before), p(at)])).wrap));
        } else {
            box.append(element('p', 'The saved probability result lacks distribution or parameter evidence for a verified numerical reconstruction.'));
        }
        box.append(element('p', 'Exactly ' + probability.count + ' cases · ' + p(probability.exact) +
            ' · Nearby counts · ' + p(probability.nearby)));
        box.append(element('p', '80% interval · ' + probability.range80.join('–') + ' cases · 95% interval · ' +
            probability.range95.join('–') + ' cases'));
        return box;
    }

    function recommendationList(rows, month, groupByBarangay, compact = false) {
        const sections = element('div', undefined, 'forecast-detail');
        if (!compact) sections.append(element('p', 'Planning suggestions for MHO review. Use confirmed reports and local service needs when deciding what to do.', 'forecast-info'));
        for (const row of rows) {
            const estimate = row.estimates[month];
            const previousMonth = shiftMonth(estimate.target, -1);
            const previous = row.history.find(r => r.month === previousMonth);
            const actions = window.HealthIntelActionGuidance.prediction(row, estimate.mean, previous?.cases, estimate.target);
            const list = element('div', undefined, 'forecast-recommendation-list');
            if (!actions.length) list.append(element('p', 'No recommendation is available for this ' + (usesMhoLayout ? 'prediction.' : 'forecast.'), 'forecast-info'));
            for (const item of actions) {
                const card = element('article', undefined, 'forecast-panel forecast-recommendation');
                const source = element('a', item.source.label);
                source.href = item.source.url;
                source.target = '_blank';
                source.rel = 'noopener noreferrer';
                source.classList.add('prediction-guidance-source');
                const scope = row.disease + ' · ' + row.barangay + ' · ' + monthLabel(estimate.target, 'long');
                const observed = item.id === 'R2' || !previous ? '' :
                    ' ' + monthLabel(previous.month, 'long') + ' recorded ' + previous.cases + ' ' + cases(previous.cases) + '.';
                if (compact) {
                    const checks = element('ul', undefined, 'prediction-action-checks');
                    checks.append(...(item.steps ?? [item.action]).map(step => element('li', step)));
                    const footer = element('footer', undefined, 'prediction-action-footer');
                    const lead = element('p');
                    lead.append(element('strong', 'Suggested lead'), document.createTextNode(' ' + item.owner));
                    footer.append(lead, source);
                    card.append(element('h3', item.title), checks, footer);
                } else {
                    card.append(element('h4', item.title), element('p', scope, 'forecast-info'),
                        element('p', item.action), element('p', item.reason + observed, 'forecast-info'),
                        element('p', 'Suggested lead · ' + item.owner, 'forecast-info'), source);
                }
                list.append(card);
            }
            sections.append(groupByBarangay ? disclosure(row.barangay + ' · ' + actions.length + (actions.length === 1 ? ' action' : ' actions'), list) : list);
        }
        return sections;
    }

    function compare(overview) {
        const section = element('section', undefined, 'forecast-panel forecast-outcomes');
        section.append(element('h2', 'Issued predictions and confirmed actuals'));
        if (overview.status !== 'published') {
            section.append(element('p', 'Comparisons become available for issued operational versions after target-month reports are complete.', 'forecast-info'));
            return section;
        }
        const button = element('button', 'Load confirmed outcomes', 'forecast-action');
        button.type = 'button';
        const output = element('div');
        output.setAttribute('aria-live', 'polite');
        button.addEventListener('click', async () => {
            button.disabled = true;
            output.textContent = 'Checking completed reports…';
            try {
                const data = await request('/compare/' + encodeURIComponent(overview.model_version));
                output.replaceChildren(element('p', 'First issued ' + issueLabel(data.issued) + ' PHT · Model ' + data.model_version + ' · Dataset ' + data.dataset_version.slice(0, 12), 'forecast-meta'));
                for (const target of data.targets) {
                    const label = monthLabel(target.target, 'long') + ' · H' + target.horizon;
                    const statuses = { month_open: 'Reporting month still open', awaiting_confirmation: 'Awaiting complete confirmation', no_prior_issue: 'No eligible issue date', unavailable: 'No forecast saved for this horizon' };
                    if (statuses[target.status]) output.append(element('p', label + ' · ' + statuses[target.status], 'forecast-info'));
                    else {
                        const details = element('div');
                        if (target.benchmark) {
                            const { matched, sarima_mae, baseline_mae } = target.benchmark;
                            details.append(element('p', 'Average absolute error across ' + matched +
                                ' matched disease and barangay results. SARIMA: ' + number(sarima_mae, 2) +
                                ' cases. Same month last year: ' + number(baseline_mae, 2) + ' cases.', 'forecast-info'));
                        }
                        details.append(table(['Disease', 'Barangay', 'Issued estimate', 'Actual', 'Absolute error', 'Within tolerance'],
                            target.rows.map(r => [r.disease, r.barangay, number(r.prediction, 4), number(r.actual), number(r.absolute_error, 4), r.within_tolerance == null ? 'Unavailable' : r.within_tolerance ? 'Yes' : 'No']),
                            { scroll: 'Issued forecasts and confirmed counts' }).wrap);
                        output.append(disclosure(label + (target.status === 'issued_during_target' ? ' (issued during target month)' : ' (issued before target month)'), details));
                    }
                }
            } catch (error) { output.textContent = error.message; }
            finally { button.disabled = false; }
        });
        section.append(button, output);
        return section;
    }

    function seriesChart(container, dates, series, { split = dates.length, selected = -1, missingIndex = -1, intervals = [], intervalLevel = 80, formatCount = value => number(value, 4), comparisonIndex = -1, annotate = false, onSelect } = {}) {
        const width = Math.max(235, Math.floor(container.clientWidth));
        const height = container.classList.contains('prediction-performance-chart') ? 222 : Math.min(390, Math.max(268, Math.round(width * .31)));
        const left = 33, right = width - 22, top = annotate ? 35 : 20, bottom = height - 40;
        const max = Math.max(4, ...series.flatMap(line => line.values), ...intervals.flatMap(value => value || []));
        const step = Math.ceil(max / 4);
        const x = index => left + index * (right - left) / Math.max(1, dates.length - 1);
        const y = value => bottom - value / (step * 4) * (bottom - top);
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
        svg.setAttribute('aria-label', container.getAttribute('aria-label'));
        svg.setAttribute('role', 'group');
        const readout = element('p', undefined, 'prediction-readout sr-only');
        readout.setAttribute('aria-live', 'polite');
        const tip = element('div', undefined, 'prediction-point-tip');
        tip.hidden = true;
        tip.setAttribute('aria-hidden', 'true');
        let pinned = null;
        function showPoint(dot, heading, values) {
            tip.replaceChildren(element('strong', heading), ...values.map(value => element('span', value)));
            tip.hidden = false;
            readout.textContent = [heading, ...values].join(' · ');
            const bounds = container.getBoundingClientRect();
            const point = dot.getBoundingClientRect();
            const midX = point.left - bounds.left + point.width / 2;
            const above = point.top - bounds.top - tip.offsetHeight - 8;
            tip.style.left = Math.max(0, Math.min(bounds.width - tip.offsetWidth, midX - tip.offsetWidth / 2)) + 'px';
            tip.style.top = (above >= 0 ? above : point.bottom - bounds.top + 8) + 'px';
        }
        function hidePoint() {
            tip.hidden = true;
            pinned = null;
        }
        function mark(tag, attrs, label) {
            const node = document.createElementNS(svg.namespaceURI, tag);
            for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
            if (label) node.textContent = label;
            svg.append(node);
            return node;
        }
        const spacing = x(1) - x(0);
        if (comparisonIndex >= 0) {
            mark('rect', {x:x(comparisonIndex)-spacing/2,y:top-6,width:spacing,height:bottom-top+6,class:'study-comparison-band'});
            if (spacing >= 58) mark('text', {x:x(comparisonIndex),y:top-15,'text-anchor':'middle'},
                new Intl.DateTimeFormat('en-PH',{month:'long',timeZone:'UTC'}).format(new Date(dates[comparisonIndex]+'-01T00:00:00Z')));
        }
        if (annotate) mark('text', {x:left,y:top-15}, 'Cases');
        if (split > 0 && split < dates.length) {
            const cutoff = (x(split - 1) + x(split)) / 2;
            mark('rect', { x: cutoff, y: top - 6, width: right - cutoff + 7, height: bottom - top + 6, class: 'prediction-period-band' });
            mark('path', { d: 'M' + cutoff + ' ' + (top - 6) + 'V' + bottom, class: 'prediction-cutoff' });
            if (annotate && right-cutoff >= 65) mark('text',{x:(cutoff+right)/2,y:top-15,'text-anchor':'middle'},'Predictions');
        }
        if (missingIndex >= 0) {
            const radius = Math.min(10, (right - left) / Math.max(1, dates.length - 1) / 2);
            mark('rect', { x: x(missingIndex) - radius, y: top, width: radius * 2, height: bottom - top, class: 'prediction-missing-band' });
        }
        for (let i = 0; i <= 4; i++) {
            const tick = y(i * step);
            mark('line', { x1: left, x2: right, y1: tick, y2: tick, class: 'prediction-gridline' });
            mark('text', { x: left - 7, y: tick + 4, 'text-anchor': 'end' }, String(i * step));
        }
        intervals.forEach((interval, i) => {
            if (!interval?.every(Number.isFinite)) return;
            const center = x(split + i), low = y(interval[0]), high = y(interval[1]);
            if (intervalLevel === 95) {
                mark('path', { d: 'M'+center+' '+low+'V'+high+'M'+(center-5)+' '+low+'h10M'+(center-5)+' '+high+'h10',
                    class: 'prediction-interval-capped', 'aria-hidden': 'true' });
            } else {
                mark('line', { x1:center, x2:center, y1:low, y2:high, class:'prediction-interval' });
            }
        });
        for (const line of series) {
            const path = line.values.map((value, index) => Number.isFinite(value)
                ? (Number.isFinite(line.values[index - 1]) ? 'L' : 'M') + x(index) + ' ' + y(value) : '').join(' ');
            mark('path', { d: path, class: 'prediction-series ' + line.className });
            line.values.forEach((value, index) => {
                if (!Number.isFinite(value) || index === line.bridge) return;
                const heading = monthLabel(dates[index], 'long');
                const values = series.filter(other => index !== other.bridge && Number.isFinite(other.values[index]))
                    .map(other => other.label + ' · ' + formatCount(other.values[index]) + ' cases');
                if (index === missingIndex) values.push('Actual report unavailable');
                const interval = intervals[index - split];
                if (line.className === 'predicted' && interval?.every(Number.isFinite)) {
                    values.push('COM-Poisson ' + intervalLevel + '% interval · ' + interval.join('–') + ' cases');
                }
                const selectable = !!onSelect && index >= split;
                const observedComparison = line.className === 'study-comparison-recorded';
                const studyPrediction = line.className === 'predicted' || line.className === 'study-comparison-estimate';
                const cx = x(index), cy = y(value);
                const shape = observedComparison ? {d:'M'+cx+' '+(cy-5)+'L'+(cx+5)+' '+cy+'L'+cx+' '+(cy+5)+'L'+(cx-5)+' '+cy+'Z'}
                    : {cx,cy,r:index === selected ? 6 : 4};
                const dot = mark(observedComparison ? 'path' : 'circle', {...shape, class:'prediction-dot '+line.className, tabindex:0, role:'button',
                    'aria-label':[heading,...values].join(' · '),'data-point-index':index});
                if (index === comparisonIndex && (observedComparison || studyPrediction))
                    dot.dataset.comparisonPoint = observedComparison ? 'recorded' : 'predicted';
                if (annotate && (observedComparison || (studyPrediction && spacing >= 40))) {
                    const labelBelow = !observedComparison && cy < top+13;
                    mark('text',{x:cx,y:cy+(labelBelow ? 17 : -10),'text-anchor':'middle',class:'prediction-value-label '+line.className,
                        'aria-hidden':'true'},number(Math.round(value)));
                }
                const show = () => showPoint(dot, heading, values);
                const activate = () => {
                    if (selectable && index !== selected) {
                        onSelect(index - split);
                        return;
                    }
                    pinned = dot;
                    show();
                };
                dot.addEventListener('focus', show);
                dot.addEventListener('blur', () => { if (!pinned) hidePoint(); });
                dot.addEventListener('pointerenter', () => { if (!pinned) show(); });
                dot.addEventListener('pointerleave', () => { if (!pinned && document.activeElement !== dot) hidePoint(); });
                dot.addEventListener('click', activate);
                dot.addEventListener('keydown', event => {
                    if (event.key === 'Escape') {
                        hidePoint();
                    } else if (event.key === ' ' || event.key === 'Enter') {
                        event.preventDefault();
                        activate();
                    }
                });
            });
        }
        const last = dates.length - 1;
        // Reserve space for prediction labels before adding historical ticks.
        let next = Infinity;
        for (let i = last; i >= 0; i--) {
            if (next - x(i) < 52) continue;
            if (i < split && i !== split - 1 && i !== 0 && i % Math.max(1, Math.ceil(split / 4)) !== 0) continue;
            mark('text', { x: x(i), y: bottom + 23, 'text-anchor': i === last ? 'end' : i === 0 ? 'start' : 'middle' },
                monthLabel(dates[i]));
            next = x(i);
        }
        svg.addEventListener('click', event => { if (!event.target.closest('[data-point-index]')) hidePoint(); });
        container.replaceChildren(svg, tip, readout);
    }

    function render(data, modelInfo) {
        const workspace = element('div', undefined, 'prediction-workspace');
        for (const [tag, key] of [['nav','nav'],['div','root'],['dialog','drawer'],['dialog','calc'],['dialog','quickInfo']]) {
            const node = element(tag);
            node.dataset.region = key;
            workspace.append(node);
        }
        if (usesMhoLayout) {
            const filters = element('div', undefined, 'prediction-filter-bar prediction-top-filters');
            filters.dataset.region = 'filters';
            filters.setAttribute('role', 'group');
            filters.setAttribute('aria-label', 'Prediction filters');
            workspace.prepend(filters);
        }
        const $ = id => workspace.querySelector('[data-region="' + id + '"]') || workspace.querySelector('#' + id);
        $('nav').setAttribute('aria-label', 'Predictive Analytics views');
        $('calc').setAttribute('aria-labelledby', 'calc-title');
        $('drawer').setAttribute('aria-labelledby', 'prediction-drawer-title');
        const previous = usesMhoLayout ? null : data.previous_target;
        const comparisonMonth = data.status === 'demonstration' ? shiftMonth(data.cutoff, 1) : null;
        const hasStudyComparison = usesMhoLayout && comparisonMonth && comparisonMonth < data.targets[0]?.target;
        let comparisonRequest;
        let studyComparison;
        const periods = previous ? [previous, ...data.targets] : data.targets;
        const studyHistory = data.status === 'demonstration' || ['dataset-backed preview', 'study dataset preview'].includes(data.source);
        const rows = previous ? data.rows.map(row => ({ ...row, estimates: [row.previous_estimate, ...row.estimates] })) : data.rows;
        const places = [...new Set(rows.map(row => row.barangay))];
        const diseases = [...new Set(rows.map(row => row.disease))];
        const all = '7 barangays';
        const allDiseases = 'All study diseases';
        const geography = data.barangay ? 'My Barangay' : 'Barangay Analysis';
        const selection = usesMhoLayout ? readPredictionSelection() : {};
        const tabNames = ['Overview', geography, 'Performance', 'Recommended Actions'];
        let place = places.includes(selection.place) ? selection.place : data.barangay || all;
        let modelsOpen = usesMhoLayout;
        let detailsVisible = selection.detailsVisible ?? false;
        let showPast = selection.showPast ?? false;
        let barangayView = selection.barangayView ?? 'comparison';
        const selectedMonth = periods.findIndex(period => period.target === selection.target);
        const nextMonth = shiftMonth(new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7), 1);
        const upcoming = periods.findIndex(period => period.target === nextMonth && !period.outside);
        let month = selectedMonth >= 0 ? selectedMonth : upcoming >= 0 ? upcoming : Number(!!previous);
        let view = tabNames.includes(selection.view) ? selection.view : 'Overview';
        let span = selection.span ?? 12, sort = selection.sort ?? true;
        const scopes = (d,p) => rows.filter(row => (d === allDiseases || row.disease === d) && (p === all || row.barangay === p));
        const scopeSize = (d,p) => (d === allDiseases ? diseases.length : 1) * (p === all ? 7 : 1);
        function historyFor(d, p) {
            const group = scopes(d, p);
            if (d !== allDiseases && p !== all) return group[0]?.history || [];
            return combinedHistory(group, scopeSize(d, p));
        }
        function mean(d,p,i) {
            const group = scopes(d,p);
            const values = group.map(row => row.estimates[i]?.mean);
            return group.length > 0 && group.length === scopeSize(d,p) && values.every(Number.isFinite) ? values.reduce((a,b) => a + b,0) : null;
        }
        const ranking=(p,i)=>diseases.slice().sort((a,b)=>(mean(b,p,i) ?? -Infinity) - (mean(a,p,i) ?? -Infinity)||a.localeCompare(b));
        let disease = diseases.includes(selection.disease) ? selection.disease : ranking(place, month)[0];
        let overviewAll = usesMhoLayout && selection.overviewAll !== false;
        const overviewDisease = () => overviewAll ? allDiseases : disease;
        let local = places.includes(selection.local) ? selection.local : places[0];
        const analysisPlace = () => place === all ? local : place;
        const fmt=v=>v==null?'Unavailable':String(Math.round(v));
        const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
        function select(label,vals,v,field){return '<label class="prediction-field"><span>'+label+'</span><select id="prediction-field-'+field+'" aria-label="'+label+'" data-field="'+field+'">'+vals.map(([k,t])=>'<option value="'+esc(k)+'" '+(String(k)===String(v)?'selected':'')+'>'+esc(t)+'</option>').join('')+'</select></label>'}
        const options=a=>a.map(v=>[v,v]);
        const months=()=>select('Prediction month',periods.map((t,i)=>[i,monthLabel(t.target)+(t.previous?' · Previous prediction':'')]),month,'month');
        const ds=()=>usesMhoLayout && (view === 'Overview' || view === 'Performance')
            ? select('Disease', options([allDiseases, ...diseases]), overviewDisease(), 'disease')
            : select('Disease', options(diseases), disease, 'disease');
        const ps=()=>select('Geographic scope',options(data.barangay?places:[all,...places]),place,'place');
        const ls=()=>select('Barangay',options(places),analysisPlace(),'local');
        function htmlTable(headers, rows, { region, currentRow = -1 } = {}) {
            const wrapper = region ? '<div class="wrap prediction-matrix" tabindex="0" role="region" aria-label="' + esc(region) + '">' : '<div class="wrap">';
            const head = headers.map(label => '<th scope="col">' + label + '</th>').join('');
            const body = rows.map((row, index) => {
                const cells = row.map((value, column) => column === 0
                    ? '<th scope="row">' + value + '</th>'
                    : '<td>' + value + '</td>').join('');
                return '<tr' + (index === currentRow ? ' data-selected="true"' : '') + '>' + cells + '</tr>';
            }).join('');
            return wrapper + '<table><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>';
        }
        const cell=(d,p,i,label)=>'<button aria-haspopup="dialog" aria-label="'+esc(d+' · '+p+' · '+monthLabel(periods[i].target)+' · '+label)+'" data-d="'+esc(d)+'" data-p="'+esc(p)+'" data-i="'+i+'">'+label+'</button>';
        function drawPlots() {
            const plot = $('plot');
            if (plot && modelsOpen) {
                const selected = overviewDisease();
                const parts = scopes(selected, place);
                const history = historyFor(selected, place);
                const recorded = history.slice(-span);
                const dates = recorded.map(item => item.month);
                const values = recorded.map(item => item.cases);
                if (usesMhoLayout && dates.length) {
                    for (let gap = shiftMonth(dates.at(-1), 1); gap < periods[0].target; gap = shiftMonth(gap, 1)) {
                        dates.push(gap);
                        values.push(null);
                    }
                }
                const split = dates.length;
                dates.push(...periods.map(item => item.target));
                const prediction = [...Array(split).fill(null), ...periods.map((_, i) => mean(selected, place, i))];
                const comparison = studyComparisonValues();
                const comparisonIndex = dates.indexOf(comparisonMonth);
                const hasComparison = comparisonIndex >= 0 && comparisonIndex < split;
                const connectStudy = hasComparison && comparisonIndex === split-1 && Number.isFinite(comparison.predicted) && !periods[0].outside;
                if (connectStudy) prediction[comparisonIndex] = comparison.predicted;
                else if (split && Number.isFinite(prediction[split])) prediction[split-1] = values.at(-1);
                const lines = [
                    {label:usesMhoLayout && studyHistory ? 'Study history' : 'Recorded', values, className:'recorded'},
                    {label:'SARIMA prediction', values:prediction, className:'predicted', bridge:connectStudy ? -1 : split-1}
                ];
                if (hasComparison && !connectStudy && Number.isFinite(comparison.predicted)) lines.push({label:'Full-month SARIMA study prediction',
                    className:'study-comparison-estimate', values:dates.map((_,i)=>i===comparisonIndex ? comparison.predicted : null)});
                if (hasComparison && Number.isFinite(comparison.recorded)) lines.push({label:'Operational recorded cases',
                    className:'study-comparison-recorded', values:dates.map((_,i)=>i===comparisonIndex ? comparison.recorded : null)});
                if (showPast) {
                    const past = new Map(performanceTestMonths(selected, place, periods[month].horizon).map(item=>[item.target,item.prediction]));
                    lines.push({label:'Historical test estimate', className:'prediction-past-series',
                        values:dates.map((date,index)=>index < split ? past.get(date) ?? null : null)});
                }
                seriesChart(plot, dates, lines, {
                    split, selected: split + month, missingIndex: dates.indexOf(data.missing),
                    comparisonIndex:hasComparison ? comparisonIndex : -1, annotate:usesMhoLayout,
                    intervals: place === all || overviewAll ? [] : parts[0]?.estimates.map(e => usesMhoLayout ? e.probability?.range95 : e.probability?.range80) || [],
                    intervalLevel: usesMhoLayout ? 95 : 80,
                    ...(usesMhoLayout && { formatCount: value => number(value, 2) }),
                    onSelect: i => {
                        month = i;
                        renderView();
                        const point = $('plot').querySelector('.predicted[data-point-index="' + (split + i) + '"]');
                        point?.focus({ preventScroll: true });
                        point?.dispatchEvent(new Event('click'));
                    }
                });
                const recordedTable = $('recordedValues');
                if (recordedTable && !recordedTable.childElementCount) recordedTable.append(disclosure('View recorded counts as a table',
                    table(['Month', 'Recorded cases'], recorded.map(item => [monthLabel(item.month), number(item.cases)])).wrap));
            }
            const performancePlot = $('performancePlot');
            if (performancePlot) {
                const horizon = periods[month].horizon;
                const results = usesMhoLayout ? performanceTestMonths(overviewDisease(), place, horizon)
                    : scopes(disease, analysisPlace())[0]?.performance.find(item => item.horizon === horizon)?.rows || [];
                if (!results.length) return;
                seriesChart(performancePlot, results.map(item => item.target), [
                    { label: 'Recorded', values: results.map(item => item.actual), className: 'recorded' },
                    { label: 'Predicted', values: results.map(item => item.prediction), className: 'predicted' }
                ]);
            }
        }
        function bars(items, value, button, highlightLeader = false, scale = Math.max(0, ...items.map(value))) {
            const rows = items.map(item => {
                const count = value(item);
                const width = count == null || !scale ? 0 : 100 * count / scale;
                const leading = highlightLeader && scale > 0 && count === scale;
                return '<button type="button" ' + button(item) + (leading ? ' class="prediction-leading-bar"' : '') + '>' +
                    '<span>' + esc(item) + '</span><span class="prediction-bar-track" aria-hidden="true">' +
                    '<span class="bar" style="width:' + width + '%"></span></span><b>' + fmt(count) + '</b></button>';
            });
            return '<div class="bars">' + rows.join('') + '</div>';
        }
        const fixed=(value, digits=4)=>Number.isFinite(value)?value.toFixed(digits):'Unavailable';
        const infoButton=(key,label)=>'<button class="infoIcon" type="button" data-info="'+key+'" aria-label="'+label+'" aria-haspopup="dialog">i</button>';
        const metricHelp={
         evaluation:['80/20 historical evaluation','The final 20% of historical months form the test window. Each prediction uses only the history available at its cutoff. These scores measure retrospective performance. Future operational accuracy has yet to be established.'],
         horizon:['Months ahead','Number of months from the last observation available at the prediction cutoff to the target month.'],
         available:['Prediction availability','Saved predictions available out of all attempted predictions for this scope and months-ahead setting.'],
         tolerance:['Within tolerance','Share of available predictions whose absolute error is at most one case or 20% of the recorded count, whichever is larger.'],
         mae:['Mean absolute error','Average absolute difference between predicted and recorded cases, measured in cases.'],
         rmse:['Root mean squared error','Square root of the average squared prediction error, measured in cases. Larger errors receive more weight.'],
         mape:['Mean absolute percentage error','Average absolute percentage difference relative to the recorded count. Only positive recorded counts are included.'],
         poisson:['COM-Poisson probabilities','These model-based probabilities describe possible monthly counts for the named barangay, disease, and prediction month. The exact-count probability refers to one count. The nearby probability includes counts within one case of that count. The 80% and 95% intervals summarize ranges from the same saved distribution. Validation against future confirmed monthly counts is pending.']
        };
        function openInfo(button,title,content){
         const dialog=$('quickInfo');
         openPredictionDialog(dialog, 'quick-title', title, content, [], button);
         const anchor=button.getBoundingClientRect(),rect=dialog.getBoundingClientRect();
         if(innerWidth>650){
          dialog.style.left=Math.max(12,Math.min(innerWidth-rect.width-12,anchor.right-rect.width))+'px';
          dialog.style.top=Math.max(12,Math.min(innerHeight-rect.height-12,anchor.bottom+8))+'px';
         }
         dialog.addEventListener('close',()=>{dialog.style.left='';dialog.style.top='';},{once:true});
        }
        if (modelInfo) modelInfo.onclick = () => {
            const explanation = element('div', undefined, 'prediction-model-explanation');
            explanation.append(
                element('p', 'SARIMA estimates monthly case counts from the patterns in the selected disease’s history.'),
                element('p', 'COM-Poisson estimates the probability of different case counts and the 80% and 95% prediction intervals for the selected barangay.')
            );
            if (studyHistory) explanation.append(element('p',
                'These results use study data, including simulated counts. Use them as a planning reference alongside confirmed case reports.'));
            openInfo(modelInfo, 'SARIMA + COM-Poisson', explanation);
        };
        function modelSteps(d,p,i,quick=false){
         const group=scopes(d,p),row=group[0],estimate=row.estimates[i],value=mean(d,p,i);
         const body=element('div',undefined,'mathSteps');
         const municipal=p===all;
         const model=municipal?null:row.model;
         const verified=model&&verifiedCalculation(row,estimate,data.cutoff);
         const completeStudy = !quick && model && data.status === 'demonstration' && data.cutoff === '2026-11' &&
            data.model_version === 'e7ca389c-94ec-4223-9200-948c03cc50ed' && Number.isFinite(estimate.mean);
         let numericalTrace, probabilityTrace;
         const step=(title,content)=>{const section=element('section');section.append(element('h4',title),content);body.append(section)};
         const params=model?Object.entries(model.params).filter(([key])=>key!=='sigma2'):null;
         const parameterName=key=>({'intercept':'Model constant','ar.S.L12':'Seasonal AR coefficient','ar.L1':'AR coefficient (lag 1)','ma.L1':'Previous-month error coefficient'})[key]||key;
         body.append(element('p',d+' · '+p+' · '+monthLabel(estimate.target,'long')));
         if (!quick) body.append(element('p', 'Health-Intel uses SARIMA to predict future disease case counts by learning seasonal and non-seasonal patterns from the full monthly history. The fitted model determines which patterns influence each prediction.', 'forecast-info'));
         if(!quick&&estimate.target===data.missing)body.append(element('small','Previous prediction · actual report unavailable'));
         if(municipal){
          step(quick?all:'1 · Inputs',element('p','This prediction combines the estimates across 7 barangays for this disease and month.'));
          if(!quick)step('2 · Method',element('p','Each barangay has its own fitted SARIMA model. The total uses the sum of unrounded estimates.'));
          const aggregation=table(['Barangay','Expected cases'],group.map(r=>[r.barangay,fixed(r.estimates[i].mean)])).wrap;
          step(quick?'Calculation':'3 · Numerical calculation',quick?element('p','Sum of the seven unrounded barangay estimates ≈ '+fixed(value)):aggregation);
         }else{
          const inputs = element('div');
          const firstMonth = row.history[0]?.month;
          const cutoffLabel = monthLabel(data.cutoff, 'long');
          const historyText = firstMonth
              ? 'The model was fitted on all ' + row.history.length + ' months of ' + (studyHistory ? 'study history' : 'recorded history') +
                  ' from ' + monthLabel(firstMonth, 'long') + ' through ' + cutoffLabel + '.'
              : 'The saved training cutoff is ' + cutoffLabel + '.';
          inputs.append(element('p', historyText + ' This prediction is ' + estimate.horizon +
              (estimate.horizon === 1 ? ' month' : ' months') + ' after that cutoff.'));
          if (studyHistory) inputs.append(element('p', 'The study history includes generated counts.'));
          if (!quick && row.history.length) inputs.append(disclosure('View full training history (' + row.history.length + ' months)',
              table(['Month', studyHistory ? 'Study cases' : 'Recorded cases'], row.history.map(point =>
                  [monthLabel(point.month, 'long'), number(point.cases)])).wrap));
          if (verified) inputs.append(table(['Input used in the calculation', 'Month', 'Cases'], verified.lags.map(l => [
              (l.month > data.cutoff ? 'Prior prediction' : studyHistory ? 'Study count' : 'Recorded count') + ' · ' + l.lag +
                  (l.lag === 1 ? ' month earlier' : ' months earlier'),
              monthLabel(l.month),
              Number.isInteger(l.count) ? String(l.count) : fixed(l.count)
          ])).wrap);
          step(quick?'Historical inputs':'1 · Historical inputs',inputs);
          if(!quick)body.append(seasonalTable(row.history, estimate.target, value, studyHistory, verified));
          if(model){
           const fit=element('div');
           if(!quick){const output=fitExplanation(model);fit.append(...Array.from(output.children).slice(0,3));}
           fit.append(table(['Fitted parameter','Value'],params.map(([key,n])=>[parameterName(key),fixed(n,6)])).wrap);
           step(quick?'Fitted parameters':'2 · Fitted SARIMA equation',fit);
          }else if(!quick)step('2 · Fitted SARIMA equation',element('p','Fitted model details are unavailable.'));
          const equation=verified?fixed(verified.intercept,6)+verified.lags.map(l=>' + ('+fixed(l.factor,6)+' × '+(Number.isInteger(l.count)?l.count:fixed(l.count))+')').join('')+' ≈ '+fixed(verified.value):null;
          const numerical=element('div');
          const stateSpace = value != null
              ? 'The fitted state-space model filters the historical counts through ' + monthLabel(data.cutoff,'long') +
                '. A verified numerical trace is unavailable for this version or selection.'
              : 'The saved version has no prediction for this month.';
          numerical.append(element('p',equation||stateSpace,equation?'mathFormula':''));
          if (verified?.futureErrorIsZero) {
              const previous = monthLabel(shiftMonth(estimate.target, -1), 'long');
              numerical.append(element('p', 'The model has a previous-month error term. ' + previous +
                  ' is after the cutoff, so its expected error is zero in this calculation.'));
          }
          if(verified&&verified.value<0)numerical.append(element('p','The saved nonnegative prediction is zero.'));
          if (completeStudy) {
              numericalTrace = element('div');
              numericalTrace.append(element('p', 'Loading the fixed-parameter calculation…'));
              numerical.prepend(numericalTrace);
          }
          step(quick?'Calculation':'3 · Numerical calculation',numerical);
         }
         step(quick?'Prediction':'4 · Final predicted count',element('p',fixed(value)+' expected cases before rounding · '+fmt(value)+' predicted cases'));
         if (!quick && model) {
          const diagnostics = fitExplanation(model).children[3];
          if (usesMhoLayout) step('5 · Advanced model diagnostics', diagnostics);
          else body.append(disclosure('5 · Advanced model diagnostics', diagnostics));
         }
         const probability = municipal ? null : estimate.probability;
         if (!quick && probability) {
             probabilityTrace = element('div');
             probabilityTrace.append(probabilityDetails(probability, value));
             step('COM-Poisson count probabilities', probabilityTrace);
         }
         if (completeStudy) {
             studyTrace(data, row, estimate).then(trace => {
                 if (!trace) {
                     numericalTrace.replaceChildren();
                     return;
                 }
                 numericalTrace.parentElement.replaceChildren(traceDetails(trace));
                 if (probabilityTrace && trace.cmp) probabilityTrace.replaceChildren(probabilityDetails(probability, value, trace.cmp));
             }).catch(() => {
                 numericalTrace.replaceChildren(element('p', 'The detailed study calculation could not load.'));
             });
         }
         return body;
        }

        function recommendationContext(index = month) {
            return element('p', data.status === 'demonstration' || data.source === 'dataset-backed preview'
                ? 'Predictive preview suggestions · Review the saved rules and evidence.'
                : data.status !== 'published' || data.expired || periods[index].target < shiftMonth(new Date(Date.now() + 28800000).toISOString().slice(0,7), 0)
                    ? 'Historical suggestions from a saved prediction. Confirm current reports before using them for planning.'
                    : 'Planning suggestions based on the selected prediction. Confirm current reports before acting.', 'note');
        }
        function distribution(probability) {
            const probabilities = probability?.distribution;
            if (!Array.isArray(probabilities) || !probabilities.length) {
                return element('p', 'The full saved distribution is unavailable for this selection.', 'note');
            }
            const panel = element('section', undefined, 'prediction-distribution');
            panel.append(element('h4', 'Possible case counts'),
                element('p', 'Each bar shows the model probability of one exact monthly count. Teal marks counts within one case of the SARIMA estimate.', 'note'));
            const chart = element('div', undefined, 'prediction-distribution-chart');
            chart.setAttribute('role', 'group');
            chart.setAttribute('aria-label', 'COM-Poisson probability by exact case count');
            const readout = element('p', '', 'prediction-distribution-readout');
            readout.setAttribute('aria-live', 'polite');
            let cumulative = 0;
            const threshold = probabilities.findIndex(value => (cumulative += value) >= 0.9999);
            const end = Math.min(probabilities.length - 1, Math.max(threshold < 0 ? probabilities.length - 1 : threshold, probability.range95[1], probability.count + 1));
            const shown = probabilities.slice(0, end + 1);
            const max = Math.max(...shown);
            const percent = value => number(value * 100, 2) + '%';
            for (const [count, value] of shown.entries()) {
                const label = count + ' ' + cases(count) + ' · ' + percent(value) + ' model probability';
                const bar = element('button', undefined, 'prediction-probability-bar');
                bar.type = 'button';
                bar.setAttribute('aria-label', label);
                bar.dataset.nearby = String(Math.abs(count - probability.count) <= 1);
                bar.dataset.estimate = String(count === probability.count);
                bar.style.setProperty('--probability-height', (max > 0 ? value / max * 100 : 0) + '%');
                const column = element('span', undefined, 'prediction-probability-column');
                column.append(element('span', value >= 0.02 && shown.length <= 12 ? percent(value) : '', 'prediction-probability-percent'));
                bar.append(column, element('span', count, 'prediction-probability-count'));
                for (const event of ['focus','pointerenter','click']) bar.addEventListener(event, () => { readout.textContent = label; });
                if (count === probability.count) readout.textContent = label;
                chart.append(bar);
            }
            panel.append(chart, readout);
            return panel;
        }

        function overviewDetails() {
            if (overviewAll) {
                const value = mean(allDiseases, place, month);
                $('detailsBox').innerHTML = `
                    <h2>Model details</h2>
                    <p class="prediction-section-context">${allDiseases} · ${esc(place)} · ${monthLabel(periods[month].target, 'long')}</p>
                    <div class="prediction-hero"><strong class="caseNumber">${fmt(value)}</strong>${value == null ? '' : '<span>predicted cases</span>'}</div>
                    <p>Unrounded expected count · ${fixed(value)}</p>
                    <h3>COM-Poisson probabilities</h3><p class="note">Select one disease and one barangay to see probabilities and prediction ranges.</p>`;
                $('actionBox')?.remove();
                return;
            }
            const municipal = place === all;
            const barangay = analysisPlace();
            const row = scopes(disease, barangay)[0];
            const estimate = row.estimates[month];
            const probability = estimate.probability;
            const target = monthLabel(estimate.target, 'long');
            const value = mean(disease, place, month);
            const metric = (label, value) => '<div class="metricBlock"><small>' + label + '</small><b>' + value + '</b></div>';
            $('detailsBox').innerHTML = `
                <h2>Model details</h2>
                <p class="prediction-section-context">${esc(disease)} · ${target}</p>
                <div class="models">
                    <section>
                        <div class="row"><h3>SARIMA estimate</h3>${infoButton('sarima', 'About this SARIMA prediction')}</div>
                        <p class="cardScope">${esc(place)}</p>
                        <div class="prediction-hero"><strong class="caseNumber">${fmt(value)}</strong>${value == null ? '' : '<span>predicted cases</span>'}</div>
                        <p>Unrounded expected count · ${fixed(value)}</p>
                        ${usesMhoLayout ? '' : '<p class="note">SARIMA fits each disease’s monthly history through the selected cutoff.</p>'}
                        ${municipal ? '<p class="note">Sum of the seven barangay estimates.</p>' : ''}
                        <button id="explain" class="prediction-action">How was this calculated?</button>
                    </section>
                    <section>
                        <div class="row"><h3>Case-count probabilities <small class="prediction-model-label">COM-Poisson</small></h3><div class="filters">
                            ${infoButton('poisson', 'About COM-Poisson probabilities')}</div></div>
                        ${usesMhoLayout ? '' : '<p class="note">COM-Poisson estimates how likely each monthly total is in the selected barangay.</p>'}
                        <div class="prediction-probability-scope">
                            <div><p class="cardScope">Barangay-level probabilities</p>
                                <p class="note">${municipal ? (usesMhoLayout ? 'Choose the barangay for the probabilities and recommended actions below.' : 'This barangay filter also updates the action preview.') : esc(barangay)}</p></div>
                            ${municipal ? ls() : ''}
                        </div>
                        ${probability ? `<div class="mini">
                            ${metric('Exactly ' + probability.count + ' cases', percentage(probability.exact))}
                            ${metric(Math.max(0, probability.count - 1) + '–' + (probability.count + 1) + ' cases', percentage(probability.nearby))}
                            ${metric('80% prediction interval', probability.range80.join('–') + ' cases')}
                            ${metric('95% prediction interval', probability.range95.join('–') + ' cases')}
                        </div>` : '<p>Probability unavailable for this selection.</p>'}
                        ${usesMhoLayout ? '<div id="distributionBox"></div>' : ''}
                    </section>
                </div>`;
            const comparison = estimate => {
                const prob = estimate.probability;
                return [monthLabel(estimate.target), prob ? 'Exactly ' + prob.count + ' · ' + percentage(prob.exact) : 'Unavailable',
                    prob ? Math.max(0, prob.count - 1) + '–' + (prob.count + 1) + ' · ' + percentage(prob.nearby) : 'Unavailable',
                    prob ? prob.range80.join('–') : 'Unavailable', prob ? prob.range95.join('–') : 'Unavailable'];
            };
            const windowRows = row.estimates.filter(item => data.targets.some(target => target.target === item.target));
            const probabilities = table(['Month', 'Case count · chance', 'Nearby counts · chance', '80% interval', '95% interval'], windowRows.map(comparison), {scroll: 'Monthly COM-Poisson probabilities'}).wrap;
            if (usesMhoLayout) {
                if (probability) $('distributionBox').append(disclosure('View probability chart', distribution(probability)));
                if (windowRows.some(item => item.probability)) {
                    const compare = element('button', 'Compare all three months', 'prediction-action');
                    compare.type = 'button';
                    compare.setAttribute('aria-haspopup', 'dialog');
                    compare.onclick = () => {
                        const body = element('div');
                        body.append(element('p', disease + ' · ' + barangay, 'note'), probabilities);
                        openPredictionDialog($('drawer'), 'prediction-drawer-title', 'Monthly COM-Poisson comparison', body, [], compare);
                    };
                    $('distributionBox').append(compare);
                }
            } else {
                $('detailsBox').append(disclosure('Compare monthly probabilities · ' + disease + ' · ' + barangay, probabilities));
            }
            $('explain').onclick = () => calculation(disease, place, month);
        }

        function sectionHeading(title, controls = '') {
            const hasFilters = controls.includes('prediction-field');
            const toolbar = hasFilters
                ? '<div class="prediction-filter-bar" role="group" aria-label="Prediction filters">' + controls + '</div>'
                : controls ? '<div class="prediction-section-actions">' + controls + '</div>' : '';
            return '<div class="prediction-section-head"><h2>' + title + '</h2>' + toolbar + '</div>';
        }
        function openMonthSummary() {
            const period = periods[month];
            const selected = overviewDisease();
            const value = mean(selected, place, month);
            const body = element('div', undefined, 'prediction-month-summary');
            body.append(element('p', selected + ' · ' + place),
                element('strong', fmt(value), 'prediction-month-value'),
                element('span', value == null ? 'Prediction unavailable' : 'predicted cases'));
            if (value != null) {
                body.append(element('p', 'SARIMA expected count · ' + fixed(value)),
                    element('p', 'Model fitted on monthly history through ' + monthLabel(data.cutoff, 'long') + '.'));
                if (overviewAll) body.append(element('p', 'Total of the individual SARIMA estimates in the selected scope.'));
                const history = historyFor(selected, place);
                const sameMonth = history.find(row => row.month === shiftMonth(period.target, -12));
                if (sameMonth) body.append(element('p', 'For comparison · ' + monthLabel(sameMonth.month, 'long') + ' recorded count · ' + number(sameMonth.cases) + ' cases'));
            }
            if (!usesMhoLayout && data.status === 'demonstration') body.append(element('small', 'Predictive preview'));
            const math = element('button', 'How was this calculated?', 'prediction-action');
            math.type = 'button';
            math.onclick = () => calculation(disease, place, month);
            openPredictionDialog($('drawer'), 'prediction-drawer-title', monthLabel(period.target, 'long') + ' prediction',
                body, value == null || overviewAll ? [] : [math]);
        }
        function volumePlanning(names) {
            const available = names.filter(name => Number.isFinite(mean(name, place, month)));
            const highest = available.length ? mean(available[0], place, month) : null;
            if (highest == null) return '<p>No saved estimates are available for this month and scope.</p>';
            if (highest === 0) return '<p>All available estimates are zero. Review current reports before allocating resources.</p>';
            const leaders = available.filter(name => mean(name, place, month) === highest);
            const partial = available.length < names.length ? ' Only ' + available.length + ' of ' + names.length + ' conditions have estimates.' : '';
            return `<p class="prediction-planning-lead"><strong>${leaders.map(esc).join(' and ')}</strong> · ${fmt(highest)} predicted ${cases(Math.round(highest))}${leaders.length > 1 ? ' each' : ''}</p>
                <p>Highest expected volume for ${esc(place)} in ${monthLabel(periods[month].target, 'long')}, ranked before rounding.${partial}</p>
                <p>${role === 'bhw' ? 'Check local visit and referral activity and share supply needs with the MHO.' : 'Review recent reports, supplies on hand and equipment readiness with the health center before adjusting stock or staffing.'}</p>`;
        }

        function mhoSummary() {
            const totalForMonth = index => mean(allDiseases, all, index);
            const total = totalForMonth(month);
            const period = periods[month].target;
            const leaders = ranking(all, month);
            const highest = mean(leaders[0], all, month);
            const top = highest == null ? [] : leaders.filter(name => mean(name, all, month) === highest);
            const barangays = top.length === 1 ? places.map(name => [name, mean(top[0], name, month)]) : [];
            const mostLocal = barangays.length ? Math.max(...barangays.map(([, count]) => count ?? -Infinity)) : -Infinity;
            const topPlaces = barangays.filter(([, count]) => count === mostLocal).map(([name]) => name);
            const totals = periods.map((item, index) => [item, totalForMonth(index)]).filter(([item, value]) => !item.previous && Number.isFinite(value));
            const peak = Math.max(...totals.map(([, value]) => value));
            const peakMonths = totals.filter(([, value]) => value === peak).map(([item]) => monthLabel(item.target));
            const previousYear = shiftMonth(period, -12);
            const prior = rows.map(row => row.history.find(item => item.month === previousYear)?.cases);
            const previous = rows.length === 70 && prior.every(Number.isFinite) ? prior.reduce((sum, count) => sum + count, 0) : null;
            const delta = total != null && previous > 0 ? 100 * (total - previous) / previous : null;
            const summary = [
                ['Expected cases', total == null ? 'Unavailable' : fmt(total) + ' cases', monthLabel(period, 'long') + ' · All study diseases'],
                ['Top disease', top.map(esc).join(' / ') || 'Unavailable', highest == null ? '' : fmt(highest) + ' cases' + (top.length > 1 ? ' each' : '') + ' across 7 barangays'],
                ['Top barangay', topPlaces.map(esc).join(' / ') || 'Unavailable', Number.isFinite(mostLocal) ? fmt(mostLocal) + ' cases of ' + esc(top[0]) + (topPlaces.length > 1 ? ' each' : '') : top.length > 1 ? 'Multiple diseases tied for highest estimate.' : ''],
                ['Peak month', peakMonths.join(' / ') || 'Unavailable', peakMonths.length ? fmt(peak) + ' estimated cases across 7 barangays' : ''],
                ['Change vs. last year', delta == null ? 'Unavailable' : (delta > 0 ? '+' : '') + number(delta, 1) + '%', previous == null ? '' : monthLabel(previousYear, 'long') + ' · ' + number(previous) + (studyHistory ? ' study cases' : ' recorded cases')]
            ];
            return '<section class="prediction-highlights" aria-label="Prediction highlights across 7 barangays">' + summary.map(([label,value,detail]) =>
                '<div class="prediction-highlight"><small>'+label+'</small><strong>'+value+'</strong>'+(detail ? '<p>'+detail+'</p>' : '')+'</div>').join('') + '</section>';
        }

        function predictionMonthCards() {
            const selected = overviewDisease();
            return '<section class="chart-first-months" aria-label="Choose a prediction month">' +
                periods.map(({target}, index) => {
                    const value = mean(selected, place, index);
                    const leader = ranking(place, index)[0];
                    const leading = overviewAll && leader && mean(leader, place, index) != null
                        ? esc(leader) + ' leads · ' + fmt(mean(leader, place, index)) + ' cases' : esc(selected);
                    return '<button type="button" class="chart-first-month" data-month="' + index +
                        '" aria-pressed="' + (index === month) + '"><span>' + monthLabel(target, 'long') +
                        '</span><strong>' + (value == null ? 'Unavailable' : fmt(value) + ' ' + cases(Math.round(value))) +
                        '</strong><small>' + leading + '</small></button>';
                }).join('') + '</section>';
        }

        function testMonths(parts, horizon, expectedSize) {
            if (!parts.length || parts.length !== expectedSize) return [];
            const byScope = parts.map(series => ({
                series,
                records: new Map((series.performance.find(item => item.horizon === horizon)?.rows || [])
                    .map(item => [item.target + '|' + item.cutoff, item]))
            }));
            const keys = new Set(byScope.flatMap(scope => [...scope.records.keys()]));
            return [...keys].map(key => {
                const missing = [];
                let actual = 0, prediction = 0;
                for (const { series, records } of byScope) {
                    const row = records.get(key);
                    if (!Number.isFinite(row?.actual) || !Number.isFinite(row?.prediction)) {
                        missing.push(series);
                    } else {
                        actual += row.actual;
                        prediction += row.prediction;
                    }
                }
                return { target: key.split('|')[0], actual, prediction, missing };
            });
        }

        function historicalMetrics(selected, scope, horizon) {
            const parts = scopes(selected, scope);
            if (selected !== allDiseases && scope !== all) {
                return parts[0]?.performance.find(item => item.horizon === horizon)?.metrics;
            }
            const attempts = testMonths(parts, horizon, scopeSize(selected, scope));
            const scored = attempts.filter(row => !row.missing.length);
            const positive = scored.filter(row => row.actual > 0);
            const average = (items, error) => items.length
                ? items.reduce((sum, row) => sum + error(row.prediction - row.actual, row.actual), 0) / items.length
                : null;
            const squared = average(scored, error => error ** 2);
            return {
                available: scored.length, attempted: attempts.length, MAE: average(scored, Math.abs),
                RMSE: squared === null ? null : Math.sqrt(squared),
                MAPE_positive_pct: average(positive, (error, actual) => 100 * Math.abs(error) / actual),
                within_tolerance_pct: average(scored, (error, actual) => Math.abs(error) <= Math.max(1, .2 * actual) ? 100 : 0)
            };
        }

        function overviewPerformance() {
            const horizon = periods[month].horizon;
            const selected = overviewDisease();
            const metric = historicalMetrics(selected, place, horizon);
            return '<article class="prediction-overview-performance"><h2>Historical prediction performance</h2><p class="prediction-section-context">' +
                esc(selected)+' · '+esc(place)+' · Tested '+horizon+(horizon === 1 ? ' month ahead' : ' months ahead')+'</p><div class="prediction-error-cards">' +
                [['MAE','MAE','Average error in cases'],['RMSE','RMSE','Weights larger errors'],['MAPE','MAPE_positive_pct','Positive recorded counts'],['Within tolerance','within_tolerance_pct','Share within the allowed error']]
                    .map(([label,key,note])=>'<div class="metricBlock"><small>'+label+'</small><b>'+number(metric?.[key],2)+(key.endsWith('_pct')&&Number.isFinite(metric?.[key])?'%':'')+'</b><small>'+note+'</small></div>').join('')+
                '</div><p class="note">Lower values mean smaller historical errors.'+(metric?.attempted ? ' '+metric.available+' of '+metric.attempted+' historical test months scored.' : '')+
                (overviewAll ? ' Scoring requires a saved prediction for every disease and barangay in the selected scope.' : '')+'</p></article>';
        }

        function studyComparisonValues() {
            const scopedRows = scopes(overviewDisease(), place);
            const estimates = studyComparison?.trace ? scopedRows.map(row => {
                const step = studyComparison.trace.rows?.[row.disease + '|' + row.barangay]?.steps?.[0];
                return step?.month === comparisonMonth && Number.isFinite(step.mean) ? Math.max(0, step.mean) : null;
            }) : [];
            const complete = estimates.length === scopeSize(overviewDisease(), place) && estimates.every(Number.isFinite);
            const predicted = complete ? estimates.reduce((sum,value)=>sum+value,0) : null;
            const selectedPlaces = place === all ? places : [place];
            const records = selectedPlaces.map(name => studyComparison?.records?.find(row => row.barangay === name));
            const amounts = records.map(row => row?.status === 'Unconfirmed' || !Number.isFinite(row?.cases) ? null
                : overviewAll ? row.cases : row.counts?.[disease] ?? null);
            const known = amounts.filter(Number.isFinite);
            return {predicted, scopedRows, estimates, recorded:known.length ? known.reduce((sum, value) => sum + value, 0) : null,
                recordedByBarangay:selectedPlaces.map((name,index)=>[name,amounts[index],records[index]?.status]),
                completeRecords:records.length > 0 && records.every(row => row?.status === 'Confirmed'),
                partial:known.length !== selectedPlaces.length};
        }

        function updateStudyComparison() {
            const card = $('study-month-comparison');
            if (!card) return;
            const result = studyComparisonValues();
            for (const [kind,value] of [['predicted',result.predicted],['recorded',result.recorded]]) {
                const button = card.querySelector('[data-study-point="'+kind+'"]');
                const count = button.querySelector('[data-study-count]');
                const unit = button.querySelector('[data-study-unit]');
                count.textContent = value == null ? (studyComparison ? 'Unavailable' : 'Loading') : number(Math.round(value));
                unit.hidden = value == null;
                if (value != null) unit.textContent = cases(Math.round(value));
                button.disabled = !studyComparison;
            }
            card.querySelector('[data-study-recorded-status]').textContent = !studyComparison ? 'Checking operational records' : result.completeRecords ? 'Confirmed full-month count' :
                result.recorded == null ? 'No confirmed or recorded count available' : result.partial ? 'Recorded in available barangay reports' : 'Recorded so far';
            const recordedKey = workspace.querySelector('[data-study-recorded-key]');
            if (recordedKey) recordedKey.hidden = result.recorded == null;
        }

        function loadStudyComparison() {
            if (!hasStudyComparison || comparisonRequest) return;
            const api = window.HealthIntel?.apiOrigin || 'http://localhost:3000';
            const query = new URLSearchParams({period:comparisonMonth, disease:'all', barangay:'all', source:'operational'});
            const records = fetch(api + '/api/' + role + '/analytics/heatmap?' + query, {cache:'no-store', signal:AbortSignal.timeout(12000)})
                .then(async response => {
                    if (!response.ok) return null;
                    const result = await response.json();
                    return result.success && result.data?.period === comparisonMonth && Array.isArray(result.data.rows) ? result.data.rows : null;
                });
            comparisonRequest = Promise.allSettled([loadStudyTrace(), records]).then(([trace, actual]) => {
                studyComparison = {trace:trace.status === 'fulfilled' && matchesStudyTrace(trace.value, data) ? trace.value : null,
                    records:actual.status === 'fulfilled' ? actual.value : null};
                if (workspace.isConnected && $('study-month-comparison')) { updateStudyComparison(); drawPlots(); }
            });
        }

        function studyComparisonCard() {
            if (!hasStudyComparison) return '';
            const total = '<span class="study-comparison-total"><strong data-study-count>Loading</strong> <span data-study-unit hidden></span></span>';
            const link = '<span class="study-comparison-details-link">View details</span>';
            return '<article id="study-month-comparison" class="prediction-month-comparison"><div><h2>' + monthLabel(comparisonMonth,'long') +
                ' comparison</h2><p class="prediction-section-context">' + esc(overviewDisease()) + ' · ' + esc(place) + '</p></div>' +
                '<button type="button" class="study-comparison-cell" data-study-point="predicted" aria-haspopup="dialog" disabled>' +
                '<span class="study-comparison-label">Full-month SARIMA study prediction</span>' + total + link + '</button>' +
                '<button type="button" class="study-comparison-cell" data-study-point="recorded" aria-haspopup="dialog" disabled>' +
                '<span class="study-comparison-label">Operational cases recorded</span>' + total +
                '<small data-study-recorded-status>Checking operational records</small>' + link + '</button></article>';
        }

        function openStudyComparison(trigger) {
            const kind = trigger.dataset.studyPoint;
            const result = studyComparisonValues();
            const period = monthLabel(comparisonMonth, 'long');
            const predicted = kind === 'predicted';
            const value = result[kind];
            const body = element('div', undefined, 'study-comparison-dialog');
            const metric = element('div', undefined, 'prediction-dialog-estimate');
            metric.append(element('span', predicted ? 'Full-month SARIMA study prediction' : 'Operational cases recorded'),
                element('strong', value == null ? 'Unavailable' : number(Math.round(value)) + ' ' + cases(Math.round(value)), 'study-comparison-dialog-value'));
            body.append(element('p', overviewDisease() + ' · ' + place, 'prediction-section-context'), metric);

            if (predicted) {
                body.append(element('p', 'The saved SARIMA study model used monthly counts through ' + monthLabel(data.cutoff,'long') +
                    ' to estimate cases for the full month of ' + period + '.'));
                if (value == null) {
                    body.append(element('p', 'A complete saved prediction is unavailable for this selection.', 'note'));
                } else {
                    metric.append(element('small', 'Unrounded estimate: ' + number(value, 4) + ' cases'));
                    const field = overviewAll ? 'disease' : 'barangay';
                    const totals = new Map();
                    result.scopedRows.forEach((row,index) => totals.set(row[field], (totals.get(row[field]) ?? 0) + result.estimates[index]));
                    if (totals.size > 1) body.append(table([overviewAll ? 'Disease' : 'Barangay', 'Estimated cases'],
                        [...totals].map(([label,amount])=>[label,number(amount,4)])).wrap);
                }
            } else {
                body.append(element('p', result.completeRecords ? 'Confirmed full-month counts from operational barangay reports.'
                    : result.partial ? 'Counts cover the barangays with available records. Other reports are still unconfirmed or unavailable.'
                    : 'Counts are based on the operational case records available so far. They may change when reports are confirmed.'));
                const records = result.recordedByBarangay.map(([name,amount,status])=>[name, number(amount),
                    Number.isFinite(amount) ? (status === 'Confirmed' ? 'Confirmed' : 'Recorded so far') : 'Unavailable']);
                body.append(table(['Barangay','Recorded cases','Report status'],records).wrap);
            }

            const dialog = $('drawer');
            const point = $('plot')?.querySelector('[data-comparison-point="'+kind+'"]');
            const actions = [];
            if (point) {
                const show = element('button', 'Show on graph', 'prediction-action');
                show.type = 'button';
                show.onclick = () => {
                    dialog.addEventListener('close', () => {
                        const current = $('plot')?.querySelector('[data-comparison-point="'+kind+'"]');
                        if (!current) return;
                        current.scrollIntoView({block:'center',inline:'nearest'});
                        current.focus({preventScroll:true});
                        current.dispatchEvent(new Event('click'));
                    }, {once:true});
                    dialog.close();
                };
                actions.push(show);
            }
            openPredictionDialog(dialog, 'prediction-drawer-title', period + ' · ' +
                (predicted ? 'SARIMA study prediction' : 'Recorded cases'), body, actions, trigger);
        }

        function mhoOverview() {
            const active = periods[month];
            const ranked = ranking(place,month);
            const captions = periods.map((item,index) => index === month ? '<strong>' + monthLabel(item.target) + '</strong>' : monthLabel(item.target));
            const selected = overviewDisease();
            const estimate = mean(selected, place, month);
            const showIntervals = place !== all && !overviewAll;
            const interval = showIntervals ? scopes(selected, place)[0]?.estimates[month]?.probability?.range95 : null;
            const latest = historyFor(selected, place).findLast(item=>item.month<active.target && Number.isFinite(item.cases));
            const selectedMonthSummary = (latest ? '<span>' + (studyHistory ? 'Latest study count' : 'Latest recorded count') + ' · ' +
                monthLabel(latest.month) + ' <strong>' + number(latest.cases) + ' cases</strong></span>' : '') +
                '<span>SARIMA prediction · ' + monthLabel(active.target) + ' <strong>' +
                (estimate == null ? 'Unavailable' : number(estimate,2) + ' cases') + '</strong></span>' +
                (interval ? '<span>95% COM-Poisson interval <strong>' + interval.join('–') + ' cases</strong></span>' : '');
            const breakdown = (sort ? ranked : diseases.slice().sort()).map(name => [esc(name),...periods.map((item,index)=>{
                const value = mean(name,place,index);
                return value==null?'Unavailable':cell(name,place,index,fmt(value));
            })]);
            const toggleLabel = detailsVisible ? 'Hide model details' : 'Show model details';
            const toggle = '<button type="button" class="prediction-panel-toggle prediction-action" id="overview-model-toggle" aria-controls="detailsBox" aria-expanded="' +
                detailsVisible + '" aria-label="' + toggleLabel + '" title="' + toggleLabel + '"><span class="prediction-panel-arrow" aria-hidden="true"></span>' +
                '<span class="prediction-panel-label">' + toggleLabel + '</span></button>';
            return '<article class="prediction-compact-history"><div class="prediction-chart-title"><div><h2>Historical and predicted cases</h2>' +
                '<p class="prediction-section-context">' + esc(selected) + ' · ' + esc(place) + ' · Monthly case counts</p></div>' +
                select('History',[[12,'12 months'],[24,'24 months'],[60,'All months']],span,'span') + '</div>' +
                predictionMonthCards() + '<div class="prediction-chart-dock" data-details="' + detailsVisible + '"><div class="prediction-chart-main">' +
                '<button type="button" id="past-test-toggle" class="prediction-action" aria-pressed="' + showPast + '">Past test estimates</button>' +
                '<div class="legend"><b>&#9473; ' + (studyHistory ? 'Study history' : 'Recorded cases') + '</b><i>&#9540; SARIMA estimate</i>' +
                (showPast ? '<span class="prediction-past-key">&#9540; Historical test estimates (' + active.horizon + (active.horizon === 1 ? ' month ahead' : ' months ahead') + ')</span>' : '') +
                (showIntervals ? '<span class="prediction-range-key">&#8597; COM-Poisson 95% prediction interval</span>' : '') +
                (hasStudyComparison ? '<span class="study-comparison-recorded-key" data-study-recorded-key hidden>&#9670; ' +
                    monthLabel(comparisonMonth,'long') + ' recorded cases</span>' : '') + '</div>' +
                '<div id="plot" class="prediction-plot" aria-label="Historical and predicted monthly case counts"></div>' +
                '<div class="prediction-chart-selection">' + selectedMonthSummary + '</div></div>' + toggle +
                '<aside id="detailsBox" class="prediction-model-sidebar" aria-label="Model details"' + (detailsVisible ? '' : ' hidden') + '></aside></div></article>' +
                studyComparisonCard() + overviewPerformance() + '<article class="prediction-compact-breakdown">' +
                sectionHeading('Disease breakdown by month','<button id="sort" class="prediction-action">Sort by ' + (sort ? 'name' : 'estimate') + '</button>') +
                htmlTable(['Disease',...captions],breakdown,{region:'Monthly prediction breakdown'}) + '</article>' +
                '<article class="prediction-overview-highlights"><details><summary>Municipal outlook</summary>' + mhoSummary() + '</details></article>';
        }

        function overview() {
            const captions = periods.map(t => monthLabel(t.target) + (t.previous ? '<br><small>Previous prediction</small>' : ''));
            const monthCards = periods.map((target, index) => {
                const value = mean(disease,place,index);
                const label = target.previous ? 'Previous prediction' : 'Predicted cases';
                return `<button type="button" class="card prediction-month-card" aria-haspopup="dialog"
                    aria-pressed="${month === index}" data-month="${index}"${target.previous ? ' data-previous-prediction' : ''}>
                    <span class="prediction-month-copy"><small>${monthLabel(target.target)} · ${label}</small><b>${esc(disease)}</b></span>
                    <strong>${fmt(value)}</strong><span class="prediction-month-arrow" aria-hidden="true"></span>
                </button>`;
            }).join('');
            const forecastCells = name => periods.map((_, index) => {
                const value = mean(name,place,index);
                return value == null ? 'Unavailable' : cell(name,place,index,fmt(value));
            });
            const breakdown = (sort ? ranking(place,month) : diseases.slice().sort()).map(name => [esc(name), ...forecastCells(name)]);
            const ranked = ranking(place, month);
            const counts = ranked.map(name => mean(name, place, month));
            const complete = counts.every(Number.isFinite);
            const total = complete ? counts.reduce((sum, count) => sum + count, 0) : null;
            return `<article class="prediction-outlook">
                    ${sectionHeading('Predicted cases by disease', ps() + months())}
                    <p class="prediction-section-context">${monthLabel(periods[month].target,'long')} · ${esc(place)} · All study diseases <small class="prediction-model-label">SARIMA</small></p>
                    ${periods.some(period => period.outside) ? '<p class="note">Months beyond this version’s saved forecast horizons are unavailable.</p>' : ''}
                    <div class="prediction-outlook-grid"><div class="prediction-ranking">
                        ${bars(ranked, name => mean(name,place,month), name => 'aria-haspopup="dialog" data-d="'+esc(name)+'" data-p="'+esc(place)+'" data-i="'+month+'"', true)}
                    </div><aside class="prediction-planning">
                        <p class="note">Expected cases across all study diseases</p>
                        <strong class="prediction-month-value">${fmt(total)}</strong>
                        <p class="note">${complete ? 'Total rounded after adding the disease estimates.' : 'A complete total requires an estimate for every disease.'}</p>
                        <hr><h3>First planning review</h3>${volumePlanning(ranked)}
                    </aside></div>
                    <details class="prediction-reading-guide"><summary>How to read predicted cases</summary>
                        <p class="note">A forecast of 10 cases means about 10 disease episodes in the selected area during the selected month. One resident can have several episodes. Follow-up visits for the same episode still count as one case.</p>
                        <p class="note">For barangays with different populations, compare expected cases per 10,000 residents using the expected count divided by the approved population, multiplied by 10,000. This screen shows counts until matching population figures are available.</p>
                        <p class="note">COM-Poisson percentages describe the chance of a monthly case count in one barangay. They do not measure the percentage of residents who will get sick.</p>
                        ${role === 'mho' ? '<p class="note">Clinical urgency is assessed for each patient by the receiving clinician. The clinician uses the consultation findings. Forecast volume helps the MHO plan supplies and staffing.</p>' : ''}
                    </details>
                </article>
                <section class="prediction-model-control" aria-labelledby="prediction-model-heading">
                    <div><h2 id="prediction-model-heading">Model results</h2><p>Monthly estimates, probability ranges and calculations.</p></div>
                    <button type="button" id="toggleModels" class="prediction-action prediction-disclosure" aria-controls="prediction-model-results" aria-expanded="${modelsOpen}">${modelsOpen ? 'Hide' : 'Show'} SARIMA and COM-Poisson results</button>
                </section>
                <div id="prediction-model-results"${modelsOpen ? '' : ' hidden'}>
                <article>${sectionHeading('SARIMA case counts by month','<button id="sort" class="prediction-action">Sort by '+(sort?'name':'estimate')+'</button>')}
                    ${htmlTable(['Disease',...captions],breakdown,{region:'Monthly prediction breakdown'})}
                </article>
                <div class="cards">${monthCards}</div>
                <article>
                    ${sectionHeading('Historical and predicted cases',ds()+select('History',[[12,'12 months'],[24,'24 months'],[60,'All months']],span,'span'))}
                    <p>${esc(disease)} · ${esc(place)} · Monthly case count</p>
                    <div id="plot" class="prediction-plot" aria-label="Historical and predicted monthly case counts"></div>
                    <div class="legend"><b>━ Recorded</b><i>┄ SARIMA prediction</i>${place===all?'':'<span>Vertical bars · saved COM-Poisson 80% intervals</span>'}</div>
                    <div id="recordedValues"></div>
                    ${data.missing ? '<p class="note">'+monthLabel(data.missing)+' is a previous prediction. Its actual report is unavailable.</p>' : ''}
                    ${htmlTable(['Predicted cases',...captions],[[esc(disease),...forecastCells(disease)]])}
                </article>
                <article id="detailsBox"></article>
                </div>
                ${role === 'mho' ? '<article id="actionBox"></article>' : ''}`;
        }
        function barangayAnalysis() {
            const counts = (name, barangay) => {
                const value = mean(name, barangay, month);
                return usesMhoLayout && value != null ? Math.round(value) : value;
            };
            const max = usesMhoLayout ? 0 : Math.max(0, ...rows.map(row => counts(row.disease, row.barangay)));
            const matrix = diseases.map(name => [esc(name), ...places.map(barangay => {
                const value = counts(name, barangay);
                if (value == null) return 'Unavailable';
                const detailButton = cell(name, barangay, month, fmt(value));
                if (usesMhoLayout) return detailButton;
                return '<span class="matrixCell" style="background:color-mix(in srgb,var(--teal) ' +
                    (10 + 40 * value / Math.max(1, max)) + '%,var(--panel))">' + detailButton + '</span>';
            })]);
            const count = barangay => counts(disease, barangay);
            const sorted = places.slice().sort((a,b)=>(count(b)??-Infinity)-(count(a)??-Infinity)||a.localeCompare(b));
            const maximum = Math.max(1, ...places.map(count));
            const table = htmlTable(['Disease', ...places.map(esc)], matrix,
                {region:'Predicted cases by barangay', currentRow:usesMhoLayout ? diseases.indexOf(disease) : -1});
            if (!usesMhoLayout) {
                const comparison = bars(sorted, count, barangay =>
                    'aria-haspopup="dialog" data-d="' + esc(disease) + '" data-p="' + esc(barangay) + '" data-i="' + month + '"', false);
                return '<article>' + sectionHeading('Predicted cases by barangay', months()) +
                    '<p class="note">Select a count to view its prediction details. Shading uses unrounded estimates.</p>' +
                    '<div class="matrixLegend"><small>0 cases</small><span class="matrixRamp" aria-hidden="true"></span><small>' +
                    fixed(max) + ' expected cases</small></div>' + table + '</article>' +
                    '<article>' + sectionHeading('Barangay comparison', ds()) + comparison + '</article>';
            }
            const tableSelected = barangayView === 'matrix';
            const comparison = tableSelected ? table : barangayDotPlot(sorted, count, maximum);
            return '<article class="prediction-barangay-panel chart-first-geography">' +
                '<header class="chart-first-geography-tools"><div><h2>Predicted cases by barangay</h2>' +
                '<p class="prediction-section-context">' + (tableSelected ? 'All study diseases' : esc(disease)) +
                ' · ' + monthLabel(periods[month].target, 'long') + '</p></div>' +
                '<button type="button" class="barangay-counts-link" data-barangay-view="' +
                (tableSelected ? 'comparison' : 'matrix') + '">' + (tableSelected ? 'Back to dot plot' : 'View all counts') +
                '</button></header>' + comparison + '</article>';
        }

        function barangayDotPlot(sorted, count, maximum) {
            const step = Math.ceil(maximum / 5);
            const upper = Math.ceil(maximum / step) * step;
            const ticks = Array.from({length:upper / step + 1}, (_, index) => index * step);
            const labels = ticks.map(value => '<span style="--position:' + value / upper * 100 + '%">' + number(value) + '</span>').join('');
            const dots = sorted.map(barangay => {
                const value = count(barangay);
                const track = '<span class="barangay-dot-track" aria-hidden="true">' + (value == null ? '' :
                    '<span class="barangay-dot" style="--position:' + value / upper * 100 + '%"></span>') + '</span>';
                const name = '<span>' + esc(barangay) + '</span>';
                if (value == null) return '<div class="barangay-dot-row">' + name + track + '<small>Unavailable</small></div>';
                return '<button type="button" class="barangay-dot-row" aria-haspopup="dialog" aria-label="' +
                    esc(barangay + ' · ' + number(value) + ' predicted ' + cases(value)) + '" data-d="' + esc(disease) +
                    '" data-p="' + esc(barangay) + '" data-i="' + month + '">' + name + track +
                    '<strong>' + number(value) + '</strong></button>';
            }).join('');
            return '<div class="barangay-dot-plot" role="group" aria-label="Rounded SARIMA predictions by barangay" style="--tick-gap:' +
                step / upper * 100 + '%"><div class="barangay-dot-head" aria-hidden="true"><span>Barangay</span><span>Predicted cases</span><span>Cases</span></div>' +
                dots + '<div class="barangay-dot-axis" aria-hidden="true"><span></span><div>' + labels + '</div><span></span></div></div>';
        }
        function actionEvidence(row) {
            const estimate = row.estimates[month];
            const context = element('section', undefined, 'prediction-action-evidence');
            const evidence = element('dl');
            const observed = data.source === 'operational' && data.status === 'published'
                ? row.history.findLast(item => item.month < estimate.target && Number.isFinite(item.cases))
                : null;
            const predicted = fmt(estimate.mean);
            evidence.append(element('dt', studyHistory ? 'Study model estimate' : 'Model estimate'),
                element('dd', estimate.mean == null ? 'Unavailable' : 'About ' + predicted + ' ' + cases(Number(predicted))),
                element('dt', 'Confirmed comparison'),
                element('dd', observed ? number(observed.cases) + ' ' + cases(observed.cases) + ' · ' + monthLabel(observed.month, 'long')
                    : 'No confirmed comparison available for this prediction.'));
            context.append(element('h3', 'Planning context'), evidence);
            if (estimate.mean != null) {
                const details = element('button', 'View prediction details', 'prediction-action');
                details.type = 'button';
                details.setAttribute('aria-haspopup', 'dialog');
                Object.assign(details.dataset, { d: row.disease, p: row.barangay, i: String(month) });
                context.append(details);
            }
            return context;
        }

        function performanceTestMonths(selected, scope, horizon) {
            return testMonths(scopes(selected, scope), horizon, scopeSize(selected, scope))
                .sort((a, b) => a.target.localeCompare(b.target))
                .map(row => row.missing.length ? {...row, prediction:null, actual:null} : row);
        }

        function performanceComparison() {
            const selected = overviewDisease();
            const horizon = periods[month].horizon;
            const results = performanceTestMonths(selected, place, horizon);
            const available = results.some(row => Number.isFinite(row.prediction));
            const display = (value, digits, unit = "") => Number.isFinite(value) ? number(value, digits) + unit : "Unavailable";
            const horizons = [...new Set(scopes(selected, place).flatMap(row => row.performance.map(item => item.horizon)))].sort((a,b) => a-b);
            const labels = [['Months ahead','horizon'],['Prediction availability','available'],['Within tolerance','tolerance'],
                ['MAE','mae'],['RMSE','rmse'],['MAPE¹','mape']];
            const leadRows = horizons.map(lead => {
                const metrics = historicalMetrics(selected, place, lead);
                return [lead, metrics?.attempted ? metrics.available + '/' + metrics.attempted : 'Unavailable',
                    display(metrics?.within_tolerance_pct, 1, '%'), display(metrics?.MAE, 3), display(metrics?.RMSE, 3),
                    display(metrics?.MAPE_positive_pct, 1, '%')];
            });
            const leads = htmlTable(labels.map(([label,key]) => label + ' ' + infoButton(key, 'About ' + label)),
                leadRows, {region:'Historical prediction performance metrics', currentRow:horizons.indexOf(horizon)});
            const months = htmlTable(['Test month','Predicted','Recorded'], results.map(row =>
                [monthLabel(row.target), display(row.prediction, 3), display(row.actual, 0)]), {region:'Monthly test results'});
            const comparison = available ? '<div class="legend"><b>━ Recorded</b><i>┄ Predicted</i></div>' +
                '<div id="performancePlot" class="prediction-plot prediction-performance-chart" aria-label="Retrospective predictions and recorded cases"></div>' +
                (results.some(row => row.missing.length) ? '<p class="note">Gaps mark test months with incomplete results for this selection.</p>' : '') + months
                : '<p class="note">No scored test months for this selection.</p>';
            return '<article class="chart-first-performance"><h2>Historical prediction performance</h2><p class="prediction-section-context">' +
                esc(selected) + ' · ' + esc(place) + ' · ' + monthLabel(periods[month].target, 'long') + '</p>' +
                '<div class="performanceHelp"><small>80/20 historical evaluation · Retrospective results</small>' +
                infoButton('evaluation', 'About the 80/20 historical evaluation') + '</div>' +
                '<div class="prediction-performance-summary">' + leads + '</div><p class="note">¹ Positive actual counts only.</p>' +
                '<section class="prediction-performance-comparison"><h3>Predicted versus recorded · ' +
                horizon + (horizon === 1 ? ' month ahead' : ' months ahead') + '</h3>' + comparison + '</section></article>';
        }

        function scopedAnalysis() {
            const barangay = analysisPlace();
            const row = scopes(disease,barangay)[0];
            const performance = row.performance.find(item=>item.horizon===periods[month].horizon);
            const context = '<p class="prediction-section-context">' +esc(disease)+' · '+esc(barangay)+' · '+monthLabel(periods[month].target,'long')+'</p>';
            const filters = usesMhoLayout ? '' : ds()+ls()+months();
            if (view === 'Recommended Actions') return '<article>'+sectionHeading('Recommended surveillance actions',filters)+context+
                '<div id="analysisBody" class="prediction-action-list"></div></article>';
            const labels = [['Months ahead','horizon'],['Prediction availability','available'],['Within tolerance','tolerance'],['MAE','mae'],['RMSE','rmse'],['MAPE¹','mape']];
            const percent = value => value == null ? 'Unavailable' : number(value,1)+'%';
            const metrics = row.performance.map(({horizon,metrics:m}) => [horizon,m.available+'/'+m.attempted,percent(m.within_tolerance_pct),
                number(m.MAE,3),number(m.RMSE,3),percent(m.MAPE_positive_pct)]);
            const horizon = periods[month].horizon;
            const selectedRow = row.performance.findIndex(item => item.horizon === horizon);
            const comparison = performance?.rows.length ? '<div class="legend"><b>━ Recorded</b><i>┄ Predicted</i></div>'
                + '<div id="performancePlot" class="prediction-plot prediction-performance-chart" aria-label="Retrospective predictions and recorded cases"></div>'
                + (usesMhoLayout ? '' : '<details><summary>View monthly results as a table</summary>') +
                htmlTable(['Test month','Predicted','Recorded'],performance.rows.map(r=>[monthLabel(r.target),number(r.prediction,3),number(r.actual)])) + (usesMhoLayout ? '' : '</details>')
                : '<p>No saved evaluation for this number of months ahead.</p>';
            return `<article>${sectionHeading('Historical prediction performance',filters)}${context}
                <div class="performanceHelp"><small>80/20 historical evaluation · Retrospective results</small>${infoButton('evaluation','About the 80/20 historical evaluation')}</div>
                <div class="prediction-performance-summary">${htmlTable(labels.map(([label,key])=>label+' '+infoButton(key,'About '+label)),metrics,{currentRow:selectedRow,region:'Historical prediction performance metrics'})}</div>
                <p class="note">¹ Positive actual counts only.</p>
                <section class="prediction-performance-comparison"><h3>Predicted versus recorded · ${periods[month].horizon} ${periods[month].horizon===1?'month':'months'} ahead</h3>${comparison}</section>
                </article>`;
        }

        const clearSelects = () => {
            for (const select of workspace.querySelectorAll('select[data-field]')) select._hiSelect?.destroy();
        };
        function renderView(){
            clearSelects();
            if (usesMhoLayout) {
                const scope = view === 'Overview' || view === 'Performance' ? ps() : view === geography ? '' : ls();
                $('filters').innerHTML = scope + ds() + months();
            }
            $('nav').innerHTML=tabNames.map(t=>'<button data-tab="'+t+'" aria-current="'+(view===t)+'">'+t+'</button>').join('');
            const content = view === 'Overview' ? (usesMhoLayout ? mhoOverview() : overview()) : view === geography ? barangayAnalysis() : view === 'Performance' && usesMhoLayout
                ? performanceComparison() : scopedAnalysis();
            $('root').innerHTML = content;
            if (view === 'Overview') {
                if (detailsVisible || !usesMhoLayout) overviewDetails();
                updateStudyComparison();
                loadStudyComparison();
                const toggle = $('toggleModels');
                if (toggle) toggle.onclick = () => {
                    modelsOpen = !modelsOpen;
                    $('prediction-model-results').hidden = !modelsOpen;
                    toggle.setAttribute('aria-expanded', String(modelsOpen));
                    toggle.textContent = (modelsOpen ? 'Hide' : 'Show') + ' SARIMA and COM-Poisson results';
                    if (modelsOpen) drawPlots();
                };
                $('sort').onclick = () => { sort = !sort; renderView(); $('sort').focus(); };
            }
            if (view === 'Recommended Actions' && !usesMhoLayout) {
                const row = scopes(disease, analysisPlace())[0];
                $('analysisBody').append(recommendationContext(), recommendationList([row], month, false));
            }
            if (view === 'Recommended Actions' && usesMhoLayout) {
                const row = scopes(disease, analysisPlace())[0];
                $('analysisBody').append(
                    element('p', 'These preparedness checks apply WHO guidance to the selected prediction. Review confirmed barangay reports before changing services.', 'note'),
                    actionEvidence(row), recommendationList([row], month, false, true));
            }
            for (const select of workspace.querySelectorAll('select[data-field]')) {
                window.HealthIntelEncoding?.enhanceSelect(select);
            }
            drawPlots();
        }
        function openPredictionDialog(dialog, titleId, title, body, actions = [], trigger = document.activeElement) {
            const header = element('header', undefined, 'prediction-dialog-header');
            const heading = element('h2', title);
            heading.id = titleId;
            dialog.setAttribute('aria-labelledby', titleId);
            const closeHeader = element('button', '×', 'prediction-dialog-x');
            closeHeader.type = 'button';
            closeHeader.dataset.close = '';
            closeHeader.setAttribute('aria-label', 'Close ' + title);
            header.append(heading, closeHeader);
            body.classList.add('prediction-dialog-body');
            const footer = element('footer', undefined, 'prediction-dialog-footer');
            const closeFooter = element('button', 'Close', 'prediction-action');
            closeFooter.type = 'button';
            closeFooter.dataset.close = '';
            footer.append(...actions, closeFooter);
            dialog.replaceChildren(header, body, footer);
            dialog.addEventListener('close', () => {
                if (trigger?.isConnected && (document.activeElement === document.body || dialog.contains(document.activeElement))) {
                    trigger.focus({ preventScroll:true });
                }
            }, { once: true });
            dialog.showModal();
        }

        function inspect(d, p, i) {
            const row = scopes(d, p)[0];
            const estimate = row.estimates[i];
            const value = mean(d, p, i);
            const probability = p === all ? null : estimate.probability;
            const body = element('div');
            const monthsAhead = estimate.horizon === 1 ? '1 month ahead' : estimate.horizon + ' months ahead';
            body.append(element('p', d + ' · ' + p + ' · ' + monthLabel(estimate.target, 'long') + ' · ' + monthsAhead));
            if (estimate.target === data.missing) body.append(element('p', 'Actual report unavailable', 'note'));
            const summary = element('div', undefined, 'prediction-dialog-estimate');
            summary.append(element('strong', fmt(value), 'prediction-month-value'));
            if (value != null) summary.append(element('span', ' predicted cases'), element('small', 'SARIMA', 'prediction-model-label'), element('p', 'Unrounded expected count · ' + fixed(value)));
            body.append(summary);
            if (probability) {
                body.append(element('h3', 'COM-Poisson probabilities'), table(['Measure', 'Saved result'], [
                    ['Exactly ' + probability.count + ' cases', percentage(probability.exact)],
                    ['Within one case', percentage(probability.nearby)],
                    ['80% prediction interval', probability.range80.join('–') + ' cases'],
                    ['95% prediction interval', probability.range95.join('–') + ' cases']
                ]).wrap);
            } else {
                body.append(element('p', p === all ? 'COM-Poisson probabilities are available at barangay level.' : 'No saved COM-Poisson probabilities are available for this selection.'));
            }
            if (p !== all) {
                const metric = row.performance.find(item => item.horizon === estimate.horizon)?.metrics;
                if (metric) body.append(element('p', 'Historical MAE · ' + number(metric.MAE, 3) + ' cases', 'note'));
                body.append(seasonalTable(row.history, estimate.target, value, studyHistory));
                if (usesMhoLayout && view !== 'Recommended Actions') body.append(element('h3','Recommended actions'), recommendationList([row], i, false));
                if (!usesMhoLayout) body.append(disclosure('Recommended actions', recommendationList([row], i, false)));
            }
            const math = element('button', 'How was this calculated?', 'prediction-action');
            math.id = 'math';
            math.type = 'button';
            math.onclick = () => calculation(d, p, i);
            const use = element('button', 'Use in analysis', 'prediction-action prediction-primary');
            use.id = 'useSelection';
            use.type = 'button';
            use.onclick = () => {
                modelsOpen = true;
                overviewAll = false;
                disease = d;
                place = p;
                month = i;
                if (p !== all) local = p;
                $('drawer').close();
                view = 'Overview';
                renderView();
                $('nav').querySelector('[aria-current=true]').focus();
            };
            openPredictionDialog($('drawer'), 'prediction-drawer-title', 'Prediction details', body, [math, use]);
        }

        function calculation(d, p, i) {
            openPredictionDialog($('calc'), 'calc-title', 'SARIMA calculation', modelSteps(d, p, i));
        }
        workspace.addEventListener('click', event => {
            const button = event.target.closest('button');
            if (!button) return;
            const { info, tab, month: selectedMonth, d, p, i } = button.dataset;
            if (info === 'sarima') return openInfo(button, 'SARIMA calculation', modelSteps(disease, place, month, true));
            if (metricHelp[info]) {
                const [title, message] = metricHelp[info];
                return openInfo(button, title, element('p', message));
            }
            if (button.hasAttribute('data-close')) return button.closest('dialog').close();
            if (button.hasAttribute('data-month-details')) return openMonthSummary();
            if (button.dataset.studyPoint) return openStudyComparison(button);
            if (button.id === 'past-test-toggle') {
                showPast = !showPast; renderView(); $('past-test-toggle').focus({preventScroll:true}); return;
            }
            if (button.id === 'overview-model-toggle') {
                detailsVisible = !detailsVisible;
                renderView();
                $('overview-model-toggle').focus({ preventScroll:true });
                return;
            }
            if (button.dataset.barangayView) {
                barangayView = button.dataset.barangayView;
                renderView();
                workspace.querySelector('[data-barangay-view]')?.focus({ preventScroll:true });
                return;
            }
            if (tab) {
                view = tab;
                renderView();
                workspace.querySelector('[aria-current=true]')?.focus({ preventScroll: true });
            }
            if (selectedMonth !== undefined) {
                month = Number(selectedMonth);
                renderView();
                const selector = '[data-month="' + month + '"]';
                const card = workspace.querySelector(button.classList.contains('prediction-month-column') ? '.prediction-month-column'+selector : selector);
                card.focus({ preventScroll: true });
                if (button.classList.contains('prediction-month-card')) openMonthSummary();
            }
            if (d) {
                if (usesMhoLayout && view === 'Overview') {
                    overviewAll = false;
                    disease = d;
                    month = Number(i);
                    renderView();
                    const replacement = [...workspace.querySelectorAll('button[data-d]')].find(item => item.dataset.d === d && item.dataset.p === p && item.dataset.i === i && item.className === button.className);
                    replacement?.focus({preventScroll:true});
                }
                inspect(d, p, Number(i));
            }
        });
        workspace.addEventListener('change', event => {
            const { field } = event.target.dataset;
            const value = event.target.value;
            if (!field) return;
            switch (field) {
                case 'month': month = Number(value); break;
                case 'span': span = Number(value); break;
                case 'place': place = value; if (value !== all) local = value; break;
                case 'local': local = value; if (place !== all) place = value; break;
                case 'disease':
                    if (usesMhoLayout && (view === 'Overview' || view === 'Performance')) overviewAll = value === allDiseases;
                    if (value !== allDiseases) disease = value;
                    break;
            }
            if (view === 'Overview' && !modelsOpen && (field === 'place' || field === 'month')) {
                disease = ranking(place, month)[0];
            }
            renderView();
            const select = workspace.querySelector('[data-field=' + field + ']');
            (select?.parentElement.querySelector('.hi-select-trigger') || select)?.focus({ preventScroll: true });
        });
        forecastBody.replaceChildren(workspace);
        if (role === 'admin' && !isAdminAnalytics && data.status !== 'demonstration') forecastBody.append(compare(data));
        const resize = new ResizeObserver(entries => {
            const width = Math.floor(entries[0].contentRect.width);
            if (width === resize.width) return;
            resize.width = width;
            drawPlots();
        });
        resize.observe(workspace);
        disposeDrawer = () => {
            resize.disconnect();
            clearSelects();
            for (const dialog of workspace.querySelectorAll('dialog[open]')) dialog.close();
        };
        renderView();
        if (usesMhoLayout) readPredictionSelection = () => ({ view, place, local, disease, overviewAll, target: periods[month].target, span, sort, detailsVisible, showPast, barangayView });
    }

    function selectAdminSource(value, focus = false) {
        source.select.value = value;
        history.select.value = '';
        history.wrapper.hidden = true;
        source.select._hiSelect?.refresh();
        if (focus) focusSource();
        return load({ refresh: false });
    }

    function adminStatusPanel(title, description, primary, secondary, error = false) {
        lastPredictionResponse = null;
        disposeDrawer();
        disposeDrawer = () => {};
        const panel = element('section', undefined, 'forecast-admin-state');
        panel.dataset.state = error ? 'error' : 'empty';
        const actions = element('div', undefined, 'forecast-admin-actions');
        for (const [index, [label, action]] of [primary, secondary].filter(Boolean).entries()) {
            const button = element('button', label, 'forecast-action' + (index === 0 ? ' forecast-admin-primary' : ''));
            button.type = 'button';
            button.addEventListener('click', action);
            actions.append(button);
        }
        panel.append(element('h3', title), element('p', description), actions);
        forecastBody.replaceChildren(panel);
        meta.classList.add('forecast-admin-sr-status');
        meta.textContent = title;
    }

    function isHiddenDraft(id) {
        try { return window.localStorage.getItem('hi-hidden-prediction-draft:' + id) === '1'; }
        catch { return false; }
    }

    function showUnavailablePublication(selection, hasDrafts) {
        const draftView = selection === 'draft';
        const primary = !draftView && hasDrafts
            ? ['Open Training Results', () => window.HealthIntelAdminAnalytics.openTab('results')]
            : ['Go to Model Training', () => window.HealthIntelAdminAnalytics.openTab('training')];
        adminStatusPanel(
            draftView ? 'No visible saved drafts' : 'No predictions published yet',
            draftView ? 'Completed training runs appear here. To restore a draft, open Archived drafts in Training Results.' :
                hasDrafts ? 'Saved drafts are available in the source menu. To release an eligible run trained on confirmed reports, review it in Training Results.' :
                    'Confirm the barangay reports, train a forecast in Model Training, then review and publish it from Training Results.',
            primary,
            ['View predictive preview', () => selectAdminSource('demo', true)]
        );
    }

    async function load({ refresh = true } = {}) {
        const token = ++sequence;
        const selection = isAdminAnalytics ? 'published' : role === 'admin' ? source.select.value : 'auto';
        let hasDrafts = false;
        const keepView = refresh && usesMhoLayout && lastPredictionResponse !== null;
        if (!keepView) {
            lastPredictionResponse = null;
            meta.classList.remove('forecast-admin-sr-status');
            meta.textContent = usesMhoLayout ? 'Loading predictions…' : 'Loading forecasts…';
            disposeDrawer();
            disposeDrawer = () => {};
            forecastBody.replaceChildren();
        }
        host.setAttribute('aria-busy', 'true');
        try {
            const query = new URLSearchParams({ source: selection === 'draft' ? 'published' : selection });
            if (role === 'admin' && !isAdminAnalytics && selection === 'demo') history.wrapper.hidden = true;
            if (role === 'admin' && !isAdminAnalytics && selection !== 'demo') {
                const previous = history.select.value;
                const { versions, active } = await request('/versions');
                if (token !== sequence) return;
                if (!Array.isArray(versions) || (active !== null && typeof active !== 'string')) throw Error('Invalid prediction versions.');
                const drafts = versions.filter(version => version.status === 'ready' && !isHiddenDraft(version.id));
                hasDrafts = drafts.length > 0;
                const choices = selection === 'draft' ? drafts : versions.filter(version => version.status === 'published' && version.id !== active);
                const options = choices.map(version => {
                    const first = version.prediction_start;
                    const period = first ? monthLabel(first) + ' – ' + monthLabel(shiftMonth(first, 2)) : monthLabel(version.cutoff) + ' cutoff';
                    return new Option(period + ' · ' + version.id.slice(0, 8), version.id);
                });
                if (selection === 'published') options.unshift(new Option(active ? 'Current publication' : 'No current publication', ''));
                history.select.replaceChildren(...options);
                history.select.value = choices.some(version => version.id === previous) ? previous : selection === 'draft' ? choices[0]?.id || '' : '';
                history.wrapper.hidden = options.length < 2;
                history.select._hiSelect?.refresh();
                if (history.select.value) query.set('version', history.select.value);
                else if (!active || selection === 'draft') {
                    showUnavailablePublication(selection, hasDrafts);
                    return;
                }
            }
            let data;
            let usingStudyFallback = false;
            try {
                data = await request('/overview?' + query);
            } catch (error) {
                if (isAdminAnalytics && error.code === 'OPERATIONAL_PREDICTIONS_UNPUBLISHED') {
                    if (token !== sequence) return;
                    data = await request('/overview?source=demo');
                    usingStudyFallback = true;
                } else {
                    // Keep the open view if a background request fails temporarily.
                    if (keepView && error.code !== 'OPERATIONAL_PREDICTIONS_UNPUBLISHED' &&
                        (!error.status || error.status >= 500)) return;
                    throw error;
                }
            }
            if (!data) return;
            if (token !== sequence) return;
            const response = usesMhoLayout ? JSON.stringify({ data, usingStudyFallback }) : null;
            if (keepView && response === lastPredictionResponse) return;
            const isDemo = data.status === 'demonstration';
            const months = data.rows.flatMap(row => row.history.map(observation => observation.month)).sort();
            const coverageStart = months[0], coverageEnd = months.at(-1);
            const formatMonth = period => monthLabel(period, 'long');
            const entry = (label, value) => {
                const item = element('span', undefined, 'forecast-meta-entry');
                item.append(element('small', label), element('strong', value));
                return item;
            };
            const sourceLabel = isDemo ? 'Predictive preview' :
                data.status === 'draft' ? 'Draft · ' + data.source : 'Published operational predictions';
            const status = element('div', undefined, 'forecast-meta-status');
            status.dataset.predictionStatus = data.status;
            const items = [
                entry('Prediction period', formatMonth(data.targets[0].target) + ' – ' + formatMonth(data.targets.at(-1).target)),
                entry('Historical coverage', formatMonth(coverageStart) + ' – ' + formatMonth(coverageEnd))
            ];
            let modelInfo;
            if (usesMhoLayout) {
                modelInfo = element('button', 'i', 'prediction-model-info');
                modelInfo.type = 'button';
                modelInfo.setAttribute('aria-label', 'About SARIMA and COM-Poisson');
                modelInfo.setAttribute('aria-haspopup', 'dialog');
                items.push(modelInfo);
                if (role === 'admin' && !isDemo) {
                    status.append(element('strong', sourceLabel, 'forecast-source-badge'));
                    items.unshift(status);
                }
            } else {
                status.append(element('strong', sourceLabel, 'forecast-source-badge'),
                    element('strong', 'SARIMA + COM-Poisson', 'forecast-model-label'));
                const historicalDataset = 'Historical study dataset (includes simulated counts)';
                items.unshift(status);
                items.push(entry('Data source', isDemo ? historicalDataset :
                    data.source === 'dataset-backed preview' ? historicalDataset + ' and confirmed monthly reports' :
                    data.source === 'study dataset preview' ? historicalDataset :
                    data.source === 'uploaded preview' ? 'Uploaded dataset' : 'MHO case records from confirmed monthly reports'));
            }
            if (usingStudyFallback) items.push(element('p', 'No operational predictions have been published yet. Showing the study preview.', 'forecast-report-note'));
            if (selection === 'draft') {
                const note = data.source === 'operational' ? 'To publish the full three-month window, review this run in Training Results. Choosing a prediction month only changes the view.' : 'This draft is a preview. To publish a new three-month window, train on confirmed barangay reports and review the run in Training Results.';
                items.push(element('p', note, 'forecast-report-note'));
            }
            if (data.cutoff !== coverageEnd) items.push(entry('Last observed', formatMonth(data.cutoff)));
            if (data.missing && (role === 'admin' || !usesMhoLayout)) items.push(element('p', formatMonth(data.missing) + ' actual report unavailable in this predictive preview. Predictions use available historical patterns.', 'forecast-report-note'));
            if (data.next_update) {
                const { reporting_month, status } = data.next_update;
                const period = formatMonth(reporting_month);
                const statusText = status === 'awaiting_confirmation' ? 'Awaiting confirmed reports for ' + period + '.' :
                    status === 'awaiting_publication' ? period + ' reports are confirmed for the next update.' :
                        'The next update uses ' + period + ' reports.';
                const note = element('p', statusText + ' Showing the last published version.', 'forecast-report-note');
                if (role === 'admin' && selection === 'published' && !history.select.value && status !== 'pending') {
                    const confirm = status === 'awaiting_confirmation';
                    const action = element('button', confirm ? 'Review barangay reports' : 'Prepare next update', 'forecast-drawer-button');
                    action.type = 'button';
                    action.addEventListener('click', () => {
                        if (confirm) window.HealthIntelAdminAnalytics?.openTab('reports', reporting_month);
                        else window.HealthIntelAdminAnalytics?.prepareUpdate(reporting_month);
                    });
                    note.append(' ', action);
                }
                items.push(note);
            }
            if (data.expired) items.push(element('p', 'The prediction window has passed. This issued version remains available for review.', 'forecast-report-note'));
            meta.replaceChildren(...items);

            if (keepView) disposeDrawer();
            render(data, modelInfo);
            lastPredictionResponse = response;
            displayedPublication = data.status === 'published' ? data.model_version : null;
            displayedCalendarMonth = data.calendar_month ?? null;
        } catch (error) {
            if (token !== sequence) return;
            if (keepView) {
                lastPredictionResponse = null;
                disposeDrawer();
                forecastBody.replaceChildren();
            }
            if (isAdminAnalytics) {
                adminStatusPanel('Couldn’t load predictions', 'Try again to refresh this view.', ['Retry', () => load()], null, true);
            } else if (error.code === 'OPERATIONAL_PREDICTIONS_UNPUBLISHED') {
                if (role === 'admin') showUnavailablePublication(selection, hasDrafts);
                else meta.textContent = 'No operational predictions are published yet.';
            } else if (role === 'admin') {
                adminStatusPanel('Couldn’t load predictions', 'Try again to refresh this view.', ['Retry', () => {
                    focusSource();
                    void load();
                }], null, true);
            } else {
                meta.textContent = error.message;
            }
        } finally {
            if (token === sequence) host.removeAttribute('aria-busy');
        }
    }



    async function checkActivePublication() {
        if (!visible || document.hidden || checkingPublication || host.hasAttribute('aria-busy')) return;
        checkingPublication = true;
        try {
            const status = await request(isAdminAnalytics ? '/versions' : '/publication');
            const active = isAdminAnalytics ? status.active : status.publication?.run_id ?? null;
            const monthChanged = active && status.calendar_month && status.calendar_month !== displayedCalendarMonth;
            if (visible && !host.hasAttribute('aria-busy') && (active !== displayedPublication || monthChanged)) await load();
        } catch {
            // Leave the current result visible and retry on the next check.
        } finally {
            checkingPublication = false;
        }
    }

    function onVisible() {
        const next = !!host.getClientRects().length;
        if (next === visible) return;
        visible = next;
        if (visible) {
            void load();
        } else if (role === 'admin') {
            // Only the active Admin panel should own the shared chart and dialog IDs.
            sequence++;
            lastPredictionResponse = null;
            disposeDrawer();
            disposeDrawer = () => {};
            forecastBody.replaceChildren();
            host.removeAttribute('aria-busy');
        }
    }
    const panel = host.closest('[role="tabpanel"], .view-section');
    const view = host.closest('.view-section');
    const observer = new MutationObserver(onVisible);
    observer.observe(panel, { attributes: true, attributeFilter: ['class', 'hidden'] });
    if (view !== panel) observer.observe(view, { attributes: true, attributeFilter: ['class', 'hidden'] });
    if (isAdminAnalytics) {
        window.addEventListener?.('healthintel:predictions-published', () => {
            if (visible) void load({ refresh: false });
        });
    }
    if (usesMhoLayout) {
        window.addEventListener?.('focus', () => {
            if (visible && !host.hasAttribute('aria-busy')) void load();
        });
    }
    if (isAdminAnalytics || role === 'mho') window.setInterval?.(checkActivePublication, 30000);
    onVisible();
});
