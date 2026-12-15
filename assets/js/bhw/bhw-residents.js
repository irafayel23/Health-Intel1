// BHW resident directory and linked visit and referral history.
// Classic script: load through bhw.html; cross-feature functions share its page scope.
      // 4. DIRECTORY & PROFILES
      let residentDirectoryPage = 1;
      let residentDirectoryQuery = '';
      let residentProfilesPerPage = 10;
      let residentRequest=0,residentController,residentMeta={total:0,page_count:1};
      let residentTimer;
      async function loadResidentDirectory() {
          residentController?.abort();residentController=new AbortController();const controller=residentController,id=++residentRequest;
          const grid=document.getElementById('resident-grid');if(!grid)return;
          grid.setAttribute('aria-busy','true');
          if(!window.residentDirectoryZones){try{const response=await fetch('http://localhost:3000/api/bhw/puroks',{signal:controller.signal}),result=await response.json();if(response.ok&&result.success){window.residentDirectoryZones=result.data;refreshResidentPurokOptions();}}catch{}}
          const params=new URLSearchParams({page:residentDirectoryPage,page_size:residentProfilesPerPage,q:document.getElementById('directory-search').value.trim(),purok:document.getElementById('resident-filter-purok').value,age_group:document.getElementById('resident-filter-age').value,profile_status:document.getElementById('resident-filter-status').value});
          if(window.currentBrgyId)params.set('barangay_id',window.currentBrgyId);
          const timer=setTimeout(()=>controller.abort(),15000);
          try{
              const response=await fetch('http://localhost:3000/api/residents?'+params,{signal:controller.signal}),result=await response.json();
              if(id!==residentRequest)return;
              if(!response.ok||!result.success||!Array.isArray(result.data))throw Error('Unavailable');
              residentMeta=result;residentDirectoryPage=result.page;residentDirectoryQuery=JSON.stringify(['q','purok','age_group','profile_status'].map(key=>params.get(key)));window.allResidents=result.data;
              renderDirectory(result.data);
          }catch(error){if(id!==residentRequest)return;grid.textContent='Resident profiles could not be loaded. Use Refresh residents to retry.';const pager=document.getElementById('resident-pager');if(pager)pager.hidden=true;document.getElementById('resident-pagination')?.replaceChildren();document.getElementById('resident-page-count').textContent='Records unavailable';}
          finally{clearTimeout(timer);if(id===residentRequest)grid.setAttribute('aria-busy','false');}
      }

      function residentZoneKey(value) {
          return String(value || '').trim().toLowerCase();
      }

      function refreshResidentPurokOptions() {
          const zones = new Map(HealthIntelEncoding.purokOptions(window.currentBrgyName)
              .map(({value,label})=>[residentZoneKey(value),label]));
          for (const value of (window.residentDirectoryZones || [])) { const key=residentZoneKey(value); if(key&&!zones.has(key))zones.set(key,String(value).trim()); }
          for (const person of (window.allResidents || [])) {
              const key = residentZoneKey(person.purok);
              if (key && !zones.has(key)) zones.set(key, String(person.purok).trim());
          }
          const choices = [...zones].sort((a,b)=>a[1].localeCompare(b[1], 'en', {numeric:true}));
          const select = document.getElementById('resident-filter-purok');
          const selected = residentZoneKey(select.value);
          select.replaceChildren(new Option('All puroks / zones',''),
              ...choices.map(([key,label])=>new Option(label,key)));
          select.value = zones.has(selected) ? selected : '';
      }

      function residentAgeGroup(person) {
          const recordedAge = window.HealthIntelDate ? HealthIntelDate.residentAge(person) : person.age;
          const age = Number(recordedAge);
          if (person.is_deceased || recordedAge == null || String(recordedAge).trim() === '' || !Number.isInteger(age) || age < 0 || age > 130) return 'unknown';
          if (age < 13) return 'child';
          if (age < 18) return 'teen';
          return age < 60 ? 'adult' : 'senior';
      }

      function clearResidentFilters() {
          for (const id of ['directory-search','resident-filter-purok','resident-filter-age','resident-filter-status']) document.getElementById(id).value = '';
          filterDirectory();
      }

      function changeResidentPageSize(value) {
          const size = Number(value);
          if (![5, 10, 15].includes(size) || size === residentProfilesPerPage) return;
          residentProfilesPerPage = size;
          residentDirectoryPage = 1;
          filterDirectory();
          globalThis.HealthIntelPagination?.showStart('resident-grid');
      }

      function filterDirectory() {
          const filterKey=JSON.stringify(['directory-search','resident-filter-purok','resident-filter-age','resident-filter-status'].map(id=>document.getElementById(id).value.trim()));
          if(filterKey!==residentDirectoryQuery){residentDirectoryPage=1;residentDirectoryQuery=filterKey;}
          clearTimeout(residentTimer);residentController?.abort();residentRequest++;
          residentTimer=setTimeout(()=>loadResidentDirectory(),200);
      }

      function renderDirectory(data) {
        const grid = document.getElementById("resident-grid");
        if(!grid) return;
        const totalPages = residentMeta.page_count;
        residentDirectoryPage = Math.max(1, Math.min(residentDirectoryPage, totalPages || 1));
        const first = (residentDirectoryPage - 1) * residentProfilesPerPage;
        renderResidentPagination(residentMeta.total, first, totalPages);

        if (data.length === 0) {
            grid.innerHTML = '<div class="col-span-full py-8 text-center text-[hsl(var(--muted-foreground))]">No residents found.</div>';
            return;
        }

        const rows = data.map(res => {
            const name = String(res.patient_name || [res.first_name,res.last_name].filter(Boolean).join(' ')).trim() || 'Name not recorded';
            const age = window.HealthIntelDate?.residentAge ? HealthIntelDate.residentAge(res) : res.age;
            const ageText = res.is_deceased ? 'Historical profile' : age == null ? 'Unknown' : escapeText(age)+' yrs'+(Number(age)>=60?' · Senior Citizen':'');
            return `<tr data-resident-id="${Number(res.id)}">
                <td class="resident-number">RES-${Number(res.id)}</td>
                <th scope="row"><button type="button" onclick="viewPatientProfile('${Number(res.id)}')" aria-label="View resident record for ${escapeText(name)}, RES-${Number(res.id)}">${escapeText(name)}</button></th>
                <td>${escapeText(res.purok || 'Not recorded')}</td>
                <td>${ageText}</td>
            </tr>`;
        }).join('');
        grid.innerHTML = `<table aria-label="Resident directory"><thead><tr><th scope="col">Resident ID</th><th scope="col">Resident name</th><th scope="col">Purok / zone</th><th scope="col">Age / status</th></tr></thead><tbody>${rows}</tbody></table>`;
        grid.querySelector('tbody').addEventListener('click', event => {
            if (event.target.closest('button')) return;
            const row = event.target.closest('[data-resident-id]');
            if (row) viewPatientProfile(row.dataset.residentId);
        });
      }

      function renderResidentPagination(total, first, totalPages) {
          const pager = document.getElementById('resident-pager');
          if (pager) pager.hidden = false;
          const count = document.getElementById('resident-page-count');
          if (count) count.textContent = total
              ? `Showing ${first + 1}–${Math.min(first + residentProfilesPerPage, total)} of ${total} residents`
              : 'Showing 0 of 0 residents';
          const container = document.getElementById('resident-pagination');
          if (!container) return;
          container.replaceChildren();
          if (totalPages <= 1) return;
          const addButton = (label, page, disabled = false) => {
              const button = document.createElement('button');
              button.type = 'button'; button.textContent = label; button.disabled = disabled;
              button.setAttribute('aria-label', label === 'Previous' ? 'Previous resident page' : label === 'Next' ? 'Next resident page' : `Resident page ${page}`);
              const selected = page === residentDirectoryPage && label !== 'Previous' && label !== 'Next';
              if (selected) button.setAttribute('aria-current', 'page');
              button.onclick = () => {
                  if (disabled) return;
                  residentDirectoryPage = page;
                  filterDirectory();
                  globalThis.HealthIntelPagination?.showStart('resident-grid');
              };
              container.append(button);
          };
          addButton('Previous', residentDirectoryPage - 1, residentDirectoryPage === 1);
          const pages = new Set([1, totalPages]);
          for (let page = Math.max(1, residentDirectoryPage - 2); page <= Math.min(totalPages, residentDirectoryPage + 2); page++) pages.add(page);
          let previous = 0;
          for (const page of [...pages].sort((a, b) => a - b)) {
              if (page - previous > 1) {
                  const gap = document.createElement('span'); gap.textContent = '…';
                  gap.setAttribute('aria-hidden', 'true'); gap.className = 'px-1 text-[hsl(var(--muted-foreground))]';
                  container.append(gap);
              }
              addButton(String(page), page); previous = page;
          }
          addButton('Next', residentDirectoryPage + 1, residentDirectoryPage === totalPages);
      }

      let bhwPatientHistory;
      function viewPatientProfile(residentId) {
          const data = (window.allResidents || []).find(person => Number(person.id) === Number(residentId));
          if (!data) return Swal.fire('Resident profile unavailable', 'Refresh the resident list and try again.', 'info');
          const name = String(data.patient_name || [data.first_name, data.last_name].filter(Boolean).join(' ')).trim() || 'Name not recorded';
          const parts = name.split(/\s+/);
          document.getElementById('profile-initials').textContent = (parts[0][0] + (parts.length > 1 ? parts.at(-1)[0] : '')).toUpperCase();
          document.getElementById('profile-name').textContent = name;
          document.getElementById('profile-purok').textContent = data.purok || 'Purok not recorded';
          const age = HealthIntelDate.residentAge(data);
          document.getElementById('profile-age').textContent = data.is_deceased ? 'Historical profile' : age ?? 'Age not recorded';
          document.getElementById('profile-age-unit').hidden = Boolean(data.is_deceased) || age == null;
          const modal = document.getElementById('patientProfileModal');
          const visits = document.getElementById('bhw-profile-history');
          visits.dataset.residentId = String(data.id);
          visits.dataset.readOnly = String(Boolean(data.is_deceased));
          modal.querySelector('.bhw-profile-content').scrollTop = 0;
          bhwPatientHistory ??= HealthIntelReferrals.mountPatientHistory(visits);
          bhwPatientHistory.load(true);
          HealthIntelModal.open(modal);
      }
      function closeProfileModal() {
        const modal = document.getElementById("patientProfileModal");
        HealthIntelModal.close(modal);
      }
