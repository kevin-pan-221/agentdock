const el=id=>document.getElementById(id);
async function api(path,body){const headers={'Content-Type':'application/json'};if(el('token').value)headers.Authorization='Bearer '+el('token').value;const r=await fetch('/api/'+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});if(!r.ok)throw Error('Request rejected');return r.json();}
function action(id,fn){el(id).onclick=()=>fn().catch(e=>{el('state').textContent=e.message;});}
action('refresh',async()=>{el('state').textContent=JSON.stringify(await api('state'),null,2);});
action('revoke',async()=>{el('state').textContent=JSON.stringify(await api('revoke',{id:el('revoke-id').value}));});
action('bind',async()=>{el('state').textContent=JSON.stringify(await api('workspaces',{deviceId:el('device').value,alias:el('alias').value,repositoryRef:el('repo').value,provider:el('provider').value}));});
