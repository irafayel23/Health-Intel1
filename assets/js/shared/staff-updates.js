(()=>{
    const button=document.getElementById('staff-bell'),panel=document.getElementById('staff-inbox');
    const admin=button.dataset.role==='admin',counter=button.querySelector('span');
    const list=panel.querySelector('ul'),mark=panel.querySelector('button');
    const note=panel.querySelector('small');
    let items=[],key='',read=new Set(),busy=false;
    function restore(){
        try{read=new Set(JSON.parse(localStorage.getItem(key)||'[]'));}catch{read=new Set();}
    }
    function seen(rows){
        rows.forEach(row=>read.add(row.token));
        try{localStorage.setItem(key,JSON.stringify([...read].slice(-400)));}catch{}
        draw();
    }
    function open(row){
        seen([row]);
        panel.hidePopover();
        document.getElementById('nav-'+row.target)?.click();
        if(row.target==='users'){
            document.getElementById('admin-search').value='';
            document.getElementById('admin-role-filter').value=row.filter==='activation'?'':row.filter;
            document.getElementById('admin-status-filter').value=row.filter==='activation'?'awaiting_activation':'pending';
            loadAdmins();
        }
        if(row.target==='reports'){
            const input=document.getElementById('admin-monthly-inbox-month');
            input.value=row.filter;
            input.dispatchEvent(new Event('change'));
            input.scrollIntoView({block:'center'});
        }
    }
    function draw(){
        const count=items.filter(row=>!read.has(row.token)).length;
        counter.hidden=!count;
        counter.textContent=count;
        button.setAttribute('aria-label','Notifications, '+count+' unread');
        mark.disabled=!count;
        list.replaceChildren();
        for(const row of items){
            const li=document.createElement('li'),link=document.createElement('button');
            link.dataset.unread=String(!read.has(row.token));
            const title=document.createElement('strong'),detail=document.createElement('span');
            title.textContent=row.title;
            detail.textContent=row.detail;
            link.append(title,detail);
            link.onclick=()=>open(row);
            li.append(link);list.append(li);
        }
    }
    async function get(url){
        const response=await fetch('/api/'+url,{cache:'no-store'});
        if(!response.ok)throw Error();
        return response.json();
    }
    async function refresh(){
        if(busy||document.hidden)return;
        busy=true;
        try{
            const data=await get('staff-notices');
            if(admin){
                const now=new Date(Date.now()+8*3600000);
                const month=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-1,1)).toISOString().slice(0,7);
                try{
                    const reports=await get('admin/reports/monthly-submissions?month='+month);
                    for(const r of reports.data)if(['submitted','changed'].includes(r.status))
                        data.items.push(['reports',r.barangay+' · '+month,r.status==='changed'?'Cases changed · Review report':'Monthly report submitted',r.submitted_at,month]);
                }catch{data.partial=true;}
            }
            key='hi.notices.'+button.dataset.role+'.'+data.account;
            restore();
            items=data.items.map(([target,title,detail,stamp,filter])=>({target,title,detail,filter,token:JSON.stringify([target,title,detail,stamp,filter])}));
            note.textContent=data.partial?'Some updates are unavailable.':items.length?'Select an update to open its page.':'You’re all caught up.';
            draw();
        }catch{note.textContent='Could not refresh updates. Try again shortly.';}
        finally{busy=false;}
    }
    mark.onclick=()=>{seen(items);button.focus();};
    panel.addEventListener('beforetoggle',e=>{
        button.setAttribute('aria-expanded',String(e.newState==='open'));
        if(e.newState==='open'){panel.style.top=button.getBoundingClientRect().bottom+8+'px';refresh();}
    });
    window.addEventListener('storage',e=>{if(key && e.key===key){restore();draw();}});
    document.addEventListener('visibilitychange',refresh);
    document.addEventListener('DOMContentLoaded',refresh);
    setInterval(refresh,60000);
})();
