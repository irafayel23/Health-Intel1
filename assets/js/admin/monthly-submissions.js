(() => {
    const byId = id => document.getElementById(id);
    const view = byId('view-report-management');
    const month = byId('admin-monthly-inbox-month');
    const body = byId('admin-monthly-inbox-rows');
    const table = byId('admin-monthly-inbox-table');
    const status = byId('admin-monthly-inbox-status');
    const review = byId('admin-monthly-inbox-review');
    let requestId = 0;

    function refreshCalendar() {
        const today = HealthIntelDate.todayInManila();
        const [year, current, day] = today.split('-').map(Number);
        const finalDay = new Date(Date.UTC(year, current, 0)).getUTCDate();
        month.max = today.slice(0, 7);
        if (!month.value) {
            month.value = day === finalDay ? month.max
                : new Date(Date.UTC(year, current - 2, 1)).toISOString().slice(0, 7);
        }
    }

    async function refresh() {
        const id = ++requestId;
        refreshCalendar();
        body.replaceChildren();
        table.hidden = true;
        status.dataset.error = 'false';
        review.disabled = true;
        if (!month.value || !month.validity.valid) {
            status.textContent = 'Choose an available reporting month.';
            return;
        }
        status.textContent = 'Loading monthly submissions…';
        try {
            const response = await fetch('/api/admin/reports/monthly-submissions?' + new URLSearchParams({month:month.value}));
            const result = await response.json();
            if (id !== requestId) return;
            if (!response.ok) throw Error(result.error || 'Monthly submissions unavailable.');
            review.disabled = !result.closed;
            const labels = {confirmed:'Confirmed by Admin',submitted:'Submitted',changed:'Cases changed · Needs review',
                unsubmitted:result.can_submit ? 'Awaiting BHW submission' : 'Open for review'};
            const format = new Intl.DateTimeFormat('en-PH', {dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Manila'});
            for (const row of result.data) {
                const tr = document.createElement('tr');
                tr.className = 'border-b border-slate-200 dark:border-slate-700';
                const pending = row.pending ? ' · ' + row.pending + ' pending classification' : '';
                const last = row.submitted_at ? format.format(new Date(row.submitted_at)) : '—';
                [row.barangay, labels[row.status]+pending, row.submitted_total ?? '—', row.total, last].forEach((value, i) => {
                    const cell = document.createElement(i === 0 ? 'th' : 'td');
                    if (i === 0) cell.scope = 'row';
                    cell.className = 'p-3';
                    cell.textContent = value;
                    tr.append(cell);
                });
                body.append(tr);
            }
            table.hidden = false;
            status.textContent = result.can_submit
                ? result.data.filter(row => row.submitted_at && row.status !== 'changed').length +
                    ' of ' + result.data.length + ' barangays have a current BHW submission.' +
                    (result.closed ? '' : ' Admin confirmation opens after the month closes.')
                : 'Counts so far. BHW submission opens on the last day of the month. Admin confirmation opens after the month closes.';
        } catch (error) {
            if (id === requestId) {
                status.textContent = error.message;
                status.dataset.error = 'true';
            }
        }
    }
    month.addEventListener('change', refresh);
    byId('admin-monthly-inbox-refresh').addEventListener('click', refresh);
    review.addEventListener('click', () => window.HealthIntelAdminAnalytics?.openTab('reports', month.value));
    const open = () => view.classList.contains('active') || location.hash === '#view-report-management';
    new MutationObserver(() => { if (open()) refresh(); }).observe(view, {attributes:true, attributeFilter:['class']});
    if (open()) refresh();
})();
