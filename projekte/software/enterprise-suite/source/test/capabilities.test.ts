import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveModules} from '../src/capabilities.js';
test('business partners only depends on core and exact catalog version',()=>{
 const core={id:'core',version:'1.0.0'},partners={id:'business_partners',version:'1.0.0'};
 assert.deepEqual(resolveModules([partners,core]),[core,partners]);
 assert.throws(()=>resolveModules([partners]));assert.throws(()=>resolveModules([core,{...partners,version:'2.0.0'}]));
});
test('synthetic test-only packages reject cycles',()=>{
 const core={id:'core',version:'1.0.0',dependencies:[]};
 const a={id:'synthetic_a',version:'1.0.0',dependencies:[{id:'synthetic_b',version:'1.0.0'}]};
 const b={id:'synthetic_b',version:'1.0.0',dependencies:[{id:'synthetic_a',version:'1.0.0'}]};
 assert.throws(()=>resolveModules([core,a,b],[core,a,b]),/cycle/i);
});
test('implemented catalog resolves dependencies deterministically',()=>{
 assert.deepEqual(resolveModules([{id:'legal_entities',version:'1.0.0'},{id:'core',version:'1.0.0'}]),[{id:'core',version:'1.0.0'},{id:'legal_entities',version:'1.0.0'}]);
});
test('unknown module/version, missing core/dependency and duplicates fail closed',()=>{
 for(const modules of [[{id:'finance',version:'1.0.0'}],[{id:'core',version:'2'}],[{id:'legal_entities',version:'1.0.0'}],[],[{id:'core',version:'1.0.0'},{id:'core',version:'1.0.0'}]]) assert.throws(()=>resolveModules(modules));
});
