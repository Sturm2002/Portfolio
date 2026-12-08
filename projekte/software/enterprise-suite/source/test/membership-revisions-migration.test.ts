import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {randomBytes,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {Pool} from 'pg';
import {adminUrl,runtimeUrl} from './database.js';
test('populated pre-revision migration keeps truthful live/historical baseline and tombstones on repeat',async()=>{
 const admin=new Pool({connectionString:adminUrl}),name='suite_test_'+randomBytes(6).toString('hex');await admin.query('CREATE DATABASE '+name);const url=new URL(adminUrl);url.pathname='/'+name;const target=new Pool({connectionString:url.toString()});
 try{
  const root=new URL(import.meta.url.endsWith('.ts')?'../db/':'../../db/',import.meta.url);await target.query('CREATE TABLE schema_migrations(version text PRIMARY KEY)');
  for(const file of (await readdir(root)).filter(f=>/^0\d\d-.*\.sql$/.test(f)&&f<'028-').sort()){await target.query(await readFile(new URL(file,root),'utf8'));await target.query('INSERT INTO schema_migrations VALUES($1)',[file.slice(0,-4)]);}
  const tenant=randomUUID();await target.query("INSERT INTO tenants VALUES($1,'old memberships')",[tenant]);await target.query("INSERT INTO memberships VALUES($1,'live','admin')",[tenant]);await target.query("INSERT INTO membership_audit(tenant_id,id,actor,target_subject,action,before_role,after_role) VALUES($1,gen_random_uuid(),'historical','removed','membership.removed','viewer',null)",[tenant]);
  const oldAudit=(await target.query('SELECT * FROM membership_audit')).rows;
  for(let i=0;i<2;i++){let output='';const child=spawn(process.execPath,['dist/scripts/migrate.js','--adopt-existing-checksums'],{env:{...process.env,ADMIN_DATABASE_URL:url.toString(),ADMIN_DATABASE_URL_FILE:'',RUNTIME_PASSWORD:decodeURIComponent(new URL(runtimeUrl).password),RUNTIME_PASSWORD_FILE:''},stdio:['ignore','pipe','pipe']});child.stderr.on('data',d=>output+=d);assert.equal(await new Promise(r=>child.on('exit',r)),0,output);
   assert.deepEqual((await target.query('SELECT subject,version FROM membership_versions ORDER BY subject')).rows,[{subject:'live',version:'1'},{subject:'removed',version:'1'}]);
   const history=(await target.query('SELECT * FROM membership_audit')).rows;assert.equal(history[0].before_version,null);assert.equal(history[0].after_version,null);for(const h of history){delete h.before_version;delete h.after_version;}assert.deepEqual(history,oldAudit);
  }
  await target.query("INSERT INTO memberships VALUES($1,'removed','viewer')",[tenant]);await target.query("DELETE FROM memberships WHERE tenant_id=$1 AND subject='removed'",[tenant]);await target.query("INSERT INTO memberships VALUES($1,'removed','viewer')",[tenant]);assert.equal((await target.query("SELECT version FROM membership_versions WHERE subject='removed'")).rows[0].version,'4');
  assert.equal((await target.query("SELECT relforcerowsecurity FROM pg_class WHERE relname='membership_versions'")).rows[0].relforcerowsecurity,true);
 }finally{await target.end();await admin.query('DROP DATABASE '+name);await admin.end();}
});
