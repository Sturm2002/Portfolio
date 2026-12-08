import {BadRequestException,Controller,ForbiddenException,Get,Req} from '@nestjs/common';
import type {Pool} from 'pg';
import {tenantUuid} from './workspace.js';
import {scaled,decimal} from './exact-quantity.js';
// Unsigned navigation token, never authorization. Canonical and bound to all filters.
export function overviewQuery(q:Record<string,unknown>){
 if(Object.keys(q).some(k=>!['supplier_id','status','open_only','limit','cursor'].includes(k))||Object.values(q).some(v=>typeof v!=='string'))throw new BadRequestException();
 const supplier=q.supplier_id??null,status=q.status??null,open=q.open_only??'false';
 if(supplier!==null&&(!tenantUuid.test(supplier as string)||(supplier as string)!==(supplier as string).toLowerCase())||status!==null&&!['DRAFT','CONFIRMED','CANCELLED'].includes(status as string)||!['true','false'].includes(open as string)||open==='true'&&status!==null&&status!=='CONFIRMED'||q.limit!==undefined&&!/^([1-9]|[1-4][0-9]|50)$/.test(q.limit as string))throw new BadRequestException();
 const filters={supplier_id:supplier,status,open_only:open==='true'},limit=Number(q.limit??20);let after:string|null=null;
 if(q.cursor!==undefined){try{const s=q.cursor as string;if(s.length>1024||!/^[A-Za-z0-9_-]+$/.test(s))throw Error();const text=Buffer.from(s,'base64url').toString('utf8'),v=JSON.parse(text);if(Buffer.from(text).toString('base64url')!==s||JSON.stringify(v)!==text||JSON.stringify(v)!==JSON.stringify({v:1,after:v.after,filters})||typeof v.after!=='string'||!tenantUuid.test(v.after)||v.after!==v.after.toLowerCase())throw Error();after=v.after;}catch{throw new BadRequestException('Invalid filter-bound cursor');}}
 return {filters,limit,after};
}
export function overviewCursor(after:string,filters:unknown){return Buffer.from(JSON.stringify({v:1,after,filters})).toString('base64url');}
export function purchasingOverviewController(pool:Pool,authenticate:(req:any)=>Promise<string>){
 class Overview{async list(req:any){const actor=await authenticate(req),tenant=String(req.params.tenantId);if(!tenantUuid.test(tenant))throw new BadRequestException();const page=overviewQuery(req.query??{}),c=await pool.connect();try{
 await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);if(!(await c.query('SELECT FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor])).rowCount)throw new ForbiddenException();
 // Aggregate each evidence stream independently before joining: no event cross product.
 // Apply every operational filter BEFORE the bounded UUID lookahead.
 const rows=(await c.query(`WITH candidates AS MATERIALIZED (
 SELECT o.id,o.purchase_number,o.buyer_snapshot,o.supplier_snapshot,o.currency,o.current_total_net::text AS original_order_net,
 coalesce(s.new_status,'DRAFT') AS status,coalesce(s.next_version,0) AS current_status_version
 FROM purchase_current_orders o LEFT JOIN LATERAL (SELECT new_status,next_version FROM purchase_status_events WHERE tenant_id=o.tenant_id AND purchase_id=o.id ORDER BY next_version DESC LIMIT 1) s ON true
 WHERE o.tenant_id=$1 AND ($2::uuid IS NULL OR o.id>$2) AND ($3::uuid IS NULL OR o.supplier_id=$3)
 AND ($4::text IS NULL OR coalesce(s.new_status,'DRAFT')=$4)),
 goods AS (SELECT e.purchase_id,e.line_position,sum(CASE WHEN command='RECORD' THEN quantity ELSE -quantity END) AS net FROM purchase_receipt_events e JOIN candidates c ON c.id=e.purchase_id WHERE e.tenant_id=$1 GROUP BY e.purchase_id,e.line_position),
 services AS (SELECT e.purchase_id,e.line_position,sum(CASE WHEN command='RECORD' THEN quantity ELSE -quantity END) AS net FROM purchase_service_events e JOIN candidates c ON c.id=e.purchase_id WHERE e.tenant_id=$1 GROUP BY e.purchase_id,e.line_position),
 lines AS (SELECT l.purchase_id,l.position,l.product_snapshot,l.quantity::text AS ordered,
 CASE WHEN l.product_snapshot->>'kind'='goods' THEN coalesce(g.net,0) ELSE 0 END AS received,
 CASE WHEN l.product_snapshot->>'kind'='service' THEN coalesce(s.net,0) ELSE 0 END AS performed
 FROM purchase_current_lines l JOIN candidates c ON c.id=l.purchase_id LEFT JOIN goods g ON g.purchase_id=l.purchase_id AND g.line_position=l.position LEFT JOIN services s ON s.purchase_id=l.purchase_id AND s.line_position=l.position WHERE l.tenant_id=$1),
 totals AS (SELECT purchase_id,bool_or(ordered::numeric-received-performed>0) AS has_remaining,
 jsonb_agg(jsonb_build_object('position',position,'product_snapshot',product_snapshot,'ordered',ordered,'received_net',received::text,'service_net',performed::text) ORDER BY position) AS lines FROM lines GROUP BY purchase_id)
 SELECT c.*,t.lines,CASE WHEN c.status<>'CONFIRMED' THEN 'INACTIVE' WHEN t.has_remaining THEN 'OPEN' ELSE 'COMPLETE' END AS fulfillment
 FROM candidates c JOIN totals t ON t.purchase_id=c.id WHERE (NOT $5::boolean OR (c.status='CONFIRMED' AND t.has_remaining)) ORDER BY c.id LIMIT $6`,[tenant,page.after,page.filters.supplier_id,page.filters.status,page.filters.open_only,page.limit+1])).rows;
 const items=rows.slice(0,page.limit).map(o=>({...o,lines:o.lines.map((l:any)=>({...l,unit:l.product_snapshot.base_unit,ordered:decimal(scaled(l.ordered)),received_net:decimal(scaled(l.received_net)),service_net:decimal(scaled(l.service_net)),remaining:decimal(scaled(l.ordered)-scaled(l.received_net)-scaled(l.service_net))}))}));await c.query('COMMIT');return {items,nextCursor:rows.length>page.limit?overviewCursor(items.at(-1)!.id,page.filters):null,history_order:'UUID, not chronological'};
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}}
 Controller('tenants/:tenantId/purchasing-overview')(Overview);Get()(Overview.prototype,'list',Object.getOwnPropertyDescriptor(Overview.prototype,'list')!);Req()(Overview.prototype,'list',0);return Overview;
}
