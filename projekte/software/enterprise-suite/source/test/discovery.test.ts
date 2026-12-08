import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPair,SignJWT} from 'jose';
import {Pool} from 'pg';
import {adminUrl,runtimeUrl} from './database.js';
import {createApp} from '../src/app.js';
const admin=new Pool({connectionString:adminUrl});const keys=await generateKeyPair('RS256');
const ids=['a1111111-1111-4111-8111-111111111111','a2222222-2222-4222-8222-222222222222','a3333333-3333-4333-8333-333333333333'];
let app:any,base:string;
async function request(subject?:string,suffix=''){const token=subject?await new SignJWT({role:'admin'}).setProtectedHeader({alg:'RS256'}).setSubject(subject).setIssuer('suite-test').setAudience('enterprise-suite').setIssuedAt().setExpirationTime('5m').sign(keys.privateKey):undefined;return fetch(base+'/me/tenants'+suffix,{headers:token?{authorization:'Bearer '+token}:{}});}
before(async()=>{for(const [i,id] of ids.entries())await admin.query('INSERT INTO tenants VALUES($1,$2)',[id,['Discovery Alpha','Discovery Beta','Foreign secret'][i]]);await admin.query("INSERT INTO memberships VALUES($1,'discovery-user','viewer'),($2,'discovery-user','editor'),($3,'foreign-user','admin')",ids);app=await createApp({publicKey:keys.publicKey,issuer:'suite-test',audience:'enterprise-suite',databaseUrl:runtimeUrl,poolMax:1});await app.listen(0,'127.0.0.1');base=await app.getUrl();});
after(async()=>{await app?.close();await admin.query('DELETE FROM memberships WHERE tenant_id=ANY($1::uuid[])',[ids]);await admin.query('DELETE FROM membership_versions WHERE tenant_id=ANY($1::uuid[])',[ids]);for(const id of ids)await admin.query('DELETE FROM tenants WHERE id=$1',[id]);await admin.end();});
test('discovery pagination is bounded canonical opaque and rejects caller identity selection',async()=>{
 const first=await request('discovery-user','?limit=1');assert.equal(first.status,200);const page=await first.json() as any;assert.equal(page.items.length,1);assert.equal(typeof page.nextCursor,'string');
 const next=await (await request('discovery-user','?limit=1&cursor='+page.nextCursor)).json();assert.deepEqual(next,{items:[{id:ids[1],displayName:'Discovery Beta',role:'editor'}],nextCursor:null});
 for(const suffix of ['?limit=0','?limit=51','?limit=1&limit=2','?cursor=garbage','?subject=foreign-user','?role=admin','?tenant='+ids[2],'?cursor='+Buffer.from('v2:'+ids[0]).toString('base64url')])assert.equal((await request('discovery-user',suffix)).status,400,suffix);
});
test('discovery leaves runtime omitted-filter reads closed and cannot confer DML grants',async()=>{
 const runtime=new Pool({connectionString:runtimeUrl,max:1});try{
 for(const subject of ['discovery-user','foreign-user','nobody']){
  const c=await runtime.connect();try{await c.query('BEGIN');await c.query('SELECT * FROM public.discover_my_tenants($1,NULL,51)',[subject]);
   for(const table of ['tenants','memberships','legal_entities','audit_events'])assert.equal((await c.query('SELECT * FROM '+table)).rowCount,0,table);
   assert.equal((await c.query("UPDATE memberships SET role='admin' RETURNING *")).rowCount,0);
   assert.equal((await c.query('DELETE FROM memberships RETURNING *')).rowCount,0);
   await c.query('ROLLBACK');
  }finally{c.release();}
 }
 assert.equal((await runtime.query('SELECT * FROM memberships')).rowCount,0);
 await assert.rejects(runtime.query('SELECT * FROM public.discover_my_tenants($1,NULL,NULL)',['discovery-user']),{code:'22023'});
 await assert.rejects(runtime.query('SET ROLE suite_discovery'),{code:'42501'});
 const owner=(await admin.query("SELECT r.rolname,r.rolcanlogin,r.rolsuper,r.rolbypassrls,p.prosecdef,p.proconfig,has_function_privilege('public','public.discover_my_tenants(text,uuid,integer)','EXECUTE') AS public_execute FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE p.oid='public.discover_my_tenants(text,uuid,integer)'::regprocedure")).rows[0];
 assert.equal(owner.rolname,'suite_discovery');for(const flag of ['rolcanlogin','rolsuper','rolbypassrls','public_execute'])assert.equal(owner[flag],false);assert.equal(owner.prosecdef,true);assert.deepEqual(owner.proconfig,['search_path=pg_catalog, public']);
 assert.equal((await admin.query("SELECT has_table_privilege('suite_discovery','memberships','UPDATE') AS writable")).rows[0].writable,false);
 }finally{await runtime.end();}
});
test('revocation removes discovery immediately and stale tenant URL remains forbidden',async()=>{
 await admin.query("DELETE FROM memberships WHERE tenant_id=$1 AND subject='discovery-user'",[ids[0]]);
 try{const result=await (await request('discovery-user')).json() as any;assert.deepEqual(result.items.map((x:any)=>x.id),[ids[1]]);
 const token=await new SignJWT({}).setProtectedHeader({alg:'RS256'}).setSubject('discovery-user').setIssuer('suite-test').setAudience('enterprise-suite').setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);
 for(const [id,status] of [[ids[0],403],[ids[1],200]] as const)assert.equal((await fetch(base+'/tenants/'+id+'/legal-entities',{headers:{authorization:'Bearer '+token}})).status,status);
 }finally{await admin.query("INSERT INTO memberships VALUES($1,'discovery-user','viewer')",[ids[0]]);}
});
test('startup refuses unsafe discovery owner privileges',async()=>{
 await admin.query('ALTER ROLE suite_discovery BYPASSRLS');try{await assert.rejects(createApp({publicKey:keys.publicKey,issuer:'suite-test',audience:'enterprise-suite',databaseUrl:runtimeUrl}),/discovery/i);}finally{await admin.query('ALTER ROLE suite_discovery NOBYPASSRLS');}
});
test('authenticated discovery returns only own minimal memberships in stable UUID order',async()=>{assert.equal((await request()).status,401);const response=await request('discovery-user');assert.equal(response.status,200);assert.deepEqual(await response.json(),{items:[{id:ids[0],displayName:'Discovery Alpha',role:'viewer'},{id:ids[1],displayName:'Discovery Beta',role:'editor'}],nextCursor:null});assert.deepEqual(await (await request('nobody')).json(),{items:[],nextCursor:null});});
