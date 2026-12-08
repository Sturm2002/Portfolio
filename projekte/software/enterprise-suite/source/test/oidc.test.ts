import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {generateKeyPair,exportJWK,SignJWT} from 'jose';
import * as authentication from '../src/authentication.js';

async function fixture(run:(f:any)=>Promise<void>) {
 const keys=await generateKeyPair('RS256');
 const state:any={keys,kid:'first',requests:[],discovery:undefined};
 const server=createServer(async(req,res)=>{
  state.requests.push(req.url);res.setHeader('content-type','application/json');
  if(req.url==='/realms/suite/.well-known/openid-configuration') res.end(JSON.stringify(state.discovery ?? {issuer:state.issuer,jwks_uri:state.issuer+'/protocol/openid-connect/certs'}));
  else if(req.url==='/realms/suite/protocol/openid-connect/certs')res.end(JSON.stringify({keys:[{...await exportJWK(state.keys.publicKey),kid:state.kid,alg:'RS256',use:'sig'}]}));
  else {res.statusCode=404;res.end('{}');}
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 state.transportIssuer=`http://127.0.0.1:${(server.address() as any).port}/realms/suite`;
 state.issuer='http://localhost:8080/realms/suite';
 state.options=()=>({issuer:state.issuer,audience:'enterprise-suite',transportIssuer:state.transportIssuer,allowInsecureLocalDevelopment:true,jwksCooldownMs:0});
 state.token=async(claims:any={},header:any={})=>new SignJWT({sub:'opaque|subject',iss:state.issuer,aud:'enterprise-suite',iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+120,...claims}).setProtectedHeader({alg:'RS256',kid:state.kid,...header}).sign(state.keys.privateKey);
 try {await run(state);}finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
test('OIDC discovers canonical issuer through trusted transport and verifies a real signed token',async()=>fixture(async f=>{
 const verify=await authentication.createOidcVerifier(f.options());
 assert.equal(await verify(await f.token()),'opaque|subject');
 assert.deepEqual(f.requests,['/realms/suite/.well-known/openid-configuration','/realms/suite/protocol/openid-connect/certs']);
}));

test('OIDC refuses untrusted discovery JWKS locations and insecure configuration',async()=>fixture(async f=>{
 for(const jwks_uri of ['https://attacker.invalid/keys',f.issuer+'.evil/certs',f.issuer+'/../keys',f.issuer+'/protocol/openid-connect/certs?x=1']) {
  f.discovery={issuer:f.issuer,jwks_uri};
  await assert.rejects(authentication.createOidcVerifier(f.options()),/JWKS/);
 }
 await assert.rejects(authentication.createOidcVerifier({...f.options(),allowInsecureLocalDevelopment:false}),/HTTPS/);
 await assert.rejects(authentication.createOidcVerifier({...f.options(),transportIssuer:'http://attacker.invalid/realms/suite'}),/HTTPS/);
}));
test('OIDC supports JWKS rotation and never follows token-supplied key URLs',async()=>fixture(async f=>{
 const verify=await authentication.createOidcVerifier(f.options());
 assert.equal(await verify(await f.token()),'opaque|subject');
 f.keys=await generateKeyPair('RS256');f.kid='rotated';
 assert.equal(await verify(await f.token({}, {jku:'http://attacker.invalid/keys'})),'opaque|subject');
 for(const claims of [{iss:'different'},{aud:'different'},{sub:''},{sub:undefined},{exp:0},{exp:undefined},{iat:undefined},{iat:'bad'}])await assert.rejects(verify(await f.token(claims)));
 await assert.rejects(verify(await f.token({}, {kid:'http://attacker.invalid/keys'})));
 assert.ok(f.requests.every((p:string)=>p.startsWith('/realms/suite/')));
}));
test('OIDC rejects malformed discovery and invalid signatures or algorithms',async()=>fixture(async f=>{
 for(const discovery of [null,[],{issuer:f.issuer},{issuer:f.issuer,jwks_uri:7}]) {
  f.discovery=discovery===null ? {issuer:null} : discovery;
  await assert.rejects(authentication.createOidcVerifier(f.options()));
 }
 f.discovery=undefined;const verify=await authentication.createOidcVerifier(f.options());
 const foreign=await generateKeyPair('RS256');
 const forged=await new SignJWT({sub:'opaque|subject',iss:f.issuer,aud:'enterprise-suite',iat:1,exp:9999999999}).setProtectedHeader({alg:'RS256',kid:f.kid}).sign(foreign.privateKey);
 await assert.rejects(verify(forged));
 const hmac=await new SignJWT({sub:'opaque|subject',iss:f.issuer,aud:'enterprise-suite',iat:1,exp:9999999999}).setProtectedHeader({alg:'HS256',kid:f.kid}).sign(new Uint8Array(32));
 await assert.rejects(verify(hmac));
 await assert.rejects(verify('not-a-jwt'));
}));
test('OIDC rejects wrong discovery issuer before accepting credentials',async()=>fixture(async f=>{
 f.discovery={issuer:'https://attacker.invalid',jwks_uri:f.issuer+'/protocol/openid-connect/certs'};
 await assert.rejects(authentication.createOidcVerifier(f.options()),/issuer/);
}));
