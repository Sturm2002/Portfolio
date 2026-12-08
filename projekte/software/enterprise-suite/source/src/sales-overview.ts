import {BadRequestException,Controller,ForbiddenException,Get,Req} from '@nestjs/common';
import type {Pool} from 'pg';
import {tenantUuid} from './workspace.js';
import {scaled,decimal} from './exact-quantity.js';
// Navigation only, never authorization. Bind to tenant as well as every filter.
export function salesOverviewQuery(q:Record<string,unknown>,tenant:string){
 if(Object.keys(q).some(k=>!['customer_id','status','pending','limit','cursor'].includes(k))||Object.values(q).some(v=>typeof v!=='string'))throw new BadRequestException();
 const customer=q.customer_id??null,status=q.status??null,pending=q.pending??null;
 if(customer!==null&&(!tenantUuid.test(customer as string)||customer!==(customer as string).toLowerCase())||status!==null&&!['DRAFT','CONFIRMED','CANCELLED'].includes(status as string)||pending!==null&&!['performance','approval','preparation'].includes(pending as string)||pending!==null&&status!==null&&status!=='CONFIRMED'||q.limit!==undefined&&!/^([1-9]|[1-4][0-9]|50)$/.test(q.limit as string))throw new BadRequestException();
 const filters={tenant:tenant.toLowerCase(),customer_id:customer,status,pending},limit=Number(q.limit??20);let after:string|null=null;
 if(q.cursor!==undefined){try{const s=q.cursor as string;if(s.length>1024||!/^[A-Za-z0-9_-]+$/.test(s))throw Error();const text=Buffer.from(s,'base64url').toString('utf8'),v=JSON.parse(text);if(Buffer.from(text).toString('base64url')!==s||JSON.stringify(v)!==text||JSON.stringify(v)!==JSON.stringify({v:1,after:v.after,filters})||typeof v.after!=='string'||!tenantUuid.test(v.after)||v.after!==v.after.toLowerCase())throw Error();after=v.after;}catch{throw new BadRequestException('Invalid filter-bound cursor');}}
 return {filters,limit,after};
}
export function salesOverviewController(pool:Pool,authenticate:(req:any)=>Promise<string>){
 class Overview{async list(req:any){const actor=await authenticate(req),tenant=String(req.params.tenantId);if(!tenantUuid.test(tenant))throw new BadRequestException();const page=salesOverviewQuery(req.query??{},tenant),c=await pool.connect();try{
 await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);if(!(await c.query('SELECT FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor])).rowCount)throw new ForbiddenException();
 // One row per original unreversed RECORD; latest approval and unique active claim cannot multiply quantities.
 // Aggregate before immutable line join, apply all operational filters before lookahead LIMIT.
 const rows=(await c.query(`WITH candidates AS MATERIALIZED (
 SELECT o.id,o.order_number,o.snapshot->'issuer_snapshot' AS issuer_snapshot,o.snapshot->'customer_snapshot' AS customer_snapshot,o.snapshot->>'currency' AS currency,o.snapshot->>'total_net' AS original_order_net,
 o.current_status AS status,o.current_status_version
 FROM sales_orders o
 WHERE o.tenant_id=$1 AND ($2::uuid IS NULL OR o.id>$2) AND ($3::uuid IS NULL OR (o.snapshot->>'customer_id')::uuid=$3) AND ($4::text IS NULL OR o.current_status=$4)),
 evidence AS (SELECT e.order_id,e.line_position,sum(e.quantity) AS performed,
 sum(CASE WHEN a.after_state='APPROVED' THEN e.quantity ELSE 0 END) AS approved,
 sum(CASE WHEN claim.record_id IS NOT NULL THEN e.quantity ELSE 0 END) AS bound
 FROM service_performance_events e JOIN candidates c ON c.id=e.order_id
 LEFT JOIN LATERAL (SELECT after_state FROM service_approval_events WHERE tenant_id=e.tenant_id AND record_id=e.id ORDER BY after_version DESC LIMIT 1) a ON true
 LEFT JOIN billing_record_claims claim ON claim.tenant_id=e.tenant_id AND claim.record_id=e.id
 WHERE e.tenant_id=$1 AND e.command='RECORD' AND NOT EXISTS(SELECT FROM service_performance_events r WHERE r.tenant_id=e.tenant_id AND r.reverses_event_id=e.id)
 GROUP BY e.order_id,e.line_position),
 lines AS (SELECT l.order_id,l.position,l.product_snapshot,l.quantity AS ordered,coalesce(e.performed,0) AS performed,coalesce(e.approved,0) AS approved,coalesce(e.bound,0) AS bound
 FROM sales_order_lines l JOIN candidates c ON c.id=l.order_id LEFT JOIN evidence e ON e.order_id=l.order_id AND e.line_position=l.position WHERE l.tenant_id=$1),
 totals AS (SELECT order_id,bool_or(product_snapshot->>'kind'='service' AND ordered-performed>0) AS needs_performance,
 bool_or(product_snapshot->>'kind'='service' AND performed-approved>0) AS needs_approval,bool_or(product_snapshot->>'kind'='service' AND approved-bound>0) AS needs_preparation,
 jsonb_agg(jsonb_build_object('position',position,'product_snapshot',product_snapshot,'ordered',ordered::text,'performed',performed::text,'approved',approved::text,'bound',bound::text) ORDER BY position) AS lines FROM lines GROUP BY order_id)
 SELECT c.*,t.lines FROM candidates c JOIN totals t ON t.order_id=c.id WHERE ($5::text IS NULL OR (c.status='CONFIRMED' AND CASE $5 WHEN 'performance' THEN t.needs_performance WHEN 'approval' THEN t.needs_approval WHEN 'preparation' THEN t.needs_preparation ELSE false END)) ORDER BY c.id LIMIT $6`,[tenant,page.after,page.filters.customer_id,page.filters.status,page.filters.pending,page.limit+1])).rows;
 const items=rows.slice(0,page.limit).map(o=>({...o,operational:o.status==='CONFIRMED',lines:o.lines.map((l:any)=>{const ordered=scaled(l.ordered),performed=scaled(l.performed),approved=scaled(l.approved),bound=scaled(l.bound),service=l.product_snapshot.kind==='service';if(bound<0n||bound>approved||approved>performed||performed>ordered||!service&&performed!==0n)throw Error('Inconsistent service projection');return {position:l.position,product_snapshot:l.product_snapshot,unit:l.product_snapshot.base_unit,ordered:decimal(ordered),performed_net:service?decimal(performed):null,approved_current:service?decimal(approved):null,bound_active:service?decimal(bound):null,pending_performance:service?decimal(ordered-performed):null,pending_approval:service?decimal(performed-approved):null,pending_preparation:service?decimal(approved-bound):null};})}));await c.query('COMMIT');return {items,nextCursor:rows.length>page.limit?Buffer.from(JSON.stringify({v:1,after:items.at(-1)!.id,filters:page.filters})).toString('base64url'):null,history_order:'UUID, not chronological',pagination_snapshot:'Per request only'};
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}}
 Controller('tenants/:tenantId/sales-overview')(Overview);Get()(Overview.prototype,'list',Object.getOwnPropertyDescriptor(Overview.prototype,'list')!);Req()(Overview.prototype,'list',0);return Overview;
}
