import {readFormBody} from './http-bounds.js';
import {randomUUID} from 'node:crypto';
import {tenantUuid,escapeHtml as e} from './workspace.js';
export function statusForms(tenant:string,id:string,version:number,status:string,csrf:string,reason='',requestId:string=randomUUID()){
 const form=(command:string)=>'<form method="post" action="/orders/'+command+'">'+Object.entries({tenant,order:id,csrf,expectedStatusVersion:String(version),request_id:requestId}).map(([k,v])=>'<input type="hidden" name="'+k+'" value="'+e(v)+'">').join('')+(command==='cancel'?'<label for="reason">Stornogrund (intern)</label><textarea id="reason" name="reason" required maxlength="500">'+e(reason)+'</textarea>':'')+'<button>'+ (command==='confirm'?'Intern bestätigen':'Intern stornieren')+'</button></form>';
 return (status==='DRAFT'?form('confirm'):'')+(['DRAFT','CONFIRMED'].includes(status)?form('cancel'):'');
}
export async function orderStatus(req:any,res:any,url:URL,session:any,options:any,apiBase:string|undefined,invalidate:()=>void){
 const json=(s:number)=>{res.writeHead(s,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'unavailable'}));};
 if(req.headers.origin!==options.origin)return json(403);if(req.headers['content-type']!=='application/x-www-form-urlencoded')return json(415);
 const body=await readFormBody(req,res,4096);if(body===null)return;
 const v=new URLSearchParams(body),command=url.pathname==='/orders/confirm'?'confirm':'cancel',allowed=['tenant','order','csrf','expectedStatusVersion','request_id',...(command==='cancel'?['reason']:[])];
 if(v.getAll('csrf').length!==1||v.get('csrf')!==session.csrf)return json(403);
 const tenant=v.get('tenant')??'',id=v.get('order')??'',version=v.get('expectedStatusVersion')??'',request=v.get('request_id')??'',reason=v.get('reason')??'';
 if(url.search||[...v.keys()].some(k=>!allowed.includes(k)||v.getAll(k).length!==1)||!tenantUuid.test(tenant)||!tenantUuid.test(id)||!tenantUuid.test(request)||!/^(0|[1-9][0-9]*)$/.test(version)||Number(version)>2147483646||(command==='cancel'&&(!reason.trim()||reason.length>500||/[\u0000-\u001f\u007f-\u009f]/.test(reason))))return json(400);
 if(!apiBase)return json(503);
 try{const r=await fetch(apiBase+'/tenants/'+tenant+'/sales-orders/'+id+'/'+command,{method:'POST',headers:{authorization:'Bearer '+session.tokens.access_token,'content-type':'application/json'},body:JSON.stringify({expectedStatusVersion:Number(version),request_id:request,...(command==='cancel'?{reason}:{})}),redirect:'error',signal:AbortSignal.timeout(5000)});
 if(r.status===401){invalidate();return json(401);}if(r.status===409){res.writeHead(409,{'Content-Type':'text/html; charset=utf-8'});return res.end('<h1>Konflikt</h1><p>Nicht automatisch erneut gesendet. Statuskonflikt oder noch positive Leistung: Leistungen zuerst vollständig rücknehmen (Modul gegebenenfalls wieder aktivieren). Aktuellen Status neu laden.</p><a href="/orders?tenant='+tenant+'&amp;order='+id+'">Aktueller Auftrag</a>'+statusForms(tenant,id,Number(version),command==='confirm'?'DRAFT':'CONFIRMED',session.csrf,reason,request));}
  if(!r.ok){if(r.status===403){res.writeHead(403,{'Content-Type':'text/html; charset=utf-8'});return res.end('<h1>Schreiben gesperrt</h1><p>Nur Administratoren mit aktiviertem sales_orders dürfen bestätigen oder stornieren. Keine automatische Wiederholung.</p><a href="/orders?tenant='+tenant+'&amp;order='+id+'">Auftrag</a>');}return json([400,404].includes(r.status)?r.status:502);}res.writeHead(302,{Location:'/orders?tenant='+tenant+'&order='+id});res.end();
 }catch{return json(502);}
}
