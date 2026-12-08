import {BadRequestException,ConflictException,Controller,ForbiddenException,Get,Post,Req} from '@nestjs/common';
import {approvalState} from './service-approval.js';
import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {tenantUuid} from './workspace.js';
import {orderDetail} from './orders.js';
import {discoveryQuery,discoveryCursor} from './discovery.js';
export function performanceQuantity(value:unknown):bigint {
 if(typeof value!=='string'||!/^(0|[1-9][0-9]{0,8})(\.[0-9]{1,6})?$/.test(value))throw new BadRequestException('Invalid quantity');
 const [whole,fraction='']=value.split('.');const n=BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0'));if(!n)throw new BadRequestException('Positive quantity required');return n;
}
function decimal(n:bigint){return (n/1000000n).toString()+((n%1000000n)?'.'+(n%1000000n).toString().padStart(6,'0').replace(/0+$/,''):'');}
export async function performanceBalances(c:PoolClient,tenant:string,order:string){
 const rows=await c.query(`SELECT l.position,l.quantity::text AS ordered,l.product_snapshot->>'base_unit' AS unit,
 COALESCE(sum(e.quantity) FILTER(WHERE e.command='RECORD'),0)::text AS recorded,
 COALESCE(sum(e.quantity) FILTER(WHERE e.command='REVERSE'),0)::text AS reversed
 FROM sales_order_lines l LEFT JOIN service_performance_events e ON e.tenant_id=l.tenant_id AND e.order_id=l.order_id AND e.line_position=l.position
 WHERE l.tenant_id=$1 AND l.order_id=$2 AND l.product_snapshot->>'kind'='service' GROUP BY l.position,l.quantity,l.product_snapshot ORDER BY l.position`,[tenant,order]);
 const scaled=(s:string)=>{const [w,f='']=s.split('.');return BigInt(w)*1000000n+BigInt(f.padEnd(6,'0'));};
 return rows.rows.map(r=>{const ordered=scaled(r.ordered),recorded=scaled(r.recorded),reversed=scaled(r.reversed),net=recorded-reversed;return {line_position:r.position,unit:r.unit,ordered:decimal(ordered),recorded:decimal(recorded),reversed:decimal(reversed),net:decimal(net),remaining:decimal(ordered-net)};});
}
export function performanceController(pool:Pool,authenticate:(req:any)=>Promise<string>){
 async function execute(req:any,write=false){
  const actor=await authenticate(req),tenant=req.params.tenantId,order=req.params.orderId;
  if(!tenantUuid.test(tenant)||!tenantUuid.test(order))throw new BadRequestException('Invalid ID');
  const c=await pool.connect();try{
   await c.query(write?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ');await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);
   if(write)await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[tenant]);
   const role=(await c.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor])).rows[0]?.role;
   if(!role||(write&&!['admin','editor'].includes(role)))throw new ForbiddenException();
   const config=(await c.query('SELECT r.version,r.modules FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=$1',[tenant])).rows[0];
   const enabled=!!config?.modules.some((m:any)=>m.id==='service_performance'&&m.version==='1.0.0');
   if(write&&!enabled)throw new ForbiddenException('service_performance is read-only; re-enable to reverse');
   const current=await orderDetail(c,tenant,order);
   if(!write){let page;try{page=discoveryQuery(req.query??{});}catch{throw new BadRequestException('Invalid pagination');}
    const rows=(await c.query('SELECT * FROM service_performance_events WHERE tenant_id=$1 AND order_id=$2 AND ($3::uuid IS NULL OR id>$3) ORDER BY id LIMIT $4',[tenant,order,page.after,page.limit+1])).rows;
    for(const event of rows){if(event.command==='RECORD')Object.assign(event,await approvalState(c,tenant,event));}
    const balances=await performanceBalances(c,tenant,order);await c.query('COMMIT');return {can_approve:role==='admin'&&!!config?.modules.some((m:any)=>m.id==='service_approval'&&m.version==='1.0.0'),items:rows.slice(0,page.limit),nextCursor:rows.length>page.limit?discoveryCursor(rows[page.limit-1].id):null,balances,can_record:enabled&&['admin','editor'].includes(role)&&current.status==='CONFIRMED'};
   }
   const b=req.body;
   if(Object.keys(req.query??{}).length||!b||typeof b!=='object'||Array.isArray(b)||!['RECORD','REVERSE'].includes(b.command)||typeof b.request_id!=='string'||!tenantUuid.test(b.request_id)||Object.keys(b).some(k=>!['command','request_id','note',...(b.command==='RECORD'?['line_position','quantity']:['reverses_event_id'])].includes(k))||(b.note!==undefined&&(typeof b.note!=='string'||b.note.length>500||/[\u0000-\u001f\u007f-\u009f]/.test(b.note))))throw new BadRequestException('Invalid performance command');
   let quantity:string|undefined;
   if(b.command==='RECORD'){if(!Number.isSafeInteger(b.line_position)||b.line_position<1||b.line_position>50)throw new BadRequestException('Invalid line');quantity=decimal(performanceQuantity(b.quantity));}
   else if(typeof b.reverses_event_id!=='string'||!tenantUuid.test(b.reverses_event_id))throw new BadRequestException('Invalid reversal');
   const payload={command:b.command,request_id:b.request_id.toLowerCase(),...(b.command==='RECORD'?{line_position:b.line_position,quantity}:{reverses_event_id:b.reverses_event_id.toLowerCase()}),...(b.note!==undefined?{note:b.note}:{})};
   const replay=(await c.query('SELECT *,payload=$4::jsonb AS matches FROM service_performance_events WHERE tenant_id=$1 AND order_id=$2 AND request_id=$3',[tenant,order,b.request_id,JSON.stringify(payload)])).rows[0];
   if(replay){const {matches,...event}=replay;if(!matches)throw new ConflictException('Request ID already used');const balances=await performanceBalances(c,tenant,order);await c.query('COMMIT');return {event,balances};}
   if(current.status!=='CONFIRMED')throw new ConflictException('Confirmed order required');
   let position=b.line_position,reverses=null;
   if(b.command==='REVERSE'){
    const original=(await c.query("SELECT * FROM service_performance_events WHERE tenant_id=$1 AND order_id=$2 AND id=$3 AND command='RECORD'",[tenant,order,b.reverses_event_id])).rows[0];if(!original)throw new BadRequestException('Invalid original record');
    if((await c.query("SELECT after_state FROM service_approval_events WHERE tenant_id=$1 AND record_id=$2 ORDER BY after_version DESC LIMIT 1",[tenant,original.id])).rows[0]?.after_state==='APPROVED')throw new ConflictException('Revoke internal approval before reversal');
    if((await c.query('SELECT 1 FROM service_performance_events WHERE tenant_id=$1 AND reverses_event_id=$2',[tenant,original.id])).rowCount)throw new ConflictException('Already reversed');position=original.line_position;quantity=original.quantity;reverses=original.id;
   }
   const balances=await performanceBalances(c,tenant,order),line=balances.find(l=>l.line_position===position);
   if(!line)throw new BadRequestException('Service line required');
   if(b.command==='RECORD'&&(line.remaining==='0'||performanceQuantity(quantity)>performanceQuantity(line.remaining)))throw new ConflictException('Quantity exceeds remaining service');
   const event=(await c.query('INSERT INTO service_performance_events(tenant_id,order_id,id,request_id,line_position,command,quantity,unit,reverses_event_id,actor,configuration_version,note,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *',[tenant,order,randomUUID(),b.request_id,position,b.command,quantity,line.unit,reverses,actor,config.version,b.note??null,JSON.stringify(payload)])).rows[0];
   const result=await performanceBalances(c,tenant,order);await c.query('COMMIT');return {event,balances:result};
  }catch(error){await c.query('ROLLBACK');if((error as any).code==='23505')throw new ConflictException('Performance conflict');throw error;}finally{c.release();}
 }
 class Performance{list(req:any){return execute(req);}create(req:any){return execute(req,true);}}
 Controller('tenants/:tenantId/sales-orders/:orderId/service-performance')(Performance);
 for(const [method,decorator] of [['list',Get],['create',Post]] as const){decorator()(Performance.prototype,method,Object.getOwnPropertyDescriptor(Performance.prototype,method)!);Req()(Performance.prototype,method,0);}return Performance;
}
