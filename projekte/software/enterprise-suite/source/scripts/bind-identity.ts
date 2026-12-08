import {Pool} from 'pg';
import {configurationValue} from '../src/config.js';
const pool=new Pool({connectionString:await configurationValue('ADMIN_DATABASE_URL')});
const client=await pool.connect();
try {
 const issuer=await configurationValue('JWT_ISSUER');
 await client.query('BEGIN');
 await client.query('LOCK TABLE tenants IN SHARE ROW EXCLUSIVE MODE');
 await client.query('CREATE TABLE IF NOT EXISTS identity_namespace (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),issuer text NOT NULL)');
 const existing=await client.query('SELECT issuer FROM identity_namespace');
 if(existing.rowCount ? existing.rows[0].issuer!==issuer : (await client.query('SELECT 1 FROM tenants LIMIT 1')).rowCount)throw new Error('Identity namespace requires empty database or exact existing binding');
 if(!existing.rowCount)await client.query('INSERT INTO identity_namespace(issuer) VALUES($1)',[issuer]);
 await client.query('REVOKE ALL ON identity_namespace FROM PUBLIC,suite_runtime');
 await client.query('GRANT SELECT ON identity_namespace TO suite_runtime');
 await client.query('COMMIT');
 console.log('Identity namespace bound');
} catch {await client.query('ROLLBACK');console.error('Identity namespace binding refused');process.exitCode=1;}
finally{client.release();await pool.end();}

