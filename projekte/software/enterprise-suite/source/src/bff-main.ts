import {installShutdownSignals} from './shutdown.js';
import {configuredRequestLog} from './request-telemetry.js';
import {readFile} from 'node:fs/promises';
import {createBff} from './bff.js';
try{
 const secret=await readFile(process.env.BFF_CLIENT_SECRET_FILE??'/run/secrets/bff_secret','utf8');
 if(!process.env.BFF_API_BASE)throw Error('missing_api_base');
 const server=await createBff({requestLog:configuredRequestLog,apiBase:process.env.BFF_API_BASE,issuer:process.env.JWT_ISSUER!,origin:process.env.BFF_ORIGIN!,clientId:'suite-browser-bff',clientSecret:secret,transportIssuer:process.env.OIDC_TRANSPORT_ISSUER,allowLocalHttp:process.env.OIDC_ALLOW_LOCAL_HTTP==='true'});
 installShutdownSignals(server);
 server.listen(Number(process.env.PORT??3002),process.env.HOST??'127.0.0.1',()=>console.log('BFF listening on port '+(server.address() as {port:number}).port+'; single-process in-memory local sessions'));
}catch{console.error('BFF startup failed');process.exitCode=1;}
