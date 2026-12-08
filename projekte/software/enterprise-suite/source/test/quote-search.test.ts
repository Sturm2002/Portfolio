import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type Server} from 'node:http';
import {quoteEdit} from '../src/quote-edit-bff.js';
const tenant='11111111-1111-4111-8111-111111111111',quote='22222222-2222-4222-8222-222222222222',product='33333333-3333-4333-8333-333333333333';
async function listen(s:Server){await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));return 'http://127.0.0.1:'+(s.address() as any).port;}
test('quotation revision search is bounded and read-only preserving exact rows and historical products',async t=>{
 const calls:any[]=[];const saved={id:quote,status:'DRAFT',row_version:1,lines:[{product_id:product,quantity:'1.000001',unit_price:'2.0001',product_snapshot:{id:product,product_number:'OLD',name:'Historical <script>',base_unit:'HUR'}}]};
 const api=createServer(async(req,res)=>{calls.push({url:req.url,method:req.method});res.setHeader('content-type','application/json');if(req.url?.endsWith('/sales-quotes/'+quote))return res.end(JSON.stringify(saved));if(req.url?.includes('/status-history?'))return res.end(JSON.stringify({current:{status:'ACTIVE',status_version:0},items:[],nextVersion:null}));if(req.url?.includes('/products?'))return res.end(JSON.stringify({items:[{id:product,product_number:'NEW',name:'Current name',base_unit:'EA'}],nextCursor:null}));res.statusCode=500;res.end('{}');});const apiBase=await listen(api);
 const bff=createServer((req,res)=>{quoteEdit(req,res,new URL(req.url!,'http://localhost'),{csrf:'csrf',tokens:{access_token:'private'}},{origin:'http://localhost'},apiBase,()=>{}).catch(()=>{res.statusCode=500;res.end();});});const origin=await listen(bff);t.after(()=>{api.closeAllConnections();bff.closeAllConnections();api.close();bff.close();});
 const body=new URLSearchParams({tenant,quote,csrf:'csrf',expectedVersion:'1',action:'search',product_q:'%_<script>\\',product_kind:'service',product_id_0:product,quantity_0:'0001.000001',unit_price_0:'2.0001'});
 const r=await fetch(origin+'/quotes/edit',{method:'POST',headers:{origin:'http://localhost','content-type':'application/x-www-form-urlencoded'},body});assert.equal(r.status,200);const html=await r.text();assert.match(html,/0001\.000001/);assert.match(html,/Historical &lt;script&gt;/);assert.doesNotMatch(html,/Current name/);assert.match(html,/expectedVersion" value="1"/);assert.equal(calls.length,3);assert.ok(calls.every(c=>c.method==='GET'));const q=new URL(calls[1].url,'http://localhost');assert.equal(q.searchParams.get('limit'),'20');assert.equal(q.searchParams.get('q'),'%_<script>\\');assert.equal(q.searchParams.get('kind'),'service');
});
test('quotation picker rejects unknown/filter-mismatched cursors and caps unique detail reads',async()=>{
 const {quotePicker}=await import('../src/quote-picker.js');const calls:string[]=[];const get=async(path:string)=>{calls.push(path);return path.includes('?')?{items:[],nextCursor:null}:{id:product,name:'Selected',roles:['customer']};};
 for(const product_cursor of ['bad',Buffer.from(JSON.stringify({v:2,scope:{tenant,resource:'products',q:'old',kind:null},after:product})).toString('base64url')])await assert.rejects(quotePicker(new URLSearchParams({action:'product_next',product_q:'new',product_cursor}),tenant,get,[]),(err:any)=>err.status===400);
 assert.equal(calls.length,0);const lines=Array.from({length:50},()=>({product_id:product}));await quotePicker(new URLSearchParams(),tenant,get,lines);assert.equal(calls.length,2);assert.equal(calls.filter(p=>p.endsWith('/'+product)).length,1);
});

