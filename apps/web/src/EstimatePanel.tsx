import {PlanningSaveControl} from './PlanningSaveControl.tsx';
import {SavedDocumentsPanel} from './SavedDocumentsPanel.tsx';
import type {DocumentTemplate} from '../../../packages/domain/src/document-template.ts';
import {documentBranding,brandingLines,logoUrl,prepareDocumentLogo,sameDocumentTemplate} from './document-branding.ts';
import {useEffect,useLayoutEffect,useRef,useState,type FormEvent} from 'react';
import {formatMoney} from '../../../packages/domain/src/money.ts';
import type {EstimateSnapshot,EstimateLine,EstimateUnit} from '../../../packages/domain/src/estimate.ts';
import type {KnownCost} from '../../../packages/domain/src/costing.ts';
import type {LocalStore} from './local-store.ts';
import {formatQuantity} from './order-view.ts';
import {COSTING_CHANNEL} from './costing-view.ts';
import {ESTIMATE_UNITS,makeEstimateForm,makeEstimateRow,previewEstimate,captureEstimate,estimateFormCurrent,estimateReceiptStatus,sameEstimate,type EstimateForm,type EstimateRowForm,type EstimateAttempt} from './estimate-view.ts';

type Props={store:LocalStore|null;businessId:string;businessName:string;documentTemplate?:DocumentTemplate;demo:boolean;parentBusy:boolean;isParentBusy:()=>boolean;onInteractionState:(dirty:boolean,busy:boolean)=>void;onWorkspaceChanged?:()=>void};
const err=(e:unknown)=>e instanceof Error?e.message:'Не удалось получить смету.';
const money=(n:number|null)=>n===null?'Неизвестно':formatMoney(n);
const qty=(n:number,u:EstimateUnit)=>formatQuantity(n)+' '+ESTIMATE_UNITS[u];
function amount(label:string,cost:KnownCost){return <div><span>{label}</span><strong>{money(cost.amount)}</strong>{cost.unknownCount>0&&<p className="muted">Известный подытог: {formatMoney(cost.knownSubtotal)} · Неизвестных ставок: {cost.unknownCount}.</p>}</div>;}
function totals(s:EstimateSnapshot){return <><div className="order-metrics">{amount('Материалы по расходу с запасом',s.result.materials.consumption)}{amount('Материалы к закупке',s.result.materials.purchase)}{amount('Работы',s.result.labor.purchase)}{amount('Всего по расходу с запасом и работам',s.result.consumption)}{amount('Итог сметы: закупка + работы',s.result.purchase)}</div>
 {s.result.zones.map(z=><div key={z.zone} className="order-line-view"><strong>{z.zone}</strong><p>По расходу и работам: {money(z.consumption.amount)} · К закупке и работам: {money(z.purchase.amount)}{z.purchase.amount===null?' (известный подытог '+formatMoney(z.purchase.knownSubtotal)+')':''}</p></div>)}
 <p className="muted">Ориентировочная смета, не официальная проектно-сметная документация. Закупка округляется вверх отдельно по каждой самостоятельной строке; одинаковые названия автоматически не объединяются. Склад, заказы и деньги не изменяются.</p></>;}
function lineResult(row:EstimateLine){return row.kind==='material'?<div className="notice"><p>Чистый расход: {qty(row.quantityMilli,row.unit)} · С запасом: {row.requiredQuantity.replace('.',',')} {ESTIMATE_UNITS[row.unit]}.</p><p>К закупке: <strong>{qty(row.purchaseQuantityMilli,row.unit)}</strong>{row.packages!==null?' · '+row.packages+' упак.':''}.</p><p>По расходу с запасом: {money(row.consumptionCost)} · Закупка: {money(row.purchaseCost)}.</p></div>:<p>Работы: {qty(row.quantityMilli,row.unit)} · {money(row.purchaseCost)}.</p>;}
function verifiedHistory(rows:readonly EstimateSnapshot[],id:string,businessId:string){if(!rows.length||rows.some((s,i)=>s.businessId!==businessId||s.id!==id||s.formatVersion!==2||s.revision!==i))throw new Error('История сметы не подтверждена.');return rows;}

export function EstimatePanel({store,businessId,businessName,documentTemplate,demo,parentBusy,isParentBusy,onInteractionState,onWorkspaceChanged}:Props){
 const [savedOpen,setSavedOpen]=useState(false);
 const [list,setList]=useState<readonly EstimateSnapshot[]|null>(null),[history,setHistory]=useState<readonly EstimateSnapshot[]|null>(null),[selected,setSelected]=useState<string|null>(null),[revision,setRevision]=useState<number|null>(null);
 const [exportGeneration,setExportGeneration]=useState(0),exportScope=useRef(0);
 const [form,setForm]=useState<EstimateForm|null>(null),[pending,setPending]=useState<EstimateAttempt|null>(null),[busy,setBusy]=useState(false),[loading,setLoading]=useState(!demo),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const templateKey=JSON.stringify(documentTemplate??null),branding=documentBranding(businessId,'estimate',documentTemplate);
 const ctx=useRef({store,businessId,businessName,demo,templateKey});ctx.current={store,businessId,businessName,demo,templateKey};
 // A temporary scope change retires both captured handlers and an in-flight
 // readonly export even if the same name/selection comes back. Other saved
 // estimate actions keep their existing sequence and recovery logic.
 useLayoutEffect(()=>{setExportGeneration(++exportScope.current);},[store,businessId,businessName,demo,parentBusy,templateKey]);
 const active=useRef<typeof ctx.current|null>(null),seq=useRef(0),queued=useRef(false),busyRef=useRef(false),channel=useRef<BroadcastChannel|null>(null);
 const listRef=useRef<readonly EstimateSnapshot[]|null>(null),historyRef=useRef<readonly EstimateSnapshot[]|null>(null),selectedRef=useRef<string|null>(null),revisionRef=useRef<number|null>(null),formRef=useRef<EstimateForm|null>(null),pendingRef=useRef<EstimateAttempt|null>(null);
 function current(){const a=active.current,c=ctx.current;return !!a&&!demo&&!c.demo&&a.store===store&&a.businessId===businessId&&c.store===store&&c.businessId===businessId;}
 function idle(){return current()&&!isParentBusy()&&!busyRef.current&&!pendingRef.current;}
 function acceptList(v:readonly EstimateSnapshot[]|null){listRef.current=v;setList(v);}
 function acceptHistory(v:readonly EstimateSnapshot[]|null){historyRef.current=v;setHistory(v);}
 function select(id:string|null,rev:number|null=null){selectedRef.current=id;revisionRef.current=rev;setSelected(id);setRevision(rev);acceptHistory(null);}
 function edit(v:EstimateForm|null){formRef.current=v;setForm(v);if(!busyRef.current&&!pendingRef.current)onInteractionState(!!v,false);}
 function attempt(v:EstimateAttempt|null){pendingRef.current=v;setPending(v);}
 async function refresh(){
  if(!current())return;if(busyRef.current||isParentBusy()){queued.current=true;return;}queued.current=false;
  const request=++seq.current;acceptList(null);setLoading(true);
  try{
   if(!store)throw new Error('Локальные данные недоступны.');const rows=await store.listLocalEstimates();if(!current()||request!==seq.current)return;
   if(rows.some(s=>s.businessId!==businessId||s.formatVersion!==2)||new Set(rows.map(s=>s.id)).size!==rows.length)throw new Error('Сметы относятся к другому бизнесу.');
   const id=selectedRef.current;if(id){const latest=rows.find(s=>s.id===id);if(!latest)throw new Error('Выбранная смета недоступна.');
    // A restored archive can replace an earlier revision while retaining
    // byte-identical latest data. Re-read the selected history on refresh.
    const versions=verifiedHistory(await store.readLocalEstimateVersions(id),id,businessId);
    if(!current()||request!==seq.current||selectedRef.current!==id)return;
    if(!sameEstimate(versions.at(-1)??null,latest))throw new Error('История сметы изменилась. Обновите список.');acceptHistory(versions);
    if(!versions.some(v=>v.revision===revisionRef.current)){revisionRef.current=latest.revision;setRevision(latest.revision);setNotice('Выбранная версия недоступна. Показана последняя сохранённая версия.');}
   }
   acceptList(rows);setError('');
  }catch(e){if(current()&&request===seq.current){acceptList(null);acceptHistory(null);setError(err(e));}}
  finally{if(current()&&request===seq.current)setLoading(false);}
 }
 useEffect(()=>{
  active.current={store,businessId,businessName,demo,templateKey};setSavedOpen(false);seq.current++;queued.current=false;busyRef.current=false;setBusy(false);attempt(null);edit(null);select(null);acceptList(null);setError('');setNotice('');
  if(demo){setLoading(false);return()=>{active.current=null;seq.current++;};}
  const own='BroadcastChannel'in window?new BroadcastChannel(COSTING_CHANNEL):null,workspace='BroadcastChannel'in window?new BroadcastChannel('business-helper-local'):null;channel.current=own;
  if(own)own.onmessage=e=>{if(e.data?.businessId===businessId)void refresh();};if(workspace)workspace.onmessage=()=>void refresh();
  const focus=()=>void refresh();window.addEventListener('focus',focus);void refresh();
  return()=>{active.current=null;seq.current++;own?.close();workspace?.close();channel.current=null;window.removeEventListener('focus',focus);};
 },[store,businessId,demo]);
 useEffect(()=>{if(!parentBusy&&queued.current&&!busyRef.current)void refresh();},[parentBusy]);
 useLayoutEffect(()=>{onInteractionState(!!form||!!pending,busy||!!pending);return()=>onInteractionState(false,false);},[form,pending,busy]);
 useEffect(()=>{const warn=(e:BeforeUnloadEvent)=>{if(formRef.current||pendingRef.current||busyRef.current){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[]);
 function open(row:EstimateSnapshot){if(!idle()||formRef.current||selectedRef.current||!listRef.current?.includes(row))return;select(row.id,row.revision);setNotice('');void refresh();}
 function back(id:string){if(!idle()||selectedRef.current!==id||formRef.current)return;seq.current++;select(null);setError('');setNotice('');if(!listRef.current)void refresh();}
 function newForm(){if(!idle()||!listRef.current||selectedRef.current||formRef.current)return;edit(makeEstimateForm());setNotice('');setError('');}
 function newVersion(row:EstimateSnapshot){if(!idle()||formRef.current||selectedRef.current!==row.id||revisionRef.current!==row.revision||!historyRef.current||!sameEstimate(historyRef.current.at(-1)??null,row)||!sameEstimate(listRef.current?.find(s=>s.id===row.id)??null,row))return;edit(makeEstimateForm(row));setNotice('');setError('');}
 function change(f:EstimateForm,update:(value:EstimateForm)=>EstimateForm){if(!idle()||formRef.current!==f)return;edit(update(f));setNotice('');setError('');}
 function changeRow(f:EstimateForm,id:string,patch:Partial<EstimateRowForm>){change(f,v=>({...v,lines:v.lines.map(row=>row.id===id?{...row,...patch}:row)}));}
 function cancel(f:EstimateForm){if(!idle()||formRef.current!==f||!window.confirm('Отменить несохранённую смету?'))return;edit(null);setError('');setNotice('');}
 function begin(){
  if(!current()||isParentBusy()||busyRef.current)return null;busyRef.current=true;onInteractionState(true,true);setBusy(true);setError('');setNotice('');setLoading(false);return ++seq.current;
 }
 function running(request:number){return current()&&request===seq.current;}
 function end(request:number,reload:boolean){if(!running(request))return;busyRef.current=false;setBusy(false);onInteractionState(!!formRef.current||!!pendingRef.current,!!pendingRef.current);if(reload||queued.current)void refresh();}
 function saved(a:EstimateAttempt,message:string){attempt(null);edit(null);select(a.snapshot.id,a.snapshot.revision);setNotice(message);try{channel.current?.postMessage({businessId});}catch{}}
 async function execute(a:EstimateAttempt){
  if(pendingRef.current)return;const request=begin();if(request===null)return;attempt(a);let committed=false;
  try{if(!store)throw new Error('Локальные данные недоступны.');const value=await store.saveLocalEstimate(a.input,a.expected,a.opId);if(!sameEstimate(value,a.snapshot))throw new Error('Сохранённая версия сметы не совпала.');if(running(request)){saved(a,'Версия '+value.revision+' сохранена на устройстве.');committed=true;}}
  catch(e){if(running(request))setError(err(e));}finally{end(request,committed);}
 }
 async function review(a:EstimateAttempt){
  if(pendingRef.current!==a)return;const request=begin();if(request===null)return;let checked=false;
  try{if(!store)throw new Error('Локальные данные недоступны.');const result=estimateReceiptStatus(await store.exportBackup('full'),a);if(!running(request))return;checked=true;if(result==='committed')saved(a,'Версия уже была сохранена. Повтор не нужен.');else{attempt(null);if(result==='absent')setNotice('Операция не записана. Проверьте актуальные поля.');else setNotice('Сохранение не подтверждено: найдена другая запись или история с этим идентификатором. Проверьте актуальную смету.');}}
  catch(e){if(running(request))setError(err(e));}finally{end(request,checked);}
 }
 function exportSelection(s:EstimateSnapshot){
  return current()&&exportGeneration===exportScope.current&&ctx.current.businessName===businessName&&ctx.current.templateKey===templateKey&&selectedRef.current===s.id&&revisionRef.current===s.revision&&!formRef.current&&!!listRef.current&&historyRef.current?.find(v=>v.revision===s.revision)===s;
 }
 function beginEstimateSave(s:EstimateSnapshot){
  if(!idle()||!exportSelection(s))return null;const request=begin();if(request===null)return null;
  return {valid:()=>running(request)&&exportSelection(s),end:()=>end(request,false)};
 }
 async function exportDocument(s:EstimateSnapshot,format:'XLSX'|'CSV'|'PDF'|'PRINT'){
  if(!idle()||!exportSelection(s))return;const request=begin();if(request===null)return;let reload=false;
  try{
   if(!store)throw new Error('Локальные данные недоступны.');
   let encode:((snapshot:EstimateSnapshot,name:string,template?:DocumentTemplate)=>Uint8Array|string)|null=null,print:((snapshot:EstimateSnapshot,name:string,template?:DocumentTemplate,logo?:HTMLImageElement|null)=>void)|null=null,logo:HTMLImageElement|null=null;
   if(format==='XLSX'){const {exportEstimateXlsx}=await import('./directory-xlsx.ts');encode=exportEstimateXlsx;}
   else if(format==='CSV'){const {exportEstimateCsv}=await import('./planning-csv.ts');encode=exportEstimateCsv;}
   else if(format==='PDF'){const {exportEstimatePdf,loadEstimatePdfFont}=await import('./estimate-pdf.ts');const font=await loadEstimatePdfFont();encode=(snapshot,name,template)=>exportEstimatePdf(snapshot,name,font,template);}
   else{const {printEstimateDocument}=await import('./estimate-document.ts');print=printEstimateDocument;if(branding?.logo)logo=await prepareDocumentLogo(branding.logo);}
   if(!running(request))return;
   if(!exportSelection(s)||isParentBusy()){setNotice((format==='PRINT'?'Печать отменена':'Скачивание отменено')+': выбранная версия, название или оформление бизнеса изменились.');return;}
   // Observe the exact saved version and current seller together, once,
   // after loading the writer. No await between proof and local download.
   const observed=await store.readLocalEstimateDocumentSnapshot(s.id,s.revision);
   if(!running(request))return;
   if(!exportSelection(s)||isParentBusy()){setNotice((format==='PRINT'?'Печать отменена':'Скачивание отменено')+': выбранная версия, название или оформление бизнеса изменились.');return;}
   if(observed.businessId!==businessId||observed.businessName!==businessName||!sameEstimate(observed.estimate,s)||!sameDocumentTemplate(observed.documentTemplate,documentTemplate)){
    reload=true;if(!sameDocumentTemplate(observed.documentTemplate,documentTemplate))onWorkspaceChanged?.();setNotice('Актуальность сметы не подтверждена. Откройте актуальную версию перед '+(format==='PRINT'?'печатью':'скачиванием')+'.');return;
   }
   if(print){print(s,observed.businessName,observed.documentTemplate,logo);setNotice('Печать запрошена. Если диалог не открылся, скачайте PDF. Физическая печать не подтверждена.');return;}
   if(!encode)throw new Error('Формат документа недоступен.');
   const bytes=encode(s,observed.businessName,observed.documentTemplate),name=s.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').trim().slice(0,80)||'Смета';
   const url=URL.createObjectURL(new Blob([typeof bytes==='string'?bytes:new Uint8Array(bytes).buffer],{type:format==='PDF'?'application/pdf':format==='CSV'?'text/csv;charset=utf-8':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
   try{const link=document.createElement('a');link.href=url;link.download=name+' — версия '+s.revision+'.'+format.toLowerCase();document.body.append(link);try{link.click();}finally{link.remove();}}
   finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
   setNotice(format+' сформирован: версия '+s.revision+'. Проверьте загрузки браузера.');
  }catch(e){if(running(request))setError(err(e));}finally{end(request,reload);}
 }
 function submit(e:FormEvent,f:EstimateForm){e.preventDefault();if(!idle()||formRef.current!==f)return;try{void execute(captureEstimate(f,listRef.current,businessId,crypto.randomUUID()));}catch(e){setError(err(e));}}
 if(demo)return <><div className="heading"><h1>Документы</h1></div><section className="card">Сметы сохраняются в локальном бизнесе. Демо не читает и не записывает реальные данные.</section></>;
 if(!current())return <><h1>Документы</h1><p role="status">Загружаем сметы…</p></>;
 if(savedOpen)return <SavedDocumentsPanel store={store} businessId={businessId} demo={demo} parentBusy={parentBusy} isParentBusy={isParentBusy} onBack={()=>setSavedOpen(false)}/>;
 const locked=parentBusy||busy||!!pending,shown=history?.find(s=>s.revision===revision)??null,latest=history?.at(-1)??null;
 const alerts=<>{error&&<div className="notice error" role="alert">{error}</div>}{notice&&<div className="notice" role="status">{notice}</div>}{pending&&<section className="card"><h2>Проверьте сохранение сметы</h2><p>Результат сохранения не подтверждён. Сверка не создаёт вторую версию.</p><button className="btn secondary" disabled={parentBusy||busy} onClick={()=>void review(pending)}>Сверить сохранение</button></section>}{loading&&<p role="status">Проверяем актуальные версии…</p>}{!loading&&!list&&!pending&&<button className="btn secondary" disabled={locked} onClick={()=>void refresh()}>Повторить загрузку</button>}</>;
 if(form){
  let preview:EstimateSnapshot|null=null,previewError='';try{preview=previewEstimate(form,businessId);}catch(e){previewError=err(e);}
  const stale=list!==null&&!estimateFormCurrent(form,list,businessId);
  return <><div className="heading"><div><h1>{form.base?'Новая версия сметы':'Новая смета'}</h1><p className="muted">Материалы, упаковки и работы по зонам.</p></div></div>{alerts}{stale&&<p className="notice error">Версия сметы изменилась. Закройте действие и откройте актуальную смету.</p>}
   <section className="card"><form className="form" onSubmit={e=>submit(e,form)}>
    <label>Название сметы<input required maxLength={200} disabled={locked} value={form.name} onChange={e=>change(form,f=>({...f,name:e.target.value}))}/></label>
    {form.lines.map((row,i)=><fieldset className="order-line-form" key={row.id} disabled={locked}><legend>Строка {i+1}</legend>
     <label>Вид строки<select disabled={locked} value={row.kind} onChange={e=>changeRow(form,row.id,{kind:e.target.value as EstimateRowForm['kind']})}><option value="material">Материал</option><option value="labor">Работа</option></select></label>
     <label>Зона<input value={row.zone} maxLength={200} required disabled={locked} onChange={e=>changeRow(form,row.id,{zone:e.target.value})}/></label>
     <label>Название позиции<input value={row.label} maxLength={200} required disabled={locked} onChange={e=>changeRow(form,row.id,{label:e.target.value})}/></label>
     <div className="order-field-grid"><label>Количество по норме<input inputMode="decimal" value={row.quantity} required disabled={locked} onChange={e=>changeRow(form,row.id,{quantity:e.target.value})}/></label><label>Единица<select value={row.unit} disabled={locked} onChange={e=>changeRow(form,row.id,{unit:e.target.value as EstimateUnit})}>{Object.entries(ESTIMATE_UNITS).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></label></div>
     {row.kind==='material'&&<div className="order-field-grid"><label>Запас, %<input inputMode="decimal" value={row.reserve} required disabled={locked} onChange={e=>changeRow(form,row.id,{reserve:e.target.value})}/></label><label>Размер упаковки, {ESTIMATE_UNITS[row.unit]} (необязательно)<input inputMode="decimal" value={row.pack} disabled={locked} onChange={e=>changeRow(form,row.id,{pack:e.target.value})}/></label></div>}
     <div className="order-field-grid"><label>Ставка, ₽ (пусто — неизвестно)<input inputMode="decimal" value={row.rate} disabled={locked} onChange={e=>changeRow(form,row.id,{rate:e.target.value})}/></label><label>Количество в ставке, {ESTIMATE_UNITS[row.unit]}<input inputMode="decimal" value={row.basis} required disabled={locked} onChange={e=>changeRow(form,row.id,{basis:e.target.value})}/></label></div>
     {preview&&lineResult(preview.lines[i])}<button type="button" className="btn secondary" disabled={locked||form.lines.length===1} onClick={()=>change(form,f=>({...f,lines:f.lines.filter(l=>l.id!==row.id)}))}>Удалить строку</button>
    </fieldset>)}
    <button type="button" className="btn secondary" disabled={locked||form.lines.length>=1000} onClick={()=>change(form,f=>({...f,lines:[...f.lines,makeEstimateRow(crypto.randomUUID(),f.lines.at(-1)?.zone)]}))}>+ Добавить строку</button>
    <div className="notice"><h2>Предварительный расчёт</h2>{preview?totals(preview):<p>{previewError}</p>}</div>
    <div className="actions"><button type="submit" className="btn" disabled={locked||loading||!list||stale||!preview}>Сохранить версию</button><button type="button" className="btn secondary" disabled={locked} onClick={()=>cancel(form)}>Отмена</button></div>
   </form></section></>;
 }
 if(selected)return <><div className="heading"><div><h1>{shown?.name??'Смета'}</h1>{shown&&<p className="muted">Версия {shown.revision} · Смета материалов и работ</p>}</div><button className="btn secondary" disabled={locked} onClick={()=>back(selected)}>К списку</button></div>{alerts}
  {list&&shown&&latest&&<><section className="card"><label>Версия сметы<select disabled={locked} value={String(shown.revision)} onChange={e=>{if(idle()&&selectedRef.current===selected&&historyRef.current?.some(s=>s.revision===Number(e.target.value))){revisionRef.current=Number(e.target.value);setRevision(revisionRef.current);setNotice('');setError('');}}}>{history?.map(s=><option key={s.revision} value={s.revision}>{s.revision}{s.revision===latest.revision?' — последняя':''}</option>)}</select></label><p>{shown.revision===latest.revision?'Сохранённая версия неизменна. Изменения создают новую версию.':'Историческая версия · только просмотр.'}</p><button className="btn" disabled={locked||loading||shown.revision!==latest.revision} onClick={()=>newVersion(shown)}>Новая версия из последней</button><button className="btn secondary" disabled={locked||loading} onClick={()=>void exportDocument(shown,'XLSX')}>Скачать XLSX</button><button className="btn secondary" disabled={locked||loading} onClick={()=>void exportDocument(shown,'CSV')}>Скачать CSV</button><button className="btn secondary" disabled={locked||loading} onClick={()=>void exportDocument(shown,'PDF')}>Скачать PDF</button><button className="btn secondary" disabled={locked||loading} onClick={()=>void exportDocument(shown,'PRINT')}>Печать</button><PlanningSaveControl store={store} selection={shown} scope={JSON.stringify([businessId,businessName,templateKey])} input={{kind:'estimate',document:{estimate:shown,businessName,...(documentTemplate?{template:documentTemplate}:{})}}} disabled={locked||loading} begin={()=>beginEstimateSave(shown)}/></section>
  {branding&&<section className="card"><h2>Оформление документа</h2>{branding.accent&&<div aria-hidden="true" style={{height:4,background:branding.accent,marginBottom:8}}/>}{branding.logo&&<img alt="Логотип документа" src={logoUrl(branding.logo)} style={{maxWidth:160,maxHeight:100,objectFit:'contain'}}/>}<pre className="order-document-text">{brandingLines(branding).join('\n')}</pre><p className="muted">Текущее оформление применяется при выгрузке выбранной версии сметы. Расчёт не изменяется.</p></section>}<section className="card"><h2>Итог сметы</h2>{totals(shown)}</section><section className="card"><h2>Материалы и работы</h2>{shown.lines.map(row=><div key={row.id} className="order-line-view"><strong>{row.zone} · {row.label}</strong>{lineResult(row)}<p className="muted">Ставка: {money(row.rate.amount)} за {qty(row.rate.basisQuantityMilli,row.unit)}.</p></div>)}</section></>}
 </>;
 return <><div className="heading"><div><h1>Документы</h1><p className="muted">Сметы материалов и работ</p></div><div className="actions"><button className="btn secondary" disabled={locked||loading} onClick={()=>void refresh()}>Обновить</button><button className="btn" disabled={locked||loading||!list} onClick={newForm}>Новая смета</button><button className="btn secondary" disabled={locked} onClick={()=>{if(idle()&&!selectedRef.current&&!formRef.current)setSavedOpen(true);}}>Сохранённые документы</button></div></div>{alerts}
  {list&&(list.length?<div className="grid card-grid">{list.map(s=><article key={s.id} className="card"><h2>{s.name}</h2><p className="muted">Смета · версия {s.revision}</p><p>Итог сметы: <strong>{money(s.result.purchase.amount)}</strong></p><button className="btn secondary" disabled={locked} onClick={()=>open(s)}>Открыть</button></article>)}</div>:<section className="card">Смет пока нет. Создайте расчёт материалов и работ.</section>)}
 </>;
}
