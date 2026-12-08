import {BadRequestException,ConflictException,Controller,ForbiddenException,Get,NotFoundException,Post,Req} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {tenantUuid} from './workspace.js';
import {orderDetail} from './orders.js';
import {calculateQuote} from './quote-money.js';
import {documentQuery} from './document-search.js';
async function detail(c:PoolClient,tenant:string,id:string){
 const row=(await c.query('SELECT * FROM billing_drafts WHERE tenant_id=$1 AND id=$2',[tenant,id])).rows[0];if(!row)throw new NotFoundException();
 const voidEvent=(await c.query('SELECT * FROM billing_draft_voids WHERE tenant_id=$1 AND draft_id=$2',[tenant,id])).rows[0]??null;
 const lines=(await c.query('SELECT * FROM billing_draft_lines WHERE tenant_id=$1 AND draft_id=$2 ORDER BY line_position',[tenant,id])).rows;
 const bindings=(await c.query('SELECT * FROM billing_draft_bindings WHERE tenant_id=$1 AND draft_id=$2 ORDER BY line_position,record_id',[tenant,id])).rows;
 return {...row,status:voidEvent?'VOIDED':'ACTIVE',void_event:voidEvent,lines,bindings};
}
export function billingController(pool:Pool,authenticate:(req:any)=>Promise<string>){
 async function execute(req:any,command?:'create'|'void'){
 const actor=await authenticate(req),tenant=req.params.tenantId,id=req.params.draftId;
 if(!tenantUuid.test(tenant)||(id!==undefined&&!tenantUuid.test(id)))throw new BadRequestException('Invalid ID');
 const c=await pool.connect();try{
 await c.query(command?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);
 if(command)await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[tenant]);
 const role=(await c.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor])).rows[0]?.role;
 if(!role||(command&&role!=='admin'))throw new ForbiddenException();
 const config=(await c.query('SELECT r.version,r.modules FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=$1',[tenant])).rows[0];
 const enabled=!!config?.modules.some((m:any)=>m.id==='billing_drafts'&&m.version==='1.0.0');
 if(!command){let result:any;if(id){if(Object.keys(req.query??{}).length)throw new BadRequestException();result=await detail(c,tenant,id);}else{let page;try{page=documentQuery(req.query??{},tenant,'billing-drafts');}catch{throw new BadRequestException();}const rows=(await c.query("SELECT d.id FROM billing_drafts d JOIN sales_orders o ON o.tenant_id=d.tenant_id AND o.id=d.order_id WHERE d.tenant_id=$1 AND ($2::uuid IS NULL OR d.id>$2) AND ($3::text IS NULL OR d.draft_number ILIKE $3 ESCAPE '\\') AND ($4::uuid IS NULL OR o.snapshot->>'customer_id'=$4::text) AND ($5::text IS NULL OR CASE WHEN EXISTS(SELECT 1 FROM billing_draft_voids v WHERE v.tenant_id=d.tenant_id AND v.draft_id=d.id) THEN 'VOIDED' ELSE 'ACTIVE' END=$5) AND ($6::uuid IS NULL OR d.order_id=$6) ORDER BY d.id LIMIT $7",[tenant,page.after,page.pattern,page.partner,page.status,page.order,page.limit+1])).rows;const items=[];for(const r of rows.slice(0,page.limit))items.push(await detail(c,tenant,r.id));result={items,nextCursor:rows.length>page.limit?page.cursor(items.at(-1)!.id):null};}await c.query('COMMIT');return {...result,can_prepare:enabled&&role==='admin'};}
 if(!enabled)throw new ForbiddenException('billing_drafts is read-only; re-enable to void');
 const b=req.body;if(Object.keys(req.query??{}).length||!b||typeof b!=='object'||Array.isArray(b)||typeof b.request_id!=='string'||!tenantUuid.test(b.request_id))throw new BadRequestException('Invalid billing command');
 if(command==='void'){
 if(Object.keys(b).some(k=>!['reason','request_id'].includes(k))||typeof b.reason!=='string'||!b.reason.trim()||b.reason.length>500||/[\u0000-\u001f\u007f-\u009f]/.test(b.reason))throw new BadRequestException('Reason required');
 const current=await detail(c,tenant,id),old=current.void_event;
 if(old){if(old.request_id!==b.request_id.toLowerCase()||old.reason!==b.reason)throw new ConflictException('Already voided');await c.query('COMMIT');return current;}
 await c.query('INSERT INTO billing_draft_voids(tenant_id,draft_id,id,request_id,actor,reason,configuration_version) VALUES($1,$2,$3,$4,$5,$6,$7)',[tenant,id,randomUUID(),b.request_id,actor,b.reason,config.version]);
 await c.query('DELETE FROM billing_record_claims WHERE tenant_id=$1 AND draft_id=$2',[tenant,id]);const result=await detail(c,tenant,id);await c.query('COMMIT');return result;
 }
 if(Object.keys(b).some(k=>!['request_id','order_id','draft_number','records'].includes(k))||typeof b.order_id!=='string'||!tenantUuid.test(b.order_id)||typeof b.draft_number!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(b.draft_number)||!Array.isArray(b.records)||b.records.length<1||b.records.length>50)throw new BadRequestException('Invalid draft');
 for(const r of b.records)if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).length!==2||Object.keys(r).some(k=>!['record_id','expectedApprovalVersion'].includes(k))||typeof r.record_id!=='string'||!tenantUuid.test(r.record_id)||!Number.isInteger(r.expectedApprovalVersion)||r.expectedApprovalVersion<1||r.expectedApprovalVersion>2147483647)throw new BadRequestException('Invalid selection');
 const records=b.records.map((r:any)=>({record_id:r.record_id.toLowerCase(),expectedApprovalVersion:r.expectedApprovalVersion})).sort((a:any,b:any)=>a.record_id.localeCompare(b.record_id));if(new Set(records.map((r:any)=>r.record_id)).size!==records.length)throw new BadRequestException('Duplicate record');
 const payload={request_id:b.request_id.toLowerCase(),order_id:b.order_id.toLowerCase(),draft_number:b.draft_number,records};
 const replay=(await c.query('SELECT id,payload=$3::jsonb AS matches FROM billing_drafts WHERE tenant_id=$1 AND request_id=$2',[tenant,b.request_id,JSON.stringify(payload)])).rows[0];if(replay){if(!replay.matches)throw new ConflictException('Request ID already used');const result=await detail(c,tenant,replay.id);await c.query('COMMIT');return result;}
 const order=await orderDetail(c,tenant,b.order_id);if(order.status!=='CONFIRMED')throw new ConflictException('Confirmed order required');
 const selected=[];for(const r of records){const record=(await c.query("SELECT * FROM service_performance_events WHERE tenant_id=$1 AND order_id=$2 AND id=$3 AND command='RECORD'",[tenant,b.order_id,r.record_id])).rows[0];if(!record)throw new ConflictException('Original order record required');
 const approval=(await c.query('SELECT * FROM service_approval_events WHERE tenant_id=$1 AND record_id=$2 ORDER BY after_version DESC LIMIT 1',[tenant,record.id])).rows[0];
 if(approval?.after_state!=='APPROVED'||approval.after_version!==r.expectedApprovalVersion||(await c.query('SELECT 1 FROM service_performance_events WHERE tenant_id=$1 AND reverses_event_id=$2',[tenant,record.id])).rowCount||(await c.query('SELECT 1 FROM billing_record_claims WHERE tenant_id=$1 AND record_id=$2',[tenant,record.id])).rowCount)throw new ConflictException('Current approved unclaimed non-reversed record required');selected.push({record,approval});}
 selected.sort((a,b)=>a.record.line_position-b.record.line_position||a.record.id.localeCompare(b.record.id));
 const lines:any[]=[];for(const source of order.lines){const group=selected.filter(r=>r.record.line_position===source.position);if(!group.length)continue;let q=0n;for(const {record} of group){const [w,f='']=record.quantity.split('.');q+=BigInt(w)*1000000n+BigInt(f.padEnd(6,'0'));}const quantity=(q/1000000n).toString()+'.'+(q%1000000n).toString().padStart(6,'0');lines.push({...source,quantity});}
 const calc=calculateQuote(order.currency,lines.map(l=>({quantity:l.quantity,unit_price:l.unit_price}))),draft=randomUUID();
 await c.query('INSERT INTO billing_drafts(tenant_id,id,draft_number,order_id,request_id,payload,currency,total_net,issuer_snapshot,customer_snapshot,calculation_version,actor,configuration_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,\'record-group-half-up-v1\',$11,$12)',[tenant,draft,b.draft_number,b.order_id,b.request_id,JSON.stringify(payload),order.currency,calc.total_net,JSON.stringify(order.issuer_snapshot),JSON.stringify(order.customer_snapshot),actor,config.version]);
 for(let i=0;i<lines.length;i++){const l=lines[i],money=calc.lines[i];await c.query('INSERT INTO billing_draft_lines(tenant_id,draft_id,order_id,line_position,product_snapshot,quantity,unit_price,line_total) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[tenant,draft,b.order_id,l.position,JSON.stringify(l.product_snapshot),money.quantity,money.unit_price,money.line_total]);}
 for(const {record,approval} of selected){await c.query('INSERT INTO billing_draft_bindings(tenant_id,draft_id,line_position,record_id,approval_event_id,approval_version,record_snapshot,approval_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[tenant,draft,record.line_position,record.id,approval.id,approval.after_version,JSON.stringify(record),JSON.stringify(approval)]);await c.query('INSERT INTO billing_record_claims VALUES($1,$2,$3)',[tenant,record.id,draft]);}
 await c.query('INSERT INTO billing_draft_audit(tenant_id,draft_id,actor,configuration_version) VALUES($1,$2,$3,$4)',[tenant,draft,actor,config.version]);const result=await detail(c,tenant,draft);await c.query('COMMIT');return result;
 }catch(error){await c.query('ROLLBACK');if(['23505','23514'].includes((error as any).code))throw new ConflictException('Billing conflict');throw error;}finally{c.release();}
 }
 class Billing{list(req:any){return execute(req);}get(req:any){return execute(req);}create(req:any){return execute(req,'create');}void(req:any){return execute(req,'void');}}
 Controller('tenants/:tenantId/billing-drafts')(Billing);for(const [method,decorator,path] of [['list',Get,''],['get',Get,':draftId'],['create',Post,''],['void',Post,':draftId/void']] as const){decorator(path)(Billing.prototype,method,Object.getOwnPropertyDescriptor(Billing.prototype,method)!);Req()(Billing.prototype,method,0);}return Billing;
}
