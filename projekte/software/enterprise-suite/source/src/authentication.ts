import {createRemoteJWKSet,jwtVerify} from 'jose';
export interface OidcOptions {issuer:string;audience:string;transportIssuer?:string;allowInsecureLocalDevelopment?:boolean;jwksCooldownMs?:number}
export async function createOidcVerifier(options:OidcOptions):Promise<(token:string)=>Promise<string>> {
 const transport=options.transportIssuer ?? options.issuer;
 for(const value of [options.issuer,transport]) {
  const url=new URL(value);
  const local=options.allowInsecureLocalDevelopment && ['localhost','127.0.0.1','keycloak'].includes(url.hostname);
  if((url.protocol!=='https:' && !(url.protocol==='http:' && local)) || url.username || url.password || url.search || url.hash || url.href!==value || value.endsWith('/'))throw new Error('OIDC requires canonical HTTPS URLs (explicit local development HTTP only)');
 }
 const discovery=await fetch(transport+'/.well-known/openid-configuration',{signal:AbortSignal.timeout(5000),redirect:'error'});
 if(!discovery.ok)throw new Error('OIDC discovery failed');
 const metadata=await discovery.json() as {issuer:string;jwks_uri:string};
 if(metadata.issuer!==options.issuer)throw new Error('OIDC discovery issuer mismatch');
 // Bounded Keycloak-compatible resource-server contract: only this discovered
 // canonical path is trusted; mapping changes transport, never token issuer.
 if(metadata.jwks_uri!==options.issuer+'/protocol/openid-connect/certs')throw new Error('Untrusted OIDC JWKS endpoint');
 const endpoint=transport+'/protocol/openid-connect/certs';
 const keys=createRemoteJWKSet(new URL(endpoint),{timeoutDuration:5000,cooldownDuration:options.jwksCooldownMs ?? 30000});
 return async token=>{
  const {payload}=await jwtVerify(token,keys,{issuer:options.issuer,audience:options.audience,algorithms:['RS256'],requiredClaims:['sub','exp','iat']});
  if(!payload.sub)throw new Error('Missing subject');
  return payload.sub;
 };
}
