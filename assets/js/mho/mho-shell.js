// MHO sidebar and theme controls.
// Classic script: load through mho.html; cross-feature functions share its page scope.
// Desktop navigation stays visible. portal-navigation.js wraps this hook
// to open and close the drawer on mobile only.
function toggleSidebar() {}

function toggleDarkMode() {
    HealthIntelTheme.toggle();
}

document.addEventListener('DOMContentLoaded', () => {
    const tooltip = document.getElementById('mho-cursor-tooltip');
    const selector = '[data-mho-hint]';
    const hide = () => tooltip.classList.remove('is-visible');

    document.addEventListener('pointermove', event => {
        const target = event.target.closest(selector);
        if (event.pointerType !== 'mouse' || !target || target.disabled) return hide();
        tooltip.textContent = target.dataset.mhoHint;
        const {clientWidth,clientHeight} = document.documentElement;
        const left = Math.max(8, Math.min(event.clientX + 14, clientWidth - tooltip.offsetWidth - 8));
        const below = event.clientY + 18;
        const top = below + tooltip.offsetHeight + 8 <= clientHeight
            ? below : Math.max(8, event.clientY - tooltip.offsetHeight - 10);
        tooltip.style.left = left + 'px';
        tooltip.style.top = top + 'px';
        tooltip.classList.add('is-visible');
    });
    document.addEventListener('pointerout', event => {
        const target = event.target.closest(selector);
        if (target && !target.contains(event.relatedTarget)) hide();
    });
    document.addEventListener('scroll', hide, true);
    document.addEventListener('click', hide, true);
    document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); });
    window.addEventListener('blur', hide);
    window.addEventListener('health-intel:map-fullscreen-change', hide);
});

const mhoPageSizes = [5, 10, 15];
const mhoDefaultPageSize = 10;

function renderMhoPages(host, page, total, label, pageSize, resultRange) {
    const first = Math.max(1, Math.min(page - 2, total - 4));
    const last = Math.min(total, first + 4);
    const controls = [];
    for (let number = first; number <= last; number++) {
        controls.push(`<button type="button" data-mho-page="${number}" aria-label="Page ${number}" ${number === page ? 'aria-current="page"' : ''}>${number}</button>`);
    }
    const status = `<span${pageSize === undefined ? '' : ' class="sr-only"'} role="status">Page ${page} of ${total}</span>`;
    const span = resultRange?.total ? `${resultRange.first}–${resultRange.last} of ${resultRange.total}` : '0';
    const range = resultRange ? `<span role="status">Showing ${span} referrals</span>` : '';
    const sizeOptions = pageSize === undefined ? '' : `<label class="mho-page-size">
        Rows per page
        <select data-mho-page-size>${mhoPageSizes.map(size => `<option value="${size}"${size === pageSize ? ' selected' : ''}>${size}</option>`).join('')}</select>
    </label>`;
    host.innerHTML = `${sizeOptions}${status}${range}<nav aria-label="${label}">
        <button type="button" data-mho-page="${page - 1}" ${page === 1 ? 'disabled' : ''}>Previous</button>
        ${controls.join('')}
        <button type="button" data-mho-page="${page + 1}" ${page === total ? 'disabled' : ''}>Next</button>
    </nav>`;
}
