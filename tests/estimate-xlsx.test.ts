import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {calculateEstimate} from '../packages/domain/src/estimate.ts';
import * as spreadsheet from '../apps/web/src/directory-xlsx.ts';
const base={businessId:'biz',id:'estimate',revision:4,name:'=Смета _x0041_ & <QA>'};
const material={id:'tile',zone:'=Кухня',label:'+Плитка _x0041_',kind:'material',unit:'m2',quantityMilli:2400,reserveBasisPoints:1000,packageQuantityMilli:1500,rate:{amount:150000,basisQuantityMilli:1500}} as const;
const work={id:'work',zone:'=Кухня',label:'@Укладка',kind:'labor',unit:'m2',quantityMilli:2400,rate:{amount:70000,basisQuantityMilli:1000}} as const;
test('real XLSX estimate selected version, both quantity/cost bases, labor, zones and literal formula-like text',async()=>{
 const snapshot=calculateEstimate({...base,lines:[material,work]});
 const raw=spreadsheet.exportEstimateXlsx(snapshot,'=QA Исполнитель');
 assert.equal(Buffer.from(raw).readUInt32LE(0),0x04034b50);
 const parsed=await spreadsheet.openDirectoryXlsx(raw);assert.deepEqual(parsed.visibleSheets,['Позиции','Итоги','Зоны']);
 const rows=parsed.readSheet('Позиции'),summary=parsed.readSheet('Итоги');
 assert.deepEqual(rows.issues,[]);assert.deepEqual(summary.issues,[]);
 assert.deepEqual(rows.rows[1],['=Кухня','Материал','+Плитка _x0041_','м²','2.4','10','2.64','1.5','2','3','1500','1.5','2640','3000']);
 assert.deepEqual(rows.rows[2],['=Кухня','Работа','@Укладка','м²','2.4','','2.4','','','2.4','700','1','1680','1680']);
 assert.equal(rows.kinds[1][0],'text');assert.equal(rows.kinds[1][2],'text');assert.equal(rows.kinds[1][6],'number');assert.equal(rows.kinds[1][13],'number');
 assert.equal(summary.rows[0][1],snapshot.name);assert.equal(summary.rows[1][1],'=QA Исполнитель');assert.equal(summary.rows[2][1],snapshot.id);assert.equal(summary.rows[3][1],'4');
 const final=summary.rows.find(r=>r[0]==='Итог сметы (закупка + работы)')!;
 assert.deepEqual(final.slice(1),['4320','4320','4680','4680','0']);
 const zone=parsed.readSheet('Зоны').rows.find(r=>r[0]==='=Кухня')!;assert.deepEqual(zone.slice(1),final.slice(1));
 const book=XLSX.read(raw,{type:'array',cellFormula:true,cellNF:true});
 assert.ok(book.SheetNames.every(name=>Object.entries(book.Sheets[name]).every(([k,c])=>k.startsWith('!')||!('f'in (c as XLSX.CellObject)))));
 assert.equal(book.Sheets['Позиции'].N2.t,'n');assert.equal(book.Sheets['Позиции'].N2.v,3000);
});
test('unknown is explicit text not zero; exact large kopecks, sub-unit amounts and literal escape sequences are preserved',async()=>{
 const snapshot=calculateEstimate({...base,lines:[{id:'large',kind:'labor',zone:'QA',label:'Большая',unit:'hour',quantityMilli:1000,rate:{amount:Number.MAX_SAFE_INTEGER,basisQuantityMilli:1000}},{id:'small',kind:'material',zone:'QA',label:'=малое',unit:'kg',quantityMilli:1,reserveBasisPoints:1,packageQuantityMilli:null,rate:{amount:0,basisQuantityMilli:1}},{...material,id:'unknown',rate:{amount:null,basisQuantityMilli:1500}}]});
 const raw=spreadsheet.exportEstimateXlsx(snapshot,'QA'),book=await spreadsheet.openDirectoryXlsx(raw),rows=book.readSheet('Позиции'),summary=book.readSheet('Итоги');
 assert.deepEqual(rows.issues,[]);assert.deepEqual(summary.issues,[]);
 assert.equal(rows.rows[1][13],'90071992547409.91');assert.equal(rows.kinds[1][13],'text');
 assert.equal(rows.rows[2][6],'0.0010001');assert.equal(rows.rows[2][9],'0.002');assert.equal(rows.rows[2][13],'0');assert.equal(rows.kinds[2][13],'number');
 assert.equal(rows.rows[3][10],'Неизвестно');assert.equal(rows.rows[3][13],'Неизвестно');assert.equal(rows.kinds[3][13],'text');
 const final=summary.rows.find(r=>r[0]==='Итог сметы (закупка + работы)')!;assert.deepEqual(final.slice(1),['Неизвестно','90071992547409.91','Неизвестно','90071992547409.91','1']);
});

test('all 1000 independent zones and material rows remain within the existing XLSX row limit',async()=>{
 const snapshot=calculateEstimate({...base,lines:Array.from({length:1000},(_,i)=>({...work,id:'r'+i,zone:'Зона '+i,quantityMilli:1,rate:{amount:1,basisQuantityMilli:1}}))});
 const parsed=await spreadsheet.openDirectoryXlsx(spreadsheet.exportEstimateXlsx(snapshot,'QA'));
 const rows=parsed.readSheet('Позиции'),zones=parsed.readSheet('Зоны');assert.equal(rows.rows.length,1001);assert.equal(zones.rows.length,1001);assert.deepEqual(rows.issues,[]);assert.deepEqual(zones.issues,[]);assert.equal(zones.rows[1000][0],'Зона 999');
});
