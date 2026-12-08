import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Pool} from 'pg';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,cp,rm,appendFile,readFile,writeFile,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {adminUrl,runtimeUrl} from './database.js';
const root=new URL(import.meta.url.endsWith('.ts')?'../db/':'../../db/',import.meta.url);
async function fixture(fn:(p:Pool,url:string,dir:string)=>Promise<void>){
 const admin=new Pool({connectionString:adminUrl}),name='suite_test_'+randomUUID().replaceAll('-',''),url=new URL(adminUrl);url.pathname='/'+name;
 const dir=await mkdtemp(join(tmpdir(),'suite-migration-'));await cp(root,dir,{recursive:true});await admin.query('CREATE DATABASE '+name);const p=new Pool({connectionString:url.toString()});
 try{await fn(p,url.toString(),dir);}finally{await p.end();await admin.query('DROP DATABASE '+name+' WITH (FORCE)');await admin.end();await rm(dir,{recursive:true,force:true});}
}
function run(url:string,dir:string,args:string[]=[],timeout='30000'){
 const child=spawn(process.execPath,['dist/scripts/migrate.js',...args],{env:{...process.env,ADMIN_DATABASE_URL:url,ADMIN_DATABASE_URL_FILE:'',RUNTIME_PASSWORD:decodeURIComponent(new URL(runtimeUrl).password),RUNTIME_PASSWORD_FILE:'',MIGRATION_SQL_DIRECTORY:dir,MIGRATION_LOCK_TIMEOUT_MS:timeout},stdio:['ignore','pipe','pipe']});let out='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>out+=b);
 return {child,result:new Promise<{code:number|null,out:string}>(resolve=>child.on('close',code=>resolve({code,out})))};
}
test('connection failures never print operator URLs or secrets',async()=>fixture(async(p,url,dir)=>{
 const u=new URL(url);u.password='synthetic-secret-must-not-leak';u.hostname='127.0.0.1';u.port='1';const r=await run(u.toString(),dir).result;assert.notEqual(r.code,0);assert.doesNotMatch(r.out,/synthetic-secret-must-not-leak|postgres(?:ql)?:\/\/|Error: connect/);
}));
const last='030-product-status.sql';
async function waiters(p:Pool,n:number){for(let i=0;i<300;i++){const r=await p.query("SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND application_name='suite-migrator' AND wait_event='advisory'");if(r.rows[0].n===n)return;await new Promise(r=>setTimeout(r,20));}assert.fail('Expected observed advisory waiters: '+n);}
test('two compiled fresh migrators wait on the same database lock and apply each file once',async()=>fixture(async(p,url,dir)=>{
 const blocker=await p.connect();await blocker.query('SELECT pg_advisory_lock(7312402,(SELECT oid::integer FROM pg_database WHERE datname=current_database()))');
 const a=run(url,dir),b=run(url,dir);
 try{await waiters(p,2);assert.equal((await p.query("SELECT to_regclass('public.schema_migrations') t")).rows[0].t,null);}finally{await blocker.query('SELECT pg_advisory_unlock_all()');blocker.release();}
 for(const r of await Promise.all([a.result,b.result]))assert.equal(r.code,0,r.out);
 assert.equal((await p.query('SELECT count(*)::int n FROM schema_migrations WHERE checksum_source=\'applied\'')).rows[0].n,32);
 const before=(await p.query('SELECT * FROM schema_migrations ORDER BY version')).rows;assert.equal((await run(url,dir).result).code,0);assert.deepEqual((await p.query('SELECT * FROM schema_migrations ORDER BY version')).rows,before);
 assert.equal((await p.query("SELECT has_table_privilege('suite_runtime','schema_migrations','SELECT,INSERT,UPDATE,DELETE') p")).rows[0].p,false);
}));
test('bounded advisory timeout fails sanitized without creating schema',async()=>fixture(async(p,url,dir)=>{
 const blocker=await p.connect();await blocker.query('SELECT pg_advisory_lock(7312402,(SELECT oid::integer FROM pg_database WHERE datname=current_database()))');
 try{const start=performance.now(),r=await run(url,dir,[],'150').result;assert.notEqual(r.code,0);assert.ok(performance.now()-start<5000);assert.doesNotMatch(r.out,/postgres(?:ql)?:\/\//);assert.equal((await p.query("SELECT to_regclass('schema_migrations') t")).rows[0].t,null);}finally{await blocker.query('SELECT pg_advisory_unlock_all()');blocker.release();}
}));
test('failed SQL rolls back the complete file and ledger, corrected retry applies once',async()=>fixture(async(p,url,dir)=>{
 const original=await readFile(join(dir,last));await writeFile(join(dir,last),'CREATE TABLE rollback_probe(id integer); SELECT nonexistent_failure();');
 const failed=await run(url,dir).result;assert.notEqual(failed.code,0);
 assert.equal((await p.query("SELECT to_regclass('rollback_probe') t")).rows[0].t,null);assert.equal((await p.query('SELECT count(*)::int n FROM schema_migrations')).rows[0].n,29);
 // Drift in an earlier applied file must stop before retrying the pending file.
 await appendFile(join(dir,'001-foundation.sql'),' ');await writeFile(join(dir,last),original);
 assert.notEqual((await run(url,dir).result).code,0);assert.equal((await p.query("SELECT to_regclass('product_status_events') t")).rows[0].t,null);
 await writeFile(join(dir,'001-foundation.sql'),await readFile(new URL('001-foundation.sql',root)));assert.equal((await run(url,dir).result).code,0);
}));
test('historic checksum adoption is explicit unverified metadata only and cannot bypass subsequent drift',async()=>fixture(async(p,url,dir)=>{
 assert.equal((await run(url,dir).result).code,0);await p.query('ALTER TABLE schema_migrations DROP COLUMN checksum_sha256,DROP COLUMN checksum_source,DROP COLUMN checksum_recorded_at');
 const hash=(await p.query("SELECT md5(string_agg(row_to_json(t)::text,'' ORDER BY version)) h FROM schema_migrations t")).rows;
 assert.notEqual((await run(url,dir).result).code,0);assert.deepEqual((await p.query("SELECT md5(string_agg(row_to_json(t)::text,'' ORDER BY version)) h FROM schema_migrations t")).rows,hash);
 assert.equal((await run(url,dir,['--adopt-existing-checksums']).result).code,0);assert.equal((await p.query("SELECT count(*)::int n FROM schema_migrations WHERE checksum_source='adopted_unverified' AND checksum_recorded_at IS NOT NULL")).rows[0].n,32);
 await appendFile(join(dir,'001-foundation.sql'),' ');assert.notEqual((await run(url,dir,['--adopt-existing-checksums']).result).code,0);
}));
test('missing SQL files unknown applied versions and malformed ledger fail closed without deletion',async()=>fixture(async(p,url,dir)=>{
 assert.equal((await run(url,dir).result).code,0);const original=await readFile(join(dir,last));await unlink(join(dir,last));assert.notEqual((await run(url,dir).result).code,0);await writeFile(join(dir,last),original);
 await p.query("INSERT INTO schema_migrations(version) VALUES('999-unknown')");assert.notEqual((await run(url,dir,['--adopt-existing-checksums']).result).code,0);assert.equal((await p.query("SELECT count(*)::int n FROM schema_migrations WHERE version='999-unknown'")).rows[0].n,1);await p.query("DELETE FROM schema_migrations WHERE version='999-unknown'");
 await p.query("UPDATE schema_migrations SET checksum_source='invented' WHERE version='001-foundation'");assert.notEqual((await run(url,dir).result).code,0);
}));
test('compiled migrator rejects one raw byte of applied SQL drift before pending SQL or metadata changes',async()=>fixture(async(p,url,dir)=>{
 assert.equal((await run(url,dir).result).code,0);
 const before=(await p.query('SELECT row_to_json(t) r FROM schema_migrations t ORDER BY version')).rows;
 await appendFile(join(dir,'001-foundation.sql'),' ');
 const result=await run(url,dir).result;assert.notEqual(result.code,0,'changed applied bytes must fail');assert.match(result.out,/checksum|drift/i);
 assert.deepEqual((await p.query('SELECT row_to_json(t) r FROM schema_migrations t ORDER BY version')).rows,before);
}));
