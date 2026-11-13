import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool, transaction } from '../packages/db/src/index.js';
import { enqueue } from '../packages/db/src/service.js';
test('transaction rollback and concurrent task deduplication', {skip:!process.env.DATABASE_URL},async()=>{
 const owner='test-'+randomUUID(),guild=randomUUID(),device=randomUUID(),workspace=randomUUID(),key=randomUUID();
 try {
 await assert.rejects(transaction(async c=>{await c.query('INSERT INTO users(id) VALUES ($1)',[owner]);throw Error('rollback');}));
 assert.equal((await pool.query('SELECT 1 FROM users WHERE id=$1',[owner])).rowCount,0);
 await transaction(async c=>{await c.query('INSERT INTO users(id) VALUES ($1)',[owner]);await c.query('INSERT INTO guilds VALUES ($1,$2)',[guild,owner]);await c.query('INSERT INTO devices(id,owner_id,token_hash,name) VALUES ($1,$2,$3,$4)',[device,owner,randomUUID(),'test']);await c.query("INSERT INTO workspaces(id,owner_id,device_id,guild_id,alias,repository_ref,provider) VALUES ($1,$2,$3,$4,'repo','local','codex')",[workspace,owner,device,guild]);});
 const ids=await Promise.all(Array.from({length:5},()=>enqueue(workspace,owner,guild,'hello',key)));assert.equal(new Set(ids).size,1);
 assert.equal((await pool.query('SELECT 1 FROM outbox_events WHERE run_id=$1',[ids[0]])).rowCount,1);
 await assert.rejects(enqueue(workspace,'stranger',guild,'hello',randomUUID()));
 await assert.rejects(enqueue(workspace,owner,guild,'different',key));
 }finally{await pool.end();}
});
