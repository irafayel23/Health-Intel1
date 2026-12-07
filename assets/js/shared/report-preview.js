(() => {
    const vendorUrl = new URL('../vendor/pdfjs-6.5.438/', document.currentScript.src);

    async function renderPages(blob, container, preview) {
        const pdfjs = await import(new URL('pdf.min.mjs', vendorUrl).href);
        if (preview.closed) return;
        pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', vendorUrl).href;
        preview.task = pdfjs.getDocument({data: new Uint8Array(await blob.arrayBuffer()), useWasm: false, useSystemFonts: true});
        if (preview.closed) {
            await preview.task.destroy();
            return;
        }
        const pdf = await preview.task.promise;
        const status = container.querySelector('[role="status"]');
        for (let pageNumber = 1; pageNumber <= pdf.numPages && !preview.closed; pageNumber++) {
            const page = await pdf.getPage(pageNumber);
            if (preview.closed) break;
            const fitWidth = Math.min(1000, Math.max(1, container.clientWidth - 24));
            const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
            const scale = fitWidth * pixelRatio / page.getViewport({scale: 1}).width;
            const viewport = page.getViewport({scale});
            const canvas = document.createElement('canvas');
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            canvas.style.width = Math.round(fitWidth) + 'px';
            canvas.setAttribute('role', 'img');
            canvas.setAttribute('aria-label', 'PDF page ' + pageNumber + ' of ' + pdf.numPages);
            await page.render({canvas, viewport}).promise;
            if (preview.closed) break;
            container.append(canvas);
            status.hidden = true;
            page.cleanup();
        }
    }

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
        <div class="hi-report-preview-document" role="region" aria-label="Report pages" tabindex="0">
            <p role="status">Loading report preview…</p>
        </div>
        <footer class="hi-report-preview-footer">
            <a class="hi-report-button hi-report-button--primary">Download PDF</a>
        </footer>`;
        dialog.querySelector('h2').textContent = title;
        const pdfUrl = URL.createObjectURL(blob);
        const pages = dialog.querySelector('.hi-report-preview-document');
        const preview = {closed:false, task:null};
        const download = dialog.querySelector('a');
        download.href = pdfUrl;
        download.download = filename;

        document.body.appendChild(dialog);
        return new Promise((resolve, reject) => {
            const observer = new MutationObserver(() => { if (!dialog.isConnected) finish(); });
            const finish = error => {
                preview.closed = true;
                preview.task?.destroy().catch(() => {});
                observer.disconnect();
                dialog.remove();
                URL.revokeObjectURL(pdfUrl);
                if (trigger?.isConnected) trigger.focus();
                if (error) reject(error);
                else resolve();
            };
            dialog.addEventListener('close', () => finish(), {once: true});
            observer.observe(document.body, {childList: true});
            try {
                dialog.showModal();
                renderPages(blob, pages, preview).catch(() => {
                    if (preview.closed) return;
                    const status = pages.querySelector('[role="status"]');
                    status.hidden = false;
                    status.textContent = 'The preview could not load. Use Download PDF to view the report.';
                });
            }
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
