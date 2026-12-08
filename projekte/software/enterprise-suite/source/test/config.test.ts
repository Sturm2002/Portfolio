import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {configurationValue,listenHost,requireTestDatabase} from '../src/config.js';
test('configuration supports mounted secret files without weakening host binding',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'suite-config-'));
 try {const path=join(dir,'secret');await writeFile(path,'mounted-value\n');
 assert.equal(await configurationValue('VALUE',{VALUE_FILE:path}),'mounted-value');
 assert.equal(await configurationValue('VALUE',{VALUE:'direct'}),'direct');
 await assert.rejects(configurationValue('VALUE',{}),/required/);
 await assert.rejects(configurationValue('VALUE',{VALUE:'x',VALUE_FILE:path}),/either/);
 assert.equal(listenHost({}),'127.0.0.1');assert.equal(listenHost({HOST:'0.0.0.0'}),'0.0.0.0');
 } finally {await rm(dir,{recursive:true,force:true});}
});
test('destructive tests require a dedicated test database',()=>{
 assert.throws(()=>requireTestDatabase('postgresql://admin@db/enterprise_suite'),/test database/);
 assert.throws(()=>requireTestDatabase(undefined),/test database/);
 assert.equal(requireTestDatabase('postgresql://admin@test-db/suite_test'),'postgresql://admin@test-db/suite_test');
});
