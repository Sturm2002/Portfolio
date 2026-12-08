import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {readFile, mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {importPKCS8, SignJWT} from 'jose';
import {runtimeUrl} from './database.js';
const cwd = process.cwd();
const keyDir = join(cwd,'.local','smoke-key');
test('compiled API refuses implicit static authentication mode',async()=>{
 const server=spawn(process.execPath,['dist/src/main.js'],{env:{...process.env,AUTH_MODE:'',JWT_PUBLIC_KEY_FILE:join(keyDir,'public.pem')},stdio:['ignore','pipe','pipe']});
 let output='';server.stderr.on('data',d=>output+=d);
 assert.notEqual(await new Promise(resolve=>server.on('exit',resolve)),0);
 assert.match(output,/AUTH_MODE/);
});
test('generated dev key starts compiled localhost API and verifies a signed request', async () => {
  assert.ok(existsSync('scripts/dev-key.ts'), 'dev key generator missing');
  await mkdir(keyDir,{recursive:true});
  await rm(join(keyDir,'private.pem'),{force:true});
  await rm(join(keyDir,'public.pem'),{force:true});
  const generator = spawn(process.execPath,['--import','tsx','scripts/dev-key.ts'],{cwd,env:{...process.env,DEV_KEY_DIR:keyDir},stdio:['ignore','pipe','pipe']});
  assert.equal(await new Promise(resolve=>generator.on('exit',resolve)),0);
  const privateKey = await importPKCS8(await readFile(join(keyDir,'private.pem'),'utf8'),'RS256');
  assert.ok(existsSync('dist/src/main.js'), 'compiled executable missing');
  const server = spawn(process.execPath,['dist/src/main.js'],{cwd,env:{...process.env,AUTH_MODE:'static-dev',DATABASE_URL:runtimeUrl,DATABASE_URL_FILE:'',JWT_PUBLIC_KEY_FILE:join(keyDir,'public.pem'),JWT_ISSUER:'suite-dev',JWT_AUDIENCE:'enterprise-suite',PORT:'0'},stdio:['ignore','pipe','pipe']});
  let output='';
  try {
    const url = await new Promise<string>((resolve,reject)=> {
      const timer=setTimeout(()=>reject(new Error('startup timeout: '+output)),10000);
      server.on('exit',code=>{clearTimeout(timer);reject(new Error('server exited '+code+': '+output));});
      server.stdout.on('data',data=>{output+=data;const match=output.match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearTimeout(timer);resolve(match[0]);}});
      server.stderr.on('data',data=>{output+=data;});
    });
    const jwt=await new SignJWT({}).setProtectedHeader({alg:'RS256'}).setSubject('alice').setIssuer('suite-dev').setAudience('enterprise-suite').setIssuedAt().setExpirationTime('1m').sign(privateKey);
    const response=await fetch(`${url}/tenants/11111111-1111-4111-8111-111111111111/legal-entities`,{headers:{authorization:`Bearer ${jwt}`}});
    assert.equal(response.status,200);
    assert.ok(Array.isArray(await response.json()));
  } finally { server.kill(); await new Promise(resolve=>server.on('exit',resolve)); }
});
