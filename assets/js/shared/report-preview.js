(() => {
    async function show(blob, filename, title = 'Report preview') {
        if (blob.type.toLowerCase() !== 'application/pdf' || !blob.size) {
            throw new Error('The report did not return a PDF.');
        }
        if (document.querySelector('.hi-report-preview[open]')) return;
        const trigger = document.activeElement;
        const dialog = document.createElement('dialog');
        dialog.className = 'hi-report-preview';
        dialog.setAttribute('aria-labelledby', 'hi-report-preview-title');
        dialog.innerHTML = `<header class="hi-report-preview-header">
            <div>
                <p class="hi-report-preview-label">PDF preview</p>
                <h2 id="hi-report-preview-title"></h2>
            </div>
            <form method="dialog"><button class="hi-report-button" autofocus>Close</button></form>
        </header>
        <iframe class="hi-report-preview-document" title="Report PDF" tabindex="-1"></iframe>
        <footer class="hi-report-preview-footer">
            <a class="hi-report-button" target="_blank" rel="noopener noreferrer">Open in new tab</a>
            <a class="hi-report-button hi-report-button--primary">Download PDF</a>
        </footer>`;
        dialog.querySelector('h2').textContent = title;
        const pdfUrl = URL.createObjectURL(blob);
        dialog.querySelector('iframe').src = pdfUrl + '#page=1&view=FitH&toolbar=0&navpanes=0';
        const [open, download] = dialog.querySelectorAll('a');
        open.href = download.href = pdfUrl;
        download.download = filename;

        document.body.appendChild(dialog);
        return new Promise((resolve, reject) => {
            const observer = new MutationObserver(() => { if (!dialog.isConnected) finish(); });
            const finish = error => {
                observer.disconnect();
                dialog.remove();
                URL.revokeObjectURL(pdfUrl);
                if (trigger?.isConnected) trigger.focus();
                if (error) reject(error);
                else resolve();
            };
            dialog.addEventListener('close', () => finish(), {once: true});
            observer.observe(document.body, {childList: true});
            try { dialog.showModal(); }
            catch (error) { finish(error); }
        });
    }

    async function fetchPdf(url, fallbackName, title) {
        const response = await fetch(url);
        if (!response.ok) throw new Error('The report could not be opened.');
        const disposition = response.headers.get('Content-Disposition') || '';
        const filename = /filename="?([^";]+)"?/i.exec(disposition)?.[1] || fallbackName;
        return show(await response.blob(), filename, title);
    }

    window.HealthIntelReportPreview = {fetch: fetchPdf, show};
})();
