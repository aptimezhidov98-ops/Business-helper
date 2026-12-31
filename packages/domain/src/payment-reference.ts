// The same local money references are used by order receipts and the
// separate manual movement journal. No connection to a bank is implied.
export const CASH_METHODS={cash:'Наличные',card:'Карта',bank_transfer:'Безналичный перевод',other:'Другое'} as const;
export type CashMethod=keyof typeof CASH_METHODS;
export const DEFAULT_CASH_ACCOUNT='Касса';
const invalid=()=>new Error('Некорректная запись денежных движений.');
export function cashDate(value:unknown):string{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||value.startsWith('0000'))throw new Error('Укажите фактическую дату движения.');
 const parsed=new Date(value+'T00:00:00.000Z');if(!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==value)throw new Error('Некорректная дата движения.');return value;
}
export function cashLine(value:unknown,max:number,required:boolean):string{
 if(typeof value!=='string'||/[\u0000-\u001f]/u.test(value)||value.length>max)throw invalid();
 const text=value.trim().replace(/\s+/gu,' ');if(required&&!text)throw invalid();return text;
}
export function cashMethod(value:unknown):CashMethod{if(typeof value!=='string'||!Object.hasOwn(CASH_METHODS,value))throw invalid();return value as CashMethod;}
export const cashAccountKey=(value:string)=>value.toLocaleLowerCase('ru-RU');
export function cashAccountName(value:unknown):string{
 const label=cashLine(value,100,true);return cashAccountKey(label)===cashAccountKey(DEFAULT_CASH_ACCOUNT)?DEFAULT_CASH_ACCOUNT:label;
}
// Missing fields are unknown, never inferred from the order creation date,
// payment method or the default manual cash account.
export type PaymentMetadata={readonly date?:string;readonly method?:CashMethod;readonly source?:string;readonly account?:string};
export function normalizePaymentMetadata(value:unknown):PaymentMetadata{
 if(typeof value!=='object'||value===null||Array.isArray(value)||!Object.keys(value).length||Object.keys(value).some(key=>!['date','method','source','account'].includes(key)))throw new Error('Некорректные реквизиты оплаты.');
 const raw=value as Record<string,unknown>;
 return {...(Object.hasOwn(raw,'date')?{date:cashDate(raw.date)}:{}),...(Object.hasOwn(raw,'method')?{method:cashMethod(raw.method)}:{}),...(Object.hasOwn(raw,'source')?{source:cashLine(raw.source,200,true)}:{}),...(Object.hasOwn(raw,'account')?{account:cashAccountName(raw.account)}:{})};
}
