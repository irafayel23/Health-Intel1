(() => {
    const $ = id => document.getElementById('aa-' + id);
    if (!$('tabs')) return;
    const endpoint = () => (window.HealthIntel?.apiOrigin || 'http://localhost:3000') + '/api/admin/analytics';
    const fmt = value => value == null ? '—' : Number(value).toLocaleString('en-PH', {maximumFractionDigits: 1});
    let metadata, dataRequest, preview, checkingUpload = false, savingUpload = false;

    function node(tag, value) {
        const element = document.createElement(tag);
        if (value != null) element.textContent = value;
        return element;
    }
    function status(id, message, error = false) {
        const output = $(id);
        output.textContent = message;
        output.dataset.error = String(error);
    }
    async function request(part, options = {}) {
        const response = await fetch(endpoint() + part, {signal: AbortSignal.timeout(30000), cache:'no-store', ...options});
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) throw Error(result.error || (response.status === 413 ? 'Choose a smaller CSV file.' : 'Could not complete this request. Try again.'));
        return result.data;
    }
    function rows(target, values) {
        target.replaceChildren(...values.map(values => {
            const row = node('tr');
            values.forEach(value => {
                const cell = node('td');
                if (value instanceof HTMLElement) cell.append(value);
                else cell.textContent = value;
                row.append(cell);
            });
            return row;
        }));
    }
    function table(headers, values) {
        const shell = node('div');
        shell.className = 'aa-table';
        const table = node('table');
        const header = node('tr');
        headers.forEach(label => {const th = node('th', label); th.scope = 'col'; header.append(th);});
        const head = node('thead');
        head.append(header);
        const body = node('tbody');
        rows(body, values);
        table.append(head, body);
        shell.append(table);
        return shell;
    }
    function select(id, entries, first) {
        const control = $(id);
        const old = control.value;
        control.replaceChildren();
        if (first) control.add(new Option(first, 'all'));
        for (const entry of entries) {
            const [value, label] = Array.isArray(entry) ? entry : [entry, entry];
            control.add(new Option(label, value));
        }
        if (Array.from(control.options).some(item => item.value === old)) control.value = old;
    }
    function coverageLine(value) {
        const describe = periods => periods.length <= 8 ? periods.join(', ') : periods.slice(0, 8).join(', ') + ' and ' + (periods.length - 8) + ' more';
        return [value.gaps.length && 'Missing months: ' + describe(value.gaps), value.partial.length && 'Incomplete months: ' + describe(value.partial)].filter(Boolean).join(' · ');
    }
    function readableMonth(period, style = 'short') {
        const [year, month] = period.split('-').map(Number);
        return new Intl.DateTimeFormat('en-PH', {month:style, year:'numeric', timeZone:'UTC'})
            .format(new Date(Date.UTC(year, month - 1, 1)));
    }
    function monthSpan(first, last) {
        return first === last ? readableMonth(first) : readableMonth(first) + ' – ' + readableMonth(last);
    }
    function renderDatasets(data) {
        const d = data.bundled;
        const history = data.historicalCoverage ?? d;
        $('dataset-summary').replaceChildren(...[['Historical coverage', monthSpan(history.first, history.last)], ['Latest dataset month', readableMonth(history.last)], ['Cases', fmt(history.cases)], ['Forecast coverage', data.diseases.length+' diseases · '+data.barangays.length+' barangays']].map(([label,value]) => {
            const group = node('div'); group.append(node('dt',label),node('dd',value)); return group;
        }));
        const confirmed = d.reportingUnavailable ? 'Confirmation history is unavailable.' :
            d.latestConfirmed ? 'Operational reports · ' + readableMonth(d.latestConfirmed, 'long') + (data.operationalConfirmation ? ' · ' + data.operationalConfirmation.confirmedBarangays + '/7 barangays confirmed' : '') : 'No confirmed operational reports yet.';
        const complete = d.latestComplete ? 'Latest fully confirmed month: ' + readableMonth(d.latestComplete, 'long') :
            d.latestConfirmed && 'No month has all seven barangays confirmed.';
        const operationalCoverage = coverageLine(d);
        const coverage = [confirmed, complete, operationalCoverage && 'Operational report coverage · ' + operationalCoverage].filter(Boolean);
        $('coverage').replaceChildren(...coverage.map(line => node('span', line)));
        rows($('versions'), data.versions.map(v => [v.label, monthSpan(v.first, v.last), fmt(v.cases), v.trainingRange ? v.trainingRange.months + ' complete months' : 'Needs 45 complete months in a row', new Date(v.created_at).toLocaleString('en-PH', {timeZone:'Asia/Manila'})]));
        $('versions-table').hidden = !data.versions.length;
        status('versions-status', data.versions.length ? '' : 'No uploads yet. Preview a CSV and save it to create a version.');
    }
    async function getData(force = false) {
        if (metadata && !force) return metadata;
        if (!dataRequest) dataRequest = request('/datasets').then(value => {
            metadata = value;
            renderDatasets(value);
            window.HealthIntelMonthlyUpdates?.setDatasets(value.versions, value.studyPreview);
            select('published-disease', value.diseases);
            select('published-barangay', value.barangays);
            return value;
        }).finally(() => {dataRequest = null;});
        return dataRequest;
    }
    function busy(button, output, work) {
        return async event => {
            event?.preventDefault();
            button.disabled = true;
            try { await work(); } catch (error) {status(output, error.message, true);}
            finally {button.disabled = false;}
        };
    }
    function syncUploadButtons() {
        $('preview').disabled = checkingUpload || savingUpload;
        $('save').disabled = !preview || checkingUpload || savingUpload;
    }
    function invalidatePreview() {
        preview = null;
        $('upload-sample').replaceChildren();
        $('upload-sample').hidden = true;
        $('upload-errors').replaceChildren();
        $('upload-errors').hidden = true;
        $('upload-file').removeAttribute('aria-invalid');
        $('upload-file').setAttribute('aria-describedby', 'aa-upload-hint aa-upload-status');
        status('upload-status','');
        syncUploadButtons();
    }
    function showUploadError(message) {
        const issues = $('upload-errors');
        const list = node('ul');
        for (const line of message.split('\n').filter(Boolean)) list.append(node('li', line));
        issues.replaceChildren(node('strong', 'CSV could not be saved'), list);
        issues.hidden = false;
        $('upload-file').setAttribute('aria-invalid', 'true');
        $('upload-file').setAttribute('aria-describedby', 'aa-upload-hint aa-upload-errors');
        status('upload-status','');
    }
    $('upload-file').addEventListener('change', invalidatePreview);
    $('upload-form').addEventListener('submit', async event => {
        event.preventDefault();
        if (checkingUpload || savingUpload) return;
        invalidatePreview();
        const file = $('upload-file').files[0];
        checkingUpload = true;
        syncUploadButtons();
        try {
            if (!file || !/\.csv$/i.test(file.name)) throw Error('Choose a file with a .csv extension.');
            if (!file.size) throw Error('The CSV file is empty.');
            if (file.size > 256000) throw Error('This CSV is larger than 250 KB. Choose a smaller file.');
            status('upload-status','Checking the entire CSV…');
            const text = await file.text();
            if ($('upload-file').files[0] !== file) return;
            const result = await request('/datasets/preview',{method:'POST',headers:{'Content-Type':'text/csv'},body:text});
            if ($('upload-file').files[0] !== file) return;
            const sampleTable = table(['Month','Barangay','Disease','Cases'],result.sample.map(row=>[row.Date,row.Barangay,row.Disease,fmt(row.Cases)]));
            const title = node('h4','CSV preview');
            const note = node('p',result.sample.length < result.rows ? 'Showing the first '+fmt(result.sample.length)+' validated rows.' : 'Showing all '+fmt(result.rows)+' validated rows.');
            note.className = 'aa-status aa-training-note';
            $('upload-sample').replaceChildren(title, note, sampleTable);
            $('upload-sample').hidden = false;
            preview = { id:result.id, file, text };
            status('upload-status','Ready to save · '+fmt(result.rows)+' rows · '+fmt(result.cases)+' cases. '+[coverageLine(result),
                result.trainingRange ? 'Eligible for a SARIMA preview.' : 'Training needs 45 complete months in a row.'
            ].filter(Boolean).join(' · '));
        } catch(error) {
            if ($('upload-file').files[0] === file) showUploadError(error.message);
        } finally {
            checkingUpload = false;
            syncUploadButtons();
        }
    });
    $('save').addEventListener('click', async () => {
        if (!preview || checkingUpload || savingUpload) return;
        const checked = preview;
        savingUpload = true;
        syncUploadButtons();
        try {
            const decision = await Swal.fire({icon:'question',title:'Save this dataset version?',text:'Save the validated CSV as a new dataset version.',showCancelButton:true,focusCancel:true,confirmButtonText:'Save version'});
            if (!decision.isConfirmed || preview !== checked || $('upload-file').files[0] !== checked.file) return;
            $('upload-file').disabled = true;
            const saved = await request('/datasets/save?preview='+encodeURIComponent(checked.id),{method:'POST',headers:{'Content-Type':'text/csv'},body:checked.text});
            invalidatePreview();
            status('upload-status',saved.label+' is saved.');
            void getData(true).catch(error => status('versions-status',error.message,true));
        } catch(error) {
            invalidatePreview();
            showUploadError(error.message);
        } finally {
            savingUpload = false;
            $('upload-file').disabled = false;
            syncUploadButtons();
        }
    });
    for (const [id, path, name] of [['export','/historical.csv','health-intel-historical-cases.csv'],['template','/template.csv','health-intel-dataset-template.csv']]) {
        $(id).addEventListener('click',busy($(id),'coverage',async () => {
            await window.HealthIntel.download(endpoint() + path, {}, name);
        }));
    }

    const probabilityPercent = new Intl.NumberFormat('en-PH', {style:'percent', maximumFractionDigits:2});
    function showProbability(probability, source) {
        $('cmp').hidden = false;
        const available = probability?.status === 'available';
        $('cmp-metrics').hidden = !available;
        if (!available) {
            status('cmp-status', source === 'demo' ? 'Saved COM-Poisson probabilities are unavailable for this selection.' : 'No verified COM-Poisson probabilities were published for this selection.');
            return;
        }
        const metrics = [
            ['Exactly ' + probability.count + (probability.count === 1 ? ' case' : ' cases'), probabilityPercent.format(probability.exact)],
            ['Within one case of ' + probability.count, probabilityPercent.format(probability.nearby)],
            ['At least one case', probabilityPercent.format(probability.positive)]
        ];
        $('cmp-metrics').replaceChildren(...metrics.map(([label, value]) => {
            const item = node('div');
            item.append(node('dt', label), node('dd', value));
            return item;
        }));
        const interval = probability.range95.join('–');
        status('cmp-status', '95% model interval: ' + interval + ' cases. ' + (source === 'demo' ? 'COM-Poisson probabilities from the synthetic demonstration.' : 'COM-Poisson probabilities based on MHO-reviewed reports.'));
    }
    $('published-form').addEventListener('submit',busy($('published-view'),'published-result',async () => {
        $('cmp').hidden = true;
        status('published-result','Loading the prediction…');
        const query = new URLSearchParams({disease:$('published-disease').value,barangay:$('published-barangay').value});
        const source = $('published-source').value;
        const result = await request('/predictions/' + source + '?' + query);
        const estimated = result.view.production['1'].prediction;
        const label = source === 'demo' ? 'Synthetic demonstration' : 'Operational prediction';
        status('published-result', label + ' · ' + readableMonth(result.context.main_target, 'long') + ' · ' + result.view.label + ' · ' + (estimated == null ? 'Prediction unavailable' : fmt(estimated) + ' estimated cases (SARIMA)') +
            (source === 'published' && !result.current_data_matches ? ' · Source reports have changed since publication' : ''));
        showProbability(result.experimental_probability, source);
    }));
    const workspace = document.getElementById('view-admin-analytics');
    const tabs = [...$('tabs').querySelectorAll('[role="tab"]')];
    function loadMetadata() {
        if (!metadata) status('coverage','Loading historical coverage…');
        void getData().catch(error => {
            status('coverage',error.message,true);
            if (!metadata) status('versions-status','Saved uploads could not be loaded.',true);
        });
    }
    function selectAnalyticsTab(next) {
        if (next.getAttribute('aria-selected') === 'true') return;
        for (const tab of tabs) {
            const selected = tab === next;
            tab.classList.toggle('active', selected);
            tab.setAttribute('aria-selected', String(selected));
            tab.tabIndex = selected ? 0 : -1;
            document.getElementById(tab.getAttribute('aria-controls')).hidden = !selected;
        }
        const active = workspace.classList.contains('active');
        window.HealthIntelMonthlyUpdates?.setActive(next === $('tab-training') && active);
        if (active && next !== $('tab-predictive')) loadMetadata();
    }
    tabs.forEach((tab, index) => {
        tab.addEventListener('click', () => selectAnalyticsTab(tab));
        tab.addEventListener('keydown', event => {
            const destinations = {ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1};
            if (!Object.hasOwn(destinations, event.key)) return;
            event.preventDefault();
            const next = tabs[destinations[event.key]];
            selectAnalyticsTab(next);
            next.focus();
        });
    });
    document.addEventListener('DOMContentLoaded', () => {
        if (location.hash !== '#view-admin-training') return;
        selectAnalyticsTab($('tab-training'));
        history.replaceState(history.state, '', '#view-admin-analytics');
    });
    window.HealthIntelAdminAnalytics = {
        openTab(name, period) {
            const tab = $('tab-' + name);
            selectAnalyticsTab(tab);
            const panel = document.getElementById(tab.getAttribute('aria-controls'));
            if (name === 'training') window.HealthIntelMonthlyUpdates?.openReports(period);
            panel.focus();
        },
        activate(view) {
            const analytics = view === 'view-admin-analytics';
            window.HealthIntelMonthlyUpdates?.setActive(analytics && $('tab-training').getAttribute('aria-selected') === 'true');
            if (!analytics && view !== 'view-admin-heatmap') return;
            workspace.closest('.admin-page-scroll')?.scrollTo(0, 0);
            if (!analytics) return;
            if ($('tab-predictive').getAttribute('aria-selected') !== 'true') loadMetadata();
        }
    };
})();
