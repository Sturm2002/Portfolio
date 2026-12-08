import {test} from 'node:test';
import assert from 'node:assert/strict';
import {partnerPage} from '../src/partners-page.js';
import {productPage} from '../src/products-page.js';
test('masterdata pages expose bounded search and preserve filters on next links',()=>{
 for(const [render,key,value] of [[partnerPage,'role','supplier'],[productPage,'kind','service']] as const){const html=(render as any)('tenant','csrf',[],'cursor','',{q:'<needle>',[key]:value,limit:'2'});assert.match(html,/name="q"/);assert.ok(html.includes('&lt;needle&gt;'));assert.ok(html.includes(key+'='+value));assert.ok(html.includes('limit=2'));}
});
