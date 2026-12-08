import {BadRequestException,ConflictException,Controller,ForbiddenException,Get,NotFoundException,Post,Req} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {tenantUuid} from './workspace.js';
import {resolveModules} from './capabilities.js';
import {documentQuery} from './document-search.js';
export async function orderDetail(c:PoolClient,tenant:string,id:string){
 const r=await c.query('SELECT id,order_number,current_status AS status,current_status_version,source_quote_id,source_quote_version,source_release_id,snapshot,configuration_version,created_at FROM sales_orders WHERE tenant_id=$1 AND id=$2',[tenant,id]);if(!r.rowCount)throw new NotFoundException();
 const {snapshot,...row}=r.rows[0];const lines=await c.query('SELECT position,product_id,product_snapshot,quantity,unit_price,line_total FROM sales_order_lines WHERE tenant_id=$1 AND order_id=$2 ORDER BY position',[tenant,id]);
 return {quote_number:snapshot.quote_number,legal_entity_id:snapshot.legal_entity_id,customer_id:snapshot.customer_id,issuer_snapshot:snapshot.issuer_snapshot,customer_snapshot:snapshot.customer_snapshot,currency:snapshot.currency,total_net:snapshot.total_net,calculation_version:snapshot.calculation_version,source_quote_creation_configuration_version:snapshot.configuration_version,source_quote_effective_configuration_version:snapshot.effective_configuration_version,...row,lines:lines.rows};
}
export function orderControllers(pool:Pool,authenticate:(req:any)=>Promise<string>){
 async function execute(req:any,convert=false){
  const actor=await authenticate(req),tenant=req.params.tenantId,id=convert?req.params.quoteId:req.params.orderId;
  if(!tenantUuid.test(tenant)||(id!==undefined&&!tenantUuid.test(id)))throw new BadRequestException('Invalid ID');
  const c=await pool.connect();try{await c.query(convert?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);if(convert)await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[tenant]);
   const member=await c.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor]);if(!member.rowCount||(convert&&!['admin','editor'].includes(member.rows[0].role)))throw new ForbiddenException();
   if(convert){
    const config=await c.query('SELECT r.version,r.modules FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=$1',[tenant]);const release=config.rows[0];try{if(!release||!resolveModules(release.modules).some(m=>m.id==='sales_orders'))throw Error();}catch{throw new ForbiddenException('sales_orders is read-only');}
    const b=req.body;if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!['expectedVersion','order_number'].includes(k))||!Number.isSafeInteger(b.expectedVersion)||b.expectedVersion<1||b.expectedVersion>2147483647||typeof b.order_number!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(b.order_number))throw new BadRequestException('Invalid conversion');
    const source=await c.query('SELECT id,content_version,snapshot FROM quote_releases WHERE tenant_id=$1 AND quote_id=$2',[tenant,id]);if(!source.rowCount){const q=await c.query('SELECT 1 FROM sales_quotes WHERE tenant_id=$1 AND id=$2',[tenant,id]);if(!q.rowCount)throw new NotFoundException();throw new ConflictException('Internal release required');}const s=source.rows[0];if(s.content_version!==b.expectedVersion)throw new ConflictException('Stale source version');
    const existing=await c.query('SELECT id,order_number FROM sales_orders WHERE tenant_id=$1 AND source_quote_id=$2',[tenant,id]);let orderId=existing.rows[0]?.id;
    if(orderId){if(existing.rows[0].order_number!==b.order_number)throw new ConflictException('Quote already converted with a different number');}
    else{orderId=randomUUID();await c.query('INSERT INTO sales_orders(tenant_id,id,order_number,source_quote_id,source_quote_version,source_release_id,snapshot,configuration_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[tenant,orderId,b.order_number,id,s.content_version,s.id,JSON.stringify(s.snapshot),release.version]);for(const l of s.snapshot.lines)await c.query('INSERT INTO sales_order_lines(tenant_id,order_id,position,product_id,product_snapshot,quantity,unit_price,line_total) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[tenant,orderId,l.position,l.product_id,JSON.stringify(l.product_snapshot),l.quantity,l.unit_price,l.line_total]);await c.query("INSERT INTO sales_order_audit(tenant_id,id,actor,action,resource_id,configuration_version) VALUES($1,$2,$3,'sales_order.created',$4,$5)",[tenant,randomUUID(),actor,orderId,release.version]);}
    const result=await orderDetail(c,tenant,orderId);await c.query('COMMIT');return result;
   }
   if(id){if(Object.keys(req.query??{}).length)throw new BadRequestException();const r=await orderDetail(c,tenant,id);await c.query('COMMIT');return r;}
   let page;try{page=documentQuery(req.query??{},tenant,'sales-orders');}catch{throw new BadRequestException('Invalid pagination');}const r=await c.query("SELECT id FROM sales_orders WHERE tenant_id=$1 AND ($2::uuid IS NULL OR id>$2) AND ($3::text IS NULL OR order_number ILIKE $3 ESCAPE '\\') AND ($4::uuid IS NULL OR snapshot->>'customer_id'=$4::text) AND ($5::text IS NULL OR current_status=$5) ORDER BY id LIMIT $6",[tenant,page.after,page.pattern,page.partner,page.status,page.limit+1]);const items=[];for(const row of r.rows.slice(0,page.limit))items.push(await orderDetail(c,tenant,row.id));await c.query('COMMIT');return {items,nextCursor:r.rows.length>page.limit?page.cursor(items.at(-1)!.id):null};
  }catch(error){await c.query('ROLLBACK');if((error as any).code==='23505')throw new ConflictException('Order number or source already exists');throw error;}finally{c.release();}
 }
 async function lifecycle(req:any,command:'confirm'|'cancel'|'history'){
  const actor=await authenticate(req),tenant=req.params.tenantId,id=req.params.orderId;
  if(!tenantUuid.test(tenant)||!tenantUuid.test(id))throw new BadRequestException('Invalid ID');
  const c=await pool.connect();try{
   await c.query('BEGIN');await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);
   if(command!=='history')await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[tenant]);
   const member=await c.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor]);
   if(!member.rowCount||(command!=='history'&&member.rows[0].role!=='admin'))throw new ForbiddenException();
   let config:any;
   if(command!=='history'){
    config=(await c.query('SELECT r.version,r.modules FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=$1',[tenant])).rows[0];
    try{if(!config||!resolveModules(config.modules).some(m=>m.id==='sales_orders'))throw Error();}catch{throw new ForbiddenException('sales_orders is read-only');}
   }
   const current=await orderDetail(c,tenant,id);
   if(command==='history'){
    const q=req.query??{};if(Object.keys(q).some(k=>!['limit','cursor'].includes(k))||q.limit!==undefined&&(typeof q.limit!=='string'||!/^([1-9]|[1-4][0-9]|50)$/.test(q.limit))||q.cursor!==undefined&&(typeof q.cursor!=='string'||!/^[1-9][0-9]{0,9}$/.test(q.cursor)||Number(q.cursor)>2147483647))throw new BadRequestException('Invalid pagination');
    const limit=Number(q.limit??50),rows=(await c.query('SELECT * FROM order_status_events WHERE tenant_id=$1 AND order_id=$2 AND next_version>$3 ORDER BY next_version LIMIT $4',[tenant,id,Number(q.cursor??0),limit+1])).rows;
    await c.query('COMMIT');return {items:rows.slice(0,limit),nextCursor:rows.length>limit?String(rows[limit-1].next_version):null};
   }
   const b=req.body;
   if(Object.keys(req.query??{}).length||!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!['expectedStatusVersion','request_id',...(command==='cancel'?['reason']:[])].includes(k))||!Number.isSafeInteger(b.expectedStatusVersion)||b.expectedStatusVersion<0||b.expectedStatusVersion>2147483646||typeof b.request_id!=='string'||!tenantUuid.test(b.request_id)||(command==='cancel'&&(typeof b.reason!=='string'||b.reason.length>500||!b.reason.trim()||/[\u0000-\u001f\u007f-\u009f]/.test(b.reason))))throw new BadRequestException('Invalid status command');
   const payload={expectedStatusVersion:b.expectedStatusVersion,request_id:b.request_id.toLowerCase(),command,...(command==='cancel'?{reason:b.reason}:{})};
   const existing=await c.query('SELECT *,payload=$4::jsonb AS matches FROM order_status_events WHERE tenant_id=$1 AND order_id=$2 AND request_id=$3',[tenant,id,b.request_id,JSON.stringify(payload)]);
   if(existing.rowCount){const {matches,...event}=existing.rows[0];if(!matches)throw new ConflictException('Request ID already used');await c.query('COMMIT');return {event,current};}
   if(current.current_status_version!==b.expectedStatusVersion)throw new ConflictException('Stale status version');
   if(!(command==='confirm'?current.status==='DRAFT':['DRAFT','CONFIRMED'].includes(current.status)))throw new ConflictException('Illegal status transition');
   if(command==='cancel'&&(await c.query("SELECT 1 FROM service_performance_events WHERE tenant_id=$1 AND order_id=$2 GROUP BY line_position HAVING sum(CASE WHEN command='RECORD' THEN quantity ELSE -quantity END)>0",[tenant,id])).rowCount)throw new ConflictException('Service performance must be fully reversed before cancellation');
   const event=(await c.query('INSERT INTO order_status_events(tenant_id,order_id,id,request_id,actor,old_status,new_status,prior_version,next_version,reason,configuration_version,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',[tenant,id,randomUUID(),b.request_id,actor,current.status,command==='confirm'?'CONFIRMED':'CANCELLED',b.expectedStatusVersion,b.expectedStatusVersion+1,command==='cancel'?b.reason:null,config.version,JSON.stringify(payload)])).rows[0];
   await c.query('UPDATE sales_orders SET current_status=$3,current_status_version=$4 WHERE tenant_id=$1 AND id=$2',[tenant,id,event.new_status,event.next_version]);
   const result=await orderDetail(c,tenant,id);await c.query('COMMIT');return {event,current:result};
  }catch(error){await c.query('ROLLBACK');throw error;}finally{c.release();}
 }
 class Status{confirm(req:any){return lifecycle(req,'confirm');}cancel(req:any){return lifecycle(req,'cancel');}history(req:any){return lifecycle(req,'history');}}
 Controller('tenants/:tenantId/sales-orders/:orderId')(Status);
 for(const [method,path] of [['confirm','confirm'],['cancel','cancel'],['history','status-history']] as const){(method==='history'?Get:Post)(path)(Status.prototype,method,Object.getOwnPropertyDescriptor(Status.prototype,method)!);Req()(Status.prototype,method,0);}
 class Orders{list(req:any){return execute(req);}detail(req:any){return execute(req);}}
 Controller('tenants/:tenantId/sales-orders')(Orders);for(const [method,path] of [['list',''],['detail',':orderId']] as const){Get(path)(Orders.prototype,method,Object.getOwnPropertyDescriptor(Orders.prototype,method)!);Req()(Orders.prototype,method,0);}
 class Convert{create(req:any){return execute(req,true);}}
 Controller('tenants/:tenantId/sales-quotes/:quoteId/order-draft')(Convert);Post()(Convert.prototype,'create',Object.getOwnPropertyDescriptor(Convert.prototype,'create')!);Req()(Convert.prototype,'create',0);return [Orders,Convert,Status];
}
