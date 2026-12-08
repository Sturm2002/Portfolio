import {connect} from 'node:net';
export async function rawHttp(base:string,wire:string,timeout=5000):Promise<string>{
 return new Promise((resolve,reject)=>{const s=connect(Number(new URL(base).port),'127.0.0.1');let data='';s.setTimeout(timeout,()=>{s.destroy();reject(Error('raw HTTP response deadline exceeded'));});s.on('error',e=>{if(data)resolve(data);else reject(e);});s.on('data',c=>data+=c);s.on('end',()=>resolve(data));s.on('close',()=>resolve(data));s.on('connect',()=>s.write(wire));});
}
