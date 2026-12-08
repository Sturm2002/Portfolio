import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPair,SignJWT} from 'jose';
import {createApp} from '../src/app.js';
import {createServer} from 'node:http';
import {runtimeUrl} from './database.js';
test('OIDC refuses unbound existing subject namespace before serving HTTP',async()=>{
 const server=createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({issuer,jwks_uri:issuer+'/protocol/openid-connect/certs'}));});
 let issuer='';await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));issuer=`http://127.0.0.1:${(server.address() as any).port}/realms/test`;
 let app:any;
 try {await assert.rejects(async()=>{app=await createApp({issuer,audience:'enterprise-suite',databaseUrl:runtimeUrl,oidc:{allowInsecureLocalDevelopment:true}});},/namespace/);}
 finally{await app?.close();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
test('OIDC startup failure never falls back to supplied static test key',async()=>{
 const keys=await generateKeyPair('RS256');
 await assert.rejects(createApp({publicKey:keys.publicKey,issuer:'suite-test',audience:'enterprise-suite',databaseUrl:runtimeUrl,oidc:{transportIssuer:'http://127.0.0.1:1/realms/unavailable',allowInsecureLocalDevelopment:true}} as any));
});
