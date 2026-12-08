import {documentQuery,documentFormQuery} from './document-search.js';
import {partnerStatusPage} from './partner-status-page.js';
import {productStatusPage} from './product-status-page.js';
import {requestTelemetry,type RequestLog} from './request-telemetry.js';
import {configureHttpServer,type HttpTimeouts,readFormBody} from './http-bounds.js';
import {settingsBff,type SettingsSession} from './settings-bff.js';
import {membershipsBff,type MembershipSession} from './memberships-bff.js';
import {modulesBff,type ModuleSession} from './modules-bff.js';
import {salesOverviewBff} from './sales-overview-bff.js';
import {documentFlowBff} from './document-flow-bff.js';
import {purchaseFlowBff} from './purchase-document-flow-bff.js';
import {overviewBff} from './purchasing-overview-bff.js';
import {purchasingBff} from './purchasing-bff.js';
import {purchaseServicesBff} from './purchase-services-bff.js';
import {receiptsBff} from './receipts-bff.js';
import {billingBff} from './billing-bff.js';
import {orderStatus} from './order-status-bff.js';
import {approvalHistoryBff} from './approval-history-bff.js';
import {performanceBff} from './performance-bff.js';
import {orderWorkflow} from './order-workflow-bff.js';
import {quoteEdit} from './quote-edit-bff.js';
import {quotePicker,quotePickerFields,quotePickerHtml} from './quote-picker.js';
import {formLines} from './quote-form.js';
import {quotePage} from './quotes-page.js';
import {validQuote} from './quotes.js';
import {partnerPage,partnerEditPage} from './partners-page.js';
import {productEditPage,productPage} from './products-page.js';
import {validProduct} from './products.js';
import {createServer} from 'node:http';
import {shutdownFor} from './shutdown.js';
import {randomBytes} from 'node:crypto';
import * as oidc from 'openid-client';
import {masterdataQuery} from './masterdata-search.js';
import {discoveryQuery} from './discovery.js';
import {workspacePage,tenantPicker,tenantUuid} from './workspace.js';

export interface BffOptions {requestLog?:RequestLog;apiBase?:string;issuer:string;origin:string;clientId:string;clientSecret:string;allowLocalHttp?:boolean;transportIssuer?:string;now?:()=>number;httpTimeouts?:Partial<HttpTimeouts>}
const random=()=>randomBytes(32).toString('base64url');
type Pending={state:string;nonce:string;verifier:string;expires:number};
type Session=SettingsSession & ModuleSession & MembershipSession & {subject:string;csrf:string;expires:number;tokens:oidc.TokenEndpointResponse};
export async function createBff(options:BffOptions){
 const local=(u:URL)=>['localhost','127.0.0.1','keycloak'].includes(u.hostname);
 const issuerUrl=new URL(options.issuer),originUrl=new URL(options.origin);
 if(originUrl.origin!==options.origin||issuerUrl.username||issuerUrl.password||issuerUrl.search||issuerUrl.hash||!options.clientSecret||!options.clientId)throw Error('invalid_configuration');
 for(const u of [issuerUrl,originUrl,...(options.transportIssuer?[new URL(options.transportIssuer)]:[])])if(u.protocol!=='https:'&&!(options.allowLocalHttp&&u.protocol==='http:'&&local(u)))throw Error('invalid_configuration');
 if(options.allowLocalHttp&&(!local(originUrl)||!local(issuerUrl)))throw Error('invalid_configuration');
 let apiBase:string|undefined;
 if(options.apiBase){const u=new URL(options.apiBase);if(u.origin!==options.apiBase||u.username||u.password||(u.protocol!=='https:'&&!(options.allowLocalHttp&&u.protocol==='http:'&&['localhost','127.0.0.1','api'].includes(u.hostname))))throw Error('invalid_configuration');apiBase=u.origin;}
 const now=options.now??Date.now;
 const config=await oidc.discovery(new URL(options.issuer),options.clientId,{client_secret:options.clientSecret,id_token_signed_response_alg:'RS256'},undefined,{
  execute:[...(options.allowLocalHttp?[oidc.allowInsecureRequests]:[]),oidc.enableNonRepudiationChecks],
  [oidc.customFetch]:async(input,init)=>{
   const url=new URL(String(input));
   if(url.origin!==issuerUrl.origin||!(url.pathname===issuerUrl.pathname+'/.well-known/openid-configuration'||url.pathname.startsWith(issuerUrl.pathname.replace(/\/$/,'')+'/')))throw Error('untrusted_endpoint');
   if(options.transportIssuer&&url.href.startsWith(options.issuer+'/')){const transport=new URL(options.transportIssuer);url.host=transport.host;url.protocol=transport.protocol;}
   return fetch(url,{...init,redirect:'error',signal:AbortSignal.timeout(5000)} as RequestInit);
  }
 });
 const metadata=config.serverMetadata();
 for(const endpoint of [metadata.authorization_endpoint,metadata.token_endpoint,metadata.jwks_uri]){
  if(!endpoint)throw Error('untrusted_endpoint');const u=new URL(endpoint);if(u.origin!==issuerUrl.origin||!u.pathname.startsWith(issuerUrl.pathname.replace(/\/$/,'')+'/')||u.username||u.password||u.hash)throw Error('untrusted_endpoint');
 }
 if(metadata.end_session_endpoint!==undefined){
  let u:URL;try{u=new URL(metadata.end_session_endpoint);}catch{throw Error('untrusted_endpoint');}
  if(u.origin!==issuerUrl.origin||!u.pathname.startsWith(issuerUrl.pathname.replace(/\/$/,'')+'/')||u.username||u.password||u.hash||u.search)throw Error('untrusted_endpoint');
 }
 const pending=new Map<string,Pending>(),sessions=new Map<string,Session>(),logouts=new Map<string,{state:string;expires:number}>();
 const cleanup=()=>{for(const [id,p] of logouts)if(p.expires<=now())logouts.delete(id);for(const [id,p] of pending)if(p.expires<=now())pending.delete(id);for(const [id,s] of sessions)if(s.expires<=now())sessions.delete(id);};
 const cleanupTimer=setInterval(cleanup,30000);cleanupTimer.unref();
 const knownRoutes=new Set(['/orders/overview.csv','/purchasing/overview.csv','/health/live','/health/ready','/','/auth/login','/auth/callback','/auth/logout','/auth/logout/local','/auth/logout/callback','/auth/me','/workspace','/partners','/partners/edit','/products/status','/products/edit','/products','/quotes','/quotes/edit','/quotes/release','/quotes/order-draft','/orders','/orders/confirm','/orders/cancel','/orders/performance','/orders/approval-history','/orders/overview','/orders/document-flow','/administration/settings','/administration/memberships','/administration/modules','/purchases','/purchasing/edit','/purchases/new','/purchases/confirm','/purchases/cancel','/purchasing/services','/purchasing/receipts','/purchasing/overview','/purchasing/document-flow','/billing-drafts','/billing-drafts/new','/billing-drafts/void']);
 const server=createServer(async(req,res)=>{
  requestTelemetry(req,res,()=>{try{const path=new URL(req.url??'',options.origin).pathname;return knownRoutes.has(path)?path:'unmatched';}catch{return 'unmatched';}},options.requestLog);
  res.setHeader('Cache-Control','no-store');res.setHeader('Pragma','no-cache');res.setHeader('Expires','0');
  res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  if(originUrl.protocol==='https:')res.setHeader('Strict-Transport-Security','max-age=31536000');
  // Chromium applies form-action to the POST logout redirect; only the validated IdP origin is allowed.
  res.setHeader('Content-Security-Policy',`default-src 'none'; script-src 'none'; style-src 'self'; connect-src 'self'; form-action 'self'${metadata.end_session_endpoint?' '+new URL(metadata.end_session_endpoint).origin:''}; base-uri 'none'; frame-ancestors 'none'`);
  // Chromium sends Origin: null on form POST with no-referrer. Fetch Metadata is
  // browser-controlled: accept only same-origin document navigations; route CSRF checks remain mandatory.
  if(req.headers.origin==='null'&&req.headers['sec-fetch-site']==='same-origin'&&req.headers['sec-fetch-mode']==='navigate'&&req.headers['sec-fetch-dest']==='document')req.headers.origin=options.origin;
  const cookie=(value:string,maxAge:number)=>res.setHeader('Set-Cookie',`suite_bff=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${options.origin.startsWith('https:')?'; Secure':''}`);
  const logoutCookie=(value:string,maxAge:number)=>res.appendHeader('Set-Cookie',`suite_logout=${value}; HttpOnly; SameSite=Lax; Path=/auth/logout/callback; Max-Age=${maxAge}${options.origin.startsWith('https:')?'; Secure':''}`);
  const redirect=(location:string)=>{res.writeHead(302,{Location:location});res.end();};
  const json=(status:number,value:unknown)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
  try{
   cleanup();
   const id=/(?:^|;\s*)suite_bff=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie??'')?.[1]??'';
   const session=sessions.get(id);if(!req.url?.startsWith('/')||req.url.startsWith('//'))return json(400,{error:'invalid_request'});const url=new URL(req.url,options.origin);
   if(['/health/live','/health/ready'].includes(url.pathname)){
    if(req.method!=='GET'){res.setHeader('Allow','GET');return json(405,{error:'method_not_allowed'});}
    if(url.search)return json(400,{error:'invalid_request'});
    if(url.pathname==='/health/live')return json(200,{status:'ok'});
    if(lifecycle.draining)return json(503,{status:'unavailable'});
    let ready=false;
    if(apiBase)try{const upstream=await fetch(apiBase+'/health/ready',{redirect:'error',signal:AbortSignal.timeout(1500)});ready=upstream.status===200;await upstream.body?.cancel();}catch{}
    ready=ready&&!lifecycle.draining;
    return json(ready?200:503,{status:ready?'ok':'unavailable'});
   }
   if(lifecycle.draining)return json(503,{error:'unavailable'});
   if(req.method==='GET'&&url.pathname==='/auth/login'){
    sessions.delete(id);pending.delete(id);
    const verifier=oidc.randomPKCECodeVerifier();const p={state:random(),nonce:random(),verifier,expires:now()+300000};
    const pendingId=random();pending.set(pendingId,p);cookie(pendingId,300);
    return redirect(oidc.buildAuthorizationUrl(config,{redirect_uri:options.origin+'/auth/callback',scope:'openid',state:p.state,nonce:p.nonce,code_challenge:await oidc.calculatePKCECodeChallenge(verifier),code_challenge_method:'S256'}).href);
   }
   if(req.method==='GET'&&url.pathname==='/auth/callback'){
    const p=pending.get(id);pending.delete(id);
    if(!p||p.state!==url.searchParams.get('state'))return json(400,{error:'invalid_login'});
    const tokens=await oidc.authorizationCodeGrant(config,url,{pkceCodeVerifier:p.verifier,expectedNonce:p.nonce,expectedState:p.state,idTokenExpected:true});
    const claims=tokens.claims()!;if(!claims.sub)throw Error('missing_subject');
    // Decoding only tightens lifetime; API alone verifies/access-authorizes this token.
    let accessExpiry=Infinity;if(tokens.access_token.split('.').length===3){try{const exp=JSON.parse(Buffer.from(tokens.access_token.split('.')[1],'base64url').toString()).exp;accessExpiry=typeof exp==='number'&&Number.isFinite(exp)?exp*1000:0;}catch{accessExpiry=0;}}
    sessions.delete(id);const sid=random();sessions.set(sid,{subject:claims.sub,csrf:random(),expires:Math.min(now()+900000,claims.exp*1000,accessExpiry,now()+(typeof tokens.expires_in==='number'&&Number.isFinite(tokens.expires_in)?Math.max(0,tokens.expires_in)*1000:0)),tokens});cookie(sid,900);return redirect('/');
   }
   if(req.method==='GET'&&url.pathname==='/auth/logout/callback'){
    const marker=/(?:^|;\s*)suite_logout=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.headers.cookie??'')?.[1]??'';const p=logouts.get(marker);logouts.delete(marker);logoutCookie('',0);
    if(!p||url.searchParams.getAll('state').length!==1||p.state!==url.searchParams.get('state'))return json(400,{error:'invalid_logout'});
    return redirect('/');
   }
   if(req.method==='POST'&&['/auth/logout','/auth/logout/local'].includes(url.pathname)){
    if(!session||req.headers.origin!==options.origin||req.headers['content-type']!=='application/x-www-form-urlencoded')return json(403,{error:'forbidden'});
    const body=await readFormBody(req,res,2048);if(body===null)return;
    const values=new URLSearchParams(body);if(values.getAll('csrf').length!==1||values.get('csrf')!==session.csrf)return json(403,{error:'forbidden'});
    sessions.delete(id);cookie('',0);
    if(url.pathname==='/auth/logout/local')return redirect('/?logout=local');
    if(!metadata.end_session_endpoint)return json(503,{error:'provider_logout_unavailable',localSessionEnded:true});
    const marker=random(),state=random();logouts.set(marker,{state,expires:now()+120000});logoutCookie(marker,120);
    const target=new URL(metadata.end_session_endpoint);target.search=new URLSearchParams({client_id:options.clientId,id_token_hint:session.tokens.id_token!,post_logout_redirect_uri:options.origin+'/auth/logout/callback',state}).toString();return redirect(target.href);
   }
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/administration/settings'){if(!session)return json(401,{error:'unauthenticated'});return settingsBff(req,res,url,session,options,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/administration/memberships'){if(!session)return json(401,{error:'unauthenticated'});return membershipsBff(req,res,url,session,options,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/administration/modules'){if(!session)return json(401,{error:'unauthenticated'});return modulesBff(req,res,url,session,options,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(req.method==='GET'&&url.pathname==='/purchasing/document-flow'){if(!session)return json(401,{error:'unauthenticated'});return purchaseFlowBff(res,url,session,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(req.method==='GET'&&url.pathname==='/orders/document-flow'){if(!session)return json(401,{error:'unauthenticated'});return documentFlowBff(res,url,session,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(req.method==='GET'&&['/orders/overview','/orders/overview.csv'].includes(url.pathname)){if(!session)return json(401,{error:'unauthenticated'});return salesOverviewBff(res,url,session,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(req.method==='GET'&&['/purchasing/overview','/purchasing/overview.csv'].includes(url.pathname)){if(!session)return json(401,{error:'unauthenticated'});return overviewBff(res,url,session,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/purchasing/services'){if(!session)return json(401,{error:'unauthenticated'});return purchaseServicesBff(req,res,url,session,options,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/purchasing/receipts'){if(!session)return json(401,{error:'unauthenticated'});return receiptsBff(req,res,url,session,options,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(['GET','POST'].includes(req.method??'')&&['/purchases','/purchasing/edit','/purchases/new','/purchases/confirm','/purchases/cancel'].includes(url.pathname)){if(!session)return json(401,{error:'unauthenticated'});return purchasingBff(req,res,url,session,options,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(['GET','POST'].includes(req.method??'')&&['/billing-drafts','/billing-drafts/new','/billing-drafts/void'].includes(url.pathname)){if(!session)return json(401,{error:'unauthenticated'});return billingBff(req,res,url,session,options,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(req.method==='GET'&&url.pathname==='/orders/approval-history'){if(!session)return json(401,{error:'unauthenticated'});return approvalHistoryBff(req,res,url,session,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/orders/performance'){if(!session)return json(401,{error:'unauthenticated'});return performanceBff(req,res,url,session,options,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(req.method==='POST'&&['/orders/confirm','/orders/cancel'].includes(url.pathname)){if(!session)return json(401,{error:'unauthenticated'});return orderStatus(req,res,url,session,options,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if((req.method==='POST'&&['/quotes/release','/quotes/order-draft'].includes(url.pathname))||(req.method==='GET'&&url.pathname==='/orders')){if(!session)return json(401,{error:'unauthenticated'});return orderWorkflow(req,res,url,session,options,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/quotes/edit'){if(!session)return json(401,{error:'unauthenticated'});return quoteEdit(req,res,url,session,options,apiBase,()=>{sessions.delete(id);cookie('',0);});}
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/quotes'){
    if(!session)return json(401,{error:'unauthenticated'});const post=req.method==='POST';let values=url.searchParams;
    if(post){if(req.headers.origin!==options.origin)return json(403,{error:'forbidden'});if(req.headers['content-type']!=='application/x-www-form-urlencoded')return json(415,{error:'unsupported_media_type'});const body=await readFormBody(req,res,32768);if(body===null)return;values=new URLSearchParams(body);if(values.getAll('csrf').length!==1||values.get('csrf')!==session.csrf)return json(403,{error:'forbidden'});}
    const allowed=post?['tenant','csrf','quote_number','legal_entity_id','customer_id','product_id','currency','quantity','unit_price','action',...quotePickerFields]:['tenant','cursor','quote','version','q','customer_id','status','limit'];
    const tenant=values.get('tenant')??'',quote=values.get('quote'),cursor=values.get('cursor'),version=values.get('version');if(version!==null&&(!quote||! /^[1-9][0-9]*$/.test(version)||Number(version)>2147483647))return json(400,{error:'invalid_version'});
    if((post&&url.search)||[...values.keys()].some(k=>(!allowed.includes(k)&&!(post&&/^(product_id|quantity|unit_price)_(0|[1-9][0-9]?)$/.test(k)))||values.getAll(k).length!==1)||values.getAll('tenant').length!==1||!tenantUuid.test(tenant)||(quote!==null&&!tenantUuid.test(quote))||(quote&&cursor))return json(400,{error:'invalid_request'});
    const searchQuery=post?{}:documentFormQuery(values);if(quote&&Object.keys(searchQuery).some(k=>k!=='cursor'))return json(400,{error:'invalid_query'});try{documentQuery(searchQuery,tenant,'sales-quotes');}catch{return json(400,{error:'invalid_cursor'});}
    let parsedLines:any[]=[];try{if(post)parsedLines=formLines(values);}catch{return json(400,{error:'invalid_lines'});}const body={quote_number:values.get('quote_number'),legal_entity_id:values.get('legal_entity_id'),customer_id:values.get('customer_id'),currency:values.get('currency'),lines:parsedLines};
    const action=values.get('action')??'save';if(post&&!['save','add','search','customer_next','product_next'].includes(action)&&!/^remove:(0|[1-9][0-9]?)$/.test(action))return json(400,{error:'invalid_action'});if(post&&action==='save'){try{validQuote(body);}catch{return json(400,{error:'invalid_quotation'});}}if(!apiBase)return json(503,{error:'unavailable'});
    const upstreamGet=(path:string)=>fetch(apiBase+'/tenants/'+tenant+'/'+path,{headers:{authorization:'Bearer '+session.tokens.access_token},redirect:'error',signal:AbortSignal.timeout(5000)});
    try{
     const upstream=post&&action==='save'?await fetch(apiBase+'/tenants/'+tenant+'/sales-quotes',{method:'POST',headers:{authorization:'Bearer '+session.tokens.access_token,'content-type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(5000)}):await upstreamGet('sales-quotes'+(quote?'/'+quote+(version?'/versions/'+version:''):Object.keys(searchQuery).length?'?'+new URLSearchParams(searchQuery):''));
     if(upstream.status===401){sessions.delete(id);cookie('',0);return json(401,{error:'reauthentication_required'});}
     if([400,403,404,409].includes(upstream.status)){res.statusCode=upstream.status;res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(quotePage(tenant,session.csrf,[],null,[],[],[],upstream.status===409?'Angebotsnummer bereits vorhanden.':upstream.status===403?'Forbidden: keine Berechtigung oder Modul deaktiviert.':'Ungültiger Entwurf oder nicht gefunden.',undefined,post?body:undefined,post?quotePickerHtml(values,{nextCursor:null},{nextCursor:null}):''));}
     if(!upstream.ok)return json(502,{error:'unavailable'});if(post&&action==='save')return redirect('/quotes?tenant='+tenant);
     const result=await upstream.json() as any;if(quote){const h=await upstreamGet('sales-quotes/'+quote+'/versions');if(!h.ok)throw Error();result.history=await h.json();res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(quotePage(tenant,session.csrf,[],null,[],[],[],'',result));}
     if(!Array.isArray(result.items)||result.items.length>50)throw Error();if(result.nextCursor!==null)documentQuery({...searchQuery,cursor:result.nextCursor},tenant,'sales-quotes');
     const get=async(path:string)=>{const r=await upstreamGet(path);if(!r.ok)throw Object.assign(Error(),{status:r.status});return r.json() as Promise<any>;};
     const entityResponse=await upstreamGet('legal-entities');if(!entityResponse.ok)throw Object.assign(Error(),{status:entityResponse.status});const entities=await entityResponse.json() as any[];
     const picker=await quotePicker(values,tenant,get,body.lines,post?body.customer_id??'':'');const customers=picker.customers,products=picker.products;
     res.setHeader('Content-Type','text/html; charset=utf-8');if(post){if(action==='add'){if(body.lines.length>=50)return json(400,{error:'line_limit'});body.lines.push({product_id:'',quantity:'',unit_price:''});}else if(action.startsWith('remove:')){const i=Number(action.slice(7));if(body.lines.length<=1||i>=body.lines.length)return json(400,{error:'invalid_remove'});body.lines.splice(i,1);}return res.end(quotePage(tenant,session.csrf,result.items,result.nextCursor,entities,customers,products,'',undefined,body,picker.html));}return res.end(quotePage(tenant,session.csrf,result.items,result.nextCursor,entities,customers,products,'',undefined,undefined,picker.html,values));
    }catch(error){if((error as any).status===401){sessions.delete(id);cookie('',0);return json(401,{error:'reauthentication_required'});}if((error as any).status===400)return json(400,{error:'invalid_query'});if((error as any).status===403)return json(403,{error:'forbidden'});return json(502,{error:'catalog_or_upstream_unavailable',message:'Katalog zu groß oder nicht verfügbar; keine unvollständige Auswahl.'});}
   }
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/partners/status'){
    if(!session)return json(401,{error:'unauthenticated'});const post=req.method==='POST';let values=url.searchParams;
    if(post){if(req.headers.origin!==options.origin)return json(403,{error:'forbidden'});if(req.headers['content-type']!=='application/x-www-form-urlencoded')return json(415,{error:'unsupported_media_type'});const body=await readFormBody(req,res,8192);if(body===null)return;values=new URLSearchParams(body);if(values.getAll('csrf').length!==1||values.get('csrf')!==session.csrf)return json(403,{error:'forbidden'});}
    const allowed=post?['tenant','partner','csrf','request_id','expectedStatusVersion','status','reason']:['tenant','partner','afterVersion'];const tenant=values.get('tenant')??'',partner=values.get('partner')??'',after=values.get('afterVersion');
    if((post&&url.search)||[...values.keys()].some(k=>!allowed.includes(k)||values.getAll(k).length!==1)||!tenantUuid.test(tenant)||!tenantUuid.test(partner)||(after!==null&&(!/^(0|[1-9][0-9]*)$/.test(after)||Number(after)>2147483647)))return json(400,{error:'invalid_request'});
    const version=values.get('expectedStatusVersion')??'',status=values.get('status'),reason=values.get('reason')??'',request=values.get('request_id')??'';
    if(post&&(!tenantUuid.test(request)||!/^(0|[1-9][0-9]*)$/.test(version)||Number(version)>=2147483647||!['ACTIVE','INACTIVE'].includes(status??'')||(status==='INACTIVE'&&!reason.trim())||[...reason].length>500||/[\u0000-\u001f\u007f-\u009f]/.test(reason)))return json(400,{error:'invalid_request'});
    if(!apiBase)return json(503,{error:'unavailable'});try{const endpoint=apiBase+'/tenants/'+tenant+'/business-partners/'+partner;const upstream=await fetch(endpoint+(post?'/status':'/status-history'+(after?'?afterVersion='+after:'')),{method:post?'POST':'GET',headers:{authorization:'Bearer '+session.tokens.access_token,...(post?{'content-type':'application/json'}:{})},body:post?JSON.stringify({request_id:request,expectedStatusVersion:Number(version),status,...(reason?{reason}:{})}):undefined,redirect:'error',signal:AbortSignal.timeout(5000)});
    if(upstream.status===401){sessions.delete(id);cookie('',0);return json(401,{error:'reauthentication_required'});}
    if([400,403,404,409].includes(upstream.status)){res.statusCode=upstream.status;res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(partnerStatusPage(tenant,partner,session.csrf,{current:{status:'Nicht neu geladen',status_version:version},items:[],nextVersion:null},values,upstream.status===409?'Konflikt: Eingabe und erwartete Statusversion bleiben erhalten. Aktuellen Status neu laden.':'Ungültig, nicht gefunden oder keine Berechtigung/Modul deaktiviert.'));}
    if(!upstream.ok)return json(502,{error:'unavailable'});if(post)return redirect('/partners/status?tenant='+tenant+'&partner='+partner);const page=await upstream.json() as any;if(!Array.isArray(page.items)||page.items.length>50)throw Error();res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(partnerStatusPage(tenant,partner,session.csrf,page));}catch{return json(502,{error:'unavailable'});}
   }
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/products/status'){
    if(!session)return json(401,{error:'unauthenticated'});const post=req.method==='POST';let values=url.searchParams;
    if(post){if(req.headers.origin!==options.origin)return json(403,{error:'forbidden'});if(req.headers['content-type']!=='application/x-www-form-urlencoded')return json(415,{error:'unsupported_media_type'});const body=await readFormBody(req,res,8192);if(body===null)return;values=new URLSearchParams(body);if(values.getAll('csrf').length!==1||values.get('csrf')!==session.csrf)return json(403,{error:'forbidden'});}
    const allowed=post?['tenant','product','csrf','request_id','expectedStatusVersion','status','reason']:['tenant','product','afterVersion'];const tenant=values.get('tenant')??'',product=values.get('product')??'',after=values.get('afterVersion');
    if((post&&url.search)||[...values.keys()].some(k=>!allowed.includes(k)||values.getAll(k).length!==1)||!tenantUuid.test(tenant)||!tenantUuid.test(product)||(after!==null&&(!/^(0|[1-9][0-9]*)$/.test(after)||Number(after)>2147483647)))return json(400,{error:'invalid_request'});
    const version=values.get('expectedStatusVersion')??'',status=values.get('status'),reason=values.get('reason')??'',request=values.get('request_id')??'';
    if(post&&(!tenantUuid.test(request)||!/^(0|[1-9][0-9]*)$/.test(version)||Number(version)>=2147483647||!['ACTIVE','INACTIVE'].includes(status??'')||(status==='INACTIVE'&&!reason.trim())||[...reason].length>500||/[\u0000-\u001f\u007f]/.test(reason)))return json(400,{error:'invalid_request'});
    if(!apiBase)return json(503,{error:'unavailable'});try{const endpoint=apiBase+'/tenants/'+tenant+'/products/'+product;const upstream=await fetch(endpoint+(post?'/status':'/status-history'+(after?'?afterVersion='+after:'')),{method:post?'POST':'GET',headers:{authorization:'Bearer '+session.tokens.access_token,...(post?{'content-type':'application/json'}:{})},body:post?JSON.stringify({request_id:request,expectedStatusVersion:Number(version),status,...(reason?{reason}:{})}):undefined,redirect:'error',signal:AbortSignal.timeout(5000)});
    if(upstream.status===401){sessions.delete(id);cookie('',0);return json(401,{error:'reauthentication_required'});}if([400,403,404,409].includes(upstream.status)){res.statusCode=upstream.status;res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(productStatusPage(tenant,product,session.csrf,{current:{status:'Nicht neu geladen',status_version:version},items:[],nextVersion:null},values,upstream.status===409?'Konflikt: Eingabe und erwartete Statusversion bleiben erhalten. Aktuellen Status neu laden.':'Ungültig, nicht gefunden oder keine Berechtigung/Modul deaktiviert.'));}if(!upstream.ok)return json(502,{error:'unavailable'});if(post)return redirect('/products/status?tenant='+tenant+'&product='+product);const page=await upstream.json() as any;if(!Array.isArray(page.items)||page.items.length>50)throw Error();res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(productStatusPage(tenant,product,session.csrf,page));}catch{return json(502,{error:'unavailable'});}
   }
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/products/edit'){
    if(!session)return json(401,{error:'unauthenticated'});let values=url.searchParams;
    const post=req.method==='POST';
    if(post){
     if(req.headers.origin!==options.origin)return json(403,{error:'forbidden'});
     if(req.headers['content-type']!=='application/x-www-form-urlencoded')return json(415,{error:'unsupported_media_type'});
     const body=await readFormBody(req,res,8192);if(body===null)return;values=new URLSearchParams(body);
     if(values.getAll('csrf').length!==1||values.get('csrf')!==session.csrf)return json(403,{error:'forbidden'});
    }
    const allowed=post?['tenant','product','csrf','name','expectedVersion']:['tenant','product','afterVersion'];
    const tenant=values.get('tenant')??'',product=values.get('product')??'',after=values.get('afterVersion');
    if((post&&url.search)||[...values.keys()].some(k=>!allowed.includes(k))||['tenant','product'].some(k=>values.getAll(k).length!==1)||!tenantUuid.test(tenant)||!tenantUuid.test(product)||values.getAll('afterVersion').length>1||(after!==null&&(!/^[1-9][0-9]*$/.test(after)||Number(after)>2147483647)))return json(400,{error:'invalid_request'});
    const version=values.get('expectedVersion')??'',name=values.get('name')??'';
    if(post&&(['name','expectedVersion'].some(k=>values.getAll(k).length!==1)||!/^[1-9][0-9]*$/.test(version)||Number(version)>=2147483647||!name.trim()||[...name].length>200||/[\u0000-\u001f\u007f]/.test(name)))return json(400,{error:'invalid_request'});
    if(!apiBase)return json(503,{error:'unavailable'});
    try{const endpoint=apiBase+'/tenants/'+tenant+'/products/'+product;
     const upstream=await fetch(endpoint,{method:post?'PATCH':'GET',headers:{authorization:'Bearer '+session.tokens.access_token,...(post?{'content-type':'application/json'}:{})},body:post?JSON.stringify({name:name,expectedVersion:Number(version)}):undefined,redirect:'error',signal:AbortSignal.timeout(5000)});
     if(upstream.status===401){sessions.delete(id);cookie('',0);return json(401,{error:'reauthentication_required'});}
     if([400,403,404,409].includes(upstream.status)){let currentVersion='';if(post&&upstream.status===409){const current=await fetch(endpoint,{headers:{authorization:'Bearer '+session.tokens.access_token},redirect:'error',signal:AbortSignal.timeout(5000)});if(current.status===401){sessions.delete(id);cookie('',0);return json(401,{error:'reauthentication_required'});}if(current.ok)currentVersion=String((await current.json() as {row_version:number}).row_version);}res.statusCode=upstream.status;res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(productEditPage(tenant,product,session.csrf,{name:name,row_version:version},[],upstream.status===409?'Aktuelle Version '+currentVersion+'. Konflikt: Stand wurde geändert. Eingabe bleibt erhalten. Aktuellen Stand neu laden; nicht erneut ungeprüft speichern.':upstream.status===403?'Forbidden: keine Berechtigung oder Modul deaktiviert.':upstream.status===404?'Nicht gefunden.':'Ungültige Änderung oder keine Änderungen.'));}
     if(!upstream.ok)return json(502,{error:'unavailable'});if(post)return redirect('/products/edit?tenant='+tenant+'&product='+product);
     const row=await upstream.json() as Record<string,unknown>;
     const history=await fetch(endpoint+'/history'+(after?'?afterVersion='+after:''),{headers:{authorization:'Bearer '+session.tokens.access_token},redirect:'error',signal:AbortSignal.timeout(5000)});
     if(history.status===401){sessions.delete(id);cookie('',0);return json(401,{error:'reauthentication_required'});}if(history.status===403)return json(403,{error:'forbidden'});if(!history.ok)return json(502,{error:'unavailable'});
     const page=await history.json() as {items:Record<string,unknown>[];nextVersion:number|null};if(!Array.isArray(page.items)||page.items.length>50)throw Error();
     res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(productEditPage(tenant,product,session.csrf,row,page.items,'',page.nextVersion));
    }catch{return json(502,{error:'unavailable'});}
   }
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/partners/edit'){
    if(!session)return json(401,{error:'unauthenticated'});let values=url.searchParams;
    const post=req.method==='POST';
    if(post){
     if(req.headers.origin!==options.origin)return json(403,{error:'forbidden'});
     if(req.headers['content-type']!=='application/x-www-form-urlencoded')return json(415,{error:'unsupported_media_type'});
     const body=await readFormBody(req,res,8192);if(body===null)return;values=new URLSearchParams(body);
     if(values.getAll('csrf').length!==1||values.get('csrf')!==session.csrf)return json(403,{error:'forbidden'});
    }
    const allowed=post?['tenant','partner','csrf','display_name','roles','expectedVersion']:['tenant','partner','afterVersion'];
    const tenant=values.get('tenant')??'',partner=values.get('partner')??'',after=values.get('afterVersion');
    if((post&&url.search)||[...values.keys()].some(k=>!allowed.includes(k))||['tenant','partner'].some(k=>values.getAll(k).length!==1)||!tenantUuid.test(tenant)||!tenantUuid.test(partner)||values.getAll('afterVersion').length>1||(after!==null&&(!/^[1-9][0-9]*$/.test(after)||Number(after)>2147483647)))return json(400,{error:'invalid_request'});
    const roles=values.getAll('roles'),version=values.get('expectedVersion')??'',name=values.get('display_name')??'';
    if(post&&(['display_name','expectedVersion'].some(k=>values.getAll(k).length!==1)||!/^[1-9][0-9]*$/.test(version)||Number(version)>=2147483647||!name.trim()||[...name.trim()].length>200||/[\u0000-\u001f\u007f]/.test(name)||!roles.length||roles.length>2||new Set(roles).size!==roles.length||roles.some(r=>!['customer','supplier'].includes(r))))return json(400,{error:'invalid_request'});
    if(!apiBase)return json(503,{error:'unavailable'});
    try{const endpoint=apiBase+'/tenants/'+tenant+'/business-partners/'+partner;
     const upstream=await fetch(endpoint,{method:post?'PATCH':'GET',headers:{authorization:'Bearer '+session.tokens.access_token,...(post?{'content-type':'application/json'}:{})},body:post?JSON.stringify({display_name:name,roles,expectedVersion:Number(version)}):undefined,redirect:'error',signal:AbortSignal.timeout(5000)});
     if(upstream.status===401){sessions.delete(id);cookie('',0);return json(401,{error:'reauthentication_required'});}
     if([400,403,404,409].includes(upstream.status)){res.statusCode=upstream.status;res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(partnerEditPage(tenant,partner,session.csrf,{display_name:name,roles,row_version:version},[],upstream.status===409?'Konflikt: Stand wurde geändert. Eingabe bleibt erhalten. Aktuellen Stand neu laden; nicht erneut ungeprüft speichern.':upstream.status===403?'Forbidden: keine Berechtigung oder Modul deaktiviert.':upstream.status===404?'Nicht gefunden.':'Ungültige Änderung oder keine Änderungen.'));}
     if(!upstream.ok)return json(502,{error:'unavailable'});if(post)return redirect('/partners/edit?tenant='+tenant+'&partner='+partner);
     const row=await upstream.json() as Record<string,unknown>;
     const history=await fetch(endpoint+'/history'+(after?'?afterVersion='+after:''),{headers:{authorization:'Bearer '+session.tokens.access_token},redirect:'error',signal:AbortSignal.timeout(5000)});
     if(history.status===401){sessions.delete(id);cookie('',0);return json(401,{error:'reauthentication_required'});}if(history.status===403)return json(403,{error:'forbidden'});if(!history.ok)return json(502,{error:'unavailable'});
     const page=await history.json() as {items:Record<string,unknown>[];nextVersion:number|null};if(!Array.isArray(page.items)||page.items.length>50)throw Error();
     res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(partnerEditPage(tenant,partner,session.csrf,row,page.items,'',page.nextVersion));
    }catch{return json(502,{error:'unavailable'});}
   }
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/partners'){
       if(!session)return json(401,{error:'unauthenticated'});
       let values=url.searchParams;
       if(req.method==='POST'){
        if(req.headers.origin!==options.origin)return json(403,{error:'forbidden'});
        if(req.headers['content-type']!=='application/x-www-form-urlencoded')return json(415,{error:'unsupported_media_type'});
        const body=await readFormBody(req,res,8192);if(body===null)return;
        values=new URLSearchParams(body);if(values.getAll('csrf').length!==1||values.get('csrf')!==session.csrf)return json(403,{error:'forbidden'});
        const roles=values.getAll('roles');
        if([...values.keys()].some(k=>!['csrf','tenant','partner_number','display_name','roles'].includes(k))||['tenant','partner_number','display_name'].some(k=>values.getAll(k).length!==1)||!roles.length||roles.length>2||new Set(roles).size!==roles.length||roles.some(r=>!['customer','supplier'].includes(r))||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(values.get('partner_number')??'')||!values.get('display_name')?.trim()||[...values.get('display_name')!.trim()].length>200||/[\u0000-\u001f\u007f]/.test(values.get('display_name')!))return json(400,{error:'invalid_request'});
       }
       const tenant=values.get('tenant')??'';
       if(!tenantUuid.test(tenant)||values.getAll('tenant').length!==1||[...url.searchParams.keys()].some(k=>!['tenant','cursor','limit','q','role','status'].includes(k)||url.searchParams.getAll(k).length!==1)||(req.method==='POST'&&url.search))return json(400,{error:'invalid_request'});
       const filters:Record<string,string>=Object.fromEntries([...url.searchParams].filter(([k,v])=>k!=='tenant'&&!(['q','role'].includes(k)&&v==='')));try{masterdataQuery(filters,tenant,'partners');}catch{return json(400,{error:'invalid_query'});}
       if(!apiBase)return json(503,{error:'unavailable'});
       try{
        const upstream=await fetch(apiBase+'/tenants/'+tenant+'/business-partners'+(req.method==='GET'&&Object.keys(filters).length?'?'+new URLSearchParams(filters):''),{method:req.method,headers:{authorization:'Bearer '+session.tokens.access_token,...(req.method==='POST'?{'content-type':'application/json'}:{})},body:req.method==='POST'?JSON.stringify({partner_number:values.get('partner_number'),display_name:values.get('display_name'),roles:values.getAll('roles')}):undefined,redirect:'error',signal:AbortSignal.timeout(5000)});
        if(upstream.status===401){sessions.delete(id);cookie('',0);return json(401,{error:'reauthentication_required'});}
        if([400,403,409].includes(upstream.status)){res.statusCode=upstream.status;res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(partnerPage(tenant,session.csrf,[],null,upstream.status===409?'Partnernummer bereits vorhanden.':upstream.status===403?'Forbidden: keine Berechtigung oder Modul deaktiviert. Vorhandene Daten bleiben lesbar.':'Ungültige Geschäftspartnerdaten.'));}
        if(!upstream.ok)return json(502,{error:'unavailable'});
        if(req.method==='POST')return redirect('/partners?tenant='+tenant);
        const page=await upstream.json() as {items:unknown[];nextCursor:string|null};if(!Array.isArray(page.items)||page.items.length>50)throw Error();if(page.nextCursor!==null)masterdataQuery({...filters,cursor:page.nextCursor},tenant,'partners');
        res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(partnerPage(tenant,session.csrf,page.items,page.nextCursor,'',filters));
       }catch{return json(502,{error:'unavailable'});}
      }
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/products'){
       if(!session)return json(401,{error:'unauthenticated'});
       let values=url.searchParams;
       if(req.method==='POST'){
        if(req.headers.origin!==options.origin)return json(403,{error:'forbidden'});
        if(req.headers['content-type']!=='application/x-www-form-urlencoded')return json(415,{error:'unsupported_media_type'});
        const body=await readFormBody(req,res,8192);if(body===null)return;
        values=new URLSearchParams(body);if(values.getAll('csrf').length!==1||values.get('csrf')!==session.csrf)return json(403,{error:'forbidden'});
        if([...values.keys()].some(k=>!['csrf','tenant','product_number','name','kind','base_unit'].includes(k))||['tenant','product_number','name','kind','base_unit'].some(k=>values.getAll(k).length!==1)||!validProduct({product_number:values.get('product_number'),name:values.get('name'),kind:values.get('kind'),base_unit:values.get('base_unit')}))return json(400,{error:'invalid_request'});
       }
       const tenant=values.get('tenant')??'';
       if(!tenantUuid.test(tenant)||values.getAll('tenant').length!==1||[...url.searchParams.keys()].some(k=>!['tenant','cursor','limit','q','kind'].includes(k)||url.searchParams.getAll(k).length!==1)||(req.method==='POST'&&url.search))return json(400,{error:'invalid_request'});
       const filters:Record<string,string>=Object.fromEntries([...url.searchParams].filter(([k,v])=>k!=='tenant'&&!(['q','kind'].includes(k)&&v==='')));try{masterdataQuery(filters,tenant,'products');}catch{return json(400,{error:'invalid_query'});}
       if(!apiBase)return json(503,{error:'unavailable'});
       try{
        const upstream=await fetch(apiBase+'/tenants/'+tenant+'/products'+(req.method==='GET'&&Object.keys(filters).length?'?'+new URLSearchParams(filters):''),{method:req.method,headers:{authorization:'Bearer '+session.tokens.access_token,...(req.method==='POST'?{'content-type':'application/json'}:{})},body:req.method==='POST'?JSON.stringify({product_number:values.get('product_number'),name:values.get('name'),kind:values.get('kind'),base_unit:values.get('base_unit')}):undefined,redirect:'error',signal:AbortSignal.timeout(5000)});
        if(upstream.status===401){sessions.delete(id);cookie('',0);return json(401,{error:'reauthentication_required'});}
        if([400,403,409].includes(upstream.status)){res.statusCode=upstream.status;res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(productPage(tenant,session.csrf,[],null,upstream.status===409?'Artikelnummer bereits vorhanden.':upstream.status===403?'Forbidden: keine Berechtigung oder Modul deaktiviert. Vorhandene Daten bleiben lesbar.':'Ungültige Artikeldaten.'));}
        if(!upstream.ok)return json(502,{error:'unavailable'});
        if(req.method==='POST')return redirect('/products?tenant='+tenant);
        const page=await upstream.json() as {items:unknown[];nextCursor:string|null};if(!Array.isArray(page.items)||page.items.length>50)throw Error();if(page.nextCursor!==null)masterdataQuery({...filters,cursor:page.nextCursor},tenant,'products');
        res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(productPage(tenant,session.csrf,page.items,page.nextCursor,'',filters));
       }catch{return json(502,{error:'unavailable'});}
      }
   if(['GET','POST'].includes(req.method??'')&&url.pathname==='/workspace'){
    if(!session)return json(401,{error:'unauthenticated'});
    if(req.method==='GET'&&!url.searchParams.has('tenant')){
     let cursor:string|undefined;
     try{if([...url.searchParams.keys()].some(k=>k!=='cursor')||url.searchParams.getAll('cursor').length>1)throw Error();cursor=url.searchParams.get('cursor')??undefined;discoveryQuery(cursor===undefined?{}:{cursor});}catch{return json(400,{error:'invalid_cursor'});}
     if(!apiBase)return json(503,{error:'unavailable'});
     try{const upstream=await fetch(apiBase+'/me/tenants?limit=50'+(cursor?'&cursor='+encodeURIComponent(cursor):''),{headers:{authorization:'Bearer '+session.tokens.access_token},redirect:'error',signal:AbortSignal.timeout(5000)});
      if(upstream.status===401){sessions.delete(id);cookie('',0);return json(401,{error:'reauthentication_required'});}
      if(upstream.status===403)return json(403,{error:'forbidden'});
      if(!upstream.ok)return json(502,{error:'unavailable'});
      const page=await upstream.json() as {items:{id:string;displayName:string;role:string}[];nextCursor:string|null};
      if(!Array.isArray(page.items)||page.items.length>50||page.items.some(t=>!t||!tenantUuid.test(t.id)||typeof t.displayName!=='string'||!['admin','editor','viewer'].includes(t.role)))throw Error();
      if(page.nextCursor!==null)discoveryQuery({cursor:page.nextCursor});
      res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(tenantPicker(page.items,page.nextCursor));
     }catch{return json(502,{error:'unavailable'});}
    }
    let values=url.searchParams;
    if(req.method==='POST'){
     if(req.headers.origin!==options.origin)return json(403,{error:'forbidden'});
     if(req.headers['content-type']!=='application/x-www-form-urlencoded')return json(415,{error:'unsupported_media_type'});
     const body=await readFormBody(req,res,8192);if(body===null)return;
     values=new URLSearchParams(body);if(values.getAll('csrf').length!==1||values.get('csrf')!==session.csrf)return json(403,{error:'forbidden'});
     if([...values.keys()].some(k=>!['tenant','csrf','name'].includes(k))||['tenant','name'].some(k=>values.getAll(k).length!==1)||!values.get('name')?.trim()||values.get('name')!.length>200)return json(400,{error:'invalid_request'});
    }
    const tenant=values.get('tenant')??'';if((req.method==='POST'&&!tenant)||values.getAll('tenant').length>1||[...url.searchParams.keys()].some(k=>k!=='tenant')||(tenant&&!tenantUuid.test(tenant)))return json(400,{error:'invalid_tenant'});
    let entities:unknown[]=[];
    try{if(tenant){if(!apiBase)return json(503,{error:'unavailable'});const upstream=await fetch(apiBase+'/tenants/'+tenant+'/legal-entities',{method:req.method,headers:{authorization:'Bearer '+session.tokens.access_token,...(req.method==='POST'?{'content-type':'application/json'}:{})},body:req.method==='POST'?JSON.stringify({name:values.get('name')}):undefined,redirect:'error',signal:AbortSignal.timeout(5000)});if(upstream.status===401){sessions.delete(id);cookie('',0);return json(401,{error:'reauthentication_required'});}if(upstream.status===403){res.statusCode=403;res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(workspacePage(tenant,session.csrf,[],'Forbidden: keine Berechtigung oder Modul deaktiviert. Vorhandene Daten bleiben lesbar.'));}if(!upstream.ok)return json(502,{error:'unavailable'});if(req.method==='POST')return redirect('/workspace?tenant='+tenant);entities=await upstream.json() as unknown[];if(!Array.isArray(entities))throw Error('invalid_upstream');}}catch{return json(502,{error:'unavailable'});}
    res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(workspacePage(tenant,session.csrf,entities));
   }
   if(req.method==='GET'&&url.pathname==='/auth/me')return session?json(200,{subject:session.subject,csrfToken:session.csrf}):json(401,{error:'unauthenticated'});
   if(req.method==='GET'&&url.pathname==='/'){
    const escape=(v:string)=>v.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
    res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Enterprise Suite · authentication</title><h1>Enterprise Suite</h1><p>Begrenzter Arbeitsbereich: Gesellschaften verwalten.</p>${session?`<a href="/workspace">Gesellschaften öffnen</a><p>Authenticated external subject: <code>${escape(session.subject)}</code></p>${metadata.end_session_endpoint?`<form method="post" action="/auth/logout"><input type="hidden" name="csrf" value="${session.csrf}"><button>Log out of Keycloak SSO</button></form>`:'<p>SSO logout unavailable</p>'}<form method="post" action="/auth/logout/local"><input type="hidden" name="csrf" value="${session.csrf}"><button>Log out locally only</button></form>`:'<p>Not authenticated</p><a href="/auth/login">Log in with Keycloak</a>'}<p>${url.searchParams.get('logout')==='local'?'Local session ended; Keycloak SSO may remain active.':'SSO logout ends this browser’s Keycloak session, not all devices.'}</p></html>`);
   }
   return json(404,{error:'not_found'});
  }catch{return json(400,{error:'invalid_login'});}
 });
 const lifecycle=shutdownFor(server);
 server.on('close',()=>{clearInterval(cleanupTimer);pending.clear();sessions.clear();logouts.clear();});
 configureHttpServer(server,options.httpTimeouts);
 return server;
}
