import {BadRequestException,ForbiddenException} from '@nestjs/common';
import type {Pool} from 'pg';
export const validSubject=(s:unknown):s is string=>typeof s==='string'&&!!s.trim()&&s.length<=255&&!/[\u0000-\u001f\u007f]/.test(s);
const encode=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString('base64url');
export async function membershipAdministration(pool:Pool,tenant:string,actor:string,q:Record<string,unknown>){
 const limit=q.limit??'20';
 if(Object.keys(q).some(k=>!['limit','cursor','historyCursor','subject'].includes(k))||typeof limit!=='string'||!/^[1-9][0-9]*$/.test(limit)||Number(limit)>50||(q.subject!==undefined&&!validSubject(q.subject)))throw new BadRequestException();
 const cursor=(key:string,kind:string):string[]|null=>{if(q[key]===undefined)return null;try{const raw=q[key];if(typeof raw!=='string'||raw.length>2048)throw Error();const v=JSON.parse(Buffer.from(raw,'base64url').toString());if(encode(v)!==raw||!Array.isArray(v)||v[0]!==1||v[1]!==tenant||v[2]!==kind||v.length!==(kind==='directory'?4:5)||!v.slice(3).every((x:unknown)=>typeof x==='string'))throw Error();if(kind==='directory'&&!validSubject(v[3]))throw Error();if(kind==='history'&&(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(v[3])||!Number.isFinite(Date.parse(v[3]))||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v[4])))throw Error();return v.slice(3);}catch{throw new BadRequestException('Invalid cursor');}};
 const after=cursor('cursor','directory'),historyAfter=cursor('historyCursor','history'),n=Number(limit),c=await pool.connect();
 try{
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);
  const role=(await c.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,actor])).rows[0]?.role;if(role!=='admin')throw new ForbiddenException();
  const directory=await c.query('SELECT subject,role,(SELECT version::float8 FROM membership_versions v WHERE v.tenant_id=memberships.tenant_id AND v.subject=memberships.subject) AS membership_version FROM memberships WHERE tenant_id=$1 AND ($2::text IS NULL OR subject COLLATE "C">$2 COLLATE "C") ORDER BY subject COLLATE "C" LIMIT $3',[tenant,after?.[0]??null,n+1]);
  const history=await c.query(`SELECT id,actor,target_subject,action,before_role,after_role,before_version::float8,after_version::float8,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at FROM membership_audit WHERE tenant_id=$1 AND ($2::timestamptz IS NULL OR (created_at,id)>($2::timestamptz,$3::uuid)) ORDER BY created_at,id LIMIT $4`,[tenant,historyAfter?.[0]??null,historyAfter?.[1]??null,n+1]);
  const items=directory.rows.slice(0,n),events=history.rows.slice(0,n),last=events.at(-1);
  const targetRole=q.subject===undefined?undefined:(await c.query('SELECT role FROM memberships WHERE tenant_id=$1 AND subject=$2',[tenant,q.subject])).rows[0]?.role??null;
  const targetMembershipVersion=q.subject===undefined?undefined:Number((await c.query('SELECT version FROM membership_versions WHERE tenant_id=$1 AND subject=$2',[tenant,q.subject])).rows[0]?.version??0);
  await c.query('COMMIT');return {role,items,history:events,targetRole,targetMembershipVersion,nextCursor:directory.rows.length>n?encode([1,tenant,'directory',items.at(-1)!.subject]):null,nextHistoryCursor:history.rows.length>n?encode([1,tenant,'history',last.created_at,last.id]):null};
 }catch(error){await c.query('ROLLBACK');throw error;}finally{c.release();}
}
