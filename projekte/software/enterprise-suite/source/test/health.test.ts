import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer as tcpServer,connect,type Socket} from 'node:net';
import {generateKeyPair} from 'jose';
import {createApp} from '../src/app.js';
import {runtimeUrl} from './database.js';

test('API liveness is process only and readiness survives real PostgreSQL transport failure and recovery',async t=>{
 const target=new URL(runtimeUrl),dbHost=target.hostname,dbPort=Number(target.port||5432);let mode:'up'|'drop'|'stall'|'connect-stall'='up';const sockets=new Set<Socket>();
 const proxy=tcpServer(down=>{sockets.add(down);down.on('error',()=>{});down.on('close',()=>sockets.delete(down));if(mode==='drop')return down.destroy();if(mode==='stall'||mode==='connect-stall')return;const up=connect(dbPort,dbHost);sockets.add(up);up.on('error',()=>down.destroy());up.on('close',()=>{sockets.delete(up);down.destroy();});down.on('close',()=>up.destroy());down.pipe(up);up.pipe(down);});
 await new Promise<void>(r=>proxy.listen(0,'127.0.0.1',r));target.hostname='127.0.0.1';target.port=String((proxy.address() as any).port);
 const events:import('../src/request-telemetry.js').RequestEvent[]=[];
 const app=await createApp({requestLog:e=>events.push(e),publicKey:(await generateKeyPair('RS256')).publicKey,issuer:'suite-test',audience:'enterprise-suite',databaseUrl:target.href,poolMax:1});await app.listen(0,'127.0.0.1');const base=await app.getUrl();
 t.after(async()=>{for(const s of sockets)s.destroy();await app.close();await new Promise<void>(r=>proxy.close(()=>r()));});
 const probe=async(path:string,status:number)=>{const r=await fetch(base+path,{headers:{authorization:'Bearer private-probe-token',cookie:'secret-cookie'}});assert.equal(r.status,status);assert.match(r.headers.get('x-request-id')??'',/^[a-f0-9-]{36}$/);assert.equal(r.headers.get('cache-control'),'no-store');assert.deepEqual(await r.json(),{status:status===200?'ok':'unavailable'});};
 await probe('/health/live',200);await probe('/health/ready',200);
 for(const failure of ['drop','stall','connect-stall'] as const){mode=failure;if(failure==='stall')for(const s of sockets)s.unpipe();else for(const s of sockets)s.destroy();await new Promise(r=>setTimeout(r,40));const start=performance.now();const pending=Promise.all(Array.from({length:failure==='stall'?3:1},()=>probe('/health/ready',503)));await probe('/health/live',200);await pending;assert.ok(performance.now()-start<2200);mode='up';for(const s of sockets)s.destroy();await new Promise(r=>setTimeout(r,40));await probe('/health/ready',200);}
 assert.equal((await fetch(base+'/health/ready?url=http://evil.invalid')).status,400);
 assert.equal((await fetch(base+'/health/live',{method:'POST'})).status,405);
 for(const path of ['/private-path?token=secret','/tenants/11111111-1111-4111-8111-111111111111/legal-entities?token=secret']){const r=await fetch(base+path);assert.match(r.headers.get('x-request-id')??'',/^[a-f0-9-]{36}$/);await r.text();}
 assert.equal(events.at(-1)!.route,'/tenants/:tenantId/legal-entities');assert.equal(events.at(-2)!.route,'unmatched');assert.doesNotMatch(JSON.stringify(events),/secret|private-probe|11111111/);
});
