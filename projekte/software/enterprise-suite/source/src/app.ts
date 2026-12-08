import {partnerStatus,partnerState} from './partner-status.js';
import {shutdownFor} from './shutdown.js';
import {requestTelemetry,type RequestLog} from './request-telemetry.js';
import {configureHttpServer,MAX_JSON_BODY,type HttpTimeouts} from './http-bounds.js';
import {membershipAdministration} from './membership-administration.js';
import 'reflect-metadata';
import {salesOverviewController} from './sales-overview.js';
import {documentFlowController} from './document-flow.js';
import {purchaseFlowController} from './purchase-document-flow.js';
import {purchasingOverviewController} from './purchasing-overview.js';
import {purchaseEditController} from './purchase-edit.js';
import {purchasingController} from './purchasing.js';
import {purchaseServiceController} from './purchase-services.js';
import {receiptController} from './purchase-receipts.js';
import {billingController} from './billing.js';
import {approvalController} from './service-approval.js';
import {performanceController} from './service-performance.js';
import {orderControllers} from './orders.js';
import {quoteController} from './quotes.js';
import {productController} from './products.js';
import {discoveryQuery,discoveryCursor} from './discovery.js';
import {masterdataQuery} from './masterdata-search.js';
import {resolveModules,catalog} from './capabilities.js';
import { BadRequestException, ConflictException, NotFoundException, Controller, Delete, ForbiddenException, Get, Module, Patch, Post, Put, Req, UnauthorizedException } from '@nestjs/common';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { jwtVerify } from 'jose';

import {createOidcVerifier,type OidcOptions} from './authentication.js';

export interface AppOptions { publicKey?: CryptoKey; oidc?: Omit<OidcOptions,'issuer'|'audience'>; issuer: string; audience: string; databaseUrl: string; poolMax?: number; requestLog?:RequestLog; httpTimeouts?:Partial<HttpTimeouts> }
interface Request { query?:Record<string,unknown>; headers: Record<string, string | undefined>; params: {tenantId:string;partnerId?:string}; body?: unknown }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function createApp(options: AppOptions) {
  const oidcVerify=options.oidc ? await createOidcVerifier({...options.oidc,issuer:options.issuer,audience:options.audience}) : undefined;
  if(!oidcVerify && !options.publicKey)throw new Error('Explicit static test key or OIDC required');
  const pool = new Pool({connectionString: options.databaseUrl, max: options.poolMax ?? 10,connectionTimeoutMillis:1000});
  // Idle transport failures must not crash the process; the next probe reconnects.
  pool.on('error',()=>{});
  async function databaseReady(){
    let expired=false;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const acquired=pool.connect().then(client=>{if(expired){client.release(true);throw Error('probe_expired');}return client;});
    try{
      const client=await Promise.race([acquired,new Promise<never>((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(Error('probe_expired'));},500);})]);
      clearTimeout(timer);
      let destroy=false;
      try{await client.query({text:'SELECT 1',query_timeout:500} as import('pg').QueryConfig & {query_timeout:number});return true;}catch{destroy=true;return false;}finally{client.release(destroy);}
    }catch{return false;}finally{clearTimeout(timer);}
  }
  try {
    const bound=await pool.query("SELECT to_regclass('public.identity_namespace') AS binding");
    if(bound.rows[0].binding) {
      const namespace=await pool.query('SELECT issuer FROM identity_namespace');
      if(namespace.rowCount!==1 || namespace.rows[0].issuer!==options.issuer)throw new Error('Identity namespace issuer mismatch');
    } else if(options.oidc)throw new Error('OIDC requires an explicitly bound identity namespace');
    const tenantTables=['tenants','memberships','legal_entities','audit_events','configuration_releases','configuration_heads','configuration_audit','membership_audit','membership_versions','business_partners','partner_audit','partner_revisions','products','product_audit','product_revisions','product_status_events','partner_status_events','sales_quotes','sales_quote_lines','sales_quote_audit','quote_revisions','quote_releases','sales_orders','sales_order_lines','sales_order_audit','order_status_events','service_performance_events','service_approval_events','billing_drafts','billing_draft_lines','billing_draft_bindings','billing_draft_audit','billing_draft_voids','billing_record_claims','purchase_orders','purchase_order_lines','purchase_order_audit','purchase_status_events','purchase_receipt_events','purchase_service_events','purchase_content_revisions','purchase_content_audit','purchase_confirmed_lines'];
    const check = await pool.query(`SELECT r.rolsuper,r.rolbypassrls,r.rolcreaterole,
      EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relowner=r.oid AND c.relname=ANY($1)) AS owns,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1) AND c.relrowsecurity AND c.relforcerowsecurity AND EXISTS (SELECT FROM pg_policy p WHERE p.polrelid=c.oid AND p.polqual IS NOT NULL AND p.polwithcheck IS NOT NULL)) AS protected
      FROM pg_roles r WHERE r.rolname=current_user`,[tenantTables]);
    const role = check.rows[0];
    if (!role || role.rolsuper || role.rolbypassrls || role.rolcreaterole || role.owns || role.protected !== tenantTables.length) throw new Error('Database requires non-owner NOBYPASSRLS runtime role and FORCE RLS');
    const discovery=await pool.query(`SELECT p.prosecdef,p.proconfig,r.rolname,r.rolcanlogin,r.rolsuper,r.rolbypassrls,r.rolcreaterole,
      pg_has_role(current_user,r.oid,'MEMBER') AS member,
      has_function_privilege('public',p.oid,'EXECUTE') AS public_execute,
      EXISTS(SELECT FROM pg_class c WHERE c.relowner=r.oid AND c.relname IN ('tenants','memberships')) AS owns,
      has_table_privilege(r.oid,'public.memberships','INSERT,UPDATE,DELETE') AS writable,
      (SELECT count(*)::int FROM pg_policy pol WHERE pol.polname='discovery_self' AND pol.polcmd='r' AND r.oid=ANY(pol.polroles) AND pol.polrelid IN ('public.tenants'::regclass,'public.memberships'::regclass)) AS policies
      FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE p.oid=to_regprocedure('public.discover_my_tenants(text,uuid,integer)')`);
    const d=discovery.rows[0];
    if(!d||!d.prosecdef||d.rolname!=='suite_discovery'||d.rolcanlogin||d.rolsuper||d.rolbypassrls||d.rolcreaterole||d.member||d.public_execute||d.owns||d.writable||d.policies!==2||JSON.stringify(d.proconfig)!==JSON.stringify(['search_path=pg_catalog, public']))throw Error('Unsafe tenant discovery database boundary');
  } catch (error) { await pool.end(); throw error; }
  async function authenticate(req: Request) {
    try {
      const header = req.headers.authorization;
      if (!header?.startsWith('Bearer ')) throw new Error('missing token');
      if(oidcVerify)return await oidcVerify(header.slice(7));
      const { payload } = await jwtVerify(header.slice(7), options.publicKey!, { issuer: options.issuer, audience: options.audience, algorithms: ['RS256'], requiredClaims: ['sub', 'exp', 'iat'] });
      if (!payload.sub) throw new Error('missing subject');
      return payload.sub;
    } catch { throw new UnauthorizedException(); }
  }
  async function execute(req: Request, write: boolean) {
    const actor = await authenticate(req);
    const tenant = req.params.tenantId;
    if (!uuid.test(tenant)) throw new BadRequestException('Invalid tenant ID');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      if(write) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[tenant]);
      const membership = await client.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2', [tenant, actor]);
      if (!membership.rowCount) throw new ForbiddenException();
      if (write) {
        if (!['admin', 'editor'].includes(membership.rows[0].role)) throw new ForbiddenException();
        const config=await client.query('SELECT r.version,r.modules FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=$1',[tenant]);
        // Explicit legacy default until a tenant publishes its first release.
        if(config.rowCount && !config.rows[0].modules.some((m:{id:string})=>m.id==='legal_entities')) throw new ForbiddenException('legal_entities is read-only');
        const body = req.body as {name?:unknown};
        if (!body || typeof body.name !== 'string' || !body.name.trim() || body.name.length > 200 || Object.keys(body).some(key => key !== 'name')) throw new BadRequestException('Only name (1–200 characters) is accepted');
        const id = randomUUID();
        const source=config.rowCount ? 'published' : 'legacy_default';
        const version=config.rows[0]?.version ?? null;
        const legacyDefault=config.rowCount ? null : 'core+legal_entities@1.0.0';
        const result = await client.query('INSERT INTO legal_entities (tenant_id,id,name,configuration_source,configuration_version,configuration_default) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,name,configuration_source,configuration_version,configuration_default', [tenant,id,body.name.trim(),source,version,legacyDefault]);
        await client.query("INSERT INTO audit_events (tenant_id,id,actor,action,resource_id,configuration_source,configuration_version,configuration_default) VALUES ($1,$2,$3,'legal_entity.created',$4,$5,$6,$7)", [tenant,randomUUID(),actor,id,source,version,legacyDefault]);
        await client.query('COMMIT');
        return result.rows[0];
      }
      const result = await client.query('SELECT id,name,configuration_source,configuration_version,configuration_default FROM legal_entities WHERE tenant_id=$1 ORDER BY name,id', [tenant]);
      await client.query('COMMIT');
      return result.rows;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  class Api {
    list(req: Request) { return execute(req, false); }
    create(req: Request) { return execute(req, true); }
  }
  Controller('tenants/:tenantId/legal-entities')(Api);
  for (const [method, decorator] of [['list', Get], ['create', Post]] as const) {
    decorator()(Api.prototype, method, Object.getOwnPropertyDescriptor(Api.prototype, method)!);
    Req()(Api.prototype, method, 0);
  }
  async function configuration(req:Request, publish:boolean) {
    const actor=await authenticate(req),tenant=req.params.tenantId;
    if(!uuid.test(tenant)) throw new BadRequestException('Invalid tenant ID');
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);
      if(publish) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[tenant]);
      const member=await client.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor]);
      if(!member.rowCount || (publish && member.rows[0].role!=='admin')) throw new ForbiddenException();
      if(publish) {
        const body=req.body as {expectedVersion:number;modules:import('./capabilities.js').ModuleRef[];settings?:{language:string;timezone:string;currency:string}};
        if(!body || typeof body!=='object' || Array.isArray(body) || Object.keys(body).some(k=>!['expectedVersion','modules','settings'].includes(k)) || !Number.isInteger(body.expectedVersion) || body.expectedVersion<0 || body.expectedVersion>=2147483647 || !Array.isArray(body.modules) || body.modules.length>32 || body.modules.some(m=>!m || typeof m!=='object' || Object.keys(m).some(k=>!['id','version'].includes(k)) || typeof m.id!=='string' || typeof m.version!=='string')) throw new BadRequestException('Invalid configuration');
        let modules:import('./capabilities.js').ModuleRef[];
        try {modules=resolveModules(body.modules);} catch {throw new BadRequestException('Invalid module dependencies');}
        const settings=body.settings===undefined ? {language:'de',timezone:'Europe/Berlin',currency:'EUR'} : body.settings;
        if(!settings || typeof settings!=='object' || Array.isArray(settings) || Object.keys(settings).some(k=>!['language','timezone','currency'].includes(k)) || !['de','en'].includes(settings.language) || typeof settings.timezone!=='string' || typeof settings.currency!=='string' || !Intl.supportedValuesOf('currency').includes(settings.currency)) throw new BadRequestException('Invalid settings');
        try {new Intl.DateTimeFormat('en',{timeZone:settings.timezone});} catch {throw new BadRequestException('Invalid timezone');}
        const head=await client.query('SELECT version FROM configuration_heads WHERE tenant_id=$1',[tenant]);
        const current=head.rows[0]?.version ?? 0;
        if(body.expectedVersion!==current) throw new ConflictException('Stale expectedVersion');
        const version=current+1;
        const inserted=await client.query('INSERT INTO configuration_releases (tenant_id,version,modules,actor,settings) VALUES ($1,$2,$3,$4,$5) RETURNING version,schema_version,modules,settings,actor,created_at',[tenant,version,JSON.stringify(modules),actor,JSON.stringify(settings)]);
        await client.query('INSERT INTO configuration_heads VALUES ($1,$2) ON CONFLICT (tenant_id) DO UPDATE SET version=excluded.version',[tenant,version]);
        await client.query("INSERT INTO configuration_audit (tenant_id,version,actor,action) VALUES ($1,$2,$3,'configuration.published')",[tenant,version,actor]);
        await client.query('COMMIT');return inserted.rows[0];
      }
      const version=(req.params as {version?:string}).version;
      if(version!==undefined && (!/^[1-9][0-9]*$/.test(version) || Number(version)>2147483647)) throw new BadRequestException('Invalid version');
      const result=version
        ? await client.query('SELECT version,schema_version,modules,settings,actor,created_at FROM configuration_releases WHERE tenant_id=$1 AND version=$2',[tenant,version])
        : await client.query('SELECT r.version,r.schema_version,r.modules,r.settings,r.actor,r.created_at FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=$1',[tenant]);
      if(!result.rowCount) throw new NotFoundException();
      await client.query('COMMIT');return result.rows[0];
    } catch(error) {await client.query('ROLLBACK');throw error;} finally {client.release();}
  }
  async function administration(req:Request) {
    const actor=await authenticate(req),tenant=req.params.tenantId,q=req.query??{};
    const after=String(q.afterVersion??'0'),limit=String(q.limit??'20');
    if(!uuid.test(tenant)||Object.keys(q).some(k=>!['afterVersion','limit'].includes(k))||Object.values(q).some(v=>typeof v!=='string')||!/^(0|[1-9][0-9]*)$/.test(after)||Number(after)>2147483647||!/^[1-9][0-9]*$/.test(limit)||Number(limit)>50)throw new BadRequestException();
    const client=await pool.connect();try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);
      const member=await client.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor]);if(member.rows[0]?.role!=='admin')throw new ForbiddenException();
      const current=await client.query('SELECT r.version,r.schema_version,r.modules,r.settings,r.actor,r.created_at FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=$1',[tenant]);
      const history=await client.query('SELECT r.version,r.schema_version,r.modules,r.settings,r.actor,r.created_at,a.actor AS audit_actor,a.action AS audit_action FROM configuration_releases r JOIN configuration_audit a USING(tenant_id,version) WHERE r.tenant_id=$1 AND r.version>$2 ORDER BY r.version LIMIT $3',[tenant,Number(after),Number(limit)+1]);
      const items=history.rows.slice(0,Number(limit)),nextVersion=history.rows.length>Number(limit)?items.at(-1)!.version:null;
      await client.query('COMMIT');return {role:'admin',catalog,current:current.rows[0]?{...current.rows[0],source:'published'}:{version:0,source:'legacy_default',modules:[{id:'core',version:'1.0.0'},{id:'legal_entities',version:'1.0.0'}],settings:{language:'de',timezone:'Europe/Berlin',currency:'EUR'}},items,nextVersion};
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }
  class ConfigurationApi {
    administration(req:Request) {return administration(req);}
    current(req:Request) {return configuration(req,false);}
    historical(req:Request) {return configuration(req,false);}
    publish(req:Request) {return configuration(req,true);}
  }
  Controller('tenants/:tenantId/configuration')(ConfigurationApi);
  for(const [method,decorator,path] of [['administration',Get,'administration'],['current',Get,''],['historical',Get,'versions/:version'],['publish',Post,'']] as const) {
    decorator(path)(ConfigurationApi.prototype,method,Object.getOwnPropertyDescriptor(ConfigurationApi.prototype,method)!);
    Req()(ConfigurationApi.prototype,method,0);
  }
  async function memberships(req:Request, write=false, remove=false) {
    const actor=await authenticate(req),tenant=req.params.tenantId;
    if(!uuid.test(tenant)) throw new BadRequestException('Invalid tenant ID');
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);
      if(write) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[tenant]);
      const member=await client.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor]);
      if(member.rows[0]?.role!=='admin') throw new ForbiddenException();
      if(write) {
        const body=req.body as {subject:string;role:string;expectedRole?:string|null;expectedMembershipVersion?:number};
        if(body && Object.hasOwn(body,'expectedRole') && body.expectedRole!==null && !['admin','editor','viewer'].includes(body.expectedRole as string))throw new BadRequestException('Invalid expected role');
        if(!body || typeof body!=='object' || Array.isArray(body) || Object.keys(body).some(k=>!(remove?['subject','expectedRole','expectedMembershipVersion']:['subject','role','expectedRole','expectedMembershipVersion']).includes(k)) || typeof body.subject!=='string' || !body.subject.trim() || body.subject.length>255 || /[\u0000-\u001f\u007f]/.test(body.subject) || (!remove && !['admin','editor','viewer'].includes(body.role))) throw new BadRequestException('Only subject (1–255 characters) and a supported role are accepted');
        if(Object.hasOwn(body,'expectedMembershipVersion') && (!Number.isSafeInteger(body.expectedMembershipVersion)||body.expectedMembershipVersion!<0))throw new BadRequestException('Invalid membership version');
        const version=Number((await client.query('SELECT version FROM membership_versions WHERE tenant_id=$1 AND subject=$2',[tenant,body.subject])).rows[0]?.version??0);
        if(Object.hasOwn(body,'expectedMembershipVersion') && body.expectedMembershipVersion!==version)throw new ConflictException('Membership changed; reload explicitly');
        const previous=await client.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,body.subject]);
        if(Object.hasOwn(body,'expectedRole') && body.expectedRole!==(previous.rows[0]?.role??null))throw new ConflictException('Membership changed; reload explicitly');
        if(previous.rows[0]?.role==='admin' && (remove || body.role!=='admin')) {
          const admins=await client.query("SELECT count(*)::int AS n FROM memberships WHERE tenant_id=$1 AND role='admin'",[tenant]);
          if(admins.rows[0].n<=1) throw new ConflictException('Cannot remove or demote the last admin');
        }
        if(remove && !previous.rowCount) throw new NotFoundException();
        if(remove) await client.query('DELETE FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,body.subject]);
        else await client.query('INSERT INTO memberships (tenant_id,subject,role) VALUES ($1,$2,$3) ON CONFLICT (tenant_id,subject) DO UPDATE SET role=excluded.role',[tenant,body.subject,body.role]);
        await client.query("INSERT INTO membership_audit (tenant_id,id,actor,target_subject,action,before_role,after_role,before_version,after_version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",[tenant,randomUUID(),actor,body.subject,remove?'membership.removed':'membership.upserted',previous.rows[0]?.role??null,remove?null:body.role,version,version+1]);
        await client.query('COMMIT');return {subject:body.subject,role:remove?null:body.role};
      }
      const result=await client.query('SELECT subject,role FROM memberships WHERE tenant_id=$1 ORDER BY subject',[tenant]);
      await client.query('COMMIT');return result.rows;
    } catch(error) {await client.query('ROLLBACK');throw error;} finally {client.release();}
  }
  class MembershipApi {async administration(req:Request){const actor=await authenticate(req);if(!uuid.test(req.params.tenantId))throw new BadRequestException();return membershipAdministration(pool,req.params.tenantId,actor,req.query??{});} list(req:Request) {return memberships(req);} upsert(req:Request) {return memberships(req,true);} remove(req:Request) {return memberships(req,true,true);}}
  Controller('tenants/:tenantId/memberships')(MembershipApi);
  Get('administration')(MembershipApi.prototype,'administration',Object.getOwnPropertyDescriptor(MembershipApi.prototype,'administration')!);Req()(MembershipApi.prototype,'administration',0);
  Get()(MembershipApi.prototype,'list',Object.getOwnPropertyDescriptor(MembershipApi.prototype,'list')!);
  Req()(MembershipApi.prototype,'list',0);
  Put()(MembershipApi.prototype,'upsert',Object.getOwnPropertyDescriptor(MembershipApi.prototype,'upsert')!);
  Req()(MembershipApi.prototype,'upsert',0);
  Delete()(MembershipApi.prototype,'remove',Object.getOwnPropertyDescriptor(MembershipApi.prototype,'remove')!);
  Req()(MembershipApi.prototype,'remove',0);
  class MeApi {async tenants(req:Request) {
    const actor=await authenticate(req);
    let page:ReturnType<typeof discoveryQuery>;try{page=discoveryQuery(req.query??{});}catch{throw new BadRequestException('Invalid discovery query');}
    const client=await pool.connect();
    try {await client.query('BEGIN');
      const result=await client.query('SELECT id,display_name AS "displayName",role FROM public.discover_my_tenants($1,$2,$3)',[actor,page.after,page.limit+1]);
      const items=result.rows.slice(0,page.limit);const nextCursor=result.rows.length>page.limit?discoveryCursor(items.at(-1)!.id):null;
      await client.query('COMMIT');return {items,nextCursor};
    } catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }}
  Controller('me/tenants')(MeApi);
  Get()(MeApi.prototype,'tenants',Object.getOwnPropertyDescriptor(MeApi.prototype,'tenants')!);Req()(MeApi.prototype,'tenants',0);
  async function partners(req:Request,write:boolean) {
    const actor=await authenticate(req),tenant=req.params.tenantId;
    if(!uuid.test(tenant))throw new BadRequestException('Invalid tenant ID');
    const client=await pool.connect();
    try {
      await client.query(write?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);
      if(write)await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[tenant]);
      const member=await client.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor]);
      if(!member.rowCount||(write&&!['admin','editor'].includes(member.rows[0].role)))throw new ForbiddenException();
      if(write){
        const config=await client.query('SELECT r.version,r.modules FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=$1',[tenant]);
        if(!config.rows[0]?.modules.some((m:{id:string;version:string})=>m.id==='business_partners'&&m.version==='1.0.0'))throw new ForbiddenException('business_partners is read-only');
        const b=req.body as {partner_number:string;display_name:string;roles:string[]};
        if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!['partner_number','display_name','roles'].includes(k))||typeof b.partner_number!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(b.partner_number)||typeof b.display_name!=='string'||!b.display_name.trim()||[...b.display_name.trim()].length>200||/[\u0000-\u001f\u007f]/.test(b.display_name)||!Array.isArray(b.roles)||!b.roles.length||b.roles.length>2||new Set(b.roles).size!==b.roles.length||b.roles.some(r=>!['customer','supplier'].includes(r)))throw new BadRequestException('Invalid partner: exact number, display_name and unique customer/supplier roles required');
        const id=randomUUID(),version=config.rows[0].version;
        const result=await client.query('INSERT INTO business_partners(tenant_id,id,partner_number,display_name,roles,configuration_version) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,partner_number,display_name,roles,configuration_version,row_version,\'ACTIVE\'::text AS status,0 AS status_version',[tenant,id,b.partner_number,b.display_name.trim(),[...b.roles].sort(),version]);
        await client.query("INSERT INTO partner_audit(tenant_id,id,actor,action,resource_id,configuration_version) VALUES($1,$2,$3,'business_partner.created',$4,$5)",[tenant,randomUUID(),actor,id,version]);
        await client.query('COMMIT');return result.rows[0];
      }
      let page:ReturnType<typeof masterdataQuery>;try{page=masterdataQuery(req.query??{},tenant,'partners');}catch{throw new BadRequestException('Invalid pagination');}
      const rows=await client.query("SELECT p.id,partner_number,display_name,roles,configuration_version,row_version,coalesce(s.status,'ACTIVE') AS status,coalesce(s.version,0) AS status_version FROM business_partners p LEFT JOIN LATERAL(SELECT status,version FROM partner_status_events e WHERE e.tenant_id=p.tenant_id AND e.partner_id=p.id ORDER BY version DESC LIMIT 1)s ON true WHERE p.tenant_id=$1 AND ($2::uuid IS NULL OR p.id>$2) AND ($4::text IS NULL OR (partner_number ILIKE $4 OR display_name ILIKE $4)) AND ($5::text IS NULL OR $5=ANY(roles)) AND ($6='all' OR lower(coalesce(s.status,'ACTIVE'))=$6) ORDER BY p.id LIMIT $3",[tenant,page.after,page.limit+1,page.pattern,page.filter,page.status]);
      const items=rows.rows.slice(0,page.limit);await client.query('COMMIT');return {items,nextCursor:rows.rows.length>page.limit?page.cursor(items.at(-1)!.id):null};
    }catch(error){await client.query('ROLLBACK');if((error as {code?:string}).code==='23505')throw new ConflictException('Partner number already exists');throw error;}finally{client.release();}
  }
  async function partnerDetail(req:Request,write=false,history=false){
    const actor=await authenticate(req),tenant=req.params.tenantId,id=req.params.partnerId;
    if(!uuid.test(tenant)||!id||!uuid.test(id))throw new BadRequestException('Invalid ID');
    const c=await pool.connect();
    try{await c.query('BEGIN');await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);
      if(write)await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[tenant]);
      const member=await c.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor]);
      if(!member.rowCount||(write&&!['admin','editor'].includes(member.rows[0].role)))throw new ForbiddenException();
      const current=await c.query('SELECT id,partner_number,display_name,roles,configuration_version,row_version FROM business_partners WHERE tenant_id=$1 AND id=$2',[tenant,id]);
      if(!current.rowCount)throw new NotFoundException();const row={...current.rows[0],...await partnerState(c,tenant,id)};
      if(write){
        const config=await c.query('SELECT r.version,r.modules FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=$1',[tenant]);
        if(!config.rows[0]?.modules.some((m:{id:string;version:string})=>m.id==='business_partners'&&m.version==='1.0.0'))throw new ForbiddenException('business_partners is read-only');
        const b=req.body as {display_name:string;roles:string[];expectedVersion:number};
        if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!['display_name','roles','expectedVersion'].includes(k))||typeof b.display_name!=='string'||!b.display_name.trim()||[...b.display_name.trim()].length>200||/[\u0000-\u001f\u007f]/.test(b.display_name)||!Array.isArray(b.roles)||!b.roles.length||b.roles.length>2||new Set(b.roles).size!==b.roles.length||b.roles.some(r=>!['customer','supplier'].includes(r))||!Number.isInteger(b.expectedVersion)||b.expectedVersion<1||b.expectedVersion>=2147483647)throw new BadRequestException('Invalid edit');
        if(b.expectedVersion!==row.row_version)throw new ConflictException('Stale expectedVersion');
        const name=b.display_name.trim(),roles=[...b.roles].sort();
        if(name===row.display_name&&JSON.stringify(roles)===JSON.stringify(row.roles))throw new BadRequestException('No changes');
        await c.query('INSERT INTO partner_revisions(tenant_id,resource_id,version,before_name,after_name,before_roles,after_roles,actor,configuration_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[tenant,id,row.row_version+1,row.display_name,name,row.roles,roles,actor,config.rows[0].version]);
        const updated=await c.query('UPDATE business_partners SET display_name=$3,roles=$4,row_version=row_version+1 WHERE tenant_id=$1 AND id=$2 AND row_version=$5 RETURNING id,partner_number,display_name,roles,configuration_version,row_version',[tenant,id,name,roles,b.expectedVersion]);
        if(!updated.rowCount)throw new ConflictException('Stale expectedVersion');await c.query('COMMIT');return {...updated.rows[0],status:row.status,status_version:row.status_version};
      }
      if(history){const q=req.query??{};if(Object.keys(q).some(k=>!['afterVersion','limit'].includes(k))||Object.values(q).some(v=>typeof v!=='string'||!/^[1-9][0-9]*$/.test(v as string))||Number(q.afterVersion??1)>2147483647||Number(q.limit??50)>50)throw new BadRequestException('Invalid history pagination');
        const limit=Number(q.limit??50),after=Number(q.afterVersion??1);const result=await c.query('SELECT version,before_name,after_name,before_roles,after_roles,actor,configuration_version,created_at FROM partner_revisions WHERE tenant_id=$1 AND resource_id=$2 AND version>$3 ORDER BY version LIMIT $4',[tenant,id,after,limit+1]);
        const items=result.rows.slice(0,limit);await c.query('COMMIT');return {items,nextVersion:result.rows.length>limit?items.at(-1)!.version:null};
      }
      if(Object.keys(req.query??{}).length)throw new BadRequestException('Unexpected query');await c.query('COMMIT');return row;
    }catch(error){await c.query('ROLLBACK');throw error;}finally{c.release();}
  }
  class PartnerApi {status(req:Request){return partnerStatus(pool,authenticate,req,true);}statusHistory(req:Request){return partnerStatus(pool,authenticate,req,false);}list(req:Request){return partners(req,false);}create(req:Request){return partners(req,true);}detail(req:Request){return partnerDetail(req);}edit(req:Request){return partnerDetail(req,true);}history(req:Request){return partnerDetail(req,false,true);}}
  for(const [method,decorator,path] of [['status',Post,':partnerId/status'],['statusHistory',Get,':partnerId/status-history'],['detail',Get,':partnerId'],['edit',Patch,':partnerId'],['history',Get,':partnerId/history']] as const){decorator(path)(PartnerApi.prototype,method,Object.getOwnPropertyDescriptor(PartnerApi.prototype,method)!);Req()(PartnerApi.prototype,method,0);}
  Controller('tenants/:tenantId/business-partners')(PartnerApi);
  for(const [method,decorator] of [['list',Get],['create',Post]] as const){decorator()(PartnerApi.prototype,method,Object.getOwnPropertyDescriptor(PartnerApi.prototype,method)!);Req()(PartnerApi.prototype,method,0);}
  class AppModule { async onModuleDestroy() { await pool.end(); } }
  Module({ controllers: [Api,ConfigurationApi,MembershipApi,MeApi,PartnerApi,purchaseFlowController(pool,authenticate),documentFlowController(pool,authenticate),salesOverviewController(pool,authenticate),purchasingOverviewController(pool,authenticate),receiptController(pool,authenticate),purchaseServiceController(pool,authenticate),purchasingController(pool,authenticate),purchaseEditController(pool,authenticate),billingController(pool,authenticate),approvalController(pool,authenticate),performanceController(pool,authenticate),...orderControllers(pool,authenticate),productController(pool,authenticate),quoteController(pool,authenticate)] })(AppModule);
  const app=await NestFactory.create<import('@nestjs/platform-express').NestExpressApplication>(AppModule, { logger: false, bodyParser:false });
  app.use((req:any,res:any,next:()=>void)=>{
    requestTelemetry(req,res,()=>typeof req.route?.path==='string'?req.route.path:(['/health/live','/health/ready'].includes(req.url?.split('?')[0])?req.url.split('?')[0]:'unmatched'),options.requestLog);next();
  });
  app.use((_req:unknown,res:{setHeader:(name:string,value:string)=>void},next:()=>void)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('Pragma','no-cache');res.setHeader('Expires','0');res.setHeader('X-Content-Type-Options','nosniff');next();
  });
  const originalClose=app.close.bind(app);
  const lifecycle=shutdownFor(app.getHttpServer(),{cleanup:originalClose});
  app.close=async()=>{await lifecycle.stop();};
  app.use(async(req:any,res:any,next:()=>void)=>{
    const url=new URL(req.url,'http://localhost');
    if(lifecycle.draining&&!['/health/live','/health/ready'].includes(url.pathname))return res.status(503).json({error:'unavailable'});
    if(!['/health/live','/health/ready'].includes(url.pathname))return next();
    if(req.method!=='GET'){res.setHeader('Allow','GET');return res.status(405).json({error:'method_not_allowed'});}
    if(url.search)return res.status(400).json({error:'invalid_request'});
    const ready=url.pathname==='/health/live'||(!lifecycle.draining&&await databaseReady()&&!lifecycle.draining);
    return res.status(ready?200:503).json({status:ready?'ok':'unavailable'});
  });
  app.use((req:any,res:any,next:()=>void)=>{
    const hasBody=req.headers['transfer-encoding']!==undefined||Number(req.headers['content-length']??0)>0;
    if(hasBody&&!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']??''))return res.status(415).json({error:'unsupported_media_type'});
    next();
  });
  app.useBodyParser('json',{limit:MAX_JSON_BODY,strict:true,inflate:false});
  app.use((error:any,_req:any,res:any,next:(error:any)=>void)=>{
    const status=error.type==='entity.too.large'?413:error.type==='encoding.unsupported'||error.type==='charset.unsupported'?415:400;
    if(res.headersSent||res.destroyed)return;res.status(status).json({error:status===413?'too_large':status===415?'unsupported_media_type':'invalid_request'});
  });
  configureHttpServer(app.getHttpServer(),options.httpTimeouts);
  return app;
}
