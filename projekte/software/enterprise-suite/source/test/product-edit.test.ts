import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {generateKeyPair,SignJWT} from 'jose';
import {Pool} from 'pg';
import {adminUrl,runtimeUrl} from './database.js';
import {createApp} from '../src/app.js';
import {catalog,resolveModules} from '../src/capabilities.js';
const modules=[{id:'core',version:'1.0.0'},{id:'products',version:'1.0.0'}];
test('products 1.0.0 requires only core and published catalog is deeply immutable',()=>{
 assert.deepEqual(resolveModules(modules),modules);assert.deepEqual(catalog.find(m=>m.id==='products')?.dependencies,[modules[0]]);
 assert.ok(Object.isFrozen(catalog));for(const m of catalog){assert.ok(Object.isFrozen(m));assert.ok(Object.isFrozen(m.dependencies));for(const d of m.dependencies)assert.ok(Object.isFrozen(d));}
 assert.throws(()=>resolveModules([{id:'products',version:'1.0.0'}]));assert.throws(()=>resolveModules([modules[0],{id:'products',version:'2.0.0'}]));
});
const admin=new Pool({connectionString:adminUrl}),keys=await generateKeyPair('RS256');
let app:any,base:string,token:string;
before(async()=>{app=await createApp({publicKey:keys.publicKey,issuer:'products',audience:'test',databaseUrl:runtimeUrl,poolMax:4});await app.listen(0,'127.0.0.1');base=await app.getUrl();token=await jwt('product-admin');});
after(async()=>{await app?.close();await admin.end();});
async function jwt(subject:string){return new SignJWT({}).setProtectedHeader({alg:'RS256'}).setSubject(subject).setIssuer('products').setAudience('test').setIssuedAt().setExpirationTime('10m').sign(keys.privateKey);}
async function tenant(){const id=randomUUID();await admin.query("INSERT INTO tenants VALUES($1,'Products')",[id]);await admin.query("INSERT INTO memberships VALUES($1,'product-admin','admin')",[id]);return id;}
async function req(id:string,path='products',body?:unknown,bearer=token){return fetch(`${base}/tenants/${id}/${path}`,{method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+bearer,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});}
async function publish(id:string,version=0,enabled=true){const r=await req(id,'configuration',{expectedVersion:version,modules:enabled?modules:modules.slice(0,1)});assert.equal(r.status,201);return r.json();}
const input={product_number:'aB-01.X',name:'  Product One  ',kind:'goods',base_unit:'EA'};


async function patchProduct(id:string,product:string,body:unknown,bearer=token){return fetch(`${base}/tenants/${id}/products/${product}`,{method:'PATCH',headers:{authorization:'Bearer '+bearer,'content-type':'application/json'},body:JSON.stringify(body)});}
test('editing increments optimistic version and records immutable before/after under effective release',async()=>{
 const id=await tenant();await publish(id);const row=await (await req(id,'products',input)).json() as any;await publish(id,1);
 const response=await patchProduct(id,row.id,{name:'Changed',expectedVersion:1});assert.equal(response.status,200);const edited=await response.json() as any;assert.equal(edited.row_version,2);assert.equal(edited.configuration_version,1);assert.equal(edited.product_number,input.product_number);
 assert.deepEqual(await (await req(id,'products/'+row.id)).json(),edited);
 const history=await (await req(id,'products/'+row.id+'/history')).json() as any;assert.equal(history.items.length,1);assert.equal(history.nextVersion,null);assert.equal(history.items[0].before_name,'Product One');assert.equal(history.items[0].after_name,'Changed');assert.equal(history.items[0].actor,'product-admin');assert.equal(history.items[0].configuration_version,2);assert.equal(history.items[0].version,2);
 assert.equal((await admin.query('SELECT configuration_version FROM product_audit WHERE tenant_id=$1',[id])).rows[0].configuration_version,1);
});

test('product SQL revisions require exact before/after and active release; runtime immutable columns stay denied',async()=>{
 const id=await tenant(),other=await tenant();await publish(id);await publish(other);const row=await(await req(id,'products',input)).json() as any;
 const runtime=new Pool({connectionString:runtimeUrl}),c=await runtime.connect();
 try{for(const col of ['product_number','kind','base_unit','configuration_version','tenant_id','id'])await assert.rejects(c.query('UPDATE products SET '+col+'='+col),{code:'42501'});
 for(const sql of ['UPDATE product_revisions SET actor=actor','DELETE FROM product_revisions','DELETE FROM products'])await assert.rejects(c.query(sql),{code:'42501'});
 for(const [tenantId,resource,before,version,config] of [[other,row.id,'Product One',2,1],[id,row.id,'Wrong',2,1],[id,row.id,'Product One',3,1],[id,row.id,'Product One',2,99]]){await c.query('BEGIN');await c.query("SELECT set_config('app.tenant_id',$1,true)",[id]);await assert.rejects(c.query('INSERT INTO product_revisions(tenant_id,resource_id,version,before_name,after_name,actor,configuration_version) VALUES($1,$2,$3,$4,\'New\',\'sql\',$5)',[tenantId,resource,version,before,config]));await c.query('ROLLBACK');}
 await c.query('BEGIN');await c.query("SELECT set_config('app.tenant_id',$1,true)",[id]);await assert.rejects(c.query('UPDATE products SET name=\'Forged\',row_version=2 WHERE id=$1',[row.id]),{code:'23514'});await c.query('ROLLBACK');
 }finally{c.release();await runtime.end();}
 assert.equal((await patchProduct(id,row.id,{expectedVersion:1,name:'  exact Ä  '})).status,200);assert.equal((await(await req(id,'products/'+row.id)).json() as any).name,'  exact Ä  ');
 await admin.query('ALTER TABLE product_revisions NO FORCE ROW LEVEL SECURITY');try{await assert.rejects(createApp({publicKey:keys.publicKey,issuer:'products',audience:'test',databaseUrl:runtimeUrl}),/FORCE RLS/);}finally{await admin.query('ALTER TABLE product_revisions FORCE ROW LEVEL SECURITY');}
});
test('editor name changes preserve exact maximum names and reject overflow/financial fields',async()=>{
 const id=await tenant();await publish(id);const row=await(await req(id,'products',input)).json() as any;await admin.query("INSERT INTO memberships VALUES($1,'name-editor','editor')",[id]);const editor=await jwt('name-editor');const name='Ä'.repeat(200);assert.equal((await patchProduct(id,row.id,{expectedVersion:1,name},editor)).status,200);assert.equal((await(await req(id,'products/'+row.id)).json() as any).name,name);
 for(const b of [{expectedVersion:2,name:'x'.repeat(201)},{expectedVersion:2,name:'New',price:'1'},{expectedVersion:Number.MAX_SAFE_INTEGER,name:'New'},{expectedVersion:2,name:'New',tax:19}])assert.equal((await patchProduct(id,row.id,b,editor)).status,400);
 assert.equal((await admin.query('SELECT count(*)::int AS n FROM product_revisions WHERE tenant_id=$1',[id])).rows[0].n,1);
});
test('SQL creation requires exact baseline version one',async()=>{
 const id=await tenant();await publish(id);await assert.rejects(admin.query("INSERT INTO products(tenant_id,id,product_number,name,kind,base_unit,configuration_version,row_version) VALUES($1,gen_random_uuid(),'badbaseline','Name','goods','EA',1,2)",[id]),{code:'23514'});
});
test('edit stale/concurrent, no-op and strict schema preserve version/history',async()=>{
 const id=await tenant();await publish(id);const row=await (await req(id,'products',input)).json() as any;const b={name:'Changed',expectedVersion:1};
 for(const invalid of [null,[],{...b,product_number:'new'},{...b,id:randomUUID()},{...b,configuration_version:9},{...b,unknown:1},...[undefined,0,-1,1.5,'1',2147483647].map(expectedVersion=>({...b,expectedVersion})),...['',' ','x'.repeat(201),'bad\n'].map(name=>({...b,name}))])assert.equal((await patchProduct(id,row.id,invalid)).status,400,JSON.stringify(invalid));
 assert.equal((await patchProduct(id,row.id,{...b,name:'Product One'})).status,400);
 assert.deepEqual((await Promise.all([patchProduct(id,row.id,b),patchProduct(id,row.id,b)])).map(r=>r.status).sort(),[200,409]);
 assert.equal((await patchProduct(id,row.id,b)).status,409);assert.equal((await patchProduct(id,row.id,{...b,expectedVersion:2,name:'Third'})).status,200);
 const first=await (await req(id,'products/'+row.id+'/history?limit=1')).json() as any;assert.equal(first.items[0].before_name,'Product One');assert.equal(first.nextVersion,2);
 const second=await (await req(id,'products/'+row.id+'/history?afterVersion=2&limit=1')).json() as any;assert.equal(second.items[0].before_name,'Changed');assert.equal(second.items[0].after_name,'Third');assert.equal(second.nextVersion,null);
 for(const q of ['limit=51','limit=0','limit=-1','afterVersion=0','afterVersion=2147483648','x=1','limit=1&limit=2'])assert.equal((await req(id,'products/'+row.id+'/history?'+q)).status,400);
});
test('edit authorization, retained reads, missing resources and revision RLS/grants',async()=>{
 const id=await tenant(),foreign=await tenant();await publish(id);const row=await (await req(id,'products',input)).json() as any,b={name:'Changed',expectedVersion:1};
 await admin.query("INSERT INTO memberships VALUES($1,'edit-viewer','viewer')",[id]);assert.equal((await patchProduct(id,row.id,b,await jwt('edit-viewer'))).status,403);assert.equal((await patchProduct(foreign,row.id,b,await jwt('stranger'))).status,403);assert.equal((await patchProduct(id,randomUUID(),b)).status,404);assert.equal((await patchProduct(id,'bad',b)).status,400);
 assert.equal((await patchProduct(id,row.id,b)).status,200);await publish(id,1,false);assert.equal((await patchProduct(id,row.id,{...b,expectedVersion:2})).status,403);assert.equal((await req(id,'products/'+row.id)).status,200);assert.equal((await req(id,'products/'+row.id+'/history',undefined,await jwt('edit-viewer'))).status,200);
 const runtime=new Pool({connectionString:runtimeUrl});const c=await runtime.connect();try{assert.equal((await c.query('SELECT * FROM product_revisions')).rowCount,0);await c.query('BEGIN');await c.query("SELECT set_config('app.tenant_id',$1,true)",[foreign]);assert.equal((await c.query('SELECT * FROM product_revisions')).rowCount,0);await c.query('ROLLBACK');for(const sql of ['UPDATE product_revisions SET actor=actor','DELETE FROM product_revisions','UPDATE products SET product_number=product_number','UPDATE products SET configuration_version=configuration_version'])await assert.rejects(c.query(sql),{code:'42501'});await c.query('BEGIN');await c.query("SELECT set_config('app.tenant_id',$1,true)",[id]);await assert.rejects(c.query('UPDATE products SET row_version=row_version+1 WHERE tenant_id=$1',[id]),{code:'23514'});await c.query('ROLLBACK');}finally{c.release();await runtime.end();}
});
test('revision audit failure rolls back update and version',async()=>{
 const id=await tenant();await publish(id);const row=await (await req(id,'products',input)).json() as any;
 await admin.query("CREATE FUNCTION test_revision_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'revision rejected'; END $$");await admin.query('CREATE TRIGGER test_revision_failure BEFORE INSERT ON product_revisions FOR EACH ROW EXECUTE FUNCTION test_revision_failure()');
 try{assert.equal((await patchProduct(id,row.id,{name:'Changed',expectedVersion:1})).status,500);assert.deepEqual(await (await req(id,'products/'+row.id)).json(),row);assert.equal((await admin.query('SELECT * FROM product_revisions WHERE tenant_id=$1',[id])).rowCount,0);}finally{await admin.query('DROP TRIGGER test_revision_failure ON product_revisions');await admin.query('DROP FUNCTION test_revision_failure()');}
});
test('edit checks queued revocation only after advisory lock',async()=>{
 const id=await tenant();await publish(id);const row=await (await req(id,'products',input)).json() as any;await admin.query("INSERT INTO memberships VALUES($1,'queued-editor','editor')",[id]);const editor=await jwt('queued-editor'),c=await admin.connect();let pending:Promise<Response>|undefined;
 try{await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[id]);pending=patchProduct(id,row.id,{name:'Denied',expectedVersion:1},editor);let seen=false;for(let i=0;i<200;i++){if((await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND usename='suite_runtime' AND wait_event='advisory'")).rowCount){seen=true;break;}await new Promise(r=>setTimeout(r,10));}assert.ok(seen);await c.query("DELETE FROM memberships WHERE tenant_id=$1 AND subject='queued-editor'",[id]);await c.query('COMMIT');assert.equal((await pending).status,403);assert.equal((await admin.query('SELECT row_version FROM products WHERE tenant_id=$1',[id])).rows[0].row_version,1);}finally{await c.query('ROLLBACK');c.release();await pending;}
});

