import {readFormBody} from './http-bounds.js';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {randomBytes} from 'node:crypto';
import {tenantUuid,escapeHtml as e} from './workspace.js';
import type {ModuleRef} from './capabilities.js';
type Settings={language:string;timezone:string;currency:string};
type Draft={tenant:string;version:number;settings:Settings;modules:ModuleRef[];nonce:string;expires:number};
export type SettingsSession={csrf:string;tokens:{access_token:string};settingsDrafts?:Draft[]};
// Same value rules as the publication API. Suggestions are not an exhaustive timezone allowlist.
function valid(s:Settings){if(!['de','en'].includes(s.language)||!Intl.supportedValuesOf('currency').includes(s.currency)||!s.timezone||s.timezone.length>255)return false;try{new Intl.DateTimeFormat('en',{timeZone:s.timezone});return true;}catch{return false;}}
export async function settingsBff(req:IncomingMessage,res:ServerResponse,url:URL,session:SettingsSession,options:{origin:string;now?:()=>number},apiBase:string|undefined,invalidate:()=>void){
 const fail=(status:number)=>{res.writeHead(status,{'Content-Type':'text/html; charset=utf-8'});res.end('<h1>Nicht verfügbar</h1>');};
 const post=req.method==='POST',now=options.now??Date.now;let q=url.searchParams;
 if(post){if(req.headers.origin!==options.origin)return fail(403);if(req.headers['content-type']!=='application/x-www-form-urlencoded')return fail(415);const body=await readFormBody(req,res,8192);if(body===null)return;q=new URLSearchParams(body);if(q.getAll('csrf').length!==1||q.get('csrf')!==session.csrf)return fail(403);}
 const tenant=q.get('tenant')??'',expected=q.get('expectedVersion')??'',action=q.get('action'),allowed=post?['tenant','csrf','expectedVersion','action','nonce','language','timezone','currency']:['tenant'];
 if((post&&url.search)||!tenantUuid.test(tenant)||q.getAll('tenant').length!==1||[...q.keys()].some(k=>!allowed.includes(k)||q.getAll(k).length!==1)||(post&&(!/^(0|[1-9][0-9]*)$/.test(expected)||Number(expected)>=2147483647||!['preview','publish'].includes(action??''))))return fail(400);
 if(!apiBase)return fail(503);
 const upstream=(body?:unknown)=>fetch(apiBase+'/tenants/'+tenant+'/configuration'+(body===undefined?'/administration':''),{method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+session.tokens.access_token,...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(5000)});
 const status=(r:Response)=>{if(r.status===401)invalidate();return fail([400,401,403].includes(r.status)?r.status:502);};
 try{
  const r=await upstream();if(!r.ok)return status(r);const s=await r.json() as any;
  if(s.role!=='admin'||!s.current||!Number.isInteger(s.current.version)||!Array.isArray(s.current.modules)||!Array.isArray(s.items)||s.items.length>50)throw Error();
  const chosen:Settings=post?{language:q.get('language')??'',timezone:q.get('timezone')??'',currency:q.get('currency')??''}:s.current.settings;
  const input=(k:string,v:unknown)=>`<input type="hidden" name="${k}" value="${e(String(v))}">`;
  const render=(code:number,message='',draft?:Draft)=>{res.writeHead(code,{'Content-Type':'text/html; charset=utf-8'});res.end(`<!doctype html><html lang="de"><meta charset="utf-8"><title>Einstellungen</title><h1>Einstellungen (nur Admin)</h1><a href="/workspace?tenant=${tenant}">Arbeitsbereich</a> <a href="/administration/settings?tenant=${tenant}">Aktuellen Stand neu laden</a> <a href="/administration/modules?tenant=${tenant}">Module und vollständige Historie</a><p>Nur gespeicherte Präferenzen: keine implementierte Übersetzung, Währungsumrechnung oder Steuerlogik. Bestehende Angebote, Aufträge und Abrechnungsvorbereitungen sowie explizite Belegwährungen bleiben unverändert. Keine automatischen Geschäftsdatenänderungen.</p><h2>Aktuell wirksam · Version ${s.current.version}</h2><p>${e(JSON.stringify(s.current.settings))}</p><p>Module bleiben unverändert: ${e(JSON.stringify(draft?.modules??s.current.modules))}</p>${message?`<p role="alert">${e(message)}</p>`:''}<h2>${draft?'Vorschau – noch nicht veröffentlicht':'Präferenzen bearbeiten'}</h2><form method="post" action="/administration/settings">${input('tenant',tenant)}${input('csrf',session.csrf)}${input('expectedVersion',post?expected:s.current.version)}${draft?input('nonce',draft.nonce):''}<label for="language">Sprache</label><select id="language" name="language">${['de','en'].map(v=>`<option value="${v}"${v===chosen.language?' selected':''}>${v}</option>`).join('')}</select><label for="timezone">Zeitzone</label><input id="timezone" name="timezone" required maxlength="255" list="zones" value="${e(chosen.timezone)}"><datalist id="zones">${[...new Set(['UTC',chosen.timezone,...Intl.supportedValuesOf('timeZone')])].map(v=>`<option value="${e(v)}">`).join('')}</datalist><p>IANA-Zeitzone oder ein vom bestehenden API akzeptierter Alias, z. B. UTC.</p><label for="currency">Standardwährung</label><select id="currency" name="currency">${Intl.supportedValuesOf('currency').map(v=>`<option value="${v}"${v===chosen.currency?' selected':''}>${v}</option>`).join('')}</select><button name="action" value="${draft?'publish':'preview'}">${draft?'Verbindlich veröffentlichen':'Änderungen prüfen'}</button></form><h2>Letzte geladene Historie (UTC)</h2>${s.items.map((h:any)=>`<p>Release ${h.version} · ${e(String(h.actor))} · ${e(String(h.created_at))} · ${e(JSON.stringify(h.settings))}</p>`).join('')}</html>`);};
  if(!post)return render(200);
  if(!valid(chosen))return render(400,'Ungültige Präferenzen.');
  if(Number(expected)!==s.current.version)return render(409,'Konflikt: Konfiguration geändert. Eingaben erhalten. Ausdrücklich neu laden; keine automatische Übernahme.');
  session.settingsDrafts=(session.settingsDrafts??[]).filter(d=>d.expires>now());
  if(action==='preview'){const draft:Draft={tenant,version:Number(expected),settings:chosen,modules:s.current.modules,nonce:randomBytes(32).toString('base64url'),expires:now()+600000};session.settingsDrafts.push(draft);session.settingsDrafts=session.settingsDrafts.slice(-10);return render(200,'Vorschau: keine Änderung veröffentlicht.',draft);}
  const draft=session.settingsDrafts.find(d=>d.nonce===q.get('nonce'));
  if(!draft||draft.tenant!==tenant||draft.version!==Number(expected)||JSON.stringify(draft.settings)!==JSON.stringify(chosen)||JSON.stringify(draft.modules)!==JSON.stringify(s.current.modules))return fail(403);
  session.settingsDrafts=session.settingsDrafts.filter(d=>d!==draft);
  const published=await upstream({expectedVersion:draft.version,modules:draft.modules,settings:draft.settings});
  if(published.status===409)return render(409,'Konflikt: Konfiguration geändert. Eingaben erhalten; neu laden und erneut prüfen.');if(!published.ok)return status(published);
  res.writeHead(302,{Location:'/administration/settings?tenant='+tenant});res.end();
 }catch{return fail(502);}
}
