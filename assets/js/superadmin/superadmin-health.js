// System Health uses the same readiness checks as the application deployment.
let systemHealthRequest;

function renderSystemMetrics(result) {
    const data = result?.success ? result.data : null;
    const uptime = data?.uptime;
    const hours = Math.floor(uptime / 3600);
    const minutes = Math.floor((uptime % 3600) / 60);
    document.getElementById('stat-uptime').textContent = !Number.isFinite(uptime) ? '—' :
        uptime < 60 ? '< 1m' : hours ? hours + 'h ' + minutes + 'm' : minutes + 'm';
    document.getElementById('stat-db-size').textContent = data?.db_size == null ? '—' : data.db_size + ' MB';
    document.getElementById('sys-status-text').textContent = data
        ? 'API and database responded.'
        : 'Connection could not be verified.';
    if (data) document.getElementById('stat-total-logs').innerText = data.total_logs;
}

async function loadSystemHealth(overviewResult) {
    if (overviewResult !== undefined) {
        renderSystemMetrics(overviewResult);
        return;
    }
    if (systemHealthRequest) return systemHealthRequest;

    const button = document.getElementById('health-refresh');
    const title = document.getElementById('health-summary-title');
    const origin = window.HealthIntel?.apiOrigin || 'http://localhost:3000';
    const setState = (id, state, text) => {
        const node = document.getElementById(id);
        node.dataset.state = state;
        node.textContent = text;
    };
    const fetchJson = async (route, allowUnavailable = false) => {
        const response = await fetch(origin + route, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
        if (!response.ok && !(allowUnavailable && response.status === 503)) throw Error('Unavailable');
        return response.json();
    };

    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    title.textContent = 'Checking services…';
    title.dataset.state = 'unknown';
    systemHealthRequest = Promise.allSettled([
        fetchJson('/readyz', true),
        fetchJson('/api/superadmin/health')
    ]).then(([readiness, diagnostics]) => {
        const report = readiness.value;
        const checks = report?.checks;
        const verified = ['ready', 'unavailable'].includes(report?.status) &&
            typeof checks?.database === 'boolean' && typeof checks?.forecast_assets === 'boolean';
        const metrics = diagnostics.value?.success === true ? diagnostics.value : null;

        renderSystemMetrics(metrics);
        setState('status-api', verified || metrics ? 'ok' : 'unknown', verified || metrics ? 'Responding' : 'Not verified');
        setState('status-db', verified ? checks.database ? 'ok' : 'issue' : 'unknown',
            verified ? checks.database ? 'Connected' : 'Check failed' : 'Not verified');
        setState('status-forecast', verified ? checks.forecast_assets ? 'ok' : 'issue' : 'unknown',
            verified ? checks.forecast_assets ? 'Available' : 'Check failed' : 'Not verified');

        const summary = !verified ? 'Readiness could not be verified' :
            checks.database && checks.forecast_assets ? 'All service checks passed' : 'A service needs attention';
        setState('health-summary-title', !verified ? 'unknown' : report.status === 'ready' ? 'ok' : 'issue', summary);
        const checkedAt = document.getElementById('health-checked-at');
        const now = new Date();
        checkedAt.dateTime = now.toISOString();
        const stamp = now.toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila' });
        checkedAt.textContent = (verified ? 'Last checked ' : 'Last attempt ') + stamp + ' PHT';
    }).finally(() => {
        button.disabled = false;
        button.removeAttribute('aria-busy');
        systemHealthRequest = null;
    });
    return systemHealthRequest;
}

      function restartServices() {
        return Swal.fire({showCloseButton:true, closeButtonAriaLabel:"Close dialog",
          title: "Manual server restart",
          text: "Restarting from this dashboard is unavailable. On the server computer, stop the backend with Ctrl+C in its terminal, then run npm start from the server folder. Current requests will be interrupted while the backend restarts.",
          icon: "info",
          confirmButtonText: "Understood"
        });
      }
