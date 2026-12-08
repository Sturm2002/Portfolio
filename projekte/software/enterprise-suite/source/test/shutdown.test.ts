import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {shutdownFor} from '../src/shutdown.js';

test('shutdown marks draining synchronously, finishes active HTTP before cleanup and is idempotent',async()=>{
 let release!:()=>void,entered!:()=>void;const started=new Promise<void>(r=>entered=r),barrier=new Promise<void>(r=>release=r);let cleaned=0;
 const server=createServer(async(_req,res)=>{entered();await barrier;res.end('committed');});
 const lifecycle=shutdownFor(server,{graceMs:200,cleanupMs:100,cleanup:async()=>{assert.equal(server.listening,false);cleaned++;}});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const response=fetch('http://127.0.0.1:'+(server.address() as any).port).then(r=>r.text());await started;
 const pending=lifecycle.stop();assert.equal(lifecycle.draining,true);assert.equal(lifecycle.stop(),pending);assert.equal(cleaned,0);
 release();assert.equal(await response,'committed');assert.equal(await pending,'clean');assert.equal(cleaned,1);
});
test('shutdown deadline destroys active connections and bounds stuck cleanup',async()=>{
 let entered!:()=>void;const started=new Promise<void>(r=>entered=r);const server=createServer((_req,_res)=>entered());
 const lifecycle=shutdownFor(server,{graceMs:50,cleanupMs:50,cleanup:()=>new Promise(()=>{})});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const response=fetch('http://127.0.0.1:'+(server.address() as any).port).catch(()=>null);await started;
 const start=performance.now();assert.equal(await lifecycle.stop(),'forced');assert.ok(performance.now()-start<500);assert.equal(await response,null);
});
