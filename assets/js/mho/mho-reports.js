// MHO report download actions.
// Classic script: load through mho.html; cross-feature functions share its page scope.



      // ==========================================
      // MHO report summaries (Backend); official mappings remain unvalidated.
      // ==========================================
      function initializeMhoReportPeriods(today = HealthIntelDate.todayInManila()) {
        const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
        const date = new Date(today + 'T00:00:00Z');
        const selectYear = (id, year) => {
          const select = document.getElementById(id);
          const value = String(year);
          if (![...select.options].some(option => option.value === value)) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = value;
            select.prepend(option);
          }
          select.value = value;
        };
        document.getElementById('fhsis-month').value = months[date.getUTCMonth()];
        selectYear('fhsis-year', date.getUTCFullYear());
      }

      document.addEventListener('DOMContentLoaded', () => {
        initializeMhoReportPeriods();
        return initializeBarangayReport();
      });

      function initializeBarangayReport() {
        const form = document.getElementById('barangay-report-form');
        const place = document.getElementById('barangay-report-place');
        const year = document.getElementById('barangay-report-year');
        const month = document.getElementById('barangay-report-month');
        const download = document.getElementById('barangay-report-download');
        const previewButton = document.getElementById('barangay-report-preview');
        const status = document.getElementById('barangay-report-status');
        const retry = document.getElementById('barangay-report-retry');
        const endpoint = HealthIntel.apiOrigin + '/api/mho/reports/historical-counts';
        const formatter = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' });
        const monthValues = Array.from({length:12}, (_, index) => String(index + 1).padStart(2, '0'));
        const monthLabel = value => formatter.format(new Date(Date.UTC(2020, Number(value) - 1, 1)));
        let periodsByPlace;

        function setOptions(select, values, label = value => value) {
          const previous = select.value;
          select.replaceChildren(...values.map(value => new Option(label(value), value)));
          select.value = values.includes(previous) ? previous : (values[0] ?? '');
          select.disabled = values.length === 0;
        }

        function updateReportAvailability() {
          const available = periodsByPlace[place.value].includes(year.value + '-' + month.value);
          download.disabled = previewButton.disabled = !available;
          status.textContent = available ? '' : 'No historical report data for ' + monthLabel(month.value) + ' ' + year.value + '.';
        }

        function updateMonths() {
          const covered = periodsByPlace[place.value]
            .filter(period => period.startsWith(year.value + '-'))
            .map(period => period.slice(5));
          const previous = month.value;
          setOptions(month, monthValues, value => monthLabel(value) + (covered.includes(value) ? '' : ' (no data)'));
          month.value = covered.includes(previous) ? previous : (covered[0] ?? monthValues[0]);
          updateReportAvailability();
        }

        function updateYears() {
          setOptions(year, [...new Set(periodsByPlace[place.value].map(period => period.slice(0, 4)))]);
          updateMonths();
        }

        async function loadPeriods() {
          retry.hidden = true;
          status.textContent = 'Loading report periods…';
          try {
            const response = await fetch(endpoint + '?report=barangay');
            const data = await response.json();
            const places = Object.keys(data.barangayPeriods ?? {});
            if (!response.ok || !data.success || !places.length) throw new Error();
            periodsByPlace = data.barangayPeriods;
            setOptions(place, places);
            updateYears();
          } catch {
            status.textContent = 'Report periods could not be loaded.';
            retry.hidden = false;
          }
        }

        for (const select of [place, month, year]) {
          window.HealthIntelEncoding?.enhanceSelect(select);
        }
        place.addEventListener('change', updateYears);
        year.addEventListener('change', updateMonths);
        month.addEventListener('change', updateReportAvailability);
        retry.addEventListener('click', loadPeriods);
        form.addEventListener('submit', async event => {
          event.preventDefault();
          if (download.disabled || !place.value || !month.value || !year.value) return;
          const query = new URLSearchParams({ barangay: place.value, month: month.value, year: year.value, format: 'pdf' });
          const preview = event.submitter === previewButton;
          const title = `Barangay case report · ${place.value} · ${monthLabel(month.value)} ${year.value}`;
          place.disabled = year.disabled = month.disabled = download.disabled = true;
          if (!preview) Swal.fire({ title: 'Generating report...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
          try {
            const url = endpoint + '?' + query;
            const name = 'Barangay_Case_Report.pdf';
            if (preview) {
              await HealthIntelReportPreview.fetch(url, name, title);
              return;
            }
            await HealthIntel.download(url, {}, name);
            Swal.fire({ icon: 'success', title: 'Download started', text: 'Your barangay PDF is ready.' });
          } catch (error) {
            Swal.fire({ icon: 'error', title: 'Report unavailable', text: error.message || 'The PDF could not be opened.' });
          } finally {
            place.disabled = year.disabled = month.disabled = download.disabled = false;
          }
        });
        return loadPeriods();
      }

      async function generateOfficialPDF(reportType, preview = false) {
        let historicalPeriod;
        let url;
        if (reportType === 'FHSIS') {
          const params = new URLSearchParams({ month: document.getElementById('fhsis-month').value, year: document.getElementById('fhsis-year').value });
          historicalPeriod = params;
          url = 'http://localhost:3000/api/mho/reports/fhsis?' + params;
        } else if (reportType === 'TODAY') {
          return HealthIntelDailyReports.download('mho', preview);
        } else return;
        if (!preview) Swal.fire({ title: 'Generating report...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
        try {
          if (historicalPeriod && typeof HistoricalReports !== 'undefined') {
            const month = historicalPeriod.get('month');
            const historicalPdf = await HistoricalReports.pdfUrl('mho', historicalPeriod.get('year'), month);
            if (month === 'all' && !historicalPdf) throw new Error('The historical dataset has no months for this year.');
            url = historicalPdf || url;
          }
          const name = reportType + '_Report.pdf';
          if (preview) {
            const year = historicalPeriod.get('year');
            const month = historicalPeriod.get('month');
            const title = month === 'all' ? `Annual case summary · ${year}` : `Monthly case summary · ${month} ${year}`;
            await HealthIntelReportPreview.fetch(url, name, title);
            return;
          }
          await HealthIntel.download(url, {}, name);
          Swal.fire({ icon: 'success', title: 'Download started', text: 'Your ' + reportType + ' PDF is ready.' });
        } catch (error) {
          Swal.fire({ icon: 'error', title: 'Report unavailable', text: error.message });
        }
      }
