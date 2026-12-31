import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';
import {setImmediate as tick} from 'node:timers/promises';
import {transformWithOxc} from 'vite';
import {isValidElement} from 'react';
import {IDBFactory} from 'fake-indexeddb';
import {openLocalStore} from '../apps/web/src/local-store.ts';
import {createWorkspace,createDemoState,type Workspace} from '../packages/domain/src/workspace.ts';
import {appendDocumentTemplate,documentLogo,documentTemplate,documentTemplateDraft,defaultDocumentTemplate,type DocumentTemplate,type DocumentTemplateDraft} from '../packages/domain/src/document-template.ts';
import {readDocumentLogo} from '../apps/web/src/document-branding.ts';
const PNG='iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGOQs4n6/5+BAYxAxH8APuIHruq2P/cAAAAASUVORK5CYII=';
async function loadPanel(){const url=new URL('../apps/web/src/DocumentTemplateSettings.tsx',import.meta.url),{code}=await transformWithOxc(await readFile(url,'utf8'),fileURLToPath(url),{jsx:{runtime:'automatic'}});const hooks=registerHooks({resolve(specifier,ctx,next){return ctx.parentURL===url.href&&specifier==='react'?{url:import.meta.url,shortCircuit:true}:next(specifier,ctx);},load(u,ctx,next){return u===url.href?{format:'module',source:code,shortCircuit:true}:next(u,ctx);}});try{return (await import('../apps/web/src/DocumentTemplateSettings.tsx')).DocumentTemplateSettings;}finally{hooks.deregister();}}
type Slot={value?:unknown;deps?:readonly unknown[];cleanup?:()=>void};let slots:Slot[]=[],index=0,effects:(()=>void)[]=[];
function slot():Slot{return slots[index++]??(slots[index-1]={});}
export function useState<T>(initial:T){const current=slot();if(!Object.hasOwn(current,'value'))current.value=initial;return [current.value,(next:T|((previous:T)=>T))=>{current.value=typeof next==='function'?(next as (previous:T)=>T)(current.value as T):next;}];}
export function useRef<T>(initial:T){const current=slot();return current.value??(current.value={current:initial});}
export function useLayoutEffect(effect:()=>void|(()=>void),deps:readonly unknown[]){const current=slot();if(!current.deps||deps.some((value,i)=>!Object.is(value,current.deps![i]))||deps.length!==current.deps.length){current.deps=deps;effects.push(()=>{current.cleanup?.();const cleanup=effect();current.cleanup=typeof cleanup==='function'?cleanup:undefined;});}}
type Node={type:unknown;props:Record<string,unknown>};
function nodes(v:unknown):Node[]{if(Array.isArray(v))return v.flatMap(nodes);if(!isValidElement<Record<string,unknown>>(v))return [];return [v,...nodes(v.props.children)];}
function text(v:unknown):string{return typeof v==='string'?v:typeof v==='number'?String(v):Array.isArray(v)?v.map(text).join(''):isValidElement<Record<string,unknown>>(v)?text(v.props.children):'';}
let visible:Node[]=[],component:()=>unknown;
function render(){index=0;effects=[];visible=nodes(component());for(const effect of effects)effect();}
function button(label:string){return visible.find(n=>n.type==='button'&&text(n.props.children)===label);}
function click(label:string){const n=button(label);assert.ok(n,label);assert.notEqual(n.props.disabled,true);(n.props.onClick as ()=>void)();render();}
function field(label:string,tag:string){const n=visible.find(n=>n.type==='label'&&text(n.props.children).startsWith(label));const f=n&&nodes(n.props.children).find(n=>n.type===tag);assert.ok(f,label);return f;}
function change(label:string,tag:string,value:unknown){const f=field(label,tag);assert.notEqual(f.props.disabled,true);(f.props.onChange as (e:{target:unknown})=>void)({target:{value}});render();}
async function until(fn:()=>boolean){const end=Date.now()+3000;do{render();if(fn())return;await tick();}while(Date.now()<end);assert.fail(visible.map(n=>text(n.props.children)).join(' | ').slice(0,2000));}
const has=(label:string)=>visible.some(n=>text(n.props.children).includes(label));
test('actual settings only save explicitly, decode local logo before accepting, reuse prior revision and retire cross-scope file/submit callbacks',async()=>{
 const Panel=await loadPanel(),factory=new IDBFactory(),s=await openLocalStore(factory,'template-ui'),peer=await openLocalStore(factory,'template-ui');await s.updateState(w=>createWorkspace(w,'biz','QA','retail'));const baseline=await s.exportBackup(3);let workspace:Workspace=baseline.state.workspace!,demo=false,calls=0,decodeCalls=0,hold=false,release:()=>void=()=>{},gate=Promise.resolve(),broken=false;
 class QAImage{src='';complete=false;naturalWidth=0;naturalHeight=0;async decode(){decodeCalls++;if(hold)await gate;if(broken)throw Error('decode refused');this.complete=true;this.naturalWidth=2;this.naturalHeight=2;}}
 Object.assign(globalThis,{window:{Image:QAImage}});slots=[];
 component=()=>Panel({workspace,disabled:false,demo,onSave:async(expected:DocumentTemplate,draft:DocumentTemplateDraft)=>{calls++;workspace=(await s.saveLocalDocumentTemplate(expected,draft)).state.workspace!;return true;}});
 const file=new File([Buffer.from(PNG,'base64')],'logo.png',{type:'image/png'}),upload=()=>{const f=field('Логотип PNG/JPEG','input');(f.props.onChange as (e:{target:unknown})=>void)({target:{files:[file],value:'x'}});render();};
 try{
  render();click('Настроить оформление');change('Реквизиты продавца','textarea','ИНН QA');change('Цвет акцента','input','#226644');change('Дополнительный заголовок','input','QA Счёт');change('Вид документа','select','act');change('Дополнительный текст продавца','textarea','QA Акт');assert.equal(calls,0);assert.deepEqual(await s.exportBackup(3),baseline);
  broken=true;upload();await until(()=>has('Не удалось декодировать логотип'));assert.ok(!visible.some(n=>n.type==='img'));assert.equal(decodeCalls,1);
  broken=false;hold=true;gate=new Promise<void>(ok=>{release=ok;});upload();await until(()=>decodeCalls===2);assert.equal(button('Сохранить оформление')?.props.disabled,true);release();hold=false;await until(()=>visible.some(n=>n.type==='img')&&!button('Сохранить оформление')?.props.disabled);assert.equal(calls,0);assert.deepEqual(await s.exportBackup(3),baseline);
  const trigger=button('Сохранить оформление')!.props.onClick as ()=>void;trigger();trigger();await until(()=>has('Текущая версия: 1')&&!!button('Настроить оформление'));assert.equal(calls,1);const v1=documentTemplate(workspace);assert.equal(v1.logo?.data,PNG);assert.equal(v1.documents.invoice.subtitle,'QA Счёт');assert.equal(v1.documents.act.extra,'QA Акт');
  click('Настроить оформление');change('Взять за основу версию','select','0');assert.ok(!visible.some(n=>n.type==='img'));change('Реквизиты продавца','textarea','ИНН новый');click('Сохранить оформление');await until(()=>has('Текущая версия: 2')&&!!button('Настроить оформление'));assert.equal(calls,2);assert.deepEqual(documentTemplate(workspace,1),v1);assert.equal(documentTemplate(workspace).logo,null);
  click('Настроить оформление');change('Взять за основу версию','select','1');assert.ok(visible.some(n=>n.type==='img'));const oldSave=button('Сохранить оформление')!.props.onClick as ()=>void;
  hold=true;gate=new Promise<void>(ok=>{release=ok;});upload();await until(()=>decodeCalls===3);const third=await peer.saveLocalDocumentTemplate(documentTemplate(workspace),{logo:null,accent:null,requisites:'Другой редактор',documents:documentTemplate(workspace).documents});workspace=third.state.workspace!;render();release();hold=false;await until(()=>has('Оформление изменилось')&&!!button('Загрузить актуальную версию'));oldSave();await tick();assert.equal(calls,2);assert.equal(documentTemplate(workspace).revision,3);click('Загрузить актуальную версию');assert.ok(!visible.some(n=>n.type==='img'));assert.equal(field('Реквизиты продавца','textarea').props.value,'Другой редактор');
  demo=true;workspace=createDemoState().workspace!;render();assert.ok(!button('Сохранить оформление')&&!button('Настроить оформление'));
 }finally{release();for(const item of slots)item.cleanup?.();Reflect.deleteProperty(globalThis,'window');s.close();peer.close();}
});

const LOGO_FIXTURES={"png":"iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGOQs4n6/5+BAYxAxH8APuIHruq2P/cAAAAASUVORK5CYII=","jpeg":"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDzqiiivjj+kT//2Q==","pngBad":"iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVQAAGOQs4n6/5+BAYxAxH8APuIHrtE1QUAAAAAASUVORK5CYII=","jpegBad":"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAIDASIAAhEBAxEB/8QAHwD/////////////////////AAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDzqiiivjj+kT//2Q==","indexed":"iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQMAAABIeJ9nAAAABlBMVEX/AAAA/wDSh+9xAAAAAXRSTlMAQObYZgAAAAxJREFUeJxjcGByAAABCACDGIaLzgAAAABJRU5ErkJggg==","progressive":"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wgARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUAQEAAAAAAAAAAAAAAAAAAAAE/9oADAMBAAIQAxAAAAGaCT//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAEFAn//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/AX//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/AX//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAY/An//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/IX//2gAMAwEAAgADAAAAEAf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/EH//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/EH//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EH//2Q=="} as const;

function fileLogo(data:string,mime:'image/png'|'image/jpeg'){return new File([Buffer.from(data,'base64')],mime==='image/png'?'qa.png':'qa.jpg',{type:mime});}
// The native Android case confirmed a permissive Image.decode() accepting a
// CRC-valid PNG with an invalid zlib header. The mock models that specific
// boundary; strict compressed-byte validation still runs on actual bytes.
class TolerantImage{src='';complete=false;naturalWidth=0;naturalHeight=0;async decode(){this.complete=true;this.naturalWidth=2;this.naturalHeight=2;}}
async function withTolerantDecoder<T>(run:()=>Promise<T>){const old=Object.getOwnPropertyDescriptor(globalThis,'window');Object.defineProperty(globalThis,'window',{configurable:true,value:{Image:TolerantImage}});try{return await run();}finally{if(old)Object.defineProperty(globalThis,'window',old);else Reflect.deleteProperty(globalThis,'window');}}

test('logo upload rejects exact native CRC-valid corrupt PNG even when platform image decoder accepts it',async()=>{
 await withTolerantDecoder(async()=>{
  const data=LOGO_FIXTURES.pngBad,mime='image/png';
  assert.deepEqual([documentLogo(mime,data).width,documentLogo(mime,data).height],[2,2]);
  await assert.rejects(readDocumentLogo(fileLogo(data,mime)),/Не удалось декодировать логотип PNG/);
 });
});

test('logo upload rejects impossible JPEG Huffman table count even if platform image decoder accepts it',async()=>{
 await withTolerantDecoder(async()=>{
  const data=LOGO_FIXTURES.jpegBad,mime='image/jpeg';
  assert.deepEqual([documentLogo(mime,data).width,documentLogo(mime,data).height],[2,2]);
  await assert.rejects(readDocumentLogo(fileLogo(data,mime)),/Не удалось декодировать логотип JPEG/);
 });
});

test('logo upload accepts bounded RGBA and indexed-alpha PNG and baseline and progressive JPEG',async()=>{
 await withTolerantDecoder(async()=>{
  for(const [data,mime] of [[LOGO_FIXTURES.png,'image/png'],[LOGO_FIXTURES.indexed,'image/png'],[LOGO_FIXTURES.jpeg,'image/jpeg'],[LOGO_FIXTURES.progressive,'image/jpeg']] as const){
   assert.deepEqual(await readDocumentLogo(fileLogo(data,mime)),documentLogo(mime,data));
  }
 });
});

test('actual settings keep previous draft logo and workspace unchanged after rejected native corrupt upload',async()=>{
 const Panel=await loadPanel(),factory=new IDBFactory(),s=await openLocalStore(factory,'template-native-corrupt');await s.updateState(w=>createWorkspace(w,'biz','QA','retail'));const baseline=await s.exportBackup(3);let calls=0;
 try{await withTolerantDecoder(async()=>{
  slots=[];component=()=>Panel({workspace:baseline.state.workspace!,disabled:false,demo:false,onSave:async()=>{calls++;return false;}});
  const upload=(data:string,mime:'image/png'|'image/jpeg')=>{const f=field('Логотип PNG/JPEG','input');(f.props.onChange as (e:{target:unknown})=>void)({target:{files:[fileLogo(data,mime)],value:'x'}});render();};
  const image=()=>visible.find(n=>n.type==='img')?.props.src;
  render();click('Настроить оформление');upload(LOGO_FIXTURES.png,'image/png');await until(()=>image()==='data:image/png;base64,'+LOGO_FIXTURES.png);
  upload(LOGO_FIXTURES.pngBad,'image/png');await until(()=>has('Не удалось декодировать логотип PNG')||image()==='data:image/png;base64,'+LOGO_FIXTURES.pngBad);
  assert.equal(image(),'data:image/png;base64,'+LOGO_FIXTURES.png);assert.ok(has('Не удалось декодировать логотип PNG'));
  assert.equal(button('Сохранить оформление')?.props.disabled,false);
  assert.equal(calls,0);assert.deepEqual(await s.exportBackup(3),baseline);
 });}finally{for(const item of slots)item.cleanup?.();s.close();}
});

test('malformed first-header JPEG table cannot enter saved or restored templates despite tolerant image decode',async()=>{
 const store=await openLocalStore(new IDBFactory(),'template-native-bad-jpeg-storage');await store.updateState(w=>createWorkspace(w,'biz','QA','retail'));const before=await store.exportBackup(3);
 try{await withTolerantDecoder(async()=>{
  const base=defaultDocumentTemplate('biz'),logo=documentLogo('image/jpeg',LOGO_FIXTURES.jpegBad),proposed={...documentTemplateDraft(base),logo};
  await assert.rejects(store.saveLocalDocumentTemplate(base,proposed),/Не удалось декодировать логотип JPEG/);
  const profile=appendDocumentTemplate(before.state.workspace!,base,proposed)!;
  const settings={formatVersion:1 as const,state:{...before.state,workspace:{...before.state.workspace!,documentTemplates:profile}}};
  await assert.rejects(store.previewBackup(settings),/Не удалось декодировать логотип JPEG/);
  await assert.rejects(store.restoreBackup(settings,before.revision),/Не удалось декодировать логотип JPEG/);
  assert.deepEqual(await store.exportBackup(3),before);
 });}finally{store.close();}
});
