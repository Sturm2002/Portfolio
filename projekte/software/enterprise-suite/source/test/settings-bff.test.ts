import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type Server} from 'node:http';
async function listen(s:Server){await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));return 'http://127.0.0.1:'+(s.address() as {port:number}).port;}
test('settings preview binds exact preferences, modules, tenant, session, version and one use',async t=>{
 const {settingsBff}=await import('../src/settings-bff.js');let writes:any[]=[],clock=1,active=0;
 const sessions:any[]=[{csrf:'csrf',tokens:{access_token:'token'}},{csrf:'csrf',tokens:{access_token:'token'}}];
 const snapshot={role:'admin',current:{version:1,settings:{language:'de',timezone:'Europe/Berlin',currency:'EUR'},modules:[{id:'core',version:'1.0.0'}]},items:[]};
 const api=createServer(async(req,res)=>{res.setHeader('content-type','application/json');if(req.method==='POST'){let body='';for await(const p of req)body+=p;writes.push(JSON.parse(body));res.end('{}');}else res.end(JSON.stringify(snapshot));});const apiBase=await listen(api);
 const bff=createServer((req,res)=>void settingsBff(req,res,new URL(req.url!,'http://localhost'),sessions[active],{origin:'http://localhost',now:()=>clock},apiBase,()=>{}));const root=await listen(bff);t.after(()=>{for(const s of [api,bff]){s.closeAllConnections();s.close();}});
 const tenant='11111111-1111-4111-8111-111111111111',form=new URLSearchParams({tenant,csrf:'csrf',expectedVersion:'1',language:'en',timezone:'UTC',currency:'USD',action:'preview'});
 const send=(body=form,origin='http://localhost')=>fetch(root+'/administration/settings',{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body,redirect:'manual'});
 let r=await send();assert.equal(r.status,200);let html=await r.text();assert.match(html,/Vorschau/);assert.equal(writes.length,0);const confirm=new URLSearchParams(form);confirm.set('action','publish');confirm.set('nonce',/name="nonce" value="([^"]+)"/.exec(html)![1]);
 active=1;assert.equal((await send(confirm)).status,403);active=0;
 for(const [key,value] of [['currency','EUR'],['tenant','22222222-2222-4222-8222-222222222222']]){const q=new URLSearchParams(confirm);q.set(key,value);assert.equal((await send(q)).status,403);}
 assert.equal((await send(confirm)).status,302);assert.deepEqual(writes,[{expectedVersion:1,modules:snapshot.current.modules,settings:{language:'en',timezone:'UTC',currency:'USD'}}]);assert.equal((await send(confirm)).status,403);
 r=await send();html=await r.text();confirm.set('nonce',/name="nonce" value="([^"]+)"/.exec(html)![1]);snapshot.current.version=2;r=await send(confirm);assert.equal(r.status,409);assert.match(await r.text(),/value="USD" selected/);assert.equal(writes.length,1);snapshot.current.version=1;
 r=await send();html=await r.text();confirm.set('nonce',/name="nonce" value="([^"]+)"/.exec(html)![1]);clock+=600001;assert.equal((await send(confirm)).status,403);
 for(const [key,value] of [['language','fr'],['timezone','Unknown/Zone'],['currency','BAD'],['module','core@1.0.0']]){const q=new URLSearchParams(form);q.set(key,value);assert.equal((await send(q)).status,400);}
 assert.equal((await send(form,'http://evil')).status,403);const duplicate=new URLSearchParams(form);duplicate.append('currency','EUR');assert.equal((await send(duplicate)).status,400);
});
