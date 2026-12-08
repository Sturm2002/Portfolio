import type {IncomingMessage,ServerResponse,Server} from 'node:http';
export interface HttpTimeouts {headersTimeout:number;requestTimeout:number;keepAliveTimeout:number;idleTimeout:number;connectionsCheckingInterval:number}
export const HTTP_TIMEOUTS:Readonly<HttpTimeouts>=Object.freeze({headersTimeout:10000,requestTimeout:30000,keepAliveTimeout:5000,idleTimeout:30000,connectionsCheckingInterval:1000});
// Trusted factory options only; never derived from request headers, query or environment.
export function configureHttpServer(server:Server,overrides:Partial<HttpTimeouts>={}){
 const values={...HTTP_TIMEOUTS,...overrides};
 for(const value of Object.values(values))if(!Number.isSafeInteger(value)||value<100||value>120000)throw Error('invalid_http_timeout');
 if(values.headersTimeout>values.requestTimeout)throw Error('invalid_http_timeout');
 server.headersTimeout=values.headersTimeout;server.requestTimeout=values.requestTimeout;server.keepAliveTimeout=values.keepAliveTimeout;(server as Server & {connectionsCheckingInterval:number}).connectionsCheckingInterval=values.connectionsCheckingInterval;server.setTimeout(values.idleTimeout);
}

export const MAX_JSON_BODY=65536;
export const MAX_FORM_BODY=65536;
// Route-specific form budgets may be smaller; count wire bytes, not JS characters.
export async function readFormBody(req:IncomingMessage,res:ServerResponse,limit=MAX_FORM_BODY):Promise<string|null>{
 const fail=(status:number)=>{if(!res.headersSent&&!res.destroyed){res.shouldKeepAlive=false;res.writeHead(status,{'Content-Type':'application/json','Connection':'close'});res.end(JSON.stringify({error:status===413?'too_large':'invalid_request'}));}return null;};
 const declared=req.headers['content-length'];if(declared!==undefined&&Number(declared)>limit)return fail(413);
 const parts:Buffer[]=[];let size=0;
 try{
  // Do not use async iteration: early return destroys IncomingMessage before 413 can flush.
  return await new Promise<string|null>(resolve=>{
   const cleanup=()=>{req.off('data',data);req.off('end',end);req.off('aborted',aborted);req.off('error',aborted);};
   const data=(part:Buffer)=>{size+=part.length;if(size>limit){cleanup();req.pause();resolve(fail(413));}else parts.push(part);};
   const end=()=>{cleanup();resolve(Buffer.concat(parts,size).toString('utf8'));};
   const aborted=()=>{cleanup();resolve(fail(400));};
   if(req.destroyed||req.aborted)return resolve(fail(400));
   req.on('data',data);req.once('end',end);req.once('aborted',aborted);req.once('error',aborted);
  });
 }catch{return fail(400);}
}
