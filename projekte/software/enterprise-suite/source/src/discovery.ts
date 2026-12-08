const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function discoveryQuery(query:Record<string,unknown>){
 if(Object.keys(query).some(k=>!['limit','cursor'].includes(k)))throw Error('invalid_query');
 const limit=query.limit===undefined?50:typeof query.limit==='string'&&/^[1-9][0-9]?$/.test(query.limit)?Number(query.limit):0;
 if(limit<1||limit>50)throw Error('invalid_limit');
 let after:string|null=null;
 if(query.cursor!==undefined){if(typeof query.cursor!=='string'||!/^[A-Za-z0-9_-]{52}$/.test(query.cursor))throw Error('invalid_cursor');const raw=Buffer.from(query.cursor,'base64url').toString();after=raw.slice(3);if(!raw.startsWith('v1:')||!uuid.test(after)||Buffer.from(raw).toString('base64url')!==query.cursor)throw Error('invalid_cursor');}
 return {limit,after};
}
export const discoveryCursor=(id:string)=>Buffer.from('v1:'+id).toString('base64url');
