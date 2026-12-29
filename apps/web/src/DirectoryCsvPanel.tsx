import {useRef,useState} from 'react';
import {CSV_MAX_BYTES,IMPORT_FIELDS,FIELD_LABELS,parseDirectoryTable,guessDelimiter,emptyImportConfig,proposeDirectoryMapping,
 previewDirectoryImport,createAppendPlan,encodeMappingTemplate,decodeMappingTemplate,exportDirectoryCsv,
 type Delimiter,type ImportConfig,type ImportField,type ImportPreview,type ImportDecision,type CatalogDefaults} from './directory-csv.ts';
import {DirectoryImportConflictError,type DirectoryAppendPlan,type DirectoryKind} from './directory-store.ts';
import type {LocalStore} from './local-store.ts';
import {CATALOG_KIND_LABELS,PRICE_MODE_LABELS,directoryFields} from './directory-view.ts';
import {UNITS} from './order-view.ts';

type Props={kind:DirectoryKind;businessId:string;store:LocalStore;parentBusy:boolean;isParentBusy:()=>boolean;
 onBusy:(busy:boolean)=>void;onChanged:()=>void;onClose:()=>void};
const PAGE_SIZE=30;
function saveFile(text:string,name:string,type:string){
 const url=URL.createObjectURL(new Blob([text],{type})),link=document.createElement('a');
 link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
const errorText=(error:unknown)=>error instanceof Error?error.message:'Операция не подтверждена.';
function clipped(value:string){return value.length>100?value.slice(0,100)+'…':value;}

export function DirectoryCsvPanel({kind,businessId,store,parentBusy,isParentBusy,onBusy,onChanged,onClose}:Props){
 const [raw,setRaw]=useState<Uint8Array|null>(null),[filename,setFilename]=useState(''),[table,setTable]=useState<string[][]|null>(null);
 const [config,setConfig]=useState<ImportConfig>(()=>emptyImportConfig(kind,';'));
 const [delimiter,setDelimiter]=useState<Delimiter|''>('');
 const [templateLoaded,setTemplateLoaded]=useState(false),[preview,setPreview]=useState<ImportPreview|null>(null);
 const [decisions,setDecisions]=useState<Record<number,ImportDecision>>({}),[pending,setPending]=useState<DirectoryAppendPlan|null>(null);
 const [page,setPage]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState(''),[success,setSuccess]=useState('');
 const working=useRef(false);
 const blocked=()=>working.current||isParentBusy();
 const disabled=parentBusy||busy,locked=disabled||pending!==null;
 const title=kind==='client'?'Клиенты':'Товары и услуги';
 function clearPreview(){setPreview(null);setDecisions({});setPage(0);setSuccess('');}
 function resetSource(){setRaw(null);setTable(null);setFilename('');setConfig(current=>({...current,hasHeader:null}));clearPreview();}
 async function run(work:()=>Promise<void>){
  if(blocked())return;
  working.current=true;onBusy(true);setBusy(true);setError('');
  try{await work();}catch(e){setError(errorText(e));}
  finally{working.current=false;setBusy(false);onBusy(false);}
 }
 function parse(source:Uint8Array,next:ImportConfig,keepMapping:boolean){
  setTable(null);clearPreview();setDelimiter(next.delimiter);
  const rows=parseDirectoryTable(source,next.delimiter);
  setConfig(proposeDirectoryMapping(next,rows[0],keepMapping));
  setTable(rows);
 }
 async function fileChosen(file:File|undefined){
  if(!file||pending)return;
  await run(async()=>{
   resetSource();setDelimiter('');
   if(file.size>CSV_MAX_BYTES)throw new Error('Файл больше 2 МиБ.');
   const source=new Uint8Array(await file.arrayBuffer());setRaw(source);setFilename(file.name);
   if(templateLoaded){parse(source,config,true);return;}
   const guessed=guessDelimiter(source);
   if(guessed===null){
    setConfig(emptyImportConfig(kind,';'));
    setError('Не удалось однозначно определить разделитель. Выберите его вручную.');return;
   }
   parse(source,emptyImportConfig(kind,guessed),false);
  });
 }
 function chooseDelimiter(value:Delimiter|''){
  if(blocked()||pending||!raw)return;
  clearPreview();setError('');setTable(null);setDelimiter(value);setConfig(current=>({...current,hasHeader:null}));setTemplateLoaded(false);
  if(!value)return;
  try{parse(raw,{...config,delimiter:value},false);}catch(e){setError(errorText(e));}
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
   if(file.size>8192)throw new Error('Шаблон сопоставления слишком большой.');
   const next=decodeMappingTemplate(await file.text(),kind);
   setConfig(next);setTemplateLoaded(true);clearPreview();setDelimiter(next.delimiter);
   if(raw)parse(raw,next,true);
   setSuccess('Схема загружена. Проверьте столбцы перед импортом.');
  });
 }
 async function makePreview(){
  if(!table||config.hasHeader===null||pending||blocked())return;
  await run(async()=>{
   clearPreview();
   const snapshot=await store.readDirectorySnapshot(kind);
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
    setPending(null);resetSource();setSuccess(result.replayed?'Сохранение уже было подтверждено. Записей: '+result.count+'.':'Добавлено записей: '+result.count+'.');
    changed=true;
   }catch(e){if(e instanceof DirectoryImportConflictError){setPending(null);clearPreview();}throw e;}
  });
  if(changed)onChanged();
 }
 function confirmImport(){
  if(!preview||blocked()||pending)return;
  try{void commit(createAppendPlan(preview,decisions));}catch(e){setError(errorText(e));}
 }
 async function exportCsv(){
  if(pending)return;
  await run(async()=>{
   const snapshot=await store.readDirectorySnapshot(kind);
   if(snapshot.businessId!==businessId)throw new DirectoryImportConflictError();
   saveFile(exportDirectoryCsv(kind,snapshot.entries),kind==='client'?'clients.csv':'catalog.csv','text/csv;charset=utf-8');
   setSuccess('CSV подготовлен. Записей: '+snapshot.entries.length+'.');
  });
 }
 function close(){
  if(blocked())return;
  if((raw||preview||pending)&&!window.confirm('Закрыть табличный импорт и отбросить предпросмотр?'))return;
  onClose();
 }
 function decide(number:number,choice:string){
  if(blocked()||pending)return;
  setDecisions(old=>{const next={...old};if(choice)next[number]=choice as ImportDecision;else delete next[number];return next;});
 }
 function batchDecide(kind:'errors'|'duplicates',choice:'skip'|'separate'){
  if(blocked()||pending||!preview)return;
  setDecisions(old=>{const next={...old};for(const row of preview.rows)if(kind==='errors'?!!row.error:!row.error&&!!row.duplicates.length)next[row.number]=choice;return next;});
 }
 const errorCount=preview?.rows.filter(row=>row.error).length??0,duplicateCount=preview?.rows.filter(row=>row.duplicates.length).length??0;
 const unresolved=preview?.rows.filter(row=>(row.error||row.duplicates.length)&&!decisions[row.number]).length??0;
 const selected=preview?.rows.filter(row=>!row.error&&decisions[row.number]!=='skip'&&(!row.duplicates.length||decisions[row.number]==='separate')).length??0;
 return <><div className="heading"><div><h1>{title}: импорт и экспорт CSV</h1><p className="muted">Файлы обрабатываются на этом устройстве. Добавляются только новые записи.</p></div><button className="btn secondary" disabled={disabled} onClick={close}>Назад</button></div>
  {error&&<div className="notice error" role="alert">{error}</div>}{success&&<div className="notice" role="status">{success}</div>}
  {pending&&<section className="card"><h2>Проверьте сохранение</h2><p>Повтор той же операции не добавит записи второй раз. При изменении справочника потребуется новый предпросмотр.</p><button className="btn" disabled={disabled} onClick={()=>void commit(pending)}>Повторить ту же операцию</button></section>}
  <section className="card"><h2>Скачать текущий справочник</h2><p className="muted">CSV содержит только текущие карточки этого справочника (включая неактивные позиции), не резервную копию и не историю. Телефоны и потенциальные формулы защищены апострофом для табличных программ. Файл может содержать личные данные.</p><button className="btn secondary" disabled={locked} onClick={()=>void exportCsv()}>Скачать CSV</button></section>
  <section className="card form"><h2>1. Выберите файл CSV или TSV</h2><p className="muted">UTF-8, до 2 МиБ, 1000 строк данных и 80 столбцов. Excel, остатки, слияние и замена пока не поддерживаются.</p>
   <label>Табличный файл<input type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values" disabled={locked} onChange={e=>{const file=e.target.files?.[0];e.target.value='';void fileChosen(file);}}/></label>
   {filename&&<p>{filename}</p>}
   <label>Загрузить схему сопоставления (JSON)<input type="file" accept=".json,application/json" disabled={locked} onChange={e=>{const file=e.target.files?.[0];e.target.value='';void loadTemplate(file);}}/></label>
   {templateLoaded&&<p className="muted">Используется загруженная схема; проверьте порядок столбцов.</p>}
   {raw&&<label>Разделитель<select disabled={locked} value={delimiter} onChange={e=>chooseDelimiter(e.target.value as Delimiter|'')}><option value="">Выберите</option><option value=";">Точка с запятой (;)</option><option value=",">Запятая (,)</option><option value={'\t'}>Табуляция (TSV)</option></select></label>}
  </section>
  {table&&<section className="card form"><h2>2. Проверьте столбцы</h2>
   <label>Первая строка содержит заголовки<select value={config.hasHeader===null?'':String(config.hasHeader)} disabled={locked} onChange={e=>changeHeader(e.target.value)}><option value="">Не определено — выберите</option><option value="true">Да, заголовки</option><option value="false">Нет, данные</option></select></label>
   <p className="muted">Укажите, являются ли данные первой строки заголовками, даже при загрузке схемы. Предложенные соответствия можно изменить. Повторяющиеся или неизвестные названия требуют ручного выбора. Лишние столбцы (в том числе внешние коды) не сохраняются.</p>
   {IMPORT_FIELDS[kind].map(field=><label key={field}>{FIELD_LABELS[field]}{field==='name'?' (обязательно)':''}<select value={config.mapping[field]??''} disabled={locked} onChange={e=>mapField(field,e.target.value)}><option value="">Не сопоставлять</option>{table[0].map((cell,i)=><option key={i} value={i}>Столбец {i+1}: {clipped(cell)||'(пусто)'}{!config.hasHeader?' (первая строка)':''}</option>)}</select></label>)}
   {kind==='catalog'&&<><h2>Значения по умолчанию для пустых полей</h2><p className="muted">Не выбираются автоматически. Пустая цена и себестоимость означают неизвестное значение, а не ноль.</p>
    <label>Вид позиции<select value={config.defaults.itemKind??''} disabled={locked} onChange={e=>defaults({itemKind:(e.target.value||undefined) as CatalogDefaults['itemKind']})}><option value="">Не задан</option>{Object.entries(CATALOG_KIND_LABELS).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
    <label>Единица<select value={config.defaults.unit??''} disabled={locked} onChange={e=>defaults({unit:(e.target.value||undefined) as CatalogDefaults['unit']})}><option value="">Не задана</option>{Object.entries(UNITS).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
    <label>Активность<select value={config.defaults.active===undefined?'':String(config.defaults.active)} disabled={locked} onChange={e=>defaults({active:e.target.value===''?undefined:e.target.value==='true'})}><option value="">Не задана</option><option value="true">Активна</option><option value="false">Неактивна</option></select></label>
    <label>Способ расчёта цены<select value={config.defaults.priceMode??''} disabled={locked} onChange={e=>defaults({priceMode:(e.target.value||undefined) as CatalogDefaults['priceMode']})}><option value="">Не задан</option>{Object.entries(PRICE_MODE_LABELS).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
   </>}
   <div className="actions"><button className="btn secondary" disabled={locked||config.hasHeader===null} onClick={()=>{if(blocked())return;try{saveFile(encodeMappingTemplate(config),'directory-mapping.json','application/json');}catch(e){setError(errorText(e));}}}>Скачать схему (без записей)</button><button className="btn" disabled={locked||config.hasHeader===null} onClick={()=>void makePreview()}>Предпросмотр</button></div>
  </section>}
  {preview&&<section className="card"><h2>3. Проверьте записи</h2><p>Всего: {preview.rows.length}. Выбрано: {selected}. Ошибок: {errorCount}. Возможных совпадений: {duplicateCount}. Не выбрано действий: {unresolved}.</p>
   <p className="muted">Совпадение имени или телефона — только подсказка. Существующие карточки не изменяются.</p>
   <div className="actions">{errorCount>0&&<button className="btn secondary" disabled={locked} onClick={()=>batchDecide('errors','skip')}>Пропустить все ошибочные</button>}{duplicateCount>0&&<><button className="btn secondary" disabled={locked} onClick={()=>batchDecide('duplicates','skip')}>Пропустить все совпадающие</button><button className="btn secondary" disabled={locked} onClick={()=>batchDecide('duplicates','separate')}>Создать отдельные для всех совпадений</button></>}</div>
   {preview.rows.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE).map(row=><article key={row.number} className="directory-match"><h2>Строка {row.number}</h2>
    {row.entry?<dl className="directory-fields">{directoryFields(row.entry).map(field=><div key={field.label}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl>:<p className="notice error">{row.error}</p>}
    {!!row.duplicates.length&&<div className="notice"><strong>Возможные совпадения (до пяти примеров)</strong>{row.duplicates.map((label,i)=><p key={i}>{label}</p>)}</div>}
    <label>Действие для строки {row.number}<select value={decisions[row.number]??(row.error||row.duplicates.length?'':'include')} disabled={locked} onChange={e=>decide(row.number,e.target.value)}>{(row.error||row.duplicates.length)&&<option value="">Выберите действие</option>}{!row.error&&<option value={row.duplicates.length?'separate':'include'}>{row.duplicates.length?'Создать отдельную запись':'Добавить'}</option>}<option value="skip">Пропустить</option></select></label>
   </article>)}
   <div className="actions"><button className="btn secondary" disabled={page===0} onClick={()=>setPage(value=>Math.max(0,value-1))}>Предыдущие строки</button><span>Страница {page+1} из {Math.ceil(preview.rows.length/PAGE_SIZE)}</span><button className="btn secondary" disabled={(page+1)*PAGE_SIZE>=preview.rows.length} onClick={()=>setPage(value=>value+1)}>Следующие строки</button></div>
   <button className="btn" disabled={locked||unresolved>0||selected===0} onClick={confirmImport}>Добавить выбранные записи ({selected})</button>
  </section>}
 </>;
}
