import { randomUUID } from 'node:crypto';
import { transaction } from './index.js';
export async function enqueue(workspaceId:string,actor:string,guild:string,text:string,key:string) {
 return transaction(async c=>{
 const w=(await c.query('SELECT w.* FROM workspaces w JOIN devices d ON d.id=w.device_id WHERE w.id=$1 AND w.owner_id=$2 AND w.guild_id=$3 AND d.owner_id=$2 AND d.revoked_at IS NULL FOR SHARE OF d',[workspaceId,actor,guild])).rows[0];
 if(!w) throw Error('unauthorized');
 const task=randomUUID(),run=randomUUID(),id=randomUUID();
 const inserted=await c.query('INSERT INTO tasks VALUES ($1,$2,$3,$4,$5,now()) ON CONFLICT(idempotency_key) DO NOTHING RETURNING id',[task,workspaceId,actor,key,text]);
 if(!inserted.rowCount) {
 const prior=(await c.query('SELECT r.id FROM runs r JOIN tasks t ON t.id=r.task_id WHERE t.idempotency_key=$1 AND t.actor_id=$2 AND t.workspace_id=$3 AND t.prompt=$4',[key,actor,workspaceId,text])).rows[0];
 if(!prior) throw Error('idempotency_conflict'); return prior.id as string;
 }
 await c.query("INSERT INTO runs(id,task_id,status) VALUES ($1,$2,'queued')",[run,task]);
 await c.query('INSERT INTO outbox_events(id,device_id,run_id,payload) VALUES ($1,$2,$3,$4)',[id,w.device_id,run,{type:'turn.start',id,runId:run,workspace:w.alias,provider:w.provider,owner:actor,text}]);
 await c.query("INSERT INTO audit_events(actor_id,action,resource_id) VALUES ($1,'task.queued',$2)",[actor,task]);return run;
 });
}
