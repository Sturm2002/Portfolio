import {randomUUID} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
export type RequestEvent={event:'request_completed';requestId:string;method:string;route:string;status:number|null;durationMs:number;aborted:boolean};
export type RequestLog=(event:RequestEvent)=>void;
// Per-service correlation only: incoming identifiers are deliberately ignored.
export function requestTelemetry(req:IncomingMessage,res:ServerResponse,route:()=>string,log?:RequestLog){
 const requestId=randomUUID(),started=performance.now();res.setHeader('X-Request-ID',requestId);
 if(!log)return requestId;
 let emitted=false;
 const complete=(aborted:boolean)=>{if(emitted)return;emitted=true;try{log({event:'request_completed',requestId,method:['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(req.method??'')?req.method!:'OTHER',route:route(),status:aborted?null:res.statusCode,durationMs:Math.round(performance.now()-started),aborted});}catch{/* Telemetry must not affect request handling. */}};
 res.once('finish',()=>complete(false));res.once('close',()=>complete(!res.writableFinished));return requestId;
}
export const configuredRequestLog:RequestLog|undefined=process.env.REQUEST_LOGGING==='true'?event=>console.log(JSON.stringify(event)):undefined;
