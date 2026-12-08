import {BadRequestException,ConflictException,Controller,ForbiddenException,Get,NotFoundException,Post,Req} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {tenantUuid} from './workspace.js';
import {orderDetail} from './orders.js';
export async function approvalState(c:PoolClient,tenant:string,record:any){
 const last=(await c.query('SELECT after_state,after_version FROM service_approval_events WHERE tenant_id=$1 AND record_id=$2 ORDER BY after_version DESC LIMIT 1',[tenant,record.id])).rows[0];
 return {approval_state:last?.after_state??'UNAPPROVED',approval_version:last?.after_version??0,released_quantity:last?.after_state==='APPROVED'?record.quantity:'0'};
}
export function approvalController(pool:Pool,authenticate:(req:any)=>Promise<string>){
 async function execute(req:any,command?:'APPROVE'|'REVOKE'){
 const actor=await authenticate(req),{tenantId:tenant,orderId:order,eventId:recordId}=req.params;
 if(![tenant,order,recordId].every(v=>typeof v==='string'&&tenantUuid.test(v)))throw new BadRequestException('Invalid ID');
 const c=await pool.connect();try{
 await c.query(command?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ');await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);
 if(command)await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,7312402))',[tenant]);
 const role=(await c.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor])).rows[0]?.role;
 if(!role||(command&&role!=='admin'))throw new ForbiddenException();
 const current=await orderDetail(c,tenant,order);
 const record=(await c.query("SELECT * FROM service_performance_events WHERE tenant_id=$1 AND order_id=$2 AND id=$3 AND command='RECORD'",[tenant,order,recordId])).rows[0];if(!record)throw new NotFoundException();
 const state=await approvalState(c,tenant,record);
 if(!command){const q=req.query??{},after=q.afterVersion??'0',limit=q.limit??'50';if(Object.keys(q).some(k=>!['afterVersion','limit'].includes(k))||typeof after!=='string'||!/^(0|[1-9][0-9]*)$/.test(after)||Number(after)>2147483647||typeof limit!=='string'||!/^[1-9][0-9]*$/.test(limit)||Number(limit)>50)throw new BadRequestException('Invalid pagination');const rows=(await c.query('SELECT * FROM service_approval_events WHERE tenant_id=$1 AND record_id=$2 AND after_version>$3 ORDER BY after_version LIMIT $4',[tenant,recordId,Number(after),Number(limit)+1])).rows;await c.query('COMMIT');return {items:rows.slice(0,Number(limit)),nextVersion:rows.length>Number(limit)?rows[Number(limit)-1].after_version:null,state};}
 const config=(await c.query('SELECT r.version,r.modules FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=$1',[tenant])).rows[0];
 if(!config?.modules.some((m:any)=>m.id==='service_approval'&&m.version==='1.0.0'))throw new ForbiddenException('service_approval is read-only');
 if(command==='APPROVE'&&actor===record.actor)throw new ForbiddenException('Four-eyes: original recorder cannot approve');
 const b=req.body;if(Object.keys(req.query??{}).length||!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!['request_id','expectedApprovalVersion',...(command==='REVOKE'?['reason']:[])].includes(k))||typeof b.request_id!=='string'||!tenantUuid.test(b.request_id)||!Number.isInteger(b.expectedApprovalVersion)||b.expectedApprovalVersion<0||b.expectedApprovalVersion>=2147483647||(command==='REVOKE'&&(typeof b.reason!=='string'||!b.reason.trim()||b.reason.length>500||/[\u0000-\u001f\u007f-\u009f]/.test(b.reason))))throw new BadRequestException('Invalid approval command');
 const payload={record_id:recordId.toLowerCase(),command,request_id:b.request_id.toLowerCase(),expectedApprovalVersion:b.expectedApprovalVersion,...(command==='REVOKE'?{reason:b.reason}:{})};
 const replay=(await c.query('SELECT *,payload=$4::jsonb AS matches FROM service_approval_events WHERE tenant_id=$1 AND order_id=$2 AND request_id=$3',[tenant,order,b.request_id,JSON.stringify(payload)])).rows[0];
 if(replay){const {matches,...event}=replay;if(!matches)throw new ConflictException('Request ID already used');await c.query('COMMIT');return {event,state};}
 if(state.approval_version!==b.expectedApprovalVersion)throw new ConflictException('Stale approval version');
 if(command==='APPROVE'&&(state.approval_state==='APPROVED'||current.status!=='CONFIRMED'||(await c.query('SELECT 1 FROM service_performance_events WHERE tenant_id=$1 AND reverses_event_id=$2',[tenant,recordId])).rowCount))throw new ConflictException('Original confirmed non-reversed record required');
 if(command==='REVOKE'&&(await c.query('SELECT 1 FROM billing_record_claims WHERE tenant_id=$1 AND record_id=$2',[tenant,recordId])).rowCount)throw new ConflictException('Void active billing draft before revocation');
 if(command==='REVOKE'&&state.approval_state!=='APPROVED')throw new ConflictException('Approved record required');
 const event=(await c.query('INSERT INTO service_approval_events(tenant_id,order_id,record_id,line_position,id,request_id,command,before_version,after_version,before_state,after_state,actor,reason,configuration_version,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *',[tenant,order,recordId,record.line_position,randomUUID(),b.request_id,command,state.approval_version,state.approval_version+1,state.approval_state,command==='APPROVE'?'APPROVED':'REVOKED',actor,b.reason??null,config.version,JSON.stringify(payload)])).rows[0];
 const result=await approvalState(c,tenant,record);await c.query('COMMIT');return {event,state:result};
 }catch(error){await c.query('ROLLBACK');if((error as any).code==='23505')throw new ConflictException('Approval conflict');throw error;}finally{c.release();}
 }
 class Approval{approve(req:any){return execute(req,'APPROVE');}revoke(req:any){return execute(req,'REVOKE');}history(req:any){return execute(req);}}
 Controller('tenants/:tenantId/sales-orders/:orderId/service-performance/:eventId')(Approval);
 for(const [method,decorator,path] of [['approve',Post,'approve'],['revoke',Post,'revoke'],['history',Get,'approval-history']] as const){decorator(path)(Approval.prototype,method,Object.getOwnPropertyDescriptor(Approval.prototype,method)!);Req()(Approval.prototype,method,0);}return Approval;
}
