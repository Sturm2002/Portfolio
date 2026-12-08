import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {generateKeyPair,SignJWT} from 'jose';
import {Pool} from 'pg';
import {adminUrl,runtimeUrl} from './database.js';
import {createApp} from '../src/app.js';
const admin=new Pool({connectionString:adminUrl});
const keys=await generateKeyPair('RS256');
let app:any,base:string,bearer:string;
const modules=[{id:'core',version:'1.0.0'},{id:'legal_entities',version:'1.0.0'}];
before(async()=>{
 app=await createApp({publicKey:keys.publicKey,issuer:'provenance',audience:'test',databaseUrl:runtimeUrl,poolMax:4});
 await app.listen(0,'127.0.0.1');base=await app.getUrl();
 bearer=await new SignJWT({}).setProtectedHeader({alg:'RS256'}).setSubject('provenance-admin').setIssuer('provenance').setAudience('test').setIssuedAt().setExpirationTime('10m').sign(keys.privateKey);
});
after(async()=>{await app?.close();await admin.end();});
async function tenant(){const id=randomUUID();await admin.query("INSERT INTO tenants VALUES ($1,'Provenance')",[id]);await admin.query("INSERT INTO memberships VALUES ($1,'provenance-admin','admin')",[id]);return id;}
async function request(id:string,path:string,body?:unknown){return fetch(`${base}/tenants/${id}/${path}`,{method:body===undefined?'GET':'POST',headers:{authorization:`Bearer ${bearer}`,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});}
async function create(id:string,name='Provenance entity'){const r=await request(id,'legal-entities',{name});assert.equal(r.status,201);return r.json() as Promise<any>;}
async function publish(id:string,expectedVersion:number){const r=await request(id,'configuration',{expectedVersion,modules});assert.equal(r.status,201);return r.json();}
function provenance(row:any){return {configuration_source:row.configuration_source,configuration_version:row.configuration_version,configuration_default:row.configuration_default};}
async function audit(id:string){return (await admin.query('SELECT * FROM audit_events WHERE resource_id=$1',[id])).rows[0];}
test('database constraints reject malformed and foreign-tenant provenance; runtime cannot rewrite history',async()=>{
 const id=await tenant(),foreign=await tenant();await publish(foreign,0);
 const sql='INSERT INTO legal_entities (tenant_id,id,name,configuration_source,configuration_version,configuration_default) VALUES ($1,gen_random_uuid(),\'Invalid\',$2,$3,$4)';
 for(const values of [['published',null,null],['published',0,null],['published',1,'bad'],['legacy_unknown',1,null],['legacy_default',null,null],['legacy_default',null,'bad'],['other',null,null]]) {
  await assert.rejects(admin.query(sql,[id,...values]),{code:'23514'});
 }
 await assert.rejects(admin.query(sql,[id,'published',1,null]),{code:'23503'});
 const entity=await create(id);
 for(const values of [['published',null,null],['legacy_default',null,null],['legacy_unknown',1,null]]) {
  await assert.rejects(admin.query("INSERT INTO audit_events (tenant_id,id,actor,action,resource_id,configuration_source,configuration_version,configuration_default) VALUES ($1,gen_random_uuid(),'test','legal_entity.created',$2,$3,$4,$5)",[id,entity.id,...values]),{code:'23514'});
 }
 const runtime=new Pool({connectionString:runtimeUrl});
 try {for(const table of ['legal_entities','audit_events','configuration_releases']) {
  await assert.rejects(runtime.query(`UPDATE ${table} SET tenant_id=tenant_id`),{code:'42501'});
  await assert.rejects(runtime.query(`DELETE FROM ${table}`),{code:'42501'});
 }}finally{await runtime.end();}
});
test('concurrent publication and create bind the active release at their synchronized serialized boundary',async()=>{
 // Two HTTP clients plus an independent blocker; poolMax=4, not a one-client illusion.
 async function waiters(count:number){
  for(let i=0;i<200;i++) {
   const result=await admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND usename='suite_runtime' AND wait_event='advisory'");
   if(result.rows[0].n===count)return;
   await new Promise(resolve=>setTimeout(resolve,10));
  }throw new Error(`Expected ${count} blocked tenant lock waiters`);
 }
 for(const initialVersion of [0,1]) for(const publicationFirst of [true,false]) {
  const id=await tenant();if(initialVersion)await publish(id,0);
  const blocker=await admin.connect();let first:Promise<any>|undefined,second:Promise<any>|undefined;
  try {
   await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[id]);
   first=publicationFirst?publish(id,initialVersion):create(id);await waiters(1);
   second=publicationFirst?create(id):publish(id,initialVersion);await waiters(2);
   await blocker.query('COMMIT');
   const results=await Promise.all([first,second]);const entity=results[publicationFirst?1:0];
   const expectedVersion=publicationFirst?initialVersion+1:initialVersion;
   assert.deepEqual(provenance(entity),expectedVersion
    ? {configuration_source:'published',configuration_version:expectedVersion,configuration_default:null}
    : {configuration_source:'legacy_default',configuration_version:null,configuration_default:'core+legal_entities@1.0.0'});
   assert.deepEqual(provenance(await audit(entity.id)),provenance(entity));
   assert.equal((await (await request(id,'configuration')).json() as any).version,initialVersion+1);
  }finally{await blocker.query('ROLLBACK');blocker.release();await Promise.allSettled([first,second].filter(Boolean) as Promise<any>[]);}
 }
});
test('published audit failure rolls back entity and provenance atomically',async()=>{
 const id=await tenant();await publish(id,0);
 await admin.query("CREATE FUNCTION test_provenance_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit rejected'; END $$");
 await admin.query('CREATE TRIGGER test_provenance_failure BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION test_provenance_failure()');
 try {
  assert.equal((await request(id,'legal-entities',{name:'Must rollback'})).status,500);
  assert.equal((await admin.query('SELECT * FROM legal_entities WHERE tenant_id=$1',[id])).rowCount,0);
  assert.equal((await admin.query('SELECT * FROM audit_events WHERE tenant_id=$1',[id])).rowCount,0);
 }finally{await admin.query('DROP TRIGGER test_provenance_failure ON audit_events');await admin.query('DROP FUNCTION test_provenance_failure()');}
});
test('published commands retain exact release across later publication with matching audit',async()=>{
 const id=await tenant();await publish(id,0);const first=await create(id,'First');
 assert.deepEqual(provenance(first),{configuration_source:'published',configuration_version:1,configuration_default:null});
 await publish(id,1);const second=await create(id,'Second');
 assert.equal(second.configuration_version,2);
 const rows=await (await request(id,'legal-entities')).json() as any[];
 assert.deepEqual(rows,[first,second]);
 for(const entity of rows) assert.deepEqual(provenance(await audit(entity.id)),provenance(entity));
});
test('database rejects audit provenance different from its resource',async()=>{
 const id=await tenant();await publish(id,0);const entity=await create(id);
 await assert.rejects(admin.query("INSERT INTO audit_events (tenant_id,id,actor,action,resource_id,configuration_source) VALUES ($1,gen_random_uuid(),'test','legal_entity.created',$2,'legacy_unknown')",[id,entity.id]),{code:'23514'});
});
test('unconfigured creates explicitly bind stable legacy default in entity, API list and audit',async()=>{
 const id=await tenant(),entity=await create(id);
 const expected={configuration_source:'legacy_default',configuration_version:null,configuration_default:'core+legal_entities@1.0.0'};
 assert.deepEqual(provenance(entity),expected);
 assert.deepEqual(provenance(await audit(entity.id)),expected);
 const rows=await (await request(id,'legal-entities')).json() as any[];
 assert.deepEqual(rows,[entity]);
 await publish(id,0);
 assert.deepEqual(await (await request(id,'legal-entities')).json(),[entity]);
 assert.deepEqual(provenance(await audit(entity.id)),expected);
});
