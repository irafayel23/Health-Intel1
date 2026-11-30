(() => {
    const section = document.querySelector('[data-case-heatmap]');
    if (!section) return;

    const role = section.dataset.caseHeatmap;
    const endpoint = (window.HealthIntel?.apiOrigin || 'http://localhost:3000') + '/api/' + role + '/analytics/heatmap';
    const container = section.querySelector('.case-heatmap-canvas');
    const output = section.querySelector('[data-map-status]');
    const filters = Object.fromEntries([...section.querySelectorAll('[data-map-filter]')].map(control =>
        [control.dataset.mapFilter, control]));
    const monthFormat = new Intl.DateTimeFormat('en-PH', {month:'long', year:'numeric', timeZone:'UTC'});
    const monthNames = new Intl.DateTimeFormat('en-PH', {month:'long', timeZone:'UTC'});
    const counts = new Intl.NumberFormat('en-PH');
    const months = Array.from({length:12}, (_, index) =>
        [String(index + 1).padStart(2, '0'), monthNames.format(Date.UTC(2020, index, 1))]);
    let options, map, layers, request, leafletRequest;

    function node(tag, text) {
        const element = document.createElement(tag);
        if (text != null) element.textContent = text;
        return element;
    }

    function status(text, error = false) {
        output.textContent = text;
        output.dataset.error = String(error);
    }

    function setOptions(control, entries, selected = control.value) {
        control.replaceChildren(...entries.map(([value, label]) => new Option(label, value)));
        control.value = entries.some(([value]) => value === selected) ? selected : entries[0][0];
        control.disabled = false;
    }

    function updateMonths(selected) {
        const available = months.filter(([month]) => filters.year.value + '-' + month <= options.current);
        setOptions(filters.month, available, selected);
    }

    async function getData(part, signal) {
        const response = await fetch(endpoint + part, {signal, cache:'no-store'});
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) throw Error(result.error || 'Case counts could not load. Reopen Heatmap Cases to retry.');
        return result.data;
    }

    function leaflet() {
        if (window.L) return window.L;
        if (!leafletRequest) {
            leafletRequest = new Promise((resolve, reject) => {
                const script = node('script');
                script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
                const unavailable = () => {
                    clearTimeout(timer);
                    script.remove();
                    reject(Error('Map could not load. Reopen Heatmap Cases to retry.'));
                };
                const timer = setTimeout(unavailable, 10000);
                script.onload = () => {clearTimeout(timer); resolve(window.L);};
                script.onerror = unavailable;
                document.head.append(script);
            }).catch(error => {leafletRequest = null; throw error;});
        }
        return leafletRequest;
    }

    async function draw(result, signal) {
        const [L, response] = await Promise.all([
            leaflet(), fetch('assets/img/maps/murcia-pilot-barangays.geojson', {signal})
        ]);
        if (!response.ok) throw Error('Map boundaries could not load.');
        const geo = await response.json();
        if (signal.aborted) return;

        container.hidden = false;
        if (!map) {
            map = L.map(container);
            const fullscreen = window.HealthIntelMapFullscreen.bind(container, () => map.invalidateSize({animate:false}));
            L.DomEvent.disableClickPropagation(fullscreen.controls);
            L.DomEvent.disableScrollPropagation(fullscreen.controls);
            L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
                attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom:19
            }).addTo(map);
            map.attributionControl.addAttribution('Barangay boundaries: NAMRIA/PSA via OCHA COD-AB');
        }

        const [year, month] = result.period.split('-').map(Number);
        const period = monthFormat.format(Date.UTC(year, month - 1, 1));
        const byPlace = new Map(result.rows.map(row => [row.barangay, row]));
        const markers = L.layerGroup();
        const size = container.clientWidth < 600 ? 48 : 64;
        const boundaries = L.geoJSON(geo, {
            filter: feature => byPlace.has(feature.properties.name),
            style: {color:'#334c79', weight:1.5, dashArray:'5 4', fillOpacity:.05},
            interactive: false,
            onEachFeature: (feature, layer) => {
                const row = byPlace.get(feature.properties.name);
                const count = row.cases == null ? 'No confirmed count' : counts.format(row.cases) + (row.cases === 1 ? ' case' : ' cases');
                const icon = window.HealthIntelMapDetails.marker({activity:{observed_cases:row.cases}}, false);
                const marker = L.marker(layer.getBounds().getCenter(), {
                    icon:L.divIcon({className:'heatmap-summary-marker', html:icon, iconSize:[size,size], iconAnchor:[size/2,size/2]}),
                    title:row.barangay + ': ' + count
                }).addTo(markers);
                marker.bindTooltip(node('span', row.barangay), {
                    permanent:true, direction:'bottom', offset:[0,size/2 - 3], className:'case-heatmap-place'
                });
                const details = node('div');
                details.append(node('strong', row.barangay), node('p', count + ' · ' + period), node('p', row.status));
                marker.bindPopup(details, {offset:[0,-size/2]});
            }
        });
        layers = L.layerGroup([boundaries, markers]).addTo(map);
        map.invalidateSize({pan:false});
        const bounds = boundaries.getBounds();
        if (bounds.isValid()) map.fitBounds(bounds, {padding:[32,40], maxZoom:14, animate:false});
        else map.setView([10.612, 123.0483], 12);
    }

    async function load() {
        request?.abort();
        const controller = new AbortController();
        request = controller;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]);
        status('Loading recorded case counts…');
        if (layers) {
            map.closePopup();
            map.stop();
            layers.remove();
            layers = null;
        }
        try {
            if (!options) {
                const data = await getData('/options', signal);
                if (signal.aborted) return;
                options = data;
                const year = Number(data.current.slice(0,4));
                setOptions(filters.year, Array.from({length:year - 2023 + 1}, (_, index) =>
                    [String(year - index), String(year - index)]));
                updateMonths(data.current.slice(5));
                setOptions(filters.disease, [['all','All study diseases'], ...data.diseases.map(name => [name,name])]);
                setOptions(filters.barangay, [['all','All barangays'], ...data.barangays.map(name => [name,name])]);
            }
            const params = new URLSearchParams({
                period:filters.year.value + '-' + filters.month.value,
                disease:filters.disease.value, barangay:filters.barangay.value
            });
            const result = await getData('?' + params, signal);
            if (signal.aborted) return;
            const known = result.rows.filter(row => row.cases != null);
            const summary = !known.length ? 'No confirmed counts' :
                counts.format(known.reduce((sum, row) => sum + row.cases, 0)) + ' recorded cases';
            const label = result.source + ' · ' + result.period + ' · ' + summary;
            status(label);
            try {
                await draw(result, signal);
            } catch (error) {
                if (controller.signal.aborted) return;
                container.hidden = true;
                status(label + ' · ' + error.message, true);
            }
        } catch (error) {
            if (!controller.signal.aborted) status(error.message, true);
        }
    }

    filters.year.addEventListener('change', () => {updateMonths(); void load();});
    for (const key of ['month', 'disease', 'barangay']) filters[key].addEventListener('change', () => void load());
    const active = () => role === 'admin' ? section.classList.contains('active') : !section.classList.contains('hidden');
    let visible = false;
    function syncVisibility() {
        const next = active();
        if (next === visible) return;
        visible = next;
        if (visible) void load();
        else request?.abort();
    }
    new MutationObserver(syncVisibility).observe(section, {attributes:true, attributeFilter:['class']});
    syncVisibility();
})();
