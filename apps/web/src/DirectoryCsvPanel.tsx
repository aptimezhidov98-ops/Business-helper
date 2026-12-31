import {useLayoutEffect,useMemo,useRef,useState} from 'react';
import {CSV_MAX_BYTES,IMPORT_FIELDS,FIELD_LABELS,emptyImportConfig,tableRows,mappingFitsTable,
 previewDirectoryImport,resolveImportSelection,createAppendPlan,encodeMappingTemplate,decodeMappingTemplate,
 type Delimiter,type ImportConfig,type ImportField,type ImportPreview,type ImportDecision,type CatalogDefaults,type ResolvedImportRow} from './directory-csv.ts';
import {openDirectoryTable,selectCsvDelimiter,selectDirectorySheet,applyDirectoryTemplate,prepareDirectoryDownload,type DirectoryTableSource} from './directory-tabular.ts';
import {DirectoryImportConflictError,type DirectoryAppendPlan,type DirectoryKind} from './directory-store.ts';
import type {LocalStore} from './local-store.ts';
import {CATALOG_KIND_LABELS,PRICE_MODE_LABELS,directoryFields,type DirectoryEntry} from './directory-view.ts';
import {UNITS} from './order-view.ts';

type Props={kind:DirectoryKind;businessId:string;store:LocalStore;parentBusy:boolean;isParentBusy:()=>boolean;
 onBusy:(busy:boolean)=>void;onChanged:()=>void;onClose:()=>void};
const PAGE_SIZE=30;
function saveFile(data:string|Uint8Array<ArrayBuffer>,name:string,type:string){
 const url=URL.createObjectURL(new Blob([data],{type})),link=document.createElement('a');
 link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const errorText=(error:unknown)=>error instanceof Error?error.message:'Операция не подтверждена.';
function clipped(value:string){return value.length>100?value.slice(0,100)+'…':value;}

export function DirectoryCsvPanel({kind,businessId,store,parentBusy,isParentBusy,onBusy,onChanged,onClose}:Props){
 const [source,setSource]=useState<DirectoryTableSource|null>(null);
 const [config,setConfig]=useState<ImportConfig>(()=>emptyImportConfig(kind,';'));
 const [templateLoaded,setTemplateLoaded]=useState(false),[preview,setPreview]=useState<ImportPreview|null>(null);
 const [decisions,setDecisions]=useState<Record<number,ImportDecision>>({}),[mergeQueries,setMergeQueries]=useState<Record<number,string>>({}),[preparedPlan,setPreparedPlan]=useState<DirectoryAppendPlan|null>(null),[pending,setPending]=useState<DirectoryAppendPlan|null>(null);
 const [page,setPage]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState(''),[success,setSuccess]=useState('');
 const working=useRef(false),mounted=useRef(true);
 // A source operation owns this mounted panel until it completes. Closing or
 // remounting (e.g. after a restore) cannot deliver a late result to a new panel.
 useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const blocked=()=>!mounted.current||working.current||isParentBusy();
 const disabled=parentBusy||busy,locked=disabled||pending!==null;
 const title=kind==='client'?'Клиенты':'Товары и услуги';
 const table=source?.table??null,rows=table?tableRows(table):null,mappingValid=table?mappingFitsTable(config,table):false;
 function clearPreview(){setPreview(null);setDecisions({});setMergeQueries({});setPreparedPlan(null);setPage(0);setSuccess('');}
 function resetSource(){setSource(null);setConfig(current=>({...current,hasHeader:null}));clearPreview();}
 function applySelection(next:{source:DirectoryTableSource|null;config:ImportConfig;error:string}){
  if(!mounted.current)return;clearPreview();setSource(next.source);setConfig(next.config);setError(next.error);
 }
 async function run(work:()=>Promise<void>){
  if(blocked())return;
  working.current=true;onBusy(true);setBusy(true);setError('');
  try{await work();}catch(e){if(mounted.current)setError(errorText(e));}
  finally{working.current=false;if(mounted.current){setBusy(false);onBusy(false);}}
 }
 async function fileChosen(file:File|undefined){
  if(!file||pending)return;
  await run(async()=>{
   resetSource();
   if(file.size>CSV_MAX_BYTES)throw new Error('Файл больше 2 МиБ.');
   const bytes=new Uint8Array(await file.arrayBuffer());
   if(!mounted.current)return;
   applySelection(await openDirectoryTable(file.name,bytes,config,templateLoaded));
  });
 }
 function chooseDelimiter(value:Delimiter|''){
  if(blocked()||pending||source?.format!=='csv')return;
  setTemplateLoaded(false);
  applySelection(selectCsvDelimiter(source,value,config,false));
 }
 function chooseSheet(value:string){
  if(blocked()||pending||source?.format!=='xlsx')return;
  applySelection(selectDirectorySheet(source,value,config,templateLoaded));
 }
 function changeHeader(value:string){
  if(blocked()||pending||!table)return;
  clearPreview();setError('');setConfig({...config,hasHeader:value===''?null:value==='true'});
 }
 function mapField(field:ImportField,value:string){
  if(blocked()||pending)return;
  const mapping={...config.mapping};
  if(value==='')delete mapping[field];else mapping[field]=Number(value);
  clearPreview();setError('');setConfig({...config,mapping});
 }
 function defaults(patch:CatalogDefaults){
  if(blocked()||pending)return;
  const next={...config.defaults,...patch};for(const key of Object.keys(next) as (keyof CatalogDefaults)[])if(next[key]===undefined)delete next[key];
  clearPreview();setError('');setConfig({...config,defaults:next});
 }
 async function loadTemplate(file:File|undefined){
  if(!file||pending)return;
  await run(async()=>{
   clearPreview();
   if(file.size>8192)throw new Error('Шаблон сопоставления слишком большой.');
   const next=decodeMappingTemplate(await file.text(),kind);
   if(!mounted.current)return;
   const selection=applyDirectoryTemplate(source,next);
   setTemplateLoaded(true);applySelection(selection);
   if(!selection.error)setSuccess('Схема загружена. Проверьте столбцы перед импортом.');
  });
 }
 async function makePreview(){
  if(!table||!mappingValid||config.hasHeader===null||pending||blocked())return;
  await run(async()=>{
   clearPreview();
   const snapshot=await store.readDirectorySnapshot(kind);
   if(!mounted.current)return;
   if(snapshot.businessId!==businessId)throw new DirectoryImportConflictError();
   setPreview(previewDirectoryImport(snapshot,table,config));
  });
 }
 async function commit(plan:DirectoryAppendPlan){
  if(blocked())return;
  setPending(plan);
  let changed=false;
  await run(async()=>{
   try{
    const result=await store.appendDirectoryImport(plan);
    if(!mounted.current)return;
    const updated=plan.commands.filter(command=>command.expectedRevision!==null).length,replaced=plan.commands.filter(command=>command.replace===true).length;
    setPending(null);resetSource();setSuccess(result.replayed?'Сохранение уже было подтверждено. Записей: '+result.count+'.':replaced?'Добавлено: '+(result.count-updated)+'. Обновлено: '+(updated-replaced)+'. Заменено: '+replaced+'.':updated?'Добавлено: '+(result.count-updated)+'. Обновлено: '+updated+'.':'Добавлено записей: '+result.count+'.');
    changed=true;
   }catch(e){if(mounted.current&&e instanceof DirectoryImportConflictError){setPending(null);clearPreview();}throw e;}
  });
  if(changed&&mounted.current)onChanged();
 }
 function confirmImport(){
  if(!preview||blocked()||pending)return;
  try{
   const plan=createAppendPlan(preview,decisions);
   if(plan.commands.some(command=>command.replace===true)){
    if(!preparedPlan?.replacementBackup||preparedPlan.snapshot!==plan.snapshot||JSON.stringify(preparedPlan.commands)!==JSON.stringify(plan.commands))throw new Error('Сначала сохраните полную локальную копию для выбранной замены.');
    void commit(preparedPlan);
   }else void commit(plan);
  }catch(e){setError(errorText(e));}
 }
 async function saveReplacementCopy(){
  if(!preview||blocked()||pending||preparedPlan)return;
  try{
   const plan=createAppendPlan(preview,decisions);
   if(!plan.commands.some(command=>command.replace===true))throw new Error('Не выбрана замена.');
   await run(async()=>{
    try{
     const pin=await store.prepareDirectoryReplacementBackup(plan);
     if(!mounted.current)return;
     const saved=await store.readRestoreReserve();
     if(!mounted.current)return;
     if(!saved||JSON.stringify([plan.snapshot.generation,saved])!==pin.currentToken)throw new Error('Не удалось подтвердить сохранённую локальную копию. Карточки не изменены.');
     setPreparedPlan({...plan,replacementBackup:pin});
     setSuccess('Полная предыдущая копия сохранена локально. Карточки не изменены.');
    }catch(e){if(mounted.current&&e instanceof DirectoryImportConflictError)clearPreview();throw e;}
   });
  }catch(e){setError(errorText(e));}
 }
 async function downloadPreviousCopy(){
  if(pending)return;
  await run(async()=>{
   const value=await store.readRestoreReserve();
   if(!mounted.current)return;
   if(!value)throw new Error('Предыдущей локальной копии пока нет.');
   if(value.state.workspace&&value.state.workspace.id!==businessId)throw new DirectoryImportConflictError();
   if(preparedPlan?.replacementBackup&&JSON.stringify([preparedPlan.snapshot.generation,value])!==preparedPlan.replacementBackup.currentToken){
    setPreparedPlan(null);throw new Error('Локальная копия изменилась. Сохраните копию для замены заново.');
   }
   saveFile(JSON.stringify(value),'business-helper-previous-copy.json','application/json');
   setSuccess('Файл предыдущей копии подготовлен к скачиванию.');
  });
 }
 async function exportTable(format:'csv'|'xlsx'){
  if(pending)return;
  await run(async()=>{
   const snapshot=await store.readDirectorySnapshot(kind);
   if(!mounted.current)return;
   if(snapshot.businessId!==businessId)throw new DirectoryImportConflictError();
   const file=await prepareDirectoryDownload(kind,snapshot.entries,format);
   if(!mounted.current)return;
   saveFile(file.data,file.name,file.type);
   setSuccess(format.toUpperCase()+' подготовлен. Записей: '+snapshot.entries.length+'.');
  });
 }
 function close(){
  if(blocked())return;
  if((source||preview||pending)&&!window.confirm('Закрыть табличный импорт и отбросить предпросмотр?'))return;
  onClose();
 }
 function decide(number:number,choice:string){
  if(blocked()||pending)return;
  setPreparedPlan(null);setSuccess('');
  setDecisions(old=>{const next={...old};if(choice)next[number]=choice as ImportDecision;else delete next[number];return next;});
 }
 function batchDecide(kind:'errors'|'duplicates',choice:'skip'|'separate'){
  if(blocked()||pending||!preview)return;
  setPreparedPlan(null);setSuccess('');
  setDecisions(old=>{const next={...old};for(const row of preview.rows)if(old[row.number]!=='merge'&&old[row.number]!=='replace'&&typeof old[row.number]!=='object'&&(kind==='errors'?!!row.error:!row.error&&!!row.duplicates.length))next[row.number]=choice;return next;});
 }
 function chooseTarget(number:number,mode:'merge'|'replace',id:string){
  if(blocked()||pending)return;
  setPreparedPlan(null);setSuccess('');
  setDecisions(old=>({...old,[number]:id?(mode==='replace'?{replaceTargetId:id}:{mergeTargetId:id}):mode}));setError('');
 }
 function targetLabel(entry:DirectoryEntry){
  const detail='phone'in entry?[entry.phone,entry.contact].filter(Boolean).join(' · '):CATALOG_KIND_LABELS[entry.kind]+' · '+UNITS[entry.unit];
  return entry.name+(detail?' · '+detail:'')+' · ID '+entry.id;
 }
 function targetPicker(number:number,mode:'merge'|'replace',decision:ImportDecision|undefined,resolved:ResolvedImportRow|undefined){
  if(!preview)return null;
  const targetId=typeof decision==='object'?('replaceTargetId'in decision?decision.replaceTargetId:decision.mergeTargetId):'',query=mergeQueries[number]??'',term=query.trim().toLocaleLowerCase('ru-RU');
  const proposal=mode==='replace'?resolved?.replace:resolved?.merge;
  const matches=preview.snapshot.entries.filter(entry=>!term||targetLabel(entry).toLocaleLowerCase('ru-RU').includes(term));
  const options=matches.slice(0,40),target=preview.snapshot.entries.find(entry=>entry.id===targetId);
  if(target&&!options.some(entry=>entry.id===target.id))options.unshift(target);
  return <div className="form"><p className={mode==='replace'?'notice':'muted'}>{mode==='replace'?'Будет полностью заменено содержимое одной выбранной карточки. Пустые необязательные поля будут очищены, настройки по умолчанию применены как для новой карточки. ID и история сохранятся.':'Выберите одну карточку. Пустые и несопоставленные поля будут сохранены. Изменения цен могут пересчитать текущую цену каталога, не прошлые заказы.'}</p>
   <label>Поиск цели для строки {number}<input type="search" value={query} disabled={locked} onChange={e=>{if(!blocked()&&!pending)setMergeQueries(old=>({...old,[number]:e.target.value}));}} placeholder="Имя, телефон, ID"/></label>
   <label>Цель {mode==='replace'?'замены':'обновления'} для строки {number}<select value={targetId} disabled={locked} onChange={e=>chooseTarget(number,mode,e.target.value)}><option value="">Выберите карточку</option>{options.map(entry=><option key={entry.id} value={entry.id}>{targetLabel(entry)}</option>)}</select></label>
   {matches.length>40&&<p className="muted">Показано 40 вариантов из {matches.length}. Уточните поиск.</p>}
   {target&&<details><summary>Текущая карточка: {target.name} (версия {target.revision}, ID {target.id})</summary><dl className="directory-fields">{directoryFields(target).map(field=><div key={field.label}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl></details>}
   {proposal&&<div className="notice"><strong>{mode==='replace'?'Полное содержимое выбранной карточки':'Изменения выбранной карточки'} (версия {proposal.before.revision} → {proposal.after.revision})</strong><dl className="directory-fields">{proposal.changes.map(change=><div key={change.label}><dt>{change.label}</dt><dd>Сейчас: {change.before}<br/>После: {change.after}</dd></div>)}</dl></div>}
   {resolved?.error&&<p className="notice error">{resolved.error}</p>}
  </div>;
 }
 const resolution=useMemo(()=>preview?resolveImportSelection(preview,decisions):[],[preview,decisions]);
 const resolvedByRow=new Map(resolution.map(row=>[row.number,row]));
 const errorCount=preview?.rows.filter(row=>row.error).length??0,duplicateCount=preview?.rows.filter(row=>row.duplicates.length).length??0;
 const unresolved=resolution.filter(row=>!!row.error).length,selected=resolution.filter(row=>!!row.command).length;
 const choosingMerge=Object.values(decisions).some(choice=>choice==='merge'||choice==='replace'||typeof choice==='object');
 const updates=resolution.filter(row=>row.command&&row.command.expectedRevision!==null).length,replacements=resolution.filter(row=>row.command?.replace===true).length;
 return <><div className="heading"><div><h1>{title}: импорт и экспорт таблиц</h1><p className="muted">Файлы обрабатываются на этом устройстве. Добавляйте новые карточки, обновляйте отдельные поля или явно заменяйте содержимое выбранной карточки.</p></div><button className="btn secondary" disabled={disabled} onClick={close}>Назад</button></div>
  {error&&<div className="notice error" role="alert">{error}</div>}{success&&<div className="notice" role="status">{success}</div>}
  {pending&&<section className="card"><h2>Проверьте сохранение</h2><p>Повтор той же операции не применит изменения второй раз. При изменении справочника потребуется новый предпросмотр.</p><button className="btn" disabled={disabled} onClick={()=>void commit(pending)}>Повторить ту же операцию</button></section>}
  <section className="card"><h2>Скачать текущий справочник</h2><p className="muted">Только текущие карточки этого справочника (включая неактивные позиции), не резервная копия и не история. Файл может содержать личные данные.</p><p className="muted">CSV защищает телефоны и потенциальные формулы апострофом. XLSX сохраняет текстовые ячейки без дополнительного апострофа.</p><div className="actions"><button className="btn secondary" disabled={locked} onClick={()=>void exportTable('csv')}>Скачать CSV</button><button className="btn secondary" disabled={locked} onClick={()=>void exportTable('xlsx')}>Скачать XLSX</button></div></section>
  <section className="card form"><h2>1. Выберите файл CSV, TSV или XLSX</h2><p className="muted">До 2 МиБ, 1000 строк данных и 80 столбцов. CSV/TSV в UTF-8; Excel — обычный XLSX (без макросов, вложений, внешних ссылок и защиты). Остатки и массовая замена всего справочника пока не поддерживаются.</p>
   <label>Табличный файл<input type="file" accept=".csv,.tsv,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={locked} onChange={e=>{const file=e.target.files?.[0];e.target.value='';void fileChosen(file);}}/></label>
   {source&&<p>{source.name}</p>}
   <label>Загрузить схему сопоставления (JSON)<input type="file" accept=".json,application/json" disabled={locked} onChange={e=>{const file=e.target.files?.[0];e.target.value='';void loadTemplate(file);}}/></label>
   {templateLoaded&&<p className="muted">Используется загруженная схема; проверьте порядок столбцов.</p>}
   {source?.format==='csv'&&<label>Разделитель<select disabled={locked} value={source.delimiter} onChange={e=>chooseDelimiter(e.target.value as Delimiter|'')}><option value="">Выберите</option><option value=";">Точка с запятой (;)</option><option value=",">Запятая (,)</option><option value={'\t'}>Табуляция (TSV)</option></select></label>}
   {source?.format==='xlsx'&&<label>Лист Excel<select disabled={locked} value={source.sheet} onChange={e=>chooseSheet(e.target.value)}><option value="">Выберите видимый лист</option>{source.workbook.visibleSheets.map(name=><option key={name} value={name}>{name}</option>)}</select></label>}
  </section>
  {table&&rows&&<section className="card form"><h2>2. Проверьте столбцы</h2>
   <label>Первая строка содержит заголовки<select value={config.hasHeader===null?'':String(config.hasHeader)} disabled={locked} onChange={e=>changeHeader(e.target.value)}><option value="">Не определено — выберите</option><option value="true">Да, заголовки</option><option value="false">Нет, данные</option></select></label>
   <p className="muted">Укажите, являются ли данные первой строки заголовками, даже при загрузке схемы. Предложенные соответствия можно изменить. Повторяющиеся или неизвестные названия требуют ручного выбора. Лишние столбцы (в том числе внешние коды) не сохраняются.</p>
   {source?.format==='xlsx'&&<p className="muted">Формулы, ошибки Excel и неоднозначные числа в сопоставленных полях блокируют строку. Несопоставленные столбцы игнорируются. Для телефонов и кодов используйте текст; потерянные при вводе в Excel нули не угадываются.</p>}
   {!mappingValid&&<p className="notice error">В схеме есть столбцы, которых нет в этой таблице. Выберите доступные столбцы или явно не сопоставляйте поле.</p>}
   {IMPORT_FIELDS[kind].map(field=><label key={field}>{FIELD_LABELS[field]}{field==='name'?' (обязательно)':''}<select value={config.mapping[field]??''} disabled={locked} onChange={e=>mapField(field,e.target.value)}><option value="">Не сопоставлять</option>{config.mapping[field]!==undefined&&config.mapping[field]!>=rows[0].length&&<option value={config.mapping[field]} disabled>Столбец {config.mapping[field]!+1} отсутствует</option>}{rows[0].map((cell,i)=><option key={i} value={i}>Столбец {i+1}: {source?.format==='xlsx'&&source.table?.kinds[0]?.[i]==='issue'?'(ошибка ячейки)':clipped(cell)||'(пусто)'}{!config.hasHeader?' (первая строка)':''}</option>)}</select></label>)}
   {kind==='catalog'&&<><h2>Значения по умолчанию для пустых полей</h2><p className="muted">Для новых записей и полной замены. Пустая цена и себестоимость означают неизвестное значение, а не ноль. При обновлении пустые поля сохраняют прежние значения.</p>
    <label>Вид позиции<select value={config.defaults.itemKind??''} disabled={locked} onChange={e=>defaults({itemKind:(e.target.value||undefined) as CatalogDefaults['itemKind']})}><option value="">Не задан</option>{Object.entries(CATALOG_KIND_LABELS).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
    <label>Единица<select value={config.defaults.unit??''} disabled={locked} onChange={e=>defaults({unit:(e.target.value||undefined) as CatalogDefaults['unit']})}><option value="">Не задана</option>{Object.entries(UNITS).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
    <label>Активность<select value={config.defaults.active===undefined?'':String(config.defaults.active)} disabled={locked} onChange={e=>defaults({active:e.target.value===''?undefined:e.target.value==='true'})}><option value="">Не задана</option><option value="true">Активна</option><option value="false">Неактивна</option></select></label>
    <label>Способ расчёта цены<select value={config.defaults.priceMode??''} disabled={locked} onChange={e=>defaults({priceMode:(e.target.value||undefined) as CatalogDefaults['priceMode']})}><option value="">Не задан</option>{Object.entries(PRICE_MODE_LABELS).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
   </>}
   <div className="actions"><button className="btn secondary" disabled={locked||!mappingValid||config.hasHeader===null} onClick={()=>{if(blocked())return;try{saveFile(encodeMappingTemplate(config),'directory-mapping.json','application/json');}catch(e){setError(errorText(e));}}}>Скачать схему (без записей)</button><button className="btn" disabled={locked||!mappingValid||config.hasHeader===null} onClick={()=>void makePreview()}>Предпросмотр</button></div>
  </section>}
  {preview&&<section className="card"><h2>3. Проверьте записи</h2><p>Всего: {preview.rows.length}. Выбрано: {selected}. {choosingMerge?'Ошибок добавления':'Ошибок'}: {errorCount}. Возможных совпадений: {duplicateCount}. Не выбрано действий: {unresolved}.</p>
   <p className="muted">Совпадение имени или телефона — только подсказка. Обновление или замена требуют выбора конкретной карточки и подтверждения; прежние заказы и история остаются. Массовые действия не отменяют выбранные обновления и замены.</p>
   <div className="actions">{errorCount>0&&<button className="btn secondary" disabled={locked} onClick={()=>batchDecide('errors','skip')}>{choosingMerge?'Пропустить остальные ошибочные':'Пропустить все ошибочные'}</button>}{duplicateCount>0&&<><button className="btn secondary" disabled={locked} onClick={()=>batchDecide('duplicates','skip')}>{choosingMerge?'Пропустить остальные совпадающие':'Пропустить все совпадающие'}</button><button className="btn secondary" disabled={locked} onClick={()=>batchDecide('duplicates','separate')}>{choosingMerge?'Создать отдельные для остальных совпадений':'Создать отдельные для всех совпадений'}</button></>}</div>
   {preview.rows.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE).map(row=>{
    const decision=decisions[row.number],action=typeof decision==='object'?('replaceTargetId'in decision?'replace':'merge'):decision??(row.error||row.duplicates.length?'':'include');
    const canMerge=!!row.merge&&preview.snapshot.entries.length>0,canReplace=!!row.command&&!row.error&&preview.snapshot.entries.length>0;
    return <article key={row.number} className="directory-match"><h2>Строка {row.number}</h2>
    {row.entry?<dl className="directory-fields">{directoryFields(row.entry).map(field=><div key={field.label}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl>:<p className="notice error">{canMerge?'Добавление: ':''}{row.error}{canMerge?' Можно выбрать существующую карточку и проверить обновление.':''}</p>}
    {!!row.duplicates.length&&<div className="notice"><strong>Возможные совпадения (до пяти примеров)</strong>{row.duplicates.map((label,i)=><p key={i}>{label}</p>)}</div>}
    <label>Действие для строки {row.number}<select value={action} disabled={locked} onChange={e=>decide(row.number,e.target.value)}>{(row.error||row.duplicates.length)&&<option value="">Выберите действие</option>}{!row.error&&<option value={row.duplicates.length?'separate':'include'}>{row.duplicates.length?'Создать отдельную запись':'Добавить'}</option>}{canMerge&&<option value="merge">Обновить существующую карточку</option>}{canReplace&&<option value="replace">Заменить содержимое карточки</option>}<option value="skip">Пропустить</option></select></label>
    {(action==='merge'||action==='replace')&&targetPicker(row.number,action,decision,resolvedByRow.get(row.number))}
   </article>;})}
   <div className="actions"><button className="btn secondary" disabled={page===0} onClick={()=>setPage(value=>Math.max(0,value-1))}>Предыдущие строки</button><span>Страница {page+1} из {Math.ceil(preview.rows.length/PAGE_SIZE)}</span><button className="btn secondary" disabled={(page+1)*PAGE_SIZE>=preview.rows.length} onClick={()=>setPage(value=>value+1)}>Следующие строки</button></div>
   {replacements>0&&<div className="notice"><h2>Копия перед заменой</h2>
    <p>Перед заменой сохраните полную локальную копию. Новая копия заменит единственную предыдущую локальную копию, если она есть. При необходимости скачайте предыдущую заранее. Сохранение копии не меняет карточки.</p>
    <div className="actions"><button className="btn secondary" disabled={locked} onClick={()=>void downloadPreviousCopy()}>{preparedPlan?'Скачать сохранённую копию':'Скачать предыдущую копию'}</button><button className="btn secondary" disabled={locked||unresolved>0||!!preparedPlan} onClick={()=>void saveReplacementCopy()}>Сохранить локальную копию перед заменой</button></div>
    {preparedPlan&&<p><strong>Копия сохранена на устройстве.</strong> Доступна также в Настройки → Резервная копия → Скачать предыдущую копию. Скачивание не подтверждено. Можно отдельно подтвердить замену; при изменении данных потребуется новая копия.</p>}
   </div>}
   <button className="btn" disabled={locked||unresolved>0||selected===0||(replacements>0&&!preparedPlan)} onClick={confirmImport}>{replacements?'Подтвердить замену: '+replacements+', обновлений '+(updates-replacements)+', новых '+(selected-updates):updates?'Сохранить: новых '+(selected-updates)+', обновлений '+updates:'Добавить выбранные записи ('+selected+')'}</button>
  </section>}
 </>;
}
