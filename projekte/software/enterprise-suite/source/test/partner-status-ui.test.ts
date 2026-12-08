import {test} from 'node:test';
import assert from 'node:assert/strict';
import {partnerPage} from '../src/partners-page.js';
test('partner directory exposes independent lifecycle and dual-role status link',()=>{const html=partnerPage('tenant','csrf',[{id:'partner',partner_number:'P',display_name:'Partner',roles:['customer','supplier'],status:'INACTIVE',status_version:2,row_version:7,configuration_version:1}]);assert.match(html,/\/partners\/status\?tenant=tenant&amp;partner=partner/);assert.match(html,/INACTIVE/);});
