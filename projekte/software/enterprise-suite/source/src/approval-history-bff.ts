import {tenantUuid,escapeHtml as e} from './workspace.js';
export async function approvalHistoryBff(req:any,res:any,url:URL,session:any,apiBase:string|undefined,invalidate:()=>void){
 const fail=(s:number)=>{res.writeHead(s,{'Content-Type':'text/html; charset=utf-8'});res.end('<h1>Nicht verfügbar</h1>');};
 const q=url.searchParams,tenant=q.get('tenant')??'',order=q.get('order')??'',record=q.get('record')??'',after=q.get('afterVersion')??'0',limit=q.get('limit')??'20';
 if([...q.keys()].some(k=>!['tenant','order','record','afterVersion','limit'].includes(k)||q.getAll(k).length!==1)||![tenant,order,record].every(v=>tenantUuid.test(v))||!/^(0|[1-9][0-9]*)$/.test(after)||Number(after)>2147483647||!/^[1-9][0-9]*$/.test(limit)||Number(limit)>50)return fail(400);
 if(!apiBase)return fail(503);
 try{
 const r=await fetch(apiBase+'/tenants/'+tenant+'/sales-orders/'+order+'/service-performance/'+record+'/approval-history?afterVersion='+after+'&limit='+limit,{method:'GET',headers:{authorization:'Bearer '+session.tokens.access_token},redirect:'error',signal:AbortSignal.timeout(5000)});
 if(r.status===401){invalidate();return fail(401);}if(!r.ok)return fail([400,403,404].includes(r.status)?r.status:502);
 const v=await r.json() as any;if(!Array.isArray(v.items)||v.items.length>Number(limit)||!v.state)throw Error();
 let previous=Number(after);for(const row of v.items){if(!Number.isInteger(row.after_version)||row.after_version<=previous||row.record_id!==record)throw Error();previous=row.after_version;}
 if(v.nextVersion!==null&&(!v.items.length||v.nextVersion!==previous))throw Error();
 const link='/orders/approval-history?tenant='+tenant+'&amp;order='+order+'&amp;record='+record;
 const text=(value:any)=>e(String(value??''));
 res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html lang="de"><meta charset="utf-8"><h1>Interne Freigabehistorie – keine Kundenabnahme</h1><p>Originalnachweis '+text(record)+'</p><p>Aktueller Stand: '+text(v.state.approval_state)+' · Version '+text(v.state.approval_version)+'</p><a href="/orders/performance?tenant='+tenant+'&amp;order='+order+'">Zur Leistungserfassung</a><ol>'+v.items.map((row:any)=>'<li data-version="'+row.after_version+'">'+text(row.command)+' · '+text(row.before_state)+'/'+text(row.before_version)+' → '+text(row.after_state)+'/'+text(row.after_version)+' · Actor '+text(row.actor)+' · Grund '+text(row.reason??'—')+' · UTC '+text(new Date(row.created_at).toISOString())+' · Konfiguration '+text(row.configuration_version)+' · Quelle '+text(row.record_id)+'</li>').join('')+'</ol>'+(!v.items.length?'<p>Keine Freigabeereignisse auf dieser Seite. Kein Initialereignis erfunden.</p>':'')+(v.nextVersion!==null?'<a href="'+link+'&amp;afterVersion='+v.nextVersion+'&amp;limit='+limit+'">Weitere Freigabeereignisse</a>':'')+(Number(after)>0?'<p><a href="'+link+'&amp;limit='+limit+'">Zum Anfang</a></p>':'')+'</html>');
 }catch{return fail(502);}
}
