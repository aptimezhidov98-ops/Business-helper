import {formatMoney,parseMoney} from '../../../packages/domain/src/money.ts';
import type {StockCostMethod} from '../../../packages/domain/src/stock-actual-cost.ts';
import {watchStockCivilDay,lotFormEvidence,newLotField,existingLotField,renderLotFields,type LotField} from './lot-form.ts';
import {lotTotal} from '../../../packages/domain/src/stock-lots.ts';
import {PurchaseDraftPanel} from './PurchaseDraftPanel.tsx';
import {SupplierPanel} from './SupplierPanel.tsx';
import {StockOpeningImportPanel} from './StockOpeningImportPanel.tsx';
import {PlanningSaveControl} from './PlanningSaveControl.tsx';
import {logoUrl,prepareDocumentLogo} from './document-branding.ts';
import {useEffect,useLayoutEffect,useRef,useState,type FormEvent} from 'react';
import type {LocalStore} from './local-store.ts';
import {stockSummaryV4,stockLedgerExpiryDayV4,type StockCommandV4,type StockSummaryV4,type StockWriteoffReason} from '../../../packages/domain/src/stock.ts';
import type {Unit} from '../../../packages/domain/src/orders.ts';
import {ORDER_CHANNEL,UNITS,formatQuantity} from './order-view.ts';
import {DIRECTORY_CHANNEL} from './directory-view.ts';
import {captureStockMovement,prepareStockMovement,stockMovementCurrent,stockReceiptStatus,stockMovementLabel,stockMovementNames,stockCostMethodLabel,stockQty,belowStockMinimum,stockMinimumCommand,type ObservedStockDirectory,type StockDirectoryRow,type StockDirectorySnapshot,type ManualStockMode,type StockMovementIntent} from './stock-view.ts';
import {scopedPurchaseDocument,purchaseDocumentCurrent,printPurchaseDocument,type PurchaseDocument} from './purchase-document.ts';

const err=(e:unknown)=>e instanceof Error?e.message:'Не удалось получить данные склада.';
function expiryMetrics(summary:StockSummaryV4,unit:Unit,days:number,details=false){const ex=summary.expiry,soon=ex?.lots.filter(l=>l.expiresOn!==null&&l.expiresOn>=ex.day&&(Date.parse(l.expiresOn)-Date.parse(ex.day))/86400000<=days)??[];return ex?<div><p>Сроки на {ex.day}: годно {stockQty(ex.eligibleMilli,unit)} · просрочено {stockQty(ex.expiredMilli,unit)} · срок неизвестен {stockQty(ex.unknownMilli,unit)}</p>{soon.length>0&&<p className="notice" role="status">Срок истекает в течение {days} дн.: {stockQty(soon.reduce((n,r)=>n+r.quantityMilli,0),unit)}.</p>}{details&&ex.lots.map(lot=><p key={lot.id}>Партия {lot.id.slice(0,8)} · {lot.expiresOn??'Срок неизвестен'} · {stockQty(lot.quantityMilli,unit)}</p>)}</div>:null;}
function metrics(summary:StockSummaryV4,unit:Unit){return <div className="order-metrics"><div><span>Физически</span><strong>{stockQty(summary.physicalMilli,unit)}</strong></div><div><span>В резерве</span><strong>{stockQty(summary.reservedMilli,unit)}</strong></div><div><span>Доступно</span><strong>{stockQty(summary.availableMilli,unit)}</strong></div><div className={summary.shortMilli?'refund':undefined}><span>Не хватает</span><strong>{stockQty(summary.shortMilli,unit)}</strong></div></div>;}
function minimumStatus(row:StockDirectoryRow){return row.summary?<><p className="muted">{row.minimumMilli===undefined?'Минимальный запас не настроен':'Минимальный запас: '+stockQty(row.minimumMilli,row.item.unit)}</p>{belowStockMinimum(row)&&<p className="notice" role="status">Ниже минимального запаса. Доступно после резерва {stockQty(row.summary.availableMilli,row.item.unit)}.</p>}</>:null;}
function valuation(summary:StockSummaryV4,unit:Unit){const c=summary.cost;return c?<div><p>Фактическая стоимость остатка: {c.totalKopecks===null?'Неизвестна':formatMoney(c.totalKopecks)} · {stockCostMethodLabel(c.method)}</p><p className="muted">Стоимость известна для {stockQty(c.knownQuantityMilli,unit)}; неизвестна для {stockQty(c.unknownQuantityMilli,unit)}.</p></div>:null;}
type MovementForm={method?:StockCostMethod;actual?:string;intent:StockMovementIntent;value:string;reason?:StockWriteoffReason;lots?:LotField[];day?:string;generation?:number};
type MinimumEdit={snapshot:ObservedStockDirectory;row:StockDirectoryRow;value:string};
type Props={store:LocalStore|null;businessId:string;businessName:string;demo:boolean;parentBusy:boolean;isParentBusy:()=>boolean;onInteractionState:(dirty:boolean,busy:boolean)=>void;onWorkspaceChanged?:()=>void};
type PurchaseSelection={snapshot:StockDirectorySnapshot;document:PurchaseDocument};
function downloadPurchase(bytes:Uint8Array|string,mode:'pdf'|'xlsx'|'csv'){
 const mime=mode==='pdf'?'application/pdf':mode==='csv'?'text/csv;charset=utf-8':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',url=URL.createObjectURL(new Blob([typeof bytes==='string'?bytes:new Uint8Array(bytes).buffer],{type:mime}));
 try{const a=document.createElement('a');a.href=url;a.download='business-helper-purchase.'+mode;a.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
export function StockPanel(props:Props){
 const {store,businessId,businessName,demo,parentBusy,isParentBusy,onInteractionState}=props;
 const [snapshot,setSnapshot]=useState<ObservedStockDirectory|null>(null),[loading,setLoading]=useState(!demo),[loadError,setLoadError]=useState('');
 const [selectedId,setSelectedId]=useState<string|null>(null),[search,setSearch]=useState(''),[historyLimit,setHistoryLimit]=useState(20),[expiryDays,setExpiryDays]=useState(7);
 const [form,setFormState]=useState<MovementForm|null>(null),[pending,setPending]=useState<StockCommandV4|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[success,setSuccess]=useState('');
 const [draftOpen,setDraftOpen]=useState<{store:LocalStore;businessId:string}|null>(null),draftRef=useRef<{store:LocalStore;businessId:string}|null>(null);
 const [supplierOpen,setSupplierOpen]=useState<{store:LocalStore;businessId:string}|null>(null),supplierRef=useRef<{store:LocalStore;businessId:string}|null>(null);
 const [minimum,setMinimumState]=useState<MinimumEdit|null>(null),minimumRef=useRef<MinimumEdit|null>(null);
 function setMinimum(next:MinimumEdit|null){minimumRef.current=next;setMinimumState(next);}
 const [openingImport,setOpeningImport]=useState<{store:LocalStore;businessId:string}|null>(null),openingRef=useRef<{store:LocalStore;businessId:string}|null>(null),openingBusy=useRef(false);
 const [purchase,setPurchase]=useState<PurchaseSelection|null>(null),[exporting,setExporting]=useState(false),[purchaseNotice,setPurchaseNotice]=useState('');
 const snapshotRef=useRef<ObservedStockDirectory|null>(null),pendingRef=useRef<StockCommandV4|null>(null),busyRef=useRef(false),seq=useRef(0),queued=useRef(false),channel=useRef<BroadcastChannel|null>(null),workspaceChannel=useRef<BroadcastChannel|null>(null),mounted=useRef(true);
 const formRef=useRef<MovementForm|null>(null);
 function setForm(value:MovementForm|null){formRef.current=value;setFormState(value);}
 const selectedRef=useRef<string|null>(null),purchaseRef=useRef<PurchaseSelection|null>(null),exportRef=useRef(false),purchaseSeq=useRef(0),purchaseScope=useRef(props),snapshotOwner=useRef<LocalStore|null>(null);
 useLayoutEffect(()=>{purchaseScope.current=props;},[props]);
 useLayoutEffect(()=>{snapshotOwner.current=null;snapshotRef.current=null;seq.current++;openingRef.current=null;openingBusy.current=false;setOpeningImport(null);supplierRef.current=null;setSupplierOpen(null);draftRef.current=null;setDraftOpen(null);setMinimum(null);setForm(null);onInteractionState(false,false);},[store,businessId,businessName,demo]);
 function purchaseCurrent(){const live=purchaseScope.current;return mounted.current&&live.store===store&&live.businessId===businessId&&live.businessName===businessName&&!live.demo&&!demo;}
 function purchaseReady(){const live=purchaseScope.current;return purchaseCurrent()&&!live.parentBusy&&!live.isParentBusy()&&!isParentBusy();}
 function clearPurchase(notice=''){purchaseSeq.current++;purchaseRef.current=null;exportRef.current=false;setPurchase(null);setExporting(false);setPurchaseNotice(notice);}
 useLayoutEffect(()=>{
  clearPurchase();
  return()=>{purchaseSeq.current++;purchaseRef.current=null;exportRef.current=false;};
 },[store,businessId,businessName,demo,parentBusy]);
 function openPurchase(chosen:StockDirectorySnapshot){
  if(!purchaseReady()||!store||draftRef.current||supplierRef.current||openingRef.current||purchaseRef.current||snapshotRef.current!==chosen||snapshotOwner.current!==store||selectedRef.current!==null||busyRef.current||pendingRef.current||exportRef.current)return;
  try{const next={snapshot:chosen,document:scopedPurchaseDocument(chosen,businessId,businessName)};purchaseRef.current=next;setPurchase(next);setPurchaseNotice('');setError('');setSuccess('');}
  catch(e){setPurchaseNotice(err(e));}
 }
 function beginPurchaseSave(chosen:PurchaseSelection){
  if(!store||!purchaseReady()||purchaseRef.current!==chosen||snapshotRef.current!==chosen.snapshot||exportRef.current||busyRef.current||pendingRef.current)return null;
  const request=++purchaseSeq.current;exportRef.current=true;setExporting(true);
  const valid=()=>purchaseCurrent()&&request===purchaseSeq.current&&purchaseRef.current===chosen;
  return {valid,end:()=>{if(valid()){exportRef.current=false;setExporting(false);}}};
 }
 async function deliverPurchase(mode:'pdf'|'xlsx'|'csv'|'print',chosen:PurchaseSelection){
  if(!store||!purchaseReady()||purchaseRef.current!==chosen||snapshotRef.current!==chosen.snapshot||exportRef.current||busyRef.current||pendingRef.current)return;
  const request=++purchaseSeq.current;exportRef.current=true;setExporting(true);setPurchaseNotice('');
  const valid=()=>purchaseCurrent()&&request===purchaseSeq.current&&purchaseRef.current===chosen;
  const usable=()=>valid()&&purchaseReady()&&snapshotRef.current===chosen.snapshot&&!busyRef.current&&!pendingRef.current;
  let verifying=false;
  try{
   let encode:((document:PurchaseDocument)=>Uint8Array|string)|null=null,logo:HTMLImageElement|null=null;
   if(mode==='pdf'){const {loadPurchasePdfFont,exportPurchaseDocumentPdf}=await import('./purchase-pdf.ts');const font=await loadPurchasePdfFont();encode=doc=>exportPurchaseDocumentPdf(doc,font);}
   else if(mode==='xlsx'){const {exportPurchaseXlsx}=await import('./directory-xlsx.ts');encode=exportPurchaseXlsx;}
   else if(mode==='csv'){const {exportPurchaseCsv}=await import('./planning-csv.ts');encode=exportPurchaseCsv;}
   if(mode==='print'&&chosen.document.branding?.logo)logo=await prepareDocumentLogo(chosen.document.branding.logo);
   if(!usable())return;
   verifying=true;const observed=await store.readLocalStockDirectory();
   if(!usable())return;
   const actual=scopedPurchaseDocument(observed,businessId,businessName);
   if(!purchaseDocumentCurrent(chosen.document,actual)){
    accept(observed);clearPurchase('Склад или каталог изменились. Откройте актуальный список к закупке.');return;
   }
   verifying=false;
   if(mode==='print'){printPurchaseDocument(chosen.document,logo);if(valid())setPurchaseNotice('Печать запрошена. Если диалог не открылся, скачайте PDF.');}
   else{
    if(!encode)throw new Error('Формат списка недоступен.');
    downloadPurchase(encode(chosen.document),mode);if(valid())setPurchaseNotice(mode.toUpperCase()+' сформирован. Проверьте загрузки браузера.');
   }
  }catch(e){if(valid()){
   if(verifying){accept(null);setLoadError(err(e));clearPurchase();}
   else setPurchaseNotice(err(e));
  }}
  finally{if(valid()){exportRef.current=false;setExporting(false);}}
 }
 function accept(value:ObservedStockDirectory|null){snapshotOwner.current=value?store:null;snapshotRef.current=value;setSnapshot(value);}
 async function refresh(){
  if(!purchaseCurrent())return;if(busyRef.current){queued.current=true;return;}
  if(purchaseRef.current)clearPurchase('Склад обновился. Откройте актуальный список к закупке.');
  const request=++seq.current;queued.current=false;snapshotRef.current=null;setLoading(true);setLoadError('');
  try{if(!store)throw new Error('Локальное хранилище недоступно.');const value=await store.readLocalStockDirectory();if(value.businessId!==businessId||value.businessName!==businessName)throw new Error('Склад относится к другому бизнесу или название изменилось.');if(request===seq.current&&purchaseCurrent())accept(value);}
  catch(e){if(request===seq.current&&purchaseCurrent()){accept(null);setLoadError(err(e));}}
  finally{if(request===seq.current&&purchaseCurrent())setLoading(false);}
 }
 useEffect(()=>{
  mounted.current=true;if(demo)return;
  const stock='BroadcastChannel'in window?new BroadcastChannel(ORDER_CHANNEL):null,directory='BroadcastChannel'in window?new BroadcastChannel(DIRECTORY_CHANNEL):null,workspace='BroadcastChannel'in window?new BroadcastChannel('business-helper-local'):null;channel.current=stock;workspaceChannel.current=workspace;
  if(stock)stock.onmessage=e=>{if(e.data?.businessId===businessId&&e.data.stockChanged!==false)void refresh();};if(directory)directory.onmessage=e=>{if(e.data?.businessId===businessId&&e.data.kind==='catalog')void refresh();};if(workspace)workspace.onmessage=()=>void refresh();
  const focus=()=>void refresh();window.addEventListener('focus',focus);const stopDay=watchStockCivilDay(focus);void refresh();
  return()=>{stopDay();mounted.current=false;seq.current++;stock?.close();directory?.close();workspace?.close();channel.current=null;workspaceChannel.current=null;window.removeEventListener('focus',focus);};
 },[store,businessId,businessName,demo]);
 useLayoutEffect(()=>{onInteractionState(!!form||!!minimum||!!pending,busy||!!pending);return()=>onInteractionState(false,false);},[form,minimum,pending,busy]);
 useEffect(()=>{const warn=(e:BeforeUnloadEvent)=>{if(form||minimum||pendingRef.current||busyRef.current){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[form,minimum]);
 function editable(){return purchaseReady()&&!draftRef.current&&!supplierRef.current&&!openingRef.current&&!isParentBusy()&&!busyRef.current&&!pendingRef.current&&!purchaseRef.current&&!exportRef.current;}
 function select(id:string,opening=false){
  if(!editable()||snapshotOwner.current!==store||selectedRef.current!==null||formRef.current||minimumRef.current)return;const row=snapshotRef.current?.rows.find(r=>r.item.id===id);if(!row)return;
  try{const nextForm=opening?{intent:captureStockMovement(row,'opening',crypto.randomUUID()),value:'',generation:snapshotRef.current?.generation}:null;selectedRef.current=id;setSelectedId(id);setHistoryLimit(20);setError('');setSuccess('');setForm(nextForm);}
  catch(e){setError(err(e));setSuccess('');}
 }
 function openMovement(mode:ManualStockMode){if(!editable()||snapshotOwner.current!==store||formRef.current||minimumRef.current||selectedRef.current!==selectedId)return;const row=snapshotRef.current?.rows.find(r=>r.item.id===selectedId);if(!row)return;try{const day=snapshotRef.current?.asOfDay,expiry=row.summary?.expiry;const lots=mode==='expiry_enable'?(row.summary?.physicalMilli?[newLotField(formatQuantity(row.summary.physicalMilli))]:[]):expiry&&['intake','adjust','writeoff'].includes(mode)?(mode==='intake'?[newLotField()]:expiry.lots.map(l=>existingLotField(l,mode==='adjust'?formatQuantity(l.quantityMilli):'0'))):undefined;setForm({intent:captureStockMovement(row,mode,crypto.randomUUID()),value:'',generation:snapshotRef.current?.generation,...(mode==='cost_enable'?{method:'average' as const,actual:''}:mode==='cost_method'?{method:row.summary?.cost?.method==='average'?'fifo' as const:'average' as const}:{}),...(lots?{lots,day}: {})});setError('');setSuccess('');}catch(e){setError(err(e));}}
 function back(){if(!editable()||selectedRef.current!==selectedId||formRef.current!==form||minimumRef.current!==minimum)return;if((formRef.current||minimumRef.current)&&!window.confirm('Отменить заполненное складское действие?'))return;selectedRef.current=null;setSelectedId(null);setForm(null);setMinimum(null);setError('');setSuccess('');}
 function begin(){if(openingRef.current||isParentBusy()||busyRef.current||purchaseRef.current||exportRef.current)return false;busyRef.current=true;onInteractionState(true,true);setBusy(true);setError('');setSuccess('');seq.current++;setLoading(false);return true;}
 function clearResolved(retain=false){pendingRef.current=null;setPending(null);if(!retain)setForm(null);}
 async function execute(command:StockCommandV4){
  if(pendingRef.current&&pendingRef.current!==command||!begin())return;
  pendingRef.current=command;setPending(command);let committed=false;
  try{
   if(!store)throw new Error('Локальное хранилище недоступно.');const ledger=await store.applyLocalStock(command);committed=true;
   if(!mounted.current)return;
   const current=snapshotRef.current;if(current)accept({...current,rows:current.rows.map(row=>row.item.id===ledger.scope.catalogId?{...row,ledger,summary:stockSummaryV4(ledger,stockLedgerExpiryDayV4(ledger))}:row)});
   clearResolved();setSuccess('Движение сохранено на устройстве.');try{channel.current?.postMessage({businessId,stockChanged:true});}catch{}
  }catch(e){if(mounted.current)setError(err(e));}
  finally{busyRef.current=false;if(mounted.current){setBusy(false);if(committed||queued.current)void refresh();}}
 }
 async function review(){
  const command=pendingRef.current;if(!command||!begin())return;
  try{
   if(!store)throw new Error('Локальное хранилище недоступно.');const actual=await store.readLocalStockDirectory();if(actual.businessId!==businessId)throw new Error('Склад относится к другому бизнесу.');
   const row=actual.rows.find(r=>r.item.id===command.catalogId),status=stockReceiptStatus(row?.ledger??null,command);if(!mounted.current)return;
   accept(actual);const retained=status!=='committed'&&!!(formRef.current?.lots||formRef.current?.method||formRef.current?.actual!==undefined);clearResolved(retained);if(retained&&formRef.current){const old=formRef.current;setForm({...old,intent:{...old.intent,opId:crypto.randomUUID()}});}setLoadError('');
   if(status==='committed'){setSuccess('Операция уже была сохранена. Повтор не нужен.');try{channel.current?.postMessage({businessId,stockChanged:true});}catch{}}else if(status==='absent')setSuccess(retained?'Операция не записана. Введённые поля сохранены в форме. Проверьте актуальные остатки.':'Операция не записана. Проверьте актуальные остатки и откройте действие заново.');else setError(retained?'Этот идентификатор занят другой операцией. Введённые поля сохранены; проверьте актуальные остатки.':'Этот идентификатор занят другой операцией. Проверьте актуальные остатки.');
  }catch(e){if(mounted.current)setError(err(e));}
  finally{busyRef.current=false;if(mounted.current){setBusy(false);if(queued.current)void refresh();}}
 }
 function openMinimum(){
  if(!editable()||formRef.current||minimumRef.current||selectedRef.current!==selectedId||!purchaseReady())return;
  const chosen=snapshotRef.current,row=chosen?.rows.find(r=>r.item.id===selectedRef.current);
  if(!chosen||!row?.summary||!row.ledger||snapshotOwner.current!==store)return;
  setMinimum({snapshot:chosen,row,value:row.minimumMilli===undefined?'':formatQuantity(row.minimumMilli)});setError('');setSuccess('');
 }
 async function submitMinimum(e:FormEvent){
  e.preventDefault();if(!minimum||minimumRef.current!==minimum||!store||!editable()||!purchaseReady()||form)return;
  if(snapshotRef.current!==minimum.snapshot||snapshotOwner.current!==store||selectedRef.current!==minimum.row.item.id){setError('Склад или настройки изменились. Откройте настройку заново.');return;}
  let command:ReturnType<typeof stockMinimumCommand>;
  try{command=stockMinimumCommand(minimum.snapshot,minimum.row,minimum.value);}catch(e){setError(err(e));return;}
  if(!begin())return;
  try{
   const result=await store.setLocalStockMinimum(command);
   if(!purchaseCurrent())return;
   setMinimum(null);setSuccess('Минимальный запас сохранён.');try{workspaceChannel.current?.postMessage({revision:result.revision});}catch{}props.onWorkspaceChanged?.();
  }catch(e){if(purchaseCurrent()){setError(err(e));setMinimum(null);}}
  finally{busyRef.current=false;if(purchaseCurrent()){setBusy(false);void refresh();}}
 }
 function prepare(form:MovementForm){const actual=form.actual?.trim()?parseMoney(form.actual):undefined;if(!form.lots)return prepareStockMovement(form.intent,form.value,form.reason,undefined,actual,form.method);const mode=form.intent.mode,unit=form.intent.row.ledger!.scope.unit,kind=mode==='intake'?'add':mode==='writeoff'?'take':'count';if(!form.day)throw Error('Дата складского снимка недоступна.');const lot=lotFormEvidence(form.lots,unit,form.day,kind);return prepareStockMovement(form.intent,formatQuantity(lotTotal(lot.lots)),form.reason,lot,actual,form.method);}
 function submit(e:FormEvent){e.preventDefault();if(!form||formRef.current!==form||!editable()||!purchaseReady()||snapshotOwner.current!==store||selectedRef.current!==form.intent.row.item.id)return;try{
  const current=snapshotRef.current?.rows.find(r=>r.item.id===form.intent.row.item.id)??null;if(!stockMovementCurrent(form.intent,current)||form.generation!==snapshotRef.current?.generation||form.lots&&form.day!==snapshotRef.current?.asOfDay)throw new Error('Склад или карточка изменились. Откройте действие заново.');
  void execute(prepare(form).command);
 }catch(e){setError(err(e));}}
 const row=snapshot?.rows.find(r=>r.item.id===selectedId)??null,locked=parentBusy||busy||!!pending;
 let preview:ReturnType<typeof prepareStockMovement>|null=null,previewError='';if(form&&(form.lots||form.value.trim()||form.intent.mode==='cost_enable'||form.intent.mode==='cost_method')){try{preview=prepare(form);}catch(e){previewError=err(e);}}
 const stale=!!form&&(!row||!stockMovementCurrent(form.intent,row)||form.generation!==snapshot?.generation||!!form.lots&&form.day!==snapshot?.asOfDay);
 if(demo)return <><div className="heading"><div><h1>Склад</h1><p className="muted">Демонстрационный режим</p></div></div><section className="card"><p>Реальные остатки доступны в локальном бизнесе. Демо не включает складской учёт и не изменяет данные.</p></section></>;
 if(draftOpen&&draftRef.current===draftOpen&&draftOpen.store===store&&draftOpen.businessId===businessId)return <PurchaseDraftPanel store={draftOpen.store} businessId={businessId} parentBusy={parentBusy} isParentBusy={isParentBusy} onInteractionState={onInteractionState} onClose={()=>{if(draftRef.current===draftOpen){draftRef.current=null;setDraftOpen(null);void refresh();}}}/>;
 if(supplierOpen&&supplierRef.current===supplierOpen&&supplierOpen.store===store&&supplierOpen.businessId===businessId)return <SupplierPanel store={supplierOpen.store} businessId={businessId} parentBusy={parentBusy} isParentBusy={isParentBusy} onInteractionState={onInteractionState} onClose={()=>{if(supplierRef.current===supplierOpen){supplierRef.current=null;setSupplierOpen(null);void refresh();}}}/>;
 if(openingImport&&openingRef.current===openingImport&&openingImport.store===store&&openingImport.businessId===businessId)return <StockOpeningImportPanel store={openingImport.store} businessId={businessId} parentBusy={parentBusy} isParentBusy={isParentBusy} onBusy={value=>{if(openingRef.current===openingImport){openingBusy.current=value;onInteractionState(value,value);}}} onChanged={()=>{if(openingRef.current===openingImport){try{channel.current?.postMessage({businessId,stockChanged:true});}catch{}void refresh();}}} onClose={()=>{if(openingRef.current===openingImport&&!openingBusy.current&&!isParentBusy()){openingRef.current=null;setOpeningImport(null);void refresh();}}}/>;
 const alerts=<>{purchaseNotice&&<p role="status">{purchaseNotice}</p>}{error&&<div className="notice error" role="alert">{error}</div>}{success&&<div className="notice" role="status">{success}</div>}{loadError&&<div className="notice error" role="alert">Остатки не подтверждены. {loadError}<button type="button" className="btn secondary" disabled={locked} onClick={()=>void refresh()}>Повторить загрузку</button></div>}{busy&&<p role="status">Проверяем или сохраняем движение…</p>}{pending&&!busy&&<section className="card"><h2>Проверьте сохранение</h2><p>Результат не подтверждён. Не создавайте новое движение до проверки предыдущего.</p><div className="actions"><button className="btn secondary" disabled={parentBusy||busy} onClick={()=>{if(pendingRef.current===pending)void execute(pending);}}>Повторить ту же операцию</button><button className="btn secondary" disabled={parentBusy||busy} onClick={()=>{if(pendingRef.current===pending)void review();}}>Сверить с базой</button></div></section>}</>;
 if(purchase&&purchaseRef.current===purchase&&!parentBusy&&snapshotRef.current===purchase.snapshot&&purchase.document.businessId===businessId&&purchase.document.businessName===businessName)return <>
  <div className="heading"><div><h1>{purchase.document.title}</h1><p className="muted">Оценка подтверждённой остаточной потребности и закупки.</p></div><button type="button" className="btn secondary" disabled={exporting} onClick={()=>{if(purchaseRef.current===purchase&&!exportRef.current)clearPurchase();}}>К списку</button></div>{alerts}
  <section className="card">{purchase.document.branding?.accent&&<div aria-hidden="true" style={{height:4,background:purchase.document.branding.accent,marginBottom:8}}/>}{purchase.document.branding?.logo&&<img alt="Логотип документа" src={logoUrl(purchase.document.branding.logo)} style={{maxWidth:160,maxHeight:100,objectFit:'contain'}}/>}<pre className="order-document-text" tabIndex={0} aria-label="Текст списка к закупке">{purchase.document.text}</pre><div className="actions">
   <button type="button" className="btn" disabled={exporting} onClick={()=>void deliverPurchase('pdf',purchase)}>Скачать PDF</button>
   <button type="button" className="btn secondary" disabled={exporting} onClick={()=>void deliverPurchase('xlsx',purchase)}>Скачать XLSX</button>
   <button type="button" className="btn secondary" disabled={exporting} onClick={()=>void deliverPurchase('csv',purchase)}>Скачать CSV</button>
   <button type="button" className="btn secondary" disabled={exporting} onClick={()=>void deliverPurchase('print',purchase)}>Печать</button></div><PlanningSaveControl store={store} selection={purchase} scope={businessId} input={{kind:'purchase',document:purchase.document}} disabled={exporting||parentBusy} begin={()=>beginPurchaseSave(purchase)}/></section></>;
 if(selectedId)return <><div className="heading"><div><h1>{row?.item.name??form?.intent.row.item.name??'Карточка склада'}</h1>{row&&<p className="muted">{UNITS[row.item.unit]} · {row.item.active?'Активная':'Неактивная'} позиция каталога</p>}</div><button className="btn secondary" disabled={locked} onClick={back}>К списку</button></div>{alerts}{loading&&<p role="status">Проверяем актуальные остатки…</p>}
 {!loading&&!loadError&&row&&<section className="card">{row.summary?metrics(row.summary,row.item.unit):<p>Учёт не включён · Остаток неизвестен.</p>}{row.summary&&expiryMetrics(row.summary,row.item.unit,expiryDays,true)}{row.summary&&valuation(row.summary,row.item.unit)}{minimumStatus(row)}{!form&&!minimum&&<div className="actions">{row.ledger&&<button type="button" className="btn secondary" disabled={locked} onClick={openMinimum}>Настроить минимум</button>}{(row.ledger?['intake','writeoff','adjust',...(!row.summary?.expiry?['expiry_enable']:[]),...(!row.summary?.cost?['cost_enable']:row.summary.physicalMilli===0?['cost_method']:[])]:['opening']).map(mode=><button key={mode} className="btn secondary" disabled={locked} onClick={()=>openMovement(mode as ManualStockMode)}>{stockMovementNames[mode as ManualStockMode]}</button>)}</div>}</section>}
 {minimum&&<section className="card order-action"><h2>Минимальный доступный запас</h2><p className="muted">Предупреждение, когда доступно после резерва меньше указанного количества. Не создаёт закупку или резерв. Пустое поле или 0 отключает предупреждение.</p>{snapshotRef.current!==minimum.snapshot&&!loading&&<p className="notice error">Данные изменились. Закройте настройку и откройте заново.</p>}<form className="form" onSubmit={submitMinimum}><label>Минимум, {UNITS[minimum.row.item.unit]}<input inputMode="decimal" value={minimum.value} disabled={locked} onChange={e=>{if(editable())setMinimum({...minimum,value:e.target.value});}}/></label><div className="actions"><button className="btn" type="submit" disabled={locked||loading||snapshotRef.current!==minimum.snapshot}>Сохранить минимум</button><button type="button" className="btn secondary" disabled={locked} onClick={()=>{if(editable()){setMinimum(null);setError('');}}}>Отмена</button></div></form></section>}
 {!loading&&!loadError&&!row&&<div className="notice error" role="alert">Карточка больше недоступна на складе. Вернитесь к списку.</div>}
 {form&&<section className="card order-action"><h2>{stockMovementNames[form.intent.mode]}</h2>{stale&&!loading&&<p className="notice error">Данные изменились. {(form.lots||form.method||form.actual!==undefined)?'Введённые поля сохранены; сравните актуальный остаток и обновите форму явно.':'Закройте действие и откройте его заново.'}</p>}{stale&&!loading&&(form.lots||form.method||form.actual!==undefined)&&row&&<button type="button" disabled={locked||form.generation!==snapshot?.generation||form.intent.mode==='expiry_enable'&&!!row.summary?.expiry||form.intent.mode==='cost_enable'&&!!row.summary?.cost||form.intent.mode==='cost_method'&&row.summary?.physicalMilli!==0} onClick={()=>{if(!editable()||formRef.current!==form||form.generation!==snapshotRef.current?.generation||snapshotRef.current?.rows.find(r=>r.item.id===row.item.id)!==row||!window.confirm('Проверили актуальные остатки и хотите сохранить введённые поля в обновлённой форме?'))return;try{const current=captureStockMovement(row,form.intent.mode,crypto.randomUUID());setForm({...form,intent:current,day:snapshotRef.current?.asOfDay});setError('');}catch(e){setError(err(e));}}}>{form.lots?'Обновить исходные данные партий':'Обновить исходные данные'}</button>}<form className="form" onSubmit={submit}>{form.lots?<>{form.intent.mode==='expiry_enable'&&<p>Учёт включается один раз. Разделите имеющийся физический остаток по партиям; просроченный товар и товар с неизвестным сроком не резервируются.</p>}{renderLotFields(form.lots,next=>{if(editable()&&formRef.current===form)setForm({...form,lots:next});},locked,form.intent.mode!=='writeoff')}</>:form.intent.mode==='cost_enable'||form.intent.mode==='cost_method'?null:<label>{form.intent.mode==='adjust'?'Фактический остаток после пересчёта':form.intent.mode==='opening'?'Начальный фактический остаток (0, если товара нет)':'Количество'}, {UNITS[form.intent.row.item.unit]}<input inputMode="decimal" required value={form.value} disabled={locked} onChange={e=>{if(editable()&&formRef.current===form)setForm({...form,value:e.target.value});}}/></label>}
 {form.intent.mode==='opening'&&<label><input type="checkbox" checked={!!form.method} disabled={locked} onChange={e=>{if(editable()&&formRef.current===form)setForm({...form,method:e.target.checked?'average':undefined,actual:e.target.checked?'':undefined});}}/>Учитывать фактическую себестоимость</label>}
 {form.intent.mode==='cost_enable'&&<p>Оценивается весь текущий остаток: {stockQty(form.intent.row.summary!.physicalMilli,form.intent.row.item.unit)}. Прошлые движения не пересчитываются.</p>}{form.intent.mode==='cost_method'&&<p>Изменение только для будущих движений при нулевом физическом остатке. Историческая себестоимость сохраняется.</p>}{form.method&&<label>Метод фактической себестоимости<select value={form.method} disabled={locked} onChange={e=>{if(editable()&&formRef.current===form)setForm({...form,method:e.target.value as StockCostMethod});}}><option value="average">Средневзвешенная</option><option value="fifo">FIFO</option></select><small>Средневзвешенная — общая средняя стоимость остатка; FIFO — стоимость первых поступлений. Порядок выдачи партий по срокам годности не изменяется.</small></label>}
 {(form.intent.mode==='cost_enable'||form.intent.mode==='opening'&&form.method||form.intent.row.summary?.cost&&(form.intent.mode==='intake'||form.intent.mode==='adjust'))&&<label>Фактическая стоимость {form.intent.mode==='adjust'?'только добавленного количества':'всего указанного количества'}, ₽ (необязательно)<input inputMode="decimal" value={form.actual??''} placeholder="Неизвестна" disabled={locked} onChange={e=>{if(editable()&&formRef.current===form)setForm({...form,actual:e.target.value});}}/><small>Пусто — неизвестно (при нулевом остатке стоимость 0), 0 — бесплатно. Оплата не регистрируется.</small></label>}
 {form.intent.mode==='writeoff'&&<label>Причина (необязательно)<select value={form.reason??''} disabled={locked} onChange={e=>{const value=e.target.value;if(editable()&&formRef.current===form&&(value===''||value==='spoilage'||value==='other'))setForm({...form,reason:value||undefined});}}><option value="">Не указана</option><option value="spoilage">Порча</option><option value="other">Прочее</option></select></label>}
 {previewError&&<p className="muted">{previewError}</p>}{preview&&<div className="notice"><strong>Предварительно</strong>{valuation(preview.after,form.intent.row.item.unit)}<p>Физически до: {preview.before?stockQty(preview.before.physicalMilli,form.intent.row.item.unit):'Неизвестно'} · после: {stockQty(preview.after.physicalMilli,form.intent.row.item.unit)}.</p><p>После: резерв {stockQty(preview.after.reservedMilli,form.intent.row.item.unit)}, доступно {stockQty(preview.after.availableMilli,form.intent.row.item.unit)}, нехватка {stockQty(preview.after.shortMilli,form.intent.row.item.unit)}.</p>{(form.intent.mode==='adjust'||form.intent.mode==='writeoff')&&preview.before&&preview.physicalDeltaMilli!==null&&<><p>Разница физического остатка: {preview.physicalDeltaMilli>0?'+':preview.physicalDeltaMilli<0?'−':''}{stockQty(Math.abs(preview.physicalDeltaMilli),form.intent.row.item.unit)}.</p><p>Резерв: {stockQty(preview.before.reservedMilli,form.intent.row.item.unit)} → {stockQty(preview.after.reservedMilli,form.intent.row.item.unit)}. Нехватка: {stockQty(preview.before.shortMilli,form.intent.row.item.unit)} → {stockQty(preview.after.shortMilli,form.intent.row.item.unit)}.</p>{preview.after.reservedMilli<preview.before.reservedMilli&&<p className="notice">Физического резерва станет меньше. Подтверждённые обязательства по заказам не отменяются.</p>}<p className="muted">История сохраняется. Исправление возможно новым явным движением склада; заказы и оплата не меняются.</p></>}</div>}
 <div className="actions"><button className="btn" type="submit" disabled={locked||loading||stale||!preview}>Подтвердить движение</button><button className="btn secondary" type="button" disabled={locked} onClick={()=>{if(editable()&&formRef.current===form){setForm(null);setError('');}}}>Отмена</button></div></form></section>}
 {!loading&&!loadError&&row?.ledger&&<section className="card"><h2>История движений</h2><p className="muted">В порядке записи, последние {Math.min(historyLimit,row.ledger.events.length)} из {row.ledger.events.length}.</p>{row.ledger.events.slice(-historyLimit).map(event=><p className="order-line-view" key={event.opId}>#{event.revision} · {stockMovementLabel(event,row.item.unit)}</p>)}{historyLimit<row.ledger.events.length&&<button className="btn secondary" disabled={locked} onClick={()=>setHistoryLimit(n=>n+20)}>Показать ещё</button>}</section>}</>;
 const rows=snapshot?.rows.filter(r=>r.item.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))??[];
 return <><div className="heading"><div><h1>Склад</h1><p className="muted">Физические товары из каталога, один локальный склад.</p>{snapshot?.rows.some(r=>r.summary?.expiry)&&<label>Предупреждать о сроке, дней <select value={expiryDays} onChange={e=>{const n=Number(e.target.value);if([3,7,14,30].includes(n))setExpiryDays(n);}}>{[3,7,14,30].map(n=><option key={n} value={n}>{n}</option>)}</select></label>}</div><div className="actions"><button className="btn secondary" disabled={locked||loading||!store} onClick={()=>{if(store&&editable()&&purchaseReady()&&selectedRef.current===null){const chosen={store,businessId};draftRef.current=chosen;setDraftOpen(chosen);}}}>Черновик закупки</button><button className="btn secondary" disabled={locked||loading||!store} onClick={()=>{if(store&&editable()&&purchaseReady()&&selectedRef.current===null){const chosen={store,businessId};supplierRef.current=chosen;setSupplierOpen(chosen);}}}>Поставщики</button><button className="btn secondary" disabled={locked||loading} onClick={()=>void refresh()}>Обновить</button><button type="button" className="btn" disabled={locked||loading||!snapshot||!!loadError||snapshotRef.current!==snapshot||snapshotOwner.current!==store} onClick={()=>{if(snapshot)openPurchase(snapshot);}}>Список к закупке</button><button className="btn secondary" disabled={locked||loading||!snapshot||!snapshot.rows.length} onClick={()=>{if(store&&purchaseReady()&&!draftRef.current&&!supplierRef.current&&!openingRef.current&&!purchaseRef.current&&!busyRef.current&&!pendingRef.current&&selectedRef.current===null&&snapshotRef.current===snapshot&&snapshotOwner.current===store){const chosen={store,businessId};openingRef.current=chosen;setOpeningImport(chosen);}}}>Импорт начальных остатков</button></div></div>{alerts}{loading&&<p role="status">Загрузка склада…</p>}
 {!loading&&!loadError&&snapshot&&<><section className="card order-filter"><label>Поиск товара<input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label></section>{!snapshot.rows.length?<section className="card"><h2>Нет товаров для склада</h2><p>Добавьте физический товар в каталоге.</p></section>:!rows.length?<section className="card">Нет товаров по поиску.</section>:<div className="grid card-grid">{rows.map(r=><article key={r.item.id} className="card directory-card"><h2>{r.item.name}</h2><p className="muted">{UNITS[r.item.unit]} · {r.item.active?'Активная':'Неактивная'} позиция</p>{r.summary?metrics(r.summary,r.item.unit):<p>Учёт не включён · Остаток неизвестен</p>}{r.summary&&expiryMetrics(r.summary,r.item.unit,expiryDays)}{r.summary&&valuation(r.summary,r.item.unit)}{minimumStatus(r)}<button className="btn secondary" disabled={locked} onClick={()=>select(r.item.id,!r.ledger)}>{r.ledger?'Открыть товар':'Включить учёт'}</button></article>)}</div>}</>}
 </>;
}
