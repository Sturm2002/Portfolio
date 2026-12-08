import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Pool} from 'pg';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {adminUrl} from './database.js';
test('compiled identity binding refuses populated legacy namespace and refuses issuer changes',async()=>{
 const admin=new Pool({connectionString:adminUrl});
 const name='suite_test_'+randomBytes(6).toString('hex');await admin.query(`CREATE DATABASE ${name}`);
 const url=new URL(adminUrl);url.pathname='/'+name;const db=new Pool({connectionString:url.toString()});
 async function bind(issuer:string) {
  let output='';const child=spawn(process.execPath,['dist/scripts/bind-identity.js'],{env:{...process.env,ADMIN_DATABASE_URL:url.toString(),ADMIN_DATABASE_URL_FILE:'',JWT_ISSUER:issuer},stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
  return {code:await new Promise(resolve=>child.on('exit',resolve)),output};
 }
 try {
  await db.query('CREATE TABLE tenants (id int)');await db.query('INSERT INTO tenants VALUES(1)');
  assert.equal((await bind('https://id.example/realm')).code,1);
  await db.query('DELETE FROM tenants');
  assert.equal((await bind('https://id.example/realm')).code,0);
  assert.deepEqual((await db.query('SELECT issuer FROM identity_namespace')).rows,[{issuer:'https://id.example/realm'}]);
  await db.query('INSERT INTO tenants VALUES(2)');
  assert.equal((await bind('https://id.example/realm')).code,0);
  assert.equal((await bind('https://other.example/realm')).code,1);
  assert.deepEqual((await db.query('SELECT * FROM tenants')).rows,[{id:2}]);
 }finally{await db.end();await admin.query(`DROP DATABASE ${name}`);await admin.end();}
});
