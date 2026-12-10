const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../..');
const settle=()=>new Promise(r=>setImmediate(r));
function loginPage(results,answers=[]){
 const events={},calls=[],dialogs=[],storage=new Map(),fields={login_id:{value:'session-bhw'},login_password:{value:'Disposable-only-password'},remember_me:{checked:false}},submit={disabled:false};
 const form={addEventListener:(type,fn)=>events[type]=fn,querySelector:()=>submit};
 fields['login-form']=form;
 const sandbox={document:{getElementById:id=>fields[id]},sessionStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
  window:{location:{href:'index.html',replace(value){this.href=value;}}},fetch:async(url,options)=>{calls.push({url,options,body:JSON.parse(options.body)});const value=results.shift();if(value instanceof Error)throw value;return {json:async()=>value};},
  Swal:{fire:async options=>{dialogs.push(options);const answer=answers.shift();return typeof answer==='function'?answer():answer||{};}}};
 sandbox.localStorage={getItem:()=>null,removeItem(){},setItem(){}};
 vm.runInNewContext(fs.readFileSync(path.join(root,'assets/js/index/index-login.js'),'utf8'),sandbox);
 return {events,calls,dialogs,storage,fields,submit,sandbox,submitForm:()=>events.submit({preventDefault(){}})};
}
test('Cancel leaves the existing account session untouched and sends no takeover',async()=>{
 const p=loginPage([{success:false,code:'SESSION_CONFLICT',error:'Another session exists.',takeover_token:'fixture-challenge'}],[{isConfirmed:false}]);p.storage.set('health_intel_token','old-browser-token');
 await p.submitForm();assert.equal(p.calls.length,1);assert.equal(p.storage.get('health_intel_token'),'old-browser-token');assert.equal(p.fields.login_password.value,'');
 assert.equal(p.dialogs[0].focusCancel,true);assert.equal(p.dialogs[0].allowOutsideClick,false);assert.equal(p.submit.disabled,false);assert.equal(p.sandbox.window.location.href,'index.html');
});
test('only an explicit confirmation submits the bound challenge and installs the accepted login',async()=>{
 const p=loginPage([{code:'SESSION_CONFLICT',error:'Unsaved entries may be lost.',takeover_token:'fixture-challenge'},
  {success:true,token:'new-fixture-token',system_id:'SESSION-BHW',redirect:'/bhw.html'}],[{isConfirmed:true},{}]);
 await p.submitForm();assert.equal(p.calls.length,2);assert.equal(p.calls[1].body.replace_existing,true);assert.equal(p.calls[1].body.takeover_token,'fixture-challenge');
 assert.equal(p.storage.get('active_user_id'),'SESSION-BHW');assert.equal(p.storage.get('health_intel_token'),'new-fixture-token');assert.equal(p.sandbox.window.location.href,'/bhw.html');
 assert.ok(!Array.from(p.storage.values()).includes('Disposable-only-password'));assert.ok(!Array.from(p.storage.values()).includes('fixture-challenge'));
});
test('a changed competing session needs a fresh sign-in; no automatic repeated takeover',async()=>{
 const p=loginPage([{code:'SESSION_CONFLICT',takeover_token:'old-fixture'},{code:'SESSION_CONFLICT',takeover_token:'new-fixture'}],[{isConfirmed:true},{}]);
 await p.submitForm();assert.equal(p.calls.length,2);assert.equal(p.storage.has('health_intel_token'),false);assert.match(p.dialogs.at(-1).text,/changed/);
});
test('duplicate submissions while a warning is open do not issue a second request',async()=>{
 let release;const pending=new Promise(r=>release=r);const p=loginPage([{code:'SESSION_CONFLICT',takeover_token:'fixture'}],[()=>pending]);
 const first=p.submitForm();await settle();assert.equal(p.submit.disabled,true);await p.submitForm();assert.equal(p.calls.length,1);release({isConfirmed:false});await first;assert.equal(p.submit.disabled,false);
});
test('a newer login in another tab is never overwritten by a delayed login response',async()=>{
 const p=loginPage([{code:'SESSION_CONFLICT',takeover_token:'fixture'},{success:true,token:'late-fixture',system_id:'SESSION-BHW',redirect:'/bhw.html'}],
 [()=>{p.storage.set('health_intel_token','newer-fixture');return {isConfirmed:true};},{}]);
 await p.submitForm();assert.equal(p.storage.get('health_intel_token'),'newer-fixture');assert.equal(p.sandbox.window.location.href,'index.html');assert.match(p.dialogs.at(-1).title,/this tab/);
});

function portal(role='bhw',profile=null,{index=false,ownerRole=role}={}){
 const storage=new Map(index?[]:[['health_intel_token','original-fixture'],['active_user_id','SESSION-'+role.toUpperCase()]]),events={},docEvents={},calls=[],timers=[];
 const node=tag=>({tag,children:[],textContent:'',className:'',append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},setAttribute(){},addEventListener(type,fn){this[type]=fn;},focus(){this.focused=true;}});
 const body=node('body');body.append({...node('main'),textContent:'Private synthetic fixture form'});
 let responder=async()=>new Response(JSON.stringify({user:{system_id:'SESSION-'+ownerRole.toUpperCase(),role:ownerRole}}),{status:200});
 const document={body,hidden:false,createElement:node,querySelectorAll:()=>[],addEventListener:(type,fn)=>{(docEvents[type]||=[]).push(fn);}};
 const sandbox={URL,Headers,Request,Error,AbortController,AbortSignal,setTimeout,clearTimeout,console:{error(){}},document,
 sessionStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
 window:{location:{href:'http://localhost:3000/'+role+'.html',pathname:'/'+role+'.html',replace:()=>{}},
 fetch:async(input,options)=>{calls.push({input,options});return responder(input,options);},addEventListener:(type,fn)=>events[type]=fn,
 setInterval:(fn,ms)=>{timers.push({fn,ms});return 1;},clearInterval(){}}};
 sandbox.localStorage=profile?.storage || {getItem:()=>null,removeItem(){},setItem(){}};
 if(profile){
  const origin='https://health-intel.eastasia.cloudapp.azure.com';
  const pathname=index?'/index.html':'/'+role+'.html';
  Object.assign(sandbox.window.location,{origin,protocol:'https:',pathname,href:origin+pathname,replace(value){this.href=value;}});
  sandbox.BroadcastChannel=profile.Channel;
  sandbox.navigator={locks:profile.locks};
  sandbox.crypto={randomUUID:require('node:crypto').randomUUID};
 }
 vm.runInNewContext(fs.readFileSync(path.join(root,'assets/js/shared/api-session.js'),'utf8'),sandbox);
 return {storage,events,docEvents,calls,timers,body,sandbox,setResponse:fn=>responder=fn,locked:()=>JSON.stringify(body).includes('ACCOUNT SECURITY')};
}
function azureProfile(){
 const entries=new Map(), peers=new Set();
 let tail=Promise.resolve();
 class Channel {
  constructor(){this.listeners=new Set();peers.add(this);}
  postMessage(data){for(const peer of peers)if(peer!==this)queueMicrotask(()=>{for(const listener of peer.listeners)listener({data});});}
  addEventListener(_event,listener){this.listeners.add(listener);}
  removeEventListener(_event,listener){this.listeners.delete(listener);}
 }
 return {Channel,entries,storage:{getItem:key=>entries.get(key)||null,setItem:(key,value)=>entries.set(key,value),removeItem:key=>entries.delete(key)},
  locks:{request:(_key,work)=>{const result=tail.then(work);tail=result.catch(()=>{});return result;}}};
}

test('Azure shares one browser profile across tabs, but a separated profile can use a different account',async()=>{
 const shared=azureProfile();
 const original=portal('bhw',shared);
 await settle();
 const gate=original.sandbox.window.HealthIntel.browserSession;
 assert.equal(gate.occupied(),true);
 assert.ok([...shared.entries.values()].every(value=>!value.includes('original-fixture')));
 const competing=portal('mho',shared);
 const separate=portal('mho',azureProfile());
 await settle();
 assert.equal(competing.locked(),true);
 assert.equal(competing.calls.length,0);
 assert.equal(separate.locked(),false);
 assert.ok(separate.calls.length>0);
 await original.sandbox.window.HealthIntel.logout();
 assert.equal(gate.occupied(),false);
});

test('a fresh Azure tab validates and opens the same signed-in account',async()=>{
 const shared=azureProfile();
 const owner=portal('mho',shared);
 await settle();
 const next=portal('bhw',shared,{index:true,ownerRole:'mho'});
 assert.equal(await next.sandbox.window.HealthIntel.resumedProfile,true);
 assert.equal(next.sandbox.window.location.href,'mho.html');
 assert.equal(next.storage.get('active_user_id'),'SESSION-MHO');
 assert.equal(next.calls.length,1);
 assert.ok(next.calls[0].input.endsWith('/api/session'));
 const independent=portal('bhw',azureProfile(),{index:true});
 assert.equal(independent.sandbox.window.HealthIntel.resumedProfile,null);
 await owner.sandbox.window.HealthIntel.logout();
 assert.equal(owner.sandbox.window.HealthIntel.browserSession.occupied(),false);
});

test('an occupied Azure profile blocks other account sign-in before contacting the API',async()=>{
 const shared=azureProfile();
 const p=loginPage([]);
 const owner=portal('mho',shared);
 await settle();
 p.sandbox.window.HealthIntel=owner.sandbox.window.HealthIntel;
 await p.submitForm();
 assert.equal(p.calls.length,0);
 assert.match(p.dialogs.at(-1).text,/Incognito/);
 assert.equal(p.fields.login_password.value,'');
});

for(const role of ['bhw','mho','admin','superadmin'])test(role+': another-tab sign-in hides the form, preserves newer credentials and blocks POST',async()=>{
 const p=portal(role);await settle();p.storage.set('health_intel_token','newer-fixture');p.events.storage({storageArea:p.sandbox.sessionStorage,key:'health_intel_token',newValue:'newer-fixture'});
 assert.equal(p.locked(),true);assert.equal(p.storage.get('health_intel_token'),'newer-fixture');const before=p.calls.length;
 await assert.rejects(p.sandbox.window.fetch('http://localhost:3000/api/patients',{method:'POST',body:'{}'}),/ended/);assert.equal(p.calls.length,before);
});
test('remote revocation check clears only this session and removes the unfinished form',async()=>{
 const p=portal();await settle();p.setResponse(async()=>new Response(JSON.stringify({code:'SESSION_REPLACED',error:'Ended'}),{status:401}));
 await p.sandbox.window.HealthIntel.checkSession();assert.equal(p.locked(),true);assert.equal(p.storage.has('health_intel_token'),false);assert.equal(p.timers[0].ms,30000);
});
test('same-token tabs and network/database errors do not falsely end the session',async()=>{
 const p=portal();await settle();p.events.storage({storageArea:p.sandbox.sessionStorage,key:'health_intel_token',newValue:'original-fixture'});assert.equal(p.locked(),false);
 p.setResponse(async()=>{throw Error('Network offline');});await p.sandbox.window.HealthIntel.checkSession();assert.equal(p.locked(),false);
 p.setResponse(async()=>new Response(JSON.stringify({code:'ACCESS_UNAVAILABLE',error:'Unavailable'}),{status:503}));await p.sandbox.window.HealthIntel.checkSession();assert.equal(p.locked(),false);assert.equal(p.storage.get('health_intel_token'),'original-fixture');
});
test('an old in-flight read response cannot expose records after a new tab signs in',async()=>{
 const p=portal();await settle();let release;p.setResponse(()=>new Promise(r=>release=r));
 const pending=p.sandbox.window.fetch('http://localhost:3000/api/patients');p.storage.set('health_intel_token','newer-fixture');
 release(new Response(JSON.stringify({patients:['Synthetic fixture only']}),{status:200}));await assert.rejects(pending,/ended/);assert.equal(p.locked(),true);assert.equal(p.storage.get('health_intel_token'),'newer-fixture');
});
test('focus/visibility checks detect revocation while background timers may be delayed',async()=>{
 const p=portal();await settle();p.setResponse(async()=>new Response(JSON.stringify({code:'SESSION_INVALID',error:'Expired'}),{status:401}));
 await p.events.focus();assert.equal(p.locked(),true);assert.equal(p.storage.has('active_user_id'),false);
});

test('old tab sign-out cannot revoke the newer tab session',async()=>{
 const p=portal();await settle();p.storage.set('health_intel_token','newer-fixture');const before=p.calls.length;
 await assert.rejects(p.sandbox.window.HealthIntel.logout(),/ended/);assert.equal(p.calls.length,before);assert.equal(p.storage.get('health_intel_token'),'newer-fixture');assert.equal(p.locked(),true);
});

test('Guided session screen explains recovery, focuses sign-in and removes patient DOM for every role',async()=>{
 for(const role of ['bhw','mho','admin','superadmin']){
  const p=portal(role);await settle();p.storage.set('health_intel_token','newer-fixture');p.events.storage({storageArea:p.sandbox.sessionStorage,key:'health_intel_token'});
  const nodes=[];const visit=n=>{nodes.push(n);(n.children||[]).forEach(visit);};visit(p.body);
  const text=nodes.map(n=>n.textContent).join(' ');
  assert.match(text,/Sign-in changed in this tab/);assert.match(text,/Unsaved entries are not stored/);
  assert.match(text,/submission already sent may have completed/);assert.match(text,/Check recent records first/);
  assert.ok(!text.includes('Private synthetic fixture form'));
  const buttons=nodes.filter(n=>n.tag==='button');assert.equal(buttons.length,1);assert.equal(buttons[0].focused,true);
  assert.equal(buttons[0].textContent,'Return to sign in');
  let destination;p.sandbox.window.location.replace=url=>destination=url;buttons[0].click();assert.equal(destination,'index.html');
  assert.ok(nodes.some(n=>n.tag==='img'&&n.src==='assets/img/Health-Intel-Symbol.png'));assert.match(text,/Patient information is hidden and further saves are blocked/);
 }
});

test('takeover confirmation is red and cancel remains the default',async()=>{
 const p=loginPage([{code:'SESSION_CONFLICT',takeover_token:'fixture'}],[{isConfirmed:false}]);await p.submitForm();
 assert.equal(p.dialogs[0].confirmButtonColor,'#b91c1c');assert.equal(p.dialogs[0].focusCancel,true);
});
test('remote replacement reason is explicit, while expiry and generic revocation never claim another sign-in',async()=>{
 for(const [code,reason,expected] of [['SESSION_REPLACED','OTHER_SIGN_IN','Signed in elsewhere'],['SESSION_REPLACED',undefined,'Please sign in again'],['SESSION_INVALID',undefined,'Please sign in again']]){
  const p=portal();await settle();p.setResponse(async()=>new Response(JSON.stringify({code,reason,error:'Ended'}),{status:401}));await p.sandbox.window.HealthIntel.checkSession();
  const text=JSON.stringify(p.body);assert.ok(text.includes(expected));if(!reason)assert.ok(!text.includes('Signed in elsewhere'));assert.equal(p.storage.has('health_intel_token'),false);
 }
});


test('different browser accounts keep independent session checks',async()=>{
 const bhw=portal('bhw'),admin=portal('admin');await settle();
 await admin.sandbox.window.HealthIntel.checkSession();await bhw.sandbox.window.HealthIntel.checkSession();
 assert.equal(bhw.locked(),false);assert.equal(admin.locked(),false);
 assert.equal(bhw.storage.get('active_user_id'),'SESSION-BHW');
 assert.equal(admin.storage.get('active_user_id'),'SESSION-ADMIN');
});
test('a different account in a shared tab has accurate messaging and preserves the newer login',async()=>{
 const p=portal('bhw');await settle();
 p.storage.set('active_user_id','SESSION-ADMIN');p.storage.set('health_intel_token','admin-fixture');
 p.events.storage({storageArea:p.sandbox.sessionStorage,key:'health_intel_token'});
 const text=JSON.stringify(p.body);
 assert.match(text,/Sign-in changed in this tab/);assert.match(text,/The account signed in to this tab changed/);
 assert.ok(!text.includes('this account was signed in from another'));
 assert.equal(p.storage.get('active_user_id'),'SESSION-ADMIN');
 await assert.rejects(p.sandbox.window.fetch('http://localhost:3000/api/patients',{method:'POST'}),/ended/);
});


test('MHO, Admin and BHW logout links sign out without confirmation',async()=>{
 for(const role of ['bhw','mho','admin']){
  const p=portal(role);await settle();let click,redirect,dialogs=0;
  p.sandbox.document.querySelectorAll=()=>[{addEventListener:(event,fn)=>click=fn}];
  p.sandbox.window.location.replace=url=>redirect=url;
  p.sandbox.window.Swal={fire:()=>dialogs++};
  p.docEvents.DOMContentLoaded.forEach(fn=>fn());
  p.setResponse(async()=>new Response('{}',{status:200}));
  await click({preventDefault(){}});
  assert.equal(redirect,'index.html');assert.equal(dialogs,0);
  assert.equal(p.storage.has('health_intel_token'),false);
  assert.ok(p.calls.some(c=>c.input.endsWith('/api/logout')&&c.options.method==='POST'));
 }
});
test('Superadmin logout is direct and a failed request retains error feedback',async()=>{
 const source=fs.readFileSync(path.join(root,'assets/js/superadmin/superadmin-shell.js'),'utf8');
 let revoked=0,dialogs=0;
 const context={HealthIntel:{logout:async()=>revoked++},window:{location:{},addEventListener(){}},Swal:{fire:()=>dialogs++}};
 vm.createContext(context);vm.runInContext(source,context);
 await vm.runInContext('logout()',context);
 assert.equal(revoked,1);assert.equal(dialogs,0);assert.equal(context.window.location.href,'index.html');
 context.window.location.href='superadmin.html';context.HealthIntel.logout=async()=>{throw Error('Offline');};
 await vm.runInContext('logout()',context);
 assert.equal(dialogs,1);assert.equal(context.window.location.href,'superadmin.html');
});
test('all roles share blue logout with red hover and keyboard focus',()=>{
 for(const role of ['bhw','mho','admin','superadmin']){
  const html=fs.readFileSync(path.join(root,role+'.html'),'utf8');
  assert.ok(html.includes('nav-item sign-out'));
  assert.match(html,/portal-responsive\.css\?v=/);
 }
 const css=fs.readFileSync(path.join(root,'assets/css/shared/portal-responsive.css'),'utf8');
 assert.ok(css.includes('background-color: rgb(239 68 68 / 10%);'));
 assert.ok(css.includes('color: #b91c1c;'));
 assert.match(css,/html:not\(\.dark\)[^{]+\.nav-item\.sign-out \{[^}]+color: #1d4ed8;/);
 assert.match(css,/\.nav-item\.sign-out:is\(:hover, :focus-visible\) \{[^}]+color: #b91c1c;/);
});


test('password renewal keeps this page active and discards an old in-flight failure',async()=>{
 const p=portal('superadmin');await settle();let release;
 p.setResponse((input)=>String(input).endsWith('/change-password')?new Response(JSON.stringify({success:true,token:'renewed-fixture'}),{status:200}):new Promise(resolve=>release=resolve));
 const old=p.sandbox.window.fetch('http://localhost:3000/api/session');
 await p.sandbox.window.fetch('http://localhost:3000/api/change-password',{method:'POST'});
 assert.equal(p.storage.get('health_intel_token'),'renewed-fixture');assert.equal(p.locked(),false);
 release(new Response(JSON.stringify({code:'SESSION_INVALID'}),{status:401}));await assert.rejects(old,/older session response/);assert.equal(p.locked(),false);
 p.setResponse(()=>new Response(JSON.stringify({user:{system_id:'QA',role:'superadmin'}}),{status:200}));await p.sandbox.window.HealthIntel.checkSession();assert.equal(p.locked(),false);
});
test('password renewal cannot overwrite a newer sign-in while reading its response',async()=>{
 const p=portal('superadmin');await settle();
 p.setResponse(()=>({ok:true,clone:()=>({json:async()=>{p.storage.set('health_intel_token','newer-tab-fixture');return {success:true,token:'late-renewal'};}})}));
 await assert.rejects(p.sandbox.window.fetch('http://localhost:3000/api/change-password',{method:'POST'}),/Sign-in changed/);
 assert.equal(p.storage.get('health_intel_token'),'newer-tab-fixture');assert.equal(p.locked(),true);
});

test('restored browser-cache pages recheck valid sessions without signing out', async () => {
 const p=portal();await settle();const before=p.calls.length;p.events.pagehide();p.events.pageshow({persisted:true});await settle();
 assert.equal(p.calls.length,before+1);assert.equal(p.locked(),false);assert.equal(p.storage.get('health_intel_token'),'original-fixture');assert.equal(p.timers.length,2);
 p.setResponse(async()=>new Response(JSON.stringify({code:'SESSION_REPLACED',reason:'OTHER_SIGN_IN',error:'Ended'}),{status:401}));
 p.events.pageshow({persisted:true});await settle();assert.equal(p.locked(),true);
});

test('login cooldown shows the actual time remaining and clears its timer on close',async()=>{
 const p=loginPage([{success:false,retry_after_seconds:900}]);
 const message={textContent:''};
 let now=1000,tick,cleared=0;
 p.sandbox.Date={now:()=>now};
 p.sandbox.setInterval=fn=>{tick=fn;return 42;};
 p.sandbox.clearInterval=id=>{assert.equal(id,42);cleared++;};
 p.sandbox.Swal.fire=async options=>{
  assert.equal(p.fields.login_password.value,'');
  assert.equal(options.text,'Try again in 15:00.');
  options.didOpen({querySelector:()=>message});
  assert.equal(message.textContent,'Try again in 15:00.');
  now+=61000;
  tick();
  assert.equal(message.textContent,'Try again in 13:59.');
  now+=839000;
  tick();
  assert.equal(message.textContent,'You can try signing in again.');
  options.willClose();
 };
 await p.submitForm();
 assert.equal(p.calls.length,1);
 assert.equal(p.submit.disabled,false);
 assert.equal(cleared,2);
});

test('session warning allows for an older session from a closed browser',async()=>{
 const p=loginPage([{code:'SESSION_CONFLICT',takeover_token:'fixture'}],[{isConfirmed:false}]);
 await p.submitForm();
 assert.match(p.dialogs[0].text,/earlier sign-in can remain active after the browser is closed/);
 assert.equal(p.calls.length,1);
});

test('other tabs local-storage events do not end this tab session',async()=>{
 const p=portal();await settle();
 p.events.storage({key:'health_intel_token',newValue:'different-account',storageArea:p.sandbox.localStorage});
 assert.equal(p.locked(),false);
 assert.equal(p.storage.get('health_intel_token'),'original-fixture');
 await p.sandbox.window.HealthIntel.checkSession();
 assert.equal(p.locked(),false);
});

test('15-minute idle policy warns, renews via Stay signed in, and returns to sign-in after expiry', async () => {
    let now = 0, expiry = 900, activity = 0, destination;
    const timers = new Map();
    let timerId = 0;
    const setTimer = (fn, delay) => { timers.set(++timerId, { at: now + delay, fn }); return timerId; };
    const advance = async target => {
        for (;;) {
            const next = [...timers.entries()].sort((a,b) => a[1].at - b[1].at)[0];
            if (!next || next[1].at > target) break;
            timers.delete(next[0]);
            now = next[1].at;
            await next[1].fn();
            await settle();
        }
        now = target;
    };
    const storage = new Map([['health_intel_token', 'idle-fixture']]);
    const node = tag => ({tag, children:[], textContent:"", append(...values) {
        for (const value of values) { value.parent = this; this.children.push(value); }
    }, replaceChildren() { this.children = []; }, setAttribute(){}, focus(){},
    addEventListener(type, callback) { this[type] = callback; },
    showModal() { this.open = true; }, close() { this.open = false; },
    remove() { this.parent.children = this.parent.children.filter(item => item !== this); }});
    const body = node('body');
    const document = {body, hidden:false, addEventListener(){}, createElement:node, querySelectorAll:()=>[]};
    const window = { location: {
        href:'http://localhost:3000/mho.html', pathname:'/mho.html', hostname:'localhost', port:'3000',
        replace(url) { destination = url; }
    }, addEventListener(){}, setInterval(){}, clearInterval(){}, async fetch(url) {
        const current = Math.floor(now / 1000);
        if(current >= expiry) return new Response(JSON.stringify({code:"SESSION_INACTIVE"}),{status:401});
        if(String(url).endsWith('/activity')) { expiry = current + 900; activity++; }
        return new Response(JSON.stringify({user:{role:"mho",system_id:"FIXTURE-MHO"},idle_expires_at:expiry,server_time:current}));
    }};
    vm.runInNewContext(fs.readFileSync(path.join(root,"assets/js/shared/api-session.js"),"utf8"), {
        window, document, URL, Headers, Request, Date:{ now: () => now }, AbortSignal,
        localStorage:{removeItem(){}}, sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
        setTimeout:setTimer, clearTimeout:id=>timers.delete(id), console
    });
    await settle();
    await advance(839_000);
    assert.equal(body.children.length, 0);
    await window.HealthIntel.checkSession();
    assert.equal(activity, 0);
    await advance(840_000);
    assert.equal(body.children[0].open, true);
    assert.equal(body.children[0].children[0].children[2].textContent, "Signing out in 60 seconds.");
    await body.children[0].children[0].children[3].click();
    assert.equal(activity, 1);
    assert.equal(body.children.length, 0);
    await advance(1_739_000);
    assert.equal(destination, undefined);
    await advance(1_740_000);
    assert.equal(destination, "index.html");
    assert.equal(storage.has("health_intel_token"), false);
    assert.equal(body.children.length, 0);
});

test('a signed-in forecast request keeps the unpublished code without ending the Admin session', async () => {
 const p = portal('admin');
 await settle();
 p.setResponse(async () => new Response(JSON.stringify({code:'OPERATIONAL_PREDICTIONS_UNPUBLISHED',error:'No operational predictions yet.'}), {status:409}));
 await assert.rejects(p.sandbox.window.fetch('http://localhost:3000/api/admin/operational-predictions/overview?source=published'),
   {status:409,code:'OPERATIONAL_PREDICTIONS_UNPUBLISHED'});
 assert.equal(p.locked(), false);
});
