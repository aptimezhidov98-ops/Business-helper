export type SupplierInput={readonly businessId:string;readonly id:string;readonly name:string;readonly contact?:string|null;readonly note?:string|null;readonly archived?:boolean};
export type SupplierEditInput=Required<SupplierInput>;
export type Supplier=SupplierEditInput&{readonly revision:number};
const id=(value:unknown):string=>{if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(value))throw Error('Некорректный идентификатор поставщика или бизнеса.');return value;};
function optional(value:unknown,limit:number,label:string):string|null{
 if(value===null||value===undefined)return null;
 if(typeof value!=='string'||value.length>limit)throw Error(`${label}: не более ${limit} символов.`);
 return value.trim()?value:null;
}
export function createSupplier(input:SupplierInput):Supplier{
 if(!input||typeof input!=='object'||Array.isArray(input)||typeof input.name!=='string'||!input.name.trim()||input.name.trim().length>200)throw Error('Введите название поставщика (до 200 символов).');
 const archived=input.archived===undefined?false:input.archived;if(typeof archived!=='boolean')throw Error('Некорректное состояние поставщика.');
 return {businessId:id(input.businessId),id:id(input.id),name:input.name.trim(),contact:optional(input.contact,1000,'Контакты'),note:optional(input.note,4000,'Заметка'),archived,revision:0};
}
