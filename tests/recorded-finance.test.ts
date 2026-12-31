import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore,validateBackup,type LocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace} from '../packages/domain/src/workspace.ts';
import type {OrderAction} from '../packages/domain/src/orders.ts';
import type {CashAction} from '../packages/domain/src/cash.ts';
import {documentFromObservation,readFinanceDocument,readFinanceCashObservation,financeDocumentCurrent,exportFinanceDocumentCsv,buildFinanceDocument} from '../apps/web/src/finance-document.ts';
import {exportFinanceDocumentPdf} from '../apps/web/src/finance-pdf.ts';
import {exportFinanceXlsx,openDirectoryXlsx} from '../apps/web/src/directory-xlsx.ts';
import {readPdfText} from './pdf-text.ts';
const businessId='biz',period={from:'2027-01-02',to:'2027-01-03'} as const,all={from:null,to:null};
const money=(kind:'income'|'expense',date:string,amount:number):CashAction=>({kind,date,amount,account:'Касса',method:'cash',category:'PRIVATE CATEGORY',note:'PRIVATE CASH NOTE',source:'PRIVATE CASH SOURCE'});
async function add(s:LocalStore,opId:string,action:CashAction){const j=await s.readLocalCashJournal();return s.applyLocalCashMovement({businessId,opId,expectedRevision:j.revision,generation:j.generation,action});}
async function fixture(){
 const factory=new IDBFactory(),s=await openLocalStore(factory,'recorded-finance'),peer=await openLocalStore(factory,'recorded-finance');await s.updateState(w=>createWorkspace(w,businessId,'QA','universal'));
 let order=await s.createLocalOrder({businessId,id:'0007',title:'QA Заказ',notes:'PRIVATE ORDER NOTE',lines:[{id:'one',label:'Работа',unit:'service',quantityMilli:10000,unitPrice:10000,unitCost:12000}]},'create');
 for(const [opId,action] of [['confirm',{type:'confirm'}],['legacy',{type:'receive',amount:10000}],['paid',{type:'receive',amount:40000,payment:{date:'2027-01-02',method:'card',source:'PRIVATE PAYMENT SOURCE',account:'банк'}}],['fulfill',{type:'fulfill_line',lineId:'one',quantityMilli:4000}],['cancel',{type:'cancel_all'}],['refund',{type:'refund',amount:10000,payment:{date:'2027-01-03',account:'Банк'}}]] as readonly [string,OrderAction][])order=await s.applyLocalOrder({businessId,orderId:order.id,expectedRevision:order.revision,opId,action});
 await add(s,'income',money('income','2027-01-01',100000));await add(s,'expense',money('expense','2027-01-01',30000));
 await add(s,'transfer',{kind:'transfer',date:'2027-01-02',amount:20000,fromAccount:'Касса',toAccount:'Банк',method:'bank_transfer',note:'PRIVATE TRANSFER'});
 await add(s,'reverse-expense',{kind:'reverse',targetId:'expense',date:'2027-01-03',note:'PRIVATE CORRECTION'});
 await add(s,'reverse-transfer',{kind:'reverse',targetId:'transfer',date:'2027-01-04',note:'PRIVATE CORRECTION'});
 return {s,peer,factory};
}
test('real recorded finance snapshot has one inclusive dated period, undated separate, linked corrections on actual date, exact account effects',async()=>{
 const {s,peer}=await fixture();try{
  assert.equal(typeof s.readLocalFinanceCashObservation,'function','Expected atomic combined observation');
  const before=await s.exportBackup(7);
  const observed=await s.readLocalFinanceCashObservation(period);assert.equal(observed.reportFlavor,'recorded-cash-v2');assert.deepEqual(observed.cash.period,period);
  const {dated,undated,rows}=observed.cash;
  assert.deepEqual([dated.orderReceived,dated.orderRefunded,dated.manualIncome,dated.manualExpense,dated.corrections,dated.transfers,dated.transferCorrections,dated.net],[40000,10000,0,0,30000,1,0,60000]);
  assert.deepEqual(dated.accounts.map(a=>[a.account?.toLocaleLowerCase('ru-RU'),a.net]).sort(),[['банк',50000],['касса',10000]]);assert.deepEqual(undated.accounts,[{account:null,net:10000}]);assert.equal(undated.net,10000);
  assert.deepEqual(rows.map(r=>r.opId),['transfer','paid','reverse-expense','refund','legacy']); // canonical date then source and operation
  const corrected=rows.find(r=>r.opId==='reverse-expense')!;assert.deepEqual(corrected.reverses,{opId:'expense',date:'2027-01-01'});assert.equal(corrected.amount,30000);assert.ok(!rows.some(r=>r.opId==='expense'));
  assert.equal(observed.report.netReceived,40000);assert.equal(observed.report.margin.value,-8000);
  const total=await s.readLocalFinanceCashObservation(all);assert.deepEqual([total.cash.dated.net,total.cash.undated.net,total.cash.dated.transfers,total.cash.dated.transferCorrections],[130000,10000,1,1]);
  assert.equal(total.cash.rows.length,8);assert.ok(total.cash.rows.some(r=>r.opId==='reverse-transfer'));assert.deepEqual(total.cash.dated.accounts.map(a=>[a.account?.toLocaleLowerCase('ru-RU'),a.net]).sort(),[['банк',30000],['касса',100000]]);
  const zero=await s.readLocalFinanceCashObservation({from:'2027-02-01',to:'2027-02-01'});assert.equal(zero.cash.dated.net,0);assert.equal(zero.cash.undated.net,10000);assert.equal(zero.cash.rows.length,1);
  for(const invalid of [{from:'2027-02-30',to:null},{from:'2027-01-04',to:'2027-01-01'},{from:null,to:null,extra:1}])await assert.rejects(s.readLocalFinanceCashObservation(invalid));
  assert.deepEqual(await s.exportBackup(7),before);
 }finally{s.close();peer.close();}
});

test('same frozen recorded finance projection returns real PDF XLSX CSV, saves explicit new variant and preserves previous v1 history and exact retry',async()=>{
 const {s,peer}=await fixture();try{
  const v1=await readFinanceDocument(s,businessId,'QA');const old=await s.saveLocalPlanningDocument({kind:'finance',document:v1},'','old-finance');const oldView=await s.readLocalSavedDocument(old.id);
  const doc=documentFromObservation(await s.readLocalFinanceCashObservation(period)),before=await s.exportBackup(7);assert.equal(doc.reportFlavor,'recorded-cash-v2');
  const csv=exportFinanceDocumentCsv(doc);assert.match(csv,/2027-01-02/);assert.match(csv,/reverse-expense/);assert.match(csv,/600,00/);assert.doesNotMatch(csv,/PRIVATE /);
  const xlsx=await openDirectoryXlsx(exportFinanceXlsx(doc));assert.deepEqual(xlsx.visibleSheets,['Итоги','Заказы','Движения']);const movements=xlsx.readSheet('Движения');assert.equal(movements.issues.length,0);assert.doesNotMatch(xlsx.visibleSheets.flatMap(name=>xlsx.readSheet(name).rows.flat()).join(' '),/PRIVATE /);assert.ok(movements.rows.some(r=>r.includes('reverse-expense')&&r.includes('2027-01-01')&&r.at(-1)==='300'));assert.ok(movements.rows.some(r=>r.includes('0007')));
  const font=new Uint8Array(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));const pdf=readPdfText(exportFinanceDocumentPdf(doc,font)).text;assert.match(pdf,/600,00 ₽/);assert.match(pdf,/reverse-expense/);assert.doesNotMatch(pdf,/PRIVATE /);assert.doesNotMatch(doc.text,/PRIVATE /);assert.deepEqual(await s.exportBackup(7),before);
  const saved=await s.saveLocalPlanningDocument({kind:'finance',document:doc},'QA версия','recorded-v2');assert.equal(saved.version,2);assert.equal(saved.kind,'finance');if(saved.kind==='finance'){assert.equal(saved.payload.reportFlavor,'recorded-cash-v2');assert.equal(saved.payload.cashRows?.length,5);}const frozen=await s.readLocalSavedDocument(saved.id);assert.ok(frozen);assert.match(frozen.document.text,/Исторический|Историческ/);
  const backup=await s.exportBackup(7);assert.deepEqual(validateBackup(backup),backup);assert.deepEqual(await s.readLocalSavedDocument(old.id),oldView);assert.deepEqual(backup.savedDocuments?.find(r=>r.id===old.id),old);
  await add(peer,'later',money('income','2027-01-02',500));assert.equal(financeDocumentCurrent(doc,documentFromObservation(await s.readLocalFinanceCashObservation(period))),false);
  await assert.rejects(s.saveLocalPlanningDocument({kind:'finance',document:doc},'obsolete','new-stale'),/изменил/i);
  assert.deepEqual(await s.saveLocalPlanningDocument({kind:'finance',document:doc},'QA версия','recorded-v2'),saved);assert.deepEqual(await s.readLocalSavedDocument(saved.id),frozen);assert.ok('report'in frozen.document);const historical=frozen.document;assert.match(exportFinanceDocumentCsv(historical),/600,00/);assert.match(readPdfText(exportFinanceDocumentPdf(historical,font)).text,/600,00 ₽/);const archivedSheet=await openDirectoryXlsx(exportFinanceXlsx(historical));assert.ok(archivedSheet.readSheet('Итоги').rows.some(r=>r.includes('Сохранённая версия')));
  const after=await s.exportBackup(7),other=await openLocalStore(new IDBFactory(),'recorded-restore');try{await other.restoreBackup(after,await other.previewBackup(after));assert.deepEqual(await other.readLocalSavedDocument(saved.id),frozen);assert.deepEqual(await other.readLocalSavedDocument(old.id),oldView);}finally{other.close();}
  // Exact same old payloads; a malformed frozen projection is not a valid new report.
  for(const mutate of [(r:any)=>r.cashRows.push(r.cashRows[0]),(r:any)=>r.cashRows.find((r:any)=>r.opId==='refund').amount=10001,(r:any)=>r.cashRows.find((r:any)=>r.opId==='reverse-expense').reverses.date='2027-01-02',(r:any)=>r.cashRows.find((r:any)=>r.opId==='legacy').date='2027-02-01']){
   const forged=structuredClone(after);mutate((forged.savedDocuments?.find(r=>r.id===saved.id) as any).payload);assert.throws(()=>validateBackup(forged));await assert.rejects(s.previewBackup(forged));
  }
  assert.deepEqual(await s.exportBackup(7),after);
 }finally{s.close();peer.close();}
});


test('combined snapshot uses one actual readonly IDB transaction; the requested period cannot be replaced with another observation',async()=>{
 const {s,peer,factory}=await fixture();try{
  const raw=await new Promise<IDBDatabase>((ok,no)=>{const r=factory.open('recorded-finance');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
  const proto=Object.getPrototypeOf(raw) as IDBDatabase,transaction=proto.transaction,observed:{mode:IDBTransactionMode;stores:string[]}[]=[];
  proto.transaction=function(...args:Parameters<IDBDatabase['transaction']>){const tx=transaction.apply(this,args);observed.push({mode:tx.mode,stores:Array.from(tx.objectStoreNames)});return tx;};
  let direct;try{const input:{from:string|null;to:string|null}={...period},pending=s.readLocalFinanceCashObservation(input);input.to='2027-01-04';direct=await pending;}finally{proto.transaction=transaction;raw.close();}
  assert.deepEqual(direct.cash.period,period);assert.equal(observed.length,1);assert.equal(observed[0].mode,'readonly');for(const store of ['workspace_state','orders','order_operations','cash_movements'])assert.ok(observed[0].stores.includes(store));
  await assert.rejects(readFinanceCashObservation({...s,readLocalFinanceCashObservation:()=>s.readLocalFinanceCashObservation(all)},businessId,'QA',period),/период/i);
 }finally{s.close();peer.close();}
});


test('signed consolidated overflow rejects explicitly while individual order and manual journals remain valid',async()=>{
 const s=await openLocalStore(new IDBFactory(),'recorded-overflow');try{
  await s.updateState(w=>createWorkspace(w,businessId,'QA','universal'));let o=await s.createLocalOrder({businessId,id:'max',lines:[{id:'one',label:'QA',unit:'piece',quantityMilli:1000,unitPrice:100,unitCost:0}]},'create');
  for(const [opId,action] of [['confirm',{type:'confirm'}],['same-op',{type:'receive',amount:100,payment:{date:'2027-01-02',account:'Касса'}}]] as readonly [string,OrderAction][])o=await s.applyLocalOrder({businessId,orderId:o.id,expectedRevision:o.revision,opId,action});
  await add(s,'same-op',money('income','2027-01-02',100));
  const distinct=await s.readLocalFinanceCashObservation(all);assert.equal(distinct.cash.rows.filter(r=>r.opId==='same-op').length,2);assert.equal(distinct.cash.dated.net,200);
  await add(s,'max',money('income','2027-01-02',Number.MAX_SAFE_INTEGER-100));const before=await s.exportBackup(3);
  assert.equal((await s.readLocalCashJournal()).totals.net,Number.MAX_SAFE_INTEGER);assert.equal((await readFinanceDocument(s,businessId,'QA')).report.netReceived,100);
  await assert.rejects(s.readLocalFinanceCashObservation(all),/предел/i);assert.deepEqual(await s.exportBackup(3),before);
 }finally{s.close();}
});

test('cash report never silently clips detailed document above established 1000-row limit; totals retained and narrower period works',async()=>{
 const {validateCashJournal}=await import('../packages/domain/src/cash.ts'),{financeReport}=await import('../apps/web/src/finance-view.ts'),{projectFinanceCash}=await import('../apps/web/src/finance-cash.ts');
 const journal=validateCashJournal(Array.from({length:1001},(_,i)=>({formatVersion:1,businessId,id:'r'+i,revision:i+1,sourceGeneration:0,action:money('income',i===1000?'2027-01-03':'2027-01-02',1)})),businessId,20000),report=financeReport(businessId,[]);
 const cash=projectFinanceCash(report,[],journal,all,40000);assert.equal(cash.rows.length,1001);assert.equal(cash.dated.net,1001);
 assert.throws(()=>buildFinanceDocument(report,'QA',0,undefined,undefined,cash),/1000 записей.*Сузьте период/);
 const smaller=projectFinanceCash(report,[],journal,{from:'2027-01-03',to:'2027-01-03'},40000);assert.equal(smaller.rows.length,1);const doc=buildFinanceDocument(report,'QA',0,undefined,undefined,smaller);assert.match(doc.text,/0,01 ₽/);
});
