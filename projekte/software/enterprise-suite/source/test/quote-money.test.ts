import {test} from 'node:test';
import assert from 'node:assert/strict';
import {calculateQuote} from '../src/quote-money.js';
test('decimal grammar rejects numbers, signs, whitespace, exponents, overflow and unsupported currency',()=>{
 for(const quantity of [1,null,'','1\n',' 1','1 ','+1','-1','1e2','1,2','Infinity','NaN','01','1.','0','0.000000','1.1234567','1000000000'])assert.throws(()=>calculateQuote('EUR',[{quantity:quantity as string,unit_price:'1'}]),String(quantity));
 for(const unit_price of [1,null,'',' 1','1 ','+1','-1','1e2','1,2','Infinity','NaN','01','1.','1.12345','1000000000'])assert.throws(()=>calculateQuote('EUR',[{quantity:'1',unit_price:unit_price as string}]),String(unit_price));
 for(const currency of ['eur','JPY','GBP','KWD',null])assert.throws(()=>calculateQuote(currency,[{quantity:'1',unit_price:'1'}]));
 for(const lines of [[],Array(51).fill({quantity:'1',unit_price:'1'})])assert.throws(()=>calculateQuote('EUR',lines));
 assert.equal(calculateQuote('USD',Array(50).fill({quantity:'999999999.999999',unit_price:'999999999.9999'})).total_net,'49999999999994950000.00');
 assert.deepEqual(calculateQuote('USD',[{quantity:'1.000000',unit_price:'0.0000'}]).lines,[{quantity:'1',unit_price:'0',line_total:'0.00'}]);
});
test('quote money uses bounded string decimals and HALF_UP per line before summing',async()=>{
 const {calculateQuote}=await import('../src/quote-money.js');
 assert.deepEqual(calculateQuote('EUR',[{quantity:'0.1',unit_price:'0.2'},{quantity:'1',unit_price:'0.005'},{quantity:'1',unit_price:'0.005'}]),{lines:[{quantity:'0.1',unit_price:'0.2',line_total:'0.02'},{quantity:'1',unit_price:'0.005',line_total:'0.01'},{quantity:'1',unit_price:'0.005',line_total:'0.01'}],total_net:'0.04',calculation_version:'line-half-up-v1'});
});
