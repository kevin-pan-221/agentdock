import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
const base=process.env.SMOKE_URL??'http://localhost:3000';
const token=process.env.ADMIN_TOKEN??'local-development-token-change-me-123456789';
async function api(path,body){const r=await fetch(base+'/api/'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});assert.equal(r.status,200);return r.json();}
assert.equal((await fetch(base+'/health')).status,200);
assert.equal((await fetch(base+'/api/state')).status,401);
const device=await api('devices',{name:'smoke'});
const workspace=await api('workspaces',{deviceId:device.id,alias:'smoke',repositoryRef:'local-test',provider:'codex'});
const dir=await mkdtemp(tmpdir()+'/plane-smoke-');
const connector=spawn(process.execPath,['--import','tsx','apps/connector/src/index.ts'],{env:{...process.env,CONNECTOR_URL:base.replace('http','ws')+'/connector',DEVICE_TOKEN:device.token,OWNER_DISCORD_ID:process.env.OWNER_DISCORD_ID??'100000000000000001',WORKSPACE_ALIASES:'smoke',JOURNAL_DIR:dir},stdio:'inherit'});
try {
 const body={workspaceId:workspace.id,text:'qualification check',key:crypto.randomUUID()};
 const task=await api('tasks',body);assert.deepEqual(await api('tasks',body),task);
 let terminal=false;for(let i=0;i<30;i++){const state=await api('state');if(state.runs.find(r=>r.id===task.id)?.status==='failed'){terminal=true;break;}await new Promise(r=>setTimeout(r,500));}
 assert(terminal,'connector must durably report qualification failure');console.log('Smoke passed: enrollment, binding, idempotency, WebSocket dispatch, durable receipt.');
} finally {connector.kill('SIGTERM');await new Promise(r=>connector.once('exit',r));await api('revoke',{id:device.id});await rm(dir,{recursive:true});}
