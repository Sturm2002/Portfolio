import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {configureHttpServer,readFormBody} from '../src/http-bounds.js';
import {rawHttp} from './raw-http.js';
test('shared HTTP reader exact byte boundary chunked excess abort and live receive deadlines',async t=>{
 let writes=0;const server=createServer(async(req,res)=>{if(req.method==='GET')return res.end('healthy');const body=await readFormBody(req,res,1024);if(body!==null){writes++;res.end(String(Buffer.byteLength(body)));}});
 configureHttpServer(server,{headersTimeout:1000,requestTimeout:1200,idleTimeout:2000,connectionsCheckingInterval:100});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+(server.address() as any).port;
 t.after(()=>{server.closeAllConnections();server.close();});
 const head='POST / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n';
 const send=(text:string)=>rawHttp(base,text);
 assert.match(await send(head+'Content-Length: 1024\r\n\r\n'+'é'.repeat(512)),/200 OK[\s\S]*1024$/);
 assert.equal(writes,1);
 const payload='x'.repeat(1025);assert.match(await send(head+'Transfer-Encoding: chunked\r\n\r\n'+payload.length.toString(16)+'\r\n'+payload+'\r\n0\r\n\r\n'),/413 Payload Too Large/);
 assert.equal(writes,1);
 for(const wire of ['GET / HTTP/1.1\r\nHost:',head+'Content-Length: 20\r\n\r\nx']){
  const start=performance.now(),pending=send(wire);assert.equal(await(await fetch(base)).text(),'healthy');const result=await pending;assert.match(result,/408 Request Timeout/);assert.ok(performance.now()-start<3500);
 }
 await new Promise<void>(r=>{const s=connect(Number(new URL(base).port),'127.0.0.1',()=>{s.write(head+'Content-Length: 20\r\n\r\nx');setTimeout(()=>{s.destroy();r();},30);});s.on('error',()=>{});});
 await new Promise(r=>setTimeout(r,30));assert.equal(writes,1);assert.equal(await(await fetch(base)).text(),'healthy');
});
test('HTTP timeout overrides reject disabled fractional or inconsistent budgets',()=>{
 const s=createServer();for(const v of [{requestTimeout:0},{headersTimeout:1.5},{requestTimeout:100,headersTimeout:200},{idleTimeout:Infinity}])assert.throws(()=>configureHttpServer(s,v),/invalid_http_timeout/);
});
