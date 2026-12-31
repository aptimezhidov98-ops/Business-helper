import { nonNegativeInteger, positiveInteger } from './money.ts';
import {normalizePrepaymentRule,type PrepaymentRule,type PrepaymentInput} from './prepayment.ts';

export type ClientInput={
 readonly businessId:string;readonly id:string;readonly name:string;
 readonly phone?:string|null;readonly contact?:string|null;readonly note?:string|null;
};
export type ClientRecordInput=ClientInput&PrepaymentInput;
export type ClientEditInput=Required<ClientInput>&PrepaymentInput;
export type Client={
 readonly businessId:string;readonly id:string;readonly revision:number;readonly name:string;
 readonly phone:string|null;readonly contact:string|null;readonly note:string|null;readonly prepaymentRule?:PrepaymentRule;
};
export type ClientPatch=Partial<Pick<Client,'name'|'phone'|'contact'|'note'>>&PrepaymentInput;

function checkedId(value:string):string{
 if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(value))throw new Error('Некорректный идентификатор клиента или бизнеса.');
 return value;
}
function optionalText(value:string|null|undefined):string|null{
 if(value===undefined||value===null)return null;
 if(typeof value!=='string')throw new Error('Некорректные данные клиента.');
 return value.trim()?value:null;
}
export function createClient(input:ClientRecordInput):Client{
 if(!input||typeof input!=='object'||typeof input.name!=='string'||!input.name.trim())throw new Error('Введите имя клиента.');
 return {businessId:checkedId(input.businessId),id:checkedId(input.id),revision:0,name:input.name.trim(),
  phone:optionalText(input.phone),contact:optionalText(input.contact),note:optionalText(input.note),...(input.prepaymentRule==null?{}:{prepaymentRule:normalizePrepaymentRule(input.prepaymentRule)})};
}
export function updateClient(current:Client,expectedRevision:number,patch:ClientPatch):Client{
 if(current.revision!==expectedRevision)throw new Error('Версия клиента изменилась. Проверьте текущие данные.');
 nonNegativeInteger(current.revision,'Версия клиента');
 const revision=positiveInteger(current.revision+1,'Версия клиента');
 if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(k=>!['name','phone','contact','note','prepaymentRule'].includes(k)))throw new Error('Некорректное изменение клиента.');
 return {...createClient({businessId:current.businessId,id:current.id,
  name:patch.name===undefined?current.name:patch.name,
  phone:patch.phone===undefined?current.phone:patch.phone,
  contact:patch.contact===undefined?current.contact:patch.contact,
  note:patch.note===undefined?current.note:patch.note,prepaymentRule:patch.prepaymentRule===undefined?current.prepaymentRule:patch.prepaymentRule}),revision};
}
/** Formatting heuristic for suggestions only; not phone validity or customer identity. */
export function phoneSuggestionKey(phone:string|null|undefined):string|null{
 if(typeof phone!=='string')return null;
 const compact=phone.trim().replace(/[ \u00a0\u202f()-]/g,'');
 if(/^\+7[0-9]{10}$/.test(compact))return compact;
 if(/^8[0-9]{10}$/.test(compact))return '+7'+compact.slice(1);
 if(/^[0-9]{10}$/.test(compact))return '+7'+compact;
 return null;
}
export function phoneDuplicateSuggestions(clients:readonly Client[],businessId:string,phone:string|null|undefined,excludeId?:string):Client[]{
 checkedId(businessId);
 const key=phoneSuggestionKey(phone);
 if(key===null)return [];
 return clients.filter(client=>client.businessId===businessId&&client.id!==excludeId&&phoneSuggestionKey(client.phone)===key);
}

export type ClientSnapshot={readonly businessId:string;readonly clientId:string;readonly clientRevision:number;readonly name:string;readonly prepaymentRule?:PrepaymentRule};
/** Detached selected identity; no current-directory attestation here. */
export function snapshotClient(client:Client,businessId:string):ClientSnapshot{
 if(checkedId(businessId)!==client.businessId)throw new Error('Клиент относится к другому бизнесу.');
 const canonical=createClient(client);
 if(canonical.name!==client.name)throw new Error('Данные клиента не согласованы.');
 return {businessId:canonical.businessId,clientId:canonical.id,clientRevision:nonNegativeInteger(client.revision,'Версия клиента'),name:canonical.name,...(canonical.prepaymentRule?{prepaymentRule:canonical.prepaymentRule}:{})};
}
