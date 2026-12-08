// Trusted control-plane command, deliberately not imported by the API.
import {parseArgs} from 'node:util';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {configurationValue} from '../src/config.js';
async function main() {
let pool:Pool|undefined;
try {
 let values:Record<string,string|undefined>;
 try {
  const parsed=parseArgs({options:{'request-id':{type:'string'},name:{type:'string'},'admin-subject':{type:'string'}},strict:true,allowPositionals:false});
  if(process.argv.slice(2).length!==6) throw new Error(); // exactly one of each required flag
  values=parsed.values;
  const validText=(text:string|undefined,max:number)=>typeof text==='string' && text.trim().length>0 && text.length<=max && !/[\u0000-\u001f\u007f-\u009f]/u.test(text);
  if(!values['request-id'] || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(values['request-id']) || !validText(values.name?.trim(),200) || !validText(values['admin-subject'],255)) throw new Error();
 }catch{throw new Error('invalid_arguments');}
 const requestId=values['request-id']!,name=values.name!.trim(),subject=values['admin-subject']!;
 const issuer=await configurationValue('JWT_ISSUER');
 pool=new Pool({connectionString:await configurationValue('ADMIN_DATABASE_URL')});
 const client=await pool.connect();
 try {
  await client.query('BEGIN');
  const binding=await client.query("SELECT to_regclass('public.identity_namespace') AS binding");
  if(binding.rows[0].binding) {
   const namespace=await client.query('SELECT issuer FROM identity_namespace');
   if(namespace.rowCount!==1 || namespace.rows[0].issuer!==issuer)throw new Error('namespace_mismatch');
  }
  // Canonical UUID text ensures case variants take the same lock. Hash collisions
  // only serialize unrelated requests; equality below compares full stored fields.
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,7312403))',[requestId]);
  const existing=await client.query('SELECT tenant_id,tenant_name,issuer,initial_subject FROM operator_provision_requests WHERE request_id=$1',[requestId]);
  if(existing.rowCount) {
   const row=existing.rows[0];
   if(row.tenant_name!==name || row.issuer!==issuer || row.initial_subject!==subject) throw new Error('request_conflict');
   await client.query('COMMIT');console.log(JSON.stringify({tenantId:row.tenant_id}));
   return;
  }
  const tenantId=randomUUID();
  await client.query('INSERT INTO tenants (id,name) VALUES ($1,$2)',[tenantId,name]);
  await client.query("INSERT INTO memberships (tenant_id,subject,role) VALUES ($1,$2,'admin')",[tenantId,subject]);
  await client.query("INSERT INTO membership_audit (tenant_id,id,actor,target_subject,action,before_role,after_role) VALUES ($1,$2,'operator',$3,'membership.upserted',NULL,'admin')",[tenantId,randomUUID(),subject]);
  await client.query('INSERT INTO operator_provision_requests (request_id,tenant_id,tenant_name,issuer,initial_subject) VALUES ($1,$2,$3,$4,$5)',[requestId,tenantId,name,issuer,subject]);
  await client.query("INSERT INTO operator_provision_audit (request_id,tenant_id,action) VALUES ($1,$2,'tenant.provisioned')",[requestId,tenantId]);
  await client.query('COMMIT');
  console.log(JSON.stringify({tenantId}));
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}catch(error) {
 console.error(JSON.stringify({error:error instanceof Error && ['request_conflict','invalid_arguments'].includes(error.message)?error.message:'provision_failed'}));process.exitCode=1;
}finally{await pool?.end();}
}
await main();
