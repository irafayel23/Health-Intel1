'use strict';

function selectedAnalyticsFilters() {
    const year = document.getElementById('filter-year').value;
    const month = document.getElementById('filter-month').value;
    const barangay = document.getElementById('filter-barangay').value;
    return { year, barangay, age: 'all', ...(month !== 'all' ? {month} : {}) };
}

(() => {
    const byId = id => document.getElementById(id);
    const page = byId('view-analytics');
    if (!page) return;

    const status = byId('descriptive-status');
    const results = byId('descriptive-results');
    const diseaseFilter = byId('descriptive-disease');
    const yearFilter = byId('filter-year');
    const monthFilter = byId('filter-month');
    const barangayFilter = byId('filter-barangay');
    let monthlyFocus;
    let yearDisease;
    let distributionBarangay;
    let spatialFocus = {};
    const monthNames = Array.from({length: 12}, (_, i) =>
        new Date(Date.UTC(2000, i, 1)).toLocaleString('en-PH', {month: 'long', timeZone: 'UTC'}));
    const palette = ['#2563eb', '#0f766e', '#7c3aed', '#b45309', '#be185d'];
    const format = new Intl.NumberFormat('en-PH');
    const percent = new Intl.NumberFormat('en-PH', {style: 'percent', maximumFractionDigits: 1});
    const sum = values => values.reduce((total, value) => total + value, 0);
    const escape = value => String(value).replace(/[&<>"']/g, char => ({
        '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
    })[char]);
    const display = value => value == null ? '—' : format.format(value);
    const monthLabel = period => period ? `${monthNames[Number(period.slice(5)) - 1]} ${period.slice(0, 4)}` : '—';
    const monthsAverage = new Intl.NumberFormat('en-PH', {maximumFractionDigits: 1});
    const names = new Intl.ListFormat('en-PH', {type: 'conjunction'});
    const casesLabel = value => display(value) + (value === 1 ? ' case' : ' cases');
    const takeaway = (chartName, text) => { byId('descriptive-' + chartName + '-takeaway').textContent = text; };
    const charts = new Map();
    let dataset;
    let loading;

    function table(headers, rows, caption) {
        return `<div class="mho-descriptive-table" tabindex="0" role="region" aria-label="${escape(caption)}"><table><caption class="sr-only">${escape(caption)}</caption>
            <thead><tr>${headers.map(head => `<th scope="col">${escape(head)}</th>`).join('')}</tr></thead>
            <tbody>${rows.map(([row, ...cells]) => `<tr><th scope="row">${row}</th>${cells.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
            </table></div>`;
    }

    function count(series, indexes) {
        return sum(series.map(group => sum(indexes.map(index => group.counts[index]))));
    }

    function share(value, total) {
        return total ? percent.format(value / total) : '—';
    }

    function renderHeatmap(target, {caption, headers, rowNames, columns, values, attributes}) {
        const cells = values.flat();
        const positive = cells.filter(value => value > 0);
        const min = Math.min(...positive);
        const max = Math.max(...positive);
        const step = Math.ceil((max - min + 1) / 5);
        const bands = [];
        if (positive.length) {
            for (let low = min; low <= max; low += step) bands.push([low, Math.min(max, low + step - 1)]);
        }
        const legendItem = (tone, label) => '<span class="mho-heatmap-key"><span aria-hidden="true" data-level="'+tone+'"></span>'+label+'</span>';
        const legend = [
            ...(cells.includes(0) ? [legendItem('0', '0 cases')] : []),
            ...bands.map(([low, high], index) => legendItem(index + 1, low === high ? display(low) : display(low)+'–'+display(high))),
            ...(cells.includes(null) ? [legendItem('missing', 'No historical coverage')] : [])
        ].join('');
        let first = true;
        const rows = values.map((row, rowIndex) => [escape(rowNames[rowIndex]), ...row.map((value, column) => {
            if (value === null) return '<span class="mho-heatmap-missing" data-level="missing"><span class="sr-only">No historical coverage</span></span>';
            const tone = value === 0 ? 0 : 1 + bands.findIndex(([low, high]) => value >= low && value <= high);
            const label = columns[column] + ' · ' + rowNames[rowIndex] + ' · ' + display(value) + (value === 1 ? ' case' : ' cases');
            const tabIndex = first ? 0 : -1;
            first = false;
            return '<button type="button" class="mho-descriptive-cell" data-level="'+tone+'" data-heat-row="'+rowIndex+
                '" data-heat-column="'+column+'" tabindex="'+tabIndex+'" aria-label="'+escape(label)+'" '+attributes(rowIndex, column)+'></button>';
        })]);
        target.innerHTML = '<div class="mho-heatmap-view"><div class="mho-descriptive-legend" aria-label="Historical case count legend">'+
            '<span class="mho-heatmap-legend-label">Cases</span>'+legend+'</div>'+
            '<p class="mho-chart-readout" data-heat-readout>Point to a cell or focus it with the keyboard to see its count.</p>'+
            table(headers, rows, caption)+'</div>';
    }

    function removeCharts(target) {
        for (const [canvas, chart] of charts) {
            if (target.contains(canvas)) {
                chart.destroy();
                charts.delete(canvas);
            }
        }
    }

    function wrapDiseaseLabel(label) {
        const lines = [];
        let line = '';
        for (const word of label.split(' ')) {
            if (line && line.length + word.length + 1 > 14) {
                lines.push(line);
                line = '';
            }
            line = line ? line + ' ' + word : word;
        }
        if (line) lines.push(line);
        return lines;
    }

    function yearComparisonAxes(labels, indexAxis) {
        const category = {
            type: 'category',
            grid: {display: false},
            ticks: {minRotation: 0, maxRotation: 0, autoSkip: false, padding: 5, font: {size: 10, lineHeight: 1.15},
                callback: index => wrapDiseaseLabel(labels[index])},
        };
        const counts = {type: 'linear', beginAtZero: true, ticks: {precision: 0, maxTicksLimit: 7}};
        return indexAxis === 'y' ? {x: counts, y: category} : {x: category, y: counts};
    }

    function chart(target, { title, type, labels, series, dataTable, yMax, compact = false, groupedYears = false, onHover }) {
        removeCharts(target);
        if (typeof Chart !== 'function') {
            target.innerHTML = dataTable;
            return;
        }
        const plot = `<div class="mho-descriptive-chart${groupedYears ? ' mho-year-comparison-chart' : ''}">
            <canvas role="img" aria-label="${escape(title)}"></canvas></div>`;
        target.innerHTML = (groupedYears ? plot : `<div class="mho-descriptive-chart-scroll">${plot}</div>`)
            + `<div class="sr-only">${dataTable}</div>`;
        const canvas = target.querySelector('canvas');
        const ticks = {precision: 0, ...(compact ? {maxTicksLimit: 5} : {})};
        const narrowYearChart = width => labels.length > 5 && width > 0 && width < 720;
        const indexAxis = groupedYears && narrowYearChart(canvas.parentElement?.clientWidth) ? 'y' : 'x';
        charts.set(canvas, new Chart(canvas, {
            type,
            data: {labels, datasets: series.map((item, index) => {
                const color = item.color || palette[index % palette.length];
                return {...item, borderColor: color, backgroundColor: compact ? `${color}1f` : color,
                    borderWidth: type === 'line' ? 2 : 0, fill: compact,
                    pointRadius: compact ? 0 : 2, pointHoverRadius: 4, tension: 0, borderRadius: 3};
            })},
            options: {
                maintainAspectRatio: false, animation: false, onHover,
                ...(groupedYears && { indexAxis, onResize(instance, {width}) {
                    const axis = narrowYearChart(width) ? 'y' : 'x';
                    if (width && instance.config.options.indexAxis !== axis) {
                        instance.config.options.indexAxis = axis;
                        instance.config.options.interaction.axis = axis;
                        instance.config.options.scales = yearComparisonAxes(labels, axis);
                    }
                } }),
                interaction: {mode: 'index', intersect: false, ...(groupedYears && {axis: indexAxis})},
                plugins: {
                    legend: {display: series.length > 1, position: groupedYears ? 'top' : 'bottom', labels: {usePointStyle: true, boxWidth: 8}}
                },
                scales: groupedYears ? yearComparisonAxes(labels, indexAxis) : {
                    y: {beginAtZero: true, ...(yMax ? {max: yMax} : {}), ticks},
                    x: {
                        grid: {display: false},
                        ticks: compact ? {maxRotation: 0, autoSkip: false,
                            callback: index => labels[index]?.endsWith('-01') ? labels[index].slice(0, 4) : null}
                            : {maxRotation: 0}
                    }
                }
            }
        }));
    }

    function periodIndexes(filters = {}) {
        return dataset.months.flatMap((period, index) => {
            const matchesYear = !filters.year || filters.year === 'all' || period.startsWith(filters.year);
            const matchesMonth = !filters.month || period.endsWith(`-${filters.month}`);
            return matchesYear && matchesMonth ? [index] : [];
        });
    }

    function renderMonthly(groups, filters) {
        const years = [...new Set(dataset.months.map(period => period.slice(0, 4)))];
        const matrix = years.map(year => monthNames.map((_, month) => {
            const period = `${year}-${String(month + 1).padStart(2, '0')}`;
            const index = dataset.months.indexOf(period);
            return index === -1 ? null : count(groups, [index]);
        }));
        const highest = Math.max(...matrix.flat().filter(value => value !== null));
        const peaks = dataset.months.filter(period => {
            const row = years.indexOf(period.slice(0, 4));
            return matrix[row][Number(period.slice(5)) - 1] === highest;
        });
        const peakMonths = peaks.length > 2 ? `${display(peaks.length)} months` : names.format(peaks.map(monthLabel));
        takeaway('heatmap', highest > 0
            ? `The highest monthly count shown was ${casesLabel(highest)} in ${peakMonths}. Striped cells mark months outside the dataset.`
            : 'The covered months shown have zero cases for this scope. Striped cells mark months outside the dataset.');
        const commonMonths = monthNames.flatMap((_, month) => matrix.every(row => row[month] !== null)
            ? [{month, total: sum(matrix.map(row => row[month]))}] : []);
        const largest = Math.max(...commonMonths.map(({total}) => total));
        const highestMonths = commonMonths.filter(({total}) => total === largest).map(({month}) => monthNames[month]);
        const first = commonMonths.at(0);
        const last = commonMonths.at(-1);
        const coverage = first && last && commonMonths.length === last.month - first.month + 1
            ? first === last ? monthNames[first.month] : `${monthNames[first.month]}–${monthNames[last.month]}`
            : 'months covered in every year';
        takeaway('season', largest > 0
            ? `Across ${coverage}, ${names.format(highestMonths)} had the highest monthly average (${monthsAverage.format(largest / years.length)} cases${highestMonths.length === 1 ? '' : ' each'}).`
            : commonMonths.length
                ? 'Months covered in every year have zero cases for this scope.'
                : 'No calendar month is covered in every year shown.');
        const columns = monthNames;
        const headers = ['Year', ...columns.map(month => month.slice(0, 3))];
        const totals = years.map((year, row) => [year, ...matrix[row].map(display), display(sum(matrix[row]))]);
        const exactCounts = table([...headers, 'Covered total'], totals, 'Monthly totals by year');
        renderHeatmap(byId('descriptive-heatmap'), {
            caption: 'Cases by historical year and month', headers, rowNames: years, columns, values: matrix,
            attributes: (row, month) => {
                const year = years[row];
                const monthKey = String(month + 1).padStart(2, '0');
                const active = filters.year === year && (!filters.month || filters.month === monthKey);
                return 'data-year="'+year+'" data-month="'+monthKey+'" aria-pressed="'+active+'"';
            }
        });
        const readout = byId('descriptive-season-readout');
        function showMonth(index) {
            const counts = years.map((year, row) => {
                const value = matrix[row][index];
                return year+' '+(value === null ? 'no coverage' : display(value));
            });
            const hasSynthetic = (dataset.synthetic_extension_months || []).some(month => Number(month.slice(5)) - 1 === index);
            readout.textContent = monthNames[index]+' · '+counts.join(' · ')+(hasSynthetic ? ' · 2026 count is synthetic' : '');
        }
        showMonth(filters.month ? Number(filters.month) - 1 : 0);
        chart(byId('descriptive-season'), {
            title: 'Monthly patterns by year', type: 'line', labels: headers.slice(1),
            series: years.map((year, i) => ({
                label: year, data: matrix[i],
                color: filters.year !== 'all' && filters.year !== year ? `${palette[i]}88` : palette[i],
                pointRadius: 2
            })),
            onHover: (_event, active) => { if (active.length) showMonth(active[0].index); },
            dataTable: exactCounts
        });
    }

    function renderRanking(target, labels, groups, indexes, dimension, selection) {
        const chartName = dimension === 'disease' ? 'diseases' : 'barangays';
        if (!indexes.length) {
            takeaway(chartName, 'No historical coverage for this period.');
            target.replaceChildren();
            return;
        }
        const ranked = labels.map(label => ({
            label, cases: count(groups.filter(group => group[dimension] === label), indexes)
        })).sort((left, right) => right.cases - left.cases || left.label.localeCompare(right.label));
        const peak = ranked[0].cases;
        const total = sum(ranked.map(row => row.cases));
        const leaders = ranked.filter(row => row.cases === peak).map(row => row.label);
        const highest = leaders.length > 1
            ? `${names.format(leaders)} tied for the highest count at ${casesLabel(peak)} each`
            : `${leaders[0]} had the highest count, with ${casesLabel(peak)}`;
        takeaway(chartName, !total ? 'The selected period has zero cases in this chart.'
            : `${highest} (${share(peak, total)} of the cases shown${leaders.length > 1 ? ' per ' + dimension : ''}).` +
                (dimension === 'barangay' ? ` Barangay totals range from ${display(ranked.at(-1).cases)} to ${display(peak)} cases.` : ''));
        target.innerHTML = `<div class="mho-descriptive-bars">${ranked.map(({label, cases}) =>
            `<button type="button" class="mho-descriptive-bar" data-${dimension}="${escape(label)}"
                ${dimension === 'barangay' ? `aria-haspopup="dialog" data-selected="${label === selection}"` : `aria-pressed="${label === selection}"`}
                aria-label="${escape(label)}, ${display(cases)} cases${total ? `, ${share(cases, total)} of chart cases` : ''}">
                <span>${escape(label)}</span><span class="mho-descriptive-bar-track" aria-hidden="true">
                <span style="width:${peak ? 100 * cases / peak : 0}%"></span></span>
                <strong>${display(cases)}</strong><small>${share(cases, total)}</small>
            </button>`).join('')}</div>`;
    }

    function renderYearComparison(groups) {
        const years = [...new Set(dataset.months.map(period => period.slice(0, 4)))];
        const cutoff = dataset.months.at(-1).slice(5);
        const cutoffLabel = monthNames[Number(cutoff) - 1];
        byId('descriptive-comparison-note').textContent = 'January to '+cutoffLabel+' in every year for a like-for-like comparison.';
        const selectedDisease = yearDisease || diseaseFilter.value;
        const diseases = selectedDisease === 'all' ? dataset.diseases : [selectedDisease];
        const scopedYears = years.map(year => periodIndexes({year}).filter(index => dataset.months[index].slice(5) <= cutoff));
        const series = diseases.map(disease => {
            const condition = groups.filter(group => group.disease === disease);
            return {disease, counts: scopedYears.map(indexes => count(condition, indexes))};
        }).sort((left, right) => sum(right.counts) - sum(left.counts) || left.disease.localeCompare(right.disease));
        const comparisonLabel = selectedDisease === 'all' ? 'The ten study diseases' : selectedDisease;
        const earlierYear = years.at(-2);
        const latestYear = years.at(-1);
        const before = sum(series.map(row => row.counts.at(-2)));
        const after = sum(series.map(row => row.counts.at(-1)));
        const direction = after > before ? 'more' : 'fewer';
        const comparisonMonths = cutoff === '01' ? 'January' : 'January–' + cutoffLabel;
        let yearTakeaway = `${comparisonLabel} had ${casesLabel(after)} in ${comparisonMonths} ${latestYear}.`;
        if (earlierYear) {
            const change = after === before ? 'the same total'
                : before ? `${percent.format(Math.abs(after - before) / before)} ${direction}`
                    : `${display(after)} more ${after === 1 ? 'case' : 'cases'}`;
            yearTakeaway += ` That was ${change} compared with the same months in ${earlierYear} (${casesLabel(before)}).`;
        }
        takeaway('years', yearTakeaway);
        const yearColors = ['#94a3b8', '#3278ec', '#0f766e', '#c8780a'];
        const readout = byId('descriptive-year-readout');
        const describe = ({disease, counts}) => {
            const prior = counts.at(-2);
            const change = prior > 0 ? ' · '+percent.format((counts.at(-1) - prior) / prior)+' vs. '+years.at(-2) : '';
            readout.textContent = disease+' · '+years.map((year, index) => year+' '+display(counts[index])).join(' · ')+change;
        };
        describe(series[0]);
        const rows = series.map(({disease, counts}) => {
            const prior = counts.at(-2);
            return [escape(disease), ...counts.map(display),
                prior > 0 ? share(counts.at(-1) - prior, prior) : '—'];
        });
        chart(byId('descriptive-years'), {
            title: 'Year-over-year disease comparison', type: 'bar', labels: series.map(row => row.disease), groupedYears: true,
            series: years.map((year, index) => ({label: 'CY '+year, color: yearColors[index], data: series.map(row => row.counts[index])})),
            onHover: (_event, active) => { if (active.length) describe(series[active[0].index]); },
            dataTable: table(['Disease', ...years, 'Year-over-year change'], rows, 'Disease case counts by year')
        });
    }

    function renderMatrix(indexes, filters) {
        const values = dataset.barangays.map(barangay => dataset.diseases.map(disease =>
            indexes.length ? count(dataset.series.filter(group => group.barangay === barangay && group.disease === disease), indexes) : null));
        const highest = Math.max(...values.flat().filter(value => value !== null));
        const peaks = values.flatMap((row, place) => row.flatMap((value, disease) => value === highest
            ? [`${dataset.diseases[disease]} in ${dataset.barangays[place]}`] : []));
        const peakPairs = peaks.length > 2 ? `${display(peaks.length)} barangay–disease pairs` : names.format(peaks);
        takeaway('matrix', !indexes.length ? 'No historical coverage for this period.'
            : highest > 0 ? `The highest cell count was ${casesLabel(highest)} for ${peakPairs}. Darker cells represent higher counts.`
                : 'All barangay and disease combinations shown have zero cases in this period.');
        const headers = ['Barangay', ...dataset.diseases];
        renderHeatmap(byId('descriptive-matrix'), {
            caption: 'Historical cases by barangay and disease', headers, rowNames: dataset.barangays,
            columns: dataset.diseases, values,
            attributes: (row, column) => {
                const barangay = dataset.barangays[row];
                const disease = dataset.diseases[column];
                const active = filters.barangay === barangay && (spatialFocus.disease || diseaseFilter.value) === disease;
                return 'data-barangay="'+escape(barangay)+'" data-disease="'+escape(disease)+'" aria-pressed="'+active+'"';
            }
        });
    }

    function renderDiseaseMix(indexes, groups) {
        const target = byId('descriptive-mix');
        const note = byId('descriptive-mix-note');
        if (!indexes.length) {
            target.replaceChildren();
            note.textContent = '';
            takeaway('mix', 'No historical coverage for this period.');
            return;
        }
        const places = dataset.barangays;
        const selectedDisease = spatialFocus.disease || diseaseFilter.value;
        const diseases = selectedDisease === 'all' ? dataset.diseases : [selectedDisease];
        const series = diseases.map(disease => {
            const condition = groups.filter(group => group.disease === disease);
            return {disease, counts: places.map(place => count(condition.filter(group => group.barangay === place), indexes))};
        }).sort((left, right) => sum(right.counts) - sum(left.counts) || left.disease.localeCompare(right.disease));
        const maximum = Math.max(...series.flatMap(row => row.counts));
        takeaway('mix', maximum > 0 ? 'Each card shows where one disease had the most cases. Equal bar lengths represent equal counts across cards.'
            : 'The diseases shown have zero cases in this period.');
        note.textContent = `Case totals across all seven barangays for the selected period · Shared scale 0–${display(maximum)} cases.`;
        target.innerHTML = `<div class="mho-barangay-grid">${series.map(({disease, counts}) => {
            const peak = Math.max(...counts);
            const leaders = places.filter((_, index) => counts[index] === peak);
            const summary = !peak ? 'Zero cases across all seven barangays.'
                : leaders.length > 2 ? `${leaders.length} barangays tied at ${casesLabel(peak)} each.`
                    : leaders.length === 2 ? `${names.format(leaders)} tied at ${casesLabel(peak)} each.`
                        : `${leaders[0]} had the most cases (${display(peak)}).`;
            return `
            <article class="mho-comparison-card" data-barangay-disease="${escape(disease)}">
                <h4>${escape(disease)}</h4>
                <p class="mho-card-takeaway">${escape(summary)}</p>
                <dl class="mho-barangay-rows">${places.map((barangay, index) => `
                    <div${(spatialFocus.barangay || barangayFilter.value) === barangay ? ' class="mho-barangay-selected"' : ''}>
                        <dt>${escape(barangay)}</dt>
                        <dd>
                            <span class="mho-descriptive-bar-track" aria-hidden="true"><span style="width:${maximum ? 100 * counts[index] / maximum : 0}%"></span></span>
                            <strong>${display(counts[index])}</strong>
                        </dd>
                    </div>`).join('')}
                </dl>
            </article>`;
        }).join('')}</div>`;
    }

    function renderSmallMultiples() {
        const target = byId('descriptive-trends');
        const barangay = barangayFilter.value;
        const groups = dataset.series.filter(group => barangay === 'all' || group.barangay === barangay);
        const values = dataset.diseases.map(disease => dataset.months.map((_, index) =>
            count(groups.filter(group => group.disease === disease), [index])));
        const yMax = Math.max(10, Math.ceil(Math.max(...values.flat()) / 10) * 10);
        const scope = barangay === 'all' ? 'All seven barangays combined' : barangay;
        takeaway('trends', `${scope}, ${monthLabel(dataset.months[0])}–${monthLabel(dataset.months.at(-1))}. Each line shows how one disease’s monthly case count changed on a shared scale.`);
        removeCharts(target);
        target.innerHTML = dataset.diseases.map((disease, index) => {
            const monthly = values[index];
            const peak = Math.max(...monthly);
            const peakIndex = monthly.indexOf(peak);
            const peakPeriod = dataset.months[peakIndex];
            const minimum = Math.min(...monthly);
            const latest = monthly.at(-1);
            const previous = monthly.at(-2);
            const latestMonth = monthLabel(dataset.months.at(-1));
            const previousMonth = monthLabel(dataset.months.at(-2));
            const range = minimum === peak ? `Every covered month shows ${casesLabel(peak)}.`
                : `Monthly counts ranged from ${display(minimum)} to ${display(peak)} cases.`;
            let summary = range;
            if (peak && monthly.length > 1) {
                summary += latest === previous
                    ? ` ${latestMonth} matched ${previousMonth} at ${casesLabel(latest)}.`
                    : ` In ${latestMonth}, cases ${latest > previous ? 'rose' : 'fell'} from ${display(previous)} to ${display(latest)}.`;
            }
            return `<section class="mho-descriptive-mini mho-descriptive-figure">
                <h4 class="mho-descriptive-trend-title">${escape(disease)}</h4>
                <dl class="mho-trend-facts">
                    <div><dt>Latest · ${monthLabel(dataset.months.at(-1))}</dt><dd>${display(monthly.at(-1))} cases</dd></div>
                    <div><dt>${peak ? 'Peak · ' + monthLabel(peakPeriod) : 'Peak'}</dt><dd>${casesLabel(peak)}</dd></div>
                </dl><div class="mho-trend-chart"></div><p class="mho-card-takeaway">${escape(summary)}</p>
            </section>`;
        }).join('');
        [...target.children].forEach((card, index) => {
            const disease = dataset.diseases[index];
            chart(card.querySelector('.mho-trend-chart'), {
                title: `${disease} monthly cases`, type: 'line', labels: dataset.months, yMax, compact: true,
                series: [{label: 'Cases', data: values[index], color: '#0f766e'}],
                dataTable: table(['Month', 'Cases'], dataset.months.map((month, i) => [monthLabel(month), display(values[index][i])]), `${disease} monthly cases`)
            });
        });
    }

    function render() {
        if (!dataset) return;
        const filters = selectedAnalyticsFilters();
        const disease = diseaseFilter.value;
        const geography = dataset.series.filter(group => filters.barangay === 'all' || group.barangay === filters.barangay);
        const diseases = geography.filter(group => disease === 'all' || group.disease === disease);
        const allPlaces = dataset.series.filter(group => disease === 'all' || group.disease === disease);
        const indexes = periodIndexes(filters);
        const total = count(diseases, indexes);
        const ranked = dataset.diseases.map(label => [label, count(diseases.filter(group => group.disease === label), indexes)])
            .sort((left, right) => right[1] - left[1]);
        const leaders = ranked.filter(([, cases]) => cases && cases === ranked[0][1]);
        const monthCounts = indexes.map(index => [dataset.months[index], count(diseases, [index])]).sort((left, right) => right[1] - left[1]);
        const [peak, peakCount] = monthCounts[0] || [];
        const covered = `${monthLabel(dataset.months[0])} to ${monthLabel(dataset.months.at(-1))}`;
        const extensionMonths = dataset.synthetic_extension_months || [];
        const extension = extensionMonths.length
            ? ` · Synthetic extension: ${names.format(extensionMonths.map(monthLabel))}.`
            : '';
        const comparisonYears = [...new Set(dataset.months.map(period => period.slice(0, 4)))].slice(-2);
        const cutoff = dataset.months.at(-1).slice(5);
        const [before, after] = comparisonYears.map(year => count(diseases,
            periodIndexes({year}).filter(index => dataset.months[index].slice(5) <= cutoff)));
        const difference = before ? percent.format((after - before) / before) : '—';
        const places = dataset.barangays.map(barangay => [barangay, count(allPlaces.filter(group => group.barangay === barangay), indexes)])
            .sort((left, right) => right[1] - left[1]);
        const [place, placeCount] = places[0];
        status.textContent = indexes.length
            ? `Historical study dataset · ${covered} · Includes generated counts.${extension}`
            : `No historical coverage for this selection. The study dataset covers ${covered}.${extension}`;
        const comparisonThrough = monthNames[Number(cutoff) - 1].slice(0, 3);
        const comparisonPeriod = cutoff === '01' ? 'Jan' : 'Jan–' + comparisonThrough;
        byId('descriptive-summary').innerHTML = [
            ['Historical cases', indexes.length ? display(total) : '—', indexes.length ? `${indexes.length} covered ${indexes.length === 1 ? 'month' : 'months'} in this selection` : 'No coverage'],
            ['Year-over-year change', difference, `${comparisonPeriod} ${comparisonYears.join(' vs. ')} · ${display(before)} to ${display(after)} cases`],
            ['Leading disease', leaders.length ? leaders.map(([name]) => name).join(' / ') : '—', leaders.length ? `${display(leaders[0][1])} cases${leaders.length > 1 ? ' each' : ''}` : 'No matching cases'],
            ['Highest barangay count', placeCount ? place : '—', placeCount ? `${display(placeCount)} cases across the selected period` : 'No matching cases'],
            ['Peak month', peakCount ? monthLabel(peak) : '—', peakCount ? `${display(peakCount)} historical cases` : 'No matching cases']
        ].map(([label, value, detail]) => `<div class="mho-descriptive-card mho-descriptive-stat">
            <span>${escape(label)}</span><strong>${escape(value)}</strong><small>${escape(detail)}</small></div>`).join('');
        renderMonthlyPanel();
        renderDiseasePanel();
        renderBarangayDistribution();
        renderBarangayComparison();
        renderSmallMultiples();
    }

    function renderMonthlyPanel() {
        if (!dataset) return;
        const filters = selectedAnalyticsFilters();
        const groups = dataset.series.filter(group =>
            (filters.barangay === 'all' || filters.barangay === group.barangay) &&
            (diseaseFilter.value === 'all' || diseaseFilter.value === group.disease));
        renderMonthly(groups, {...filters, ...monthlyFocus});
    }

    function renderDiseasePanel() {
        if (!dataset) return;
        const filters = selectedAnalyticsFilters();
        const groups = dataset.series.filter(group => filters.barangay === 'all' || group.barangay === filters.barangay);
        renderRanking(byId('descriptive-diseases'), dataset.diseases, groups, periodIndexes(filters),
            'disease', yearDisease || diseaseFilter.value);
        renderYearComparison(groups);
    }

    function renderBarangayDistribution() {
        const filters = selectedAnalyticsFilters();
        const disease = diseaseFilter.value;
        const groups = dataset.series.filter(group => disease === 'all' || disease === group.disease);
        renderRanking(byId('descriptive-barangays'), dataset.barangays, groups, periodIndexes(filters),
            'barangay', distributionBarangay || filters.barangay);
    }

    function showBarangayHighlights(barangay) {
        const indexes = periodIndexes(selectedAnalyticsFilters());
        const disease = diseaseFilter.value;
        const groups = dataset.series.filter(group => disease === 'all' || group.disease === disease);
        const barangayGroups = groups.filter(group => group.barangay === barangay);
        const total = count(barangayGroups, indexes);
        const chartTotal = count(groups, indexes);
        const breakdown = barangayGroups.map(group => [group.disease, count([group], indexes)])
            .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
        const periods = indexes.map(index => dataset.months[index]);
        const coverage = periods.length === 1 ? monthLabel(periods[0])
            : `${periods.length} covered months · ${monthLabel(periods[0])} to ${monthLabel(periods.at(-1))}`;
        const generated = periods.filter(period => dataset.synthetic_extension_months?.includes(period));
        Swal.fire({
            titleText: barangay,
            width: 540,
            customClass: {popup:'hi-dialog mho-barangay-dialog', confirmButton:'hi-vital-button'},
            buttonsStyling: false,
            showCloseButton: true,
            closeButtonAriaLabel: 'Close barangay highlights',
            confirmButtonText: 'Close',
            html: `<p class="mho-barangay-dialog-context">${escape(coverage)} · ${escape(disease === 'all' ? 'All study diseases' : disease)}</p>
                <dl class="mho-barangay-dialog-metrics">
                    <div><dt>Historical cases</dt><dd>${display(total)}</dd></div>
                    <div><dt>Share of cases across seven barangays</dt><dd>${share(total, chartTotal)}</dd></div>
                </dl>
                <h2 class="mho-barangay-dialog-heading">Cases by disease</h2>
                ${table(['Disease', 'Cases'], breakdown.map(([name, cases]) => [escape(name), display(cases)]), 'Historical cases by disease')}
                ${generated.length ? `<p class="mho-barangay-dialog-context">Includes synthetic study counts for ${escape(names.format(generated.map(monthLabel)))}.</p>` : ''}`
        });
    }

    function renderBarangayComparison() {
        const filters = selectedAnalyticsFilters();
        const indexes = periodIndexes(filters);
        const disease = spatialFocus.disease || diseaseFilter.value;
        const groups = dataset.series.filter(group => disease === 'all' || disease === group.disease);
        renderMatrix(indexes, {...filters, barangay: spatialFocus.barangay || filters.barangay});
        renderDiseaseMix(indexes, groups);
    }

    function applyDrilldown(button) {
        const {year, month, barangay, disease} = button.dataset;
        const panel = button.closest('.mho-descriptive-panel');
        if (year && month) {
            monthlyFocus = monthlyFocus?.year === year && monthlyFocus.month === month ? undefined : {year, month};
            renderMonthlyPanel();
        } else if (barangay && disease) {
            const repeat = spatialFocus.barangay === barangay && spatialFocus.disease === disease;
            spatialFocus = repeat ? {} : {barangay, disease};
            renderBarangayComparison();
        } else if (barangay) {
            distributionBarangay = barangay;
            renderBarangayDistribution();
        } else if (disease) {
            yearDisease = yearDisease === disease ? undefined : disease;
            renderDiseasePanel();
        }
        const replacement = [...panel.querySelectorAll('button')].find(candidate =>
            ['year', 'month', 'barangay', 'disease'].every(key => candidate.dataset[key] === button.dataset[key]));
        replacement?.focus({preventScroll: true});
        if (barangay && !disease) showBarangayHighlights(barangay);
    }

    async function load() {
        if (loading) return loading;
        const retry = byId('descriptive-retry');
        retry.hidden = true;
        status.textContent = 'Loading historical study data…';
        loading = (async () => {
            try {
                const response = await fetch('/api/mho/descriptive-analytics');
                const data = await response.json();
                if (!response.ok || !data.success || !data.months?.length || !data.series?.length ||
                    !data.barangays?.length || !data.diseases?.length) throw Error('Study data unavailable');
                dataset = data;
                for (const [select, options] of [
                    [yearFilter, [...new Set(dataset.months.map(month => month.slice(0, 4)))]],
                    [barangayFilter, dataset.barangays],
                    [diseaseFilter, dataset.diseases]
                ]) {
                    while (select.options.length > 1) select.remove(select.options.length - 1);
                    options.forEach(option => select.add(new Option(option, option)));
                }
                monthNames.forEach((label, index) => monthFilter.add(new Option(label, String(index + 1).padStart(2, '0'))));
                for (const select of [yearFilter, barangayFilter, monthFilter, diseaseFilter]) select.disabled = false;
                results.hidden = false;
                render();
            } catch {
                status.textContent = 'Historical data could not be loaded.';
                retry.hidden = false;
            } finally {
                loading = null;
            }
        })();
        return loading;
    }

    window.updateDynamicChart = render;
    for (const select of [yearFilter, monthFilter, barangayFilter, diseaseFilter]) select.addEventListener('change', () => {
        monthlyFocus = undefined;
        yearDisease = undefined;
        distributionBarangay = undefined;
        spatialFocus = {};
        render();
    });
    byId('descriptive-retry').addEventListener('click', load);
    function showCellCount(event) {
        const cell = event.target.closest('button[data-heat-row]');
        if (!cell) return;
        const heatmap = cell.closest('.mho-heatmap-view');
        heatmap.querySelector('[data-heat-readout]').textContent = cell.getAttribute('aria-label');
        if (event.type === 'focusin') {
            const previous = heatmap.querySelector('button[tabindex="0"]');
            if (previous && previous !== cell) previous.tabIndex = -1;
            cell.tabIndex = 0;
        }
    }
    results.addEventListener('pointerover', showCellCount);
    results.addEventListener('focusin', showCellCount);
    results.addEventListener('keydown', event => {
        const cell = event.target.closest('button[data-heat-row]');
        const directions = {ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1]};
        if (!cell || !Object.hasOwn(directions, event.key)) return;
        event.preventDefault();
        const [rowStep, columnStep] = directions[event.key];
        const row = Number(cell.dataset.heatRow) + rowStep;
        const column = Number(cell.dataset.heatColumn) + columnStep;
        cell.closest('.mho-heatmap-view').querySelector('button[data-heat-row="'+row+'"][data-heat-column="'+column+'"]')?.focus();
    });
    results.addEventListener('click', event => {
        const button = event.target.closest('button[data-year],button[data-disease],button[data-barangay]');
        if (button) applyDrilldown(button);
    });
    load();
})();
