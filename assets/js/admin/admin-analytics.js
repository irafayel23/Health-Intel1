(() => {
    const $ = id => document.getElementById('aa-' + id);
    if (!$('tabs')) return;
    const endpoint = () => (window.HealthIntel?.apiOrigin || 'http://localhost:3000') + '/api/admin/analytics';
    const fmt = value => value == null ? '—' : Number(value).toLocaleString('en-PH', {maximumFractionDigits: 1});
    let metadata, dataRequest, preview, savingUpload = false;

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
        $('dataset-summary').replaceChildren(...[['Historical coverage', monthSpan(history.first, history.last)], ['Cases', fmt(history.cases)], ['Forecast coverage', data.diseases.length+' diseases · '+data.barangays.length+' barangays']].map(([label,value]) => {
            const group = node('div'); group.append(node('dt',label),node('dd',value)); return group;
        }));
        const confirmed = d.reportingUnavailable ? 'Confirmation history is unavailable.' :
            d.latestConfirmed ? 'Operational reports · ' + readableMonth(d.latestConfirmed, 'long') + (data.operationalConfirmation ? ' · ' + data.operationalConfirmation.confirmedBarangays + '/7 barangays confirmed' : '') : 'No confirmed operational reports yet.';
        const complete = d.latestComplete ? 'Latest fully confirmed month: ' + readableMonth(d.latestComplete, 'long') :
            d.latestConfirmed && 'No month has all seven barangays confirmed.';
        const operationalCoverage = coverageLine(d);
        const completeAlreadyShown = d.latestConfirmed === d.latestComplete && data.operationalConfirmation?.confirmedBarangays === 7;
        const coverage = [confirmed, !completeAlreadyShown && complete, operationalCoverage].filter(Boolean);
        $('coverage').replaceChildren(...coverage.map(line => node('span', line)));
        rows($('versions'), data.versions.map(v => [v.label, monthSpan(v.first, v.last), fmt(v.cases), v.trainingRange ? v.trainingRange.months + ' complete months' : 'Needs 45 complete months in a row', new Date(v.created_at).toLocaleString('en-PH', {timeZone:'Asia/Manila'})]));
        $('versions-table').hidden = !data.versions.length;
        status('versions-status', data.versions.length ? '' : 'No uploads yet. Choose Upload CSV to get started.');
    }
    async function getData(force = false) {
        if (metadata && !force) return metadata;
        if (force && dataRequest) await dataRequest.catch(() => {});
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
    const uploadDialog = $('upload-dialog');
    const uploadButton = $('upload');
    const uploadInput = $('upload-file');
    const uploadErrors = $('upload-errors');
    const saveButton = $('save');
    const useUpload = $('use-upload');

    function syncPreviewButtons() {
        saveButton.disabled = !preview || savingUpload;
        $('preview-close').disabled = savingUpload;
        $('preview-cancel').disabled = savingUpload;
    }

    function showUploadError(message) {
        const list = node('ul');
        for (const line of message.split('\n').filter(Boolean)) list.append(node('li', line));
        uploadErrors.replaceChildren(node('strong', 'CSV needs attention'), list);
        uploadErrors.hidden = false;
    }

    uploadButton.addEventListener('click', () => uploadInput.click());
    uploadInput.addEventListener('change', async () => {
        const file = uploadInput.files[0];
        uploadInput.value = '';
        if (!file || uploadButton.disabled || uploadDialog.open) return;

        useUpload.hidden = true;
        delete useUpload.dataset.version;
        uploadErrors.hidden = true;
        uploadErrors.replaceChildren();
        uploadButton.disabled = true;
        status('upload-status', 'Checking CSV…');
        try {
            if (!/\.csv$/i.test(file.name)) throw Error('Choose a file with a .csv extension.');
            if (!file.size) throw Error('The CSV file is empty.');
            if (file.size > 256000) throw Error('This CSV is larger than 250 KB. Choose a smaller file.');
            const text = await file.text();
            const result = await request('/datasets/preview', {method:'POST', headers:{'Content-Type':'text/csv'}, body:text});
            const sample = table(['Month','Barangay','Disease','Cases'], result.sample.map(row => [row.Date,row.Barangay,row.Disease,fmt(row.Cases)]));
            $('preview-file').textContent = file.name;
            $('preview-totals').textContent = 'Validation passed · '+fmt(result.rows)+' rows · '+fmt(result.cases)+' cases';
            $('preview-coverage').textContent = [
                coverageLine(result),
                result.trainingRange ? 'Eligible for a SARIMA preview.' : 'Training needs 45 complete months in a row.'
            ].filter(Boolean).join(' · ');
            $('preview-sample-note').textContent = result.sample.length < result.rows
                ? 'Showing the first '+fmt(result.sample.length)+' validated rows.'
                : 'Showing all '+fmt(result.rows)+' validated rows.';
            $('upload-sample').replaceChildren(sample);
            preview = {id:result.id, text};
        } catch (error) {
            showUploadError(error.message);
        } finally {
            uploadButton.disabled = false;
            status('upload-status', '');
        }

        if (preview && uploadButton.getClientRects().length) {
            status('preview-status', '');
            syncPreviewButtons();
            uploadButton.focus();
            uploadDialog.showModal();
        } else {
            preview = null;
        }
    });

    function dismissPreview() {
        uploadDialog.close();
        preview = null;
        $('upload-sample').replaceChildren();
        syncPreviewButtons();
    }

    for (const id of ['preview-close', 'preview-cancel']) {
        $(id).addEventListener('click', dismissPreview);
    }
    uploadDialog.addEventListener('cancel', event => {
        event.preventDefault();
        if (!savingUpload) dismissPreview();
    });

    saveButton.addEventListener('click', async () => {
        if (!uploadDialog.open || !preview || savingUpload) return;
        const checked = preview;
        savingUpload = true;
        syncPreviewButtons();
        status('preview-status', 'Saving dataset version…');
        try {
            const saved = await request('/datasets/save?preview='+encodeURIComponent(checked.id), {
                method:'POST', headers:{'Content-Type':'text/csv'}, body:checked.text
            });
            dismissPreview();
            status('upload-status', saved.label+' is saved.');
            void getData(true).then(data => {
                const version = data.versions.find(item => item.id === saved.id);
                if (uploadButton.disabled || uploadDialog.open || $('upload-status').textContent !== saved.label+' is saved.') return;
                if (version?.trainingRange) {
                    useUpload.dataset.version = version.id;
                    useUpload.hidden = false;
                } else if (version) {
                    status('upload-status', saved.label+' is saved. Training needs 45 complete months in a row.');
                }
            }).catch(error => status('versions-status', error.message, true));
        } catch (error) {
            status('preview-status', error.message+' Close the preview and select the file again to retry.', true);
        } finally {
            preview = null;
            savingUpload = false;
            syncPreviewButtons();
        }
    });
    useUpload.addEventListener('click', () => {
        window.HealthIntelMonthlyUpdates?.useUploadedDataset(useUpload.dataset.version);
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
    const guides = {
      "training": [
        "Model training",
        "Choose Confirmed reports to prepare an official forecast, or Uploaded CSV to test a saved dataset. Review the completed run in Training Results."
      ],
      "source": [
        "Training data",
        "Confirmed reports use monthly totals that Admin reviewed for all seven barangays. Uploaded CSV runs fit SARIMA from scratch and produce a preview."
      ],
      "upload": [
        "Uploaded dataset",
        "Choose a saved CSV with at least 45 consecutive complete months for all seven barangays and ten study diseases."
      ],
      "start": [
        "History starts",
        "This is the first month of case counts the model uses. Use 45-month range to fill the earliest month needed for the minimum range."
      ],
      "cutoff": [
        "Last completed month",
        "This is the final month of case counts included in training. For confirmed reports, the forecast starts the following month."
      ],
      "first": [
        "First prediction month",
        "For an uploaded CSV, choose one or two months after the cutoff. The preview displays three months starting at your chosen month."
      ],
      "period": [
        "Prediction period",
        "This is the three-month window the model will estimate. For example, a confirmed January cutoff produces February through April."
      ],
      "worker": [
        "Training worker",
        "Ready means the service can accept a run. The system checks the selected data and dates when you start training. Training Results shows progress."
      ],
      "reports": [
        "Barangay reports",
        "Choose a completed month. Review each barangay, resolve pending condition classifications, and confirm the totals, including genuine zero counts. Official training needs 45 consecutive complete months."
      ],
      "results": [
        "Training results",
        "Open Review version to see the forecast dates, case estimates and historical accuracy. 80/20 is the primary historical test. 70/30 is an additional test. Eligible official runs can also prepare COM-Poisson probabilities."
      ],
      "published": [
        "Prediction versions",
        "Browse previously published forecasts, saved drafts and the study preview. To make an eligible forecast active for Admin and MHO, open Training Results and review the version there."
      ]
    };
    workspace.addEventListener('click', event => {
        const button = event.target.closest('[data-aa-help]');
        if (!button) return;
        const [title, copy] = guides[button.dataset.aaHelp];
        $('help-title').textContent = title;
        $('help-copy').textContent = copy;
        $('help-dialog').showModal();
    });
    const tabs = [...$('tabs').querySelectorAll('[role="tab"]')];
    function loadMetadata() {
        if (!metadata) status('coverage','Loading historical coverage…');
        void getData().catch(error => {
            status('coverage',error.message,true);
            if (!metadata) status('versions-status','Saved uploads could not be loaded.',true);
        });
    }
    function syncMonthlyActivity(tab, active) {
        const reporting = tab === $('tab-reports');
        const monthly = reporting || tab === $('tab-training') || tab === $('tab-results');
        window.HealthIntelMonthlyUpdates?.setActive(active && monthly, !reporting);
    }
    function selectAnalyticsTab(next, period) {
        if (next.getAttribute('aria-selected') === 'true') {
            if (next === $('tab-reports') && period) window.HealthIntelMonthlyUpdates?.openReports(period);
            return;
        }
        for (const tab of tabs) {
            const selected = tab === next;
            tab.classList.toggle('active', selected);
            tab.setAttribute('aria-selected', String(selected));
            tab.tabIndex = selected ? 0 : -1;
            document.getElementById(tab.getAttribute('aria-controls')).hidden = !selected;
        }
        const active = workspace.classList.contains('active');
        syncMonthlyActivity(next, active);
        if (!active) return;
        if (next === $('tab-reports')) window.HealthIntelMonthlyUpdates?.openReports(period);
        if (next === $('tab-training') || next === $('tab-results') || next === $('tab-predictions')) loadMetadata();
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
    function showManagement() {
        if (!workspace.classList.contains('active')) window.switchMainView('view-admin-analytics', 'nav-admin-analytics');
    }
    window.HealthIntelAdminAnalytics = {
        openTab(name, period) {
            const section = name === 'datasets' ? 'training' : name === 'training' && period ? 'reports' : name;
            const tab = $('tab-' + section);
            if (!tabs.includes(tab)) return;
            showManagement();
            selectAnalyticsTab(tab, period);
            document.getElementById(tab.getAttribute('aria-controls')).focus();
        },
        prepareUpdate(period) {
            showManagement();
            selectAnalyticsTab($('tab-training'));
            window.HealthIntelMonthlyUpdates?.setOperationalCutoff(period);
        },
        activate(view) {
            const analytics = view === 'view-admin-analytics';
            const selected = tabs.find(tab => tab.getAttribute('aria-selected') === 'true');
            syncMonthlyActivity(selected, analytics);
            if (!analytics && view !== 'view-admin-heatmap' && view !== 'view-admin-predictive') return;
            workspace.closest('.admin-page-scroll')?.scrollTo(0, 0);
            if (!analytics) return;
            if (selected === $('tab-reports')) window.HealthIntelMonthlyUpdates?.openReports();
            if (selected === $('tab-training') || selected === $('tab-results') || selected === $('tab-predictions')) loadMetadata();
        }
    };
})();
