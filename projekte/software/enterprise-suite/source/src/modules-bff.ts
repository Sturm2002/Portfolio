import {readFormBody} from './http-bounds.js';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {randomBytes} from 'node:crypto';
import {tenantUuid,escapeHtml as e} from './workspace.js';
import {resolveModules,type ModuleRef,type Capability} from './capabilities.js';
type Settings={language:string;timezone:string;currency:string};
type Release={version:number;source?:string;modules:ModuleRef[];settings:Settings;actor?:string;created_at?:string;audit_actor?:string;audit_action?:string};
type Snapshot={role:string;catalog:Capability[];current:Release;items:Release[];nextVersion:number|null};
type Draft={tenant:string;expectedVersion:number;modules:ModuleRef[];settings:Settings;expires:number;nonce:string};
export type ModuleSession={csrf:string;tokens:{access_token:string};moduleDrafts?:Draft[]};
const descriptions:Record<string,[string,string]>={core:['Kern','Technische Basis; erforderlich.'],legal_entities:['Gesellschaften','Gesellschaften anlegen; keine gesellschaftsspezifische Rechteverwaltung.'],business_partners:['Geschäftspartner','Kunden und Lieferanten als Stammdaten.'],products:['Artikel und Leistungen','Stammdaten mit Waren-/Dienstleistungsart und Einheit; keine Bestandsführung.'],purchasing_orders:['Einkaufsbestellungen','Interne Bestellungen bestätigen und stornieren; keine Lieferantenannahme.'],purchase_services:['Dienstleistungsnachweise Einkauf','Teilmengen und begründete vollständige Umkehr; keine rechtliche Abnahme.'],purchase_receipts:['Wareneingangsnachweise','Teilmengen und Umkehr; keine Lagerbuchung oder Bewertung.'],sales_quotes:['Angebotsentwürfe','Interne Angebotsentwürfe und Freigabe; kein Versand.'],sales_orders:['Auftragsentwürfe','Interne Aufträge mit Bestätigung und Storno.'],service_performance:['Leistungsnachweise','Interne Leistungserfassung und Umkehr.'],service_approval:['Interne Leistungsfreigabe','Vier-Augen-Freigabe und Widerruf; keine Kundenabnahme.'],billing_drafts:['Abrechnungsvorbereitung','Interne Entwürfe und Aufhebung; keine Rechnung, Finanzbuchung oder rechtliche Bewertung.']};
const text=(v:unknown)=>e(String(v??''));
function release(r:Release){return `<p>Version ${r.version} · ${r.version===0?'Legacy-Default – kein veröffentlichter Release':`Actor ${text(r.actor)} · UTC ${text(r.created_at)}`}</p><p>Module: ${r.modules.map(m=>text(m.id+'@'+m.version)).join(', ')}</p><p>Einstellungen: ${text(JSON.stringify(r.settings))}</p>${r.audit_actor!==undefined?`<p>Audit: ${text(r.audit_actor)} · ${text(r.audit_action)}</p>`:''}`;}
function page(tenant:string,csrf:string,s:Snapshot,selected:ModuleRef[],expected:number,message='',draft?:Draft){
 const url='/administration/modules?tenant='+tenant;
 const input=(k:string,v:unknown)=>`<input type="hidden" name="${k}" value="${text(v)}">`;
 const removed=s.current.modules.filter(m=>!selected.some(n=>n.id===m.id)),added=selected.filter(m=>!s.current.modules.some(n=>n.id===m.id));
 return `<!doctype html><html lang="de"><meta charset="utf-8"><title>Module und Konfiguration</title><h1>Module und Konfiguration</h1><a href="/workspace?tenant=${tenant}">Arbeitsbereich</a> <a href="${url}">Aktuellen Stand neu laden</a>${message?`<p role="alert">${text(message)}</p>`:''}<h2>Aktuell wirksam</h2>${release(s.current)}<p>Aktivieren erzeugt keine Geschäftsdaten und ändert keine Benutzerrechte. Deaktivieren löscht keine Daten: vorhandene Daten bleiben lesbar. Schreibbefehle einschließlich Umkehr und Widerruf sind bis zur erneuten Aktivierung gesperrt; Schutzprüfungen bleiben aktiv.</p><h2>${draft?'Vorschau – noch nicht veröffentlicht':'Module auswählen'}</h2>${draft?`<p>Erwartete Version ${expected}. Hinzu: ${added.map(m=>text(m.id)).join(', ')||'keine'}. Entfällt: ${removed.map(m=>text(m.id)).join(', ')||'keine'}. Aktiv danach: ${selected.map(m=>text(m.id)).join(', ')}.</p><p>Einstellungen bleiben unverändert: ${text(JSON.stringify(draft.settings))}</p>`:''}<form method="post" action="/administration/modules">${input('tenant',tenant)}${input('csrf',csrf)}${input('expectedVersion',expected)}${draft?input('nonce',draft.nonce):''}${s.catalog.map(m=>{const key=m.id+'@'+m.version,checked=selected.some(n=>n.id===m.id&&n.version===m.version),d=descriptions[m.id]??[m.id,''];return `<fieldset><legend>${text(d[0])}</legend><label for="m-${text(m.id)}">${text(key)}</label> <input id="m-${text(m.id)}" type="checkbox" name="module" value="${text(key)}"${checked?' checked':''}${m.id==='core'||draft?' disabled':''}>${checked&&(m.id==='core'||draft)?input('module',key):''}<p>${text(d[1])}</p><p>Benötigt: ${m.dependencies.map(dep=>text(dep.id+'@'+dep.version)).join(', ')||'keine'}</p></fieldset>`;}).join('')}<button name="action" value="${draft?'publish':'preview'}">${draft?'Verbindlich veröffentlichen':'Änderungen prüfen'}</button></form><h2>Veröffentlichte Historie (aufsteigend)</h2>${s.items.map(r=>`<details data-version="${r.version}"><summary>Release ${r.version}</summary>${release(r)}</details>`).join('')||'<p>Keine Releases auf dieser Seite. Keine Historie erfunden.</p>'}${s.nextVersion!==null?`<a href="${url}&amp;afterVersion=${s.nextVersion}&amp;limit=${s.items.length}">Weitere Releases</a>`:''}</html>`;
}
export async function modulesBff(req:IncomingMessage,res:ServerResponse,url:URL,session:ModuleSession,options:{origin:string;now?:()=>number},apiBase:string|undefined,invalidate:()=>void){
 const fail=(status:number)=>{res.writeHead(status,{'Content-Type':'text/html; charset=utf-8'});res.end('<h1>Nicht verfügbar</h1>');};
 const now=options.now??Date.now,post=req.method==='POST';let q=url.searchParams;
 if(post){if(req.headers.origin!==options.origin)return fail(403);if(req.headers['content-type']!=='application/x-www-form-urlencoded')return fail(415);const body=await readFormBody(req,res,8192);if(body===null)return;q=new URLSearchParams(body);if(q.getAll('csrf').length!==1||q.get('csrf')!==session.csrf)return fail(403);}
 const tenant=q.get('tenant')??'',after=q.get('afterVersion')??'0',limit=q.get('limit')??'20',expected=q.get('expectedVersion')??'',action=q.get('action');
 const allowed=post?['tenant','csrf','expectedVersion','module','action','nonce']:['tenant','afterVersion','limit'];
 if((post&&url.search)||!tenantUuid.test(tenant)||q.getAll('tenant').length!==1||[...q.keys()].some(k=>!allowed.includes(k)||(k!=='module'&&q.getAll(k).length!==1))||(!post&&(!/^(0|[1-9][0-9]*)$/.test(after)||Number(after)>2147483647||!/^[1-9][0-9]*$/.test(limit)||Number(limit)>50))||(post&&(!/^(0|[1-9][0-9]*)$/.test(expected)||Number(expected)>=2147483647||!['preview','publish'].includes(action??'')||q.getAll('module').length>32)))return fail(400);
 if(!apiBase)return fail(503);
 const upstream=(path:string,body?:unknown)=>fetch(apiBase+'/tenants/'+tenant+'/configuration'+path,{method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+session.tokens.access_token,...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(5000)});
 try{
  const r=await upstream('/administration?afterVersion='+(post?'0':after)+'&limit='+(post?'20':limit));if(r.status===401){invalidate();return fail(401);}if(!r.ok)return fail([400,403].includes(r.status)?r.status:502);
  const s=await r.json() as Snapshot;if(s.role!=='admin'||!Array.isArray(s.catalog)||!Array.isArray(s.items)||s.items.length>50||!s.current||!Number.isInteger(s.current.version))throw Error();
  const render=(status:number,selected:ModuleRef[],version:number,message='',draft?:Draft)=>{res.writeHead(status,{'Content-Type':'text/html; charset=utf-8'});res.end(page(tenant,session.csrf,s,selected,version,message,draft));};
  if(!post)return render(200,s.current.modules,s.current.version);
  const refs=q.getAll('module').map(v=>{const [id,version,...extra]=v.split('@');return {id,version:extra.length?'':version};});
  let modules:ModuleRef[];try{modules=resolveModules(refs,s.catalog);}catch{return render(400,refs,Number(expected),'Ungültige Auswahl: unbekanntes Modul/Version, Duplikat oder fehlende Abhängigkeit. Benötigte Module ausdrücklich auswählen.');}
  if(s.current.version!==Number(expected))return render(409,modules,Number(expected),'Konflikt: Stand geändert. Auswahl bleibt erhalten. Aktuellen Stand ausdrücklich neu laden; keine automatische Übernahme.');
  session.moduleDrafts=(session.moduleDrafts??[]).filter(d=>d.expires>now());
  if(action==='preview'){
   const draft:Draft={tenant,expectedVersion:Number(expected),modules,settings:s.current.settings,expires:now()+600000,nonce:randomBytes(32).toString('base64url')};session.moduleDrafts.push(draft);session.moduleDrafts=session.moduleDrafts.slice(-10);return render(200,modules,Number(expected),'Vorschau: es wurden keine Änderungen veröffentlicht.',draft);
  }
  const drafts=session.moduleDrafts,draft=drafts.find(d=>d.nonce===q.get('nonce'));
  if(!draft||draft.tenant!==tenant||draft.expectedVersion!==Number(expected)||JSON.stringify(draft.modules)!==JSON.stringify(modules)||JSON.stringify(draft.settings)!==JSON.stringify(s.current.settings))return fail(403);
  // Consume before awaiting: simultaneous submissions cannot reuse the same preview.
  session.moduleDrafts=drafts.filter(d=>d!==draft);
  const published=await upstream('',{expectedVersion:draft.expectedVersion,modules:draft.modules,settings:draft.settings});
  if(published.status===401){invalidate();return fail(401);}if(published.status===409)return render(409,modules,Number(expected),'Konflikt: Stand geändert. Auswahl erhalten; neu laden und erneut prüfen.');if(!published.ok)return fail([400,403].includes(published.status)?published.status:502);
  res.writeHead(302,{Location:'/administration/modules?tenant='+tenant});res.end();
 }catch{return fail(502);}
}
