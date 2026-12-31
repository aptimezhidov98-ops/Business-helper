import {test} from 'node:test';
import assert from 'node:assert/strict';
import {purchaseFixture} from './purchase-fixture.ts';
import {readFinanceDocument} from '../apps/web/src/finance-document.ts';
import {readPurchaseDocument} from '../apps/web/src/purchase-document.ts';

test('financial report and purchase versions save explicitly, remain frozen after stock change, and retry once',async()=>{
 const f=await purchaseFixture();
 try{
  const finance=await readFinanceDocument(f.s,'biz','QA Закупка'),purchase=await readPurchaseDocument(f.s,'biz','QA Закупка');
  assert.equal(typeof f.s.saveLocalPlanningDocument,'function','Explicit planning version operation must exist');
  const before=await f.s.exportBackup(4);
  const a=await f.s.saveLocalPlanningDocument({kind:'finance',document:finance},'=QA','finance-old'),b=await f.s.saveLocalPlanningDocument({kind:'purchase',document:purchase},'QA','purchase-old');
  const after=await f.s.exportBackup(4);assert.deepEqual(after.savedDocuments,[a,b]);assert.deepEqual({...after,savedDocuments:undefined},{...before,savedDocuments:undefined});
  await f.intake();assert.deepEqual(await f.s.saveLocalPlanningDocument({kind:'purchase',document:purchase},'QA','purchase-old'),b);
  await assert.rejects(f.s.saveLocalPlanningDocument({kind:'purchase',document:purchase},'QA','new-stale'),/изменил|актуаль/i);
  const old=await f.s.readLocalSavedDocument('purchase-old');assert.ok(old);assert.match(old.document.text,/К закупке: 3 шт/);assert.match(old.document.text,/Сохранённая версия: 1/);
 }finally{f.s.close();f.peer.close();}
});

import {IDBFactory} from 'fake-indexeddb';
import {readFile} from 'node:fs/promises';
import {openLocalStore,validateBackup} from '../apps/web/src/local-store.ts';
import {calculateEstimate,type EstimateInput} from '../packages/domain/src/estimate.ts';
import {defaultDocumentTemplate,documentTemplateDraft,documentTemplate,documentLogo} from '../packages/domain/src/document-template.ts';
import {exportFinanceDocumentPdf} from '../apps/web/src/finance-pdf.ts';
import {exportPurchaseDocumentPdf} from '../apps/web/src/purchase-pdf.ts';
import {exportEstimatePdf} from '../apps/web/src/estimate-pdf.ts';
import {exportFinanceXlsx,exportPurchaseXlsx,exportEstimateXlsx,openDirectoryXlsx} from '../apps/web/src/directory-xlsx.ts';
import {exportFinanceDocumentCsv} from '../apps/web/src/finance-document.ts';
import {exportEstimateCsv,exportPurchaseCsv} from '../apps/web/src/planning-csv.ts';
import {readPdfText} from './pdf-text.ts';
const input:EstimateInput={businessId:'biz',id:'estimate',revision:0,name:'QA Смета',lines:[{id:'m',zone:'Кухня',label:'Плитка',unit:'m2',kind:'material',quantityMilli:2400,reserveBasisPoints:1000,packageQuantityMilli:1500,rate:{amount:150000,basisQuantityMilli:1500}},{id:'w',zone:'Кухня',label:'Работа',unit:'m2',kind:'labor',quantityMilli:2400,rate:{amount:70000,basisQuantityMilli:1000}}]};
const PNG='iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGOQs4n6/5+BAYxAxH8APuIHruq2P/cAAAAASUVORK5CYII=';
test('all three planning versions freeze exact branded facts and restore without re-reading current orders, stock or current estimate',async()=>{
 const f=await purchaseFixture();try{
  const base=defaultDocumentTemplate('biz'),draft={...documentTemplateDraft(base),logo:documentLogo('image/png',PNG),requisites:'ИНН старый'},template=documentTemplate((await f.s.saveLocalDocumentTemplate(base,draft)).state.workspace!);
  const estimate=await f.s.saveLocalEstimate(input,null,'calc-op'),estimateDoc={kind:'estimate' as const,document:{estimate,businessName:'QA Закупка',template}};
  const manual=async(id:string,unitPrice:number|null,unitCost:number|null,quantityMilli=1000)=>{
   let order=await f.s.createLocalOrder({businessId:'biz',id,title:id,notes:'PRIVATE NOTE',lines:[{id:'one',label:'Работа',unit:'service',quantityMilli,unitPrice,unitCost}]},'create-'+id);
   const apply=async(action:import('../packages/domain/src/orders.ts').OrderAction)=>{order=await f.s.applyLocalOrder({businessId:'biz',orderId:id,expectedRevision:order.revision,opId:id+'-'+order.revision,action});};
   await apply({type:'confirm'});if(id==='partial')await apply({type:'receive',amount:50000});
   await apply({type:'fulfill_line',lineId:'one',quantityMilli:id==='partial'?4000:1000});if(id==='partial')await apply({type:'cancel_all'});return order;
  };
  const partial=await manual('partial',10000,12000,10000);await manual('unknown',null,100);await manual('zero',0,0);
  const finance=await readFinanceDocument(f.s,'biz','QA Закупка'),purchase=await readPurchaseDocument(f.s,'biz','QA Закупка');
  const ef=await f.s.saveLocalPlanningDocument(estimateDoc,'=QA note','estimate-old');
  const [a,b]=await Promise.all([f.s.saveLocalPlanningDocument({kind:'finance',document:finance},'=QA note','finance-old'),f.peer.saveLocalPlanningDocument({kind:'finance',document:finance},'=QA note','finance-old')]);assert.deepEqual(a,b);
  const p=await f.s.saveLocalPlanningDocument({kind:'purchase',document:purchase},'=QA note','purchase-old');
  assert.equal(ef.kind,'estimate');assert.deepEqual(ef.payload,{businessName:'QA Закупка',title:'Смета — QA Смета — версия 0',operationId:'calc-op'});assert.doesNotMatch(JSON.stringify([ef,a,p]),/iVBORw|"branding"|"text":|"payments":|"lines":/);
  const prior=await f.s.exportBackup(4);assert.deepEqual(validateBackup(prior),prior);
  // A structurally valid new calculation uses same id/revision/opId but
  // a different quantity. The existing pinned reference must not change.
  const changed=calculateEstimate({...input,lines:input.lines.map(line=>line.id==='m'?{...line,quantityMilli:9999}:line)}),conflict={...prior,costingVersions:prior.costingVersions.map(v=>v.opId==='calc-op'?{opId:v.opId,snapshot:changed}:v)};
  assert.doesNotThrow(()=>validateBackup(conflict));await assert.rejects(f.s.previewBackup(conflict),/исходную версию/);assert.deepEqual(await f.s.exportBackup(4),prior);
  await f.intake();await f.peer.applyLocalOrder({businessId:'biz',orderId:'partial',expectedRevision:partial.revision,opId:'new-refund',action:{type:'refund',amount:10000}});const closed=(await f.peer.readLocalOrder('closed'))!;await f.peer.applyLocalOrder({businessId:'biz',orderId:'closed',expectedRevision:closed.revision,opId:'new-payment',action:{type:'receive',amount:20000}});
  const revised=await f.peer.saveLocalEstimate({...input,revision:1,name:'Новая смета'},estimate,'next-calc');assert.equal(revised.revision,1);
  await f.peer.saveLocalDocumentTemplate(template,{...draft,logo:null,requisites:'ИНН новый'});await f.peer.updateState(w=>({...w,workspace:{...w.workspace!,name:'Новое имя'}}));
  for(const [doc,id] of [[estimateDoc,'estimate-old'],[{kind:'finance',document:finance},'finance-old'],[{kind:'purchase',document:purchase},'purchase-old']] as const){
   assert.equal((await f.s.saveLocalPlanningDocument(doc,'=QA note',id)).version,1);await assert.rejects(f.s.saveLocalPlanningDocument(doc,'=QA note','stale-'+id),/изменил/i);
  }
  const other=await f.s.readLocalEstimateDocumentSnapshot(estimate.id,estimate.revision);
  const freshEstimate=await f.s.saveLocalPlanningDocument({kind:'estimate',document:{estimate:other.estimate!,businessName:other.businessName,template:other.documentTemplate}},'','estimate-new');assert.equal(freshEstimate.version,2);
  const latest=await f.s.exportBackup(4),font=new Uint8Array(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));
  const e=await f.s.readLocalSavedDocument('estimate-old'),frozen=await f.s.readLocalSavedDocument('finance-old'),pinned=await f.s.readLocalSavedDocument('purchase-old');
  assert.ok(e&&'estimate'in e.document&&frozen&&'report'in frozen.document&&pinned&&'purchaseTotal'in pinned.document);
  const ed=e.document,fd=frozen.document,pd=pinned.document;assert.deepEqual(ed.estimate,estimate);assert.deepEqual(fd.report,finance.report);assert.deepEqual(pd.rows,purchase.rows);
  const negative=fd.report.rows.find(r=>r.id==='partial')!.summary;assert.deepEqual([negative.recognizedRevenue,negative.recognizedProfit,negative.refundDue,negative.refunded],[40000,-8000,10000,0]);assert.equal(fd.report.rows.find(r=>r.id==='unknown')!.summary.recognizedProfit,null);assert.equal(fd.report.rows.find(r=>r.id==='zero')!.summary.recognizedProfit,0);assert.doesNotMatch(fd.text,/PRIVATE NOTE/);
  const outputs=[
   {doc:ed,pdf:exportEstimatePdf(ed.estimate,ed.businessName,font,ed.template,ed.history),xlsx:exportEstimateXlsx(ed.estimate,ed.businessName,ed.template,ed.history),csv:exportEstimateCsv(ed.estimate,ed.businessName,ed.template,ed.history)},
   {doc:fd,pdf:exportFinanceDocumentPdf(fd,font),xlsx:exportFinanceXlsx(fd),csv:exportFinanceDocumentCsv(fd)},
   {doc:pd,pdf:exportPurchaseDocumentPdf(pd,font),xlsx:exportPurchaseXlsx(pd),csv:exportPurchaseCsv(pd)},
  ];
  for(const out of outputs){assert.match(out.doc.text,/ИНН старый/);assert.doesNotMatch(out.doc.text,/Новое имя|ИНН новый/);assert.match(out.doc.text,/Исторический сохранённый документ/);assert.match(out.doc.text,/Примечание продавца: =QA note/);assert.match(readPdfText(out.pdf).text,/Исторический сохранённый документ/);assert.ok(Buffer.from(out.pdf).includes(Buffer.from('/I0 Do')));assert.match(out.csv,/"'=QA note"/);const xlsx=await openDirectoryXlsx(out.xlsx);assert.ok(xlsx.readSheet('Итоги').rows.some(r=>r[0]==='Примечание продавца'&&r[1]==='=QA note'));}
  const transfer=await openLocalStore(new IDBFactory(),'three-target');try{await transfer.restoreBackup(latest,await transfer.previewBackup(latest));assert.deepEqual(await transfer.readLocalSavedDocument('estimate-old'),e);assert.deepEqual(await transfer.readLocalSavedDocument('finance-old'),frozen);assert.deepEqual(await transfer.readLocalSavedDocument('purchase-old'),pinned);}finally{transfer.close();}
  const byId=(id:string)=>latest.savedDocuments!.find(r=>r.id===id)!;
  // Malformed amount relationships/duplicate IDs, bogus source/template or
  // private fields in rows cannot pass even a fresh archive validation.
  const bad=(id:string,replace:(row:any)=>unknown)=>({...latest,savedDocuments:latest.savedDocuments!.map(r=>r.id===id?replace(r):r)});
  const variants=[
   bad('estimate-old',r=>({...r,payload:{...r.payload,operationId:'absent'}})),
   bad('finance-old',r=>({...r,payload:{...r.payload,rows:r.payload.rows.map((v:any,i:number)=>i===0?{...v,summary:{...v.summary,netReceived:101}}:v)}})),
   bad('finance-old',r=>({...r,payload:{...r.payload,rows:[r.payload.rows[0],...r.payload.rows]}})),
   bad('purchase-old',r=>({...r,payload:{...r.payload,rows:r.payload.rows.map((v:any,i:number)=>i===0?{...v,shortMilli:99}:v)}})),
   bad('purchase-old',r=>({...r,templateRevision:999})),
   bad('purchase-old',r=>({...r,payload:{...r.payload,private:'forbidden'}})),
   bad('finance-old',r=>({...r,sourceRevision:latest.revision+1}))
  ];for(const v of variants){assert.throws(()=>validateBackup(v));await assert.rejects(f.s.previewBackup(v));}
  assert.equal(byId('estimate-old').version,1);assert.deepEqual(await f.s.exportBackup(4),latest);
 }finally{f.s.close();f.peer.close();}
});

test('all planning versions preserve a valid workspace name with internal whitespace, through exact retry and restore',async()=>{
 const f=await purchaseFixture();try{
  const businessName='QA  Мастерская';await f.s.updateState(w=>({...w,workspace:{...w.workspace!,name:businessName}}));
  const estimate=await f.s.saveLocalEstimate(input,null,'calc-op');
  const docs=[{kind:'estimate' as const,document:{estimate,businessName}},{kind:'finance' as const,document:await readFinanceDocument(f.s,'biz',businessName)},{kind:'purchase' as const,document:await readPurchaseDocument(f.s,'biz',businessName)}];
  const outcomes=await Promise.allSettled(docs.map(doc=>f.s.saveLocalPlanningDocument(doc,'QA','space-'+doc.kind)));
  assert.deepEqual(outcomes.map(result=>result.status),['fulfilled','fulfilled','fulfilled']);
  const archive=await f.s.exportBackup(4);assert.deepEqual(validateBackup(archive),archive);assert.equal(archive.savedDocuments?.length,3);
  const target=await openLocalStore(new IDBFactory(),'space-target');try{
   await target.restoreBackup(archive,await target.previewBackup(archive));
   for(const doc of docs){const id='space-'+doc.kind,saved=await f.s.readLocalSavedDocument(id);assert.ok(saved);assert.equal(saved.record.payload.businessName,businessName);assert.equal(saved.document.businessName,businessName);assert.deepEqual(await target.readLocalSavedDocument(id),saved);assert.deepEqual(await f.s.saveLocalPlanningDocument(doc,'QA',id),saved.record);}
   assert.deepEqual(await f.s.exportBackup(4),archive);
  }finally{target.close();}
  for(const name of [' QA  Мастерская','QA  Мастерская ','',' '.repeat(2),'X'.repeat(101)])assert.throws(()=>validateBackup({...archive,savedDocuments:archive.savedDocuments!.map(row=>({...row,payload:{...row.payload,businessName:name}}))}));
 }finally{f.s.close();f.peer.close();}
});

test('fresh restore rejects fractional piece quantities and impossible closed-order totals in saved aggregates',async()=>{
 const f=await purchaseFixture();try{
  const closed=await f.s.readLocalOrder('closed');assert.equal(closed?.status,'partially_completed');
  let cancelled=await f.s.createLocalOrder({businessId:'biz',id:'cancelled',title:'Отмена',lines:[{id:'one',label:'Работа',unit:'service',quantityMilli:1000,unitPrice:20000,unitCost:0}]},'create-cancelled');
  for(const action of [{type:'confirm'},{type:'cancel_all'}] as const)cancelled=await f.s.applyLocalOrder({businessId:'biz',orderId:cancelled.id,expectedRevision:cancelled.revision,opId:'cancelled-'+cancelled.revision,action});
  assert.equal(cancelled.status,'cancelled');
  let completed=await f.s.createLocalOrder({businessId:'biz',id:'completed',title:'Выполнено',lines:[{id:'one',label:'Работа',unit:'service',quantityMilli:1000,unitPrice:20000,unitCost:0}]},'create-completed');
  for(const action of [{type:'confirm'},{type:'fulfill_line',lineId:'one',quantityMilli:1000}] as const)completed=await f.s.applyLocalOrder({businessId:'biz',orderId:completed.id,expectedRevision:completed.revision,opId:'completed-'+completed.revision,action});
  assert.equal(completed.status,'completed');
  const finance=await readFinanceDocument(f.s,'biz','QA Закупка'),purchase=await readPurchaseDocument(f.s,'biz','QA Закупка');
  assert.equal(finance.report.rows.find(r=>r.id==='closed')!.summary.total,finance.report.rows.find(r=>r.id==='closed')!.summary.recognizedRevenue);
  assert.equal(finance.report.rows.find(r=>r.id==='cancelled')!.summary.total,0);
  await f.s.saveLocalPlanningDocument({kind:'finance',document:finance},'','frozen-finance');await f.s.saveLocalPlanningDocument({kind:'purchase',document:purchase},'','frozen-purchase');
  const archive=await f.s.exportBackup(4);assert.deepEqual(validateBackup(archive),archive);
  const piece={...purchase.rows.find(r=>r.catalogId==='shared')!,outstandingMilli:8001,shortMilli:3001,needCost:80010,purchaseCost:30010};
  const increased=(s:typeof finance.report.rows[number]['summary'])=>{const total=s.total!+100;return {...s,total,remainingDue:Math.max(total-s.netReceived,0),refundDue:Math.max(s.netReceived-total,0)};};
  const bad=[
   {...archive,savedDocuments:archive.savedDocuments!.map(row=>row.kind==='purchase'?{...row,payload:{...row.payload,rows:row.payload.rows.map(r=>r.catalogId==='shared'?piece:r)}}:row)},
   ...['closed','cancelled','completed'].map(id=>({...archive,savedDocuments:archive.savedDocuments!.map(row=>row.kind==='finance'?{...row,payload:{...row.payload,rows:row.payload.rows.map(r=>r.id===id?{...r,summary:increased(r.summary)}:r)}}:row)}))
  ];
  const target=await openLocalStore(new IDBFactory(),'malformed-aggregate-target');try{
   const before=await target.exportBackup(3);
   const attempts=await Promise.allSettled(bad.map(value=>target.previewBackup(value)));
   assert.deepEqual(attempts.map(result=>result.status),['rejected','rejected','rejected','rejected']);
   assert.deepEqual(await target.exportBackup(3),before);
   await target.restoreBackup(archive,await target.previewBackup(archive));assert.equal((await target.listLocalSavedDocuments()).length,2);
  }finally{target.close();}
 }finally{f.s.close();f.peer.close();}
});
