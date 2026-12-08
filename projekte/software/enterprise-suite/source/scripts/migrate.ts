import { Pool } from 'pg';
import { readFile } from 'node:fs/promises';
import {configurationValue} from '../src/config.js';
import {createHash} from 'node:crypto';
import {readdir} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve,sep} from 'node:path';
const args=process.argv.slice(2);
const timeout=process.env.MIGRATION_LOCK_TIMEOUT_MS??'30000';
if(args.some(a=>a!=='--adopt-existing-checksums')||args.length>1||! /^[1-9][0-9]{0,5}$/.test(timeout)||Number(timeout)>300000){console.error('Invalid migration operator options');process.exit(1);}
const adopt=args.includes('--adopt-existing-checksums');
async function main(){
const url = await configurationValue('ADMIN_DATABASE_URL');
const pool = new Pool({connectionString:url,application_name:'suite-migrator',connectionTimeoutMillis:10000});
const client = await pool.connect().catch(async()=>{await pool.end();throw Error('connection rejected');});
let locked=false;
try {
  await client.query("SELECT set_config('lock_timeout',$1,false)",[timeout+'ms']);
  await client.query('SELECT pg_advisory_lock(7312402,(SELECT oid::integer FROM pg_database WHERE datname=current_database()))');locked=true;
  await client.query('BEGIN');
  await client.query("SELECT pg_advisory_xact_lock(7312401)");
  await client.query("DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='suite_runtime') THEN CREATE ROLE suite_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT; END IF; END $$");
  if(!(await client.query("SELECT rolpassword FROM pg_authid WHERE rolname='suite_runtime'")).rows[0].rolpassword){
  // Initialize missing credentials only; never rotate existing credentials.
  const {randomBytes,pbkdf2Sync,createHmac,createHash}=await import('node:crypto');
  const password=await configurationValue('RUNTIME_PASSWORD');
  if(password.length<32) throw new Error('RUNTIME_PASSWORD must have at least 32 characters');
  const salt=randomBytes(16),iterations=4096;
  const salted=pbkdf2Sync(password.normalize('NFKC'),salt,iterations,32,'sha256');
  const clientKey=createHmac('sha256',salted).update('Client Key').digest();
  const stored=createHash('sha256').update(clientKey).digest('base64');
  const server=createHmac('sha256',salted).update('Server Key').digest('base64');
  const verifier=`SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${stored}:${server}`;
  await client.query("SET LOCAL log_statement='none'");
  await client.query("SET LOCAL log_min_error_statement='panic'");
  await client.query(`ALTER ROLE suite_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${verifier}'`);
  }
  await client.query('CREATE TABLE IF NOT EXISTS public.schema_migrations (version text PRIMARY KEY)');
  await client.query('ALTER TABLE public.schema_migrations ADD COLUMN IF NOT EXISTS checksum_sha256 text, ADD COLUMN IF NOT EXISTS checksum_source text, ADD COLUMN IF NOT EXISTS checksum_recorded_at timestamptz');
  const versions=['001-foundation', '002-rls', '003-configuration', '004-configuration-settings', '005-legal-entity-provenance', '006-audit-provenance-match', '007-membership-management', '008-operator-provisioning', '009-self-discovery', '010-discovery-bound', '011-business-partners', '012-partner-revisions', '013-partner-baseline', '014-products', '015-sales-quotes', '016-quote-revisions', '017-quote-release', '018-sales-orders', '019-order-status', '020-service-performance', '021-service-approval', '022-approval-reversal-guard', '023-billing-drafts', '024-purchasing-orders', '025-purchase-status', '026-purchase-receipts', '027-purchase-services', '028-membership-revisions', '029-product-revisions', '030-product-status', '031-partner-status', '032-purchase-content-revisions'];
  const sqlRoot=process.env.MIGRATION_SQL_DIRECTORY?pathToFileURL(resolve(process.env.MIGRATION_SQL_DIRECTORY)+sep):new URL(import.meta.url.endsWith('.ts')?'../db/':'../../db/',import.meta.url);
  const names=(await readdir(sqlRoot)).filter(f=>f.endsWith('.sql')).sort();
  if(JSON.stringify(names)!==JSON.stringify(versions.map(v=>v+'.sql')))throw Error('SQL registry mismatch');
  const files=await Promise.all(versions.map(async version=>{const bytes=await readFile(new URL(version+'.sql',sqlRoot));return {version,sql:bytes.toString('utf8'),checksum:createHash('sha256').update(bytes).digest('hex')};}));
  const rows=(await client.query('SELECT version,checksum_sha256,checksum_source,checksum_recorded_at FROM public.schema_migrations ORDER BY version COLLATE "C"')).rows;
  for(let i=0;i<rows.length;i++){
    const row=rows[i],file=files[i];if(!file||row.version!==file.version)throw Error('Invalid migration sequence');
    if(row.checksum_sha256===null){if(!adopt||row.checksum_source!==null||row.checksum_recorded_at!==null)throw Error('Explicit checksum adoption required');}
    else if(row.checksum_sha256!==file.checksum||!['applied','adopted_unverified'].includes(row.checksum_source)||!row.checksum_recorded_at)throw Error('SQL checksum drift or malformed ledger');
  }
  for(let i=0;i<rows.length;i++)if(rows[i].checksum_sha256===null)await client.query("UPDATE public.schema_migrations SET checksum_sha256=$2,checksum_source='adopted_unverified',checksum_recorded_at=clock_timestamp() WHERE version=$1",[files[i].version,files[i].checksum]);
  await client.query('REVOKE ALL ON public.schema_migrations FROM PUBLIC,suite_runtime');
  await client.query('COMMIT');
  for(const file of files.slice(rows.length)){
    await client.query('BEGIN');await client.query(file.sql);
    await client.query("INSERT INTO public.schema_migrations(version,checksum_sha256,checksum_source,checksum_recorded_at) VALUES($1,$2,'applied',clock_timestamp())",[file.version,file.checksum]);
    await client.query('COMMIT');
  }
  console.log(JSON.stringify({migrations:files.length,adoptedUnverified:rows.filter(r=>r.checksum_sha256===null).length}));

} catch (error) {
 await client.query('ROLLBACK').catch(()=>{});
 const message=error instanceof Error?error.message:'';
 const safe=['SQL registry mismatch','Invalid migration sequence','Explicit checksum adoption required','SQL checksum drift or malformed ledger'];
 console.error('Migration failed: '+(safe.includes(message)?message:'operation rejected (including bounded lock wait); inspect operator diagnostics'));process.exitCode=1;
} finally {
 if(locked)await client.query('SELECT pg_advisory_unlock(7312402,(SELECT oid::integer FROM pg_database WHERE datname=current_database()))').catch(()=>{});client.release();await pool.end();
}
}
try{await main();}catch{console.error('Migration failed: operator configuration or connection rejected');process.exitCode=1;}

