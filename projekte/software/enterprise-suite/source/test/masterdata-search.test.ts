import {test} from 'node:test';
import assert from 'node:assert/strict';
import {masterdataQuery} from '../src/masterdata-search.js';
import {discoveryCursor} from '../src/discovery.js';
const t='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222';
test('masterdata canonical filtered cursors bind tenant resource exact query and role without normalization',()=>{
 const q={q:' Ab%_\\😀 ',role:'supplier',limit:'1'},p=masterdataQuery(q,t,'partners'),cursor=p.cursor(id);
 assert.equal(p.q,q.q);assert.equal(p.pattern,'% Ab\\%\\_\\\\😀 %');assert.equal(masterdataQuery({...q,cursor},t,'partners').after,id);
 for(const changed of [{...q,q:'ab'},{...q,role:'customer'},{...q,role:['supplier']},{...q,extra:'x'}])assert.throws(()=>masterdataQuery({...changed,cursor},t,'partners'));
 assert.throws(()=>masterdataQuery({...q,cursor},id,'partners'));assert.throws(()=>masterdataQuery({...q,cursor:discoveryCursor(id)},t,'partners'));
 assert.throws(()=>masterdataQuery({cursor},t,'partners'));assert.throws(()=>masterdataQuery({...q,cursor:cursor+'='},t,'partners'));
 assert.equal(masterdataQuery({cursor:discoveryCursor(id)},t,'products').after,id);
 for(const q of ['',Array(1).fill('a'),'x'.repeat(101),'bad\n','\ud800'])assert.throws(()=>masterdataQuery({q},t,'products'));
 assert.equal(masterdataQuery({q:'Äpfel😀'},t,'products').q,'Äpfel😀');
});
