import {BadRequestException,ConflictException,Controller,ForbiddenException,NotFoundException,Get,Post,Patch,Req} from '@nestjs/common';
import {productStatus} from './product-status.js';
import {randomUUID} from 'node:crypto';
import {unitCompatible} from './product-units.js';
import type {Pool} from 'pg';
import {discoveryQuery,discoveryCursor} from './discovery.js';
import {masterdataQuery} from './masterdata-search.js';
type Request={headers:Record<string,string|undefined>;params:{tenantId:string;productId?:string};query?:Record<string,unknown>;body?:unknown};
export function productController(pool:Pool,authenticate:(req:Request)=>Promise<string>){
 async function execute(req:Request,write:boolean,edit=false,history=false){
  const actor=await authenticate(req),tenant=req.params.tenantId;
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenant))throw new BadRequestException('Invalid tenant ID');
  const c=await pool.connect();try{
   await c.query(write?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);
   if(write)await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[tenant]);
   const member=await c.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor]);
   if(!member.rowCount||(write&&!['admin','editor'].includes(member.rows[0].role)))throw new ForbiddenException();
   if(edit||history){
    const id=req.params.productId;if(!id||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))throw new BadRequestException();
    const current=await c.query('SELECT id,product_number,name,kind,base_unit,configuration_version,row_version FROM products WHERE tenant_id=$1 AND id=$2',[tenant,id]);if(!current.rowCount)throw new NotFoundException();const row=current.rows[0];
    if(edit){
     const config=await c.query('SELECT r.version,r.modules FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=$1',[tenant]);
     if(!config.rows[0]?.modules.some((m:{id:string;version:string})=>m.id==='products'&&m.version==='1.0.0'))throw new ForbiddenException('products is read-only');
     if(Object.keys(req.query??{}).length||!validProductEdit(req.body))throw new BadRequestException('Invalid product edit');const b=req.body;
     if(b.expectedVersion!==row.row_version)throw new ConflictException('Stale expectedVersion');if(b.name===row.name)throw new BadRequestException('No changes');
     await c.query('INSERT INTO product_revisions(tenant_id,resource_id,version,before_name,after_name,actor,configuration_version) VALUES($1,$2,$3,$4,$5,$6,$7)',[tenant,id,row.row_version+1,row.name,b.name,actor,config.rows[0].version]);
     const r=await c.query('UPDATE products SET name=$3,row_version=row_version+1 WHERE tenant_id=$1 AND id=$2 AND row_version=$4 RETURNING id,product_number,name,kind,base_unit,configuration_version,row_version',[tenant,id,b.name,b.expectedVersion]);if(!r.rowCount)throw new ConflictException('Stale expectedVersion');await c.query('COMMIT');return r.rows[0];
    }
    const q=req.query??{};if(Object.keys(q).some(k=>!['afterVersion','limit'].includes(k))||Object.values(q).some(v=>typeof v!=='string'||!/^[1-9][0-9]*$/.test(v as string))||Number(q.afterVersion??1)>2147483647||Number(q.limit??50)>50)throw new BadRequestException('Invalid history pagination');
    const limit=Number(q.limit??50),after=Number(q.afterVersion??1);const r=await c.query('SELECT version,before_name,after_name,actor,configuration_version,created_at FROM product_revisions WHERE tenant_id=$1 AND resource_id=$2 AND version>$3 ORDER BY version LIMIT $4',[tenant,id,after,limit+1]);const items=r.rows.slice(0,limit);await c.query('COMMIT');return {items,nextVersion:r.rows.length>limit?items.at(-1)!.version:null};
   }
   if(write){
    const config=await c.query('SELECT r.version,r.modules FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=$1',[tenant]);
    if(!config.rows[0]?.modules.some((m:{id:string;version:string})=>m.id==='products'&&m.version==='1.0.0'))throw new ForbiddenException('products is read-only');
    const b=req.body as {product_number:string;name:string;kind:string;base_unit:string};
    if(!validProduct(b))throw new BadRequestException('Invalid product');
    const id=randomUUID(),version=config.rows[0].version;
    const r=await c.query('INSERT INTO products(tenant_id,id,product_number,name,kind,base_unit,configuration_version) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,product_number,name,kind,base_unit,configuration_version,row_version',[tenant,id,b.product_number,b.name.trim(),b.kind,b.base_unit,version]);
    await c.query("INSERT INTO product_audit(tenant_id,id,actor,action,resource_id,configuration_version) VALUES($1,$2,$3,'product.created',$4,$5)",[tenant,randomUUID(),actor,id,version]);
    await c.query('COMMIT');return r.rows[0];
   }
   if(req.params.productId){if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.productId)||Object.keys(req.query??{}).length)throw new BadRequestException();const r=await c.query('SELECT id,product_number,name,kind,base_unit,configuration_version,row_version FROM products WHERE tenant_id=$1 AND id=$2',[tenant,req.params.productId]);if(!r.rowCount)throw new NotFoundException();await c.query('COMMIT');return r.rows[0];}
   let page:ReturnType<typeof masterdataQuery>;try{page=masterdataQuery(req.query??{},tenant,'products');}catch{throw new BadRequestException('Invalid pagination');}
   const r=await c.query("SELECT id,product_number,name,kind,base_unit,configuration_version,row_version,coalesce(s.status,'ACTIVE') AS status,coalesce(s.version,0) AS status_version FROM products p LEFT JOIN LATERAL(SELECT status,version FROM product_status_events e WHERE e.tenant_id=p.tenant_id AND e.product_id=p.id ORDER BY version DESC LIMIT 1)s ON true WHERE p.tenant_id=$1 AND ($2::uuid IS NULL OR id>$2) AND ($4::text IS NULL OR (product_number ILIKE $4 OR name ILIKE $4)) AND ($5::text IS NULL OR kind=$5) AND ($6='all' OR coalesce(s.status,'ACTIVE')=upper($6)) ORDER BY id LIMIT $3",[tenant,page.after,page.limit+1,page.pattern,page.filter,page.status]);
   const items=r.rows.slice(0,page.limit);await c.query('COMMIT');return {items,nextCursor:r.rows.length>page.limit?page.cursor(items.at(-1)!.id):null};
  }catch(error){await c.query('ROLLBACK');if((error as {code?:string}).code==='23505')throw new ConflictException('Product number already exists');throw error;}finally{c.release();}
 }
 class ProductsApi{status(req:Request){return productStatus(pool,authenticate,req,true);}statusHistory(req:Request){return productStatus(pool,authenticate,req,false);}edit(req:Request){return execute(req,true,true);}history(req:Request){return execute(req,false,false,true);}list(req:Request){return execute(req,false);}create(req:Request){return execute(req,true);}detail(req:Request){return execute(req,false);}}
 Controller('tenants/:tenantId/products')(ProductsApi);
 for(const [method,decorator,path] of [['status',Post,':productId/status'],['statusHistory',Get,':productId/status-history'],['edit',Patch,':productId'],['history',Get,':productId/history']] as const){decorator(path)(ProductsApi.prototype,method,Object.getOwnPropertyDescriptor(ProductsApi.prototype,method)!);Req()(ProductsApi.prototype,method,0);}
 Get(':productId')(ProductsApi.prototype,'detail',Object.getOwnPropertyDescriptor(ProductsApi.prototype,'detail')!);Req()(ProductsApi.prototype,'detail',0);
 for(const [method,decorator] of [['list',Get],['create',Post]] as const){decorator()(ProductsApi.prototype,method,Object.getOwnPropertyDescriptor(ProductsApi.prototype,method)!);Req()(ProductsApi.prototype,method,0);}
 return ProductsApi;
}
export function validProduct(value:unknown):value is {product_number:string;name:string;kind:'goods'|'service';base_unit:'EA'|'HUR'|'DAY'}{
 const b=value as Record<string,unknown>;
 return !!b&&typeof b==='object'&&!Array.isArray(b)&&!Object.keys(b).some(k=>!['product_number','name','kind','base_unit'].includes(k))&&typeof b.product_number==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(b.product_number)&&typeof b.name==='string'&&!!b.name.trim()&&[...b.name.trim()].length<=200&&!/[\u0000-\u001f\u007f]/.test(b.name)&&unitCompatible(b.kind,b.base_unit);
}
export function validProductEdit(value:unknown):value is {expectedVersion:number;name:string}{const b=value as Record<string,unknown>;return !!b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).length===2&&Object.keys(b).every(k=>['expectedVersion','name'].includes(k))&&Number.isSafeInteger(b.expectedVersion)&&Number(b.expectedVersion)>=1&&Number(b.expectedVersion)<2147483647&&typeof b.name==='string'&&!!b.name.trim()&&[...b.name].length<=200&&!/[\u0000-\u001f\u007f]/.test(b.name);}

