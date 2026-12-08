import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {generateKeyPair,SignJWT} from 'jose';
import {Pool} from 'pg';
import {adminUrl,runtimeUrl} from './database.js';
import {createApp} from '../src/app.js';
import {catalog} from '../src/capabilities.js';
test('published capability catalog is deeply immutable',()=>{assert.ok(Object.isFrozen(catalog));for(const c of catalog){assert.ok(Object.isFrozen(c));assert.ok(Object.isFrozen(c.dependencies));for(const d of c.dependencies)assert.ok(Object.isFrozen(d));}});
const admin=new Pool({connectionString:adminUrl}),keys=await generateKeyPair('RS256');
let app:any,base:string,token:string;
const modules=[{id:'core',version:'1.0.0'},{id:'business_partners',version:'1.0.0'}];
before(async()=>{app=await createApp({publicKey:keys.publicKey,issuer:'partners',audience:'test',databaseUrl:runtimeUrl,poolMax:4});await app.listen(0,'127.0.0.1');base=await app.getUrl();token=await jwt('partner-admin');});
after(async()=>{await app?.close();await admin.end();});
async function jwt(subject:string){return new SignJWT({}).setProtectedHeader({alg:'RS256'}).setSubject(subject).setIssuer('partners').setAudience('test').setIssuedAt().setExpirationTime('10m').sign(keys.privateKey);}
async function tenant(){const id=randomUUID();await admin.query("INSERT INTO tenants VALUES ($1,'Partners')",[id]);await admin.query("INSERT INTO memberships VALUES ($1,'partner-admin','admin')",[id]);return id;}
async function req(id:string,path='business-partners',body?:unknown,bearer=token){return fetch(`${base}/tenants/${id}/${path}`,{method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+bearer,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});}
async function publish(id:string,version=0,enabled=true){const r=await req(id,'configuration',{expectedVersion:version,modules:enabled?modules:modules.slice(0,1)});assert.equal(r.status,201);return r.json();}
const input={partner_number:'aB-01.X',display_name:'  Partner One  ',roles:['supplier','customer']};
async function patchPartner(id:string,partner:string,body:unknown,bearer=token){return fetch(`${base}/tenants/${id}/business-partners/${partner}`,{method:'PATCH',headers:{authorization:'Bearer '+bearer,'content-type':'application/json'},body:JSON.stringify(body)});}
test('editing increments optimistic version and records immutable before/after under effective release',async()=>{
 const id=await tenant();await publish(id);const row=await (await req(id,'business-partners',input)).json() as any;await publish(id,1);
 const response=await patchPartner(id,row.id,{display_name:'Changed',roles:['supplier'],expectedVersion:1});assert.equal(response.status,200);const edited=await response.json() as any;assert.equal(edited.row_version,2);assert.equal(edited.configuration_version,1);assert.equal(edited.partner_number,input.partner_number);
 assert.deepEqual(await (await req(id,'business-partners/'+row.id)).json(),edited);
 const history=await (await req(id,'business-partners/'+row.id+'/history')).json() as any;assert.equal(history.items.length,1);assert.equal(history.nextVersion,null);assert.equal(history.items[0].before_name,'Partner One');assert.equal(history.items[0].after_name,'Changed');assert.deepEqual(history.items[0].before_roles,['customer','supplier']);assert.deepEqual(history.items[0].after_roles,['supplier']);assert.equal(history.items[0].actor,'partner-admin');assert.equal(history.items[0].configuration_version,2);assert.equal(history.items[0].version,2);
 assert.equal((await admin.query('SELECT configuration_version FROM partner_audit WHERE tenant_id=$1',[id])).rows[0].configuration_version,1);
});
test('SQL creation requires exact baseline version one',async()=>{
 const id=await tenant();await publish(id);await assert.rejects(admin.query("INSERT INTO business_partners(tenant_id,id,partner_number,display_name,roles,configuration_version,row_version) VALUES($1,gen_random_uuid(),'badbaseline','Name',ARRAY['customer'],1,2)",[id]),{code:'23514'});
});
test('edit stale/concurrent, no-op and strict schema preserve version/history',async()=>{
 const id=await tenant();await publish(id);const row=await (await req(id,'business-partners',input)).json() as any;const b={display_name:'Changed',roles:['supplier'],expectedVersion:1};
 for(const invalid of [null,[],{...b,partner_number:'new'},{...b,id:randomUUID()},{...b,configuration_version:9},{...b,unknown:1},...[undefined,0,-1,1.5,'1',2147483647].map(expectedVersion=>({...b,expectedVersion})),...['',' ','x'.repeat(201),'bad\n'].map(display_name=>({...b,display_name})),...[[],['customer','customer'],['other']].map(roles=>({...b,roles}))])assert.equal((await patchPartner(id,row.id,invalid)).status,400,JSON.stringify(invalid));
 assert.equal((await patchPartner(id,row.id,{...b,display_name:'Partner One',roles:['supplier','customer']})).status,400);
 assert.deepEqual((await Promise.all([patchPartner(id,row.id,b),patchPartner(id,row.id,b)])).map(r=>r.status).sort(),[200,409]);
 assert.equal((await patchPartner(id,row.id,b)).status,409);assert.equal((await patchPartner(id,row.id,{...b,expectedVersion:2,display_name:'Third'})).status,200);
 const first=await (await req(id,'business-partners/'+row.id+'/history?limit=1')).json() as any;assert.equal(first.items[0].before_name,'Partner One');assert.equal(first.nextVersion,2);
 const second=await (await req(id,'business-partners/'+row.id+'/history?afterVersion=2&limit=1')).json() as any;assert.equal(second.items[0].before_name,'Changed');assert.equal(second.items[0].after_name,'Third');assert.equal(second.nextVersion,null);
 for(const q of ['limit=51','limit=0','limit=-1','afterVersion=0','afterVersion=2147483648','x=1','limit=1&limit=2'])assert.equal((await req(id,'business-partners/'+row.id+'/history?'+q)).status,400);
});
test('edit authorization, retained reads, missing resources and revision RLS/grants',async()=>{
 const id=await tenant(),foreign=await tenant();await publish(id);const row=await (await req(id,'business-partners',input)).json() as any,b={display_name:'Changed',roles:['customer'],expectedVersion:1};
 await admin.query("INSERT INTO memberships VALUES($1,'edit-viewer','viewer')",[id]);assert.equal((await patchPartner(id,row.id,b,await jwt('edit-viewer'))).status,403);assert.equal((await patchPartner(foreign,row.id,b,await jwt('stranger'))).status,403);assert.equal((await patchPartner(id,randomUUID(),b)).status,404);assert.equal((await patchPartner(id,'bad',b)).status,400);
 assert.equal((await patchPartner(id,row.id,b)).status,200);await publish(id,1,false);assert.equal((await patchPartner(id,row.id,{...b,expectedVersion:2})).status,403);assert.equal((await req(id,'business-partners/'+row.id)).status,200);assert.equal((await req(id,'business-partners/'+row.id+'/history',undefined,await jwt('edit-viewer'))).status,200);
 const runtime=new Pool({connectionString:runtimeUrl});const c=await runtime.connect();try{assert.equal((await c.query('SELECT * FROM partner_revisions')).rowCount,0);await c.query('BEGIN');await c.query("SELECT set_config('app.tenant_id',$1,true)",[foreign]);assert.equal((await c.query('SELECT * FROM partner_revisions')).rowCount,0);await c.query('ROLLBACK');for(const sql of ['UPDATE partner_revisions SET actor=actor','DELETE FROM partner_revisions','UPDATE business_partners SET partner_number=partner_number','UPDATE business_partners SET configuration_version=configuration_version'])await assert.rejects(c.query(sql),{code:'42501'});await c.query('BEGIN');await c.query("SELECT set_config('app.tenant_id',$1,true)",[id]);await assert.rejects(c.query('UPDATE business_partners SET row_version=row_version+1 WHERE tenant_id=$1',[id]),{code:'23514'});await c.query('ROLLBACK');}finally{c.release();await runtime.end();}
});
test('revision audit failure rolls back update and version',async()=>{
 const id=await tenant();await publish(id);const row=await (await req(id,'business-partners',input)).json() as any;
 await admin.query("CREATE FUNCTION test_revision_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'revision rejected'; END $$");await admin.query('CREATE TRIGGER test_revision_failure BEFORE INSERT ON partner_revisions FOR EACH ROW EXECUTE FUNCTION test_revision_failure()');
 try{assert.equal((await patchPartner(id,row.id,{display_name:'Changed',roles:['customer'],expectedVersion:1})).status,500);assert.deepEqual(await (await req(id,'business-partners/'+row.id)).json(),row);assert.equal((await admin.query('SELECT * FROM partner_revisions WHERE tenant_id=$1',[id])).rowCount,0);}finally{await admin.query('DROP TRIGGER test_revision_failure ON partner_revisions');await admin.query('DROP FUNCTION test_revision_failure()');}
});
test('edit checks queued revocation only after advisory lock',async()=>{
 const id=await tenant();await publish(id);const row=await (await req(id,'business-partners',input)).json() as any;await admin.query("INSERT INTO memberships VALUES($1,'queued-editor','editor')",[id]);const editor=await jwt('queued-editor'),c=await admin.connect();let pending:Promise<Response>|undefined;
 try{await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[id]);pending=patchPartner(id,row.id,{display_name:'Denied',roles:['customer'],expectedVersion:1},editor);let seen=false;for(let i=0;i<200;i++){if((await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND usename='suite_runtime' AND wait_event='advisory'")).rowCount){seen=true;break;}await new Promise(r=>setTimeout(r,10));}assert.ok(seen);await c.query("DELETE FROM memberships WHERE tenant_id=$1 AND subject='queued-editor'",[id]);await c.query('COMMIT');assert.equal((await pending).status,403);assert.equal((await admin.query('SELECT row_version FROM business_partners WHERE tenant_id=$1',[id])).rows[0].row_version,1);}finally{await c.query('ROLLBACK');c.release();await pending;}
});

test('bounded literal business-partners search filters before lookahead and binds cursor',async()=>{
 const id=await tenant();await publish(id);
 for(let i=0;i<3;i++)assert.equal((await req(id,'business-partners',{partner_number:'Search'+i,display_name:'Literal %_\\ Needle '+i,roles:['supplier']})).status,201);
 assert.equal((await req(id,'business-partners',{partner_number:'Unrelated',display_name:'Literal abc Needle',roles:['supplier']})).status,201);
 const query='business-partners?q='+encodeURIComponent('%_\\')+'&role=supplier&limit=1';
 const ids:string[]=[];let cursor:string|null=null;do{const r=await req(id,query+(cursor?'&cursor='+cursor:''));assert.equal(r.status,200);const p=await r.json() as any;assert.equal(p.items.length,1);ids.push(p.items[0].id);if(!cursor){assert.equal((await req(id,query.replace(encodeURIComponent('%_\\'),'other')+'&cursor='+p.nextCursor)).status,400);}cursor=p.nextCursor;}while(cursor);
 assert.equal(new Set(ids).size,3);assert.deepEqual(ids,[...ids].sort());
 assert.equal((await(await req(id,'business-partners?q=sEaRcH0')).json() as any).items[0].partner_number,'Search0');
 const selected=await(await req(id,'business-partners/'+ids[0])).json() as any;assert.equal((await patchPartner(id,selected.id,{expectedVersion:1,display_name:selected.display_name,roles:['customer']})).status,200);assert.equal((await(await req(id,'business-partners?q=Search&role=supplier')).json() as any).items.length,2);assert.equal((await(await req(id,'business-partners?q=Search&role=customer')).json() as any).items.length,1);
 assert.equal((await req(randomUUID(),'business-partners?q=Search')).status,403);
 await admin.query("INSERT INTO memberships VALUES($1,'search-viewer','viewer')",[id]);const viewer=await jwt('search-viewer');assert.equal((await req(id,'business-partners?q=Search',undefined,viewer)).status,200);
 await admin.query("DELETE FROM memberships WHERE tenant_id=$1 AND subject='search-viewer'",[id]);assert.equal((await req(id,'business-partners?q=Search',undefined,viewer)).status,403);
 await publish(id,1,false);assert.equal((await req(id,'business-partners?q=Search')).status,200);
 for(const q of ['q=','q=a&q=b','q='+ 'x'.repeat(101),'q=%00','unknown=x','role=other','limit=1&limit=2'])assert.equal((await req(id,'business-partners?'+q)).status,400,q);
});

test('startup rejects an unprotected business partner tenant table',async()=>{
 await admin.query('ALTER TABLE business_partners NO FORCE ROW LEVEL SECURITY');let unsafe:any;
 try{await assert.rejects(async()=>{unsafe=await createApp({publicKey:keys.publicKey,issuer:'partners',audience:'test',databaseUrl:runtimeUrl});},/FORCE RLS/);}finally{await unsafe?.close();await admin.query('ALTER TABLE business_partners FORCE ROW LEVEL SECURITY');}
});
test('queued revocation is checked after tenant advisory lock before partner authorization',async()=>{
 const id=await tenant();await publish(id);await admin.query("INSERT INTO memberships VALUES($1,'revoked-editor','editor')",[id]);const editor=await jwt('revoked-editor'),blocker=await admin.connect();let pending:Promise<Response>|undefined;
 try{await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[id]);pending=req(id,'business-partners',input,editor);let observed=false;for(let i=0;i<200;i++){const r=await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND usename='suite_runtime' AND wait_event='advisory'");if(r.rowCount){observed=true;break;}await new Promise(r=>setTimeout(r,10));}assert.ok(observed);await blocker.query("DELETE FROM memberships WHERE tenant_id=$1 AND subject='revoked-editor'",[id]);await blocker.query('COMMIT');assert.equal((await pending).status,403);assert.equal((await admin.query('SELECT * FROM business_partners WHERE tenant_id=$1',[id])).rowCount,0);}finally{await blocker.query('ROLLBACK');blocker.release();await pending;}
});
test('validation is strict; exact identifiers are neither trimmed nor normalized',async()=>{
 const id=await tenant();await publish(id);
 for(const body of [null,[],{...input,id:randomUUID()},{...input,extra:1},...[' x','x ','','_x','ä','a/b','x'.repeat(41),'a\n'].map(partner_number=>({...input,partner_number})),...[[],['customer','customer'],['other'],'customer',null].map(roles=>({...input,roles})),...['','  ','x'.repeat(201),'a\n'].map(display_name=>({...input,display_name}))])assert.equal((await req(id,'business-partners',body)).status,400,JSON.stringify(body));
 for(const partner_number of ['Ab','ab'])assert.equal((await req(id,'business-partners',{...input,partner_number})).status,201);
});
test('membership auth, legacy-off, disabled retained read and version snapshots',async()=>{
 const id=await tenant(),foreign=await tenant();assert.equal((await req(id,'business-partners',input)).status,403);assert.deepEqual(await (await req(id)).json(),{items:[],nextCursor:null});
 assert.equal((await req(id,'business-partners',undefined,'')).status,401);assert.equal((await req(foreign,'business-partners',undefined,await jwt('stranger'))).status,403);
 await publish(id);await admin.query("INSERT INTO memberships VALUES($1,'viewer','viewer'),($1,'editor','editor')",[id]);assert.equal((await req(id,'business-partners',input,await jwt('viewer'))).status,403);assert.equal((await req(id,'business-partners',input,await jwt('editor'))).status,201);
 await publish(id,1,false);assert.equal((await req(id,'business-partners',{...input,partner_number:'disabled'})).status,403);const page=await (await req(id,'business-partners',undefined,await jwt('viewer'))).json() as any;assert.equal(page.items.length,1);assert.equal(page.items[0].configuration_version,1);
 assert.equal((await admin.query('SELECT modules FROM configuration_releases WHERE tenant_id=$1 AND version=1',[id])).rows[0].modules.length,2);
});
test('concurrent duplicate gives one 201 one 409, separate tenants keep independent numbers',async()=>{
 const id=await tenant(),other=await tenant();await publish(id);await publish(other);assert.deepEqual((await Promise.all([req(id,'business-partners',input),req(id,'business-partners',input)])).map(r=>r.status).sort(),[201,409]);assert.equal((await req(other,'business-partners',input)).status,201);
 assert.equal((await admin.query('SELECT * FROM partner_audit WHERE tenant_id=$1',[id])).rowCount,1);
});
test('list uses stable UUID cursor with tenant-only lookahead and maximum 50',async()=>{
 const id=await tenant();await publish(id);for(let i=0;i<3;i++)assert.equal((await req(id,'business-partners',{...input,partner_number:'P'+i})).status,201);
 const first=await (await req(id,'business-partners?limit=2')).json() as any;assert.equal(first.items.length,2);assert.ok(first.nextCursor);const next=await (await req(id,'business-partners?limit=2&cursor='+first.nextCursor)).json() as any;assert.equal(next.items.length,1);assert.equal(next.nextCursor,null);assert.deepEqual([...first.items,...next.items].map(r=>r.id),[...first.items,...next.items].map(r=>r.id).sort());
 for(const query of ['limit=51','limit=0','cursor=bad','foo=1'])assert.equal((await req(id,'business-partners?'+query)).status,400);
});
test('SQL shape, release FK, matching audit, FORCE RLS and runtime append-only permissions',async()=>{
 const id=await tenant(),other=await tenant();await publish(other);const sql='INSERT INTO business_partners(tenant_id,id,partner_number,display_name,roles,configuration_version) VALUES($1,gen_random_uuid(),$2,$3,$4,$5)';
 await assert.rejects(admin.query(sql,[id,'test','Name',['customer'],1]));await publish(id);await publish(id,1,false);
 await assert.rejects(admin.query(sql,[id,'off','Name',['customer'],2]),{code:'23514'});
 for(const [number,name,roles] of [[' bad','Name',['customer']],['ok',' ',['customer']],['ok','Name',['supplier','customer']],['ok','Name',[]]])await assert.rejects(admin.query(sql,[id,number,name,roles,1]),{code:'23514'});
 const row=await (await req(other,'business-partners',input)).json() as any;
 const direct=randomUUID();await admin.query('INSERT INTO business_partners(tenant_id,id,partner_number,display_name,roles,configuration_version) VALUES($1,$2,\'direct\',\'Name\',ARRAY[\'customer\'],1)',[other,direct]);
 await assert.rejects(admin.query("INSERT INTO partner_audit VALUES($1,gen_random_uuid(),'actor','business_partner.created',$2,2)",[other,direct]),{code:'23503'});
 const runtime=new Pool({connectionString:runtimeUrl});const c=await runtime.connect();try{for(const table of ['business_partners','partner_audit']){assert.equal((await c.query('SELECT * FROM '+table)).rowCount,0);for(const command of ['UPDATE '+table+' SET tenant_id=tenant_id','DELETE FROM '+table])await assert.rejects(c.query(command),{code:'42501'});}await c.query('BEGIN');await c.query("SELECT set_config('app.tenant_id',$1,true)",[id]);assert.equal((await c.query('SELECT * FROM business_partners')).rowCount,0);await assert.rejects(c.query(sql,[other,'foreign','Name',['customer'],1]),{code:'23514'});await c.query('ROLLBACK');}finally{c.release();await runtime.end();}
});
test('audit failure rolls back partner atomically',async()=>{
 const id=await tenant();await publish(id);await admin.query("CREATE FUNCTION test_partner_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit rejected'; END $$");await admin.query('CREATE TRIGGER test_partner_failure BEFORE INSERT ON partner_audit FOR EACH ROW EXECUTE FUNCTION test_partner_failure()');
 try{const response=await req(id,'business-partners',input);assert.equal(response.status,500);assert.doesNotMatch(await response.text(),/audit rejected|INSERT|constraint/);assert.equal((await admin.query('SELECT * FROM business_partners WHERE tenant_id=$1',[id])).rowCount,0);}finally{await admin.query('DROP TRIGGER test_partner_failure ON partner_audit');await admin.query('DROP FUNCTION test_partner_failure()');}
});
test('published dual-role partner preserves identifier and audit release with bounded list',async()=>{
 const id=await tenant();await publish(id);const response=await req(id,'business-partners',input);assert.equal(response.status,201);const row=await response.json() as any;
 assert.equal(row.partner_number,input.partner_number);assert.equal(row.display_name,'Partner One');assert.deepEqual(row.roles,['customer','supplier']);assert.equal(row.configuration_version,1);assert.match(row.id,/^[0-9a-f-]{36}$/);
 const page=await (await req(id)).json();assert.deepEqual(page,{items:[row],nextCursor:null});
 const audit=(await admin.query('SELECT actor,action,resource_id,configuration_version FROM partner_audit WHERE tenant_id=$1',[id])).rows;assert.deepEqual(audit,[{actor:'partner-admin',action:'business_partner.created',resource_id:row.id,configuration_version:1}]);
});
