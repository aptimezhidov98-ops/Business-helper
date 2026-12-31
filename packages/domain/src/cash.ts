import {nonNegativeInteger,positiveInteger} from './money.ts';

// These are local, explicitly recorded movements outside orders. They
// are not a bank balance, a profit calculation or a copy of order payments.
export const CASH_METHODS={cash:'Наличные',card:'Карта',bank_transfer:'Безналичный перевод',other:'Другое'} as const;
export type CashMethod=keyof typeof CASH_METHODS;
type CashBase={readonly date:string;readonly note:string};
export type CashAction=CashBase&(
 {readonly kind:'income'|'expense';readonly amount:number;readonly account:string;readonly method:CashMethod;readonly category:string;readonly source:string}
 |{readonly kind:'transfer';readonly amount:number;readonly fromAccount:string;readonly toAccount:string;readonly method:CashMethod}
 |{readonly kind:'reverse';readonly targetId:string}
);
export type CashCommand={readonly businessId:string;readonly opId:string;readonly generation:number;readonly expectedRevision:number;readonly action:CashAction};
export type CashMovement={readonly formatVersion:1;readonly businessId:string;readonly id:string;readonly revision:number;readonly sourceGeneration:number;readonly action:CashAction};
export type CashTotals={readonly income:number;readonly expense:number;readonly net:number;readonly transfers:number;readonly accounts:readonly {readonly name:string;readonly net:number}[];readonly reversedIds:readonly string[]};
export type CashJournal={readonly businessId:string;readonly generation:number;readonly revision:number;readonly rows:readonly CashMovement[];readonly totals:CashTotals};
const DEFAULT_ACCOUNT='Касса';
const invalid=()=>new Error('Некорректная запись денежных движений.');
const tooLarge=()=>new Error('Итог денежных движений превышает допустимый предел.');
export class CashConflictError extends Error{constructor(){super('Журнал или рабочее пространство изменились. Проверьте актуальные записи.');this.name='CashConflictError';}}
const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
function id(value:unknown):string{if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(value))throw invalid();return value;}
function date(value:unknown):string{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||value.startsWith('0000'))throw new Error('Укажите фактическую дату движения.');
 const parsed=new Date(value+'T00:00:00.000Z');if(!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==value)throw new Error('Некорректная дата движения.');return value;
}
function line(value:unknown,max:number,required:boolean):string{
 if(typeof value!=='string'||/[\u0000-\u001f]/u.test(value)||value.length>max)throw invalid();
 const text=value.trim().replace(/\s+/gu,' ');if(required&&!text)throw invalid();return text;
}
function note(value:unknown):string{
 if(typeof value!=='string'||value.length>2000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value))throw invalid();return value.replace(/\r\n?/g,'\n').trim();
}
function method(value:unknown):CashMethod{if(typeof value!=='string'||!Object.hasOwn(CASH_METHODS,value))throw invalid();return value as CashMethod;}
const accountKey=(s:string)=>s.toLocaleLowerCase('ru-RU');
function account(value:unknown,aliases:Map<string,string>):string{
 const label=line(value,100,true),key=accountKey(label),existing=aliases.get(key);if(existing)return existing;aliases.set(key,label);return label;
}
function aliasMap(rows:readonly CashMovement[]):Map<string,string>{
 const aliases=new Map([[accountKey(DEFAULT_ACCOUNT),DEFAULT_ACCOUNT]]);
 for(const {action:a} of rows){if(a.kind==='transfer'){account(a.fromAccount,aliases);account(a.toAccount,aliases);}else if(a.kind!=='reverse')account(a.account,aliases);}
 return aliases;
}
function normalizeAction(input:unknown,aliases:Map<string,string>):CashAction{
 if(exact(input,['kind','date','note','amount','account','method','category','source'])&&(input.kind==='income'||input.kind==='expense'))return {kind:input.kind,date:date(input.date),note:note(input.note),amount:positiveInteger(input.amount as number,'Сумма'),account:account(input.account,aliases),method:method(input.method),category:line(input.category,100,true),source:line(input.source,200,false)};
 if(exact(input,['kind','date','note','amount','fromAccount','toAccount','method'])&&input.kind==='transfer'){
  const fromAccount=account(input.fromAccount,aliases),toAccount=account(input.toAccount,aliases);if(fromAccount===toAccount)throw new Error('Для перевода выберите разные счета.');
  return {kind:'transfer',date:date(input.date),note:note(input.note),amount:positiveInteger(input.amount as number,'Сумма'),fromAccount,toAccount,method:method(input.method)};
 }
 if(exact(input,['kind','date','note','targetId'])&&input.kind==='reverse')return {kind:'reverse',date:date(input.date),note:note(input.note),targetId:id(input.targetId)};
 throw invalid();
}
function sameAction(a:unknown,b:CashAction):boolean{return exact(a,Object.keys(b))&&Object.entries(b).every(([key,v])=>a[key]===v);}
function sameRow(a:CashMovement|undefined,b:CashMovement):boolean{return !!a&&a.formatVersion===b.formatVersion&&a.businessId===b.businessId&&a.id===b.id&&a.revision===b.revision&&a.sourceGeneration===b.sourceGeneration&&sameAction(a.action,b.action);}
const max=BigInt(Number.MAX_SAFE_INTEGER);
function signed(value:bigint):number{if(value>max||value< -max)throw tooLarge();return Number(value);}
type OriginalAction=Exclude<CashAction,{kind:'reverse'}>;
export function cashTotals(rows:readonly CashMovement[]):CashTotals{
 const reversed=new Set<string>(),prior=new Map<string,CashMovement>(),accounts=new Map<string,bigint>([...aliasMap(rows).values()].map(name=>[name,0n]));
 let income=0n,expense=0n,transfers=0;
 function add(name:string,amount:bigint){const next=(accounts.get(name)??0n)+amount;signed(next);accounts.set(name,next);}
 function apply(a:OriginalAction,direction:1n|-1n){
  const amount=BigInt(a.amount)*direction;
  if(a.kind==='transfer'){transfers+=Number(direction);add(a.fromAccount,-amount);add(a.toAccount,amount);}
  else if(a.kind==='income'){income+=amount;add(a.account,amount);}
  else{expense+=amount;add(a.account,-amount);}
  // Every recorded revision was itself subject to the same arithmetic
  // bound: a later reversal cannot make an impossible prefix valid.
  if(income<0n||expense<0n||transfers<0)throw invalid();signed(income);signed(expense);
 }
 for(const row of rows){
  const a=row.action,inverse=verifyReversal(a,prior,reversed);
  if(inverse)apply(inverse,-1n);else if(a.kind!=='reverse')apply(a,1n);
  prior.set(row.id,row);
 }
 return {income:signed(income),expense:signed(expense),net:signed(income-expense),transfers,accounts:[...accounts].map(([name,value])=>({name,net:signed(value)})),reversedIds:[...reversed]};
}
function verifyReversal(action:CashAction,prior:ReadonlyMap<string,CashMovement>,reversed:Set<string>):OriginalAction|null{
 if(action.kind!=='reverse')return null;
 const target=prior.get(action.targetId);if(!target||target.action.kind==='reverse'||reversed.has(action.targetId))throw new Error('Эту запись нельзя сторнировать повторно или до её создания.');
 reversed.add(action.targetId);return target.action;
}
/** Validate chronological recording order and exact immutable canonical
 * rows, independently of editable actual dates. No balance is persisted. */
export function validateCashJournal(raw:unknown,businessId:string|null,maxRows:number):CashMovement[]{
 if(raw===undefined)return [];
 if(!businessId||!Array.isArray(raw)||!raw.length||raw.length>maxRows||Object.keys(raw).length!==raw.length)throw invalid();
 const ordered=raw.map(row=>{
  if(!exact(row,['formatVersion','businessId','id','revision','sourceGeneration','action'])||row.formatVersion!==1||row.businessId!==businessId)throw invalid();
  id(row.id);positiveInteger(row.revision as number);nonNegativeInteger(row.sourceGeneration as number);return row;
 }).sort((a,b)=>(a.revision as number)-(b.revision as number));
 const aliases=new Map([[accountKey(DEFAULT_ACCOUNT),DEFAULT_ACCOUNT]]),prior=new Map<string,CashMovement>(),result:CashMovement[]=[];
 for(const raw of ordered){
  const key=id(raw.id),action=normalizeAction(raw.action,aliases);if(prior.has(key)||raw.revision!==result.length+1||!sameAction(raw.action,action))throw invalid();
  const row:CashMovement={formatVersion:1,businessId,id:key,revision:raw.revision,sourceGeneration:raw.sourceGeneration as number,action};
  prior.set(key,row);result.push(row);
 }
 cashTotals(result);return result;
}
export function assertCashHistory(previous:readonly CashMovement[]|undefined,next:readonly CashMovement[]|undefined):void{
 if(previous?.some((row,i)=>!sameRow(next?.[i],row)))throw new Error('Копия не сохраняет историю денежных движений. Текущие записи оставлены без изменений.');
}
function candidate(rows:readonly CashMovement[],businessId:string|null,command:CashCommand):CashMovement{
 if(!exact(command,['businessId','opId','expectedRevision','generation','action'])||!businessId||command.businessId!==businessId)throw new CashConflictError();
 const expected=nonNegativeInteger(command.expectedRevision as number),sourceGeneration=nonNegativeInteger(command.generation as number);
 const revision=positiveInteger(expected+1);
 return {formatVersion:1,businessId,id:id(command.opId),revision,sourceGeneration,action:normalizeAction(command.action,aliasMap(rows))};
}
export function cashMovementReceipt(rows:readonly CashMovement[],businessId:string|null,command:CashCommand):'committed'|'absent'|'conflict'{
 const expected=candidate(rows,businessId,command),existing=rows.find(row=>row.id===expected.id);return !existing?'absent':sameRow(existing,expected)?'committed':'conflict';
}
export function planCashMovement(rows:readonly CashMovement[],businessId:string|null,generation:number,command:CashCommand,maxRows:number):{row:CashMovement;replayed:boolean}{
 const row=candidate(rows,businessId,command),existing=rows.find(item=>item.id===row.id);
 if(existing){if(!sameRow(existing,row))throw new Error('Идентификатор записи занят другим движением.');return {row:existing,replayed:true};}
 if(row.revision!==rows.length+1||row.sourceGeneration!==generation)throw new CashConflictError();
 if(rows.length>=maxRows)throw tooLarge();
 verifyReversal(row.action,new Map(rows.map(r=>[r.id,r])),new Set(rows.flatMap(r=>r.action.kind==='reverse'?[r.action.targetId]:[])));
 return {row,replayed:false};
}
