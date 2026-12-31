import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {documentLogo,documentTemplate,defaultDocumentTemplate,documentTemplateDraft} from '../packages/domain/src/document-template.ts';
import {purchaseFixture} from './purchase-fixture.ts';
import {buildEstimateDocument} from '../apps/web/src/estimate-document.ts';
import {exportEstimatePdf} from '../apps/web/src/estimate-pdf.ts';
import {readFinanceDocument} from '../apps/web/src/finance-document.ts';
import * as financeDocLib from '../apps/web/src/finance-document.ts';
import {exportFinanceDocumentPdf} from '../apps/web/src/finance-pdf.ts';
import {readPurchaseDocument} from '../apps/web/src/purchase-document.ts';
import {exportPurchaseDocumentPdf} from '../apps/web/src/purchase-pdf.ts';
import {exportEstimateXlsx,exportFinanceXlsx,exportPurchaseXlsx,openDirectoryXlsx} from '../apps/web/src/directory-xlsx.ts';
import {exportEstimateCsv,exportPurchaseCsv} from '../apps/web/src/planning-csv.ts';
import {exportFinanceCsv} from '../apps/web/src/finance-view.ts';
import {parseDirectoryTable} from '../apps/web/src/directory-csv.ts';
import {readPdfText} from './pdf-text.ts';
const PNG='iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGOQs4n6/5+BAYxAxH8APuIHruq2P/cAAAAASUVORK5CYII=';
const csvRows=(text:string)=>parseDirectoryTable(new TextEncoder().encode(text),';');
const estimateInput={businessId:'biz',id:'0007',revision:0,name:'QA Смета',lines:[{id:'tile',zone:'Кухня',label:'Плитка',kind:'material',unit:'m2',quantityMilli:2400,reserveBasisPoints:1000,packageQuantityMilli:1500,rate:{amount:150000,basisQuantityMilli:1500}},{id:'labor',zone:'Кухня',label:'Работа',kind:'labor',unit:'m2',quantityMilli:2400,rate:{amount:70000,basisQuantityMilli:1000}}]} as const;

test('all three planning document types observe same saved branding and rendered outputs preserve exact amounts',async()=>{
 const f=await purchaseFixture();try{
  const s=f.s,name='QA Закупка',estimate=await s.saveLocalEstimate(estimateInput,null,'save-estimate');
  const oldFinance=await readFinanceDocument(s,'biz',name),oldPurchase=await readPurchaseDocument(s,'biz',name),base=defaultDocumentTemplate('biz'),rawCsv=exportFinanceCsv(oldFinance.report);
  const empty=documentTemplateDraft(base),draft={...empty,logo:documentLogo('image/png',PNG),accent:'#226644',requisites:'ИНН 0007',documents:{...empty.documents,estimate:{subtitle:'=QA Смета оформление',extra:'@Условия сметы'},finance:{subtitle:'=QA Финансы оформление',extra:'@Условия отчёта'},purchase:{subtitle:'=QA Закупка оформление',extra:'@Условия закупки'}}};
  const saved=documentTemplate((await s.saveLocalDocumentTemplate(base,draft)).state.workspace!),before=await s.exportBackup(7);
  const observed=await s.readLocalEstimateDocumentSnapshot(estimate.id,estimate.revision),stock=await s.readLocalStockDirectory(),finance=await readFinanceDocument(s,'biz',name),purchase=await readPurchaseDocument(s,'biz',name);
  assert.deepEqual([observed.documentTemplate?.revision,stock.documentTemplate?.revision,finance.branding?.revision,purchase.branding?.revision],[1,1,1,1]);
  assert.deepEqual(observed.documentTemplate,saved);assert.deepEqual(stock.documentTemplate,saved);assert.deepEqual(observed.estimate,estimate);assert.deepEqual(finance.report,oldFinance.report);assert.deepEqual(purchase.rows,oldPurchase.rows);assert.deepEqual(purchase.needTotal,oldPurchase.needTotal);assert.equal(exportFinanceCsv(finance.report),rawCsv);
  const estimateDoc=buildEstimateDocument(estimate,name,observed.documentTemplate);assert.equal(estimateDoc.branding?.revision,1);assert.equal(estimate.result.purchase.amount,468000);assert.equal(estimate.result.consumption.amount,432000);assert.equal(purchase.rows.find(row=>row.catalogId==='shared')?.shortMilli,3000);
  const font=new Uint8Array(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));
  const outputs=[['estimate',exportEstimatePdf(estimate,name,font,saved),exportEstimateXlsx(estimate,name,saved),exportEstimateCsv(estimate,name,saved)],['finance',exportFinanceDocumentPdf(finance,font),exportFinanceXlsx(finance),financeDocLib.exportFinanceDocumentCsv(finance)],['purchase',exportPurchaseDocumentPdf(purchase,font),exportPurchaseXlsx(purchase),exportPurchaseCsv(purchase)]] as const;
  for(const [kind,pdf,xlsx,csv] of outputs){
   const raw=Buffer.from(pdf).toString('latin1'),text=readPdfText(pdf).text,sheet=(await openDirectoryXlsx(xlsx)).readSheet('Итоги');assert.ok(raw.includes('/Subtype /Image')&&raw.includes('/I0 Do'));assert.ok(raw.includes('\n0.133 0.4 0.267 rg\n'));assert.match(text,/Версия оформления: 1/);assert.ok(text.includes(draft.documents[kind].subtitle)&&text.includes(draft.documents[kind].extra));assert.match(text,/ИНН 0007/);
   assert.equal(sheet.issues.length,0);assert.ok(sheet.rows.some(row=>row[0]==='Версия оформления'&&row[1]==='1'));assert.ok(sheet.rows.some(row=>row.includes(draft.documents[kind].subtitle)));assert.doesNotMatch(JSON.stringify(sheet.rows),/iVBORw0KGgo/);
   const rows=csvRows(csv);assert.ok(rows.some(row=>row[0]==='Версия оформления'&&row[1]==='1'));assert.ok(rows.some(row=>row.includes("'"+draft.documents[kind].subtitle)));assert.doesNotMatch(csv,/iVBORw0KGgo/);
  }
  assert.deepEqual(await s.exportBackup(7),before);
 }finally{f.s.close();f.peer.close();}
});
