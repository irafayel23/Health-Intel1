(() => {
    const originalFetch = window.fetch.bind(window);
    const apiOrigin = window.HEALTH_INTEL_API_ORIGIN ||
        (window.location.protocol === 'https:' ? window.location.origin : 'http://localhost:3000');
    const tokenKey = 'health_intel_token';
    const azureProfilePolicy = window.location.origin === 'https://health-intel.eastasia.cloudapp.azure.com';
    const profileKey = 'health_intel_browser_session';
    const tabKey = 'health_intel_browser_session_owner';
    const idleWindowMs = 15 * 60 * 1000;
    const profileLock = work => navigator.locks.request(profileKey, work);
    function profileSession() {
        try { return JSON.parse(localStorage.getItem(profileKey)); }
        catch { return null; }
    }
    function writeProfileSession(id, expires) {
        // Only a random owner ID and expiry are shared. Tokens remain in sessionStorage.
        localStorage.setItem(profileKey, JSON.stringify({id, expires}));
    }
    const browserSession = azureProfilePolicy ? {
        runSignIn: profileLock,
        occupied() { return profileSession()?.expires > Date.now(); },
        register(result, requestedAt) {
            const id = crypto.randomUUID();
            const expires = Number.isFinite(result.idle_expires_at) && Number.isFinite(result.server_time)
                ? requestedAt + Math.max(0, result.idle_expires_at - result.server_time) * 1000 : Date.now() + idleWindowMs;
            writeProfileSession(id, expires);
            sessionStorage.setItem(tabKey, id);
        }
    } : null;
    function allowedProfile() {
        return !azureProfilePolicy || (!!sessionStorage.getItem(tabKey) && profileSession()?.id === sessionStorage.getItem(tabKey));
    }
    async function adoptProfile() {
        if (!azureProfilePolicy || sessionStorage.getItem(tabKey)) return allowedProfile();
        return profileLock(() => {
            const owner = sessionStorage.getItem(tabKey);
            if (owner) return allowedProfile();
            if (browserSession.occupied()) return false;
            browserSession.register({}, Date.now());
            return true;
        });
    }
    localStorage.removeItem(tokenKey);
    localStorage.removeItem('active_user_id');
    const publicPaths = new Set(['/api/login', '/api/activate-staff', '/api/redeem-staff-reset',
        '/api/forgot-password', '/api/reset-password']);
    let leaving = false;
    const pageRole = /\/(bhw|mho|admin|superadmin)\.html$/.exec(window.location.pathname)?.[1];
    let pageToken = pageRole ? sessionStorage.getItem(tokenKey) : null;
    let sessionEnded = false;
    let idleDeadline = 0, idleTimer, idleWarning, idleCheck, lastActivity = -Infinity, pendingActivity;
    const warningMs = 60_000;
    function dismissIdleWarning() {
        if (!idleWarning) return;
        idleWarning.dialog.close();
        idleWarning.dialog.remove();
        idleWarning = null;
    }
    function applyIdleDeadline(result, token, sentAt) {
        if (sessionEnded || token !== pageToken || !Number.isFinite(result?.idle_expires_at) || !Number.isFinite(result.server_time)) return;
        const nextDeadline = sentAt + Math.max(0, result.idle_expires_at - result.server_time) * 1000;
        idleDeadline = Math.max(idleDeadline, nextDeadline);
        if (azureProfilePolicy && allowedProfile()) {
            const id = sessionStorage.getItem(tabKey);
            const deadline = idleDeadline;
            void profileLock(() => {
                if (!sessionEnded && allowedProfile() && profileSession()?.id === id) writeProfileSession(id, deadline);
            }).catch(() => {});
        }
        showIdleStatus();
    }
    function showIdleStatus() {
        clearTimeout(idleTimer);
        if (sessionEnded || !idleDeadline) return;
        const remaining = idleDeadline - Date.now();
        if (remaining <= 0) {
            dismissIdleWarning();
            if (!idleCheck) idleCheck = verifyIdleDeadline().finally(() => { idleCheck = null; });
            return;
        }
        if (remaining <= warningMs && !document.hidden && document.body) {
            if (!idleWarning) renderIdleWarning();
            const seconds = Math.ceil(remaining / 1000);
            idleWarning.countdown.textContent = 'Signing out in ' + seconds + (seconds === 1 ? ' second.' : ' seconds.');
        } else dismissIdleWarning();
        idleTimer = setTimeout(showIdleStatus, remaining <= warningMs ? Math.min(remaining, 1000) : remaining - warningMs);
    }
    async function verifyIdleDeadline() {
        const deadline = idleDeadline;
        try { await refreshSession({ signal: AbortSignal.timeout(4000) }); }
        catch { /* Require server confirmation at the last known deadline. */ }
        if (!sessionEnded && idleDeadline <= deadline) lockPortal('IDLE_TIMEOUT');
    }
    async function refreshSession(options) {
        const token = pageToken;
        const sentAt = Date.now();
        const response = await window.fetch(apiOrigin + '/api/session', options);
        const result = await response.json();
        applyIdleDeadline(result, token, sentAt);
        return result;
    }
    async function recordActivity() {
        if (sessionEnded || !pageToken || !idleDeadline) return;
        if (pendingActivity) return pendingActivity;
        const token = pageToken;
        const sentAt = Date.now();
        lastActivity = sentAt;
        pendingActivity = (async () => {
            const response = await window.fetch(apiOrigin + '/api/session/activity', { method: 'POST', signal: AbortSignal.timeout(5000) });
            applyIdleDeadline(await response.json(), token, sentAt);
        })();
        try { await pendingActivity; } finally { pendingActivity = null; }
    }
    function renderIdleWarning() {
        const dialog = document.createElement('dialog');
        dialog.setAttribute('aria-labelledby', 'idle-warning-title');
        dialog.setAttribute('aria-describedby', 'idle-warning-message');
        const panel = document.createElement('div');
        panel.className = 'p-5 rounded-2xl border border-slate-200 bg-white text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-50';
        const title = document.createElement('h2');
        title.id = 'idle-warning-title';
        title.className = 'text-xl font-bold';
        title.textContent = 'Still using Health-Intel?';
        const message = document.createElement('p');
        message.id = 'idle-warning-message';
        message.textContent = 'Your session is about to end because of inactivity.';
        const countdown = document.createElement('p');
        countdown.className = 'my-3 font-semibold';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'w-full min-h-12 rounded-xl bg-emerald-700 hover:bg-emerald-800 px-4 py-3 text-sm font-semibold text-white';
        button.textContent = 'Stay signed in';
        button.addEventListener('click', async () => {
            button.disabled = true;
            try { await recordActivity(); }
            catch { message.textContent = 'Could not confirm your session. Check your connection and try again.'; }
            finally { button.disabled = false; }
        });
        dialog.addEventListener('cancel', event => event.preventDefault());
        panel.append(title, message, countdown, button);
        dialog.append(panel);
        document.body.append(dialog);
        idleWarning = { dialog, countdown };
        dialog.showModal();
        button.focus();
    }
    const lockPortal = (reason) => {
        if (sessionEnded) return;
        const signedInElsewhere = reason === 'OTHER_SIGN_IN';
        const browserSignInChanged = !signedInElsewhere && !!sessionStorage.getItem(tokenKey) &&
            sessionStorage.getItem(tokenKey) !== pageToken;
        sessionEnded = true;
        clearTimeout(idleTimer);
        dismissIdleWarning();
        // Never erase a newer sign-in made in another tab.
        if (sessionStorage.getItem(tokenKey) === pageToken) clearSession();
        if (reason === 'IDLE_TIMEOUT' && !browserSignInChanged) {
            document.body?.replaceChildren();
            window.location.replace('index.html');
            return;
        }
        const render = () => {
            if (!document.body || !document.createElement) {
                window.location.replace('index.html');
                return;
            }
            const element = (tag, classes, text) => {
                const node = document.createElement(tag);
                node.className = classes;
                if (text) node.textContent = text;
                return node;
            };
            const icon = name => {
                const node = element('i', 'w-5 h-5 shrink-0');
                node.setAttribute('data-lucide', name);
                node.setAttribute('aria-hidden', 'true');
                return node;
            };
            const backdrop = element('div', 'w-full h-full overflow-y-auto flex items-start p-3 bg-slate-100 dark:bg-slate-950');
            const panel = element('section', 'my-auto mx-auto max-w-lg w-full shrink-0 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-950 dark:text-slate-50 p-5 shadow-sm');
            panel.setAttribute('role', 'alert');
            panel.setAttribute('aria-labelledby', 'session-ended-title');
            const brand = element('div', 'flex items-center gap-2 text-xs font-bold tracking-widest text-emerald-800 dark:text-emerald-300', 'HEALTH-INTEL');
            const logo = element('img', 'w-9 h-9 object-contain');
            logo.src = 'assets/img/Health-Intel-Symbol.png';
            logo.alt = '';
            logo.width = 36;
            logo.height = 36;
            const brandName = element('span', '', 'HEALTH-INTEL');
            brand.textContent = '';
            brand.append(logo, brandName);
            const heading = element('div', 'flex items-center gap-3 mt-3 mb-3');
            const lock = element('span', 'w-12 h-12 shrink-0 rounded-2xl bg-emerald-50 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 flex items-center justify-center');
            lock.append(icon('lock-keyhole'));
            const headingText = element('div', 'min-w-0');
            const eyebrow = element('p', 'text-xs font-semibold tracking-widest text-emerald-800 dark:text-emerald-300', 'ACCOUNT SECURITY');
            const title = element('h1', 'mt-1 text-2xl font-bold leading-tight', signedInElsewhere ? 'Signed in elsewhere' : browserSignInChanged ? 'Sign-in changed in this tab' : 'Please sign in again');
            title.id = 'session-ended-title';
            headingText.append(eyebrow, title);
            heading.append(lock, headingText);
            const description = element('p', 'text-sm leading-relaxed text-slate-700 dark:text-slate-200', signedInElsewhere ? 'This browser session has ended because this account was signed in from another tab, browser or device.' : browserSignInChanged ? 'The account signed in to this tab changed. Sign in again to use this page.' : 'This browser session has ended. Patient information is hidden and further saves are blocked.');
            const steps = element('div', 'my-3');
            for (const [name, label, text] of [
                ['log-in', 'Return to your account', 'Sign in to continue. Unsaved entries are not stored.'],
                ['clipboard-list', 'Check recent records first', 'A submission already sent may have completed. Check before entering it again.']
            ]) {
                const step = element('div', 'flex items-start gap-3 py-3 border-b border-slate-200 dark:border-slate-700');
                const symbol = element('span', 'mt-0.5 text-emerald-800 dark:text-emerald-300');
                symbol.append(icon(name));
                const copy = element('div', 'min-w-0');
                copy.append(element('h2', 'text-sm font-semibold', label), element('p', 'mt-1 text-sm leading-relaxed text-slate-700 dark:text-slate-200', text));
                step.append(symbol, copy);
                steps.append(step);
            }
            const button = element('button', 'w-full min-h-12 flex items-center justify-center gap-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 dark:bg-emerald-300 dark:hover:bg-emerald-200 text-white dark:text-emerald-950 px-4 py-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 dark:focus-visible:outline-emerald-300', 'Return to sign in');
            button.type = 'button';
            button.append(icon('arrow-right'));
            button.addEventListener('click', () => window.location.replace('index.html'));
            const reason = element('p', 'mt-3 text-xs leading-relaxed text-slate-700 dark:text-slate-200', signedInElsewhere || browserSignInChanged ? 'Patient information is hidden and further saves are blocked.' : 'Ended by a sign-out, expired session or account security change.');
            panel.append(brand, heading, description, steps, button, reason);
            // Remove patient content, including any open entry dialog. Do not
            // persist unfinished medical information in browser storage.
            backdrop.append(panel);
            document.body.replaceChildren(backdrop);
            window.lucide?.createIcons();
            button.focus();
        };
        if (document.body) render();
        else document.addEventListener('DOMContentLoaded',render,{once:true});
    };
    const clearSession = () => {
        let released;
        if (azureProfilePolicy) {
            const id = sessionStorage.getItem(tabKey);
            sessionStorage.removeItem(tabKey);
            if (id) released = profileLock(() => {
                if (profileSession()?.id === id) localStorage.removeItem(profileKey);
            }).catch(() => {});
        }
        sessionStorage.removeItem(tokenKey);
        sessionStorage.removeItem('active_user_id');
        return released;
    };
    const signInAgain = () => {
        clearSession();
        if (!leaving) { leaving = true; window.location.replace('index.html'); }
    };
    const profileChannel = azureProfilePolicy && typeof BroadcastChannel === 'function'
        ? new BroadcastChannel(profileKey) : null;
    if (profileChannel) profileChannel.addEventListener('message', ({data}) => {
        if (data?.type !== 'request' || !browserSession.occupied() || !allowedProfile()) return;
        const token = sessionStorage.getItem(tokenKey);
        const owner = sessionStorage.getItem(tabKey);
        if (token && data.owner === owner) {
            profileChannel.postMessage({type:'response', owner, request:data.request, token});
        }
    });
    function resumeProfileSession() {
        if (!browserSession?.occupied()) return null;
        const existingToken = sessionStorage.getItem(tokenKey);
        if (existingToken && !pageRole && allowedProfile()) {
            return originalFetch(apiOrigin + '/api/session', {headers:{Authorization:'Bearer '+existingToken}, signal:AbortSignal.timeout(4000), cache:'no-store'})
                .then(async response => {
                    if (!response.ok || !allowedProfile()) return false;
                    const {user} = await response.json();
                    if (!allowedProfile() || !['bhw','mho','admin','superadmin'].includes(user?.role)) return false;
                    window.location.replace(user.role + '.html');
                    return true;
                }).catch(() => false);
        }
        if (!profileChannel || existingToken) return null;
        const owner = profileSession().id;
        const request = crypto.randomUUID();
        return new Promise(resolve => {
            let finished = false;
            function finish(restored) {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                profileChannel.removeEventListener('message', receive);
                resolve(restored);
            }
            async function receive({data}) {
                if (finished || data?.type !== 'response' || data.owner !== owner || data.request !== request ||
                    typeof data.token !== 'string' || profileSession()?.id !== owner) return;
                try {
                    const response = await originalFetch(apiOrigin + '/api/session', {
                        headers:{Authorization:'Bearer '+data.token}, signal:AbortSignal.timeout(3500), cache:'no-store'
                    });
                    if (!response.ok) return;
                    const {user} = await response.json();
                    if (finished || profileSession()?.id !== owner || sessionStorage.getItem(tokenKey) ||
                        !user?.system_id || !['bhw','mho','admin','superadmin'].includes(user.role)) return;
                    sessionStorage.setItem(tokenKey, data.token);
                    sessionStorage.setItem(tabKey, owner);
                    sessionStorage.setItem('active_user_id', user.system_id);
                    finish(true);
                    if (pageRole === user.role) window.location.reload();
                    else window.location.replace(user.role + '.html');
                } catch { /* Another tab may offer a newer valid session. */ }
            }
            const timer = setTimeout(() => finish(false), 4000);
            profileChannel.addEventListener('message', receive);
            profileChannel.postMessage({type:'request', owner, request});
        });
    }
    const resumedProfile = resumeProfileSession();
    const isApiUrl = url => url.origin === new URL(apiOrigin).origin && url.pathname.startsWith('/api/');
    window.fetch = async (input, options = {}) => {
        const url = new URL(input instanceof Request ? input.url : input, window.location.href);
        let target = input;
        if (url.origin === 'http://localhost:3000' && url.origin !== new URL(apiOrigin).origin) {
            const configured = new URL(apiOrigin);
            url.protocol = configured.protocol;
            url.host = configured.host;
            url.port = configured.port;
            target = input instanceof Request ? new Request(url.href, input) : url.href;
        }
        if (!isApiUrl(url) || publicPaths.has(url.pathname)) return originalFetch(target, options);
        if (resumedProfile && await resumedProfile) throw new Error('Opening the signed-in account.');
        const token = sessionStorage.getItem(tokenKey);
        if (pageRole && (sessionEnded || token !== pageToken)) { lockPortal(); throw new Error('This browser session has ended.'); }
        if (!token) { signInAgain(); throw new Error('Please sign in to continue.'); }
        if (azureProfilePolicy && !await adoptProfile()) { lockPortal(); throw new Error('This browser session has ended.'); }
        const headers = new Headers(input instanceof Request ? input.headers : undefined);
        new Headers(options.headers).forEach((value, name) => headers.set(name, value));
        headers.set('Authorization', `Bearer ${token}`);
        const response = await originalFetch(target, { ...options, headers });
        // An older in-flight request must not end a newly renewed password session.
        if (pageRole && token !== pageToken) throw new Error('An older session response was discarded.');
        if (pageRole && url.pathname === '/api/change-password' && response.ok && !sessionEnded && sessionStorage.getItem(tokenKey) === pageToken) {
            const updated = await response.clone().json();
            if (sessionEnded || pageToken !== token || sessionStorage.getItem(tokenKey) !== token || !allowedProfile()) { lockPortal(); throw new Error('Sign-in changed during password update.'); }
            if (updated.success && typeof updated.token === 'string' && updated.token) {
                if (azureProfilePolicy) await profileLock(() => {
                    if (!allowedProfile()) throw new Error('The browser session ended during password update.');
                    browserSession.register(updated, Date.now());
                });
                pageToken = updated.token;
                sessionStorage.setItem(tokenKey, pageToken);
                idleDeadline = 0;
                clearTimeout(idleTimer);
                dismissIdleWarning();
                lastActivity = -Infinity;
                applyIdleDeadline(updated, pageToken, Date.now());
            } else throw new Error('Session renewal failed. Please sign in again.');
        }
        if (pageRole && (sessionEnded || sessionStorage.getItem(tokenKey) !== pageToken || !allowedProfile())) { lockPortal(); throw new Error('This browser session has ended.'); }
        if (!response.ok) {
            let detail = {};
            try { detail = await response.clone().json(); } catch { /* A non-JSON failure still needs a useful message. */ }
            if (['AUTH_REQUIRED', 'SESSION_INVALID', 'SESSION_INACTIVE', 'SESSION_REPLACED', 'ACCOUNT_INACTIVE'].includes(detail.code)) {
                if (pageRole) lockPortal(detail.code === 'SESSION_INACTIVE' ? 'IDLE_TIMEOUT' : detail.reason);
                else if (sessionStorage.getItem(tokenKey) === token) signInAgain();
            }
            throw Object.assign(new Error(detail.error || `Request failed (${response.status}). Please try again.`), { status: response.status, code: typeof detail.code === 'string' ? detail.code : undefined });
        }
        return response;
    };
    async function download(url, options = {}, fallbackName = 'health_intel_download') {
        const response = await window.fetch(url, options);
        const blob = await response.blob();
        const disposition = response.headers.get('Content-Disposition') || '';
        const name = /filename="?([^";]+)"?/i.exec(disposition)?.[1] || fallbackName;
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
    }
    let logoutRequest;
    function logout() {
        if(logoutRequest)return logoutRequest;
        const token=sessionStorage.getItem(tokenKey);
        if(pageRole && (sessionEnded || token !== pageToken || !allowedProfile())){lockPortal();return Promise.reject(new Error('This browser session has ended.'));}
        if(!token){clearSession();return Promise.resolve();}
        logoutRequest=(async()=>{
            const controller=new AbortController(),deadline=setTimeout(()=>controller.abort(),10000);
            try {
                const response=await originalFetch(`${apiOrigin}/api/logout`,{method:'POST',headers:{Authorization:`Bearer ${token}`},signal:controller.signal});
                if(!response.ok && response.status!==401)throw Error('Sign out could not be completed. Please try again.');
                // Do not erase a newer login created by another browser tab.
                if(sessionStorage.getItem(tokenKey)===token)await clearSession();
            }finally{clearTimeout(deadline);logoutRequest=null;}
        })();
        return logoutRequest;
    }
    window.HealthIntel = { clearSession, logout, download, apiOrigin, browserSession, resumedProfile };
    document.addEventListener('DOMContentLoaded', () => {
        document.querySelectorAll('a.sign-out').forEach(link => link.addEventListener('click', async event => {
            event.preventDefault();
            try {await logout();window.location.replace('index.html');}
            catch(error){
                if(window.Swal)window.Swal.fire({icon:'error',title:'Still signed in',text:'The server could not confirm sign out. Check your connection and try again.',customClass:{popup:'hi-dialog'}});
                else window.alert('Sign out could not be completed. Check your connection and try again.');
            }
        }));
    });
    if (pageRole) {
        window.addEventListener?.('storage',event=>{
            if (azureProfilePolicy && event.storageArea === localStorage && (event.key === null || event.key === profileKey) && !allowedProfile()) lockPortal();
            if (event.storageArea === sessionStorage && (event.key === null || event.key === tokenKey)) {
                if (sessionStorage.getItem(tokenKey) !== pageToken) lockPortal();
            }
        });
        let checking = false;
        const checkSession = async () => {
            if (checking || sessionEnded) return;
            if (sessionStorage.getItem(tokenKey) !== pageToken) { lockPortal(); return; }
            checking = true;
            try { await refreshSession(); }
            catch { /* Network/database outages do not prove session revocation. */ }
            finally { checking = false; }
        };
        for (const type of ['pointerdown', 'keydown', 'input']) {
            document.addEventListener(type, event => {
                if (!event.isTrusted || document.hidden || idleWarning || Date.now() - lastActivity < 5000) return;
                void recordActivity().catch(() => {});
            }, true);
        }
        window.addEventListener?.('focus',checkSession);
        document.addEventListener('visibilitychange',()=>{ if (!document.hidden) checkSession(); });
        // Server checks every request immediately. This poll clears an idle
        // visible page too; background browser timers can be delayed.
        let timer = window.setInterval?.(checkSession,30000);
        window.addEventListener?.('pagehide',()=>window.clearInterval?.(timer));
        window.addEventListener?.('pageshow', event => {
            if (!event.persisted) return;
            window.clearInterval?.(timer);
            if (!sessionEnded) timer = window.setInterval?.(checkSession,30000);
            checkSession();
        });
        window.HealthIntel.checkSession = checkSession;
        refreshSession().then(result => {
            if(sessionEnded || sessionStorage.getItem(tokenKey)!==pageToken){lockPortal();return;}
            sessionStorage.setItem('active_user_id', result.user.system_id);
            if (result.user.role !== pageRole) window.location.replace(`${result.user.role}.html`);
        }).catch(error => console.error(error.message));
    }
})();
