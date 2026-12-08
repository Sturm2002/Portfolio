import {BadRequestException,ConflictException,Controller,ForbiddenException,Get,NotFoundException,Post,Patch,Req} from '@nestjs/common';
import {partnerState} from './partner-status.js';
import {productState} from './product-status.js';
import {randomUUID} from 'node:crypto';
import type {Pool} from 'pg';
import {calculateQuote} from './quote-money.js';
import {resolveModules} from './capabilities.js';
import {tenantUuid} from './workspace.js';
import {documentQuery} from './document-search.js';
type Request={headers:Record<string,string|undefined>;params:{tenantId:string;quoteId?:string;version?:string};query?:Record<string,unknown>;body?:unknown};
export function validQuote(value:unknown){
 const b=value as Record<string,any>;if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!['quote_number','legal_entity_id','customer_id','currency','lines'].includes(k))||typeof b.quote_number!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(b.quote_number)||typeof b.legal_entity_id!=='string'||!tenantUuid.test(b.legal_entity_id)||typeof b.customer_id!=='string'||!tenantUuid.test(b.customer_id)||!Array.isArray(b.lines)||b.lines.some((l:any)=>!l||typeof l!=='object'||Array.isArray(l)||Object.keys(l).some(k=>!['product_id','quantity','unit_price'].includes(k))||typeof l.product_id!=='string'||!tenantUuid.test(l.product_id)))throw new BadRequestException('Invalid quotation');
 try{return {body:b,calculated:calculateQuote(b.currency,b.lines.map((l:any)=>({quantity:l.quantity,unit_price:l.unit_price})))};}catch{throw new BadRequestException('Invalid decimal, currency or line count');}
}
export function quoteController(pool:Pool,authenticate:(req:Request)=>Promise<string>){
 async function execute(req:Request,write=false,editing=false,history=false,releasing=false){
  const actor=await authenticate(req),tenant=req.params.tenantId,id=req.params.quoteId;if(!tenantUuid.test(tenant)||(id!==undefined&&!tenantUuid.test(id)))throw new BadRequestException('Invalid ID');
  const c=await pool.connect();try{
   await c.query(write?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);if(write)await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[tenant]);
   const member=await c.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor]);if(!member.rowCount||(write&&!['admin','editor'].includes(member.rows[0].role)))throw new ForbiddenException();
   async function detail(quoteId:string){const r=await c.query('SELECT id,quote_number,legal_entity_id,customer_id,issuer_snapshot,customer_snapshot,currency,total_net,calculation_version,configuration_version,created_at,row_version FROM sales_quotes WHERE tenant_id=$1 AND id=$2',[tenant,quoteId]);if(!r.rowCount)throw new NotFoundException();const lines=await c.query('SELECT position,product_id,product_snapshot,quantity,unit_price,line_total FROM sales_quote_lines WHERE tenant_id=$1 AND quote_id=$2 ORDER BY position',[tenant,quoteId]);const lifecycle=await c.query('SELECT id,content_version,actor,configuration_version,created_at FROM quote_releases WHERE tenant_id=$1 AND quote_id=$2',[tenant,quoteId]);const original={...r.rows[0],can_release:member.rows[0].role==='admin',status:lifecycle.rowCount?'RELEASED':'DRAFT',release:lifecycle.rows[0]??null,row_version:1,effective_configuration_version:r.rows[0].configuration_version,lines:lines.rows};
    const version=req.params.version===undefined?r.rows[0].row_version:Number(req.params.version);if(!Number.isSafeInteger(version)||version<1||version>2147483647)throw new BadRequestException('Invalid version');
    if(version===1)return original;
    const revision=await c.query('SELECT snapshot,version,actor,configuration_version,created_at FROM quote_revisions WHERE tenant_id=$1 AND quote_id=$2 AND version=$3',[tenant,quoteId,version]);if(!revision.rowCount)throw new NotFoundException();const v=revision.rows[0];return {...original,...v.snapshot,row_version:v.version,effective_configuration_version:v.configuration_version,edited_by:v.actor,edited_at:v.created_at};}
   if(write){
    const config=await c.query('SELECT r.version,r.modules FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=$1',[tenant]);const release=config.rows[0];
    try{if(!release||!resolveModules(release.modules).some(m=>m.id==='sales_quotes'&&m.version==='1.0.0'))throw Error();}catch{throw new ForbiddenException('sales_quotes is read-only');}
    if(releasing){
     if(member.rows[0].role!=='admin')throw new ForbiddenException();
     const b=req.body as any;if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>k!=='expectedVersion')||!Number.isSafeInteger(b.expectedVersion)||b.expectedVersion<1||b.expectedVersion>2147483647)throw new BadRequestException('Invalid release');
     const current=await detail(id!);if(current.status!=='DRAFT'||current.row_version!==b.expectedVersion)throw new ConflictException('Stale or released quote');
     await c.query('INSERT INTO quote_releases(tenant_id,quote_id,id,content_version,snapshot,actor,configuration_version) VALUES($1,$2,$3,$4,$5,$6,$7)',[tenant,id,randomUUID(),current.row_version,JSON.stringify(current),actor,release.version]);const result=await detail(id!);await c.query('COMMIT');return result;
    }
    if(editing){
     const current=await detail(id!);if(current.status!=='DRAFT')throw new ConflictException('Quote is internally released');const input=req.body as any;
     if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['expectedVersion','lines'].includes(k))||!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<1||input.expectedVersion>=2147483647)throw new BadRequestException('Invalid edit');
     if(input.expectedVersion!==current.row_version)throw new ConflictException('Stale quote version');
     const {body:b,calculated}=validQuote({quote_number:current.quote_number,legal_entity_id:current.legal_entity_id,customer_id:current.customer_id,currency:current.currency,lines:input.lines});
     const fixed=(s:string)=>{const [whole,decimal='']=s.split('.');return BigInt(whole)*1000000n+BigInt(decimal.padEnd(6,'0'));};
     for(const productId of new Set<string>(b.lines.map((l:any)=>String(l.product_id).toLowerCase()))){if((await productState(c,tenant,productId)).status==='ACTIVE')continue;const old=current.lines.filter((l:any)=>l.product_id.toLowerCase()===productId),next=b.lines.filter((l:any)=>l.product_id.toLowerCase()===productId);if(next.length>old.length||next.reduce((n:bigint,l:any)=>n+fixed(l.quantity),0n)>old.reduce((n:bigint,l:any)=>n+fixed(l.quantity),0n))throw new ConflictException('Inactive product: retain/reduce existing positions only');}
     const original=await c.query('SELECT product_id,product_snapshot FROM sales_quote_lines WHERE tenant_id=$1 AND quote_id=$2',[tenant,id]);
      const snapshots=new Map<string,any>();for(const l of [...original.rows,...current.lines])if(!snapshots.has(l.product_id))snapshots.set(l.product_id,l.product_snapshot);
     const lines=[];for(let i=0;i<b.lines.length;i++){const l=b.lines[i];let snapshot=snapshots.get(l.product_id);if(!snapshot){const p=await c.query('SELECT id,product_number,name,kind,base_unit FROM products WHERE tenant_id=$1 AND id=$2',[tenant,l.product_id]);if(!p.rowCount)throw new BadRequestException('Invalid product');snapshot=p.rows[0];snapshots.set(l.product_id,snapshot);}lines.push({position:i+1,product_id:l.product_id,product_snapshot:snapshot,...calculated.lines[i]});}
     const logical=(ls:any[])=>JSON.stringify(ls.map(l=>[l.product_id,l.quantity,l.unit_price]));if(logical(lines)===logical(current.lines))throw new BadRequestException('No changes');
     const snapshot={issuer_snapshot:current.issuer_snapshot,customer_snapshot:current.customer_snapshot,currency:current.currency,total_net:calculated.total_net,calculation_version:calculated.calculation_version,lines};
     await c.query('INSERT INTO quote_revisions(tenant_id,quote_id,version,snapshot,actor,configuration_version) VALUES($1,$2,$3,$4,$5,$6)',[tenant,id,current.row_version+1,JSON.stringify(snapshot),actor,release.version]);
     await c.query('UPDATE sales_quotes SET row_version=$3 WHERE tenant_id=$1 AND id=$2',[tenant,id,current.row_version+1]);const result=await detail(id!);await c.query('COMMIT');return result;
    }
    const {body:b,calculated}=validQuote(req.body);
    const issuer=await c.query('SELECT id,name FROM legal_entities WHERE tenant_id=$1 AND id=$2',[tenant,b.legal_entity_id]);
    const customer=await c.query("SELECT id,partner_number,display_name,row_version FROM business_partners WHERE tenant_id=$1 AND id=$2 AND 'customer'=ANY(roles)",[tenant,b.customer_id]);
    if(!issuer.rowCount||!customer.rowCount)throw new BadRequestException('Invalid issuer or customer');
    if((await partnerState(c,tenant,b.customer_id)).status!=='ACTIVE')throw new ConflictException('Customer inactive');
    const products=[];for(const line of b.lines){if((await productState(c,tenant,line.product_id)).status!=='ACTIVE')throw new ConflictException('Product inactive');const p=await c.query('SELECT id,product_number,name,kind,base_unit FROM products WHERE tenant_id=$1 AND id=$2',[tenant,line.product_id]);if(!p.rowCount)throw new BadRequestException('Invalid product');products.push(p.rows[0]);}
    const quoteId=randomUUID();await c.query('INSERT INTO sales_quotes(tenant_id,id,quote_number,legal_entity_id,customer_id,issuer_snapshot,customer_snapshot,currency,total_net,calculation_version,configuration_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[tenant,quoteId,b.quote_number,b.legal_entity_id,b.customer_id,JSON.stringify(issuer.rows[0]),JSON.stringify(customer.rows[0]),b.currency,calculated.total_net,calculated.calculation_version,release.version]);
    for(let i=0;i<calculated.lines.length;i++){const l=calculated.lines[i];await c.query('INSERT INTO sales_quote_lines(tenant_id,quote_id,position,product_id,product_snapshot,quantity,unit_price,line_total) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[tenant,quoteId,i+1,b.lines[i].product_id,JSON.stringify(products[i]),l.quantity,l.unit_price,l.line_total]);}
    await c.query("INSERT INTO sales_quote_audit(tenant_id,id,actor,action,resource_id,configuration_version) VALUES($1,$2,$3,'sales_quote.created',$4,$5)",[tenant,randomUUID(),actor,quoteId,release.version]);
    const result=await detail(quoteId);await c.query('COMMIT');return result;
   }
   if(history){await detail(id!);const query=req.query??{};if(Object.keys(query).some(k=>!['limit','cursor'].includes(k)))throw new BadRequestException();const limit=Number(query.limit??50),after=Number(query.cursor??0);if(!Number.isInteger(limit)||limit<1||limit>50||!Number.isInteger(after)||after<0||after>2147483647||![query.limit??'50',query.cursor??'0'].every(v=>typeof v==='string'&&/^(0|[1-9][0-9]*)$/.test(v)))throw new BadRequestException();const versions=await c.query("SELECT 1 AS row_version,NULL::text AS actor,configuration_version,created_at FROM sales_quotes WHERE tenant_id=$1 AND id=$2 AND 1>$3 UNION ALL SELECT version,actor,configuration_version,created_at FROM quote_revisions WHERE tenant_id=$1 AND quote_id=$2 AND version>$3 ORDER BY row_version LIMIT $4",[tenant,id,after,limit+1]);const items=versions.rows.slice(0,limit);await c.query('COMMIT');return {items,nextCursor:versions.rows.length>limit?String(items.at(-1)!.row_version):null};}
   if(id){if(Object.keys(req.query??{}).length)throw new BadRequestException('Unexpected query');const r=await detail(id);await c.query('COMMIT');return r;}
   let page;try{page=documentQuery(req.query??{},tenant,'sales-quotes');}catch{throw new BadRequestException('Invalid pagination');}
   const r=await c.query("SELECT q.id FROM sales_quotes q WHERE q.tenant_id=$1 AND ($2::uuid IS NULL OR q.id>$2) AND ($4::text IS NULL OR q.quote_number ILIKE $4) AND ($5::uuid IS NULL OR q.customer_id=$5) AND ($6::text IS NULL OR CASE WHEN EXISTS(SELECT FROM quote_releases r WHERE r.tenant_id=q.tenant_id AND r.quote_id=q.id) THEN 'RELEASED' ELSE 'DRAFT' END=$6) ORDER BY q.id LIMIT $3",[tenant,page.after,page.limit+1,page.pattern,page.partner,page.status]);const items=[];for(const row of r.rows.slice(0,page.limit))items.push({...row,...await detail(row.id)});await c.query('COMMIT');return {items,nextCursor:r.rows.length>page.limit?page.cursor(items.at(-1)!.id):null};
  }catch(error){await c.query('ROLLBACK');if((error as {code?:string}).code==='23505')throw new ConflictException('Quote number already exists');throw error;}finally{c.release();}
 }
 class QuotesApi{release(req:Request){return execute(req,true,false,false,true);}list(req:Request){return execute(req);}create(req:Request){return execute(req,true);}detail(req:Request){return execute(req);}edit(req:Request){return execute(req,true,true);}version(req:Request){return execute(req);}history(req:Request){return execute(req,false,false,true);}}
 Controller('tenants/:tenantId/sales-quotes')(QuotesApi);for(const [method,decorator,path] of [['release',Post,':quoteId/release'],['list',Get,''],['create',Post,''],['detail',Get,':quoteId'],['edit',Patch,':quoteId'],['history',Get,':quoteId/versions'],['version',Get,':quoteId/versions/:version']] as const){decorator(path)(QuotesApi.prototype,method,Object.getOwnPropertyDescriptor(QuotesApi.prototype,method)!);Req()(QuotesApi.prototype,method,0);}return QuotesApi;
}
