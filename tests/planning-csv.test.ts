import {test} from 'node:test';
import assert from 'node:assert/strict';
import {calculateEstimate} from '../packages/domain/src/estimate.ts';
import {purchaseFixture} from './purchase-fixture.ts';
import {buildPurchaseDocument,readPurchaseDocument} from '../apps/web/src/purchase-document.ts';
import {parseDirectoryTable} from '../apps/web/src/directory-csv.ts';
const lib=await import('../apps/web/src/planning-csv.ts').catch(e=>{if((e as NodeJS.ErrnoException).code==='ERR_MODULE_NOT_FOUND'&&String(e).includes('/planning-csv.ts'))return null;throw e;});
const base={businessId:'biz',id:'0007',revision:4,name:'=Смета _x0041_ & <QA>'};
const material={id:'tile',zone:'=Кухня',label:'+Плитка _x0041_',kind:'material',unit:'m2',quantityMilli:2400,reserveBasisPoints:1000,packageQuantityMilli:1500,rate:{amount:150000,basisQuantityMilli:1500}} as const;
const work={id:'work',zone:'=Кухня',label:'@Укладка',kind:'labor',unit:'m2',quantityMilli:2400,rate:{amount:70000,basisQuantityMilli:1000}} as const;
function parsed(text:string){assert.ok(text.startsWith('\ufeff')&&text.endsWith('\r\n'));return parseDirectoryTable(new TextEncoder().encode(text),';');}
const row=(rows:readonly string[][],label:string)=>{const value=rows.find(r=>r[0]===label);assert.ok(value,label);return value;};
test('estimate CSV exact saved version, consumption and pack rounded purchase, labor, zones, literal text',()=>{
 assert.ok(lib,'Planning CSV must exist');const snapshot=calculateEstimate({...base,lines:[material,work]}),before=JSON.stringify(snapshot),rows=parsed(lib.exportEstimateCsv(snapshot,'=QA Исполнитель'));
 assert.equal(row(rows,'Смета материалов и работ')[1],"'=Смета _x0041_ & <QA>");assert.equal(row(rows,'Исполнитель')[1],"'=QA Исполнитель");assert.equal(row(rows,'Идентификатор сметы')[1],"'0007");assert.equal(row(rows,'Версия')[1],'4');
 const positions=rows.filter(r=>r[0]==="'=Кухня"&&r.length===14);assert.deepEqual(positions,[
  ["'=Кухня",'Материал',"'+Плитка _x0041_",'м²','2,4','10,00','2,64','1,5','2','3','1500,00','1,5','2640,00','3000,00'],
  ["'=Кухня",'Работа',"'@Укладка",'м²','2,4','','2,4','','','2,4','700,00','1','1680,00','1680,00'],
 ]);
 const total=row(rows,'Итог сметы (закупка + работы)');assert.deepEqual(total.slice(1),['4320,00','4320,00','4680,00','4680,00','0']);
 const zone=rows.find(r=>r[0]==="'=Кухня"&&r.length===6)!;assert.deepEqual(zone.slice(1),total.slice(1));assert.equal(JSON.stringify(snapshot),before);
});
test('estimate CSV preserves exact sub-unit reserve, huge amounts, unknown rates and true zero, all 1000 sections/rows or refusal',()=>{
 assert.ok(lib);const snapshot=calculateEstimate({...base,lines:[{id:'large',kind:'labor',zone:'QA',label:'Большая',unit:'hour',quantityMilli:1000,rate:{amount:Number.MAX_SAFE_INTEGER,basisQuantityMilli:1000}}, {id:'small',kind:'material',zone:'QA',label:'=малое',unit:'kg',quantityMilli:1,reserveBasisPoints:1,packageQuantityMilli:null,rate:{amount:0,basisQuantityMilli:1}},{...material,id:'unknown',rate:{amount:null,basisQuantityMilli:1500}}]});
 const rows=parsed(lib.exportEstimateCsv(snapshot,'QA')),large=rows.find(r=>r[2]==='Большая')!,small=rows.find(r=>r[2]==="'=малое")!,unknown=rows.find(r=>r[2]==="'+Плитка _x0041_")!;
 assert.equal(large[13],'90071992547409,91');assert.equal(small[6],'0,0010001');assert.equal(small[9],'0,002');assert.equal(small[13],'0,00');assert.equal(unknown[10],'Неизвестно');assert.equal(unknown[13],'Неизвестно');
 assert.deepEqual(row(rows,'Итог сметы (закупка + работы)').slice(1),['Неизвестно','90071992547409,91','Неизвестно','90071992547409,91','1']);
 const many=calculateEstimate({...base,lines:Array.from({length:1000},(_,i)=>({...work,id:'r'+i,zone:'Зона '+i,label:'LINE-'+i,quantityMilli:1,rate:{amount:1,basisQuantityMilli:1}}))}),text=lib.exportEstimateCsv(many,'QA');
 assert.equal([...text.matchAll(/LINE-\d+/g)].length,1000);assert.equal([...text.matchAll(/"Зона \d+"/g)].length,2000);assert.match(text,/LINE-999/);
 assert.throws(()=>lib!.exportEstimateCsv({...many,lines:[...many.lines,many.lines[0]]},'QA'),/предел|строк/i);
 assert.throws(()=>lib!.exportEstimateCsv({...many,result:{...many.result,zones:[...many.result.zones,many.result.zones[0]]}},'QA'),/предел|строк/i);
 assert.throws(()=>lib!.exportEstimateCsv({...snapshot,lines:[{...snapshot.lines[0],label:'Ж'.repeat(2*1024*1024)}]},'QA'),/предел|размер/i);
});
test('purchase CSV reflects actual direct+material reserve, shortage and known totals, unknown vs zero, no mutation or re-rounding',async()=>{
 assert.ok(lib);const f=await purchaseFixture();try{
  const before=await f.s.exportBackup(4),doc=buildPurchaseDocument(await f.s.readLocalStockDirectory()),rows=parsed(lib.exportPurchaseCsv(doc));
  assert.equal(row(rows,'Бизнес')[1],'QA Закупка');assert.equal(row(rows,'Товаров без складского учёта')[1],'1');assert.ok(rows.some(r=>r.includes('Потребность вне складского учёта неизвестна.')));
  assert.deepEqual(row(rows,"'shared").slice(1),['Крепёж','Активная','шт.','8','5','3','100,00','800,00','300,00']);
  assert.deepEqual(row(rows,"'other").slice(1),['Крепёж','Неактивная','шт.','2','0','2','Неизвестно','Неизвестно','Неизвестно']);
  assert.deepEqual(row(rows,"'reserved").slice(4),['2','2','0','Неизвестно','Неизвестно','0,00']);assert.deepEqual(row(rows,"'free").slice(4),['1,25','0','1,25','0,00','0,00','0,00']);
  assert.deepEqual(row(rows,'Оценка всей оставшейся потребности').slice(1),['Неизвестно','800,00','2']);assert.deepEqual(row(rows,'Оценка к закупке').slice(1),['Неизвестно','300,00','1']);
  assert.doesNotMatch(JSON.stringify(rows),/Закрытые работы|Без учёта/);assert.deepEqual(await f.s.exportBackup(4),before);
  const special={...doc,businessName:'=Бизнес',rows:[{...doc.rows[0],catalogId:'0007',name:'@Товар'}]};const specialRows=parsed(lib.exportPurchaseCsv(special));assert.equal(row(specialRows,'Бизнес')[1],"'=Бизнес");assert.equal(row(specialRows,"'0007")[1],"'@Товар");
  const allUnknown={...doc,rows:[doc.rows.find(r=>r.catalogId==='other')!],needTotal:{value:null,known:0,unknownRows:1},purchaseTotal:{value:null,known:0,unknownRows:1}};assert.deepEqual(row(parsed(lib.exportPurchaseCsv(allUnknown)),'Оценка к закупке').slice(1),['Неизвестно','Нет известных значений','1']);
  await f.intake();const next=await readPurchaseDocument(f.s,'biz','QA Закупка');assert.equal(row(parsed(lib.exportPurchaseCsv(next)),"'shared")[6],'1');
  assert.throws(()=>lib!.exportPurchaseCsv({...doc,rows:Array.from({length:1001},()=>doc.rows[0])}),/предел|строк/i);
  assert.throws(()=>lib!.exportPurchaseCsv({...doc,rows:[{...doc.rows[0],name:'Ж'.repeat(2*1024*1024)}]}),/предел|размер/i);
 }finally{f.s.close();f.peer.close();}
});
