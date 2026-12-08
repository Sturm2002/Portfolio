import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
test('Docker setup generates separate credentials and keys and never overwrites them',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'suite-setup-'));
 try {
 const run=()=>spawnSync(process.execPath,['scripts/docker-setup.mjs'],{env:{...process.env,SUITE_LOCAL_DIR:dir},encoding:'utf8'});
 const first=run();assert.equal(first.status,0,first.stderr);
 const password=await readFile(join(dir,'docker','dev-admin-password'),'utf8');
 assert.match(password,/^[a-f0-9]{64}$/);
 assert.notEqual(password,await readFile(join(dir,'docker','test-admin-password'),'utf8'));
 assert.notEqual(password,await readFile(join(dir,'docker','dev-runtime-password'),'utf8'));
 assert.match(await readFile(join(dir,'docker','keys','private.pem'),'utf8'),/PRIVATE KEY/);
 assert.equal(run().status,0);assert.equal(await readFile(join(dir,'docker','dev-admin-password'),'utf8'),password);
 assert.ok(!first.stdout.includes(password));
 }finally {await rm(dir,{recursive:true,force:true});}
});
