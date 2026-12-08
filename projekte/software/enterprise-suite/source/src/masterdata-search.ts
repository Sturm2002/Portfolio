import {discoveryQuery,discoveryCursor} from './discovery.js';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function masterdataQuery(query:Record<string,unknown>,tenant:string,resource:'partners'|'products'){
 const key=resource==='partners'?'role':'kind';
 const status=query.status??'all';if(!['active','inactive','all'].includes(status as string))throw Error('invalid_status');
 if(Object.keys(query).some(k=>!['q',key,'limit','cursor','status'].includes(k)))throw Error('invalid_query');
 const q=query.q??null,filter=query[key]??null;
 if(q!==null&&(typeof q!=='string'||![...q].length||[...q].length>100||/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(q)))throw Error('invalid_q');
 if(filter!==null&&!(resource==='partners'?['customer','supplier']:['goods','service']).includes(filter as string))throw Error('invalid_filter');
 const scope={tenant,resource,q,[key]:filter,...(status!=='all'?{status}:{})},filtered=q!==null||filter!==null||status!=='all';
 const limit=discoveryQuery(query.limit===undefined?{}:{limit:query.limit}).limit;
 let after:string|null=null;
 if(query.cursor!==undefined){
  if(!filtered){after=discoveryQuery({cursor:query.cursor}).after;}
  else{if(typeof query.cursor!=='string'||query.cursor.length>1600||!/^[A-Za-z0-9_-]+$/.test(query.cursor))throw Error('invalid_cursor');
   const raw=Buffer.from(query.cursor,'base64url').toString('utf8'),value=JSON.parse(raw);after=value.after;
   if(typeof after!=='string'||!uuid.test(after)||JSON.stringify({v:2,scope,after})!==raw||Buffer.from(raw).toString('base64url')!==query.cursor)throw Error('invalid_cursor');
  }
 }
 return {limit,after,q,filter,status,pattern:q===null?null:'%'+q.replace(/[\\%_]/g,'\\$&')+'%',cursor:(id:string)=>filtered?Buffer.from(JSON.stringify({v:2,scope,after:id})).toString('base64url'):discoveryCursor(id)};
}
