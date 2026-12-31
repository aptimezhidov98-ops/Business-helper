import {CASH_METHODS,cashDate,cashAccountName,cashAccountKey,cashMethod,type CashMethod} from '../../../packages/domain/src/payment-reference.ts';
import {positiveInteger,formatMoney} from '../../../packages/domain/src/money.ts';
import type {CashMovement,CashAction} from '../../../packages/domain/src/cash.ts';
import type {Order} from '../../../packages/domain/src/orders.ts';
import type {FinanceReport} from './finance-view.ts';

export const CASH_REPORT_FLAVOR='recorded-cash-v2' as const;
export type CashPeriod={readonly from:string|null;readonly to:string|null};
const labels={order_received:'Оплата заказа',order_refunded:'Возврат по заказу',income:'Доход вне заказа',expense:'Расход вне заказа',transfer:'Перевод между счетами',reverse_income:'Сторнирование дохода',reverse_expense:'Сторнирование расхода',reverse_transfer:'Сторнирование перевода'} as const;
type FlowKind=keyof typeof labels;
type OriginalKind='income'|'expense'|'transfer';
export type FinanceCashRow={readonly opId:string;readonly orderId:string|null;readonly date:string|null;readonly kind:FlowKind;readonly amount:number;readonly account:string|null;readonly toAccount:string|null;readonly method:CashMethod|null;readonly reverses:{readonly opId:string;readonly date:string}|null};
export type FinanceCashTotals={readonly count:number;readonly orderReceived:number;readonly orderRefunded:number;readonly manualIncome:number;readonly manualExpense:number;readonly corrections:number;readonly transfers:number;readonly transferCorrections:number;readonly net:number;readonly accounts:readonly {readonly account:string|null;readonly net:number}[]};
export type FinanceCashReport={readonly period:CashPeriod;readonly rows:readonly FinanceCashRow[];readonly dated:FinanceCashTotals;readonly undated:FinanceCashTotals};
const invalid=()=>new Error('Денежный отчёт не подтверждён.');
const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const id=(value:unknown):value is string=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(value);
export function normalizeCashPeriod(raw:unknown):CashPeriod{
 if(!exact(raw,['from','to']))throw new Error('Проверьте границы периода.');
 const from=raw.from===null?null:cashDate(raw.from),to=raw.to===null?null:cashDate(raw.to);
 if(from!==null&&to!==null&&from>to)throw new Error('Начало периода не может быть позже конца.');
 return {from,to};
}
const inPeriod=(date:string,period:CashPeriod)=>(period.from===null||date>=period.from)&&(period.to===null||date<=period.to);
const isOrder=(kind:FlowKind)=>kind==='order_received'||kind==='order_refunded';
const reversed=(kind:FlowKind)=>kind==='reverse_income'||kind==='reverse_expense'||kind==='reverse_transfer';
const isTransfer=(kind:FlowKind)=>kind==='transfer'||kind==='reverse_transfer';
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
const key=(r:FinanceCashRow)=>(isOrder(r.kind)?'order:':'manual:')+r.opId;
const compare=(a:FinanceCashRow,b:FinanceCashRow)=>cmp(a.date??'~',b.date??'~')||cmp(key(a),key(b));
function validatedRow(raw:unknown):FinanceCashRow{
 if(!exact(raw,['opId','orderId','date','kind','amount','account','toAccount','method','reverses'])||!id(raw.opId)||typeof raw.kind!=='string'||!Object.hasOwn(labels,raw.kind))throw invalid();
 const kind=raw.kind as FlowKind,date=raw.date===null?null:cashDate(raw.date),amount=positiveInteger(raw.amount as number,'Сумма'),account=raw.account===null?null:cashAccountName(raw.account),toAccount=raw.toAccount===null?null:cashAccountName(raw.toAccount),method=raw.method===null?null:cashMethod(raw.method);
 if(account!==raw.account||toAccount!==raw.toAccount||isOrder(kind)&&!id(raw.orderId)||!isOrder(kind)&&(raw.orderId!==null||date===null||account===null||method===null)||isTransfer(kind)&&(toAccount===null||cashAccountKey(account!)===cashAccountKey(toAccount))||!isTransfer(kind)&&toAccount!==null)throw invalid();
 let reverses:FinanceCashRow['reverses']=null;
 if(reversed(kind)){
  if(!exact(raw.reverses,['opId','date'])||!id(raw.reverses.opId)||raw.reverses.opId===raw.opId)throw invalid();
  reverses={opId:raw.reverses.opId,date:cashDate(raw.reverses.date)};
 }else if(raw.reverses!==null)throw invalid();
 return {opId:raw.opId,orderId:raw.orderId as string|null,date,kind,amount,account,toAccount,method,reverses};
}
const max=BigInt(Number.MAX_SAFE_INTEGER);
function signed(value:bigint):number{if(value< -max||value>max)throw new Error('Итог денежных движений превышает допустимый предел.');return Number(value);}
export function cashFlowNet(r:FinanceCashRow):number{
 switch(r.kind){
  case 'order_received':case 'income':case 'reverse_expense':return r.amount;
  case 'order_refunded':case 'expense':case 'reverse_income':return -r.amount;
  default:return 0;
 }
}
function totals(rows:readonly FinanceCashRow[]):FinanceCashTotals{
 let orderReceived=0n,orderRefunded=0n,manualIncome=0n,manualExpense=0n,corrections=0n,transfers=0,transferCorrections=0,net=0n;
 const accounts=new Map<string|null,{account:string|null;net:bigint}>();
 function add(account:string|null,amount:bigint){
  const k=account===null?null:cashAccountKey(account),old=accounts.get(k);
  if(old){old.net+=amount;if(account!==null&&old.account!==null&&cmp(account,old.account)<0)old.account=account;}
  else accounts.set(k,{account,net:amount});
 }
 for(const r of rows){
  const amount=BigInt(r.amount),effect=BigInt(cashFlowNet(r));net+=effect;
  switch(r.kind){case 'order_received':orderReceived+=amount;break;case 'order_refunded':orderRefunded+=amount;break;case 'income':manualIncome+=amount;break;case 'expense':manualExpense+=amount;break;case 'reverse_income':case 'reverse_expense':corrections+=effect;break;case 'transfer':transfers++;break;case 'reverse_transfer':transferCorrections++;break;}
  if(isTransfer(r.kind)){const sent=r.kind==='transfer'?amount:-amount;add(r.account,-sent);add(r.toAccount,sent);}else add(r.account,effect);
 }
 return {count:rows.length,orderReceived:signed(orderReceived),orderRefunded:signed(orderRefunded),manualIncome:signed(manualIncome),manualExpense:signed(manualExpense),corrections:signed(corrections),transfers,transferCorrections,net:signed(net),accounts:[...accounts.entries()].sort(([a],[b])=>cmp(a??'~',b??'~')).map(([,row])=>({account:row.account,net:signed(row.net)}))};
}
/** A retained projection proves its structure, arithmetic and consistency with
 * the visible all-time order totals, not authenticity of an arbitrary date. */
export function financeCashFromRows(report:FinanceReport,rawPeriod:unknown,rawRows:unknown,maxRows:number):FinanceCashReport{
 const period=normalizeCashPeriod(rawPeriod);
 if(!Array.isArray(rawRows)||rawRows.length>maxRows||Object.keys(rawRows).length!==rawRows.length)throw invalid();
 const rows=rawRows.map(validatedRow),byKey=new Map<string,FinanceCashRow>(),targets=new Set<string>(),orders=new Map(report.rows.map(r=>[r.id,{row:r,received:0n,refunded:0n}]));
 for(const [i,row] of rows.entries()){
  const k=key(row);if(byKey.has(k)||i>0&&compare(rows[i-1],row)>=0||row.date!==null&&!inPeriod(row.date,period))throw invalid();
  byKey.set(k,row);
  if(isOrder(row.kind)){
   const order=orders.get(row.orderId!);if(!order)throw invalid();
   if(row.kind==='order_received')order.received+=BigInt(row.amount);else order.refunded+=BigInt(row.amount);
  }
 }
 for(const row of rows)if(row.reverses){
  const targetKey='manual:'+row.reverses.opId,target=byKey.get(targetKey);
  if(targets.has(targetKey)||target===undefined&&inPeriod(row.reverses.date,period))throw invalid();
  targets.add(targetKey);
  if(target&&(row.kind!=='reverse_'+target.kind||target.date!==row.reverses.date||target.amount!==row.amount||target.account!==row.account||target.toAccount!==row.toAccount||target.method!==row.method))throw invalid();
 }
 const all=period.from===null&&period.to===null;
 for(const {row,received,refunded} of orders.values()){
  const wantedReceived=BigInt(row.summary.received),wantedRefunded=BigInt(row.summary.refunded);
  if(received>wantedReceived||refunded>wantedRefunded||all&&(received!==wantedReceived||refunded!==wantedRefunded))throw invalid();
 }
 return {period,rows,dated:totals(rows.filter(r=>r.date!==null)),undated:totals(rows.filter(r=>r.date===null))};
}
type Original=Exclude<CashAction,{kind:'reverse'}>;
function manualRow(movement:CashMovement,a:Original,kind:OriginalKind|FlowKind,reverses:FinanceCashRow['reverses']):FinanceCashRow{
 return {opId:movement.id,orderId:null,date:movement.action.date,kind,amount:a.amount,account:a.kind==='transfer'?a.fromAccount:a.account,toAccount:a.kind==='transfer'?a.toAccount:null,method:a.method,reverses};
}
export function projectFinanceCash(report:FinanceReport,orders:readonly Order[],manual:readonly CashMovement[],rawPeriod:unknown,maxRows:number):FinanceCashReport{
 const period=normalizeCashPeriod(rawPeriod),rows:FinanceCashRow[]=[],prior=new Map<string,CashMovement>();
 const include=(date:string|null)=>date===null||inPeriod(date,period);
 for(const order of orders){
  if(order.businessId!==report.businessId)throw invalid();
  if(!order.confirmed)continue;
  for(const p of order.payments)if(include(p.payment?.date??null))rows.push({opId:p.operationId,orderId:order.id,date:p.payment?.date??null,kind:p.kind==='received'?'order_received':'order_refunded',amount:p.amount,account:p.payment?.account??null,toAccount:null,method:p.payment?.method??null,reverses:null});
 }
 for(const movement of manual){
  if(movement.businessId!==report.businessId)throw invalid();
  const a=movement.action;
  if(include(a.date)){
   if(a.kind==='reverse'){
    const original=prior.get(a.targetId);if(!original||original.action.kind==='reverse')throw invalid();
    rows.push(manualRow(movement,original.action,('reverse_'+original.action.kind) as FlowKind,{opId:original.id,date:original.action.date}));
   }else rows.push(manualRow(movement,a,a.kind,null));
  }
  prior.set(movement.id,movement);
 }
 return financeCashFromRows(report,period,rows.sort(compare),maxRows);
}

export const CASH_REPORT_SCOPE='Денежные движения по подтверждённым заказам и отдельно записанные доходы, расходы и переводы. Каждая запись учитывается один раз.';
export const CASH_REPORT_LIMITS='Это изменение по записанным операциям, не остаток счёта, налоговый отчёт или чистая прибыль. Сторнирования отражаются по своей фактической дате; переводы не изменяют общий итог. Без даты показывается отдельно и не относится к выбранному периоду. Сведения об источниках и личные примечания не включены.';
export const CASH_ORDERS_SCOPE='Обязательства, выполнение и расчётная маржа по заказам — за всё время; не являются итогами выбранного денежного периода.';
export const cashPeriodText=(p:CashPeriod)=>'Период с известной датой: '+(p.from??'без нижней границы')+' — '+(p.to??'без верхней границы')+' (границы включены).';
export function cashAccountCaption(a:string|null){return a===null?'Без привязки к счёту':'Счёт: '+a;}
export const CASH_FLOW_HEADERS=['Дата','Вид операции','ID операции','ID заказа','Счёт','Счёт назначения','Способ / исходный способ','ID исходной записи','Дата исходной записи','Сумма, ₽','Общее изменение, ₽'] as const;
export type CashTableCell=string|{readonly money:number}|{readonly count:number}|{readonly literal:string};
const money=(n:number):CashTableCell=>({money:n});
const count=(n:number):CashTableCell=>({count:n});
const literal=(s:string):CashTableCell=>({literal:s});
export function cashDetailCells(r:FinanceCashRow):CashTableCell[]{
 const from=r.kind==='reverse_transfer'?r.toAccount:r.account,to=r.kind==='reverse_transfer'?r.account:r.toAccount;
 return [r.date??'Дата не указана',labels[r.kind],literal(r.opId),r.orderId===null?'':literal(r.orderId),cashAccountCaption(from),to===null?'':cashAccountCaption(to),r.method===null?'Способ не указан':CASH_METHODS[r.method],r.reverses?literal(r.reverses.opId):'',r.reverses?.date??'',money(r.amount),money(cashFlowNet(r))];
}
export function cashMetricCells(t:FinanceCashTotals):CashTableCell[][]{
 return [['Записей',count(t.count)],['Оплаты заказов',money(t.orderReceived)],['Возвраты по заказам',money(t.orderRefunded)],['Доходы вне заказов',money(t.manualIncome)],['Расходы вне заказов',money(t.manualExpense)],['Сторнирования доходов и расходов (изменение)',money(t.corrections)],['Переводы',count(t.transfers)],['Сторнирования переводов',count(t.transferCorrections)],['Итог изменения денежных средств',money(t.net)]];
}
function summaryCells(title:string,t:FinanceCashTotals):CashTableCell[][]{return [[title],...cashMetricCells(t),['Изменение по счёту, не остаток','Сумма, ₽'],...t.accounts.map(a=>[cashAccountCaption(a.account),money(a.net)])];}
export function cashSummaryCells(cash:FinanceCashReport):CashTableCell[][]{
 return [[cashPeriodText(cash.period)],...summaryCells('С известной датой — выбранный период',cash.dated),[],...summaryCells('Без даты — отдельно, вне периода',cash.undated),[]];
}
export function cashCellText(cell:CashTableCell):string{return typeof cell==='string'?cell:'money'in cell?formatMoney(cell.money).replace('−','-'):'count'in cell?String(cell.count):cell.literal;}
