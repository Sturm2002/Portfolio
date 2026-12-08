import {readFile} from 'node:fs/promises';
type Environment=Record<string,string|undefined>;
export async function configurationValue(name:string,env:Environment=process.env):Promise<string> {
 const direct=env[name],file=env[`${name}_FILE`];
 if(direct && file) throw new Error(`Specify either ${name} or ${name}_FILE`);
 const value=file ? (await readFile(file,'utf8')).trim() : direct;
 if(!value) throw new Error(`${name} required`);
 return value;
}
export function listenHost(env:Environment=process.env) {return env.HOST ?? '127.0.0.1';}
export function requireTestDatabase(value:string|undefined) {
 if(!value || !/^suite_test(?:_[a-z0-9]+)?$/.test(new URL(value).pathname.slice(1))) throw new Error('Dedicated suite_test database required (test database guard)');
 return value;
}
