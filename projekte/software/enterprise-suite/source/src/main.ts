import {installShutdownSignals} from './shutdown.js';
import {configuredRequestLog} from './request-telemetry.js';
import {readFile} from 'node:fs/promises';
import {importSPKI} from 'jose';
import {createApp} from './app.js';
import {configurationValue,listenHost} from './config.js';
if(!['oidc','static-dev'].includes(process.env.AUTH_MODE ?? ''))throw new Error('AUTH_MODE must explicitly be oidc or static-dev');
const auth=process.env.AUTH_MODE==='oidc'
 ? {oidc:{transportIssuer:process.env.OIDC_TRANSPORT_ISSUER,allowInsecureLocalDevelopment:process.env.OIDC_ALLOW_LOCAL_HTTP==='true'}}
 : {publicKey:await importSPKI(await readFile(await configurationValue('JWT_PUBLIC_KEY_FILE'),'utf8'),'RS256')};
const app=await createApp({...auth,requestLog:configuredRequestLog,issuer:await configurationValue('JWT_ISSUER'),audience:await configurationValue('JWT_AUDIENCE'),databaseUrl:await configurationValue('DATABASE_URL')});
installShutdownSignals(app.getHttpServer());
await app.listen(Number(process.env.PORT ?? 3000),listenHost());
console.log(await app.getUrl());
