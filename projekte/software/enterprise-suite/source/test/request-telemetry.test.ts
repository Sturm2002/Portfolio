import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {connect} from 'node:net';

test('request telemetry generates independent UUIDs and emits bounded redacted completion once',async t=>{
 const {requestTelemetry}=await import('../src/request-telemetry.js');const events:any[]=[];
 const server=createServer((req,res)=>{requestTelemetry(req,res,()=>'/auth/callback',e=>events.push(e));res.statusCode=400;res.end('invalid');});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+(server.address() as any).port;t.after(()=>{server.closeAllConnections();server.close();});
 const ids=new Set<string>();
 for(let i=0;i<2;i++){const r=await fetch(base+'/auth/callback?code=secret-code&state=secret-state',{headers:{'x-request-id':'11111111-1111-4111-8111-111111111111',authorization:'Bearer secret-token',cookie:'secret-cookie'}});const id=r.headers.get('x-request-id')!;assert.match(id,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);assert.notEqual(id,'11111111-1111-4111-8111-111111111111');ids.add(id);await r.text();}
 assert.equal(ids.size,2);assert.equal(events.length,2);
 for(const e of events){assert.deepEqual(Object.keys(e).sort(),['aborted','durationMs','event','method','requestId','route','status'].sort());assert.equal(e.event,'request_completed');assert.equal(e.route,'/auth/callback');assert.equal(e.status,400);assert.equal(e.aborted,false);assert.ok(Number.isInteger(e.durationMs)&&e.durationMs>=0);assert.ok(ids.has(e.requestId));}
 assert.doesNotMatch(JSON.stringify(events),/secret|authorization|cookie|state=|code=/);
});
test('request telemetry tolerates throwing logger and labels aborted connections without fabricated status',async t=>{
 const {requestTelemetry}=await import('../src/request-telemetry.js');const events:any[]=[];
 const server=createServer((req,res)=>{requestTelemetry(req,res,()=> 'unmatched',e=>{events.push(e);throw Error('logger unavailable');});if(req.url==='/ok')res.end('ok');});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as any).port;t.after(()=>{server.closeAllConnections();server.close();});
 assert.equal(await(await fetch('http://127.0.0.1:'+port+'/ok')).text(),'ok');
 await new Promise<void>(r=>{const socket=connect(port,'127.0.0.1',()=>{socket.write('GET /secret-path?token=private HTTP/1.1\r\nHost: localhost\r\n\r\n');setTimeout(()=>{socket.destroy();r();},40);});});await new Promise(r=>setTimeout(r,40));
 assert.equal(events.length,2);assert.equal(events[1].aborted,true);assert.equal(events[1].status,null);assert.equal(events[1].route,'unmatched');assert.doesNotMatch(JSON.stringify(events),/secret-path|private/);
});
