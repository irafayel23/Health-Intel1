// Aggregate-only presentation shared by BHW and MHO. Never infer a disease or an outbreak.
(() => {
    const count = value => Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;
    const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    function classification(barangay) {
        const activity=barangay.activity;
        if(activity?.status==='assessed'&&activity.provisional===true&&['none','low','medium','high'].includes(activity.tone))
            return {tone:activity.tone,label:{none:'No recorded cases',low:'Low case volume',medium:'Moderate case volume',high:'High case volume'}[activity.tone]};
        return {tone:'none',label:'Not assessed'};
    }

    function activityMarkup(barangay) {
        const activity=barangay.activity, state=classification(barangay);
        const period=activity?.period?.current;
        const line=(label,value)=>`<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`;
        const dates=period?`${period.start} to ${period.through} (Philippine dates)`:'Unavailable';
        const details=activity?.details||[];
        return `<section class="heatmap-surveillance" aria-label="Barangay case volume">
            <h4>Barangay case-activity classification</h4><p class="heatmap-assessment-label"><span class="heatmap-assessment-dot heatmap-assessment-${state.tone}" aria-hidden="true"></span>${state.label}</p>
            <p class="heatmap-details-note">Locally configured case-volume bands · not official outbreak-risk thresholds.</p>
            <dl>${line('Assessment scope',activity?.scope||'Unavailable')}${line('Current month through today',dates)}${line('New recorded cases',activity?.observed_cases??'Unavailable')}
            ${line('Low (green)','1-10 cases')}${line('Moderate (orange)','11-20 cases')}${line('High (red)','21 or more cases')}${line('Zero cases','Neutral gray')}</dl>
            <p class="heatmap-details-note"><strong>Why this color:</strong> ${escape(activity?.reason||'Case-activity data is unavailable. Refresh the map to retry.')}</p>
            <details class="heatmap-activity-method"><summary>Calculation and tracked disease bands</summary>
            <p class="heatmap-details-note">The circle uses the same month-to-date total shown at its center: 0 = neutral gray, 1-10 = Low (green), 11-20 = Moderate (orange), and 21 or more = High (red). The overall total includes eligible cases awaiting disease review and cases outside the ten tracked categories. Each disease row below uses the same ranges for its own count. Each calendar month starts a new count.</p>
            ${details.length?`<div class="heatmap-table-scroll" role="region" tabindex="0" aria-label="Statistical disease activity"><table class="heatmap-disease-table"><thead><tr><th>Disease</th><th>This month</th><th>Band</th></tr></thead><tbody>${details.map(row=>`<tr><td>${escape(row.disease)}</td><td>${count(row.current)}</td><td>${escape(row.label)}</td></tr>`).join('')}</tbody></table></div>`:''}
            <p class="heatmap-details-note">Local case records only; the generated forecasting dataset is not used. Valid archived and cleared cases remain in their original recording period. Excluded test and duplicate records are left out. Pending classifications do not contribute to a disease-specific band. Follow-up visits do not add cases. Dates use the recorded case date, not symptom onset.</p>
            <p class="heatmap-details-note">A day with no record contributes zero recorded cases, not proof of complete reporting or absence of illness. The ranges are locally chosen display bands; they do not adjust for disease, seasonality or population. MHO must investigate signals.</p>
            ${activity?.pending_cases||activity?.other_cases?`<p class="heatmap-details-notice">${count(activity.pending_cases)} current cases await classification; ${count(activity.other_cases)} are outside these ten categories. MHO staff review pending classifications in Disease Review.</p>`:''}
            </details>
        </section>`;
    }

    function historicalDetails(barangay, titleId) {
        const { period, diseases } = barangay.historical;
        const sorted = [...diseases].sort((left, right) => right.cases - left.cases || left.disease.localeCompare(right.disease));
        return `<header class="heatmap-info-header"><div><p class="heatmap-details-eyebrow">Historical cases · ${escape(period)}</p><h3 id="${escape(titleId)}">${escape(barangay.name)}</h3></div><button type="button" class="heatmap-info-close" aria-label="Close barangay details">&times;</button></header>
            <div class="heatmap-info-body" role="region" tabindex="0" aria-label="Historical case counts">
                <div class="heatmap-details-total"><strong>${count(barangay.cases)}</strong><span>Cases this month</span></div>
                <div class="heatmap-table-scroll" role="region" tabindex="0" aria-label="Historical disease counts">
                    <table class="heatmap-disease-table"><caption>Cases by disease</caption><thead><tr><th scope="col">Disease</th><th scope="col">Cases</th></tr></thead>
                    <tbody>${sorted.map(row => `<tr><th scope="row">${escape(row.disease)}</th><td>${count(row.cases)}</td></tr>`).join('')}</tbody></table>
                </div>
            </div>`;
    }

    function marker(barangay, showActivityBands = true) {
        const state = showActivityBands ? classification(barangay) : { tone: 'none' };
        const total = Number.isSafeInteger(barangay.activity?.observed_cases) ? count(barangay.activity.observed_cases)
            : barangay.historical || showActivityBands ? count(barangay.cases) : '–';
        const caption = barangay.historical || barangay.activity?.period || !showActivityBands ? 'this month' : 'active';
        return `<svg class="heatmap-donut" viewBox="0 0 88 88" aria-hidden="true"><circle class="heatmap-donut-surface" cx="44" cy="44" r="41"></circle><g class="heatmap-donut-rings"><circle class="heatmap-ring-${state.tone}" cx="44" cy="44" r="35"></circle></g><text class="heatmap-donut-total" x="44" y="44">${total}</text><text class="heatmap-donut-caption" x="44" y="59">${caption}</text></svg>`;
    }

    function summary(barangay, showActivityBands = true) {
        if (barangay.historical) return `${barangay.name}: ${barangay.cases} historical cases in ${barangay.historical.period}.`;
        const total = count(barangay.cases);
        const classificationLabel = showActivityBands ? `locally configured barangay case volume ${classification(barangay).label}. ` : '';
        const monthCount = barangay.activity?.observed_cases;
        const activityLabel = Number.isSafeInteger(monthCount) ? `${monthCount} new recorded cases this month.` : 'Current month count unavailable.';
        return `${barangay.name}: ${classificationLabel}${activityLabel} ${total} active ${total===1?'case':'cases'}.`;
    }

    function render(barangay, refreshedAt, titleId, showActivityBands = true) {
        if (barangay.historical) return historicalDetails(barangay, titleId);
        const total = count(barangay.cases);
        const diseases = Array.isArray(barangay.diseases) ? barangay.diseases : [];
        const reported = diseases.reduce((sum, row) => sum + count(row.cases), 0);
        const rows = reported <= total ? diseases : [];
        const missing = reported <= total ? total - reported : total;
        const breakdown = rows.length ? `<div class="heatmap-table-scroll" role="region" tabindex="0" aria-label="Disease breakdown table"><table class="heatmap-disease-table"><caption>Active cases by disease</caption><thead><tr><th scope="col">Disease</th><th scope="col">Cases</th></tr></thead><tbody>${rows.map(row=>`<tr><th scope="row">${escape(row.disease)}</th><td>${count(row.cases)}</td></tr>`).join('')}</tbody></table></div>` : `<p class="heatmap-details-empty">${total ? 'Disease detail is unavailable.' : 'No active disease cases recorded.'}</p>`;
        return `<header class="heatmap-info-header"><div><p class="heatmap-details-eyebrow">Barangay summary</p><h3 id="${escape(titleId)}">${escape(barangay.name)}</h3></div><button type="button" class="heatmap-info-close" aria-label="Close barangay details">&times;</button></header>
            <div class="heatmap-info-body" role="region" tabindex="0" aria-label="Barangay case summary">
                <div class="heatmap-details-total"><strong>${total}</strong><span>Currently active ${total===1?'case':'cases'}<br>All recording dates</span></div>
                <section class="heatmap-breakdown"><h4>Disease breakdown</h4>${breakdown}${missing?`<p class="heatmap-details-note">Disease details are unavailable for ${missing} ${missing===1?'case':'cases'} in this map summary. Counts remain included above.</p>`:''}</section>
                ${count(barangay.pending_classification)?`<p class="heatmap-details-notice">${count(barangay.pending_classification)} active ${count(barangay.pending_classification)===1?'case needs':'cases need'} disease classification review. Included in the totals above.</p>`:''}
                ${showActivityBands ? activityMarkup(barangay) + '<p class="heatmap-details-note">Circle color shows locally configured case volume; its center counts new recorded cases in the current calendar month through today. The active total covers all recording dates. This does not confirm an outbreak.</p>' :
                    `<section class="heatmap-surveillance"><h4>Cases this month</h4><p>${escape(barangay.activity?.observed_cases ?? 'Unavailable')} new recorded cases</p></section>`}
                <footer class="heatmap-details-footer"><p>Updated ${escape(refreshedAt)} <span>(Philippine time)</span></p><p>Barangay totals only · Circles are not outbreak boundaries.</p></footer>
            </div>`;
    }
    window.HealthIntelMapDetails={render,marker,summary,classification};
})();
