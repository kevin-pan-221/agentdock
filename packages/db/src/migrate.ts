import { readdir, readFile } from 'node:fs/promises';
import { pool, transaction } from './index.js';
try {await transaction(async c=>{
 await c.query('SELECT pg_advisory_xact_lock(872341)');
 await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
 for(const name of (await readdir(new URL('../../../migrations/',import.meta.url))).filter(n=>n.endsWith('.sql')).sort()) {
 if((await c.query('SELECT 1 FROM schema_migrations WHERE name=$1',[name])).rowCount) continue;
 await c.query(await readFile(new URL('../../../migrations/'+name,import.meta.url),'utf8'));
 await c.query('INSERT INTO schema_migrations VALUES ($1)',[name]);
 }
});} finally {await pool.end();}
