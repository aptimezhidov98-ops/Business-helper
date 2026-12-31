import {useLayoutEffect,useRef,useState} from 'react';
import {CSV_MAX_BYTES,emptyImportConfig,tableRows,type Delimiter} from './directory-csv.ts';
import {openDirectoryTable,selectCsvDelimiter,selectDirectorySheet,type DirectoryTableSource} from './directory-tabular.ts';
import {createStockOpeningPlan,openingConfigValid,openingMapping,previewStockOpening,STOCK_OPENING_LABELS,StockOpeningConflictError,type StockOpeningConfig,type StockOpeningField,type StockOpeningPlan,type StockOpeningPreview} from './stock-opening-import.ts';
import {stockQty} from './stock-view.ts';
import type {LocalStore} from './local-store.ts';
type Props={store:LocalStore;businessId:string;parentBusy:boolean;isParentBusy:()=>boolean;onBusy:(busy:boolean)=>void;onChanged:()=>void;onClose:()=>void};
const emptyConfig=()=>({first:1,last:1,header:null,mapping:{}} satisfies StockOpeningConfig);
const readerConfig=()=>emptyImportConfig('catalog',';');
const clipped=(value:string)=>value.length>100?value.slice(0,100)+'…':value;
const errorText=(e:unknown)=>e instanceof Error?e.message:'Операция не подтверждена.';
export function StockOpeningImportPanel(props:Props){
 const {store,businessId,parentBusy,isParentBusy,onBusy,onChanged,onClose}=props;
 const [source,setSource]=useState<DirectoryTableSource|null>(null),[config,setConfig]=useState<StockOpeningConfig>(emptyConfig);
 const [preview,setPreview]=useState<StockOpeningPreview|null>(null),[selected,setSelected]=useState<readonly number[]>([]),[pending,setPending]=useState<StockOpeningPlan|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[limit,setLimit]=useState(30),[generation,setGeneration]=useState(0);
 const sourceRef=useRef<DirectoryTableSource|null>(null),configRef=useRef<StockOpeningConfig>(config);
 const scope=useRef(0),working=useRef(false),latest=useRef(props),active=useRef(false),pendingRef=useRef<StockOpeningPlan|null>(null),previewRef=useRef<StockOpeningPreview|null>(null),selectedRef=useRef<readonly number[]>([]);
 useLayoutEffect(()=>{latest.current=props;},[props]);
 function selectRows(rows:readonly number[]){selectedRef.current=rows;setSelected(rows);}
 function accept(p:StockOpeningPreview|null){previewRef.current=p;setPreview(p);selectRows(p?.rows.filter(row=>row.entry).map(row=>row.number)??[]);setLimit(30);}
 function remember(plan:StockOpeningPlan|null){pendingRef.current=plan;setPending(plan);}
 useLayoutEffect(()=>{
  active.current=true;setGeneration(++scope.current);working.current=false;setBusy(false);remember(null);sourceRef.current=null;setSource(null);const initial=emptyConfig();configRef.current=initial;setConfig(initial);accept(null);setError('');setNotice('');
  return()=>{active.current=false;scope.current++;working.current=false;};
 },[store,businessId]);
 function current(){const p=latest.current;return active.current&&generation===scope.current&&p.store===store&&p.businessId===businessId;}
 function available(){return current()&&!working.current&&!latest.current.parentBusy&&!latest.current.isParentBusy()&&!isParentBusy();}
 const disabled=parentBusy||busy,locked=disabled||pending!==null,table=source?.table??null,rows=table?tableRows(table):[],width=Math.max(0,...rows.map(row=>row.length));
 function fresh(next:DirectoryTableSource|null,message=''){sourceRef.current=next;setSource(next);const initial={...emptyConfig(),last:next?.table?tableRows(next.table).length:1};configRef.current=initial;setConfig(initial);accept(null);setError(message);setNotice('');}
 function formCurrent(){return sourceRef.current===source&&configRef.current===config;}
 function change(next:StockOpeningConfig){if(!available()||!formCurrent()||pendingRef.current)return;configRef.current=next;setConfig(next);accept(null);setError('');setNotice('');}
 function range(first:number,last:number,header=config.header){
  const mapping=header===true&&rows[first-1]?openingMapping(rows[first-1]):{};change({first,last,header,mapping});
 }
 async function run(work:(valid:()=>boolean)=>Promise<void>){if(!available())return;const request=scope.current;working.current=true;setBusy(true);onBusy(true);setError('');
  const valid=()=>current()&&request===scope.current;
  try{await work(valid);}catch(e){if(valid())setError(errorText(e));}
  finally{if(valid()){working.current=false;setBusy(false);onBusy(false);}}
 }
 async function fileChosen(file:File|undefined){
  if(!file||pendingRef.current||!available())return;
  await run(async valid=>{fresh(null);if(file.size>CSV_MAX_BYTES)throw new Error('Файл больше 2 МиБ.');
   const bytes=new Uint8Array(await file.arrayBuffer());if(!valid())return;const next=await openDirectoryTable(file.name,bytes,readerConfig(),false);if(valid())fresh(next.source,next.error);
  });
 }
 function chooseDelimiter(value:Delimiter|''){if(!available()||!formCurrent()||pendingRef.current||source?.format!=='csv')return;const next=selectCsvDelimiter(source,value,readerConfig(),false);fresh(next.source,next.error);}
 function chooseSheet(value:string){if(!available()||!formCurrent()||pendingRef.current||source?.format!=='xlsx')return;const next=selectDirectorySheet(source,value,readerConfig(),false);fresh(next.source,next.error);}
 async function makePreview(){if(!table||!formCurrent()||!openingConfigValid(table,config)||pendingRef.current||!available())return;await run(async valid=>{accept(null);setNotice('');const snapshot=await store.readLocalStockDirectory();if(!valid())return;if(snapshot.businessId!==businessId)throw new StockOpeningConflictError();accept(previewStockOpening(snapshot,table,config));});}
 function toggle(row:number,checked:boolean){if(!available()||pendingRef.current||previewRef.current!==preview||!preview?.rows.some(r=>r.number===row&&r.entry))return;selectRows(checked?[...new Set([...selectedRef.current,row])]:selectedRef.current.filter(n=>n!==row));}
 function confirmed(count:number,replayed:boolean){remember(null);fresh(null);setNotice(replayed?'Начальные остатки уже были сохранены. Повтор не нужен: '+count+'.':'Начальные остатки сохранены: '+count+'. Открытый ранее учёт не изменён.');onChanged();}
 async function commit(plan:StockOpeningPlan){
  if(!available()||pendingRef.current&&pendingRef.current!==plan)return;remember(plan);
  await run(async valid=>{try{const result=await store.applyLocalStockOpeningImport(plan);if(!valid())return;if(result.count!==plan.entries.length)throw Error('Количество сохранённых остатков не подтвердилось.');confirmed(result.count,result.replayed);}
   catch(e){if(valid()&&e instanceof StockOpeningConflictError){remember(null);accept(null);}throw e;}});
 }
 function confirmImport(){
  if(!available()||pendingRef.current||previewRef.current!==preview||!preview||selectedRef.current!==selected||!selectedRef.current.length)return;
  try{void commit(createStockOpeningPlan(preview,selectedRef.current,crypto.randomUUID()));}catch(e){setError(errorText(e));}
 }
 async function review(plan:StockOpeningPlan){
  if(!available()||pendingRef.current!==plan)return;
  await run(async valid=>{const status=await store.reviewLocalStockOpeningImport(plan);if(!valid())return;
   if(status==='committed')confirmed(plan.entries.length,true);else{remember(null);accept(null);setNotice(status==='absent'?'Импорт не записан. Откройте актуальный предпросмотр.':'Найдены противоречивые операции. Новых остатков не записано; проверьте склад.');}
  });
 }
 const ready=preview?.rows.filter(r=>r.entry).length??0;
 return <><div className="heading"><div><h1>Импорт начальных остатков</h1><p className="muted">Excel / CSV: только существующие товары, у которых учёт ещё не открыт. Ноль — действительный начальный остаток. Уже открытый склад не изменяется.</p></div><button className="btn secondary" disabled={locked} onClick={()=>{if(available()&&!pendingRef.current)onClose();}}>К складу</button></div>
 {error&&<div className="notice error" role="alert">{error}</div>}{notice&&<p role="status">{notice}</p>}{busy&&<p role="status">Проверяем или сохраняем остатки…</p>}
 {pending&&!busy&&<section className="card"><h2>Проверьте сохранение</h2><p>Результат не подтверждён. Повторите тот же импорт или сверьте записи. Новый импорт не начнётся до проверки.</p><div className="actions"><button className="btn secondary" disabled={parentBusy} onClick={()=>void commit(pending)}>Повторить тот же импорт</button><button className="btn secondary" disabled={parentBusy} onClick={()=>void review(pending)}>Сверить с базой</button></div></section>}
 <section className="card form"><label>Файл остатков (до 2 МиБ)<input type="file" accept=".xlsx,.csv,.tsv" disabled={locked} onChange={e=>{const file=e.target.files?.[0];e.target.value='';void fileChosen(file);}}/></label>
 {source&&<p>{source.name}</p>}{source?.format==='csv'&&<label>Разделитель<select disabled={locked} value={source.delimiter} onChange={e=>chooseDelimiter(e.target.value as Delimiter|'')}><option value="">Выберите</option><option value=";">Точка с запятой</option><option value=",">Запятая</option><option value={'\t'}>Табуляция</option></select></label>}
 {source?.format==='xlsx'&&<label>Лист Excel<select disabled={locked} value={source.sheet} onChange={e=>chooseSheet(e.target.value)}><option value="">Выберите</option>{source.workbook.visibleSheets.map(sheet=><option key={sheet}>{sheet}</option>)}</select></label>}
 {table&&<><p>Строк: {rows.length} · столбцов: {width}</p><div className="order-field-grid"><label>С какой строки<input type="number" min={1} max={rows.length} disabled={locked} value={config.first} onChange={e=>range(Number(e.target.value),config.last)}/></label><label>По какую строку включительно<input type="number" min={1} max={rows.length} disabled={locked} value={config.last} onChange={e=>change({...config,last:Number(e.target.value)})}/></label></div>
 <label>Первая строка выбранного диапазона<select disabled={locked} value={config.header===null?'':String(config.header)} onChange={e=>range(config.first,config.last,e.target.value===''?null:e.target.value==='true')}><option value="">Выберите</option><option value="true">Заголовки столбцов</option><option value="false">Данные без заголовков</option></select></label>
 {config.header!==null&&<><p className="muted">Выберите столбцы. Если ID отсутствует, обязательны точное название и единица. Для ID единица необязательна, но при наличии должна совпадать. ID Excel задавайте текстом.</p>{(Object.keys(STOCK_OPENING_LABELS) as StockOpeningField[]).map(field=><label key={field}>{STOCK_OPENING_LABELS[field]}<select disabled={locked} value={config.mapping[field]===undefined?'':String(config.mapping[field])} onChange={e=>{const mapping={...config.mapping};if(e.target.value==='')delete mapping[field];else mapping[field]=Number(e.target.value);change({...config,mapping});}}><option value="">Не выбран</option>{Array.from({length:width},(_,column)=><option key={column} value={column}>Столбец {column+1}: {clipped(rows[config.first-1]?.[column]??'')}</option>)}</select></label>)}</>}
 <button type="button" className="btn secondary" disabled={locked||!openingConfigValid(table,config)} onClick={()=>void makePreview()}>Предпросмотр импорта</button></>}
 </section>
 {preview&&<section className="card"><h2>Проверьте соответствия</h2><p>Готовых строк: {ready}. Выбрано: {selected.length}. Пропущено: {preview.rows.length-ready}. Будут открыты только выбранные товары. Дубли не суммируются.</p>{preview.rows.slice(0,limit).map(row=><div key={row.number} className="order-line-view"><strong>Строка {row.number}: {row.values.map(clipped).join(' · ')}</strong>{row.entry?<label><input type="checkbox" checked={selected.includes(row.number)} disabled={locked} onChange={e=>toggle(row.number,e.target.checked)}/> {row.entry.name} · ID {row.entry.catalogId} · {stockQty(row.entry.quantityMilli,row.entry.unit)} · {row.entry.match==='name'?'сопоставлено по названию и единице':'сопоставлено по ID'}</label>:<p className="muted">Пропущено: {row.reason}</p>}</div>)}{limit<preview.rows.length&&<button className="btn secondary" disabled={locked} onClick={()=>setLimit(n=>n+30)}>Показать ещё строки</button>}<button type="button" className="btn" disabled={locked||!selected.length} onClick={confirmImport}>Импортировать выбранные ({selected.length})</button></section>}
 </>;
}
