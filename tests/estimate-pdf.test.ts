import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {calculateEstimate} from '../packages/domain/src/estimate.ts';

const lib=await import('../apps/web/src/estimate-pdf.ts').catch(e=>{if((e as NodeJS.ErrnoException).code==='ERR_MODULE_NOT_FOUND'&&String(e).includes('/estimate-pdf.ts'))return null;throw e;});
const base={businessId:'biz',id:'estimate-doc',revision:4,name:'Смета (кавычки) <QA> — ёлка'};
const material={id:'tile',zone:'=Кухня',label:'+Плитка _x0041_',kind:'material',unit:'m2',quantityMilli:2400,reserveBasisPoints:1000,packageQuantityMilli:1500,rate:{amount:150001,basisQuantityMilli:1500}} as const;
const work={id:'work',zone:'=Кухня',label:'@Укладка',kind:'labor',unit:'m2',quantityMilli:2400,rate:{amount:70001,basisQuantityMilli:1000}} as const;

async function pdf(input:ReturnType<typeof calculateEstimate>,seller='QA Мастерская'){
 assert.ok(lib&&typeof lib.exportEstimatePdf==='function','Скачивание должно формировать настоящий PDF из сохранённой сметы.');
 const font=new Uint8Array(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));
 const raw=lib.exportEstimatePdf(input,seller,font);
 assert.ok(raw instanceof Uint8Array&&raw.byteLength>1000);
 // jsPDF emits ordinary uncompressed page content and a ToUnicode map so
 // these portable tests can check actual PDF text without a second library.
 const document=Buffer.from(raw).toString('latin1');
 assert.match(document,/^%PDF-1\.[3-7]/);assert.match(document,/\/FontFile2\b/);assert.match(document,/\/ToUnicode\b/);
 const crossref=Number(document.match(/startxref\s+(\d+)\s+%%EOF/)?.[1]);assert.ok(crossref>0&&document.slice(crossref,crossref+4)==='xref');
 assert.doesNotMatch(document,/\/JavaScript\b|\/OpenAction\s+<<|\/EmbeddedFiles\b/);
 const pages=(document.match(/\/Type \/Page\b/g)??[]).length;
 assert.ok(pages>0);
 const map=new Map<string,string>();
 for(const block of document.matchAll(/\d+\s+beginbfchar\s+([\s\S]*?)endbfchar/g))for(const m of block[1].matchAll(/<([0-9a-f]{4})>\s*<([0-9a-f]+)>/gi)){
  const hex=m[2];let value='';for(let i=0;i<hex.length;i+=4)value+=String.fromCharCode(parseInt(hex.slice(i,i+4),16));map.set(m[1].toLowerCase(),value);
 }
 assert.ok(map.size>0,'Missing embedded Unicode map');
 const text:string[]=[];
 for(const m of document.matchAll(/<([0-9a-f]+)>\s+Tj\b/gi)){
  const glyphs=m[1];assert.equal(glyphs.length%4,0);let line='';for(let i=0;i<glyphs.length;i+=4){const glyph=glyphs.slice(i,i+4).toLowerCase();assert.ok(map.has(glyph),'Unmapped glyph in PDF text: '+glyph);line+=map.get(glyph);}text.push(line);
 }
 return {raw,pages,text:text.join('\n')};
}

test('actual estimate PDF embeds readable Cyrillic, exact selected version, zones, packs and both sums',async()=>{
 const snapshot=calculateEstimate({...base,lines:[material,work]});
 const result=await pdf(snapshot);
 assert.ok(result.pages>=1);
 for(const expected of [base.name,'QA Мастерская','estimate-doc','Версия 4','=Кухня','+Плитка _x0041_','@Укладка','2,64 м²','3 м²','2 упак.','2 640,02 ₽','3 000,02 ₽','1 680,02 ₽','4 320,04 ₽','4 680,04 ₽','Итог сметы: закупка + работы','Ориентировочная смета'])assert.ok(result.text.includes(expected),expected+' missing');
});

test('unknown is explicit, zero and exact high kopecks survive PDF generation',async()=>{
 const snapshot=calculateEstimate({...base,lines:[{...material,rate:{amount:null,basisQuantityMilli:1500}},{...work,rate:{amount:0,basisQuantityMilli:1000}}]});
 const result=await pdf(snapshot);
 for(const text of ['Неизвестно','0,00 ₽','Известный подытог','неизвестных ставок: 1'])assert.ok(result.text.includes(text),text+' missing');
 const huge=calculateEstimate({...base,lines:[{...work,quantityMilli:1000,rate:{amount:Number.MAX_SAFE_INTEGER,basisQuantityMilli:1000}}]});
 assert.ok((await pdf(huge)).text.includes('90 071 992 547 409,91 ₽'));
});

test('multipage PDF wraps long fields without dropping the final rows or zone totals',async()=>{
 const long='ДлиннаяСтрока'.repeat(13);
 const input=calculateEstimate({...base,name:'Многостраничная смета',lines:Array.from({length:100},(_,i)=>({...work,id:'r'+i,zone:'Зона '+i,label:'Позиция '+i+' '+long+' конец'+i}))});
 const result=await pdf(input);
 assert.ok(result.pages>5&&result.pages<100);
 for(let i=0;i<100;i++){assert.ok(result.text.includes('Позиция '+i+' '));assert.ok(result.text.includes('конец'+i));assert.ok(result.text.includes('Зона '+i));}
 assert.ok(result.text.replace(/\s/g,'').includes(long));
 assert.match(result.text,/Страница 1\b/);
 assert.ok(result.text.includes('Страница '+result.pages));
});

test('PDF reports an unsupported glyph rather than silently losing text; font load failure is explicit',async()=>{
 assert.ok(lib);
 const font=new Uint8Array(await readFile(new URL('../apps/web/src/assets/NotoSans-Regular.ttf',import.meta.url)));
 const snapshot=calculateEstimate({...base,name:'Смета 😀',lines:[work]});
 assert.throws(()=>lib.exportEstimatePdf(snapshot,'QA',font),/U\+1F600.*XLSX/);
 const fetchOriginal=globalThis.fetch;try{globalThis.fetch=async()=>new Response(null,{status:404});await assert.rejects(lib.loadEstimatePdfFont(),/локальный шрифт PDF/);}
 finally{globalThis.fetch=fetchOriginal;}
});
