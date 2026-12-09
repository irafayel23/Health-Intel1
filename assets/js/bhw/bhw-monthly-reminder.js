(() => {
    const byId = id => document.getElementById(id);
    const reminder = byId('bhw-monthly-reminder');
    const input = byId('bhw-monthly-period');
    const monthly = byId('bhw-monthly-mode');
    const daily = byId('bhw-daily-mode');
    const panel = byId('bhw-monthly-panel');
    const alert = byId('bhw-monthly-alert');
    const summary = byId('bhw-monthly-summary');
    const status = byId('bhw-monthly-status');
    const section = byId('bhw-monthly-confirm');
    const check = byId('bhw-monthly-reviewed');
    const send = byId('bhw-monthly-send');
    const breakdown = byId('bhw-monthly-breakdown');
    const endpoint = '/api/bhw/reports/monthly-submission';
    const monthLabel = value => new Intl.DateTimeFormat('en-PH', {month:'long', year:'numeric', timeZone:'UTC'}).format(new Date(value+'-01T00:00:00Z'));
    const timestamp = value => new Intl.DateTimeFormat('en-PH', {dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Manila'}).format(new Date(value));
    let requestId = 0;
    let alertId = 0;
    let report = null;
    let alertMonth = '';
    let saving = false;

    function calendar() {
        const today = HealthIntelDate.todayInManila();
        const [year, month, day] = today.split('-').map(Number);
        const prior = new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
        const finalDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
        return {current: today.slice(0, 7), prior, reviewWindow: day >= finalDay - 6, lastDay: day === finalDay};
    }

    async function request(selected, payload) {
        const options = payload ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)} : {};
        const response = await fetch(endpoint + (payload ? '' : '?' + new URLSearchParams({month:selected})), options);
        const result = await response.json();
        if (!response.ok) throw Error(result.error || 'Monthly report unavailable.');
        return result;
    }

    function setAlert(text, help, selected = '') {
        alertMonth = selected;
        alert.hidden = reminder.hidden = byId('bhw-monthly-badge').hidden = !selected;
        alert.textContent = [text, help].filter(Boolean).join(' ');
        byId('bhw-monthly-reminder-title').textContent = text;
        byId('bhw-monthly-reminder-date').textContent = help;
    }

    async function refreshAlert() {
        const id = ++alertId;
        const {current, prior, reviewWindow, lastDay} = calendar();
        input.max = current;
        if (lastDay) {
            try {
                const report = await request(current);
                if (id !== alertId) return;
                if (report.status === 'unsubmitted' || report.status === 'changed') {
                    const title = monthLabel(current) + (report.status === 'changed' ? ' report changed.' : ' monthly report is due today.');
                    const help = report.pending ? 'Resolve pending classifications before submitting.' : 'Review the latest totals before submitting.';
                    setAlert(title, help, current);
                    return;
                }
            } catch {
                if (id !== alertId) return;
            }
        }
        if (prior >= input.min) {
            try {
                const previous = await request(prior);
                if (id !== alertId) return;
                if (previous.status === 'changed') {
                    setAlert(monthLabel(prior) + ' report changed.', 'Review the updated totals.', prior);
                    return;
                }
                if (previous.status === 'unsubmitted') {
                    const help = previous.pending ? 'Resolve pending classifications before submitting.' : 'Review the final totals before submitting.';
                    setAlert(monthLabel(prior) + ' monthly report is awaiting submission.', help, prior);
                    return;
                }
            } catch {
                if (id !== alertId) return;
            }
        }
        if (reviewWindow && !lastDay) setAlert('Review the ' + monthLabel(current) + ' monthly report.', 'You can submit it on the last day of the month.', current);
        else setAlert('', '');
    }

    function appendRow(values, options = {}) {
        const row = document.createElement('tr');
        values.forEach((value, index) => {
            const cell = document.createElement(index === 0 ? 'th' : 'td');
            if (index === 0) cell.scope = 'row';
            cell.textContent = value;
            row.append(cell);
        });
        if (options.empty) row.firstElementChild.colSpan = 4;
        return row;
    }

    function updateSend() {
        send.disabled = saving || !breakdown.open || !check.checked || section.hidden;
    }

    function render(reportData) {
        report = reportData;
        summary.hidden = false;
        byId('bhw-monthly-total').textContent = report.total;
        byId('bhw-monthly-pending').textContent = report.pending;
        byId('bhw-monthly-other').textContent = report.other;
        byId('bhw-monthly-rows').replaceChildren(...Object.entries(report.counts).map(entry => appendRow(entry)));
        const days = report.days.map(({date,total,pending,other}) => appendRow([HealthIntelDate.formatCaseDate(date),total,pending,other]));
        byId('bhw-monthly-day-rows').replaceChildren(...(days.length ? days : [appendRow(['No cases recorded for this month.'], {empty:true})]));
        const submitted = report.status === 'submitted';
        const confirmed = report.status === 'confirmed';
        const changed = report.status === 'changed';
        const label = report.barangay + ' · ' + monthLabel(report.month) + ' · ';
        if (confirmed) status.textContent = label + 'Confirmed by Admin.';
        else if (submitted) status.textContent = label + 'Submitted ' + timestamp(report.submitted_at) + ' · Awaiting Admin confirmation.';
        else if (!report.can_submit) status.textContent = label + 'Review the case totals. Submission opens on the last day of this month.';
        else if (report.pending) status.textContent = label + 'Resolve the pending classifications before submitting.';
        else if (changed) status.textContent = label + 'The report changed. Review the latest totals before resubmitting.';
        else status.textContent = label + 'Review the case totals before submitting.';
        section.hidden = !report.can_submit || Boolean(report.pending) || submitted || confirmed;
        send.textContent = changed ? 'Resubmit Monthly Report' : 'Submit Monthly Report';
        updateSend();
    }

    async function loadReport(message = '') {
        const id = ++requestId;
        report = null;
        check.checked = false;
        breakdown.open = false;
        section.hidden = summary.hidden = true;
        updateSend();
        input.max = calendar().current;
        if (!input.value || !input.validity.valid) {
            status.textContent = 'Choose an available reporting month.';
            return;
        }
        status.textContent = 'Loading month totals…';
        try {
            const result = await request(input.value);
            if (id !== requestId) return;
            render(result);
            if (message) status.textContent = message + ' ' + status.textContent;
        } catch (error) {
            if (id === requestId) status.textContent = error.message;
        }
    }

    function showMonthly(selected) {
        if (saving) return;
        if (selected) input.value = selected;
        else if (!input.value) input.value = alertMonth || calendar().current;
        daily.setAttribute('aria-pressed', 'false');
        monthly.setAttribute('aria-pressed', 'true');
        byId('bhw-daily-panel').hidden = true;
        panel.hidden = false;
        loadReport();
    }

    daily.addEventListener('click', () => {
        daily.setAttribute('aria-pressed', 'true');
        monthly.setAttribute('aria-pressed', 'false');
        byId('bhw-daily-panel').hidden = false;
        panel.hidden = true;
    });
    monthly.addEventListener('click', () => {
        if (panel.hidden) showMonthly(alertMonth);
    });
    alert.addEventListener('click', () => { showMonthly(alertMonth); input.focus(); });
    byId('bhw-open-monthly-report').addEventListener('click', () => {
        if (byId('view-reports').classList.contains('hidden')) document.querySelector('.nav-menu [data-target="view-reports"]')?.click();
        showMonthly(alertMonth);
        input.focus();
    });
    input.addEventListener('change', () => loadReport());
    byId('bhw-monthly-refresh').addEventListener('click', () => loadReport());
    breakdown.addEventListener('toggle', () => {
        if (!breakdown.open) check.checked = false;
        updateSend();
    });
    check.addEventListener('change', updateSend);
    send.addEventListener('click', async () => {
        if (send.disabled || !report) return;
        const {month, digest} = report;
        saving = input.disabled = byId('bhw-monthly-refresh').disabled = true;
        updateSend();
        try {
            const saved = await request(month, {month, digest, reviewed:true});
            render(saved);
            if (saved.status === 'changed') {
                check.checked = false;
                status.textContent = 'The case totals changed during submission. Review them again.';
            }
            await refreshAlert();
        } catch (error) {
            await loadReport(error.message);
        } finally {
            saving = input.disabled = byId('bhw-monthly-refresh').disabled = false;
            updateSend();
        }
    });

    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAlert(); });
    window.addEventListener('focus', refreshAlert);
    window.setInterval(() => { if (!document.hidden) refreshAlert(); }, 60000);
    refreshAlert();
})();
