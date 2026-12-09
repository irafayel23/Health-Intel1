// Read-only system-wide ledger; classic script loaded through superadmin.html.
let allAuditLogs = [];
let currentAuditPage = 1;
let auditPerPage = 10;

function setLedgerPageSize(value) {
    const size = Number(value);
    if (!compactPageSizes.includes(size)) return;
    auditPerPage = size;
    goToAuditPage(1);
}
function ledgerDate(value) {
    if (value == null || value === '') return '';
    const date = new Date(value);
    if(!Number.isFinite(date.getTime())) return '';
    const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
    return ['year','month','day'].map(type=>parts.find(part=>part.type===type).value).join('-');
}
function ledgerTime(value) {
    if (value == null || value === '') return 'Not recorded';
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'}).format(date)+' PHT' : 'Not recorded';
}
function ledgerValue(id) { return document.getElementById(id)?.value || ''; }
const LEDGER_ACCOUNT_ROLES = { admin: 'Admin', bhw: 'BHW', mho: 'MHO', superadmin: 'Superadmin' };
function ledgerRole(role) {
    const key = String(role ?? '').trim().toLowerCase().replace(/\s+/g, '');
    return Object.hasOwn(LEDGER_ACCOUNT_ROLES, key) ? LEDGER_ACCOUNT_ROLES[key] : String(role ?? '').trim();
}
const ledgerId = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
function ledgerRows() {
    const entered = ledgerValue('ledger-search').trim();
    const search = ledgerId(entered);
    const role=ledgerValue('ledger-role'), action=ledgerValue('ledger-action');
    const from=ledgerValue('ledger-from'), to=ledgerValue('ledger-to');
    return allAuditLogs.filter(log => {
        const date = from || to ? ledgerDate(log.created_at) : null;
        const references = [log.user_id, log.target_id, log.case_id ? 'REC-' + log.case_id : ''];
        return (!role || ledgerRole(log.role) === role) && (!action || log.action === action)
            && (!from || (date && date >= from)) && (!to || (date && date <= to))
            && (!entered || (search && references.some(value => ledgerId(value).includes(search))));
    });
}
function ledgerOptions(id,key,label) {
    const select=document.getElementById(id);
    if(!select) return;
    const selected=select.value;
    const values = new Set(allAuditLogs.map(log => key === 'role' ? ledgerRole(log.role) : log[key]).filter(Boolean));
    if (key === 'role') Object.values(LEDGER_ACCOUNT_ROLES).forEach(role => values.add(role));
    if (key === 'action') values.add('Database Backup Generated');
    const sortedValues = [...values].sort();
    select.innerHTML=`<option value="">${label}</option>`+sortedValues.map(value=>`<option value="${escapeText(value)}">${escapeText(value)}</option>`).join('');
    select.value=values.has(selected)?selected:'';
}
async function loadAuditLogs() {
    const status=document.getElementById('ledger-status');
    if(status) status.textContent='Loading saved events…';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
        const response=await fetch(HealthIntel.apiOrigin + '/api/superadmin/audit-logs', { signal: controller.signal });
        const result=await response.json();
        if(!response.ok || !result.success || !Array.isArray(result.data)) throw Error('Activity log unavailable');
        allAuditLogs=result.data;
        document.getElementById('stat-total-logs').innerText=allAuditLogs.length;
        ledgerOptions('ledger-role','role','All roles');
        ledgerOptions('ledger-action','action','All actions');
        filterLedger();
    } catch(error) {
        if(status) status.textContent='Could not refresh the activity log. Previously loaded entries may be out of date; try Sync again.';
        console.error('Activity log refresh failed.');
    } finally {
        clearTimeout(timeout);
    }
}
function openDatabaseBackupActivity() {
    document.getElementById('nav-audit').click();
    clearLedgerFilters();
    const action = document.getElementById('ledger-action');
    action.value = 'Database Backup Generated';
    filterLedger();
    return loadAuditLogs();
}
const LEDGER_DATES = ['ledger-from', 'ledger-to'];
function syncLedgerDateLimits() {
    const today = ledgerDate(new Date());
    for (const id of LEDGER_DATES) {
        const input = document.getElementById(id);
        if (input) input.max = today;
    }
    return today;
}
function ledgerDateProblem() {
    const today = syncLedgerDateLimits();
    const from = ledgerValue('ledger-from'), to = ledgerValue('ledger-to');
    if (LEDGER_DATES.some(id => document.getElementById(id)?.validity?.badInput)) return 'Enter a complete Philippine date.';
    if (from > today || to > today) return 'Choose today or an earlier Philippine date.';
    if (from && to && from > to) return 'Choose a through date on or after the from date.';
    return '';
}
function filterLedger() {
    currentAuditPage = 1;
    renderAuditTable();
}
document.getElementById('ledger-search')?.addEventListener('input', filterLedger);
for (const id of ['ledger-role', 'ledger-action', ...LEDGER_DATES]) {
    document.getElementById(id)?.addEventListener('change', filterLedger);
}
for (const id of LEDGER_DATES) {
    document.getElementById(id)?.addEventListener('input', filterLedger);
    document.getElementById(id)?.addEventListener('focus', syncLedgerDateLimits);
}
syncLedgerDateLimits();
function clearLedgerFilters() {
    for(const id of ['ledger-search','ledger-role','ledger-action','ledger-from','ledger-to']) document.getElementById(id).value='';
    filterLedger();
}
function renderAuditTable() {
    const invalid = ledgerDateProblem();
    const rows = invalid ? [] : ledgerRows();
    const status = document.getElementById('ledger-status');
    if (status) status.textContent = invalid || (rows.length + ' of ' + allAuditLogs.length + ' saved events match. Times use Philippine time.');
    const tbody=document.getElementById('audit-table-body'), pagination=document.getElementById('audit-pagination');
    if(!rows.length) {
        tbody.innerHTML='<tr><td colspan="6" class="p-8 text-center text-slate-500 dark:text-neutral-400">'+(invalid?'Invalid date range.':allAuditLogs.length?'No events match these filters.':'No saved audit events.')+'</td></tr>';
        pagination.hidden = Boolean(invalid);
        document.getElementById('audit-page-info').innerText='Showing 0 events';
        document.getElementById('audit-page-buttons').innerHTML='';
        return;
    }
    const totalPages=Math.ceil(rows.length/auditPerPage);
    currentAuditPage=Math.max(1,Math.min(currentAuditPage,totalPages));
    const start=(currentAuditPage-1)*auditPerPage;
    tbody.innerHTML=rows.slice(start,start+auditPerPage).map(log=>{
        const id=Number(log.id), validId=Number.isSafeInteger(id)&&id>0;
        const outcome=log.outcome || 'Not recorded';
        const color=outcome==='Failed'?'text-red-600 dark:text-red-400':outcome==='Succeeded'?'text-emerald-700 dark:text-emerald-400':'text-slate-600 dark:text-neutral-400';
        return `<tr ${validId?`tabindex="0" aria-label="Open activity log entry ${id} details" onclick="openLedgerRow(event, ${id})" onkeydown="openLedgerRow(event, ${id})" class="cursor-pointer border-b border-slate-200 hover:bg-blue-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 dark:border-neutral-800 dark:hover:bg-neutral-800"`:'class="border-b border-slate-200 dark:border-neutral-800"'}>
            <td class="p-3 text-xs break-words"><div class="hi-ledger-cell">${escapeText(ledgerTime(log.created_at))}</div></td>
            <td class="p-3 break-words"><div class="hi-ledger-cell">${escapeText(log.user_id)}</div></td>
            <td class="p-3 break-words"><div class="hi-ledger-cell">${escapeText(ledgerRole(log.role))}</div></td>
            <td class="p-3 [overflow-wrap:anywhere]"><p class="hi-ledger-action font-medium">${escapeText(log.action)}</p><p class="hi-ledger-summary text-xs text-slate-600 dark:text-neutral-400">${escapeText(HealthIntelText.auditDetails(log))}</p>${validId?'<span class="hi-ledger-hint" aria-hidden="true">Open event details</span>':''}</td>
            <td class="p-3 text-xs [overflow-wrap:anywhere]"><div class="hi-ledger-cell">${escapeText(log.target_type?`${log.target_type}: ${log.target_id || 'Not recorded'}`:'Not recorded')}</div></td>
            <td class="p-3 text-xs break-words ${color}"><div class="hi-ledger-cell">${escapeText(outcome)}</div></td>
        </tr>`;
    }).join('');
    pagination.hidden = false;
    document.getElementById('audit-page-info').innerText=`Showing ${start+1}–${Math.min(start+auditPerPage,rows.length)} of ${rows.length} matching events`;
    let buttons='';
    const button=(page,label,selected=false,disabled=false)=>`<button type="button" ${disabled?'disabled':''} ${selected?'aria-current="page"':''} ${typeof label==='number'?`aria-label="Page ${page}"`:''} onclick="goToAuditPage(${page})">${label}</button>`;
    buttons+=button(currentAuditPage-1,'Previous',false,currentAuditPage===1);
    const first=Math.max(1,Math.min(currentAuditPage-2,totalPages-4));
    for(let page=first;page<=Math.min(totalPages,first+4);page++) buttons+=button(page,page,page===currentAuditPage);
    buttons+=button(currentAuditPage+1,'Next',false,currentAuditPage===totalPages);
    document.getElementById('audit-page-buttons').innerHTML=buttons;
}
function goToAuditPage(page) {
    currentAuditPage=page;
    renderAuditTable();
    globalThis.HealthIntelPagination?.showStart('audit-table-body');
}
function openLedgerRow(event, id) {
    if (event.target.closest('button, a, input, select, textarea')) return;
    if (event.type === 'keydown') {
        if (!['Enter', ' '].includes(event.key) || event.target !== event.currentTarget) return;
        event.preventDefault();
    }
    return viewLedgerEvent(id);
}
function ledgerPayload(log) {
    try { const value=JSON.parse(log.details); return value && typeof value==='object' && !Array.isArray(value)?value:{}; } catch { return {}; }
}
function viewLedgerEvent(id) {
    const log=allAuditLogs.find(row=>Number(row.id)===id);
    if(!log) return;
    const data=ledgerPayload(log);
    const field=(label,value)=>`<dl class="hi-ledger-detail-row"><dt>${escapeText(label)}</dt><dd>${escapeText(typeof value==='object'?JSON.stringify(value,null,2):value ?? 'Not recorded')}</dd></dl>`;
    let html=field('Actor',`${log.user_id} (${ledgerRole(log.role)})`)+field('Time',ledgerTime(log.created_at))+field('Action',log.action)
        +field('Outcome',log.outcome || 'Not recorded')+field('Affected record',log.target_type?`${log.target_type}: ${log.target_id || 'Not recorded'}`:'Not recorded')
        +field('Recorded details',HealthIntelText.auditDetails(log));
    for(const [key,label] of Object.entries({reason:'Reason',attribution:'Attribution',before:'Previous values',after:'New values',period:'Report period',barangay_id:'Barangay ID',purok:'Purok / zone',record_count:'Recorded case count',delivery:'Export confirmation'})) {
        if(data[key]!==undefined && data[key]!==null) html+=field(label,data[key]);
    }
    if(!data.before && !data.after) html+='<p class="mb-4 text-sm">Previous/new values were not recorded for this event.</p>';
    const related=log.target_type && log.target_id ? allAuditLogs.filter(row=>row.target_type===log.target_type && row.target_id===log.target_id) : [];
    const renderRelated = page => {
        const total=Math.max(1,Math.ceil(related.length/5));
        return '<div class="hi-related-event-list" role="region" aria-label="Related event cards">'+related.slice((page-1)*5,page*5).map(row=>`<article class="hi-related-event"><p class="hi-related-event-title">${escapeText(row.action)} · ${escapeText(row.outcome || 'Not recorded')}</p><p class="hi-related-event-time">${escapeText(ledgerTime(row.created_at))} · ${escapeText(row.user_id)}</p><p class="hi-related-event-details">${escapeText(HealthIntelText.auditDetails(row))}</p></article>`).join('')+'</div>'
            + renderHistoryPagination(page, total, `${related.length} loaded events`, 'Related activity log pages');
    };
    if(related.length) html+='<h3 class="font-bold mt-5 mb-3">Recent events for this reference</h3><div data-ledger-history>'+renderRelated(1)+'</div>';
    return Swal.fire({showCloseButton:true, closeButtonAriaLabel:"Close dialog",title:`Activity log entry #${id}`,customClass:{container:'hi-ledger-modal-host',popup:'hi-ledger-modal'},html:`<div class="text-left text-sm text-inherit">${html}</div>`,width:760,confirmButtonText:'Close',didOpen:()=>{
        const scrollBody=Swal.getHtmlContainer();
        scrollBody.tabIndex=0;
        const container=scrollBody.querySelector('[data-ledger-history]');
        if(!container)return;
        container.addEventListener('click',event=>{
            const button=event.target.closest('[data-history-page]');
            if(!button || !container.contains(button) || button.disabled)return;
            const page=Number(button.dataset.historyPage);
            if(!Number.isInteger(page) || page<1 || page>Math.ceil(related.length/5))return;
            const height=container.offsetHeight;
            if(height) container.style.minHeight=Math.max(height,parseFloat(container.style.minHeight)||0)+'px';
            container.innerHTML=renderRelated(page);
            globalThis.HealthIntelPagination?.showStart(container, scrollBody);
        });
    }});
}
