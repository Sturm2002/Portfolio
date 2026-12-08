
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {generateKeyPair,SignJWT} from 'jose';
import {adminUrl,runtimeUrl} from './database.js';
import {createApp} from '../src/app.js';
const admin=new Pool({connectionString:adminUrl});
after(()=>admin.end());
const issuer='provision-test';
function cli(requestId:string,name='  Example ÄG  ',subject='Opaque|Owner/?%',extraEnv:Record<string,string>={},args?:string[]) {
 return new Promise<{code:number|null,out:string,err:string}>(resolve=>{
  const child=spawn(process.execPath,['dist/scripts/provision-tenant.js',...(args??['--request-id',requestId,'--name',name,'--admin-subject',subject])],{env:{...process.env,ADMIN_DATABASE_URL:adminUrl,ADMIN_DATABASE_URL_FILE:'',JWT_ISSUER:issuer,...extraEnv},stdio:['ignore','pipe','pipe']});
  let out='',err='';child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);child.on('exit',code=>resolve({code,out,err}));
 });
}
test('runtime cannot provision tenants or access global operator registry/audit',async()=>{
 const runtime=new Pool({connectionString:runtimeUrl});
 try {
  await assert.rejects(runtime.query("INSERT INTO tenants VALUES (gen_random_uuid(),'Forbidden')"),{code:'42501'});
  for(const table of ['operator_provision_requests','operator_provision_audit']) for(const command of [`SELECT * FROM ${table}`,`DELETE FROM ${table}`,`UPDATE ${table} SET tenant_id=tenant_id`,`INSERT INTO ${table} DEFAULT VALUES`]) await assert.rejects(runtime.query(command),{code:'42501'});
  const r=await cli(randomUUID(),'Runtime forbidden','owner',{ADMIN_DATABASE_URL:runtimeUrl});assert.equal(r.code,1);assert.deepEqual(JSON.parse(r.err),{error:'provision_failed'});
 }finally{await runtime.end();}
});
test('operator audit rejection leaves no tenant membership registry or either audit and permits safe retry',async()=>{
 const id=randomUUID(),name=`Global rollback ${id}`,subject=`rollback-${id}`;
 const before=(await admin.query('SELECT count(*)::int n FROM memberships')).rows[0].n;
 await admin.query("CREATE FUNCTION test_operator_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'sensitive global failure'; END $$");
 await admin.query('CREATE TRIGGER test_operator_failure BEFORE INSERT ON operator_provision_audit FOR EACH ROW EXECUTE FUNCTION test_operator_failure()');
 try {
  const r=await cli(id,name,subject);assert.equal(r.code,1);assert.deepEqual(JSON.parse(r.err),{error:'provision_failed'});
  assert.equal((await admin.query('SELECT * FROM tenants WHERE name=$1',[name])).rowCount,0);
  assert.equal((await admin.query('SELECT count(*)::int n FROM memberships')).rows[0].n,before);
  assert.equal((await admin.query('SELECT * FROM membership_audit WHERE target_subject=$1',[subject])).rowCount,0);
  for(const table of ['operator_provision_requests','operator_provision_audit'])assert.equal((await admin.query(`SELECT * FROM ${table} WHERE request_id=$1`,[id])).rowCount,0);
 }finally{await admin.query('DROP TRIGGER test_operator_failure ON operator_provision_audit');await admin.query('DROP FUNCTION test_operator_failure()');}
 assert.equal((await cli(id,name,subject)).code,0);
});
test('invalid operator arguments fail closed with sanitized structured errors before writing',async()=>{
 const before=(await admin.query('SELECT count(*)::int n FROM operator_provision_requests')).rows[0].n;
 for(const [id,name,subject] of [[randomUUID(),'','ok'],[randomUUID(),' '.repeat(3),'ok'],[randomUUID(),'x'.repeat(201),'ok'],[randomUUID(),'line\nbreak','ok'],[randomUUID(),'valid',''],[randomUUID(),'valid','   '],[randomUUID(),'valid','x'.repeat(256)],[randomUUID(),'valid','line\nbreak'],['not-a-uuid','valid','ok']]) {
  const r=await cli(id!,name!,subject!);assert.equal(r.code,1);assert.equal(r.out,'');assert.deepEqual(JSON.parse(r.err),{error:'invalid_arguments'});
 }
 const id=randomUUID(),flags=['--request-id',id,'--name','valid','--admin-subject','owner'];
 for(const args of [[],flags.slice(0,4),[...flags,'--unknown','sensitive'],[...flags,'--name','sensitive'],[...flags,'extra']]) {
  const r=await cli(id,undefined,undefined,{},args);assert.equal(r.code,1);assert.equal(r.out,'');assert.deepEqual(JSON.parse(r.err),{error:'invalid_arguments'});
 }
 const upper=await cli(id);assert.equal(upper.code,0);assert.equal((await cli(id.toUpperCase())).out,upper.out);
 const valid=await cli(randomUUID(),' '+ 'Ä'.repeat(200)+' ',' Subject ');assert.equal(valid.code,0,valid.err);
 assert.deepEqual((await admin.query('SELECT subject FROM memberships WHERE tenant_id=$1',[JSON.parse(valid.out).tenantId])).rows,[{subject:' Subject '}]);
 assert.equal((await admin.query('SELECT count(*)::int n FROM operator_provision_requests')).rows[0].n,before+2);
});
test('first-admin tenant audit rejection rolls back tenant membership and request registry',async()=>{
 const id=randomUUID(),name=`Rollback ${id}`;
 await admin.query("CREATE FUNCTION test_provision_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'sensitive audit failure'; END $$");
 await admin.query('CREATE TRIGGER test_provision_failure BEFORE INSERT ON membership_audit FOR EACH ROW EXECUTE FUNCTION test_provision_failure()');
 try {
  const r=await cli(id,name);assert.equal(r.code,1);assert.equal(r.out,'');assert.deepEqual(JSON.parse(r.err),{error:'provision_failed'});
  assert.equal((await admin.query('SELECT * FROM tenants WHERE name=$1',[name])).rowCount,0);
  assert.equal((await admin.query('SELECT * FROM operator_provision_requests WHERE request_id=$1',[id])).rowCount,0);
  assert.equal((await admin.query('SELECT * FROM operator_provision_audit WHERE request_id=$1',[id])).rowCount,0);
 }finally{await admin.query('DROP TRIGGER test_provision_failure ON membership_audit');await admin.query('DROP FUNCTION test_provision_failure()');}
 const r=await cli(id,name);assert.equal(r.code,0,r.err);const tenant=JSON.parse(r.out).tenantId;
 assert.deepEqual((await admin.query('SELECT actor,target_subject,action,before_role,after_role FROM membership_audit WHERE tenant_id=$1',[tenant])).rows,[{actor:'operator',target_subject:'Opaque|Owner/?%',action:'membership.upserted',before_role:null,after_role:'admin'}]);
});
test('concurrent identical and conflicting requests wait for request lock then resolve deterministically',async()=>{
 for(const conflict of [false,true]) {
  const id=randomUUID(),blocker=await admin.connect();let pending:ReturnType<typeof cli>[]=[];
  try {
   await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312403))',[id]);
   pending=[cli(id,'Concurrency'),cli(id,conflict?'Different':'Concurrency')];
   let waiting=false;
   for(let i=0;i<150;i++) {
    const r=await admin.query("SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory' AND query LIKE '%7312403%'");
    if(r.rows[0].n===2){waiting=true;break;}await new Promise(r=>setTimeout(r,20));
   }
   assert.ok(waiting,'both CLI processes must wait on the request lock');
   await blocker.query('COMMIT');const results=await Promise.all(pending);
   assert.deepEqual(results.map(r=>r.code).sort(),conflict?[0,1]:[0,0]);
   if(conflict)assert.deepEqual(JSON.parse(results.find(r=>r.code===1)!.err),{error:'request_conflict'});
   else assert.equal(results[0].out,results[1].out);
   assert.equal((await admin.query('SELECT * FROM operator_provision_requests WHERE request_id=$1',[id])).rowCount,1);
   assert.equal((await admin.query('SELECT * FROM operator_provision_audit WHERE request_id=$1',[id])).rowCount,1);
  }finally{await blocker.query('ROLLBACK');blocker.release();await Promise.all(pending);}
 }
});
test('exact normalized retry returns same tenant without extra audit; changed name subject or issuer conflicts',async()=>{
 const id=randomUUID(),first=await cli(id);assert.equal(first.code,0,first.err);
 const retry=await cli(id,'Example ÄG');assert.equal(retry.code,0,retry.err);assert.equal(retry.out,first.out);
 for(const [name,subject,env] of [['Other','Opaque|Owner/?%',{}],['Example ÄG','other',{}],['Example ÄG','Opaque|Owner/?%',{JWT_ISSUER:'other-issuer'}]] as const) {
  const r=await cli(id,name,subject,env);assert.equal(r.code,1);assert.equal(r.out,'');assert.deepEqual(JSON.parse(r.err),{error:'request_conflict'});
 }
 assert.equal((await admin.query('SELECT * FROM operator_provision_audit WHERE request_id=$1',[id])).rowCount,1);
 assert.equal((await admin.query('SELECT * FROM membership_audit WHERE tenant_id=$1',[JSON.parse(first.out).tenantId])).rowCount,1);
 const separate=await cli(randomUUID());assert.equal(separate.code,0);assert.notEqual(JSON.parse(separate.out).tenantId,JSON.parse(first.out).tenantId);
});
test('compiled operator CLI creates a tenant with first administrator and audit usable by authenticated HTTP',async()=>{
 const requestId=randomUUID(),result=await cli(requestId);assert.equal(result.code,0,result.err);
 const {tenantId}=JSON.parse(result.out);assert.match(tenantId,/^[a-f0-9-]{36}$/);
 assert.deepEqual((await admin.query('SELECT name FROM tenants WHERE id=$1',[tenantId])).rows,[{name:'Example ÄG'}]);
 assert.deepEqual((await admin.query('SELECT subject,role FROM memberships WHERE tenant_id=$1',[tenantId])).rows,[{subject:'Opaque|Owner/?%',role:'admin'}]);
 assert.deepEqual((await admin.query('SELECT issuer,initial_subject,tenant_name FROM operator_provision_requests WHERE request_id=$1',[requestId])).rows,[{issuer,initial_subject:'Opaque|Owner/?%',tenant_name:'Example ÄG'}]);
 assert.deepEqual((await admin.query('SELECT action,request_id FROM operator_provision_audit WHERE tenant_id=$1',[tenantId])).rows,[{action:'tenant.provisioned',request_id:requestId}]);
 const keys=await generateKeyPair('RS256'),app=await createApp({publicKey:keys.publicKey,issuer,audience:'test',databaseUrl:runtimeUrl});
 try {
  await app.listen(0,'127.0.0.1');
  for(const [subject,status] of [['Opaque|Owner/?%',200],['opaque|owner/?%',403],['outsider',403]] as const) {
   const jwt=await new SignJWT({role:'admin'}).setProtectedHeader({alg:'RS256'}).setSubject(subject).setIssuer(issuer).setAudience('test').setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);
   const r=await fetch(`${await app.getUrl()}/tenants/${tenantId}/memberships`,{headers:{authorization:`Bearer ${jwt}`}});assert.equal(r.status,status);
   if(status===200)assert.deepEqual(await r.json(),[{subject,role:'admin'}]);
  }
 }finally{await app.close();}
});
