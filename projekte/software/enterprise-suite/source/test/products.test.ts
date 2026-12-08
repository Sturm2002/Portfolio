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


test('bounded literal products search filters before lookahead and binds cursor',async()=>{
 const id=await tenant();await publish(id);
 for(let i=0;i<3;i++)assert.equal((await req(id,'products',{product_number:'Search'+i,name:'Literal %_\\ Needle '+i,kind:'goods',base_unit:'EA'})).status,201);
 assert.equal((await req(id,'products',{product_number:'Unrelated',name:'Literal abc Needle',kind:'goods',base_unit:'EA'})).status,201);
 const query='products?q='+encodeURIComponent('%_\\')+'&kind=goods&limit=1';
 const ids:string[]=[];let cursor:string|null=null;do{const r=await req(id,query+(cursor?'&cursor='+cursor:''));assert.equal(r.status,200);const p=await r.json() as any;assert.equal(p.items.length,1);ids.push(p.items[0].id);if(!cursor){assert.equal((await req(id,query.replace(encodeURIComponent('%_\\'),'other')+'&cursor='+p.nextCursor)).status,400);}cursor=p.nextCursor;}while(cursor);
 assert.equal(new Set(ids).size,3);assert.deepEqual(ids,[...ids].sort());
 assert.equal((await(await req(id,'products?q=sEaRcH0')).json() as any).items[0].product_number,'Search0');
 for(const path of ['products/not-uuid','products/'+ids[0]+'?q=x'])assert.equal((await req(id,path)).status,400);assert.equal((await req(id,'products/'+randomUUID())).status,404);const detail=await req(id,'products/'+ids[0]);assert.equal(detail.status,200);assert.equal((await detail.json() as any).id,ids[0]);
 assert.equal((await req(randomUUID(),'products?q=Search')).status,403);
 await admin.query("INSERT INTO memberships VALUES($1,'search-viewer','viewer')",[id]);const viewer=await jwt('search-viewer');assert.equal((await req(id,'products?q=Search',undefined,viewer)).status,200);
 await admin.query("DELETE FROM memberships WHERE tenant_id=$1 AND subject='search-viewer'",[id]);assert.equal((await req(id,'products?q=Search',undefined,viewer)).status,403);
 await publish(id,1,false);assert.equal((await req(id,'products?q=Search')).status,200);
 for(const q of ['q=','q=a&q=b','q='+ 'x'.repeat(101),'q=%00','unknown=x','kind=other','limit=1&limit=2'])assert.equal((await req(id,'products?'+q)).status,400,q);
});

test('service units are explicit immutable catalog entries, not arbitrary text',async()=>{
 const units=await import('../src/product-units.js');
 assert.deepEqual(units.baseUnits,[{code:'EA',label:'Stück'},{code:'HUR',label:'Stunde'},{code:'DAY',label:'Tag'}]);
 assert.ok(Object.isFrozen(units.baseUnits));for(const u of units.baseUnits)assert.ok(Object.isFrozen(u));
 const id=await tenant();await publish(id);
 for(const base_unit of ['EA','HUR','DAY']){const r=await req(id,'products',{...input,product_number:base_unit,kind:'service',base_unit});assert.equal(r.status,201);assert.equal((await r.json() as any).base_unit,base_unit);}
 for(const [kind,base_unit] of [['goods','HUR'],['goods','DAY'],['service','KG'],['service','hour'],['goods','ea']])assert.equal((await req(id,'products',{...input,kind,base_unit})).status,400);
});
test('startup rejects an unprotected business product tenant table',async()=>{
 await admin.query('ALTER TABLE products NO FORCE ROW LEVEL SECURITY');let unsafe:any;
 try{await assert.rejects(async()=>{unsafe=await createApp({publicKey:keys.publicKey,issuer:'products',audience:'test',databaseUrl:runtimeUrl});},/FORCE RLS/);}finally{await unsafe?.close();await admin.query('ALTER TABLE products FORCE ROW LEVEL SECURITY');}
});
test('queued revocation is checked after tenant advisory lock before product authorization',async()=>{
 const id=await tenant();await publish(id);await admin.query("INSERT INTO memberships VALUES($1,'revoked-editor','editor')",[id]);const editor=await jwt('revoked-editor'),blocker=await admin.connect();let pending:Promise<Response>|undefined;
 try{await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[id]);pending=req(id,'products',input,editor);let observed=false;for(let i=0;i<200;i++){const r=await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND usename='suite_runtime' AND wait_event='advisory'");if(r.rowCount){observed=true;break;}await new Promise(r=>setTimeout(r,10));}assert.ok(observed);await blocker.query("DELETE FROM memberships WHERE tenant_id=$1 AND subject='revoked-editor'",[id]);await blocker.query('COMMIT');assert.equal((await pending).status,403);assert.equal((await admin.query('SELECT * FROM products WHERE tenant_id=$1',[id])).rowCount,0);}finally{await blocker.query('ROLLBACK');blocker.release();await pending;}
});
test('membership auth, legacy-off, disabled retained read and version snapshots',async()=>{
 const id=await tenant(),foreign=await tenant();assert.equal((await req(id,'products',input)).status,403);assert.deepEqual(await (await req(id)).json(),{items:[],nextCursor:null});
 assert.equal((await req(id,'products',undefined,'')).status,401);assert.equal((await req(foreign,'products',undefined,await jwt('stranger'))).status,403);
 await publish(id);await admin.query("INSERT INTO memberships VALUES($1,'viewer','viewer'),($1,'editor','editor')",[id]);assert.equal((await req(id,'products',input,await jwt('viewer'))).status,403);assert.equal((await req(id,'products',input,await jwt('editor'))).status,201);
 await publish(id,1,false);assert.equal((await req(id,'products',{...input,product_number:'disabled'})).status,403);const page=await (await req(id,'products',undefined,await jwt('viewer'))).json() as any;assert.equal(page.items.length,1);assert.equal(page.items[0].configuration_version,1);
 assert.equal((await admin.query('SELECT modules FROM configuration_releases WHERE tenant_id=$1 AND version=1',[id])).rows[0].modules.length,2);
});
test('concurrent duplicate gives one 201 one 409, separate tenants keep independent numbers',async()=>{
 const id=await tenant(),other=await tenant();await publish(id);await publish(other);assert.deepEqual((await Promise.all([req(id,'products',input),req(id,'products',input)])).map(r=>r.status).sort(),[201,409]);assert.equal((await req(other,'products',input)).status,201);
 assert.equal((await admin.query('SELECT * FROM product_audit WHERE tenant_id=$1',[id])).rowCount,1);
});
test('list uses stable UUID cursor with tenant-only lookahead and maximum 50',async()=>{
 const id=await tenant();await publish(id);for(let i=0;i<3;i++)assert.equal((await req(id,'products',{...input,product_number:'P'+i})).status,201);
 const first=await (await req(id,'products?limit=2')).json() as any;assert.equal(first.items.length,2);assert.ok(first.nextCursor);const next=await (await req(id,'products?limit=2&cursor='+first.nextCursor)).json() as any;assert.equal(next.items.length,1);assert.equal(next.nextCursor,null);assert.deepEqual([...first.items,...next.items].map(r=>r.id),[...first.items,...next.items].map(r=>r.id).sort());
 for(const query of ['limit=51','limit=0','cursor=bad','foo=1'])assert.equal((await req(id,'products?'+query)).status,400);
});
test('audit failure rolls back product atomically',async()=>{
 const id=await tenant();await publish(id);await admin.query("CREATE FUNCTION test_product_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit rejected'; END $$");await admin.query('CREATE TRIGGER test_product_failure BEFORE INSERT ON product_audit FOR EACH ROW EXECUTE FUNCTION test_product_failure()');
 try{const response=await req(id,'products',input);assert.equal(response.status,500);assert.doesNotMatch(await response.text(),/audit rejected|INSERT|constraint/);assert.equal((await admin.query('SELECT * FROM products WHERE tenant_id=$1',[id])).rowCount,0);}finally{await admin.query('DROP TRIGGER test_product_failure ON product_audit');await admin.query('DROP FUNCTION test_product_failure()');}
});
test('strict product body preserves identifier case without trimming and disallows financial fields',async()=>{
 const id=await tenant();await publish(id);
 for(const b of [null,[],{...input,price:1},{...input,configuration_version:1},...[' x','x ','','_x','ä','a/b','x'.repeat(41),'a\n'].map(product_number=>({...input,product_number})),...['',' ','x'.repeat(201),'bad\n'].map(name=>({...input,name})),{...input,kind:'other'},{...input,base_unit:null}])assert.equal((await req(id,'products',b)).status,400,JSON.stringify(b));
 for(const product_number of ['Ab','ab'])assert.equal((await req(id,'products',{...input,product_number})).status,201);
});
test('SQL requires enabled core release, valid kind/unit and matching resource audit, runtime append-only RLS',async()=>{
 const id=await tenant(),other=await tenant();await publish(id);await publish(other);await publish(id,1,false);
 const sql='INSERT INTO products(tenant_id,id,product_number,name,kind,base_unit,configuration_version) VALUES($1,$2,$3,$4,$5,$6,$7)';
 for(const [number,name,kind,unit,version] of [['n','Name','goods','EA',2],[' bad','Name','goods','EA',1],['n',' ','goods','EA',1],['n','Name','goods','HUR',1],['n','Name','service','KG',1],['n','Name','other','EA',1]])await assert.rejects(admin.query(sql,[id,randomUUID(),number,name,kind,unit,version]),{code:'23514'});
 const malformed=randomUUID();await admin.query("INSERT INTO tenants VALUES($1,'No core')",[malformed]);await admin.query(`INSERT INTO configuration_releases(tenant_id,version,modules,actor) VALUES($1,1,'[{"id":"products","version":"1.0.0"}]','sql')`,[malformed]);await assert.rejects(admin.query(sql,[malformed,randomUUID(),'n','Name','goods','EA',1]),{code:'23514'});
 const direct=randomUUID();await admin.query(sql,[other,direct,'direct','Name','service','DAY',1]);await publish(other,1);await assert.rejects(admin.query("INSERT INTO product_audit(tenant_id,id,actor,action,resource_id,configuration_version) VALUES($1,gen_random_uuid(),'actor','product.created',$2,2)",[other,direct]),{code:'23503'});
 const runtime=new Pool({connectionString:runtimeUrl}),c=await runtime.connect();try{for(const table of ['products','product_audit']){assert.equal((await c.query('SELECT * FROM '+table)).rowCount,0);for(const command of ['UPDATE '+table+' SET tenant_id=tenant_id','DELETE FROM '+table])await assert.rejects(c.query(command),{code:'42501'});}await c.query('BEGIN');await c.query("SELECT set_config('app.tenant_id',$1,true)",[id]);assert.equal((await c.query('SELECT * FROM products')).rowCount,0);await assert.rejects(c.query(sql,[other,randomUUID(),'foreign','Name','goods','EA',1]));await c.query('ROLLBACK');}finally{c.release();await runtime.end();}
});
test('published goods preserves exact number, typed unit and atomic creation provenance',async()=>{
 const id=await tenant();await publish(id);const response=await req(id,'products',input);assert.equal(response.status,201);const row=await response.json() as any;
 assert.equal(row.product_number,input.product_number);assert.equal(row.name,'Product One');assert.equal(row.kind,'goods');assert.equal(row.base_unit,'EA');assert.equal(row.configuration_version,1);
 assert.deepEqual(await (await req(id)).json(),{items:[{...row,status:'ACTIVE',status_version:0}],nextCursor:null});
 assert.deepEqual((await admin.query('SELECT actor,action,resource_id,configuration_version FROM product_audit WHERE tenant_id=$1',[id])).rows,[{actor:'product-admin',action:'product.created',resource_id:row.id,configuration_version:1}]);
});
