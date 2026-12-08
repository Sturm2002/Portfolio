import {readFormBody} from './http-bounds.js';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {randomBytes} from 'node:crypto';
import {tenantUuid,escapeHtml as e} from './workspace.js';
import {validSubject} from './membership-administration.js';
type Draft={tenant:string;actor:string;subject:string;command:string;role:string;expectedRole:string|null;expectedMembershipVersion:number;nonce:string;expires:number};
export type MembershipSession={subject:string;csrf:string;tokens:{access_token:string};membershipDrafts?:Draft[]};
const roles=['admin','editor','viewer'];
export async function membershipsBff(req:IncomingMessage,res:ServerResponse,url:URL,s:MembershipSession,options:{origin:string;now?:()=>number},apiBase:string|undefined,invalidate:()=>void){
 const fail=(status:number)=>{res.writeHead(status,{'Content-Type':'text/html; charset=utf-8'});res.end('<h1>Nicht verfügbar</h1>');};
 const now=options.now??Date.now,post=req.method==='POST';let q=url.searchParams;
 if(post){if(req.headers.origin!==options.origin)return fail(403);if(req.headers['content-type']!=='application/x-www-form-urlencoded')return fail(415);const body=await readFormBody(req,res,8192);if(body===null)return;q=new URLSearchParams(body);if(q.getAll('csrf').length!==1||q.get('csrf')!==s.csrf)return fail(403);}
 const tenant=q.get('tenant')??'',subject=q.get('subject')??'',role=q.get('role')??'viewer',command=q.get('command')??'upsert',action=q.get('action'),expected=q.get('expectedRole');
 const allowed=post?['tenant','csrf','subject','role','command','action','nonce','expectedRole','expectedMembershipVersion']:['tenant','limit','cursor','historyCursor'];
 if((post&&url.search)||!tenantUuid.test(tenant)||q.getAll('tenant').length!==1||[...q.keys()].some(k=>!allowed.includes(k)||q.getAll(k).length!==1)||(post&&(!validSubject(subject)||!roles.includes(role)||!['upsert','remove'].includes(command)||!['preview','confirm'].includes(action??'')||(expected!==null&&!['none',...roles].includes(expected)))))return fail(400);
 if(!apiBase)return fail(503);
 const upstream=(path:string,method='GET',body?:unknown)=>fetch(apiBase+'/tenants/'+tenant+'/memberships'+path,{method,headers:{authorization:'Bearer '+s.tokens.access_token,...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(5000)});
 const status=(r:Response)=>{if(r.status===401)invalidate();return fail([400,401,403,404].includes(r.status)?r.status:502);};
 const input=(k:string,v:string)=>`<input type="hidden" name="${k}" value="${e(v)}">`;
 try{
  const params=post?new URLSearchParams({subject}):new URLSearchParams([...q.entries()].filter(([k])=>k!=='tenant'));
  const r=await upstream('/administration?'+params);if(!r.ok)return status(r);const snapshot=await r.json() as any;
  if(snapshot.role!=='admin'||!Array.isArray(snapshot.items)||snapshot.items.length>50||!Array.isArray(snapshot.history)||snapshot.history.length>50)throw Error();
  const base='/administration/memberships?tenant='+tenant;
  const render=(code:number,message='',draft?:Draft)=>{res.writeHead(code,{'Content-Type':'text/html; charset=utf-8'});res.end(`<!doctype html><html lang="de"><meta charset="utf-8"><title>Mitgliedschaften</title><h1>Mitgliedschaften (nur Admin)</h1><a href="/workspace?tenant=${tenant}">Arbeitsbereich</a> <a href="${base}">Aktuellen Stand neu laden</a><p>Nur vorhandene Identität des konfigurierten OIDC-Issuers. Keine Registrierung, Einladung oder E-Mail-Suche. Subject exakt übernehmen; keine Konto-/Existenzprüfung beim Provider.</p>${message?`<p role="alert">${e(message)}</p>`:''}<h2>Verzeichnis</h2><ul>${snapshot.items.map((m:any)=>`<li><code>${e(m.subject)}</code> · ${e(m.role)}</li>`).join('')}</ul>${snapshot.nextCursor?`<a href="${base}&limit=${e(q.get('limit')??'20')}&cursor=${encodeURIComponent(snapshot.nextCursor)}">Weitere Mitglieder</a>`:''}<h2>${draft?'Vorschau – noch nicht gespeichert':'Mitgliedschaft bearbeiten'}</h2>${draft?`<p>Subject <code>${e(subject)}</code>; vorher ${e(draft.expectedRole??'kein Mitglied')}; danach ${e(command==='remove'?'entfernt':role)}.</p>${subject===s.subject&&(command==='remove'||role!=='admin')?'<p role="alert">Achtung: Sie verlieren selbst den Adminzugriff, bei Entfernung auch den Tenantzugriff.</p>':''}`:''}<form method="post" action="/administration/memberships">${input('tenant',tenant)}${input('csrf',s.csrf)}${draft?input('nonce',draft.nonce)+input('expectedRole',draft.expectedRole??'none')+input('expectedMembershipVersion',String(draft.expectedMembershipVersion)):''}<label for="subject">OIDC-Benutzerkennung (Subject)</label><input id="subject" name="subject" required maxlength="255" value="${e(subject)}"${draft?' readonly':''}><label for="role">Rolle</label><select id="role" name="role"${draft?' disabled':''}>${roles.map(v=>`<option value="${v}"${v===role?' selected':''}>${v}</option>`).join('')}</select>${draft?input('role',role):''}<label for="command">Aktion</label><select id="command" name="command"${draft?' disabled':''}><option value="upsert"${command==='upsert'?' selected':''}>Anlegen / Rolle ändern</option><option value="remove"${command==='remove'?' selected':''}>Entfernen</option></select>${draft?input('command',command):''}<button name="action" value="${draft?'confirm':'preview'}">${draft?'Verbindlich bestätigen':'Änderungen prüfen'}</button></form><h2>Audit-Historie (UTC, aufsteigend)</h2>${snapshot.history.map((h:any)=>`<p data-audit="${e(h.id)}">${e(h.created_at)} · Actor ${e(h.actor)} · Subject ${e(h.target_subject)} · ${e(h.action)} · ${e(h.before_role??'kein Mitglied')} → ${e(h.after_role??'kein Mitglied')}</p>`).join('')}${snapshot.nextHistoryCursor?`<a href="${base}&limit=${e(q.get('limit')??'20')}&historyCursor=${encodeURIComponent(snapshot.nextHistoryCursor)}">Weitere Auditereignisse</a>`:''}</html>`);};
  if(!post)return render(200);
  s.membershipDrafts=(s.membershipDrafts??[]).filter(d=>d.expires>now());
  if(action==='preview'){const draft:Draft={tenant,actor:s.subject,subject,command,role,expectedRole:snapshot.targetRole,expectedMembershipVersion:snapshot.targetMembershipVersion,nonce:randomBytes(32).toString('base64url'),expires:now()+600000};s.membershipDrafts.push(draft);s.membershipDrafts=s.membershipDrafts.slice(-10);return render(200,'Vorschau: keine Änderung gespeichert.',draft);}
  const draft=s.membershipDrafts.find(d=>d.nonce===q.get('nonce'));
  if(!draft||draft.actor!==s.subject||draft.tenant!==tenant||draft.subject!==subject||draft.command!==command||draft.role!==role||(draft.expectedRole??'none')!==expected||String(draft.expectedMembershipVersion)!==q.get('expectedMembershipVersion'))return fail(403);
  s.membershipDrafts=s.membershipDrafts.filter(d=>d!==draft);
  const result=await upstream('',command==='remove'?'DELETE':'PUT',{subject,...(command==='remove'?{}:{role}),expectedRole:draft.expectedRole,expectedMembershipVersion:draft.expectedMembershipVersion});
  if(result.status===409)return render(409,'Konflikt: Stand geändert oder letzter Admin geschützt. Eingaben erhalten. Aktuellen Stand ausdrücklich neu laden; keine automatische Übernahme.');
  if(!result.ok)return status(result);
  // No admin read after self-demotion/removal. Server remains the authority on subsequent requests.
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(`<h1>Mitgliedschaft gespeichert</h1><a href="/workspace">Mandant wählen</a> <a href="${base}">Mitgliedschaften neu laden (nur Admin)</a>`);
 }catch{return fail(502);}
}
