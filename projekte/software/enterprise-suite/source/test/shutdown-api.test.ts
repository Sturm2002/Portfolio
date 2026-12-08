import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Pool} from 'pg';
import {generateKeyPair,exportSPKI,SignJWT} from 'jose';
import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createApp} from '../src/app.js';
import {shutdownFor} from '../src/shutdown.js';
import {adminUrl,runtimeUrl} from './database.js';

test('API draining rejects business before authentication and readiness without database while live stays healthy',async()=>{
 const app=await createApp({publicKey:(await generateKeyPair('RS256')).publicKey,issuer:'suite-test',audience:'enterprise-suite',databaseUrl:runtimeUrl});await app.listen(0,'127.0.0.1');
 try{shutdownFor(app.getHttpServer()).force();const base=await app.getUrl();
 for(const [path,status] of [['/health/live',200],['/health/ready',503],['/me/tenants',503]] as const){const r=await fetch(base+path);assert.equal(r.status,status);assert.equal(r.headers.get('cache-control'),'no-store');assert.match(r.headers.get('x-request-id')??'',/^[a-f0-9-]{36}$/);}
 }finally{await app.close();}
});

for(const forced of [false,true])test(`compiled API real SIGTERM ${forced?'deadline rolls back uncommitted entity and audit':'finishes in-flight entity and audit atomically'}`,{timeout:22000},async t=>{
 if(process.platform==='win32')throw Error('Run signal integration inside Linux test container');
 const admin=new Pool({connectionString:adminUrl});const tenant=randomUUID(),name='shutdown-'+randomUUID(),gate=String(Math.floor(Math.random()*1000000000));
 const keys=await generateKeyPair('RS256'),dir=await mkdtemp(join(tmpdir(),'suite-shutdown-'));await writeFile(join(dir,'public.pem'),await exportSPKI(keys.publicKey));
 await admin.query('INSERT INTO tenants VALUES($1,$2)',[tenant,name]);await admin.query("INSERT INTO memberships(tenant_id,subject,role) VALUES($1,'shutdown-actor','admin')",[tenant]);
 // A test-only AFTER INSERT trigger blocks after the business row exists but before audit/COMMIT.
 const functionName='shutdown_'+tenant.replaceAll('-','');
 await admin.query(`CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.tenant_id='${tenant}'::uuid THEN PERFORM pg_advisory_xact_lock(${gate}); END IF; RETURN NEW; END $$; CREATE TRIGGER ${functionName} AFTER INSERT ON legal_entities FOR EACH ROW EXECUTE FUNCTION ${functionName}()`);
 const lock=await admin.connect();await lock.query('SELECT pg_advisory_lock($1)',[gate]);
 const child=spawn(process.execPath,['dist/src/main.js'],{env:{...process.env,AUTH_MODE:'static-dev',JWT_PUBLIC_KEY_FILE:join(dir,'public.pem'),JWT_ISSUER:'suite-test',JWT_AUDIENCE:'enterprise-suite',DATABASE_URL:runtimeUrl,DATABASE_URL_FILE:'',HOST:'127.0.0.1',PORT:'0'},stdio:['ignore','pipe','pipe']});
 let output='';child.stdout.on('data',b=>output+=b);let errors='';child.stderr.on('data',b=>errors+=b);
 const exited=new Promise<{code:number|null;signal:string|null}>(r=>child.on('exit',(code,signal)=>r({code,signal})));
 t.after(async()=>{if(child.exitCode===null)child.kill('SIGKILL');await exited;await lock.query('SELECT pg_advisory_unlock_all()');lock.release();await admin.query(`DROP TRIGGER ${functionName} ON legal_entities; DROP FUNCTION ${functionName}()`);await admin.query('DELETE FROM audit_events WHERE tenant_id=$1',[tenant]);await admin.query('DELETE FROM legal_entities WHERE tenant_id=$1',[tenant]);await admin.query('DELETE FROM memberships WHERE tenant_id=$1',[tenant]);await admin.query('DELETE FROM membership_versions WHERE tenant_id=$1',[tenant]);await admin.query('DELETE FROM tenants WHERE id=$1',[tenant]);await admin.end();await rm(dir,{recursive:true,force:true});});
 const until=async(fn:()=>Promise<boolean>,ms=7000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,20));}throw Error('barrier timeout '+errors);};
 await until(async()=>/http:\/\/127.0.0.1:\d+/.test(output));const base=output.match(/http:\/\/127.0.0.1:\d+/)![0];
 const token=await new SignJWT({}).setProtectedHeader({alg:'RS256'}).setIssuer('suite-test').setAudience('enterprise-suite').setSubject('shutdown-actor').setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);
 const request=fetch(base+'/tenants/'+tenant+'/legal-entities',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({name})}).then(async r=>({status:r.status,body:await r.text()})).catch(()=>null);
 await until(async()=>Number((await admin.query("SELECT count(*) FROM pg_stat_activity WHERE wait_event='advisory' AND query LIKE 'INSERT INTO legal_entities%' ")).rows[0].count)>0);
 assert.equal((await admin.query('SELECT count(*) FROM legal_entities WHERE tenant_id=$1',[tenant])).rows[0].count,'0');
 const start=performance.now();child.kill('SIGTERM');
 if(!forced){await new Promise(r=>setTimeout(r,100));await lock.query('SELECT pg_advisory_unlock_all()');assert.equal((await request)?.status,201);}
 const result=await exited;assert.deepEqual(result,{code:forced?1:0,signal:null});assert.ok(performance.now()-start<(forced?14000:3000));
 if(forced){assert.equal(await request,null);await lock.query('SELECT pg_advisory_unlock_all()');}
 assert.equal((await admin.query('SELECT count(*) FROM legal_entities WHERE tenant_id=$1',[tenant])).rows[0].count,forced?'0':'1');
 assert.equal((await admin.query('SELECT count(*) FROM audit_events WHERE tenant_id=$1',[tenant])).rows[0].count,forced?'0':'1');
});
