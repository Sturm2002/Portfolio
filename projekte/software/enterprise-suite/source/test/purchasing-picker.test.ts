import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {masterdataQuery} from '../src/masterdata-search.js';
import {purchasingBff} from '../src/purchasing-bff.js';
const tenant='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222';
test('purchase picker bounds upstream pages and preserves POST draft through search',async()=>{
 const calls:string[]=[];const upstream=createServer((req,res)=>{calls.push(req.url!);res.setHeader('content-type','application/json');res.end(JSON.stringify(req.url!.endsWith('legal-entities')?[]:{items:[{id,product_number:'P',name:'<product>',kind:'goods',base_unit:'EA',partner_number:'S',display_name:'<supplier>',roles:['supplier']}],nextCursor:(()=>{const u=new URL(req.url!,'http://api');const q=Object.fromEntries(u.searchParams);return q.cursor?null:masterdataQuery(q,tenant,u.pathname.includes('business-partners')?'partners':'products').cursor(id);})()}));});
 await new Promise<void>(r=>upstream.listen(0,'127.0.0.1',r));const api='http://127.0.0.1:'+(upstream.address() as any).port;
 let origin='';const bff=createServer((req,res)=>{purchasingBff(req,res,new URL(req.url!,origin),{csrf:'csrf',tokens:{access_token:'token'}},{origin},api,()=>{}).catch(()=>{res.statusCode=500;res.end();});});await new Promise<void>(r=>bff.listen(0,'127.0.0.1',r));origin='http://127.0.0.1:'+(bff.address() as any).port;
 try{let r=await fetch(origin+'/purchases/new?tenant='+tenant);assert.equal(r.status,200);assert.equal(calls.length,3);assert.ok(calls.includes('/tenants/'+tenant+'/business-partners?role=supplier&status=active&limit=20'));assert.ok(calls.includes('/tenants/'+tenant+'/products?status=active&limit=20'));
 const body=new URLSearchParams({tenant,csrf:'csrf',request_id:id,purchase_number:'Draft',legal_entity_id:id,supplier_id:id,currency:'USD','product_id.0':id,'quantity.0':'1.25','unit_price.0':'12.34',supplier_q:'<supplier>',product_q:'<product>',product_kind:'goods',action:'search'});
 r=await fetch(origin+'/purchases/new',{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body});assert.equal(r.status,200);const html=await r.text();for(const value of ['1.25','12.34','Draft','USD','&lt;product&gt;'])assert.ok(html.includes(value),value);assert.ok(calls.some(c=>c.includes('q=%3Cproduct%3E')));assert.ok(!html.includes('<product>'));
 r=await fetch(origin+'/purchases/new',{method:'POST',headers:{origin:'null','content-type':'application/x-www-form-urlencoded'},body});assert.equal(r.status,403);
 }finally{await new Promise<void>(r=>bff.close(()=>r()));await new Promise<void>(r=>upstream.close(()=>r()));}
});
