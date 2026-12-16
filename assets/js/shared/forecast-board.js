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

    function recommendationList(rows, month, groupByBarangay) {
        const sections = element('div', undefined, 'forecast-detail');
        sections.append(element('p', 'Planning suggestions for MHO review. Use confirmed reports and local service needs when deciding what to do.', 'forecast-info'));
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
                card.append(element('h4', item.title), element('p', scope, 'forecast-info'),
                    element('p', item.action), element('p', item.reason + observed, 'forecast-info'),
                    element('p', 'Suggested lead · ' + item.owner, 'forecast-info'), source);
                list.append(card);
            }
            sections.append(groupByBarangay ? disclosure(row.barangay + ' · ' + actions.length + (actions.length === 1 ? ' action' : ' actions'), list) : list);
        }
        return sections;
    }

    function validationResults(target) {
        const box = element('div', undefined, 'pv-result');
        const waiting = {
            month_open: ['Reporting month still open', 'Results will be available after month-end and confirmation of all seven barangay reports.'],
            awaiting_confirmation: ['Awaiting confirmed reports', 'All seven barangays need complete, confirmed counts. Missing reports are never counted as zero.'],
            no_prior_issue: ['No eligible issue date', 'The forecast needs a verified publication date before the end of this month.'],
            unavailable: ['No saved forecast', 'This version has no estimate for this month.']
        };
        if (waiting[target.status]) {
            const [heading, note] = waiting[target.status];
            box.append(element('h3', heading), element('p', note));
            return box;
        }
        const early = target.status === 'issued_before_target';
        box.append(element('p', early ? 'Issued before the month · Prospective comparison' :
            'Issued during the month · Partial advance notice only. Exclude these results from full-month validation.', early ? 'pv-ok' : 'pv-late'));
        const rows = target.rows.filter(r => Number.isFinite(r.absolute_error));
        const n = rows.length;
        if (!n) {
            box.append(element('p', 'No saved estimates to score.'));
            return box;
        }
        const mean = fn => rows.reduce((sum,r) => sum + fn(r), 0) / n;
        const mae = mean(r => r.absolute_error);
        const bias = mean(r => r.prediction - r.actual);
        const hits = rows.filter(r => r.within_tolerance).length;
        const grid = element('dl', undefined, 'pv-grid');
        for (const [key,value] of [['Scored pairs', n+' / '+target.rows.length],['MAE',number(mae,3)],
            ['RMSE',number(Math.sqrt(mean(r => r.absolute_error ** 2)),3)],['Mean bias',number(bias,3)],['Within tolerance',percentage(hits/n)]]) {
            const item = element('div');
            item.append(element('dt', key), element('dd', value));
            grid.append(item);
        }
        const note = element('div', undefined, 'pv-note');
        const direction = Math.abs(bias)<0.0005 ? 'The mean signed error rounded to zero.' :
            'On average, estimates were '+number(Math.abs(bias),3)+' cases '+(bias>0?'above':'below')+' confirmed counts.';
        note.append(element('h3','Findings'),element('p',direction+' '+hits+' of '+n+' disease and barangay pairs fell within the larger of one case or 20% of the confirmed count.'));
        box.append(grid,note);
        const b = target.matched_errors;
        if (b) {
            box.append(element('h3','Forecast comparison'),element('p','Lower errors are better. All three methods use the same '+b.count+' matched pairs.'),
                table(['Method','MAE (cases)','RMSE (cases)'],[['SARIMA',b.forecast],['Last observed · '+monthLabel(b.cutoff),b.last],['Same month last year · '+monthLabel(b.prior),b.seasonal]]
                    .map(([name,m]) => [name,number(m.MAE,3),number(m.RMSE,3)]),{scroll:'Matched benchmark errors'}).wrap);
            const delta = b.forecast.MAE - Math.min(b.last.MAE,b.seasonal.MAE);
            box.append(element('p', Math.abs(delta)<0.0005 ? 'SARIMA matched the better baseline within 0.001 cases of mean absolute error.' :
                'SARIMA’s average absolute error was '+number(Math.abs(delta),3)+' cases '+(delta>0?'higher':'lower')+' than the better baseline for this month.'));
        } else box.append(element('p','No common set of saved forecasts and both historical benchmarks is available.'));
        const p = target.probability_scores;
        box.append(element('h3','COM-Poisson interval coverage'),element('p',p?.count ?
            'Across '+p.count+' matched pairs, '+percentage(p.coverage80)+' of confirmed counts fell inside the 80% interval and '+percentage(p.coverage95)+' inside the 95% interval. One month alone cannot establish calibration.' :
            'No verified published intervals are available for this month.'));
        box.append(disclosure('Disease and barangay results',table(['Disease','Barangay','Issued estimate','Actual','Absolute error','Within tolerance'],
            target.rows.map(r => [r.disease,r.barangay,number(r.prediction,4),number(r.actual),number(r.absolute_error,4),r.within_tolerance==null?'Unavailable':r.within_tolerance?'Yes':'No']),
            {scroll:'Issued forecasts and confirmed counts'}).wrap),
            disclosure('How to read the scores', element('p','Errors use unrounded forecasts in cases. MAE averages absolute errors. RMSE gives larger errors more weight. Mean bias averages forecast minus actual. Missing estimates are excluded. Confirmed zeros count.')));
        return box;
    }

    function compare(overview) {
        const section = element('section', undefined, 'forecast-panel pv-panel');
        const bar = element('div',undefined,'pv-bar');
        const refresh = element('button','Refresh','forecast-action');
        refresh.type='button';
        const issue = element('div');
        const result = element('div');
        result.setAttribute('aria-live','polite');
        bar.append(element('h2','Prediction validation'),refresh);
        section.append(bar,issue,result);
        let seq=0;
        async function score(id) {
            const token=++seq;
            result.textContent='Checking confirmed reports…';
            try {
                const data=await request('/compare/'+encodeURIComponent(id));
                if(token!==seq)return;
                const months=element('div',undefined,'pv-months');
                const detail=element('div');
                result.replaceChildren(element('p','First issued '+issueLabel(data.issued)+' PHT · Dataset '+data.dataset_version.slice(0,12)),months,detail);
                const choose=index=>{
                    Array.from(months.children).forEach((button,j)=>button.setAttribute('aria-pressed',String(j===index)));
                    detail.replaceChildren(validationResults(data.targets[index]));
                };
                data.targets.forEach((t,j)=>{
                    const button=element('button',monthLabel(t.target)+' · H'+t.horizon);
                    button.type='button';
                    button.onclick=()=>choose(j);
                    months.append(button);
                });
                if(data.targets.length)choose(Math.max(0,data.targets.findIndex(t=>t.status==='issued_before_target')));
                else detail.textContent='No saved forecast months available.';
            } catch(error){if(token===seq)result.textContent=error.message;}
        }
        async function update() {
            if(overview)return score(overview.model_version);
            const token=++seq;
            const previous=issue.querySelector('select')?.value;
            issue.replaceChildren();
            result.textContent='Checking issued forecasts…';
            try {
                const list=await request((role==='mho'?'/publication':'/versions')+'?history=issued');
                if(token!==seq)return;
                if(!list.versions.length){
                    result.replaceChildren(element('h3','No operational forecasts published yet'),
                        element('p','Study previews and drafts are excluded. After Admin publishes a forecast, this tab compares each month with confirmed reports from all seven barangays.'));
                    return;
                }
                const picker=control('Issued version',list.versions.map(v=>[v.id,issueLabel(v.issued)+' PHT · '+v.id.slice(0,8)+(v.id===list.active?' · Current':'')]),score);
                picker.select.value=[previous,list.active,list.versions[0].id].find(id=>list.versions.some(v=>v.id===id));
                issue.append(picker.wrapper);
                await score(picker.select.value);
            }catch(error){if(token===seq)result.textContent=error.message;}
        }
        refresh.onclick=update;
        void update();
        return section;
    }

    const nav = host.querySelector?.('[data-validation-nav]');
    let validationOpen=false;
    function setValidation(open) {
        validationOpen=open;
        forecastBody.hidden=open;
        toolbar.hidden=open;
        Array.from(nav.children).forEach((button,i)=>button.setAttribute('aria-pressed',String(i===Number(open))));
        validationSlot.replaceChildren(...(open?[compare()]:[]));
        validationSlot.hidden=!open;
        if(!open) window.dispatchEvent(new Event('resize'));
    }
    const validationSlot = element('div',undefined,'pv-slot');
    if(nav && usesMhoLayout) {
        validationSlot.hidden=true;
        host.append(validationSlot);
        nav.children[0].onclick=()=>setValidation(false);
        nav.children[1].onclick=()=>setValidation(true);
    }

    // Calendar context belongs to the plot only. Never extend the saved test set for scoring.
    function comparisonCalendar(tests, parts, expected) {
        if (!tests.length) return [];
        const saved = new Map(tests.map(row => [row.target, row]));
        const history = parts.map(part => new Map(part.history.map(row => [row.month, row.cases])));
        function total(month) {
            const counts = history.map(series => series.get(month));
            return expected && counts.length === expected && counts.every(Number.isFinite)
                ? counts.reduce((sum, count) => sum + count, 0) : null;
        }
        const calendar = [];
        const end = tests[tests.length - 1].target;
        for (let target = tests[0].target.slice(0, 4) + '-01'; target <= end; target = shiftMonth(target, 1)) {
            calendar.push(saved.get(target) || {
                target, actual: total(target), seasonal: total(shiftMonth(target, -12)), prediction: null
            });
        }
        return calendar;
    }

    function seriesChart(container, dates, series, { split = dates.length, selected = -1, missingIndex = -1, intervals = [], intervalLevel = 80, formatCount = value => number(value, 4), annotate = false, pairedTests = false, matchedMonths = null, onSelect } = {}) {
        const width = Math.max(235, Math.floor(container.clientWidth));
        const height = annotate
            ? Math.min(460, Math.max(300, Math.round(width * .43)))
            : container.classList.contains('prediction-performance-chart') ? 222 : Math.min(390, Math.max(268, Math.round(width * .31)));
        const left = 33, right = width - 22, top = annotate ? 35 : 20, bottom = height - 40;
        const max = Math.max(4, ...series.flatMap(line => line.values).filter(Number.isFinite), ...intervals.flatMap(value => value || []));
        let lower = 0, step = Math.ceil(max / 4);
        if (matchedMonths) {
            const finite = series.flatMap(line => line.values).filter(Number.isFinite);
            if (finite.length) {
                const min = Math.min(...finite), peak = Math.max(...finite);
                const pad = Math.max(0.5, (peak - min) * .1);
                const floor = Math.max(0, min - pad);
                const unit = peak - floor >= 30 ? 5 : 1;
                lower = Math.floor(floor / unit) * unit;
                step = Math.max(unit, Math.ceil((peak + pad - lower) / (4 * unit)) * unit);
            }
        }
        const x = index => left + index * (right - left) / Math.max(1, dates.length - 1);
        const y = value => bottom - (value - lower) / (step * 4) * (bottom - top);
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
        svg.setAttribute('aria-label', container.getAttribute('aria-label'));
        svg.setAttribute('role', 'group');
        const readout = element('p', undefined, matchedMonths ? 'comparison-values' : 'prediction-readout sr-only');
        readout.setAttribute('aria-live', 'polite');
        const tip = element('div', undefined, 'prediction-point-tip');
        tip.hidden = true;
        tip.setAttribute('aria-hidden', 'true');
        let pinned = null;
        function showPoint(dot, heading, values) {
            if (matchedMonths) {
                readout.replaceChildren(element('strong', heading), ...values.map(value => element('span', value)));
                return;
            }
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
            const tick = y(lower + i * step);
            mark('line', { x1: left, x2: right, y1: tick, y2: tick, class: 'prediction-gridline' });
            mark('text', { x: left - 7, y: tick + 4, 'text-anchor': 'end' }, String(lower + i * step));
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
        if (pairedTests) dates.forEach((_, index) => {
            if (series.every(line => Number.isFinite(line.values[index]))) return;
            mark('text', {x:x(index), y:bottom-6, class:'prediction-unscored-mark', 'text-anchor':'middle', 'aria-hidden':'true'}, '×');
        });
        if (!pairedTests) {
            for (const line of series) {
                const path = line.values.map((value, index) => Number.isFinite(value)
                    ? (Number.isFinite(line.values[index - 1]) ? 'L' : 'M') + x(index) + ' ' + y(value) : '').join(' ');
                mark('path', { d: path, class: 'prediction-series ' + line.className });
            }
        }
        for (const line of series) {
            const offset = pairedTests ? (line.className === 'predicted' ? 4 : -4) : 0;
            line.values.forEach((value, index) => {
                if (!Number.isFinite(value) || index === line.bridge) return;
                const heading = monthLabel(dates[index], 'long');
                const values = matchedMonths ? series.map(other => {
                    const name = other.className === 'seasonal' ? monthLabel(shiftMonth(dates[index], -12))
                        : other.className === 'predicted' ? 'SARIMA' : other.label;
                    const count = other.values[index];
                    return name + ' · ' + (Number.isFinite(count) ? formatCount(count) + ' ' + cases(count) : 'Unavailable');
                }) : series.filter(other => index !== other.bridge && Number.isFinite(other.values[index]))
                    .map(other => other.label +
                        ' · ' + formatCount(other.values[index]) + ' cases');
                if (matchedMonths && !matchedMonths[index]) values.push('Outside scoring');
                if (index === missingIndex) values.push('Actual report unavailable');
                const interval = intervals[index - split];
                if (line.className === 'predicted' && interval?.every(Number.isFinite)) {
                    values.push('COM-Poisson ' + intervalLevel + '% interval · ' + interval.join('–') + ' cases');
                }
                const selectable = !!onSelect && line.className === 'predicted' && index >= split;
                const studyPrediction = line.className === 'predicted';
                const cx = x(index) + offset, cy = y(value);
                const dot = mark('circle', {cx,cy,r:index === selected ? 6 : 4, class:'prediction-dot '+line.className, tabindex:0, role:'button',
                    'aria-label':[heading,...values].join(' · '),'data-point-index':index});
                if (annotate && studyPrediction && spacing >= 40) {
                    const labelBelow = cy < top+13;
                    mark('text',{x:cx,y:cy+(labelBelow ? 17 : -10),'text-anchor':'middle',class:'prediction-value-label '+line.className,
                        'aria-hidden':'true'},number(Math.round(value)));
                }
                const show = () => showPoint(dot, heading, values);
                if (matchedMonths && !readout.childElementCount) show();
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
        if (matchedMonths && dates.length) {
            const stride = Math.max(1, Math.ceil(34 / spacing));
            dates.forEach((date, i) => {
                if (i !== last && (i % stride || last - i < stride)) return;
                mark('text', {x:x(i), y:bottom+20, 'text-anchor':'middle'}, monthLabel(date).split(' ')[0]);
            });
            mark('text', {x:left,y:12}, 'Cases');
            mark('text', {x:right,y:12,'text-anchor':'end'}, [...new Set(dates.map(d => d.slice(0,4)))].join('–'));
        }
        let next = Infinity;
        for (let i = matchedMonths ? -1 : last; i >= 0; i--) {
            if (next - x(i) < (i === last - 1 ? 75 : 58)) continue;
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
        const startsInDecemberStudy = usesMhoLayout && data.status === 'demonstration' &&
            data.cutoff === '2026-11' && data.targets[0]?.target === '2026-12';
        const periods = previous ? [previous, ...data.targets] : data.targets;
        const studyHistory = data.status === 'demonstration' || ['dataset-backed preview', 'study dataset preview'].includes(data.source);
        const rows = previous ? data.rows.map(row => ({ ...row, estimates: [row.previous_estimate, ...row.estimates] })) : data.rows;
        const places = [...new Set(rows.map(row => row.barangay))];
        const diseases = [...new Set(rows.map(row => row.disease))];
        const all = '7 barangays';
        const allDiseases = 'All forecast diseases';
        const extras = [...new Set(Object.values(data.planningBands || {}).flatMap(Object.keys))]
            .filter(name=>!diseases.includes(name) && name!==allDiseases);
        let catalogSelection = '';
        let statusRequest;
        function catalogPanel(name){
            const article=element('article',undefined,'catalog-progress');
            const target=periods[month].target;
            const rule=data.planningBands?.[target]?.[name];
            article.append(element('h2',name),element('strong','No prediction in this version'),
                element('p',view===performanceTab?'No saved test results are available for this disease.':
                    view===geography?'No barangay estimates are available for this disease.':
                    'This disease is excluded from forecast totals until a version includes it.'));
            const box=element('section',undefined,'catalog-check');
            article.append(box);
            function check(){
                box.replaceChildren(element('strong','Checking confirmed monthly reports…'));
                statusRequest ||= request('/catalog-status').catch(error=>{statusRequest=null;throw error;});
                statusRequest.then(result=>{
                    const entry=result.extra.find(row=>row.name===name);
                    if(!entry)throw Error();
                    const meter=element('progress');
                    meter.max=45;meter.value=entry.covered;
                    meter.setAttribute('aria-label','Complete months across all seven barangays');
                    box.replaceChildren(element('strong',entry.covered+' of 45 months complete · All seven barangays'),meter,
                        element('small',monthLabel(result.start)+' – '+monthLabel(result.cutoff)+' · '+entry.observed+' months with recorded cases'),
                        element('p',entry.eligible?'Eligible for this period. Check Training Results for a run including this disease.':
                            entry.covered<45?'Insufficient confirmed history. Review incomplete reports or enter verified historical counts.':
                            'At least one month with recorded cases is required for training.'));
                    box.append(element('small','Admin can check a different reporting period in Prediction Management. A published version is required for live predictions.'));
                }).catch(()=>{
                    const retry=element('button','Retry check','prediction-action');
                    retry.type='button';retry.onclick=check;
                    box.replaceChildren(element('p','History status unavailable. Check eligibility in Prediction Management.'),retry);
                });
            }
            check();
            if(view==='Recommended Actions'){
                article.append(element('h3','Action plans · '+monthLabel(target)),element('p','Reference only. No volume level has been assigned.'));
                if(!rule)article.append(element('p','No monthly thresholds are effective for this month.'));
                else{
                    const grid=element('div',undefined,'catalog-levels');
                    for(const [level,range] of [['Low','0–'+(rule.moderate-1)],['Moderate',rule.moderate+'–'+(rule.high-1)],['High',rule.high+'+']]){
                        const block=element('section');
                        block.append(element('strong',level+' · '+range+' cases'),element('p',rule.actions?.[level] ||
                            window.HealthIntelActionGuidance?.tasksForBand(name,level)?.join(' ') || 'No action saved for this level.'));
                        grid.append(block);
                    }
                    article.append(grid,element('small','Effective '+monthLabel(rule.effective)+' · '+rule.source));
                }
            }
            return article;
        }
        const geography = data.barangay ? 'My Barangay' : 'Barangay Analysis';
        const selection = usesMhoLayout ? readPredictionSelection() : {};
        const performanceTab = usesMhoLayout ? 'Performance & Baselines' : 'Performance';
        const tabNames = ['Overview', geography, performanceTab, 'Recommended Actions'];
        let place = places.includes(selection.place) ? selection.place : data.barangay || all;
        let modelsOpen = usesMhoLayout;
        let detailsVisible = selection.detailsVisible ?? false;
        const selectedMonth = periods.findIndex(period => period.target === selection.target);
        const nextMonth = shiftMonth(new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7), 1);
        const upcoming = periods.findIndex(period => period.target === nextMonth && !period.outside);
        let month = selectedMonth >= 0 ? selectedMonth : !startsInDecemberStudy && upcoming >= 0 ? upcoming : Number(!!previous);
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
        let actionDisease = diseases.includes(selection.actionDisease) ? selection.actionDisease : allDiseases;
        const performanceHorizons = [...new Set(periods.map(period => period.horizon))].sort((a, b) => a - b);
        let evaluationHorizon = performanceHorizons.includes(selection.evaluationHorizon) ? selection.evaluationHorizon : null;
        const overviewDisease = () => overviewAll ? allDiseases : disease;
        let local = places.includes(selection.local) ? selection.local : places[0];
        const analysisPlace = () => place === all ? local : place;
        const fmt=v=>v==null?'Unavailable':String(Math.round(v));
        const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
        function select(label,vals,v,field){return '<label class="prediction-field"><span>'+label+'</span><select id="prediction-field-'+field+'" aria-label="'+label+'" data-field="'+field+'">'+vals.map(([k,t])=>'<option value="'+esc(k)+'" '+(String(k)===String(v)?'selected':'')+'>'+esc(t)+'</option>').join('')+'</select></label>'}
        const options=a=>a.map(v=>[v,v]);
        const months=()=>select('Prediction month',periods.map((t,i)=>[i,monthLabel(t.target)+(t.previous?' · Previous prediction':'')]),month,'month');
        const diseaseOptions=()=>[...options([allDiseases,...diseases]),...extras.map(name=>[name,name+' · No prediction'])];
        const ds=()=>view === 'Recommended Actions' && usesMhoLayout
            ? select('Disease', diseaseOptions(), catalogSelection || actionDisease, 'actionDisease')
            : usesMhoLayout
            ? select('Disease', diseaseOptions(), catalogSelection || overviewDisease(), 'disease')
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
            if(catalogSelection)return;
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
                if (split && !startsInDecemberStudy && Number.isFinite(prediction[split])) prediction[split-1] = values.at(-1);
                const lines = [
                    {label:usesMhoLayout && studyHistory ? 'Study history' : 'Recorded', values, className:'recorded'},
                    {label:'SARIMA prediction', values:prediction, className:'predicted', bridge:split-1}
                ];
                seriesChart(plot, dates, lines, {
                    split, selected: split + month, missingIndex: dates.indexOf(data.missing),
                    annotate:usesMhoLayout,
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
                const horizon = evaluationHorizon ?? periods[month].horizon;
                const results = usesMhoLayout ? comparisonCalendar(scopedBenchmarkRows(overviewDisease(), place, horizon),
                    scopes(overviewDisease(), place), scopeSize(overviewDisease(), place))
                    : scopes(disease, analysisPlace())[0]?.performance.find(item => item.horizon === horizon)?.rows || [];
                if (!results.length) return;
                const values = key => results.map(row => Number.isFinite(row[key]) ? row[key] : null);
                seriesChart(performancePlot, results.map(item => item.target), [
                    { label: usesMhoLayout && studyHistory ? 'Study count' : 'Recorded count', values: values('actual'), className: 'recorded' },
                    { label: 'SARIMA test prediction', values: values('prediction'), className: 'predicted' },
                    ...(usesMhoLayout ? [{ label: 'Same month last year', values: values('seasonal'), className: 'seasonal' }] : [])
                ], {matchedMonths: usesMhoLayout ? results.map(isMatched) : null, formatCount: value => number(value, usesMhoLayout ? 2 : 4)});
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
                element('p', 'Each bar shows the chance of an exact count. Teal marks counts within one case of the SARIMA estimate.', 'note'));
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
            const municipal = place === all;
            const barangay = analysisPlace();
            const row = overviewAll ? null : scopes(disease, barangay)[0];
            const probability = row?.estimates[month]?.probability;
            const target = monthLabel(periods[month].target, 'long');
            const value = mean(overviewDisease(), place, month);
            const metric = (label, value) => '<div><dt>' + label + '</dt><dd>' + value + '</dd></div>';
            $('detailsBox').innerHTML = `
                <h2>Model details</h2>
                <p class="prediction-section-context">${target} · ${esc(place)}<br>${esc(overviewDisease())}</p>
                <section class="model-side-estimate">
                    <div class="model-side-heading"><h3>SARIMA estimate</h3>${row ? infoButton('sarima', 'About this SARIMA prediction') : ''}</div>
                    <p class="model-side-total"><strong>${fmt(value)}</strong>${value == null ? '' : ' <span>' + cases(Math.round(value)) + '</span>'}</p>
                    <p class="model-side-unrounded">Unrounded estimate <strong>${fixed(value)}</strong></p>
                    ${row ? '<button id="explain" type="button" class="prediction-action">How was this calculated?</button>' : ''}
                </section>
                <section class="model-side-probabilities">
                    <div class="model-side-heading"><h3>COM-Poisson probabilities</h3>${row ? infoButton('poisson', 'About COM-Poisson probabilities') : ''}</div>
                    ${row && municipal ? ls() : ''}
                    ${!row ? '<p class="note">Select one disease and one barangay to see probabilities and prediction ranges.</p>' : ''}
                    ${row && !probability ? '<p class="note">No COM-Poisson probabilities were saved for this selection.</p>' : ''}
                    ${probability ? `<dl class="model-side-chances">
                        ${metric('Exactly ' + probability.count + ' ' + cases(probability.count), percentage(probability.exact))}
                        ${metric(Math.max(0, probability.count - 1) + '–' + (probability.count + 1) + ' cases', percentage(probability.nearby))}
                    </dl><dl class="model-side-ranges">
                        ${metric('80% prediction interval', probability.range80.join('–') + ' cases')}
                        ${metric('95% prediction interval', probability.range95.join('–') + ' cases')}
                    </dl>` : ''}
                    <div id="distributionBox"></div>
                </section>`;
            if (!row) return;
            const comparison = estimate => {
                const prob = estimate.probability;
                return [monthLabel(estimate.target), prob ? 'Exactly ' + prob.count + ' · ' + percentage(prob.exact) : 'Unavailable',
                    prob ? Math.max(0, prob.count - 1) + '–' + (prob.count + 1) + ' · ' + percentage(prob.nearby) : 'Unavailable',
                    prob ? prob.range80.join('–') : 'Unavailable', prob ? prob.range95.join('–') : 'Unavailable'];
            };
            const windowRows = row.estimates.filter(item => data.targets.some(target => target.target === item.target));
            const probabilities = table(['Month', 'Case count · chance', 'Nearby counts · chance', '80% interval', '95% interval'], windowRows.map(comparison), {scroll: 'Monthly COM-Poisson probabilities'}).wrap;
            if (usesMhoLayout) {
                const distributionBox = $('distributionBox');
                if (probability) {
                    const panel = distribution(probability);
                    panel.id = 'model-probability-distribution';
                    panel.hidden = true;
                    const chartButton = element('button', 'View probability chart', 'prediction-action');
                    chartButton.type = 'button';
                    chartButton.setAttribute('aria-expanded', 'false');
                    chartButton.setAttribute('aria-controls', panel.id);
                    const chart = panel.querySelector('.prediction-distribution-chart');
                    const estimate = chart?.querySelector('[data-estimate="true"]');
                    chartButton.onclick = () => {
                        const expanded = panel.hidden;
                        panel.hidden = !expanded;
                        chartButton.setAttribute('aria-expanded', String(expanded));
                        chartButton.textContent = expanded ? 'Hide probability chart' : 'View probability chart';
                        if (!expanded || !estimate) return;
                        const barBounds = estimate.getBoundingClientRect();
                        const center = chart.getBoundingClientRect().left + chart.clientWidth / 2;
                        chart.scrollLeft += barBounds.left + barBounds.width / 2 - center;
                    };
                    distributionBox.append(chartButton, panel);
                }
                if (windowRows.some(item => item.probability)) {
                    const compare = element('button', 'Compare all three months', 'prediction-action');
                    compare.type = 'button';
                    compare.setAttribute('aria-haspopup', 'dialog');
                    compare.onclick = () => {
                        const body = element('div');
                        body.append(element('p', disease + ' · ' + barangay, 'note'), probabilities);
                        openPredictionDialog($('drawer'), 'prediction-drawer-title', 'Monthly COM-Poisson comparison', body, [], compare);
                    };
                    const footer = element('div', undefined, 'prediction-probability-footer');
                    footer.append(compare);
                    distributionBox.append(footer);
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
            const previous = rows.length === new Set(rows.map(r=>r.disease)).size * 7 && prior.every(Number.isFinite) ? prior.reduce((sum, count) => sum + count, 0) : null;
            const delta = total != null && previous > 0 ? 100 * (total - previous) / previous : null;
            const summary = [
                ['Expected cases', total == null ? 'Unavailable' : fmt(total) + ' cases', monthLabel(period, 'long') + ' · All forecast diseases · 7 barangays'],
                ['Top disease', top.map(esc).join(' / ') || 'Unavailable', highest == null ? '' : fmt(highest) + ' cases' + (top.length > 1 ? ' each' : '') + ' across 7 barangays'],
                ['Top barangay', topPlaces.map(esc).join(' / ') || 'Unavailable', Number.isFinite(mostLocal) ? fmt(mostLocal) + ' cases of ' + esc(top[0]) + (topPlaces.length > 1 ? ' each' : '') : top.length > 1 ? 'Multiple diseases tied for highest estimate.' : ''],
                ['Peak month', peakMonths.join(' / ') || 'Unavailable', peakMonths.length ? fmt(peak) + ' estimated cases across 7 barangays' : ''],
                ['Change vs. last year', delta == null ? 'Unavailable' : (delta > 0 ? '+' : '') + number(delta, 1) + '%', previous == null ? '' : monthLabel(previousYear, 'long') + ' · ' + number(previous) + (studyHistory ? ' study cases' : ' recorded cases')]
            ];
            const content = element('dl', undefined, 'prediction-outlook-metrics');
            content.innerHTML = summary.map(([label,value,detail]) =>
                '<div><dt>' + label + '</dt><dd><strong>' + value + '</strong>' +
                (detail ? '<small>' + detail + '</small>' : '') + '</dd></div>').join('');
            return content;
        }

        function predictionMonthCards() {
            const selected = overviewDisease();
            return '<section class="chart-first-months" aria-label="Choose a prediction month">' +
                periods.map(({target}, index) => {
                    const value = mean(selected, place, index);
                    const count = value == null ? 'Unavailable' : fmt(value);
                    const unit = value == null ? '' : ' <span>' + cases(Math.round(value)) + '</span>';
                    return '<button type="button" class="chart-first-month" data-month="' + index +
                        '" aria-pressed="' + (index === month) + '"><span class="chart-first-month-label">' + monthLabel(target, 'long') +
                        '</span><span class="chart-first-month-count"><strong>' +
                        count + '</strong>' + unit + '</span></button>';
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

        function diseaseTrend(history, forecast) {
            const counts = new Map(history.map(({month, cases}) => [month, cases]));
            const cutoff = data.cutoff;
            const recent = Array.from({length: 6}, (_, index) => counts.get(shiftMonth(cutoff, index - 5)));
            const values = [...recent, ...forecast];
            const available = values.filter(Number.isFinite);
            if (!available.length) return '<span aria-label="Trend unavailable">—</span>';
            const min = Math.min(...available);
            const range = Math.max(...available) - min;
            const point = index => [3 + index * 90 / (values.length - 1), range ? 23 - 18 * (values[index] - min) / range : 14];
            const segments = values.map((value, index) => {
                if (!Number.isFinite(value)) return '';
                const [x, y] = point(index);
                const cls = index < recent.length ? 'trend-history' : 'trend-forecast';
                if (index === recent.length || !Number.isFinite(values[index - 1])) {
                    return '<circle class="' + cls + '" cx="' + x + '" cy="' + y + '" r="1.75"/>';
                }
                return '<path class="' + cls + '" d="M' + point(index - 1).join(' ') + ' L' + x + ' ' + y + '"/>';
            }).join('');
            return '<svg class="prediction-disease-trend" viewBox="0 0 96 28" aria-hidden="true">' + segments + '</svg>';
        }

        function forecastFindings(selected, area, index) {
            const target = periods[index].target;
            const title = monthLabel(target, 'long');
            const values = periods.map((_, i) => mean(selected, area, i));
            const current = values[index];
            const history = historyFor(selected, area);
            const prior = history.find(item => item.month === shiftMonth(target, -12))?.cases;
            const last = history.find(item => item.month === data.cutoff)?.cases;
            const countText = n => number(n, 2) + ' ' + cases(n);
            const blocks = [];
            function add(label, heading, detail, monthlyCounts) {
                const paths = ['M4 19V9m6 10V4m6 15v-7m5 7H2', 'M3 17l6-6 4 3 8-9M15 5h6v6', 'M4 6h16M4 12h11M4 18h6'];
                const icon = '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="' + paths[blocks.length] + '"/></svg>';
                const body = monthlyCounts ? '<ol class="forecast-month-strip" aria-label="Rounded monthly cases">' +
                    periods.map((p,i) => '<li' + (i === index ? ' aria-current="true"' : '') + '>' +
                        monthLabel(p.target) + '<b>' + number(monthlyCounts[i]) + '</b></li>').join('') + '</ol>'
                    : '<p>' + esc(detail) + '</p>';
                blocks.push('<div><span>' + icon + esc(label) + '</span><strong>' + esc(heading) + '</strong>' + body + '</div>');
            }
            if (!Number.isFinite(current)) {
                add('Selected month', 'Incomplete forecast', 'A missing estimate prevents a comparison for this selection.');
            } else {
                const compare = (n, date) => {
                    const delta = +(current - n).toFixed(2);
                    return delta === 0 ? 'Level with ' + date + ' at display precision' :
                        number(Math.abs(delta), 2) + (delta > 0 ? ' above ' : ' below ') + date;
                };
                const comparisons = [];
                if (Number.isFinite(last)) comparisons.push(compare(last, monthLabel(data.cutoff)) + ' (' + number(last) + ').');
                if (Number.isFinite(prior) && shiftMonth(target, -12) !== data.cutoff)
                    comparisons.push(compare(prior, monthLabel(shiftMonth(target, -12))) + ' (' + number(prior) + ').');
                add('SARIMA estimate', countText(current) + ' expected', comparisons.join(' ') ||
                    'No matching historical count is available for comparison.');
                if (values.length > 1 && values.every(Number.isFinite)) {
                    const rounded = values.map(Math.round);
                    const changes = rounded.slice(1).map((v, i) => v - rounded[i]);
                    const pattern = changes.every(v => !v) ? 'Steady at whole-case precision' :
                        changes.every(v => v >= 0) ? 'Rising overall' : changes.every(v => v <= 0) ?
                            'Falling overall' : 'Mixed direction';
                    add('Monthly outlook', pattern, null, rounded);
                } else if (values.length > 1) {
                    add('Monthly outlook', 'Partial coverage', 'A missing month prevents a comparison across the full period.');
                }
                if (selected === allDiseases || area === all) {
                    const byDisease = selected === allDiseases;
                    const groups = (byDisease ? diseases : places).map(name => {
                        const value = byDisease ? mean(name, area, index) : mean(selected, name, index);
                        return { name, value: Number.isFinite(value) ? +value.toFixed(2) : null };
                    }).filter(group => group.value != null).sort((a,b) => b.value - a.value);
                    const high = groups[0].value, low = groups.at(-1).value;
                    const names = value => groups.filter(g => g.value === value).map(g => g.name).join(', ');
                    add(byDisease ? 'Disease comparison' : 'Barangay comparison',
                        high === low ? 'Equal estimates at this precision' : 'Highest · ' + names(high) + ' (' + number(high, 2) + ')',
                        (high === low ? countText(low) + ' each.' : 'Lowest estimate for ' + names(low) + ' at ' + countText(low) + '.') +
                        (byDisease ? ' Counts describe expected workload.' : ' Counts are unadjusted for population.'));
                } else {
                    const p = scopes(selected, area)[0]?.estimates[index]?.probability;
                    if (p && Number.isInteger(p.count) && [p.exact, p.nearby].every(Number.isFinite) && p.range95?.length === 2) {
                        add('COM-Poisson uncertainty', percentage(p.nearby) + ' for ' + Math.max(0,p.count-1) + '–' + (p.count+1) + ' cases',
                            'Exactly ' + p.count + ' has a probability of ' + percentage(p.exact) +
                            '. The 95% prediction interval spans ' + p.range95.join('–') + ' cases.');
                    } else add('Uncertainty', 'Distribution unavailable', 'The estimate alone cannot give an exact-count probability.');
                }
            }
            function interpretation() {
                if (!Number.isFinite(current)) return '';
                const paragraphs = [];
                function line(label, text, bands) {
                    const counts = bands ? '<div class="forecast-bands">' + Object.entries(bands).map(([name, n]) =>
                        '<span data-band="' + esc(name) + '">' + esc(name) + ' <b>' + number(n) + '</b></span>').join('') + '</div>' : '';
                    paragraphs.push('<div><dt>' + esc(label) + '</dt><dd>' + counts + esc(text) + '</dd></div>');
                }
                const comparisons = [];
                function compareWith(value, date) {
                    if (!Number.isFinite(value)) return;
                    const label = monthLabel(date);
                    if (value === 0) {
                        comparisons.push(current === 0 ? 'unchanged from zero in ' + label :
                            'above zero in ' + label + ' (no percentage change can be calculated)');
                        return;
                    }
                    const change = 100 * (current - value) / value;
                    const magnitude = Math.abs(change);
                    comparisons.push(change === 0 ? 'unchanged from ' + label :
                        (magnitude < .05 ? 'less than 0.1' : number(magnitude, 1)) + '% ' +
                        (change > 0 ? 'higher' : 'lower') + ' than in ' + label);
                }
                compareWith(last, data.cutoff);
                if (shiftMonth(target,-12) !== data.cutoff) compareWith(prior, shiftMonth(target,-12));
                if (comparisons.length) line('Change over time', 'The forecast for ' + title + ' is ' + comparisons.join(' and ') + '.');

                const past = history.filter(h => h.month <= data.cutoff && h.month < target &&
                    h.month.slice(5) === target.slice(5) && Number.isFinite(h.cases)).map(h => h.cases);
                if (past.length >= 2) {
                    const low = Math.min(...past), high = Math.max(...past);
                    const range = low === high ? 'were always ' + number(low) : 'ranged from ' + number(low) + ' to ' + number(high);
                    const position = current < low ? 'below' : current > high ? 'above' : 'within';
                    line('Seasonal context', 'Across ' + past.length + ' earlier years, counts for this calendar month ' +
                        range + '. The forecast falls ' + position + ' that historical range. This comparison alone cannot confirm a recurring seasonal pattern.');
                } else line('Seasonal context', 'Fewer than two earlier years have a count for this calendar month.');

                const group = scopes(selected, area);
                const totals = {Low:0, Moderate:0, High:0};
                const flagged = [];
                for (const row of group) {
                    const rule = data.planningBands?.[target]?.[row.disease];
                    const value = row.estimates[index]?.mean;
                    const band = window.HealthIntelActionGuidance?.preparedness(row.disease, value, rule)?.band;
                    if (!Object.hasOwn(totals, band)) continue;
                    totals[band]++;
                    if (group.length === 1) {
                        line('Monthly workload', 'The rounded estimate of ' + Math.round(value) + ' falls in the ' +
                            band.toLowerCase() + ' band. Moderate starts at ' + rule.moderate + ' cases and high at ' + rule.high + '.');
                    } else if (band !== 'Low') {
                        flagged.push({band, name:row.disease + ' in ' + row.barangay});
                    }
                }
                const missing = group.length - totals.Low - totals.Moderate - totals.High;
                if (missing === group.length) {
                    line('Planning limits', 'Monthly thresholds are unavailable for this selection. The forecast gives an expected count only.');
                } else {
                    if (group.length > 1) {
                        const priority = flagged.find(item => item.band === 'High') || flagged[0];
                        line('Monthly workload', 'Each estimate uses the disease’s monthly cutoffs for one barangay.' +
                            (missing ? ' Unclassified estimates without usable cutoffs total ' + missing + '.' : '') +
                            (priority ? ' One ' + priority.band.toLowerCase() + ' example is ' + priority.name + '.' : ''), totals);
                    }
                    line('Preparedness', totals.High ? 'High projected volume may put pressure on staffing and supplies. Confirmed reports are needed before changing capacity.' :
                        totals.Moderate ? 'Moderate volume may increase demand for consultation slots and supplies. Confirmed reports can help the MHO assess whether current stocks are sufficient.' :
                        (past.length >= 2 && current > Math.max(...past) ? 'The forecast exceeds the earlier same-month range, yet each classified estimate remains below its moderate cutoff. ' : 'The classified estimates are consistent with routine workload planning. ') + 'Actual demand may differ from the forecast.');
                }
                return '<dl class="forecast-narrative" aria-label="Interpretation">' + paragraphs.join('') + '</dl>';
            }
            return '<section class="forecast-insights" aria-label="Findings and interpretation"><header><h2>Findings &amp; Interpretation</h2><span>' +
                esc(title) + '</span></header><p>' + esc(selected) + ' · ' + esc(area) + '</p><div class="forecast-evidence">' +
                blocks.join('') + '</div>' + interpretation() + '<small>' + (studyHistory ? 'Study preview includes generated counts. ' : '') +
                'These estimates describe possible case volume. They cannot establish an outbreak or clinical severity.</small></section>';
        }

        function performanceFinding(matched, horizon) {
            if (!matched.length) return '<p class="note">No matched rows to compare at this lead time.</p>';
            const scores = benchmarkMethods.map(([label,key]) => ({label, ...benchmarkStats(matched,key)}));
            function best(metric) {
                const lowest = Math.min(...scores.map(s => +s[metric].toFixed(4)));
                return scores.filter(s => +s[metric].toFixed(4) === lowest).map(s => s.label).join(' and ') +
                    ' (' + number(lowest, 4) + ')';
            }
            return '<div class="forecast-reading"><strong>Historical findings · ' + horizon + (horizon === 1 ? ' month' : ' months') +
                ' ahead</strong><p>Across all series, the lowest average absolute error (MAE) came from ' + best('mae') +
                '. Giving larger errors more weight, the lowest RMSE came from ' + best('rmse') +
                '.</p><small>' + (studyHistory ? 'The study includes generated counts. ' : '') +
                'Historical comparisons cannot establish accuracy for future months.</small></div>';
        }

        function barangayRanking(name, index) {
            const total = mean(name, all, index);
            if (!Number.isFinite(total)) return null;
            const entries = places.map(area => ({area, value: mean(name, area, index)}));
            if (entries.length !== 7 || entries.some(entry => !Number.isFinite(entry.value))) return null;
            entries.sort((a,b) => b.value - a.value || a.area.localeCompare(b.area));
            const highest = entries[0].value;
            const leaders = entries.filter(entry => entry.value === highest);
            const format = value => value > 0 && value < .005 ? '<0.01' : number(value, 2);
            const share = value => total > 0 ? percentage(value / total) : '—';
            const label = total === 0 ? 'No predicted cases' : leaders.length === 1 ? leaders[0].area :
                leaders.length + ' barangays tied';
            const detail = total === 0 ? 'All 7 barangays' : format(highest) + ' expected ' + cases(highest) +
                ' · ' + share(highest) + (leaders.length > 1 ? ' each' : ' of total');
            const countLabel = total === 0 ? 'All 7 barangays' :
                format(highest) + ' expected ' + cases(highest) + (leaders.length > 1 ? ' each' : '');
            const content = '<span class="rank-place">' + esc(label) + '<small>' + esc(countLabel) + '</small></span>' +
                (total ? '<span class="rank-share" title="Share of the disease forecast across all 7 barangays">' +
                    esc(share(highest)) + '</span>' : '') +
                '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="m6 3 5 5-5 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
            return {label, detail, entries, share, format, total, content};
        }

        function compareBarangays(name, button) {
            const ranking = barangayRanking(name, month);
            if (!ranking) return;
            const {entries, share, format, total} = ranking;
            const body = element('div');
            body.append(element('p', name + ' · ' + monthLabel(periods[month].target, 'long') +
                ' · ' + format(total) + ' expected cases across 7 barangays'));
            body.append(table(['Barangay','Expected cases','Share'], entries.map(({area,value}) =>
                [area, format(value), share(value)]), {scroll:'Forecast comparison by barangay'}).wrap);
            body.append(element('p', 'Rankings use unrounded SARIMA estimates. Share is each barangay’s portion of the forecast for this disease and month. Small differences may reflect model uncertainty.' +
                (total === 0 ? ' Shares are unavailable when the total is zero.' : ''), 'note'));
            openPredictionDialog($('drawer'), 'prediction-drawer-title', 'Compare barangays', body, [], button);
        }

        function mhoOverview() {
            const active = periods[month];
            const ranked = ranking(place,month);
            const captions = periods.map((item, index) =>
                '<span' + (index === month ? ' aria-current="true"' : '') + '>' + monthLabel(item.target) + '</span>');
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
            const priorMonth = shiftMonth(active.target, -12);
            const breakdownNames = sort ? ranked : diseases.slice().sort((a, b) => a.localeCompare(b));
            const breakdown = breakdownNames.map(name => {
                const history = historyFor(name, place);
                const forecast = periods.map((_, index) => mean(name, place, index));
                const priorCount = history.find(item => item.month === priorMonth)?.cases;
                const current = forecast[month];
                const change = Number.isFinite(priorCount) && priorCount > 0 && Number.isFinite(current)
                    ? 100 * (current - priorCount) / priorCount : null;
                const changeLabel = change == null ? '—' : new Intl.NumberFormat('en-PH', {
                    style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero'
                }).format(change / 100);
                const unavailable = '<span aria-label="Unavailable">—</span>';
                const comparison = place === all ? barangayRanking(name, month) : null;
                const diseaseButton = (label, action, cls, description) => '<button type="button" class="' + cls +
                    '" data-overview-' + action + '="' + esc(name) + '" aria-label="' + esc(description) +
                    (action === 'details' || action === 'compare' ? '" aria-haspopup="dialog' : '') + '">' + label + '</button>';
                return [
                    diseaseButton(esc(name), 'disease', 'prediction-breakdown-disease', 'Show ' + name + ' on the chart'),
                    diseaseTrend(history, forecast),
                    ...forecast.map((value, index) => '<span' + (index === month ? ' class="prediction-active-estimate"' : '') +
                        '>' + (value == null ? unavailable : cell(name, place, index, fmt(value))) + '</span>'),
                    changeLabel === '—' ? unavailable : changeLabel,
                    ...(place === all ? [comparison ? diseaseButton(
                        comparison.content, 'compare', 'rank-compare', comparison.label + ', ' + comparison.detail + '. Compare all barangays for ' + name
                    ) : unavailable] : []),
                    diseaseButton('Model details', 'details', 'prediction-breakdown-details', 'Model details for ' + name)
                ];
            });
            const toggleLabel = detailsVisible ? 'Hide model details' : 'Show model details';
            const toggle = '<button type="button" class="prediction-panel-toggle prediction-action" id="overview-model-toggle" aria-controls="detailsBox" aria-expanded="' +
                detailsVisible + '" aria-label="' + toggleLabel + '" title="' + toggleLabel + '"><span class="prediction-panel-arrow" aria-hidden="true"></span></button>';
            return '<article class="prediction-compact-history"><div class="prediction-chart-heading"><div class="prediction-chart-title"><h2>Historical and predicted cases</h2>' +
                '<p class="prediction-section-context">' + esc(selected) + ' · ' + esc(place) + ' · Monthly case counts</p></div></div>' +
                predictionMonthCards() + '<div class="prediction-chart-dock" data-details="' + detailsVisible + '"><div class="prediction-chart-main">' +
                '<div class="prediction-chart-toolbar"><div class="legend"><span class="prediction-history-key">' + (studyHistory ? 'Study history' : 'Recorded cases') + '</span><span class="prediction-sarima-key">SARIMA prediction</span>' +
                (showIntervals ? '<span class="prediction-range-key">&#8597; COM-Poisson 95% prediction interval</span>' : '') +
                '</div>' +
                select('History',[[12,'12 months'],[24,'24 months'],[60,'All months']],span,'span') + '</div>' +
                '<div id="plot" class="prediction-plot" aria-label="Historical and predicted monthly case counts"></div>' +
                '<div class="prediction-chart-selection">' + selectedMonthSummary + '</div></div>' + toggle +
                '<aside id="detailsBox" class="prediction-model-sidebar" tabindex="-1" aria-label="Model details"' + (detailsVisible ? '' : ' hidden') + '></aside></div></article>' +
                forecastFindings(selected, place, month) + overviewPerformance() + '<article class="prediction-compact-breakdown">' +
                sectionHeading('Disease breakdown by month','<button id="sort" class="prediction-action">Sort by ' + (sort ? 'name' : 'estimate') + '</button>') +
                '<p class="prediction-section-context">' + esc(place) + ' · Select a disease to update the chart. ' + (place === all ? 'Select a top barangay to compare all 7. Percentages in that column show each leader’s share of the disease forecast. ' : '') + 'Trends show the last six months of ' +
                (studyHistory ? 'study history' : 'recorded counts') + ' (solid) and the predictions (dashed).</p>' +
                htmlTable(['Disease', 'Trend', ...captions, 'Vs. ' + monthLabel(priorMonth), ...(place === all ? ['Top barangay · ' + monthLabel(active.target)] : []), 'Details'],
                    breakdown, {region:'Monthly prediction breakdown', currentRow:breakdownNames.indexOf(selected)}) +
                '<p class="note">Case estimates are rounded for display. The year-over-year change uses the unrounded estimate for ' +
                monthLabel(active.target) + '. A dash indicates an unavailable value or a zero prior-year count for the comparison.</p></article>';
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
                    <p class="prediction-section-context">${monthLabel(periods[month].target,'long')} · ${esc(place)} · All forecast diseases <small class="prediction-model-label">SARIMA</small></p>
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
            const shown=usesMhoLayout && !overviewAll ? [disease] : diseases;
            const matrix = shown.map(name => [esc(name), ...places.map(barangay => {
                const value = counts(name, barangay);
                if (value == null) return 'Unavailable';
                const detailButton = cell(name, barangay, month, fmt(value));
                if (usesMhoLayout) return detailButton;
                return '<span class="matrixCell" style="background:color-mix(in srgb,var(--teal) ' +
                    (10 + 40 * value / Math.max(1, max)) + '%,var(--panel))">' + detailButton + '</span>';
            })]);
            const table = htmlTable(['Disease', ...places.map(esc)], matrix,
                {region:'Predicted cases by barangay', currentRow:usesMhoLayout ? shown.indexOf(disease) : -1});
            if (!usesMhoLayout) {
                const count = barangay => counts(disease, barangay);
                const sorted = places.slice().sort((a,b)=>(count(b)??-Infinity)-(count(a)??-Infinity)||a.localeCompare(b));
                const comparison = bars(sorted, count, barangay =>
                    'aria-haspopup="dialog" data-d="' + esc(disease) + '" data-p="' + esc(barangay) + '" data-i="' + month + '"', false);
                return '<article>' + sectionHeading('Predicted cases by barangay', months()) +
                    '<p class="note">Select a count to view its prediction details. Shading uses unrounded estimates.</p>' +
                    '<div class="matrixLegend"><small>0 cases</small><span class="matrixRamp" aria-hidden="true"></span><small>' +
                    fixed(max) + ' expected cases</small></div>' + table + '</article>' +
                    '<article>' + sectionHeading('Barangay comparison', ds()) + comparison + '</article>';
            }
            return '<article class="prediction-barangay-panel chart-first-geography">' +
                sectionHeading('Predicted cases by barangay') +
                '<p class="barangay-table-guide">' + esc(overviewDisease()) + ' · ' + monthLabel(periods[month].target, 'long') +
                ' · Select a count for details. <span class="barangay-table-scroll-hint">Swipe to see all barangays.</span></p>' + table + '</article>';
        }

        function recommendedActions() {
            return '<article class="prediction-preparedness"><header class="prediction-preparedness-heading"><h2>Recommended surveillance actions</h2>' +
                '<span>For MHO review</span></header><p class="prediction-section-context">' +
                esc(analysisPlace()) + ' · ' + monthLabel(periods[month].target, 'long') +
                ' · Review confirmed reports before adjusting services.</p><p class="planning-key">Monthly bands use rounded SARIMA estimates per barangay. They describe workload, not patient severity or outbreak status. Local actions come from the disease catalog. Default checklists are proposals for MHO review.</p><div id="actionCards" class="prediction-preparedness-grid prep-list"></div></article>';
        }

        function renderActionCards(cards = $('actionCards'), selectedDisease = actionDisease, barangay = analysisPlace(), periodIndex = month) {
            const categories = {
                Hypertension: ['Routine follow-up', 'routine'],
                URTI: ['Respiratory prevention', 'respiratory'],
                Cough: ['Respiratory prevention', 'respiratory'],
                Influenza: ['Respiratory prevention', 'respiratory'],
                'Acute Gastroenteritis': ['Water safety and supplies', 'water'],
                ARI: ['Referral preparedness', 'referral'],
                Vertigo: ['Fall prevention', 'routine'],
                'All types of skin disease': ['Assessment and referral', 'referral'],
                'Fever unknown origin': ['Report review', 'routine'],
                'Infection all types': ['Report review', 'routine']
            };
            const selected = scopes(selectedDisease, barangay);
            for (const row of selected) {
                const estimate = row.estimates[periodIndex];
                const previousMonth = shiftMonth(estimate.target, -1);
                const previous = row.history.find(item => item.month === previousMonth);
                const guidance = window.HealthIntelActionGuidance.prediction(row, estimate.mean, previous?.cases, estimate.target);
                const [primary, ...followUp] = guidance;
                const [label, category] = categories[row.disease] || ['Preparedness', 'routine'];
                const card = element('section', undefined, 'prediction-preparedness-card');
                card.dataset.category = category;
                const header = element('header');
                const rule=data.planningBands?.[estimate.target]?.[row.disease];
                const plan=window.HealthIntelActionGuidance.preparedness(row.disease,estimate.mean,rule);
                card.dataset.volume=plan?.band || 'Unavailable';
                const heading = element('div');
                heading.append(element('h3', row.disease), element('p', barangay + ' · ' + label));
                const classified = plan && ['Low','Moderate','High'].includes(plan.band);
                header.append(heading, element('span', classified ? plan.band + ' volume' : card.dataset.volume));
                const count = Math.round(estimate.mean);
                const forecast = element('div', undefined, 'action-forecast');
                forecast.append(element('strong', Number.isFinite(estimate.mean) ? 'About ' + number(count) + ' ' + cases(count) : 'Prediction unavailable'),
                    element('span', 'SARIMA estimate · ' + monthLabel(estimate.target)));
                card.append(header, forecast);
                if(plan){
                    const labels = ['Supplies and space', 'Monitoring', 'Coordination'];
                    const custom=classified && rule.actions?.[plan.band];
                    if(custom){
                        const box=element('div',undefined,'planning-check');
                        box.append(element('strong','Local action · '+plan.band+' volume'),element('p',custom));
                        card.append(box);
                    } else if (plan.tasks) {
                        const tasks = element('ol', undefined, 'prep-tasks');
                        const icons = [
                            'M3 7h18v14H3z M8 7V3h8v4 M9 14h6 M12 11v6',
                            'M3 3v18h18 M6 15l5-5 4 3 6-8',
                            'M2 20v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2 M5 7a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0 M16 4a3 3 0 0 1 0 6 M17 13a5 5 0 0 1 5 5v2'
                        ];
                        plan.tasks.forEach((task,index)=>{
                            const item = element('li');
                            const icon = element('span', undefined, 'prep-icon');
                            icon.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="'+icons[index]+'"/></svg>';
                            const text = element('div');
                            text.append(element('strong',labels[index]),element('p',task));
                            item.append(icon,text);
                            tasks.append(item);
                        });
                        card.append(tasks);
                    } else {
                        const box=element('div',undefined,'planning-check');
                        box.append(element('strong', classified ? 'MHO review needed' : 'Review thresholds'), element('p', plan.action));
                        card.append(box);
                    }
                    if (classified) {
                        const detail = element('div', undefined, 'planning-basis');
                        const bands = element('div', undefined, 'action-ranges');
                        const ranges = [['Low','0–'+(rule.moderate-1)], ['Moderate',rule.moderate+'–'+(rule.high-1)], ['High',rule.high+'+']];
                        if(custom || plan.tasks){
                            const comparison=element('div',undefined,'plan-comparison');
                            comparison.append(element('p','Current estimate · '+number(count)+' '+cases(count)+' ('+plan.band+'). The other plans are for reference only.'));
                            const alternatives=element('div',undefined,'plan-options');
                            for(const [level,range] of ranges){
                                if(level===plan.band)continue;
                                const option=element('div',undefined,'plan-option');
                                option.dataset.band=level;
                                option.append(element('h4',level+' · '+range+' cases per month'));
                                const list=element('dl');
                                if(custom)list.append(element('dt','Local action'),element('dd',rule.actions[level]));
                                else window.HealthIntelActionGuidance.tasksForBand(row.disease,level).forEach((task,index)=>{
                                    list.append(element('dt',labels[index]),element('dd',task));
                                });
                                option.append(list);
                                alternatives.append(option);
                            }
                            comparison.append(alternatives);
                            card.append(disclosure('Compare actions by volume',comparison));
                        }
                        for (const [level, range] of ranges) {
                            const cell = element('div');
                            if (level === plan.band) cell.setAttribute('aria-current','true');
                            cell.append(element('span', level), element('strong', range));
                            bands.append(cell);
                        }
                        detail.append(element('p', number(count) + ' predicted ' + cases(count) + ' in ' + barangay +
                            (count === 1 ? ' falls' : ' fall') + ' in the ' + plan.band.toLowerCase() + ' monthly band.'), bands);
                        const prior=previous?.cases ?? row.estimates.find(item=>item.target===previousMonth)?.mean;
                        if (Number.isFinite(prior)) detail.append(element('p', monthLabel(previousMonth) +
                            (previous?.cases != null ? ' count' : ' estimate') + ' · ' + number(Math.round(prior)) +
                            ' → ' + number(count) + ' in ' + monthLabel(estimate.target)));
                        detail.append(element('small', 'Effective ' + monthLabel(rule.effective,'long') + ' · ' + rule.source));
                        card.append(disclosure('Why this band?',detail));
                    }
                }
                if (primary) {
                    const list = element('ul');
                    list.append(...primary.steps.map(step => element('li', step)));
                    const source = element('a', primary.source.label, 'prediction-guidance-source');
                    source.href = primary.source.url;
                    source.target = '_blank';
                    source.rel = 'noopener noreferrer';
                    const background=element('div');
                    background.append(element('h4',primary.title),list,source);
                    if (category === 'respiratory') {
                        const link=element('a','CDC · Infection prevention at intake','prediction-guidance-source');
                        link.href='https://www.cdc.gov/infection-control/hcp/core-practices/index.html';
                        link.target='_blank';
                        link.rel='noopener noreferrer';
                        background.append(element('br'),link);
                    }
                    background.append(element('small','References support general prevention. The checklist and local cutoffs are proposals for MHO review.'));
                    const lead = element('p', undefined, 'action-lead');
                    lead.append(element('strong', 'Suggested lead'), element('span', plan?.band === 'High' ? 'MHO team with barangay staff' : primary.owner));
                    card.insertBefore(lead, card.querySelector('details'));
                    card.append(disclosure('General guidance and reference', background));
                    if (followUp.length && selectedDisease !== allDiseases) {
                        const notes = element('div', undefined, 'prediction-action-followup');
                        for (const item of followUp) notes.append(element('h4', item.title), element('p', item.action));
                        card.append(disclosure('Reporting checks', notes));
                    }
                } else if (!plan) {
                    card.append(element('p', 'No forecast-based preparedness checks are available for this selection.', 'note'));
                }
                cards.append(card);
            }
        }


        function baselineRows(parts, horizon) {
            return parts.flatMap(series => {
                const history = new Map(series.history.map(({month, cases}) => [month, cases]));
                const tests = series.performance.find(item => item.horizon === horizon)?.rows || [];
                return tests.map(row => {
                    const sameMonth = shiftMonth(row.target, -12);
                    return {
                        ...row,
                        seasonal: sameMonth <= row.cutoff ? history.get(sameMonth) : null,
                        atCutoff: row.cutoff < row.target ? history.get(row.cutoff) : null
                    };
                });
            });
        }

        const benchmarkMethods = [
            ['SARIMA', 'prediction'],
            ['Same month last year', 'seasonal'],
            ['Last observed at cutoff', 'atCutoff']
        ];
        const benchmarkFields = ['actual', ...benchmarkMethods.map(([, key]) => key)];
        const isMatched = row => benchmarkFields.every(key => Number.isFinite(row[key]));

        function benchmarkStats(rows, key) {
            if (!rows.length) return null;
            const errors = rows.map(row => Math.abs(row[key] - row.actual));
            const average = numbers => numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
            const positive = rows.filter(row => row.actual > 0);
            return {
                mae: average(errors),
                rmse: Math.sqrt(average(errors.map(error => error ** 2))),
                within: rows.filter((row, i) => errors[i] <= Math.max(1, .2 * row.actual)).length,
                mape: positive.length ? average(positive.map(row => 100 * Math.abs(row[key] - row.actual) / row.actual)) : null
            };
        }

        function scopedBenchmarkRows(selected, scope, horizon) {
            const grouped = new Map();
            for (const row of baselineRows(scopes(selected, scope), horizon)) {
                const key = row.target + '|' + row.cutoff;
                if (!grouped.has(key)) grouped.set(key, []);
                grouped.get(key).push(row);
            }
            const expected = scopeSize(selected, scope);
            return [...grouped.values()].map(group => {
                const {target, cutoff} = group[0];
                const result = {target, cutoff};
                for (const key of benchmarkFields) {
                    const values = group.map(row => row[key]);
                    result[key] = values.length === expected && values.every(Number.isFinite)
                        ? values.reduce((sum, value) => sum + value, 0) : null;
                }
                return result;
            }).sort((a, b) => a.target.localeCompare(b.target) || a.cutoff.localeCompare(b.cutoff));
        }

        function performanceComparison() {
            const selected = overviewDisease();
            const horizon = evaluationHorizon ?? periods[month].horizon;
            const evaluation = baselineRows(rows, horizon);
            const matched = evaluation.filter(isMatched);
            const results = scopedBenchmarkRows(selected, place, horizon);
            const scopedMatched = results.filter(isMatched);
            const priorYears = [...new Set(results.map(row => shiftMonth(row.target, -12).slice(0, 4)))].join('–');
            const gaps = results.filter(row => !Number.isFinite(row.prediction)).map(row => monthLabel(row.target));
            const context = results.length && !results[0].target.endsWith('-01')
                ? 'Tests start in ' + monthLabel(results[0].target) + '. Earlier months show history only.' : '';
            const observedLabel = studyHistory ? 'Study count' : 'Recorded count';
            const leadLabel = lead => lead + (lead === 1 ? ' month ahead' : ' months ahead');
            const selector = '<div class="prediction-leads" role="group" aria-label="Evaluation lead time">' + performanceHorizons.map(lead =>
                '<button type="button" data-evaluation-horizon="' + lead + '" aria-pressed="' + (lead === horizon) + '">' + leadLabel(lead) + '</button>').join('') + '</div>';
            const cards = benchmarkMethods.map(([label, key]) => {
                const metric = benchmarkStats(matched, key);
                const errors = metric ? 'MAE ' + number(metric.mae, 4) + ' · RMSE ' + number(metric.rmse, 4) : 'Unavailable';
                const tolerance = metric ? 'Within tolerance ' + percentage(metric.within / matched.length) +
                    ' (' + metric.within + '/' + matched.length + ') · MAPE ' + (metric.mape == null ? 'Unavailable' : number(metric.mape, 1) + '%') : '';
                return '<div class="prediction-benchmark-card"><h3>' + label + '</h3><strong>' + errors +
                    '</strong>' + (tolerance ? '<p>' + tolerance + '</p>' : '') + '</div>';
            }).join('');
            const assessment = scopedMatched.length ? 'MAE ' + number(benchmarkStats(scopedMatched, 'prediction').mae, 4) + ' SARIMA · ' +
                number(benchmarkStats(scopedMatched, 'seasonal').mae, 4) + ' same month last year · ' +
                scopedMatched.length + ' of ' + results.length + ' test months compared' : 'No comparable test months for this selection.';
            const resultCell = value => Number.isFinite(value) ? number(value, 2) : '<span aria-label="Unavailable">—</span>';
            const monthly = htmlTable(['Test month', observedLabel, 'SARIMA', 'Same month last year', 'Last at cutoff'],
                results.map(row => [monthLabel(row.target), ...benchmarkFields.map(key => resultCell(row[key]))]), {region:'Monthly test results'});
            return '<article class="prediction-baseline-panel">' + sectionHeading('Historical performance and baselines', selector) +
                '<div class="performanceHelp"><span>80/20 historical evaluation · All available disease and barangay series </span>' +
                infoButton('evaluation', 'About the 80/20 historical evaluation') + '</div>' +
                '<div class="prediction-benchmark-cards">' + cards + '</div><p class="note">All methods use the same ' +
                matched.length + ' of ' + evaluation.length + ' saved test rows. MAPE uses positive observed counts only.</p>' +
                performanceFinding(matched, horizon) +
                '<div class="prediction-benchmark-workspace"><section><h3>Predicted versus observed</h3><p class="prediction-section-context">' +
                esc(selected) + ' · ' + esc(place) + ' · ' + leadLabel(horizon) + '</p>' +
                (results.some(row => [row.actual,row.prediction,row.seasonal].some(Number.isFinite)) ? '<div class="prediction-benchmark-plot"><div class="legend"><span class="prediction-history-key">' + observedLabel +
                '</span><span class="prediction-sarima-key">SARIMA</span><span class="prediction-baseline-key">Same month in ' + priorYears + '</span></div>' +
                '<div id="performancePlot" class="prediction-plot prediction-performance-chart" aria-label="Historical case counts, SARIMA predictions and same month last year"></div>' +
                '<div class="test-coverage"><strong>' + scopedMatched.length + ' of ' + results.length + ' test months scored</strong>' +
                (context ? '<span>' + context + '</span>' : '') +
                (gaps.length ? '<span>SARIMA gaps · No complete estimate for ' + gaps.join(', ') + '.</span>' : '') +
                '</div></div>' :
                '<p class="note">No test values are available for this selection.</p>') +
                '</section><section><h3>Monthly test results</h3><p class="prediction-section-context">' + assessment + '</p>' +
                (results.length ? monthly : '') + (results.length > scopedMatched.length ? '<p class="note">A dash marks an unavailable value. The comparison uses months with all four values.</p>' : '') +
                '</section></div></article>';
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
                const scope = view === 'Overview' || view === performanceTab ? ps() : view === geography ? '' : ls();
                const outlook = view === 'Overview' ? '<button type="button" class="prediction-action prediction-outlook-button" data-info="municipal-outlook" aria-haspopup="dialog"><span aria-hidden="true">i</span> Municipal outlook</button>' : '';
                const diseaseFilter = ds();
                $('filters').innerHTML = scope + diseaseFilter + months() + outlook;
            }
            $('nav').innerHTML=tabNames.map(t=>'<button data-tab="'+t+'" aria-current="'+(view===t)+'">'+t+'</button>').join('');
            if(catalogSelection){
                $('root').replaceChildren(catalogPanel(catalogSelection));
                for(const control of workspace.querySelectorAll('select[data-field]'))window.HealthIntelEncoding?.enhanceSelect(control);
                return;
            }
            const content = view === 'Overview' ? (usesMhoLayout ? mhoOverview() : overview()) : view === geography ? barangayAnalysis() : view === performanceTab && usesMhoLayout
                ? performanceComparison() : view === 'Recommended Actions' && usesMhoLayout ? recommendedActions() : scopedAnalysis();
            $('root').innerHTML = content;
            if (view === 'Overview') {
                if (detailsVisible || !usesMhoLayout) overviewDetails();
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
            if (view === 'Recommended Actions' && usesMhoLayout) renderActionCards();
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
            if (usesMhoLayout && view === geography) {
                const findings = element('div');
                findings.innerHTML = forecastFindings(d, p, i);
                body.append(findings);
            }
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
                if (usesMhoLayout && view !== 'Recommended Actions') {
                    const cards=element('div',undefined,'prediction-preparedness-grid prep-list');
                    renderActionCards(cards,d,p,i);
                    body.append(element('h3','Recommended actions for MHO review'),cards);
                }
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
            if (info === 'municipal-outlook') return openInfo(button, 'Municipal outlook', mhoSummary());
            if (metricHelp[info]) {
                const [title, message] = metricHelp[info];
                return openInfo(button, title, element('p', message));
            }
            if (button.hasAttribute('data-close')) return button.closest('dialog').close();
            if (button.hasAttribute('data-month-details')) return openMonthSummary();
            if (button.dataset.overviewCompare !== undefined) return compareBarangays(button.dataset.overviewCompare, button);
            if (button.dataset.overviewDetails !== undefined) {
                return calculation(button.dataset.overviewDetails, place, month);
            }
            if (button.dataset.overviewDisease !== undefined) {
                disease = button.dataset.overviewDisease;
                overviewAll = false;
                renderView();
                $('overview-model-toggle').focus({preventScroll: true});
                $('plot').scrollIntoView({block: 'nearest'});
                return;
            }
            if (button.dataset.evaluationHorizon !== undefined) {
                evaluationHorizon = Number(button.dataset.evaluationHorizon);
                renderView();
                workspace.querySelector('[data-evaluation-horizon="' + evaluationHorizon + '"]').focus({preventScroll:true});
                return;
            }
            if (button.id === 'overview-model-toggle') {
                detailsVisible = !detailsVisible;
                renderView();
                $('overview-model-toggle').focus({ preventScroll:true });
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
            if(field==='actionDisease'||field==='disease'){
                catalogSelection=extras.includes(value)?value:'';
                if(catalogSelection){renderView();return;}
                if(usesMhoLayout){
                    overviewAll=value===allDiseases;
                    actionDisease=value;
                    if(!overviewAll)disease=value;
                }
            }
            switch (field) {
                case 'month': month = Number(value); evaluationHorizon = null; break;
                case 'actionDisease': actionDisease = value; break;
                case 'span': span = Number(value); break;
                case 'place': place = value; if (value !== all) local = value; break;
                case 'local': local = value; if (place !== all) place = value; break;
                case 'disease':
                    if (usesMhoLayout && (view === 'Overview' || view === performanceTab)) overviewAll = value === allDiseases;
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
        if (!nav && usesMhoLayout && data.source === 'operational' && data.status === 'published') forecastBody.append(compare(data));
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
        if (usesMhoLayout) readPredictionSelection = () => ({ view, place, local, disease, overviewAll, target: periods[month].target, span, sort, detailsVisible, evaluationHorizon, actionDisease });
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
        if (validationOpen && visible) setValidation(true);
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
