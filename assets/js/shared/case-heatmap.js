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
    const colors = new Map([
        ['Cough', '#e53935'],
        ['URTI', '#2563eb'],
        ['Infection all types', '#138267'],
        ['ARI', '#ec8a14'],
        ['Fever unknown origin', '#8e42c7'],
        ['Hypertension', '#a53768'],
        ['Influenza', '#0696aa'],
        ['Acute Gastroenteritis', '#b8bc1d'],
        ['Vertigo', '#76493b'],
        ['All types of skin disease', '#ed66b1']
    ]);
    const views = [...section.querySelectorAll('[data-map-view]')];
    const legend = section.querySelector('[data-map-disease-legend]');
    let options, map, layers, request, leafletRequest;
    let mode = 'summary';
    let mappedRows = [];
    let hoverMarker;
    let hoverDismissed = false;

    function diseaseBands(row) {
        return [...colors].map(([disease, color]) => ({disease, color, cases:row.counts?.[disease]}))
            .filter(({cases}) => Number.isSafeInteger(cases) && cases > 0)
            .sort((first, second) => first.cases - second.cases);
    }

    function haloIcon(bands, scale) {
        const total = bands.reduce((sum, band) => sum + band.cases, 0);
        const size = Math.round(scale * (36 + 96 * Math.sqrt(total / (total + 26))));
        let edge = 0;
        const stops = bands.flatMap(({color, cases}, index) => {
            const bandStart = edge;
            edge += cases * 100 / total;
            const blend = Math.min((edge - bandStart) * .28, 3);
            const last = index === bands.length - 1;
            return [`${color}dd ${bandStart.toFixed(3)}% ${(edge - (last ? Math.max(blend, 8) : blend)).toFixed(3)}%`,
                ...(last ? [`${color}00 100%`] : [])];
        });
        const halo = node('span');
        halo.className = 'case-map-disease-halo';
        halo.style.backgroundImage = `radial-gradient(circle closest-side, ${stops.join(', ')})`;
        halo.setAttribute('aria-hidden', 'true');
        return window.L.divIcon({
            className:'case-map-halo-marker', html:halo, iconSize:[size, size], iconAnchor:[size/2, size/2]
        });
    }

    function updateView() {
        const heat = mode === 'heat';
        container.classList.toggle('case-map-heat-mode', heat);
        for (const button of views) button.setAttribute('aria-pressed', String(button.dataset.mapView === mode));
        legend.hidden = !heat || container.hidden;
        for (const {marker, summaryIcon, heatIcon} of mappedRows) {
            marker.setIcon(heat && heatIcon ? heatIcon : summaryIcon);
        }
    }

    function node(tag, text) {
        const element = document.createElement(tag);
        if (text != null) element.textContent = text;
        return element;
    }

    function swatch(color) {
        const dot = node('span');
        dot.className = 'case-map-disease-swatch';
        dot.style.backgroundColor = color;
        dot.setAttribute('aria-hidden', 'true');
        return dot;
    }

    function showDetails(marker, row, count, period, disease, bands) {
        const panel = node('article');
        panel.className = 'case-map-popup-details';
        const header = node('header');
        header.className = 'case-map-popup-heading';
        const total = node('p', count);
        total.className = 'case-map-popup-total';
        const scope = node('p');
        scope.className = 'case-map-popup-scope';
        if (colors.has(disease)) scope.append(swatch(colors.get(disease)));
        scope.append(node('span', disease === 'all' ? 'All study diseases' : disease));
        const status = node('span', row.status);
        status.className = 'case-map-popup-status';
        header.append(node('h2', row.barangay), node('p', period), scope, total, status);
        panel.append(header);

        const zeroRows = row.cases == null ? [] : [...colors]
            .filter(([name]) => row.counts?.[name] === 0)
            .map(([disease, color]) => ({disease, color, cases: 0}));
        const diseaseRows = [...bands.slice().reverse(), ...zeroRows];
        if (diseaseRows.length) {
            const table = node('table');
            table.className = 'case-map-disease-counts';
            table.setAttribute('aria-label', 'Cases by disease in ' + row.barangay);
            const head = table.createTHead().insertRow();
            for (const label of ['Disease', 'Cases']) {
                const field = node('th', label);
                field.scope = 'col';
                head.append(field);
            }
            const body = table.createTBody();
            for (const {disease, color, cases} of diseaseRows) {
                const entry = body.insertRow();
                if (cases === 0) entry.className = 'case-map-summary-only';
                const label = node('th');
                label.scope = 'row';
                const name = node('span');
                name.className = 'case-map-disease-name';
                name.append(swatch(color), node('span', disease));
                label.append(name);
                entry.append(label, node('td', counts.format(cases)));
            }
            const list = node('div');
            list.className = 'case-map-popup-list';
            if (!bands.length) list.classList.add('case-map-summary-only');
            list.tabIndex = 0;
            list.setAttribute('role', 'region');
            list.setAttribute('aria-label', 'Disease breakdown');
            list.append(table);
            panel.append(list);
        }
        marker.bindPopup(panel, {
            className: 'case-map-popup',
            minWidth: 0,
            maxWidth: 282,
            offset: [0, -10],
            autoPanPaddingTopLeft: [12, 62],
            autoPanPaddingBottomRight: [12, 12]
        });
        bindDetailsHover(marker);
    }

    function bindDetailsHover(marker) {
        let closeTimer;
        const popup = marker.getPopup();
        const scheduleClose = () => {
            clearTimeout(closeTimer);
            closeTimer = setTimeout(() => {
                if (hoverMarker === marker && !popup.getElement()?.matches(':hover')) marker.closePopup();
            }, 180);
        };

        marker.on('mouseover', event => {
            if (mode !== 'heat' || hoverDismissed || !window.matchMedia('(hover: hover)').matches ||
                event.originalEvent?.sourceCapabilities?.firesTouchEvents) return;
            clearTimeout(closeTimer);
            if (marker.isPopupOpen()) return;
            hoverMarker = marker;
            popup.options.autoPan = false;
            marker.openPopup();
        });
        marker.on('mouseout', () => {
            if (hoverMarker === marker) scheduleClose();
        });
        marker.on('popupopen', () => {
            if (hoverMarker !== marker) return;
            const element = popup.getElement();
            element.onmouseenter = () => clearTimeout(closeTimer);
            element.onmouseleave = scheduleClose;
            // Keep hover details inside the map without moving the marker away from the pointer.
            const area = container.getBoundingClientRect();
            const box = element.getBoundingClientRect();
            const shiftX = Math.max(0, area.left + 12 - box.left) - Math.max(0, box.right - area.right + 12);
            const shiftY = Math.max(0, area.top + 62 - box.top) - Math.max(0, box.bottom - area.bottom + 12);
            popup.options.offset = [shiftX, shiftY - 10];
            popup.update();
        });
        marker.on('popupclose', () => {
            clearTimeout(closeTimer);
            if (hoverMarker === marker) hoverMarker = undefined;
            popup.options.offset = [0, -10];
            popup.options.autoPan = true;
        });
    }

    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !hoverMarker) return;
        // Removing the popup can expose a marker under the stationary pointer.
        hoverDismissed = true;
        document.addEventListener('pointermove', () => { hoverDismissed = false; }, {once:true});
        hoverMarker.closePopup();
    });

    function status(text, error = false) {
        output.textContent = text;
        output.dataset.error = String(error);
    }

    function setOptions(control, entries, selected = control.value) {
        control.replaceChildren(...entries.map(([value, label]) => new Option(label, value)));
        control.value = entries.some(([value]) => value === selected) ? selected : entries[0][0];
        control.disabled = false;
    }

    function updateMonths(selected = filters.month.value) {
        const {study, operational} = options.periods;
        const latestMonth = study.last > operational.last ? study.last : operational.last;
        const available = months.filter(([month]) => filters.year.value + '-' + month <= latestMonth);
        setOptions(filters.month, available, available.some(([month]) => month === selected) ? selected : available.at(-1)[0]);
    }

    function initializePeriods() {
        const {study, operational} = options.periods;
        const firstYear = Number(study.first.slice(0, 4));
        const lastYear = Math.max(Number(study.last.slice(0, 4)), Number(operational.last.slice(0, 4)));
        setOptions(filters.year, Array.from({length:lastYear - firstYear + 1}, (_, index) =>
            [String(lastYear - index), String(lastYear - index)]), study.last.slice(0, 4));
        updateMonths(study.last.slice(5));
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

    async function draw(result, disease, signal) {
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
        mappedRows = [];
        const size = container.clientWidth < 600 ? 48 : 64;
        const boundaries = L.geoJSON(geo, {
            filter: feature => byPlace.has(feature.properties.name),
            style: {color:'#334c79', weight:1.5, dashArray:'5 4', fillOpacity:.05},
            interactive: false,
            onEachFeature: (feature, layer) => {
                const row = byPlace.get(feature.properties.name);
                const count = row.cases == null ? 'No confirmed count' : counts.format(row.cases) + (row.cases === 1 ? ' case' : ' cases');
                const icon = window.HealthIntelMapDetails.marker({activity:{observed_cases:row.cases}}, false);
                const summaryIcon = L.divIcon({className:'heatmap-summary-marker', html:icon, iconSize:[size,size], iconAnchor:[size/2,size/2]});
                const bands = diseaseBands(row);
                const heatIcon = bands.length ? haloIcon(bands, size / 64) : null;
                const marker = L.marker(layer.getBounds().getCenter(), {
                    icon:mode === 'heat' && heatIcon ? heatIcon : summaryIcon,
                    title:row.barangay + ': ' + count
                }).addTo(markers);
                mappedRows.push({marker, summaryIcon, heatIcon});
                marker.bindTooltip(node('span', row.barangay), {
                    permanent:true, direction:'bottom', offset:[0,size/2 - 3], className:'case-heatmap-place'
                });
                showDetails(marker, row, count, period, disease, bands);
            }
        });
        layers = L.layerGroup([boundaries, markers]).addTo(map);
        const legendItems = [...colors].filter(([name]) => disease === 'all' || disease === name).map(([name, color]) => {
            const item = node('li');
            item.append(swatch(color), node('span', name));
            return item;
        });
        legend.querySelector('ul').replaceChildren(...legendItems);
        legend.querySelector('[data-map-legend-note]').textContent = mappedRows.some(row => row.heatIcon)
            ? 'Wider bands mean more cases. Hover or select a barangay for counts.'
            : 'No cases are available to color for this selection. Choose a month with case counts.';
        legend.hidden = mode !== 'heat';
        for (const button of views) button.disabled = false;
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
        for (const button of views) button.disabled = true;
        legend.hidden = true;
        mappedRows = [];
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
                initializePeriods();
                setOptions(filters.disease, [['all','All study diseases'], ...data.diseases.map(name => [name,name])]);
                setOptions(filters.barangay, [['all','All barangays'], ...data.barangays.map(name => [name,name])]);
            }
            const period = filters.year.value + '-' + filters.month.value;
            const source = period <= options.periods.study.last ? 'study' : 'operational';
            const params = new URLSearchParams({
                period, source,
                disease:filters.disease.value, barangay:filters.barangay.value
            });
            const result = await getData('?' + params, signal);
            if (signal.aborted) return;
            const known = result.rows.filter(row => row.cases != null);
            const summary = !known.length ? 'No confirmed counts' :
                counts.format(known.reduce((sum, row) => sum + row.cases, 0)) +
                    (params.get('source') === 'study' ? ' study cases' : ' recorded cases');
            const label = result.source + ' · ' + result.period + ' · ' + summary;
            status(label);
            try {
                await draw(result, params.get('disease'), signal);
            } catch (error) {
                if (controller.signal.aborted) return;
                container.hidden = true;
                status(label + ' · ' + error.message, true);
            }
        } catch (error) {
            if (!controller.signal.aborted) status(error.message, true);
        }
    }

    for (const button of views) button.addEventListener('click', () => {
        mode = button.dataset.mapView;
        map.closePopup();
        updateView();
    });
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
