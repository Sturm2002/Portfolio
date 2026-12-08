import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type Server} from 'node:http';
import {modulesBff,type ModuleSession} from '../src/modules-bff.js';
import {catalog} from '../src/capabilities.js';
async function listen(s:Server){await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));return 'http://127.0.0.1:'+(s.address() as {port:number}).port;}
test('module draft expires independently and cannot cross sessions; escaped exact history and strict forms',async t=>{
 let writes=0,clock=1000,active=0;const sessions:ModuleSession[]=[{csrf:'csrf',tokens:{access_token:'trusted'}},{csrf:'csrf',tokens:{access_token:'trusted'}}];
 const snapshot={role:'admin',catalog,current:{version:1,modules:[{id:'core',version:'1.0.0'}],settings:{language:'en',timezone:'UTC',currency:'USD'}},items:[{version:1,modules:[{id:'core',version:'1.0.0'}],settings:{language:'en',timezone:'UTC',currency:'USD'},actor:'<script>actor</script>',created_at:'2026-01-01T00:00:00Z',audit_actor:'<img>',audit_action:'configuration.published'}],nextVersion:1};
 const upstream=createServer((req,res)=>{if(req.method==='POST')writes++;res.setHeader('content-type','application/json');res.end(JSON.stringify(snapshot));});const api=await listen(upstream);
 const bff=createServer((req,res)=>{void modulesBff(req,res,new URL(req.url!,'http://localhost'),sessions[active],{origin:'http://localhost',now:()=>clock},api,()=>{});});const root=await listen(bff);t.after(()=>{bff.closeAllConnections();upstream.closeAllConnections();bff.close();upstream.close();});
 const tenant='11111111-1111-4111-8111-111111111111',form=new URLSearchParams({tenant,csrf:'csrf',expectedVersion:'1',module:'core@1.0.0',action:'preview'});const send=(body=form)=>fetch(root+'/administration/modules',{method:'POST',headers:{origin:'http://localhost','content-type':'application/x-www-form-urlencoded'},body,redirect:'manual'});
 let r=await send();assert.equal(r.status,200);let html=await r.text();assert.match(html,/&lt;script&gt;actor/);assert.match(html,/&lt;img&gt;/);assert.doesNotMatch(html,/<script>|<img>/);const publish=new URLSearchParams(form);publish.set('action','publish');publish.set('nonce',/name="nonce" value="([^"]+)"/.exec(html)![1]);
 active=1;assert.equal((await send(publish)).status,403);active=0;clock+=600001;assert.equal((await send(publish)).status,403);assert.equal(writes,0);
 for(const [k,v] of [['expectedVersion','01'],['module','unknown@1.0.0'],['module','core@2.0.0'],['action','skip'],['settings','{}']]){const b=new URLSearchParams(form);b.set(k,v);assert.equal((await send(b)).status,400);}const duplicate=new URLSearchParams(form);duplicate.append('expectedVersion','1');assert.equal((await send(duplicate)).status,400);assert.equal(writes,0);
});
