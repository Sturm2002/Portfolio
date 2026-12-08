import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { generateKeyPair, SignJWT } from 'jose';
import { Pool } from 'pg';

import {adminUrl,runtimeUrl} from './database.js';
const keys = await generateKeyPair('RS256');
let app: any;
let base: string;
const admin = new Pool({ connectionString: adminUrl });
const tenantA = '11111111-1111-4111-8111-111111111111';
const tenantB = '22222222-2222-4222-8222-222222222222';
async function token(subject = 'alice', options: { audience?: string; expired?: boolean; foreign?: boolean } = {}) {
  const key = options.foreign ? (await generateKeyPair('RS256')).privateKey : keys.privateKey;
  return new SignJWT({}).setProtectedHeader({ alg: 'RS256' }).setSubject(subject).setIssuer('suite-test').setAudience(options.audience ?? 'enterprise-suite').setIssuedAt().setExpirationTime(options.expired ? '0s' : '5m').sign(key);
}
async function request(path: string, method = 'GET', body?: unknown, bearer?: string) {
  return fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
}
before(async () => {
  await admin.query('TRUNCATE tenants CASCADE');
  await admin.query("INSERT INTO tenants VALUES ($1,'Alpha'),($2,'Beta') ON CONFLICT DO NOTHING", [tenantA,tenantB]);
  await admin.query("INSERT INTO memberships VALUES ($1,'alice','admin'),($1,'reader','viewer'),($2,'bob','editor') ON CONFLICT DO NOTHING", [tenantA,tenantB]);
  const { createApp } = await import('../src/app.js');
  app = await createApp({ publicKey: keys.publicKey, issuer: 'suite-test', audience: 'enterprise-suite', databaseUrl: runtimeUrl, poolMax: 1 });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});
after(async () => { await app?.close(); await admin.end(); });

test('API raw chunked JSON bounds exact boundary and aborted bodies preserve persisted counts',async()=>{
 const {rawHttp}=await import('./raw-http.js'),{connect}=await import('node:net');const path=`/tenants/${tenantA}/legal-entities`,bearer=await token();
 const counts=async()=>(await admin.query('SELECT (SELECT count(*) FROM legal_entities)::text AS entities,(SELECT count(*) FROM audit_events)::text AS audits')).rows[0];const before=await counts();
 const head=`POST ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nAuthorization: Bearer ${bearer}\r\nContent-Type: application/json; charset=utf-8\r\n`;
 const large='{"name":"'+ 'x'.repeat(65536)+'"}';const response=await rawHttp(base,head+'Transfer-Encoding: chunked\r\n\r\n'+Buffer.byteLength(large).toString(16)+'\r\n'+large+'\r\n0\r\n\r\n');assert.match(response,/413 Payload Too Large/);assert.doesNotMatch(response,/stack|node_modules/);
 // Exact byte budget reaches domain validation; 50 well-formed line commands remain below it.
 const exact=JSON.stringify({name:'x'.repeat(65525)});assert.equal(Buffer.byteLength(exact),65536);assert.match(await rawHttp(base,head+'Content-Length: 65536\r\n\r\n'+exact),/400 Bad Request/);
 await new Promise<void>(resolve=>{const s=connect(Number(new URL(base).port),'127.0.0.1',()=>{s.write(head+'Content-Length: 1000\r\n\r\n{"name":');setTimeout(()=>{s.destroy();resolve();},40);});s.on('error',()=>{});});await new Promise(r=>setTimeout(r,40));assert.deepEqual(await counts(),before);assert.equal((await request(path,'GET',undefined,bearer)).status,200);
});
test('API real sockets expire partial headers and body while concurrent reads stay available',async()=>{
 const {createApp}=await import('../src/app.js'),{rawHttp}=await import('./raw-http.js');const bounded=await createApp({publicKey:keys.publicKey,issuer:'suite-test',audience:'enterprise-suite',databaseUrl:runtimeUrl,httpTimeouts:{headersTimeout:1000,requestTimeout:1200,idleTimeout:2000,connectionsCheckingInterval:100}});await bounded.listen(0,'127.0.0.1');
 try{const url=await bounded.getUrl();for(const wire of ['GET / HTTP/1.1\r\nHost:',`POST /tenants/${tenantA}/legal-entities HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 30\r\n\r\n{`]){const start=performance.now(),pending=rawHttp(url,wire);assert.equal((await fetch(url+'/missing')).status,404);assert.match(await pending,/408 Request Timeout/);assert.ok(performance.now()-start<3500);}}finally{await bounded.close();}
});
test('API has explicit receive and idle timeout bounds',()=>{
 const s=app.getHttpServer();assert.equal(s.headersTimeout,10000);assert.equal(s.requestTimeout,30000);assert.equal(s.keepAliveTimeout,5000);assert.equal(s.timeout,30000);
});
test('API rejects oversized JSON at explicit 64KiB before writes with sanitized parser errors',async()=>{
 const bearer=await token(),path=`/tenants/${tenantA}/legal-entities`;
 const counts=async()=>(await admin.query('SELECT (SELECT count(*) FROM legal_entities)::text AS entities,(SELECT count(*) FROM audit_events)::text AS audits')).rows[0];const before=await counts();
 for(const [body,type,status] of [['{"name":"'+ 'x'.repeat(65536)+'"}','application/json',413],['{"name":"secret-marker",','application/json',400],['{"name":"Unexpected"}','text/plain',415],['name=Unexpected','application/x-www-form-urlencoded',415]] as const){
  const r=await fetch(base+path,{method:'POST',headers:{authorization:'Bearer '+bearer,'content-type':type},body});assert.equal(r.status,status);assert.equal(r.headers.get('cache-control'),'no-store');assert.doesNotMatch(await r.text(),/secret-marker|SyntaxError|node_modules|stack|Unexpected/);
 }
 assert.deepEqual(await counts(),before);
});

test('API security headers cover successful reads authentication and unknown-route errors',async()=>{
 for(const [path,bearer,status] of [[`/tenants/${tenantA}/legal-entities`,await token(),200],[`/tenants/${tenantA}/legal-entities`,undefined,401],['/missing',undefined,404]] as const){const r=await request(path,'GET',undefined,bearer);assert.equal(r.status,status);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(r.headers.get('pragma'),'no-cache');assert.equal(r.headers.get('x-content-type-options'),'nosniff');}
});
test('admin configuration snapshot exposes real legacy zero and bounded audited history only to admins',async()=>{
 const tenant='77777777-7777-4777-8777-777777777777';await admin.query("INSERT INTO tenants VALUES ($1,'Modules')",[tenant]);await admin.query("INSERT INTO memberships VALUES ($1,'alice','admin'),($1,'reader','viewer'),($1,'writer','editor')",[tenant]);const path='/tenants/'+tenant+'/configuration/administration',bearer=await token();
 let r=await request(path,'GET',undefined,bearer);assert.equal(r.status,200);const initial=await r.json() as any;assert.equal(initial.role,'admin');assert.equal(initial.current.version,0);assert.equal(initial.current.source,'legacy_default');assert.deepEqual(initial.current.modules.map((m:any)=>m.id),['core','legal_entities']);assert.deepEqual(initial.items,[]);assert.equal(initial.nextVersion,null);assert.ok(initial.catalog.some((m:any)=>m.id==='purchase_services'));
 for(const subject of ['reader','writer'])assert.equal((await request(path,'GET',undefined,await token(subject))).status,403);
 const settings={language:'en',timezone:'America/New_York',currency:'USD'},modules=[{id:'core',version:'1.0.0'}];for(let i=0;i<3;i++)assert.equal((await request('/tenants/'+tenant+'/configuration','POST',{expectedVersion:i,modules,settings},bearer)).status,201);
 r=await request(path+'?limit=1','GET',undefined,bearer);const page=await r.json() as any;assert.equal(page.current.version,3);assert.deepEqual(page.current.settings,settings);assert.equal(page.items.length,1);assert.equal(page.items[0].version,1);assert.equal(page.items[0].audit_actor,'alice');assert.equal(page.nextVersion,1);const next=await(await request(path+'?afterVersion=1&limit=1','GET',undefined,bearer)).json() as any;assert.equal(next.items[0].version,2);assert.equal(next.nextVersion,2);
 for(const suffix of ['?limit=51','?limit=01','?afterVersion=-1','?limit=1&limit=2','?unknown=x'])assert.equal((await request(path+suffix,'GET',undefined,bearer)).status,400);
});
test('member creates a persisted legal entity with transactional actor/tenant audit', async () => {
  const bearer = await token();
  const response = await request(`/tenants/${tenantA}/legal-entities`, 'POST', {name:'Alpha GmbH'}, bearer);
  assert.equal(response.status, 201);
  const entity = await response.json() as {id:string; name:string};
  assert.equal(entity.name, 'Alpha GmbH');
  const persisted = await admin.query('SELECT * FROM legal_entities WHERE tenant_id=$1 AND id=$2', [tenantA, entity.id]);
  assert.equal(persisted.rows[0].name, 'Alpha GmbH');
  const audit = await admin.query('SELECT * FROM audit_events WHERE resource_id=$1', [entity.id]);
  assert.equal(audit.rows[0].actor, 'alice');
  assert.equal(audit.rows[0].tenant_id, tenantA);
  const list = await request(`/tenants/${tenantA}/legal-entities`, 'GET', undefined, bearer);
  assert.equal(list.status, 200);
  assert.ok((await list.json() as {id:string}[]).some(row => row.id === entity.id));
});

test('database runtime isolates tenants even when SQL omits tenant predicates', async () => {
  const runtime = new Pool({connectionString:runtimeUrl, max:1});
  try {
    const role = await runtime.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
    assert.equal(role.rows[0].rolsuper, false);
    assert.equal(role.rows[0].rolbypassrls, false);
    const rows = await runtime.query('SELECT * FROM legal_entities');
    assert.equal(rows.rowCount, 0, 'no tenant context must fail closed');
    const client = await runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantB]);
      assert.ok((await client.query('SELECT * FROM legal_entities')).rows.every(row => row.tenant_id === tenantB));
      await assert.rejects(client.query("INSERT INTO legal_entities (tenant_id,id,name,configuration_source) VALUES ($1,gen_random_uuid(),'attack','legacy_unknown')", [tenantA]), {code:'42501'});
      await client.query('ROLLBACK');
    } finally { client.release(); }
    assert.equal((await runtime.query('SELECT * FROM legal_entities')).rowCount, 0);
    const policies = await admin.query("SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname IN ('tenants','memberships','legal_entities','audit_events','configuration_releases','configuration_heads','configuration_audit')");
    assert.equal(policies.rowCount, 7);
    assert.ok(policies.rows.every(row => row.relrowsecurity && row.relforcerowsecurity));
  } finally { await runtime.end(); }
});

test('runtime database requires the generated password over TCP',async()=>{
 const invalid=new URL(runtimeUrl);invalid.password='intentionally-wrong-password';
 const pool=new Pool({connectionString:invalid.toString()});
 try {await assert.rejects(pool.query('SELECT 1'),{code:'28P01'});}finally{await pool.end();}
});

test('application refuses privileged database credentials at startup', async () => {
  const {createApp} = await import('../src/app.js');
  await assert.rejects(createApp({publicKey:keys.publicKey,issuer:'suite-test',audience:'enterprise-suite',databaseUrl:adminUrl}), /non-owner.*NOBYPASSRLS/);
});

test('HTTP enforces server-side roles and tenant membership across pooled requests', async () => {
  const alice = await token();
  const bob = await token('bob');
  const reader = await token('reader');
  assert.equal((await request(`/tenants/${tenantB}/legal-entities`,'GET',undefined,alice)).status,403);
  assert.equal((await request(`/tenants/${tenantB}/legal-entities`,'POST',{name:'Intrusion'},alice)).status,403);
  assert.equal((await request(`/tenants/${tenantA}/legal-entities`,'POST',{name:'Denied'},reader)).status,403);
  assert.equal((await request(`/tenants/${tenantA}/legal-entities`,'GET',undefined,reader)).status,200);
  const beta = await request(`/tenants/${tenantB}/legal-entities`,'POST',{name:'Beta AG'},bob);
  assert.equal(beta.status,201);
  const id = (await beta.json() as {id:string}).id;
  for (let i=0;i<6;i++) {
    const a = await request(`/tenants/${tenantA}/legal-entities`,'GET',undefined,alice);
    assert.ok(!(await a.json() as {id:string}[]).some(row => row.id===id));
    const b = await request(`/tenants/${tenantB}/legal-entities`,'GET',undefined,bob);
    assert.ok((await b.json() as {id:string}[]).some(row => row.id===id));
  }
  assert.equal((await request(`/tenants/${tenantA}/legal-entities`,'POST',{name:'Injected',tenant_id:tenantB},alice)).status,400);
  assert.equal((await request(`/tenants/${tenantA}/legal-entities`,'POST',{name:''},alice)).status,400);
  assert.equal((await request('/tenants/not-a-uuid/legal-entities','GET',undefined,alice)).status,400);
  await admin.query("UPDATE memberships SET role='viewer' WHERE tenant_id=$1 AND subject='alice'",[tenantA]);
  try { assert.equal((await request(`/tenants/${tenantA}/legal-entities`,'POST',{name:'Revoked'},alice)).status,403); }
  finally { await admin.query("UPDATE memberships SET role='admin' WHERE tenant_id=$1 AND subject='alice'",[tenantA]); }
});

test('audit failure rolls back the business write; composite FK rejects cross-tenant resources', async () => {
  await admin.query("CREATE OR REPLACE FUNCTION test_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test audit failure'; END $$");
  await admin.query('CREATE TRIGGER test_audit_failure BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION test_audit_failure()');
  try {
    assert.equal((await request(`/tenants/${tenantA}/legal-entities`,'POST',{name:'Rollback sentinel'},await token())).status,500);
    assert.equal((await admin.query("SELECT * FROM legal_entities WHERE name='Rollback sentinel'")).rowCount,0);
  } finally {
    await admin.query('DROP TRIGGER test_audit_failure ON audit_events');
    await admin.query('DROP FUNCTION test_audit_failure()');
  }
  const resource = await admin.query('SELECT id FROM legal_entities WHERE tenant_id=$1 LIMIT 1',[tenantA]);
  await assert.rejects(admin.query("INSERT INTO audit_events (tenant_id,id,actor,action,resource_id,configuration_source) VALUES ($1,gen_random_uuid(),'actor','test',$2,'legacy_unknown')",[tenantB,resource.rows[0].id]),{code:'23503'});
});

test('admin publishes and reads an immutable tenant configuration snapshot',async()=>{
 const path=`/tenants/${tenantA}/configuration`;
 const body={expectedVersion:0,modules:[{id:'core',version:'1.0.0'},{id:'legal_entities',version:'1.0.0'}]};
 const published=await request(path,'POST',body,await token());
 assert.equal(published.status,201);
 const snapshot=await published.json() as any;
 assert.equal(snapshot.version,1);assert.deepEqual(snapshot.modules,body.modules);
 assert.deepEqual(await (await request(path,'GET',undefined,await token('reader'))).json(),snapshot);
 assert.deepEqual(await (await request(path+'/versions/1','GET',undefined,await token())).json(),snapshot);
 assert.equal((await admin.query('SELECT * FROM configuration_audit WHERE tenant_id=$1',[tenantA])).rowCount,1);
});

test('configuration input rejects tampered fields, unknown modules and malformed versions',async()=>{
 const path=`/tenants/${tenantA}/configuration`,bearer=await token();
 const valid={expectedVersion:1,modules:[{id:'core',version:'1.0.0'}]};
 for(const body of [null,{}, {...valid,tenant_id:tenantB},{...valid,expectedVersion:'1'},{...valid,expectedVersion:-1},{...valid,modules:[{id:'core',version:'1.0.0',code:'evil'}]},{...valid,modules:[{id:'unknown',version:'1.0.0'}]},{...valid,modules:[]}]) {
  assert.equal((await request(path,'POST',body,bearer)).status,400,JSON.stringify(body));
 }
 for(const version of ['0','01','no','2147483648']) assert.equal((await request(path+'/versions/'+version,'GET',undefined,bearer)).status,400);
 assert.equal((await request(path+'/versions/99','GET',undefined,bearer)).status,404);
});

test('publication switches legal entity writes to read-only without changing history or roles',async()=>{
 const path=`/tenants/${tenantA}/configuration`,bearer=await token();
 const old=await (await request(path+'/versions/1','GET',undefined,bearer)).json();
 assert.equal((await request(path,'POST',{expectedVersion:1,modules:[{id:'core',version:'1.0.0'}]},bearer)).status,201);
 assert.equal((await request(`/tenants/${tenantA}/legal-entities`,'POST',{name:'Disabled sentinel'},bearer)).status,403);
 const list=await request(`/tenants/${tenantA}/legal-entities`,'GET',undefined,await token('reader'));
 assert.equal(list.status,200);assert.ok((await list.json() as any[]).length>0);
 assert.deepEqual(await (await request(path+'/versions/1','GET',undefined,bearer)).json(),old);
 assert.equal((await request(path,'POST',{expectedVersion:2,modules:[{id:'core',version:'1.0.0'},{id:'legal_entities',version:'1.0.0'}]},bearer)).status,201);
 assert.equal((await request(`/tenants/${tenantA}/legal-entities`,'POST',{name:'Enabled sentinel'},await token('reader'))).status,403);
 assert.equal((await request(`/tenants/${tenantA}/legal-entities`,'POST',{name:'Enabled sentinel'},bearer)).status,201);
});

test('configuration publication is admin-only, tenant-scoped and stale concurrent writes conflict',async()=>{
 const a=`/tenants/${tenantA}/configuration`,b=`/tenants/${tenantB}/configuration`;
 const body={expectedVersion:3,modules:[{id:'core',version:'1.0.0'}]};
 assert.equal((await request(a,'POST',body,await token('reader'))).status,403);
 assert.equal((await request(b,'POST',{...body,expectedVersion:0},await token('bob'))).status,403);
 for(const suffix of ['', '/versions/1']) assert.equal((await request(a+suffix,'GET',undefined,await token('bob'))).status,403);
 assert.equal((await request(a,'GET')).status,401);
 const {createApp}=await import('../src/app.js');
 const concurrent=await createApp({publicKey:keys.publicKey,issuer:'suite-test',audience:'enterprise-suite',databaseUrl:runtimeUrl,poolMax:4});
 await concurrent.listen(0,'127.0.0.1');
 try {
  const bearer=await token();
  const url=await concurrent.getUrl();
  const responses=await Promise.all([1,2].map(()=>fetch(`${url}${a}`,{method:'POST',headers:{authorization:`Bearer ${bearer}`,'content-type':'application/json'},body:JSON.stringify(body)})));
  assert.deepEqual(responses.map(r=>r.status).sort(),[201,409]);
  assert.equal((await (await request(a,'GET',undefined,bearer)).json() as any).version,4);
  assert.equal((await admin.query('SELECT * FROM configuration_releases WHERE tenant_id=$1',[tenantA])).rowCount,4);
 } finally {await concurrent.close();}
});

test('startup rejects an unprotected configuration table',async()=>{
 const {createApp}=await import('../src/app.js');
 await admin.query('ALTER TABLE configuration_releases NO FORCE ROW LEVEL SECURITY');
 try {await assert.rejects(createApp({publicKey:keys.publicKey,issuer:'suite-test',audience:'enterprise-suite',databaseUrl:runtimeUrl}),/FORCE RLS/);}
 finally {await admin.query('ALTER TABLE configuration_releases FORCE ROW LEVEL SECURITY');}
});

test('configuration audit failure rolls back snapshot and active pointer',async()=>{
 await admin.query("CREATE FUNCTION test_config_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit rejected'; END $$");
 await admin.query('CREATE TRIGGER test_config_failure BEFORE INSERT ON configuration_audit FOR EACH ROW EXECUTE FUNCTION test_config_failure()');
 try {
  assert.equal((await request(`/tenants/${tenantA}/configuration`,'POST',{expectedVersion:4,modules:[{id:'core',version:'1.0.0'}]},await token())).status,500);
  assert.equal((await admin.query('SELECT version FROM configuration_heads WHERE tenant_id=$1',[tenantA])).rows[0].version,4);
  assert.equal((await admin.query('SELECT * FROM configuration_releases WHERE tenant_id=$1',[tenantA])).rowCount,4);
 } finally {await admin.query('DROP TRIGGER test_config_failure ON configuration_audit');await admin.query('DROP FUNCTION test_config_failure()');}
});
test('new tenant tables enforce RLS, composite FKs and runtime snapshot immutability',async()=>{
 const runtime=new Pool({connectionString:runtimeUrl,max:1});
 try {
  for(const table of ['configuration_releases','configuration_heads','configuration_audit']) {
   assert.equal((await runtime.query(`SELECT * FROM ${table}`)).rowCount,0);
   const c=await runtime.connect();
   try {
    await c.query('BEGIN');await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenantB]);
    assert.equal((await c.query(`SELECT * FROM ${table}`)).rowCount,0);
    const sql=table==='configuration_releases' ? "INSERT INTO configuration_releases (tenant_id,version,modules,actor) VALUES ($1,9,'[]','attack')" : table==='configuration_heads' ? 'INSERT INTO configuration_heads VALUES ($1,1)' : "INSERT INTO configuration_audit (tenant_id,version,actor,action) VALUES ($1,1,'attack','configuration.published')";
    await assert.rejects(c.query(sql,[tenantA]),{code:'42501'});
    await c.query('ROLLBACK');
   } finally {c.release();}
  }
  for(const table of ['configuration_releases','configuration_audit']) {
   await assert.rejects(runtime.query(`UPDATE ${table} SET actor='attack'`),{code:'42501'});
   await assert.rejects(runtime.query(`DELETE FROM ${table}`),{code:'42501'});
  }
  await assert.rejects(admin.query('INSERT INTO configuration_heads VALUES ($1,1)',[tenantB]),{code:'23503'});
  await assert.rejects(admin.query("INSERT INTO configuration_audit (tenant_id,version,actor,action) VALUES ($1,1,'test','configuration.published')",[tenantB]),{code:'23503'});
 } finally {await runtime.end();}
});

test('typed settings publish supported language/timezone/currency and reject unsupported values',async()=>{
 const path=`/tenants/${tenantA}/configuration`,bearer=await token();
 const body={expectedVersion:4,modules:[{id:'core',version:'1.0.0'}],settings:{language:'de',timezone:'Europe/Berlin',currency:'EUR'}};
 const published=await request(path,'POST',body,bearer);assert.equal(published.status,201);
 assert.deepEqual((await published.json() as any).settings,body.settings);
 assert.deepEqual((await (await request(path+'/versions/5','GET',undefined,bearer)).json() as any).settings,body.settings);
 for(const settings of [null,[],{...body.settings,language:'xx'},{...body.settings,timezone:'Mars/City'},{...body.settings,currency:'ZZZ'},{...body.settings,code:'evil'},{language:'de'}]) assert.equal((await request(path,'POST',{...body,expectedVersion:5,settings},bearer)).status,400);
});

test('HTTP rejects missing, malformed, wrong-signature, expired and wrong-audience JWTs', async () => {
  assert.ok(app, 'HTTP application is not implemented');
  for (const bearer of [undefined, 'invalid', await token('alice', {foreign:true}), await token('alice', {expired:true}), await token('alice', {audience:'other'})]) {
    assert.equal((await request(`/tenants/${tenantA}/legal-entities`, 'GET', undefined, bearer)).status, 401);
  }
});
