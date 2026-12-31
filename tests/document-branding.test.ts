import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IDBFactory} from 'fake-indexeddb';
import {createWorkspace,validateSnapshot} from '../packages/domain/src/workspace.ts';
import {createOrder,applyOrderCommand} from '../packages/domain/src/orders.ts';
import {openLocalStore,validateBackup} from '../apps/web/src/local-store.ts';
import {buildOrderDocument,orderDocumentCurrent,orderDocumentObservationCurrent,exportOrderDocumentCsv} from '../apps/web/src/order-document.ts';
import {exportOrderDocumentXlsx,openDirectoryXlsx} from '../apps/web/src/directory-xlsx.ts';
import {exportOrderDocumentPdf} from '../apps/web/src/order-pdf.ts';
import {readPdfText} from './pdf-text.ts';
const lib=await import('../packages/domain/src/document-template.ts').catch(e=>{if((e as NodeJS.ErrnoException).code==='ERR_MODULE_NOT_FOUND'&&String(e).includes('/document-template.ts'))return null;throw e;});
const PNG='iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGOQs4n6/5+BAYxAxH8APuIHruq2P/cAAAAASUVORK5CYII=';
const JPEG='/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDzqiiivjj+kT//2Q==';
const makeChunk=(type:string,data:Buffer)=>{const chunk=Buffer.alloc(data.length+12);chunk.writeUInt32BE(data.length);chunk.write(type,4,'ascii');data.copy(chunk,8);let crc=0xffffffff;for(let i=4;i<8+data.length;i++){crc^=chunk[i];for(let j=0;j<8;j++)crc=(crc>>>1)^(-(crc&1)&0xedb88320);}chunk.writeUInt32BE((crc^0xffffffff)>>>0,8+data.length);return chunk;};
const ctx={businessId:'biz',businessName:'QA Мастерская',demo:false};
function draft(){assert.ok(lib,'Reusable document templates must exist');const empty=lib.documentTemplateDraft(lib.defaultDocumentTemplate('biz'));
 return {...empty,logo:lib.documentLogo('image/png',PNG),accent:'#226644',requisites:'ИНН 0007\nТел.: 123',documents:{...empty.documents,invoice:{subtitle:'=Вариант счёта',extra:'@Дополнительные условия'},proposal:{subtitle:'QA Предложение',extra:'Примечание предложения'},summary:{subtitle:'QA Сводка',extra:'Примечание сводки'},act:{subtitle:'QA Акт',extra:'Примечание акта'}}};}

test('append-only complete template revisions persist with one logo, preserve old backups and refuse stale/foreign/history loss',async()=>{
 const f=new IDBFactory(),s=await openLocalStore(f,'template');const peer=await openLocalStore(f,'template');try{
  await s.updateState(w=>createWorkspace(w,'biz','QA Мастерская','retail'));const legacy=await s.exportBackup(3);assert.ok(lib);assert.equal(lib.documentTemplate(legacy.state.workspace!).revision,0);assert.ok(!legacy.state.workspace?.documentTemplates);
  assert.ok(typeof s.saveLocalDocumentTemplate==='function','Explicit template save must exist');const a=draft(),base=lib.documentTemplate(legacy.state.workspace!);const saved=await s.saveLocalDocumentTemplate(base,a);const v1=lib.documentTemplate(saved.state.workspace!);assert.equal(v1.revision,1);assert.equal(v1.requisites,a.requisites);
  const stale=await peer.exportBackup(3);await assert.rejects(peer.saveLocalDocumentTemplate(base,a),/изменил|верси/i);assert.deepEqual(await peer.exportBackup(3),stale);
  const b={...a,requisites:'ИНН 0008',documents:{...a.documents,invoice:{subtitle:'Новый заголовок',extra:'Новый текст'}}};const second=await s.saveLocalDocumentTemplate(v1,b);const v2=lib.documentTemplate(second.state.workspace!);assert.equal(v2.revision,2);assert.equal(second.state.workspace?.documentTemplates?.logos.length,1);assert.deepEqual(lib.documentTemplate(second.state.workspace!,1),v1);assert.equal(v2.requisites,b.requisites);
  const backup=await s.exportBackup(3);assert.deepEqual(validateBackup(JSON.parse(JSON.stringify(backup))),backup);assert.deepEqual((await peer.readState()).state,second.state);
  await assert.rejects(s.updateState(w=>({...w,workspace:{...w.workspace!,documentTemplates:undefined}})),/оформлен|истори/i);await assert.rejects(s.previewBackup(legacy),/оформлен|истори/i);await assert.rejects(s.previewBackup({formatVersion:1,state:legacy.state}),/оформлен|истори/i);
  const fresh=await openLocalStore(new IDBFactory(),'template-restored');try{await fresh.restoreBackup(backup,await fresh.previewBackup(backup));assert.deepEqual(lib.documentTemplate((await fresh.readState()).state.workspace!,1),v1);assert.deepEqual(lib.documentTemplate((await fresh.readState()).state.workspace!),v2);}finally{fresh.close();}
  const old=await openLocalStore(new IDBFactory(),'legacy-restored');try{await old.restoreBackup(legacy,await old.previewBackup(legacy));assert.equal(lib.documentTemplate((await old.readState()).state.workspace!).revision,0);}finally{old.close();}
  const malformed=structuredClone(backup);(malformed.state.workspace!.documentTemplates as any).versions[0].revision=9;assert.throws(()=>validateBackup(malformed),/оформлен|верси|истори/i);
  const foreign=structuredClone(backup);(foreign.state.workspace!.documentTemplates as any).businessId='another';assert.throws(()=>validateBackup(foreign),/бизнес|оформлен/i);assert.deepEqual(await s.exportBackup(3),backup);
 }finally{s.close();peer.close();}
});
test('validated bounded local PNG and JPEG, malformed content and foreign profile cannot become branding',()=>{
 assert.ok(lib);for(const [mime,data] of [['image/png',PNG],['image/jpeg',JPEG]] as const){const logo=lib.documentLogo(mime,data);assert.deepEqual([logo.width,logo.height],[2,2]);assert.equal(logo.mime,mime);}
 assert.throws(()=>lib!.documentLogo('image/png',JPEG),/логотип|PNG/i);assert.throws(()=>lib!.documentLogo('image/jpeg',PNG),/логотип|JPEG/i);assert.throws(()=>lib!.documentLogo('image/png','a'.repeat(200000)),/логотип|размер/i);
 const broken=Buffer.from(PNG,'base64');broken[45]^=1;assert.throws(()=>lib!.documentLogo('image/png',broken.toString('base64')),/логотип|PNG/i);
});
test('all four order document types use exact source and branded projection; canonical type/amounts unchanged, PDF has real image and accent, tables literal metadata',async()=>{
 assert.ok(lib);const s=await openLocalStore(new IDBFactory(),'template-order');try{
 await s.updateState(w=>createWorkspace(w,'biz','QA Мастерская','retail'));let order=await s.createLocalOrder({businessId:'biz',id:'0007',title:'QA Заказ',notes:'PRIVATE NOTE',lines:[{id:'one',label:'Работа',unit:'service',quantityMilli:1000,unitPrice:12345,unitCost:73123}]},'create');
 order=await s.applyLocalOrder({businessId:'biz',orderId:order.id,expectedRevision:order.revision,opId:'confirm',action:{type:'confirm'}});order=await s.applyLocalOrder({businessId:'biz',orderId:order.id,expectedRevision:order.revision,opId:'full',action:{type:'fulfill_line',lineId:'one',quantityMilli:1000}});
 const legacy=buildOrderDocument(order,ctx,'invoice');assert.doesNotMatch(legacy.text,/Версия оформления/);
 const state=await s.saveLocalDocumentTemplate(lib.defaultDocumentTemplate('biz'),draft()),template=lib.documentTemplate(state.state.workspace!),context={...ctx,template},before=await s.exportBackup(7),font=new Uint8Array(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));
 for(const kind of ['invoice','proposal','summary','act'] as const){
  const doc=buildOrderDocument(order,context,kind,kind==='act'?{mode:'full',lineIds:['one']}:undefined);assert.equal(doc.title,kind==='invoice'?'Счёт по заказу':kind==='proposal'?'Предложение по заказу':kind==='summary'?'Сводка заказа':'Акт выполненных работ');assert.match(doc.text,/Версия оформления: 1/);assert.match(doc.text,/ИНН 0007/);assert.match(doc.text,/123,45 ₽/);assert.doesNotMatch(doc.text,/PRIVATE NOTE|731,23/);
  assert.ok(doc.text.includes(template.documents[kind].subtitle)&&doc.text.includes(template.documents[kind].extra));assert.equal(doc.payable,kind==='act'?null:12345);
  const bytes=exportOrderDocumentPdf(doc,font),raw=Buffer.from(bytes).toString('latin1');assert.ok(raw.includes('/Subtype /Image')&&raw.includes('/I0 Do'),'embedded image actually drawn');assert.ok(raw.includes('\n0.133 0.4 0.267 rg\n'),'exact applied RGB accent');assert.match(readPdfText(bytes).text,/Версия оформления: 1/);
  const xlsx=await openDirectoryXlsx(exportOrderDocumentXlsx(doc)),rows=xlsx.readSheet('Итоги');assert.equal(rows.issues.length,0);assert.ok(rows.rows.some(r=>r[0]==='Версия оформления'&&r[1]==='1'));assert.ok(rows.rows.some(r=>r.includes(template.documents[kind].subtitle)));assert.doesNotMatch(JSON.stringify(rows.rows),/iVBORw0KGgo/);
  const csv=exportOrderDocumentCsv(doc);assert.match(csv,/Версия оформления";1/);assert.ok(csv.includes(kind==='invoice'?"'=Вариант счёта":template.documents[kind].subtitle));assert.doesNotMatch(csv,/iVBORw0KGgo/);
  const observed=await s.readLocalOrderDocumentSnapshot(order.id);assert.equal(orderDocumentObservationCurrent(doc,observed,context),true);assert.equal(orderDocumentCurrent(doc,order,ctx),false);
 }
 assert.deepEqual(await s.exportBackup(7),before);
 const next=await s.saveLocalDocumentTemplate(template,{...draft(),requisites:'ИНН 9999'}),newTemplate=lib.documentTemplate(next.state.workspace!);assert.equal(newTemplate.revision,2);const old=buildOrderDocument(order,context,'invoice'),observed=await s.readLocalOrderDocumentSnapshot(order.id);assert.equal(orderDocumentObservationCurrent(old,observed,context),false);
 }finally{s.close();}
});

test('V12 writer retirement: upgrade leaves all old rows byte-identical and blocks V12, legacy settings and template settings imports preserve data',async()=>{
 assert.ok(lib);const {createOrderStores}=await import('../apps/web/src/order-store.ts'),{createDirectoryStores}=await import('../apps/web/src/directory-store.ts'),{createStockStore}=await import('../apps/web/src/stock-store.ts'),{createCostingStore}=await import('../apps/web/src/costing-store.ts');
 const seed=await openLocalStore(new IDBFactory(),'template-v12-source');await seed.updateState(w=>createWorkspace(w,'biz','QA','retail'));await seed.createLocalOrder({businessId:'biz',id:'order',lines:[{id:'one',label:'Работа',unit:'piece',quantityMilli:1000,unitPrice:1000,unitCost:null}]},'create');const old=await seed.exportBackup(3);seed.close();
 const f=new IDBFactory(),raw=await new Promise<IDBDatabase>((ok,no)=>{const r=f.open('upgrade',12);r.onupgradeneeded=()=>{const db=r.result,tx=r.transaction!,store=db.createObjectStore('workspace_state');store.put({revision:old.revision,state:old.state},'current');for(const j of old.journal)store.put(j,'journal:'+String(j.revision).padStart(16,'0'));createOrderStores(db);createDirectoryStores(db);createStockStore(db);createCostingStore(db);for(const [name,rows] of [['orders',old.orders],['order_operations',old.orderOperations],['directory_records',old.directoryRecords],['directory_operations',old.directoryOperations],['stock_ledgers',old.stockLedgers]] as const)for(const row of rows)tx.objectStore(name).put(row);};r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
 const dump=(db:IDBDatabase)=>new Promise<unknown[]>((ok,no)=>{const n=Array.from(db.objectStoreNames),tx=db.transaction(n),gets=n.map(name=>tx.objectStore(name).getAll());tx.oncomplete=()=>ok(gets.map(g=>g.result));tx.onabort=()=>no(tx.error);});const names=Array.from(raw.objectStoreNames),rows=await dump(raw);
 await assert.rejects(openLocalStore(f,'upgrade'),/заблокировано/i);raw.close();await new Promise(ok=>setTimeout(ok,0));const s=await openLocalStore(f,'upgrade');try{
  const upgraded=await new Promise<IDBDatabase>((ok,no)=>{const r=f.open('upgrade');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});try{assert.equal(upgraded.version,26);const currentNames=Array.from(upgraded.objectStoreNames),currentRows=await dump(upgraded);assert.deepEqual(currentNames.filter(n=>n!=='saved_documents'&&n!=='cash_movements'&&n!=='purchase_plan_versions'&&n!=='bonus_movements'),names);assert.deepEqual(currentRows.filter((_,i)=>currentNames[i]!=='saved_documents'&&currentNames[i]!=='cash_movements'&&currentNames[i]!=='purchase_plan_versions'&&currentNames[i]!=='bonus_movements'),rows);assert.deepEqual(currentRows[currentNames.indexOf('saved_documents')],[]);assert.deepEqual(currentRows[currentNames.indexOf('cash_movements')],[]);assert.deepEqual(currentRows[currentNames.indexOf('purchase_plan_versions')],[]);assert.deepEqual(currentRows[currentNames.indexOf('bonus_movements')],[]);}finally{upgraded.close();}
  await assert.rejects(new Promise<IDBDatabase>((ok,no)=>{const r=f.open('upgrade',12);r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);}),/version/i);assert.deepEqual(await s.exportBackup(3),old);
  const source=await openLocalStore(new IDBFactory(),'template-settings');try{await source.updateState(w=>createWorkspace(w,'biz','QA','retail'));await source.saveLocalDocumentTemplate(lib.defaultDocumentTemplate('biz'),draft());const settings=await source.exportBackup();await s.restoreBackup(settings,await s.previewBackup(settings));const actual=await s.exportBackup(3);assert.deepEqual(actual.orders,old.orders);assert.deepEqual(actual.orderOperations,old.orderOperations);assert.equal(lib.documentTemplate(actual.state.workspace!).revision,1);}finally{source.close();}
 }finally{s.close();}
});

test('corrupt compressed PNG with valid structure/CRC cannot create a template lineage through save or restore',async()=>{
 assert.ok(lib);const bytes=Buffer.from(PNG,'base64');let offset=8;
 while(offset+12<=bytes.length){const size=bytes.readUInt32BE(offset),end=offset+8+size;if(bytes.toString('ascii',offset+4,offset+8)==='IDAT'){bytes[offset+8]=0;bytes[offset+9]=0;let crc=0xffffffff;for(let i=offset+4;i<end;i++){crc^=bytes[i];for(let j=0;j<8;j++)crc=(crc>>>1)^(-(crc&1)&0xedb88320);}bytes.writeUInt32BE((crc^0xffffffff)>>>0,end);break;}offset=end+4;}
 const corrupt=lib.documentLogo('image/png',bytes.toString('base64')); // all structural/CRC checks pass; compressed pixels don't
 const source=await openLocalStore(new IDBFactory(),'logo-source'),target=await openLocalStore(new IDBFactory(),'logo-target');try{
  await source.updateState(w=>createWorkspace(w,'biz','QA','retail'));await target.updateState(w=>createWorkspace(w,'biz','QA','retail'));const before=await target.exportBackup(3);
  await assert.rejects(target.saveLocalDocumentTemplate(lib.defaultDocumentTemplate('biz'),{...draft(),logo:corrupt}),/декод|сжат|PNG/i);assert.deepEqual(await target.exportBackup(3),before);
  await source.saveLocalDocumentTemplate(lib.defaultDocumentTemplate('biz'),draft());const valid=await source.exportBackup(3),bad=structuredClone(valid);(bad.state.workspace!.documentTemplates as any).logos[0]=corrupt;
  assert.deepEqual(validateBackup(bad),bad); // structural validation is not pixel proof
  await assert.rejects(target.previewBackup(bad),/декод|сжат|PNG/i);assert.deepEqual(await target.exportBackup(3),before);
  const actualPreview=await target.previewBackup(valid);await assert.rejects(target.restoreBackup(bad,{...actualPreview,value:bad,sourceToken:JSON.stringify(bad)}),/декод|сжат|PNG/i);assert.deepEqual(await target.exportBackup(3),before);
  await assert.rejects(target.restoreBackup({formatVersion:1,state:bad.state},before.revision),/декод|сжат|PNG/i);assert.deepEqual(await target.exportBackup(3),before);
  await target.restoreBackup(valid,actualPreview);assert.equal(lib.documentTemplate((await target.readState()).state.workspace!).logo?.data,PNG); // valid archive remains restorable
  const accepted=await target.exportBackup(3);assert.equal(accepted.state.workspace?.documentTemplates?.versions.length,1);
  await source.saveLocalDocumentTemplate(lib.documentTemplate(valid.state.workspace!),{...draft(),requisites:'QA 2'});const newer=await source.exportBackup(3);await target.restoreBackup(newer,await target.previewBackup(newer));assert.equal(lib.documentTemplate((await target.readState()).state.workspace!).revision,2);
  const retained=await target.exportBackup(3);await assert.rejects(target.previewBackup(valid),/истори/i);assert.deepEqual(await target.exportBackup(3),retained);
 }finally{source.close();target.close();}
});
test('JPEG new logo save and archive restore fail closed without a real platform image decoder',async()=>{
 assert.ok(lib);const bytes=Buffer.from(JPEG,'base64');
 // In the first Huffman table make the code counts exceed the segment. This
 // preserves the marker envelope accepted by documentLogo, not valid pixels.
 for(let offset=2;offset+4<bytes.length;){assert.equal(bytes[offset],255);const marker=bytes[offset+1];if(marker===196){bytes.fill(255,offset+5,offset+21);break;}offset+=2+bytes.readUInt16BE(offset+2);}
 const s=await openLocalStore(new IDBFactory(),'jpeg-no-decoder');try{
  await s.updateState(w=>createWorkspace(w,'biz','QA','retail'));const base=lib.defaultDocumentTemplate('biz'),before=await s.exportBackup(3);
  for(const image of [JPEG,bytes.toString('base64')]){
   const logo=lib.documentLogo('image/jpeg',image),proposed={...draft(),logo};
   await assert.rejects(s.saveLocalDocumentTemplate(base,proposed),/декод|JPEG/i);assert.deepEqual(await s.exportBackup(3),before);
   const profile=lib.appendDocumentTemplate(before.state.workspace!,base,proposed)!,settings={formatVersion:1 as const,state:{...before.state,workspace:{...before.state.workspace!,documentTemplates:profile}}};
   await assert.rejects(s.previewBackup(settings),/декод|JPEG/i);await assert.rejects(s.restoreBackup(settings,before.revision),/декод|JPEG/i);assert.deepEqual(await s.exportBackup(3),before);
  }
 }finally{s.close();}
});

test('new PNG pixels enforce exact scanline and bounded compressed metadata before actual decoding',async()=>{
 assert.ok(lib);const {deflateSync}=await import('node:zlib');
 const raw=Buffer.from(PNG,'base64'),header=raw.subarray(0,33),tail=raw.subarray(-12),idat=raw.subarray(33,-12),withData=(data:Buffer)=>Buffer.concat([header,makeChunk('IDAT',deflateSync(data)),tail]);
 const s=await openLocalStore(new IDBFactory(),'png-bounded');try{
  await s.updateState(w=>createWorkspace(w,'biz','QA','retail'));const base=lib.defaultDocumentTemplate('biz'),before=await s.exportBackup(3);
  for(const [bytes,reason] of [[withData(Buffer.alloc(17)),'PNG scanline length'],[withData(Buffer.alloc(16*1024*1024)),'PNG inflated size'],[Buffer.concat([header,makeChunk('iCCP',Buffer.concat([Buffer.from('QA\0\0'),deflateSync(Buffer.alloc(2*1024*1024))])),idat,tail]),'PNG inflated size']] as const){
   const logo=lib.documentLogo('image/png',bytes.toString('base64'));await assert.rejects(s.saveLocalDocumentTemplate(base,{...draft(),logo}),(err:unknown)=>err instanceof Error&&err.cause instanceof Error&&err.cause.message===reason);assert.deepEqual(await s.exportBackup(3),before);
  }
  await s.saveLocalDocumentTemplate(base,draft());assert.equal(lib.documentTemplate((await s.readState()).state.workspace!).revision,1);
 }finally{s.close();}
});

test('new-logo async proof cannot publish into changed state, and immutable admitted image bytes are not decoded again',async()=>{
 assert.ok(lib);const f=new IDBFactory(),s=await openLocalStore(f,'logo-race'),peer=await openLocalStore(f,'logo-race');
 const oldWindow=Object.getOwnPropertyDescriptor(globalThis,'window');let release:()=>void=()=>{},entered:()=>void=()=>{},calls=0,hold=true;
 let gate=new Promise<void>(ok=>{release=ok;}),started=new Promise<void>(ok=>{entered=ok;});
 // This is a timed platform-decoder test double for the race only. Actual
 // image decoding is tested with PNG pixels; native JPEG QA is separate.
 class RaceImage{src='';complete=false;naturalWidth=0;naturalHeight=0;async decode(){calls++;entered();if(hold)await gate;this.complete=true;this.naturalWidth=2;this.naturalHeight=2;}}
 Object.defineProperty(globalThis,'window',{configurable:true,value:{Image:RaceImage}});
 try{
  await s.updateState(w=>createWorkspace(w,'biz','QA','retail'));const base=lib.defaultDocumentTemplate('biz'),jpeg=lib.documentLogo('image/jpeg',JPEG),candidate={...draft(),logo:jpeg};
  const pending=s.saveLocalDocumentTemplate(base,candidate);await started;await peer.updateState(w=>({...w,theme:w.theme==='desk'?'calendar':'desk'}));const changed=await peer.exportBackup(3);release();hold=false;
  await assert.rejects(pending,/изменил/i);assert.deepEqual(await s.exportBackup(3),changed);
  const v1=lib.documentTemplate((await s.saveLocalDocumentTemplate(base,candidate)).state.workspace!);assert.equal(calls,2);const v2=lib.documentTemplate((await s.saveLocalDocumentTemplate(v1,{...candidate,requisites:'QA 2'})).state.workspace!);assert.equal(v2.revision,2);assert.equal(calls,2);
  const archive=await s.exportBackup(3);await s.previewBackup(archive);assert.equal(calls,2);assert.deepEqual(await s.exportBackup(3),archive);
  const target=await openLocalStore(f,'logo-race-target'),other=await openLocalStore(f,'logo-race-target');try{
   await target.updateState(w=>createWorkspace(w,'biz','QA','retail'));const preview=await target.previewBackup(archive);assert.equal(calls,3);
   hold=true;gate=new Promise<void>(ok=>{release=ok;});started=new Promise<void>(ok=>{entered=ok;});const restoring=target.restoreBackup(archive,preview);await started;
   await other.updateState(w=>({...w,theme:w.theme==='desk'?'calendar':'desk'}));const retained=await other.exportBackup(3);release();hold=false;
   await assert.rejects(restoring,/предпросмотра/i);assert.equal(calls,4);assert.deepEqual(await target.exportBackup(3),retained);
  }finally{target.close();other.close();}
 }finally{if(oldWindow)Object.defineProperty(globalThis,'window',oldWindow);else delete (globalThis as any).window;s.close();peer.close();}
});

async function indexedPngFixture(depth=8){
 const {deflateSync}=await import('node:zlib'),header=Buffer.alloc(13);header.writeUInt32BE(32,0);header.writeUInt32BE(32,4);header[8]=depth;header[9]=3;
 const signature=Buffer.from(PNG,'base64').subarray(0,8),head=Buffer.concat([signature,makeChunk('IHDR',header)]),end=makeChunk('IEND',Buffer.alloc(0)),palette=makeChunk('PLTE',Buffer.from([255,0,0,0,255,0])),alpha=makeChunk('tRNS',Buffer.from([128]));
 const rowBytes=32*depth/8+1,rows=Buffer.alloc(32*rowBytes);for(let y=0;y<32;y++){for(let x=1;x<rowBytes;x++)rows[y*rowBytes+x]=depth===8?(x-1)%2:0b01010101;}
 const data=makeChunk('IDAT',deflateSync(rows)),file=(...chunks:Buffer[])=>Buffer.concat([head,...chunks,end]);
 return {palette,alpha,data,file,valid:file(palette,alpha,data),duplicateAlpha:file(palette,...Array.from({length:100},()=>alpha),data)};
}
test('tiny CRC-valid indexed PNG with repeated transparency cannot enter template history via save',async()=>{
 assert.ok(lib);const fixture=await indexedPngFixture(),logo=lib.documentLogo('image/png',fixture.duplicateAlpha.toString('base64')),s=await openLocalStore(new IDBFactory(),'indexed-duplicate-save');
 try{await s.updateState(w=>createWorkspace(w,'biz','QA','retail'));const before=await s.exportBackup(3);assert.deepEqual([logo.width,logo.height],[32,32]);await assert.rejects(s.saveLocalDocumentTemplate(lib.defaultDocumentTemplate('biz'),{...draft(),logo}),/декодировать логотип PNG/);assert.deepEqual(await s.exportBackup(3),before);}finally{s.close();}
});
test('tiny CRC-valid indexed PNG with repeated transparency cannot enter template history via archive restore',async()=>{
 assert.ok(lib);const fixture=await indexedPngFixture(),logo=lib.documentLogo('image/png',fixture.duplicateAlpha.toString('base64')),s=await openLocalStore(new IDBFactory(),'indexed-duplicate-restore');
 try{await s.updateState(w=>createWorkspace(w,'biz','QA','retail'));const before=await s.exportBackup(3),profile=lib.appendDocumentTemplate(before.state.workspace!,lib.defaultDocumentTemplate('biz'),{...draft(),logo}),settings={formatVersion:1 as const,state:{...before.state,workspace:{...before.state.workspace!,documentTemplates:profile}}};
  assert.deepEqual(validateBackup(settings),settings);const seen=await Promise.allSettled([s.previewBackup(settings),s.restoreBackup(settings,before.revision)]);assert.deepEqual(seen.map(r=>r.status),['rejected','rejected']);assert.ok(seen.every(r=>r.status==='rejected'&&/декодировать логотип PNG/.test(String(r.reason))));assert.deepEqual(await s.exportBackup(3),before);
 }finally{s.close();}
});
test('indexed PNG palette limits and chunk ordering are enforced, normal indexed transparency decodes and restores',async()=>{
 assert.ok(lib);const p=await indexedPngFixture(1),{decode,convertIndexedToRgb}=await import('fast-png');const image=decode(p.valid,{checkCrc:true}),pixels=convertIndexedToRgb(image);assert.equal(pixels.length,32*32*4);assert.deepEqual(Array.from(pixels.subarray(0,8)),[255,0,0,128,0,255,0,255]);
 const s=await openLocalStore(new IDBFactory(),'indexed-palette'),target=await openLocalStore(new IDBFactory(),'indexed-palette-target');
 try{await s.updateState(w=>createWorkspace(w,'biz','QA','retail'));await target.updateState(w=>createWorkspace(w,'biz','QA','retail'));const base=lib.defaultDocumentTemplate('biz'),before=await s.exportBackup(3);
  for(const imageBytes of [p.file(p.palette,p.palette,p.data),p.file(makeChunk('PLTE',Buffer.alloc(9)),p.data),p.file(p.data),p.file(p.alpha,p.palette,p.data),p.file(p.palette,p.data,p.alpha),p.file(p.data,p.palette),p.file(p.palette,makeChunk('tRNS',Buffer.from([0,128,255])),p.data),p.file(makeChunk('PLTE',Buffer.alloc(0)),p.data)]){
   const logo=lib.documentLogo('image/png',imageBytes.toString('base64'));await assert.rejects(s.saveLocalDocumentTemplate(base,{...draft(),logo}),/декодировать логотип PNG/);assert.deepEqual(await s.exportBackup(3),before);
  }
  const logo=lib.documentLogo('image/png',p.valid.toString('base64')),saved=await s.saveLocalDocumentTemplate(base,{...draft(),logo});assert.equal(lib.documentTemplate(saved.state.workspace!).logo?.data,logo.data);
  const archive=await s.exportBackup(3);await target.restoreBackup(archive,await target.previewBackup(archive));assert.deepEqual(lib.documentTemplate((await target.readState()).state.workspace!),lib.documentTemplate(saved.state.workspace!));
 }finally{s.close();target.close();}
});

test('PNG transparency layout remains valid for grayscale and truecolour, rejects invalid sample sizes and chunks',async()=>{
 assert.ok(lib);const {deflateSync}=await import('node:zlib'),signature=Buffer.from(PNG,'base64').subarray(0,8),tail=makeChunk('IEND',Buffer.alloc(0)),palette=makeChunk('PLTE',Buffer.from([255,0,0,0,255,0]));
 const fixture=(colour:number,channels:number)=>{const header=Buffer.alloc(13);header.writeUInt32BE(2,0);header.writeUInt32BE(2,4);header[8]=8;header[9]=colour;const head=makeChunk('IHDR',header),compressed=deflateSync(Buffer.alloc(2*(2*channels+1))),data=makeChunk('IDAT',compressed);return {data,compressed,file:(...chunks:Buffer[])=>Buffer.concat([signature,head,...chunks,tail])};};
 const gray=fixture(0,1),rgb=fixture(2,3),rgba=fixture(6,4),trans=(values:number[])=>makeChunk('tRNS',Buffer.from(values));
 const s=await openLocalStore(new IDBFactory(),'png-sample-bounds');try{
  await s.updateState(w=>createWorkspace(w,'biz','QA','retail'));const base=lib.defaultDocumentTemplate('biz'),before=await s.exportBackup(3);
  for(const imageBytes of [gray.file(palette,gray.data),gray.file(trans([0,0,0,0]),gray.data),gray.file(trans([1,0]),gray.data),rgb.file(trans([0,0]),rgb.data),rgb.file(trans([0,0,1,0,0,0]),rgb.data),rgb.file(trans([0,0,0,0,0,0]),palette,rgb.data),rgba.file(trans([0,0,0,0,0,0]),rgba.data),rgb.file(makeChunk('IDAT',rgb.compressed.subarray(0,4)),makeChunk('tEXt',Buffer.from('QA\0gap')),makeChunk('IDAT',rgb.compressed.subarray(4)))]){
   const logo=lib.documentLogo('image/png',imageBytes.toString('base64'));await assert.rejects(s.saveLocalDocumentTemplate(base,{...draft(),logo}),/декодировать логотип PNG/);assert.deepEqual(await s.exportBackup(3),before);
  }
  let expected=base;for(const imageBytes of [gray.file(trans([0,0]),gray.data),rgb.file(palette,trans([0,0,0,0,0,0]),rgb.data),rgb.file(makeChunk('IDAT',rgb.compressed.subarray(0,4)),makeChunk('IDAT',rgb.compressed.subarray(4)))]){
   const logo=lib.documentLogo('image/png',imageBytes.toString('base64')),saved=await s.saveLocalDocumentTemplate(expected,{...draft(),logo});expected=lib.documentTemplate(saved.state.workspace!);assert.equal(expected.logo?.data,logo.data);
  }assert.equal(expected.revision,3);
 }finally{s.close();}
});
