import {test} from 'node:test';
import assert from 'node:assert/strict';
import {lotFormEvidence,existingLotField} from '../apps/web/src/lot-form.ts';
test('lot editor requires explicit date or unknown, derives quantity and preserves existing dates',()=>{
 const raw={id:'a',value:'1.235',expiresOn:'',fixed:false};
 assert.throws(()=>lotFormEvidence([raw],'kg','2026-12-31','add'));
 assert.deepEqual(lotFormEvidence([{...raw,expiresOn:null}], 'kg','2026-12-31','add'),{day:'2026-12-31',kind:'add',lots:[{id:'a',expiresOn:null,quantityMilli:1235}]});
 const old=existingLotField({id:'b',expiresOn:'2026-12-30',quantityMilli:2000},'0');
 assert.deepEqual(lotFormEvidence([old],'piece','2026-12-31','count').lots,[{id:'b',expiresOn:'2026-12-30',quantityMilli:0}]);
 assert.deepEqual(lotFormEvidence([old],'piece','2026-12-31','take').lots,[]);
 assert.throws(()=>lotFormEvidence([{...raw,expiresOn:'2026-02-30'}],'kg','2026-12-31','add'));
 assert.throws(()=>lotFormEvidence([{...raw,expiresOn:null}],'piece','2026-12-31','add'));
});
