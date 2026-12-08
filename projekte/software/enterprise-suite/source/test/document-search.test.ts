import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {generateKeyPair,SignJWT} from 'jose';
import {Pool} from 'pg';
import {adminUrl,runtimeUrl} from './database.js';
import {createApp} from '../src/app.js';
const admin=new Pool({connectionString:adminUrl}),keys=await generateKeyPair('RS256');let app:any,base:string,token:string;
before(async()=>{app=await createApp({publicKey:keys.publicKey,issuer:'document-search',audience:'test',databaseUrl:runtimeUrl});await app.listen(0,'127.0.0.1');base=await app.getUrl();token=await jwt('reader');});
after(async()=>{await app?.close();await admin.end();});
async function jwt(s:string){return new SignJWT({}).setProtectedHeader({alg:'RS256'}).setSubject(s).setIssuer('document-search').setAudience('test').setIssuedAt().setExpirationTime('10m').sign(keys.privateKey);}
async function req(t:string,path:string,body?:any,method=body?'POST':'GET',bearer=token){return fetch(`${base}/tenants/${t}/${path}`,{method,headers:{authorization:'Bearer '+bearer,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});}
for(const resource of ['sales-quotes','purchase-orders'])test(resource+' document-number search is literal, bounded, current, filter-bound and read-only',async()=>{
 const t=randomUUID();await admin.query("INSERT INTO tenants VALUES($1,'Search')",[t]);await admin.query("INSERT INTO memberships VALUES($1,'reader','admin')",[t]);const modules=['core','legal_entities','business_partners','products','sales_quotes','purchasing_orders'].map(id=>({id,version:'1.0.0'}));
 assert.equal((await req(t,'configuration',{expectedVersion:0,modules})).status,201);
 const entity=await(await req(t,'legal-entities',{name:'Search issuer'})).json() as any;
 const partners=[];for(let i=0;i<2;i++)partners.push(await(await req(t,'business-partners',{partner_number:'P'+i,display_name:'<Search & Partner>',roles:['customer','supplier']})).json() as any);
 const product=await(await req(t,'products',{product_number:'P',name:'Item',kind:'service',base_unit:'HUR'})).json() as any;
 const quote=resource==='sales-quotes',partnerKey=quote?'customer_id':'supplier_id',numberKey=quote?'quote_number':'purchase_number',docs:any[]=[];
 for(let i=0;i<8;i++){const r=await req(t,resource,{[numberKey]:(i<6?'Find_':'Other_')+i,legal_entity_id:entity.id,[partnerKey]:partners[i%2].id,currency:'EUR',lines:[{product_id:product.id,quantity:'1',unit_price:'2'}],...(!quote?{request_id:randomUUID()}: {})});assert.equal(r.status,201);docs.push(await r.json());}
 const query=new URLSearchParams({q:'fInD_',limit:'1',[partnerKey]:partners[0].id,status:'DRAFT'});
 // This assertion is the observed feature RED before implementation.
 assert.equal((await req(t,resource+'?'+query)).status,200);
 const edit={expectedVersion:1,lines:[{product_id:product.id,quantity:'2',unit_price:'3'}],...(!quote?{request_id:randomUUID()}: {})};assert.equal((await req(t,resource+'/'+docs[0].id,edit,'PATCH')).status,200);
 const expected=docs.filter((d,i)=>i<6&&i%2===0).map(d=>d.id).sort(),found=[];let cursor:string|null=null;
 do{if(cursor)query.set('cursor',cursor);const r=await req(t,resource+'?'+query);assert.equal(r.status,200);const p=await r.json() as any;assert.equal(p.items.length,1);found.push(p.items[0].id);if(p.items[0].id===docs[0].id){assert.equal(p.items[0].total_net,'6.00');assert.equal(p.items[0][quote?'row_version':'content_version'],2);}cursor=p.nextCursor;
 if(cursor){const changed=new URLSearchParams(query);changed.set('cursor',cursor);changed.set('status',quote?'RELEASED':'CONFIRMED');assert.equal((await req(t,resource+'?'+changed)).status,400);}
 }while(cursor);assert.deepEqual(found,expected);
 for(const q of ['%','\\']){const r=await req(t,resource+'?q='+encodeURIComponent(q));assert.equal(r.status,200);assert.deepEqual((await r.json() as any).items,[]);}
 for(const q of ['q=x&q=y','q='+('x'.repeat(101)),'q=','status=SENT',partnerKey+'=%20'+partners[0].id,'limit=51','unknown=x','q=x&cursor=bad'])assert.equal((await req(t,resource+'?'+q)).status,400,q);
 const statusPath=quote?'release':'confirm',statusBody=quote?{expectedVersion:2}:{request_id:randomUUID(),expectedStatusVersion:0,expectedContentVersion:2};assert.equal((await req(t,resource+'/'+docs[0].id+'/'+statusPath,statusBody)).status,201);
 const released=await(await req(t,resource+'?status='+(quote?'RELEASED':'CONFIRMED'))).json() as any;assert.deepEqual(released.items.map((d:any)=>d.id),[docs[0].id]);
 // Historic documents remain searchable after partner deactivation.
 assert.equal((await req(t,'business-partners/'+partners[0].id+'/status',{request_id:randomUUID(),expectedStatusVersion:0,status:'INACTIVE',reason:'Historic search'})).status,201);
 const historic=await req(t,resource+'?'+partnerKey+'='+partners[0].id);assert.equal(historic.status,200);assert.equal((await historic.json() as any).items.length,4);
 await admin.query("UPDATE memberships SET role='viewer' WHERE tenant_id=$1 AND subject='reader'",[t]);
 const fingerprint=async()=>{const tables=quote?['sales_quotes','sales_quote_lines','sales_quote_audit','quote_revisions','quote_releases']:['purchase_orders','purchase_order_lines','purchase_order_audit','purchase_content_revisions','purchase_content_audit','purchase_status_events'];const values=[];for(const table of tables)values.push((await admin.query('SELECT md5(coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text)::text,\'[]\')) AS hash FROM '+table+' x WHERE tenant_id=$1',[t])).rows[0]);return values;};
 const before=await fingerprint();assert.equal((await req(t,resource+'?q=Find_')).status,200);assert.deepEqual(await fingerprint(),before);
 assert.equal((await req(randomUUID(),resource+'?q=Find_')).status,403);
 await admin.query("UPDATE memberships SET role='admin' WHERE tenant_id=$1",[t]);assert.equal((await req(t,'configuration',{expectedVersion:1,modules:[modules[0]]})).status,201);assert.equal((await req(t,resource+'?q=Find_')).status,200);
 await admin.query('DELETE FROM memberships WHERE tenant_id=$1',[t]);assert.equal((await req(t,resource+'?q=Find_')).status,403);
});
