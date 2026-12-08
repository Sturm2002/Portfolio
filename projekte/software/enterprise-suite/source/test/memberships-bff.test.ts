import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type Server} from 'node:http';
async function listen(s:Server){await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));return 'http://127.0.0.1:'+(s.address() as {port:number}).port;}
test('membership confirmation binds exact subject session tenant and one-use expiry',async t=>{
 const module=await import('../src/memberships-bff.js');let writes=0,clock=1,active=0;const sessions:any[]=[{subject:'owner',csrf:'csrf',tokens:{access_token:'secret'}},{subject:'owner',csrf:'csrf',tokens:{access_token:'secret'}}];
 const upstream=createServer((req,res)=>{res.setHeader('content-type','application/json');if(req.method!=='GET'){writes++;res.end('{}');return;}res.end(JSON.stringify({role:'admin',items:[{subject:'<é>',role:'viewer'}],history:[],targetRole:null,targetMembershipVersion:7,nextCursor:null,nextHistoryCursor:null}));});const api=await listen(upstream);
 const bff=createServer((req,res)=>void module.membershipsBff(req,res,new URL(req.url!,'http://localhost'),sessions[active],{origin:'http://localhost',now:()=>clock},api,()=>{}));const root=await listen(bff);t.after(()=>{for(const s of [bff,upstream]){s.closeAllConnections();s.close();}});
 const tenant='11111111-1111-4111-8111-111111111111',form=new URLSearchParams({tenant,csrf:'csrf',subject:' <é> ',role:'viewer',command:'upsert',action:'preview'});
 const send=(body=form,origin='http://localhost')=>fetch(root+'/administration/memberships',{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body,redirect:'manual'});
 let r=await send();assert.equal(r.status,200);let html=await r.text();assert.match(html,/name="expectedMembershipVersion" value="7"/);assert.match(html,/&lt;é&gt;/);assert.doesNotMatch(html,/<é>/);assert.equal(writes,0);
 const confirm=new URLSearchParams(form);confirm.set('action','confirm');confirm.set('expectedRole','none');confirm.set('expectedMembershipVersion','7');confirm.set('nonce',/name="nonce" value="([^"]+)"/.exec(html)![1]);
 active=1;assert.equal((await send(confirm)).status,403);active=0;
 const tamper=new URLSearchParams(confirm);tamper.set('subject','<é>');assert.equal((await send(tamper)).status,403);
 for(const [key,value] of [['tenant','22222222-2222-4222-8222-222222222222'],['role','admin'],['command','remove'],['expectedRole','admin'],['expectedMembershipVersion','8']]){const altered=new URLSearchParams(confirm);altered.set(key,value);assert.equal((await send(altered)).status,403);}
 assert.equal((await send(confirm)).status,200);assert.equal(writes,1);assert.equal((await send(confirm)).status,403);
 r=await send();html=await r.text();confirm.set('nonce',/name="nonce" value="([^"]+)"/.exec(html)![1]);clock+=600001;assert.equal((await send(confirm)).status,403);
 assert.equal((await send(form,'http://evil')).status,403);const dup=new URLSearchParams(form);dup.append('subject','x');assert.equal((await send(dup)).status,400);assert.equal(writes,1);
});
