import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {generateKeyPair,SignJWT} from 'jose';
import {Pool} from 'pg';
import {adminUrl,runtimeUrl} from './database.js';
import {createApp} from '../src/app.js';
const admin=new Pool({connectionString:adminUrl}),keys=await generateKeyPair('RS256');
let app:any,base:string;
before(async()=>{app=await createApp({publicKey:keys.publicKey,issuer:'membership-test',audience:'test',databaseUrl:runtimeUrl,poolMax:6});await app.listen(0,'127.0.0.1');base=await app.getUrl();});
after(async()=>{await app?.close();await admin.end();});
async function tenant(){const id=randomUUID();await admin.query("INSERT INTO tenants VALUES ($1,'Membership tests')",[id]);await admin.query("INSERT INTO memberships VALUES ($1,'owner','admin')",[id]);return id;}
async function token(subject='owner'){return new SignJWT({}).setProtectedHeader({alg:'RS256'}).setSubject(subject).setIssuer('membership-test').setAudience('test').setIssuedAt().setExpirationTime('10m').sign(keys.privateKey);}
async function request(id:string,method='GET',body?:unknown,subject='owner',path='memberships'){return fetch(`${base}/tenants/${id}/${path}`,{method,headers:{authorization:`Bearer ${await token(subject)}`,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});}
test('durable membership version rejects role ABA and removal/readd with unchanged role',async()=>{
 const id=await tenant(),subject='aba';
 const snapshot=async()=> (await (await request(id,'GET',undefined,'owner','memberships/administration?subject='+subject)).json()).targetMembershipVersion;
 assert.equal((await request(id,'PUT',{subject,role:'viewer'})).status,200);
 const initial=await snapshot();
 await request(id,'PUT',{subject,role:'editor'});await request(id,'PUT',{subject,role:'viewer'});
 assert.equal((await request(id,'PUT',{subject,role:'admin',expectedRole:'viewer',expectedMembershipVersion:initial})).status,409);
 const beforeRemoval=await snapshot();await request(id,'DELETE',{subject});await request(id,'PUT',{subject,role:'viewer'});
 assert.equal((await request(id,'DELETE',{subject,expectedRole:'viewer',expectedMembershipVersion:beforeRemoval})).status,409);
 assert.equal(initial,1);assert.equal(await snapshot(),5);
 for(const expectedMembershipVersion of [null,-1,1.5,'1',9007199254740992])assert.equal((await request(id,'PUT',{subject,role:'viewer',expectedMembershipVersion})).status,400);
});
test('browser optimistic expectedRole guards exact before-state without audit on conflict',async()=>{
 const id=await tenant(),subject=' <é/Subject> ';
 assert.equal((await request(id,'PUT',{subject,role:'viewer',expectedRole:null})).status,200);
 assert.equal((await request(id,'PUT',{subject,role:'editor',expectedRole:null})).status,409);
 assert.equal((await request(id,'PUT',{subject,role:'editor',expectedRole:'viewer'})).status,200);
 assert.equal((await request(id,'DELETE',{subject,expectedRole:'viewer'})).status,409);
 assert.equal((await request(id,'DELETE',{subject,expectedRole:'editor'})).status,200);
 assert.equal((await admin.query('SELECT * FROM membership_audit WHERE tenant_id=$1',[id])).rowCount,3);
 for(const expectedRole of ['',false,2,'root',{}])assert.equal((await request(id,'PUT',{subject,role:'viewer',expectedRole})).status,400);
});
test('bounded admin snapshot pages exact directory and chronological audit with strict tenant-bound cursors',async()=>{
 const id=await tenant();for(const subject of [' A/é ','z'])await request(id,'PUT',{subject,role:'viewer'});
 const get=(query='',actor='owner')=>request(id,'GET',undefined,actor,'memberships/administration'+query);
 let r=await get('?limit=1');assert.equal(r.status,200);let page=await r.json();assert.equal(page.role,'admin');assert.equal(page.items.length,1);assert.equal(page.history.length,1);assert.ok(page.nextCursor);assert.ok(page.nextHistoryCursor);
 const members=[...page.items],history=[...page.history];while(page.nextCursor){r=await get('?limit=1&cursor='+encodeURIComponent(page.nextCursor));page=await r.json();members.push(...page.items);}assert.equal(members.length,3);
 page=await(await get('?limit=1')).json();while(page.nextHistoryCursor){page=await(await get('?limit=1&historyCursor='+encodeURIComponent(page.nextHistoryCursor))).json();history.push(...page.history);}assert.equal(history.length,2);
 r=await get('?subject='+encodeURIComponent(' A/é '));assert.equal((await r.json()).targetRole,'viewer');
 for(const q of ['?limit=51','?limit=01','?cursor=bad','?unknown=x','?limit=1&limit=2'])assert.equal((await get(q)).status,400);
 for(const actor of ['z','outsider'])assert.equal((await get('',actor)).status,403);
});
test('admin upserts an external subject and records atomic before/after audit',async()=>{
 const id=await tenant(),subject='issuer|opaque/user?x=%';
 assert.equal((await request(id,'PUT',{subject,role:'editor'})).status,200);
 assert.equal((await request(id,'PUT',{subject,role:'viewer'})).status,200);
 assert.deepEqual((await admin.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[id,subject])).rows,[{role:'viewer'}]);
 const audit=await admin.query('SELECT actor,target_subject,action,before_role,after_role FROM membership_audit WHERE tenant_id=$1 ORDER BY created_at,id',[id]);
 assert.deepEqual(audit.rows,[{actor:'owner',target_subject:subject,action:'membership.upserted',before_role:null,after_role:'editor'},{actor:'owner',target_subject:subject,action:'membership.upserted',before_role:'editor',after_role:'viewer'}]);
});
test('malformed membership commands reject unknown fields and invalid subjects or roles',async()=>{
 const id=await tenant();
 for(const body of [null,[],{}, {subject:'x',role:'root'},{subject:'',role:'viewer'},{subject:' '.repeat(2),role:'viewer'},{subject:'x'.repeat(256),role:'viewer'},{subject:'x\u0000',role:'viewer'},{subject:7,role:'viewer'},{subject:'x',role:'viewer',tenant_id:id}]) assert.equal((await request(id,'PUT',body)).status,400,JSON.stringify(body));
});
test('admin removes membership, retaining its audit and denying an already-issued JWT',async()=>{
 const id=await tenant(),bearer=await token('revoked');
 assert.equal((await request(id,'PUT',{subject:'revoked',role:'editor'})).status,200);
 const access=()=>fetch(`${base}/tenants/${id}/legal-entities`,{headers:{authorization:`Bearer ${bearer}`}});
 assert.equal((await access()).status,200);
 assert.equal((await request(id,'DELETE',{subject:'revoked'})).status,200);
 assert.equal((await access()).status,403);
 assert.equal((await request(id,'DELETE',{subject:'missing'})).status,404);
 assert.equal((await request(id,'DELETE',{subject:'x',role:'admin'})).status,400);
 const audit=await admin.query("SELECT actor,target_subject,before_role,after_role FROM membership_audit WHERE tenant_id=$1 AND action='membership.removed'",[id]);
 assert.deepEqual(audit.rows,[{actor:'owner',target_subject:'revoked',before_role:'editor',after_role:null}]);
 assert.equal((await admin.query('SELECT * FROM memberships WHERE tenant_id=$1 AND subject=$2',[id,'revoked'])).rowCount,0);
});
test('last admin cannot be demoted or removed, including self commands',async()=>{
 const id=await tenant();
 for(const role of ['editor','viewer']) assert.equal((await request(id,'PUT',{subject:'owner',role})).status,409);
 assert.equal((await request(id,'DELETE',{subject:'owner'})).status,409);
 assert.equal((await request(id,'PUT',{subject:'owner',role:'admin'})).status,200);
 assert.deepEqual((await admin.query('SELECT role FROM memberships WHERE tenant_id=$1',[id])).rows,[{role:'admin'}]);
});
async function waiters(n:number){for(let i=0;i<250;i++){const r=await admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND usename='suite_runtime' AND wait_event='advisory'");if(r.rows[0].n===n)return;await new Promise(r=>setTimeout(r,10));}throw new Error(`Missing ${n} advisory waiters`);}
test('expectedRole is evaluated after waiting for the shared tenant lock',async()=>{
 const id=await tenant();await request(id,'PUT',{subject:'target',role:'viewer'});const blocker=await admin.connect();let first:Promise<Response>|undefined,second:Promise<Response>|undefined;
 try{await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[id]);first=request(id,'PUT',{subject:'target',role:'editor',expectedRole:'viewer'});await waiters(1);second=request(id,'DELETE',{subject:'target',expectedMembershipVersion:1});await waiters(2);await blocker.query('COMMIT');assert.equal((await first).status,200);assert.equal((await second).status,409);assert.equal((await admin.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[id,'target'])).rows[0].role,'editor');assert.equal((await admin.query('SELECT * FROM membership_audit WHERE tenant_id=$1',[id])).rowCount,2);}finally{await blocker.query('ROLLBACK');blocker.release();await Promise.allSettled([first,second].filter(Boolean) as Promise<Response>[]);}
});
test('queued ABA stale version conflicts after observed three advisory waiters',async()=>{
 const id=await tenant();await request(id,'PUT',{subject:'target',role:'viewer'});const blocker=await admin.connect();const pending:Promise<Response>[]=[];
 try{await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[id]);
  pending.push(request(id,'PUT',{subject:'target',role:'editor'}));await waiters(1);
  pending.push(request(id,'PUT',{subject:'target',role:'viewer'}));await waiters(2);
  pending.push(request(id,'DELETE',{subject:'target',expectedRole:'viewer',expectedMembershipVersion:1}));await waiters(3);
  await blocker.query('COMMIT');assert.deepEqual((await Promise.all(pending)).map(r=>r.status),[200,200,409]);
  assert.equal((await admin.query("SELECT version FROM membership_versions WHERE tenant_id=$1 AND subject='target'",[id])).rows[0].version,'3');
 }finally{await blocker.query('ROLLBACK');blocker.release();await Promise.allSettled(pending);}
});
test('self removal with another admin immediately denies the existing JWT',async()=>{
 const id=await tenant();await request(id,'PUT',{subject:'second',role:'admin'});assert.equal((await request(id,'DELETE',{subject:'owner',expectedRole:'admin'})).status,200);assert.equal((await request(id)).status,403);assert.equal((await request(id,'GET',undefined,'second')).status,200);
});
test('queued configuration and business commands recheck revoked privileges under the tenant lock',async()=>{
 for(const path of ['configuration','legal-entities']) {
  const id=await tenant();await request(id,'PUT',{subject:'second',role:'admin'});
  const blocker=await admin.connect();let revoke:Promise<Response>|undefined,command:Promise<Response>|undefined;
  try {
   await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[id]);
   revoke=request(id,'DELETE',{subject:'second'});await waiters(1);
   command=request(id,'POST',path==='configuration'?{expectedVersion:0,modules:[{id:'core',version:'1.0.0'}]}:{name:'stale privilege'},'second',path);await waiters(2);
   await blocker.query('COMMIT');assert.equal((await revoke).status,200);assert.equal((await command).status,403,path);
  }finally{await blocker.query('ROLLBACK');blocker.release();await Promise.allSettled([revoke,command].filter(Boolean) as Promise<Response>[]);}
  assert.equal((await admin.query('SELECT * FROM legal_entities WHERE tenant_id=$1',[id])).rowCount,0);
  assert.equal((await admin.query('SELECT * FROM configuration_releases WHERE tenant_id=$1',[id])).rowCount,0);
 }
});
test('admin lists the existing tenant membership directory',async()=>{
 const id=await tenant();const response=await request(id);assert.equal(response.status,200);assert.deepEqual(await response.json(),[{subject:'owner',role:'admin'}]);
});
test('editors viewers and nonmembers cannot read or mutate the admin directory',async()=>{
 const id=await tenant();
 for(const role of ['editor','viewer']) await request(id,'PUT',{subject:role,role});
 for(const subject of ['editor','viewer','outsider']) for(const method of ['GET','PUT','DELETE']) {
  assert.equal((await request(id,method,method==='GET'?undefined:method==='PUT'?{subject:'owner',role:'viewer'}:{subject:'owner'},subject)).status,403);
 }
 const foreign=await tenant();await request(foreign,'PUT',{subject:'foreign-admin',role:'admin'});
 assert.equal((await request(id,'GET',undefined,'foreign-admin')).status,403);
});
test('concurrent self-demotions or self-removals leave at least one admin',async()=>{
 for(const method of ['PUT','DELETE']) {
  const id=await tenant();await request(id,'PUT',{subject:'second',role:'admin'});
  const blocker=await admin.connect();let first:Promise<Response>|undefined,second:Promise<Response>|undefined;
  try {
   await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[id]);
   first=request(id,method,method==='PUT'?{subject:'owner',role:'viewer'}:{subject:'owner'});await waiters(1);
   second=request(id,method,method==='PUT'?{subject:'second',role:'viewer'}:{subject:'second'},'second');await waiters(2);
   await blocker.query('COMMIT');assert.deepEqual((await Promise.all([first,second])).map(r=>r.status),[200,409]);
   assert.equal((await admin.query("SELECT * FROM memberships WHERE tenant_id=$1 AND role='admin'",[id])).rowCount,1);
  }finally{await blocker.query('ROLLBACK');blocker.release();await Promise.allSettled([first,second].filter(Boolean) as Promise<Response>[]);}
 }
});
test('queued membership mutation by a revoked admin is forbidden after lock acquisition',async()=>{
 const id=await tenant();await request(id,'PUT',{subject:'second',role:'admin'});
 const blocker=await admin.connect();let first:Promise<Response>|undefined,second:Promise<Response>|undefined;
 try {
  await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[id]);
  first=request(id,'DELETE',{subject:'second'});await waiters(1);
  second=request(id,'PUT',{subject:'intruder',role:'admin'},'second');await waiters(2);
  await blocker.query('COMMIT');assert.equal((await first).status,200);assert.equal((await second).status,403);
  assert.equal((await admin.query("SELECT * FROM memberships WHERE tenant_id=$1 AND subject='intruder'",[id])).rowCount,0);
 }finally{await blocker.query('ROLLBACK');blocker.release();await Promise.allSettled([first,second].filter(Boolean) as Promise<Response>[]);}
});
test('membership audit rejection rolls back upsert and removal',async()=>{
 const id=await tenant();await request(id,'PUT',{subject:'kept',role:'viewer'});
 const before=(await admin.query('SELECT * FROM membership_audit WHERE tenant_id=$1',[id])).rowCount;
 const versions=(await admin.query('SELECT subject,version FROM membership_versions WHERE tenant_id=$1 ORDER BY subject',[id])).rows;
 await admin.query("CREATE FUNCTION test_membership_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit rejected'; END $$");
 await admin.query('CREATE TRIGGER test_membership_failure BEFORE INSERT ON membership_audit FOR EACH ROW EXECUTE FUNCTION test_membership_failure()');
 try {
  assert.equal((await request(id,'PUT',{subject:'absent',role:'admin'})).status,500);
  assert.equal((await request(id,'DELETE',{subject:'kept'})).status,500);
  assert.deepEqual((await admin.query('SELECT subject FROM memberships WHERE tenant_id=$1 ORDER BY subject',[id])).rows,[{subject:'kept'},{subject:'owner'}]);
  assert.equal((await admin.query('SELECT * FROM membership_audit WHERE tenant_id=$1',[id])).rowCount,before);
  assert.deepEqual((await admin.query('SELECT subject,version FROM membership_versions WHERE tenant_id=$1 ORDER BY subject',[id])).rows,versions);
 }finally{await admin.query('DROP TRIGGER test_membership_failure ON membership_audit');await admin.query('DROP FUNCTION test_membership_failure()');}
});
test('membership and audit RLS reject cross-tenant writes and audit remains append-only',async()=>{
 const id=await tenant(),foreign=await tenant();await request(id,'PUT',{subject:'new',role:'viewer'});
 const runtime=new Pool({connectionString:runtimeUrl,max:1});
 try {
  assert.equal((await runtime.query('SELECT * FROM membership_audit')).rowCount,0);
  assert.equal((await runtime.query('SELECT * FROM membership_versions')).rowCount,0);
  await assert.rejects(runtime.query('DELETE FROM membership_versions'),{code:'42501'});
  const v=await runtime.connect();try{await v.query('BEGIN');await v.query("SELECT set_config('app.tenant_id',$1,true)",[id]);await assert.rejects(v.query("INSERT INTO membership_versions VALUES($1,'foreign',1)",[foreign]),{code:'42501'});}finally{await v.query('ROLLBACK');v.release();}
  for(const sql of ['UPDATE membership_audit SET actor=actor','DELETE FROM membership_audit','UPDATE tenants SET name=name']) await assert.rejects(runtime.query(sql),{code:'42501'});
  for(const sql of ["INSERT INTO memberships VALUES ($1,'attack','admin')","UPDATE memberships SET tenant_id=$1","INSERT INTO membership_audit (tenant_id,id,actor,target_subject,action,after_role) VALUES ($1,gen_random_uuid(),'attack','x','membership.upserted','admin')"]) {
   const c=await runtime.connect();try {
    await c.query('BEGIN');await c.query("SELECT set_config('app.tenant_id',$1,true)",[id]);
    assert.ok((await c.query('SELECT * FROM membership_audit')).rows.every(r=>r.tenant_id===id));
    await assert.rejects(c.query(sql,[foreign]),{code:'42501'});
   }finally{await c.query('ROLLBACK');c.release();}
  }
 }finally{await runtime.end();}
});
test('startup rejects an unprotected membership audit table',async()=>{
 await admin.query('ALTER TABLE membership_audit NO FORCE ROW LEVEL SECURITY');
 try{await assert.rejects(createApp({publicKey:keys.publicKey,issuer:'membership-test',audience:'test',databaseUrl:runtimeUrl}),/FORCE RLS/);}
 finally{await admin.query('ALTER TABLE membership_audit FORCE ROW LEVEL SECURITY');}
});
