import {test} from 'node:test';
import assert from 'node:assert/strict';
import {calculateEstimate} from '../packages/domain/src/estimate.ts';
import {fakePrintWindow} from './print-window.ts';
const lib=await import('../apps/web/src/estimate-document.ts').catch(e=>{if((e as NodeJS.ErrnoException).code==='ERR_MODULE_NOT_FOUND'&&String(e).includes('/estimate-document.ts'))return null;throw e;});
const material={id:'tile',zone:'=Кухня',label:'<img src=x onerror=alert(1)> Плитка',kind:'material',unit:'m2',quantityMilli:2400,reserveBasisPoints:1000,packageQuantityMilli:1500,rate:{amount:150001,basisQuantityMilli:1500}} as const;
const work={id:'work',zone:'=Кухня',label:'Укладка',kind:'labor',unit:'m2',quantityMilli:2400,rate:{amount:70001,basisQuantityMilli:1000}} as const;
const base={businessId:'biz',id:'estimate-doc',revision:4,name:'Смета — ёлка'};
test('estimate requests actual isolated browser printing of the selected saved version, exact details, literal text and long printable rows',()=>{
 assert.ok(lib&&typeof lib.printEstimateDocument==='function','Separate estimate print renderer must exist.');
 const long='ДлиннаяСтрока'.repeat(13);
 const input=calculateEstimate({...base,lines:[material,work,...Array.from({length:998},(_,i)=>({...work,id:'r'+i,zone:'Зона '+i,label:long+' END-'+i,rate:{amount:0,basisQuantityMilli:1000}}))]});
 const host=fakePrintWindow(),previous=Object.getOwnPropertyDescriptor(globalThis,'window');Object.defineProperty(globalThis,'window',{configurable:true,value:host.window});
 try{
  lib.printEstimateDocument(input,'QA Мастерская');assert.equal(host.frames.length,1);
  const frame=host.frames[0];assert.equal(frame.printCalls,1);assert.equal(frame.focusCalls,1);assert.match(frame.target.title,/Смета.*версия 4/);
  const actual=host.text(frame.target.body);
  for(const item of [base.name,'QA Мастерская','estimate-doc','Версия 4','=Кухня','<img src=x onerror=alert(1)> Плитка','2,64 м²','3 м²','2 упак.','2 640,02 ₽','3 000,02 ₽','1 680,02 ₽','4 320,04 ₽','4 680,04 ₽','Итог сметы: закупка + работы','Итоги по зонам','Ориентировочная смета'])assert.ok(actual.includes(item),item);
  const ends=[...actual.matchAll(/\bEND-(\d+)\b/g)].map(m=>Number(m[1]));assert.deepEqual(ends,Array.from({length:998},(_,i)=>i));
  for(let i=0;i<998;i++)assert.ok(actual.includes('Зона '+i));
  assert.ok(actual.includes(long));
  const css=host.text(frame.target.head);assert.match(css,/@page\s*\{/);assert.match(css,/overflow-wrap\s*:\s*anywhere/);assert.match(css,/break-inside\s*:\s*avoid/);
  function tags(n:typeof frame.target.body):string[]{return [n.tag,...n.children.flatMap(tags)];}
  assert.ok(!tags(frame.target.body).includes('img')&&!tags(frame.target.body).includes('script'),'User text must never become HTML nodes');
  frame.after?.();assert.equal(frame.removed,1);
 }finally{if(previous)Object.defineProperty(globalThis,'window',previous);else Reflect.deleteProperty(globalThis,'window');}
});
test('estimate print preserves unknown vs zero and propagates print errors without claiming completion',()=>{
 assert.ok(lib);
 const input=calculateEstimate({...base,lines:[{...material,rate:{amount:null,basisQuantityMilli:1500}},{...work,rate:{amount:0,basisQuantityMilli:1000}}]});
 const host=fakePrintWindow(),previous=Object.getOwnPropertyDescriptor(globalThis,'window');Object.defineProperty(globalThis,'window',{configurable:true,value:host.window});
 try{
  lib.printEstimateDocument(input,'QA');const text=host.text(host.frames[0].target.body);
  assert.match(text,/Ставка: Неизвестно за 1,5 м²/);assert.match(text,/Ставка: 0,00 ₽ за 1 м²/);assert.match(text,/Известный подытог: 0,00 ₽/);assert.match(text,/неизвестных ставок: 1/);
  host.failPrint();assert.throws(()=>lib.printEstimateDocument(input,'QA'),/Печать недоступна/);assert.equal(host.frames[1].printCalls,0);assert.equal(host.frames[1].removed,1);
 }finally{if(previous)Object.defineProperty(globalThis,'window',previous);else Reflect.deleteProperty(globalThis,'window');}
});
