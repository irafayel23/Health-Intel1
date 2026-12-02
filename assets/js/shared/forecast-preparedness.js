(() => {
    'use strict';

    const endpoint = role => (window.HealthIntel?.apiOrigin || location.origin) + '/api/' + role + '/operational-predictions';
    async function request(role, path, body) {
        const res = await fetch(endpoint(role) + path, {
            cache: 'no-store',
            ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        });
        const result = await res.json();
        if (!res.ok || !result.success) throw Error(result.error || 'The forecast workflow is unavailable.');
        return result.data;
    }
    function el(tag, text, className) {
        const node = document.createElement(tag);
        if (text !== undefined) node.textContent = text;
        if (className) node.className = className;
        return node;
    }
    function status() {
        const node = el('p', undefined, 'forecast-info');
        node.setAttribute('role', 'status');
        return node;
    }
    async function rates(host, role, target, disease, places, mean, table) {
        host.replaceChildren(el('h3', 'Predicted cases per 1,000 residents'));
        const feedback = status();
        host.append(feedback);
        feedback.textContent = 'Checking approved population figures…';
        try {
            const data = await request(role, '/population?target=' + encodeURIComponent(target));
            if (!host.isConnected) return;
            feedback.textContent = disease + ' · ' + target + ' · Expected cases ÷ approved population × 1,000';
            const rows = places.map(place => {
                const pop = data[target][place];
                const value = mean(place);
                const rate = pop && Number.isFinite(value) ? (1000 * value / pop.residents).toLocaleString('en-PH', { maximumSignificantDigits: 4 }) : 'Unavailable';
                return [place, rate, pop ? pop.residents.toLocaleString('en-PH') : 'Unavailable',
                    pop ? pop.source + ' · ' + pop.asOf : 'No approved figure for this month'];
            });
            host.append(table(['Barangay','Expected cases per 1,000','Residents','Approved source'], rows, {scroll:'Barangay population rates'}).wrap);
        } catch (error) {
            if (host.isConnected) feedback.textContent = 'Population comparison unavailable. ' + error.message;
        }
    }

    const population = document.getElementById('forecast-population-admin');
    if (population) {
        const form = population.querySelector('form');
        const message = population.querySelector('[role="status"]');
        form.onsubmit = async event => {
            event.preventDefault();
            const fields = new FormData(form);
            const submit = form.querySelector('button[type="submit"]');
            submit.disabled = true;
            try {
                await request('admin', '/population', { barangay: fields.get('barangay'), asOf: fields.get('asOf'),
                    residents: Number(fields.get('residents')), source: fields.get('source'), acknowledged: fields.has('acknowledged') });
                message.textContent = 'Approved population saved for ' + fields.get('barangay') + '.';
                form.reset();
            } catch (error) {
                message.textContent = error.message;
            } finally {
                submit.disabled = false;
            }
        };
    }
    window.HealthIntelForecastPopulation = { rates };
})();
