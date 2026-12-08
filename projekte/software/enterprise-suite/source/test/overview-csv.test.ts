import {test} from 'node:test';
import {overviewCsv,boundedOverviewJson,CSV_MAX_BYTES} from '../src/overview-csv.js';
import assert from 'node:assert/strict';
// Dynamic import makes missing implementation an explicit failing behavior assertion.
test('CSV preserves exact quantities and quoted Unicode multiline text while neutralizing formula prefixes',async()=>{
 const m=await import('../src/overview-csv.js').catch(()=>null);assert.ok(m,'CSV serializer is missing');
 for(const value of ['=HYPERLINK("https://example.invalid")',' +1','\u0000@SUM(1)','\tordinary','\rordinary','\nordinary','\u2003-1'])assert.equal(m.csvText(value),"'"+value);
 for(const value of ['Normal Ä, "quoted"\r\ntext','00123',"'literal",'Alpha + beta'])assert.equal(m.csvText(value),value);
 const data={items:[{id:'11111111-1111-4111-8111-111111111111',purchase_number:'00123',status:'CONFIRMED',buyer_snapshot:{name:'Buyer'},supplier_snapshot:{display_name:'=1+1'},fulfillment:'OPEN',lines:[{position:1,product_snapshot:{product_number:'P',name:'Ä, "quoted"\r\ntext',kind:'goods'},unit:'EA',ordered:'999999999999999999.123456',received_net:'0',service_net:'0',remaining:'999999999999999999.123456'}]}]};
 const csv=m.overviewCsv(data,'purchasing',1);assert.ok(csv.startsWith('\uFEFF"Vorgang_UUID",'));assert.ok(csv.endsWith('\r\n'));assert.ok(csv.includes('"\'＝1"')===false);assert.ok(csv.includes('"\'=1+1"'));assert.ok(csv.includes('"Ä, ""quoted""\r\ntext"'));assert.ok(csv.includes('"999999999999999999.123456"'));
});
test('CSV bounded reader rejects declared and streamed oversize malformed UTF8 and non JSON without partial output',async()=>{
 let cancelled=false;const body=new ReadableStream({cancel(){cancelled=true;}});await assert.rejects(boundedOverviewJson(new Response(body,{headers:{'content-length':String(CSV_MAX_BYTES+1),'content-type':'application/json'}})));assert.equal(cancelled,true);
 for(const response of [new Response('x'.repeat(CSV_MAX_BYTES+1),{headers:{'content-type':'application/json'}}),new Response('{}',{headers:{'content-type':'text/html'}}),new Response(new Uint8Array([255]),{headers:{'content-type':'application/json'}}),new Response('{',{headers:{'content-type':'application/json'}})])await assert.rejects(boundedOverviewJson(response));
 assert.deepEqual(await boundedOverviewJson(new Response('{"items":[]}',{headers:{'content-type':'application/json; charset=utf-8'}})),{items:[]});
});
test('CSV allows exactly 2500 lines but rejects oversized encoded output and keeps sales goods null blank',()=>{
 const line={position:1,product_snapshot:{product_number:'P',name:'Name',kind:'goods'},unit:'EA',ordered:'1',received_net:'0',service_net:'0',remaining:'1',performed_net:null,approved_current:null,bound_active:null,pending_performance:null,pending_approval:null,pending_preparation:null};
 const o={id:'11111111-1111-4111-8111-111111111111',purchase_number:'P',order_number:'O',status:'CONFIRMED',fulfillment:'OPEN',operational:true,buyer_snapshot:{name:'B'},supplier_snapshot:{display_name:'S'},issuer_snapshot:{name:'I'},customer_snapshot:{display_name:'C'},lines:Array.from({length:50},(_,i)=>({...line,position:i+1}))};
 assert.equal(overviewCsv({items:Array(50).fill(o)},'purchasing',50).split('\r\n').length,2502);
 assert.throws(()=>overviewCsv({items:Array(51).fill(o)},'purchasing',50));assert.throws(()=>overviewCsv({items:[{...o,lines:Array(51).fill(line)}]},'purchasing',50));assert.throws(()=>overviewCsv({items:Array(50).fill({...o,buyer_snapshot:{name:'Ä'.repeat(4096)}})},'purchasing',50));
 assert.ok(overviewCsv({items:[{...o,lines:[line]}]},'sales',1).endsWith(',"1","","","","","",""\r\n'));assert.equal(overviewCsv({items:[]},'sales',1).split('\r\n').length,2);
});
