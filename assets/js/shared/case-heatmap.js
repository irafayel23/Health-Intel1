(() => {
    const section = document.querySelector('[data-case-heatmap]');
    if (!section) return;

    const role = section.dataset.caseHeatmap;
    const usesThresholdColors = role === 'mho';
    const allDiseasesLabel = usesThresholdColors ? 'All 10 study diseases' : 'All study diseases';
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
    const barangayColors = new Map([
        ['Alegria', '#6B5970'],
        ['Blumentritt', '#555973'],
        ['Caliban', '#8097A5'],
        ['Cansilayan', '#A4867D'],
        ['Minoyan', '#7B6E6E'],
        ['Sta. Rosa', '#B9959F'],
        ['Salvacion', '#555ca5']
    ]);
    const lightestShade = .18;
    const shadeHalfPoint = 12;
    let options, map, layers, request, leafletRequest;
    let mode = 'summary';
    let summaryLayers, heatLayers, mapBounds;
    let detailsPanel, detailsOpener;
    let hoverMarker;
    let hoverDismissed = false;

    function diseaseBands(row) {
        return [...colors].map(([disease, color]) => ({disease, color, cases:row.counts?.[disease]}))
            .filter(({cases}) => Number.isSafeInteger(cases) && cases > 0)
            .sort((first, second) => first.cases - second.cases);
    }

    function tint(hex, strength) {
        const base = Number.parseInt(hex.slice(1), 16);
        const channels = [16, 8, 0].map(shift => {
            const channel = (base >> shift) & 255;
            return Math.round(255 + (channel - 255) * strength);
        });
        return 'rgb(' + channels.join(', ') + ')';
    }

    function heatStyle(row, assessment) {
        if (usesThresholdColors) {
            const { color, index } = assessment.band;
            return {
                className:'case-map-heat-boundary', color, weight:2, opacity:1, fillColor:color,
                fillOpacity:index < 0 ? .36 : .66, dashArray:index < 0 ? '5 4' : null
            };
        }
        const color = barangayColors.get(row.barangay);
        const outline = {className:'case-map-heat-boundary', color, weight:2, opacity:1};
        if (row.cases == null) return {...outline, color:'#64748b', fillColor:'#94a3b8', fillOpacity:.36, dashArray:'5 4'};
        if (row.cases === 0) return {...outline, fillColor:color, fillOpacity:0};
        // Use the same continuous scale across places and filters so a given count keeps its shade.
        const shade = lightestShade + (1 - lightestShade) * row.cases / (row.cases + shadeHalfPoint);
        return {...outline, fillColor:tint(color, shade), fillOpacity:.9};
    }

    function renderLegend() {
        if (usesThresholdColors) {
            renderThresholdLegend();
            return;
        }
        const table = legend.querySelector('table');
        const header = table.createTHead().insertRow();
        for (const label of ['Barangay', 'Lighter', 'Darker']) {
            const cell = node('th', label);
            cell.scope = 'col';
            header.append(cell);
        }
        const body = table.createTBody();
        for (const [name, color] of barangayColors) {
            const row = body.insertRow();
            const heading = node('th', name);
            heading.scope = 'row';
            row.append(heading);
            const cell = row.insertCell();
            cell.colSpan = 2;
            const ramp = node('span');
            ramp.className = 'case-map-shade-ramp';
            ramp.style.backgroundImage = 'linear-gradient(to right, ' + tint(color, lightestShade) + ', ' + color + ')';
            ramp.setAttribute('aria-hidden', 'true');
            cell.append(ramp);
        }
        legend.querySelector('[data-map-legend-note]').textContent =
            'Each color represents a barangay. Lighter shades show fewer cases, and darker shades show more cases for the selected month and disease. An outline means zero cases. Gray dashes mean no confirmed count.';
    }

    function updateView() {
        const heat = mode === 'heat';
        container.classList.toggle('case-map-heat-mode', heat);
        for (const button of views) button.setAttribute('aria-pressed', String(button.dataset.mapView === mode));
        legend.hidden = !heat || container.hidden || !layers;
        if (!heat) closeHeatDetails();
        if (!layers) return;
        layers.removeLayer(heat ? summaryLayers : heatLayers);
        layers.addLayer(heat ? heatLayers : summaryLayers);
        map.options.zoomSnap = heat ? .25 : 1;
        if (mapBounds.isValid()) map.fitBounds(mapBounds, {padding:heat && usesThresholdColors ? [16,20] : heat ? [20,24] : [32,40], maxZoom:heat && usesThresholdColors ? 15 : 14, animate:false});
        else map.setView([10.612, 123.0483], 12);
    }

    function node(tag, text) {
        const element = document.createElement(tag);
        if (text != null) element.textContent = text;
        return element;
    }

    const thresholdBands = [
        ['Cough', [20, 40], [5, 10], 'Unusual respiratory clusters'],
        ['All types of skin disease', [15, 30], [4, 8], 'Skin cases clustered in one purok'],
        ['URTI', [25, 50], [6, 12], 'Upper respiratory cases at the barangay health station'],
        ['Vertigo', [5, 12], [2, 4], 'Changes from usual vertigo counts'],
        ['Infection all types', [20, 35], [5, 9], 'Changes in outpatient infection counts'],
        ['Influenza', [5, 20], [2, 5], 'Influenza-like illness clusters and weekly patterns'],
        ['ARI', [25, 50], [6, 12], 'Rises in acute respiratory cases'],
        ['Fever unknown origin', [3, 12], [1, 3], 'Fever clusters for surveillance review'],
        ['Hypertension', [20, 40], [5, 10], 'Routine PhilPEN hypertension counts'],
        ['Acute Gastroenteritis', [5, 20], [2, 5], 'Acute watery or bloody diarrhea surveillance']
    ];

    const riskBands = [
        { label:'Low', color:'#22c55e', index:0 },
        { label:'Moderate', color:'#f59e0b', index:1 },
        { label:'High', color:'#ef4444', index:2 }
    ];
    const noCountBand = { label:'Data unavailable', color:'#94a3b8', index:-1 };

    function thresholdRanges([moderate, high]) {
        return [
            moderate === 1 ? '0' : '0–' + (moderate - 1),
            moderate === high - 1 ? String(moderate) : moderate + '–' + (high - 1),
            high + '+'
        ];
    }

    function monthlyBand(cases, disease) {
        const monthly = thresholdBands.find(([name]) => name === disease)?.[1];
        if (!monthly || !Number.isSafeInteger(cases) || cases < 0) return noCountBand;
        const [moderate, high] = monthly;
        return riskBands[cases >= high ? 2 : cases >= moderate ? 1 : 0];
    }

    function heatAssessment(row, disease) {
        if (disease !== 'all') return { band:monthlyBand(row.cases, disease), drivers:[disease] };
        if (row.cases == null) return { band:noCountBand, drivers:[] };
        const assessed = thresholdBands.map(([name]) => ({ name, band:monthlyBand(row.counts?.[name], name) }));
        if (assessed.some(item => item.band === noCountBand)) return { band:noCountBand, drivers:[] };

        const highest = Math.max(...assessed.map(item => item.band.index));
        return { band:riskBands[highest], drivers:assessed.filter(item => item.band.index === highest).map(item => item.name) };
    }

    function renderThresholdLegend() {
        const disease = filters.disease.value;
        const monthly = thresholdBands.find(([name]) => name === disease)?.[1];
        const key = legend.querySelector('[data-map-threshold-key]');
        const note = legend.querySelector('[data-map-legend-note]');
        const heading = legend.querySelector('[data-map-threshold-heading]');
        heading.textContent = (monthly ? disease : allDiseasesLabel) + ' · Monthly cutoffs';
        note.textContent = monthly
            ? 'Colors use the selected disease’s monthly case count. Select a barangay to see its count and band.'
            : 'Each disease has its own monthly cutoffs. The highest band sets the barangay’s color. Select a barangay to see which diseases set it.';
        key.replaceChildren();
        const ranges = monthly ? thresholdRanges(monthly) : null;
        for (const { label, color, index } of [...riskBands, noCountBand]) {
            const item = node('li');
            item.append(swatch(color), node('strong', label));
            if (ranges && index >= 0) item.append(node('span', ranges[index] + ' cases'));
            key.append(item);
        }
    }

    function addThresholdReference() {
        const trigger = usesThresholdColors ? legend.querySelector('[data-map-threshold-info]') : node('button', 'View thresholds');
        if (!usesThresholdColors) {
            trigger.type = 'button';
            trigger.className = 'case-map-threshold-trigger';
            trigger.setAttribute('aria-haspopup', 'dialog');
        }

        const dialog = node('dialog');
        dialog.id = 'case-map-threshold-dialog';
        trigger.setAttribute('aria-controls', dialog.id);
        dialog.className = 'case-map-threshold-dialog';
        if (usesThresholdColors) dialog.classList.add('case-map-threshold-dialog--with-notes');
        dialog.setAttribute('aria-labelledby', 'case-map-threshold-title');
        const header = node('header');
        const title = node('h2', 'Disease thresholds');
        title.id = 'case-map-threshold-title';
        const dismiss = node('button', '×');
        dismiss.type = 'button';
        dismiss.setAttribute('aria-label', 'Close thresholds');
        dismiss.autofocus = true;
        header.append(title, dismiss);

        const introduction = node('p', usesThresholdColors
            ? 'Heat View uses the proposed monthly case-count cutoffs. Weekly cutoffs are shown for reference.'
            : 'Proposed case-count cutoffs for the ten study diseases. The higher band from the month or any week applies. Study history has monthly totals only.');
        introduction.id = 'case-map-threshold-intro';
        dialog.setAttribute('aria-describedby', introduction.id);
        const scroll = node('div');
        scroll.className = 'case-map-threshold-table-wrap';
        scroll.tabIndex = 0;
        scroll.setAttribute('role', 'region');
        scroll.setAttribute('aria-label', 'Monthly and weekly thresholds');
        const table = node('table');
        const labels = ['Disease', 'Low risk', 'Moderate risk', 'High risk'];
        if (usesThresholdColors) labels.push('DOH / PIDSR Alignment');
        const heading = node('tr');
        labels.forEach((label, index) => {
            const cell = node('th', label);
            cell.scope = 'col';
            const band = riskBands[index - 1];
            if (usesThresholdColors && band) {
                const group = node('span');
                group.className = 'case-map-threshold-column';
                group.append(swatch(band.color), node('span', label));
                cell.replaceChildren(group);
            }
            heading.append(cell);
        });
        table.createTHead().append(heading);
        const body = table.createTBody();
        for (const [disease, monthly, weekly, context] of thresholdBands) {
            const row = body.insertRow();
            row.dataset.disease = disease;
            const name = node('th', disease === 'Influenza' ? 'Influenza (ILI in the PDF)' : disease);
            name.scope = 'row';
            row.append(name);
            const weeks = thresholdRanges(weekly);
            thresholdRanges(monthly).forEach((month, index) => {
                row.insertCell().append(node('strong', month + ' per month'), node('small', weeks[index] + ' per week'));
            });
            if (usesThresholdColors) row.insertCell().textContent = context;
        }
        scroll.append(table);

        const footer = node('footer');
        const close = node('button', 'Close');
        close.type = 'button';
        footer.append(close);
        dialog.append(header, introduction, scroll);
        if (usesThresholdColors) dialog.append(node('p', 'Case-count cutoffs are from the Barangay-Level Top 10 Diseases Risk Thresholds matrix.'));
        dialog.append(footer);

        trigger.addEventListener('click', () => {
            for (const row of body.rows) row.dataset.selected = String(row.dataset.disease === filters.disease.value);
            dialog.showModal();
        });
        for (const button of [dismiss, close]) button.addEventListener('click', () => dialog.close());
        dialog.addEventListener('close', () => trigger.focus({preventScroll:true}));
        if (usesThresholdColors) legend.after(dialog);
        else views[0].parentElement.after(trigger, dialog);
    }

    function swatch(color) {
        const dot = node('span');
        dot.className = 'case-map-disease-swatch';
        dot.style.backgroundColor = color;
        dot.setAttribute('aria-hidden', 'true');
        return dot;
    }

    function buildDetails(row, count, period, disease, bands, assessment) {
        const panel = node('article');
        panel.className = 'case-map-popup-details';
        const header = node('header');
        header.className = 'case-map-popup-heading';
        const total = node('p', count);
        total.className = 'case-map-popup-total';
        const scope = node('p');
        scope.className = 'case-map-popup-scope';
        if (!usesThresholdColors && colors.has(disease)) scope.append(swatch(colors.get(disease)));
        scope.append(node('span', disease === 'all' ? allDiseasesLabel : disease));
        const status = node('span', row.status);
        status.className = 'case-map-popup-status';
        header.append(node('h2', row.barangay), node('p', period), scope, total, status);
        panel.append(header);
        if (assessment) {
            const { band, drivers } = assessment;
            const badge = node('p');
            badge.className = 'case-map-popup-threshold';
            let message = band.label;
            if (band === noCountBand && disease === 'all') {
                message += ' · Counts for all ten diseases are needed';
            } else if (band !== noCountBand) {
                const monthly = thresholdBands.find(([name]) => name === disease)?.[1];
                message += ' monthly band';
                if (monthly) message += ' (' + thresholdRanges(monthly)[band.index] + ' cases)';
                else if (band.index === 0) message += ' · All ten diseases';
                else message += ' · ' + drivers.join(', ');
            }
            badge.append(swatch(band.color), node('span', message));
            panel.append(badge);
        }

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
                if (!usesThresholdColors || !assessment) name.append(swatch(color));
                name.append(node('span', disease));
                label.append(name);
                entry.append(label, node('td', counts.format(cases)));
            }
            const list = node('div');
            list.className = 'case-map-popup-list';
            if (!bands.length) list.classList.add('case-map-summary-only');
            if (!usesThresholdColors || !assessment) list.tabIndex = 0;
            list.setAttribute('role', 'region');
            list.setAttribute('aria-label', 'Disease breakdown');
            list.append(table);
            panel.append(list);
        }
        return panel;
    }

    function closeHeatDetails(restoreFocus = false) {
        detailsPanel?.remove();
        detailsPanel = null;
        if (restoreFocus) detailsOpener?.focus({preventScroll:true});
        detailsOpener = null;
    }

    function showHeatDetails(row, count, period, disease, assessment, opener, focusPanel) {
        closeHeatDetails();
        detailsOpener = opener;
        const panel = buildDetails(row, count, period, disease, diseaseBands(row), assessment);
        panel.classList.add('case-map-docked-details');
        const title = panel.querySelector('h2');
        title.id = 'mho-heat-details-title';
        panel.setAttribute('aria-labelledby', title.id);
        const close = node('button', '×');
        close.type = 'button';
        close.className = 'case-map-details-close';
        close.setAttribute('aria-label', 'Close barangay details');
        close.addEventListener('click', () => closeHeatDetails(true));
        panel.prepend(close);
        panel.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                closeHeatDetails(true);
            }
        });
        window.L.DomEvent.disableClickPropagation(panel);
        window.L.DomEvent.disableScrollPropagation(panel);
        container.append(panel);
        detailsPanel = panel;
        if (focusPanel) close.focus({preventScroll:true});
    }

    function showDetails(marker, row, count, period, disease, bands) {
        marker.bindPopup(buildDetails(row, count, period, disease, bands), {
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
        output.hidden = !text;
        output.textContent = text;
        output.dataset.error = String(error);
    }

    function historicalStatus(result) {
        const [year, month] = result.period.split('-').map(Number);
        const period = monthFormat.format(Date.UTC(year, month - 1, 1));
        const confirmed = result.rows.length && result.rows.every(row => Number.isSafeInteger(row.cases) && row.cases >= 0);
        if (!confirmed) return 'Historical data · ' + period + ' · Count unavailable';
        const total = result.rows.reduce((sum, row) => sum + row.cases, 0);
        return 'Historical data · ' + period + ' · ' + counts.format(total) + (total === 1 ? ' case' : ' cases');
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
        const assessments = usesThresholdColors
            ? new Map(result.rows.map(row => [row.barangay, heatAssessment(row, disease)]))
            : new Map();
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
                const summaryIcon = L.divIcon({className:'heatmap-summary-marker', html:icon, iconSize:[size,size], iconAnchor:[size/2,size/2]});
                const bands = diseaseBands(row);
                const marker = L.marker(layer.getBounds().getCenter(), {
                    icon:summaryIcon,
                    title:row.barangay + ': ' + count
                }).addTo(markers);
                marker.bindTooltip(node('span', row.barangay), {
                    permanent:true, direction:'bottom', offset:[0,size/2 - 3], className:'case-heatmap-place'
                });
                showDetails(marker, row, count, period, disease, bands);
            }
        });
        heatLayers = L.geoJSON(geo, {
            filter: feature => byPlace.has(feature.properties.name),
            style: feature => {
                const place = feature.properties.name;
                return heatStyle(byPlace.get(place), assessments.get(place));
            },
            onEachFeature: (feature, layer) => {
                const row = byPlace.get(feature.properties.name);
                const count = row.cases == null ? 'No confirmed count' : counts.format(row.cases) + (row.cases === 1 ? ' case' : ' cases');
                layer.bindTooltip(node('span', row.barangay), {
                    permanent:true, direction:'center', className:'case-heatmap-place case-map-heat-label'
                });
                const assessment = assessments.get(row.barangay);
                if (usesThresholdColors) {
                    layer.on('click', () => showHeatDetails(row, count, period, disease, assessment, layer.getElement(), false));
                } else showDetails(layer, row, count, period, disease, diseaseBands(row));
                layer.on('add', () => {
                    const path = layer.getElement();
                    path.setAttribute('tabindex', '0');
                    path.setAttribute('role', 'button');
                    const label = row.barangay + ': ' + count + (assessment ? ' · ' + assessment.band.label : '');
                    path.setAttribute('aria-label', label);
                    path.onkeydown = event => {
                        if (event.key !== 'Enter' && event.key !== ' ') return;
                        event.preventDefault();
                        if (usesThresholdColors) showHeatDetails(row, count, period, disease, assessment, path, true);
                        else layer.openPopup();
                    };
                });
            }
        });
        mapBounds = boundaries.getBounds();
        summaryLayers = L.layerGroup([boundaries, markers]);
        layers = L.layerGroup().addTo(map);
        for (const button of views) button.disabled = false;
        map.invalidateSize({pan:false});
        if (usesThresholdColors) renderThresholdLegend();
        updateView();
    }

    async function load() {
        closeHeatDetails();
        request?.abort();
        const controller = new AbortController();
        request = controller;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]);
        status('Loading recorded case counts…');
        for (const button of views) button.disabled = true;
        legend.hidden = true;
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
                setOptions(filters.disease, [['all',allDiseasesLabel], ...data.diseases.map(name => [name,name])]);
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
            try {
                await draw(result, params.get('disease'), signal);
                if (!signal.aborted) status(source === 'study' ? historicalStatus(result) : '');
            } catch (error) {
                if (controller.signal.aborted) return;
                container.hidden = true;
                status(error.message, true);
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
    addThresholdReference();
    renderLegend();
    syncVisibility();
})();
