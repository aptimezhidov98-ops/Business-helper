import {BonusSelector,BonusRuleManager,BonusAccountPanel,type BonusChoice,type BonusApproval} from './BonusControls.tsx';
import {systemLocationPin,SYSTEM_LOCATION_NAME,type LocationPin,type LocationAllocation} from '../../../packages/domain/src/stock-locations.ts';
import {normalizeOrderLocationSources,type OrderLocationSource,type LocationOrderCommand} from './order-stock.ts';
import {DiscountSelector,DiscountRuleManager,type DiscountChoice} from './DiscountControls.tsx';
import {discountBasisForOrder} from '../../../packages/domain/src/loyalty-discount.ts';
import type {QuickDiscountApproval,QuickLocationSource} from './local-backup.ts';
import {orderPriority} from '../../../packages/domain/src/business-alerts.ts';
import type {OrderPriority} from '../../../packages/domain/src/orders.ts';
import {watchStockCivilDay,lotFormEvidence,existingLotField,renderLotFields,type LotField} from './lot-form.ts';
import {lotTotal} from '../../../packages/domain/src/stock-lots.ts';
import {CASH_METHODS,normalizePaymentMetadata,type CashMethod,type PaymentMetadata} from '../../../packages/domain/src/payment-reference.ts';
import type {DocumentTemplate} from '../../../packages/domain/src/document-template.ts';
import { useEffect,useLayoutEffect,useRef,useState,type FormEvent } from 'react';
import {CATALOG_PIN_LIMIT,catalogPins,orderWorkflow,initialOrderStage,sameOrderStage,type OrderWorkflow,type OrderStage,type OrderBoardGrouping} from '../../../packages/domain/src/workspace.ts';
import { applyOrderCommand,createOrder,orderActionFingerprint,orderSummary,canArchiveOrder,archiveObligations,type Order,type OrderAction,type OrderCommand,type Unit } from '../../../packages/domain/src/orders.ts';
import {quotePrepayment,prepaymentQuoteKey,type PrepaymentQuote} from '../../../packages/domain/src/prepayment.ts';
import type {CostingSnapshot} from '../../../packages/domain/src/costing.ts';
import {demandQuantityDisplay,type DemandAmount,type DemandSource,type UnresolvedDemand,type DraftComponentDemand} from './component-demand.ts';
import {approveMaterialPlan,materialProductionNorm,prepareMaterialMovement} from './material-order.ts';
import {unmade,ready} from '../../../packages/domain/src/order-material.ts';
import { formatMoney,parseMoney,parseQuantity } from '../../../packages/domain/src/money.ts';
import { captureOrderIntent,commandFromIntent,createOrderPreview,localOrderDate,displayAmount,filterOrders,formFromOrder,repeatOrderForm,recentCatalogItems,formatQuantity,makeEditConflict,resolveOrderEdit,makeLineForm,makeOrderForm,orderBoard,workflowBoard,workStageCaption,ORDER_STATUSES,STATUS_LABEL,selectOrderClient,clearOrderClient,selectCatalogLine,detachCatalogLine,orderEditAction,captureOrderCreation,affectedCatalogLineIds,type OrderCreationAttempt,ORDER_CHANNEL,UNITS,type LineForm,type OrderFilter,type OrderForm,type OrderIntent,type OrderEditConflict } from './order-view.ts';
import {QuickSaleRejectedError,type LocalStore,type StateRecord} from './local-store.ts';
import { OrderDocuments } from './OrderDocuments.tsx';

import type { Client } from '../../../packages/domain/src/clients.ts';
import type { CatalogItem } from '../../../packages/domain/src/catalog.ts';
import { OrderSourceConflictError,OrderStageConflictError } from './order-store.ts';
import { searchClients,filterCatalog,prepaymentCaption,type DirectoryEntry,DIRECTORY_CHANNEL } from './directory-view.ts';
import {capturePhysicalReturn,preparePhysicalReturn,stockReceiptStatus,stockReturnReceiptCommand,stockReturnCurrent,stockModeLabel,stockQty,type PhysicalReturnIntent,type OrderStockSnapshot} from './stock-view.ts';
import type {StockReturnCommand} from './stock-store.ts';

export {ORDER_CHANNEL};
type ActionForm={bonus?:BonusApproval;bonusGeneration?:number;kind:'receive'|'refund'|'fulfill_line'|'cancel_line'|'cancel_all'|'set_price'|'manufacture_line'|'confirm_materials'|'confirm_prepayment';lineId?:string;value:string;intent:OrderIntent;materialSnapshot?:OrderStockSnapshot;entries?:Readonly<Record<string,string>>;prepayment?:PrepaymentQuote;prepaymentDue?:string;payment?:PaymentDraft;discount?:QuickDiscountApproval};
type PinBasis={readonly revision:number;readonly ids:readonly string[]};
function pinBasis(record:StateRecord,businessId:string):PinBasis{
 const w=record.state.workspace;if(!w||w.id!==businessId)throw new Error('Закрепления относятся к другому бизнесу.');return {revision:record.revision,ids:catalogPins(w)};
}
const pinnable=(item:CatalogItem)=>item.active&&(item.kind==='product'||item.kind==='service');
type RepeatReview=Omit<ReturnType<typeof repeatOrderForm>,'form'>;
type PaymentChoice=''|'full'|'partial'|'none';
type PaymentDraft={date:string;method:CashMethod|'';source:string;account:string};
const emptyPaymentDetails=():PaymentDraft=>({date:localOrderDate(),method:'',source:'',account:''});
type QuickPayment={choice:PaymentChoice;amount:string;payment:PaymentDraft};
const emptyPayment=():QuickPayment=>({choice:'',amount:'',payment:emptyPaymentDetails()});
function paymentMetadata(draft:PaymentDraft):PaymentMetadata|undefined{
 const fields={...(draft.date?{date:draft.date}:{}),...(draft.method?{method:draft.method}:{}),...(draft.source.trim()?{source:draft.source}:{}),...(draft.account.trim()?{account:draft.account}:{})};
 return Object.keys(fields).length?normalizePaymentMetadata(fields):undefined;
}
function paymentFields(draft:PaymentDraft,disabled:boolean,change:(patch:Partial<PaymentDraft>)=>void){return <>
 <p className="muted">Уточните реквизиты движения. Дату можно изменить или оставить пустой; пустые поля означают, что сведения не указаны.</p>
 <label>Фактическая дата оплаты / возврата (необязательно)<input aria-label="Фактическая дата оплаты" type="date" disabled={disabled} value={draft.date} onChange={e=>change({date:e.target.value})}/></label>
 <label>Способ оплаты<select aria-label="Способ оплаты" value={draft.method} disabled={disabled} onChange={e=>change({method:e.target.value as PaymentDraft['method']})}><option value="">Не указан</option>{Object.entries(CASH_METHODS).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></label>
 <label>Счёт (необязательно)<input aria-label="Счёт оплаты" placeholder="Например, Касса" maxLength={100} disabled={disabled} value={draft.account} onChange={e=>change({account:e.target.value})}/></label>
 <label>Источник / получатель (необязательно)<input aria-label="Источник оплаты" maxLength={200} disabled={disabled} value={draft.source} onChange={e=>change({source:e.target.value})}/></label>
 </>;}
function paymentCaption(payment:PaymentMetadata|undefined){return [payment?.date??'Дата не указана',payment?.method?CASH_METHODS[payment.method]:'Способ не указан',payment?.account??'Счёт не указан',...(payment?.source?[payment.source]:[])].join(' · ');}
function quickReceived(payment:QuickPayment,total:number|null):number|null{
 if(total===null||payment.choice==='')return null;
 if(payment.choice==='none')return 0;if(payment.choice==='full')return total;if(payment.choice!=='partial')return null;
 try{const value=parseMoney(payment.amount);return value>0&&value<total?value:null;}catch{return null;}
}
type CreateAttempt=OrderCreationAttempt&{readonly received?:number;readonly payment?:PaymentMetadata;readonly automaticStage?:OrderStage|null;readonly locations?:readonly QuickLocationSource[];readonly discount?:QuickDiscountApproval};
type LocationChoice={readonly kind:'order';readonly command:LocationOrderCommand;readonly groups:readonly QuickLocationSource[];readonly places:readonly (LocationPin&{name:string})[]}|{readonly kind:'quick';readonly attempt:CreateAttempt;readonly groups:readonly QuickLocationSource[];readonly places:readonly (LocationPin&{name:string})[]};
const actualPlaceKey=(p:LocationPin)=>p.id+':'+p.revision;
function selectedSources(sources:readonly OrderLocationSource[]):OrderLocationSource[]{return normalizeOrderLocationSources(sources.map(source=>{if(source.location.kind!=='take')throw Error('Не указаны фактические места выдачи.');const merged=new Map<string,LocationAllocation>();for(const r of source.location.rows){const key=JSON.stringify([r.place.id,r.lotId]),old=merged.get(key);merged.set(key,{...r,quantityMilli:(old?.quantityMilli??0)+r.quantityMilli});}return {...source,location:{kind:'take',rows:[...merged.values()]}};}));}
type WorkflowEdit={base:OrderWorkflow;draft:OrderWorkflow};
type Editing={form:OrderForm;existing:Order|null;detailsOnly:boolean;repeat?:RepeatReview;quick?:QuickPayment;automaticStage?:OrderStage|null};
function initialStageChanged(edit:Editing,workflow:OrderWorkflow):boolean{
 return !edit.existing&&!edit.quick&&(edit.automaticStage!==undefined&&!sameOrderStage(edit.automaticStage,initialOrderStage(workflow))||!!edit.form.workStage&&!workflow.stages.some(stage=>sameOrderStage(stage,edit.form.workStage)));
}
function initialStageForm(form:OrderForm,workflow:OrderWorkflow){
 const automaticStage=initialOrderStage(workflow);return {form:{...form,workStage:automaticStage},automaticStage};
}
const repeatLineLabels={manual:'Ручная позиция: прежняя цена не перенесена.',missing:'Карточка больше недоступна.',inactive:'Карточка неактивна.',unit_changed:'Единица измерения карточки изменилась. Проверьте количество.'};
function repeatReviewNeeded(edit:Editing):boolean{return !!edit.repeat&&(edit.repeat.clientIssue!==null||Object.keys(edit.repeat.lineIssues).length>0);}
const errorText=(e:unknown)=>e instanceof Error?e.message:'Не удалось сохранить заказ.';
const unitEntries=Object.entries(UNITS) as [Unit,string][];

const clientCaption=(value:Pick<OrderForm,'clientId'|'clientSnapshot'>)=>value.clientSnapshot?`${value.clientSnapshot.name} · данные на момент выбора (версия ${value.clientSnapshot.clientRevision})`:value.clientId?`Имя не сохранено (старая ссылка ${value.clientId})`:'Не указан';
function archivedBalance(order:Order):string{
 const due=archiveObligations(order);if(!due)return '';
 if(due.remainingDue===null||due.refundDue===null)return 'Сумма задолженности или возврата не определена.';
 return [due.remainingDue>0?'Осталось получить: '+formatMoney(due.remainingDue)+'.':'',due.refundDue>0?'Нужно вернуть: '+formatMoney(due.refundDue)+'.':''].filter(Boolean).join(' ');
}
function costingAmount(amount:number|null){return amount===null?'Неизвестно':formatMoney(amount);}
function savedCostingDetails(snapshot:CostingSnapshot){return <div className="notice"><p>Выход партии: {formatQuantity(snapshot.output.quantityMilli)} {UNITS[snapshot.output.unit]}.</p><p>Себестоимость единицы расчёта: {costingAmount(snapshot.result.unitCost)} · Цена единицы расчёта: {costingAmount(snapshot.result.unitPrice)}.</p><p>Накладные затраты: {costingAmount(snapshot.result.overheadCost)}.</p>{snapshot.lines.map(row=><p key={row.id}><strong>{row.label}</strong> · {formatQuantity(row.consumed.quantityMilli)} {UNITS[row.consumed.unit]} · Затраты: {costingAmount(row.cost)}</p>)}<p className="muted">Это сохранённый состав партии при выборе карточки, не расход по заказу. Цена и себестоимость самого заказа остаются сохранёнными отдельно.</p></div>;}
function demandText(value:DemandAmount,unit:Unit){return demandQuantityDisplay(value)+' '+UNITS[unit];}
const demandIssues={fractional_piece:'Дробное штучное количество — уточните норму.',sub_milli:'Точнее 0,001 единицы — уточните норму.',overflow:'Количество превышает допустимую точность склада — требуется уточнение.'};
const unresolvedLabels:Record<UnresolvedDemand['reason'],string>={manual_component:'Без складской связи',manual_order:'Ручная позиция, состав не задан',missing_recipe:'Версия расчёта не связана с карточкой при выборе',missing_source:'Складская карточка недоступна',incompatible_source:'Вид или единица складской карточки изменились'};
function demandOrigin(source:DemandSource|UnresolvedDemand['source'],direct=false){
 return <><strong>{source.costingName?source.orderLabel+' · '+source.componentLabel:(direct?'Прямая позиция заказа: ':'Позиция заказа: ')+source.orderLabel}</strong>{source.costingName&&<> · {source.costingName}, версия расчёта {source.costingRevision}</>}{source.catalogVersion!==null&&<> · версия источника {source.catalogVersion}</>}{source.amount?<><p>Норма: {demandText(source.amount,source.unit)}</p>{source.amount.issue&&<p>{demandIssues[source.amount.issue]}</p>}</>:<p>Норма материалов неизвестна.</p>}</>;
}
function demandView(demand:DraftComponentDemand,prefix:string,expanded:string|null,toggle:(key:string)=>void){
 return <section className="card"><h2>Потребность материалов</h2><p className="muted">Это норма для черновика, не резерв и не фактический расход. Сумма включает связанные компоненты и прямые товарные позиции. При подтверждении заказа проверьте общую норму для резерва. Фактический расход подтверждается отдельно.</p>
 {demand.groups.map(group=>{const key=prefix+'@sku@'+group.catalogId,open=expanded===key;return <div key={group.catalogId} className="order-line-view"><strong>{group.name}</strong><p>Нужно: {demandText(group.required,group.unit)} · Доступно: {group.availableMilli===null?'Неизвестно':stockQty(group.availableMilli,group.unit)} · Не хватает: {group.shortage===null?'Не определено':demandText(group.shortage,group.unit)}</p>
 {group.required.issue&&<p className="notice">{demandIssues[group.required.issue]}</p>}{!group.required.issue&&group.sources.some(s=>s.amount.issue)&&<p className="notice">Дробные нормы по отдельным строкам суммируются; округляется только общая норма материала.</p>}
 {group.availableMilli===null&&<p className="muted">Складской учёт не включён, остаток неизвестен.</p>}{!group.active&&<p className="muted">Текущая карточка неактивна; перед будущим расходом её нужно проверить.</p>}
 <button type="button" className="btn secondary" aria-expanded={open} onClick={()=>toggle(key)}>{open?'Скрыть источники потребности':'Из чего сложилась потребность'}</button>{open&&group.sources.map(source=><div key={source.orderLineId+'@'+source.componentId}>{demandOrigin(source,true)}</div>)}</div>;})}
 {!demand.groups.length&&<p className="muted">Нет количества с подтверждённой связью со складским товаром.</p>}
 {demand.unresolved.length>0&&<div className="notice"><p>Часть строк не включена в общую норму по складу: нет надёжной связи или состава. Остатки для них не угадываются.</p><button type="button" className="btn secondary" aria-expanded={expanded===prefix+'@unresolved'} onClick={()=>toggle(prefix+'@unresolved')}>Строки без подтверждённого склада: {demand.unresolved.length}</button>{expanded===prefix+'@unresolved'&&demand.unresolved.map(({reason,source})=><div key={source.orderLineId+'@'+source.componentId} className="order-line-view">{demandOrigin(source)}<p>{unresolvedLabels[reason]}</p></div>)}</div>}
 </section>;
}
function materialQuantity(value:string){if(/^0+(?:[.,]0{1,3})?$/.test(value.trim()))return 0;return parseQuantity(value);}
function shownNorm(exact:string,qty:number|null,unit:Unit){return qty===null?exact+' '+UNITS[unit]:stockQty(qty,unit);}
function catalogCaption(line:Pick<LineForm,'catalogSnapshot'>){const s=line.catalogSnapshot;return s?`${s.name} · данные на момент выбора (версия ${s.catalogVersion}) · Цена в каталоге при выборе: ${s.unitPrice===null?'Уточняется':formatMoney(s.unitPrice)} · Себестоимость в каталоге при выборе: ${s.unitCost===null?'Неизвестна':formatMoney(s.unitCost)}`:'';}

export function OrdersPanel({store,businessId,businessName,documentTemplate,workflow=orderWorkflow({profile:'universal'}),onSaveWorkflow,demo,demoEntries,parentBusy,isParentBusy,onChanged,onWorkspaceChanged,onInteractionState}:{store:LocalStore|null;businessId:string;businessName:string;documentTemplate?:DocumentTemplate;workflow?:OrderWorkflow;onSaveWorkflow?:(base:OrderWorkflow,next:OrderWorkflow)=>Promise<boolean>;demo:boolean;demoEntries:readonly DirectoryEntry[];parentBusy:boolean;isParentBusy:()=>boolean;onChanged:()=>void;onWorkspaceChanged:()=>void;onInteractionState:(dirty:boolean,busy:boolean)=>void}){
 // Use a new identity on every context transition, even A → B → A.
 // Matching business/order IDs and revisions alone do not prove which store
 // supplied the order list or its asynchronously read detail snapshot.
 const scopeRef=useRef({store,businessId,demo});
 if(scopeRef.current.store!==store||scopeRef.current.businessId!==businessId||scopeRef.current.demo!==demo)scopeRef.current={store,businessId,demo};
 const scope=scopeRef.current,activeScope=useRef(scope);
 const [orderList,setOrderList]=useState<{scope:typeof scope;orders:Order[];refreshing?:true}|null>(demo?{scope,orders:[]}:null);
 const listCurrent=orderList?.scope===scope,orders=listCurrent?orderList.orders:[];
 const scopeCurrent=()=>scopeRef.current===scope;

 const [loading,setLoading]=useState(!demo);
 const [loadError,setLoadError]=useState('');
 const [error,setError]=useState('');
 const [success,setSuccess]=useState('');
 const [busy,setBusy]=useState(false);
 const busyRef=useRef(false),loadSeq=useRef(0),pendingRefresh=useRef(false),channel=useRef<BroadcastChannel|null>(null),workspaceChannel=useRef<BroadcastChannel|null>(null);
 const [filter,setFilter]=useState<OrderFilter>('all'),[search,setSearch]=useState(''),[mode,setMode]=useState<'list'|'board'>('list');
 const [groupingOverride,setGrouping]=useState<OrderBoardGrouping|null>(null),grouping=groupingOverride??workflow.boardGrouping??'stage';
 const [workflowEditor,setWorkflowEditorState]=useState<WorkflowEdit|null>(null),workflowEditorRef=useRef<WorkflowEdit|null>(null);
 function setWorkflowEditor(next:WorkflowEdit|null){workflowEditorRef.current=next;setWorkflowEditorState(next);}

 const [bonusManager,setBonusManager]=useState(false),[bonusAccount,setBonusAccount]=useState(false);const [ruleManager,setRuleManagerState]=useState(false),ruleManagerRef=useRef(false),ruleManagerToken=useRef(0),[ruleManagerBusy,setRuleManagerBusy]=useState(false);function setRuleManager(value:boolean){if(ruleManagerRef.current!==value)ruleManagerToken.current++;ruleManagerRef.current=value;setRuleManagerState(value);if(!value)setRuleManagerBusy(false);}
 const [bonusState,setBonusState]=useState<{target:string;key:string;choice:BonusChoice}|null>(null),bonusRef=useRef<typeof bonusState>(null);function setBonus(next:typeof bonusState){bonusRef.current=next;setBonusState(next);}
 const [discountState,setDiscountState]=useState<{target:string;key:string;choice:DiscountChoice}|null>(null),discountRef=useRef<typeof discountState>(null);function setDiscount(next:typeof discountState){discountRef.current=next;setDiscountState(next);}
 const [selectedId,setSelectedIdState]=useState<string|null>(null),selectedIdRef=useRef<string|null>(null);
 function setSelectedId(id:string|null){if(selectedIdRef.current!==id)setDiscount(null);selectedIdRef.current=id;setSelectedIdState(id);}
 const [editing,setEditingState]=useState<Editing|null>(null),editingRef=useRef<Editing|null>(null);
 // Reject callbacks from a cancelled or replaced draft without waiting for
 // React rerender, just as confirmed order actions are retired.
 function setEditing(next:Editing|null|((previous:Editing|null)=>Editing|null)){
  const current=typeof next==='function'?next(editingRef.current):next;
  editingRef.current=current;setEditingState(current);
 }
 const [actionForm,setActionFormState]=useState<ActionForm|null>(null);
 // A rendered callback can arrive after cancellation, another form opening
 // or an input change. Retire that exact form synchronously, not only after
 // React rerenders; the busy guard still owns a command already submitted.
 const actionFormRef=useRef<ActionForm|null>(null);
 function setActionForm(next:ActionForm|null|((previous:ActionForm|null)=>ActionForm|null)){
  const current=typeof next==='function'?next(actionFormRef.current):next;
  actionFormRef.current=current;setActionFormState(current);
 }
 const [returnForm,setReturnFormState]=useState<{intent:PhysicalReturnIntent;value:string;lots?:LotField[];place?:string}|null>(null),[failedReturn,setFailedReturn]=useState<StockReturnCommand|null>(null);
 const returnFormRef=useRef<typeof returnForm>(null);function setReturnForm(next:typeof returnForm){returnFormRef.current=next;setReturnFormState(next);}
 const [expandedCosting,setExpandedCosting]=useState<string|null>(null),[expandedDemand,setExpandedDemand]=useState<string|null>(null);
 const snapshotStore=useRef<LocalStore|null>(null);
 const returnPending=useRef<StockReturnCommand|null>(null),stockRef=useRef<OrderStockSnapshot|null>(null),stockSeq=useRef(0);
 const [stockSnapshot,setStockSnapshot]=useState<OrderStockSnapshot|null>(null),[stockLoading,setStockLoading]=useState(false),[stockError,setStockError]=useState(''),[stockEpoch,setStockEpoch]=useState(0);
 const [locationChoice,setLocationChoiceState]=useState<LocationChoice|null>(null),locationChoiceRef=useRef<LocationChoice|null>(null);
 function setLocationChoice(next:LocationChoice|null){locationChoiceRef.current=next;setLocationChoiceState(next);}
 const [failedCommand,setFailedCommandState]=useState<LocationOrderCommand|null>(null);
 const failedCommandRef=useRef<LocationOrderCommand|null>(null);
 function setFailedCommand(next:LocationOrderCommand|null){failedCommandRef.current=next;setFailedCommandState(next);}
 const [failedCreate,setFailedCreateState]=useState<CreateAttempt|null>(null);
 // A retry is authorized only while its exact unresolved attempt is current.
 // Retire it synchronously on rejection, confirmed success or scope change.
 const failedCreateRef=useRef<CreateAttempt|null>(null);
 function setFailedCreate(next:CreateAttempt|null){failedCreateRef.current=next;setFailedCreateState(next);}
 const [sourceConflict,setSourceConflict]=useState<OrderSourceConflictError|null>(null);
 const [sourceConflictLines,setSourceConflictLines]=useState<string[]>([]);
 const [sourceSearch,setSourceSearch]=useState('');
 const [catalogSearch,setCatalogSearch]=useState<Record<string,string>>({});
 const [choices,setChoices]=useState<{clients:Client[]|null;catalog:CatalogItem[]|null;clientError:string;catalogError:string;pins:PinBasis|null;pinError:string;loading:boolean;sequence:number}>({clients:null,catalog:null,clientError:'',catalogError:'',pins:null,pinError:'',loading:false,sequence:0});
 const choiceSeq=useRef(0);
 const [editConflict,setEditConflict]=useState<OrderEditConflict|null>(null);
 const actionRef=useRef<HTMLElement|null>(null);
 useEffect(()=>{if(actionForm||returnForm){const section=actionRef.current;section?.scrollIntoView({block:'start'});(section?.querySelector('input')??section?.querySelector('h2'))?.focus();}},[actionForm?.kind,actionForm?.lineId,returnForm?.intent.command.lineId]);

 function upsert(order:Order){
  if(!scopeCurrent()||order.businessId!==businessId)return;
  setOrderList(current=>current?.scope===scope?{...current,orders:current.orders.some(o=>o.id===order.id)?current.orders.map(o=>o.id===order.id&&o.revision<=order.revision?order:o):[...current.orders,order]}:current);
 }
 function invalidateStock(){stockSeq.current++;stockRef.current=null;snapshotStore.current=null;setStockSnapshot(null);}
 async function refresh(){
  if(!scopeCurrent()||demo)return;
  if(!store){setLoadError('Локальное хранилище недоступно.');setLoading(false);return;}
  if(busyRef.current){pendingRefresh.current=true;return;}
  const seq=++loadSeq.current;invalidateStock();
  setOrderList(current=>current?.scope===scope?{...current,refreshing:true}:current);
  pendingRefresh.current=false;if(!listCurrent)setLoading(true);
  try{
   const next=await store.listLocalOrders();
   if(next.some(o=>o.businessId!==businessId))throw new Error('Заказы относятся к другому бизнесу.');
   if(scopeCurrent()&&seq===loadSeq.current){setOrderList({scope,orders:next});setLoadError('');setStockEpoch(n=>n+1);}
  }catch(e){if(scopeCurrent()&&seq===loadSeq.current){setLoadError(errorText(e));setStockLoading(false);setStockError('Актуальные остатки не подтверждены.');}}
  finally{if(scopeCurrent()&&seq===loadSeq.current)setLoading(false);}
 }
 useEffect(()=>{
  if(activeScope.current!==scope){
   activeScope.current=scope;setGrouping(null);invalidateStock();busyRef.current=false;pendingRefresh.current=false;returnPending.current=null;
   setOrderList(demo?{scope,orders:[]}:null);setRuleManager(false);setBonusManager(false);setBonusAccount(false);setRuleManagerBusy(false);setDiscount(null);setBonus(null);setWorkflowEditor(null);setSelectedId(null);setEditing(null);setActionForm(null);setReturnForm(null);setFailedReturn(null);setLocationChoice(null);setFailedCommand(null);setFailedCreate(null);setSourceConflict(null);setSourceConflictLines([]);setEditConflict(null);setExpandedCosting(null);setExpandedDemand(null);setBusy(false);setError('');setSuccess('');setLoadError('');setLoading(!demo);
  }
  if(demo){setLoading(false);return;}
  const workspace='BroadcastChannel'in window?new BroadcastChannel('business-helper-local'):null;
  workspaceChannel.current=workspace;
  if(workspace)workspace.onmessage=()=>{void refresh();if(editingRef.current)void refreshSources();};
  if('BroadcastChannel'in window){
   const bc=new BroadcastChannel(ORDER_CHANNEL);channel.current=bc;
   bc.onmessage=e=>{if(e.data?.businessId===businessId)void refresh();};
  }
  void refresh();
  const focus=()=>void refresh();window.addEventListener('focus',focus);
  return ()=>{loadSeq.current++;workflowEditorRef.current=null;failedCreateRef.current=null;failedCommandRef.current=null;workspace?.close();if(workspaceChannel.current===workspace)workspaceChannel.current=null;channel.current?.close();channel.current=null;window.removeEventListener('focus',focus);};
 },[scope]);
 async function refreshSources(){
  if(!scopeCurrent()||demo)return;
  const seq=++choiceSeq.current;
  setChoices(prev=>({...prev,loading:true}));
  if(!store){setChoices({clients:null,catalog:null,clientError:'Справочник клиентов недоступен.',catalogError:'Каталог недоступен.',pins:null,pinError:'Закрепления недоступны.',loading:false,sequence:seq});return;}
  const [clients,catalog,pinState]=await Promise.allSettled([store.listLocalClients(),store.listLocalCatalogItems(),store.readState().then(row=>pinBasis(row,businessId))]);
  if(!scopeCurrent()||seq!==choiceSeq.current)return;
  setChoices({clients:clients.status==='fulfilled'?clients.value:null,catalog:catalog.status==='fulfilled'?catalog.value:null,
   clientError:clients.status==='rejected'?errorText(clients.reason):'',catalogError:catalog.status==='rejected'?errorText(catalog.reason):'',pins:pinState.status==='fulfilled'?pinState.value:null,pinError:pinState.status==='rejected'?errorText(pinState.reason):'',loading:false,sequence:seq});
 }
 const editingSources=!!editing;
 useEffect(()=>{
  if(!editingSources||demo)return;
  const bc='BroadcastChannel'in window?new BroadcastChannel(DIRECTORY_CHANNEL):null;
  if(bc)bc.onmessage=e=>{if(e.data?.businessId===businessId)void refreshSources();};
  if(!editing?.repeat)void refreshSources();const focus=()=>void refreshSources();window.addEventListener('focus',focus);
  return()=>{choiceSeq.current++;bc?.close();window.removeEventListener('focus',focus);};
 },[editingSources,store,businessId,demo]);
 useLayoutEffect(()=>{onInteractionState(Boolean(ruleManager||workflowEditor||editing||actionForm||returnFormRef.current||locationChoice||failedCommand||failedCreate||failedReturn||editConflict),busy||ruleManagerBusy||Boolean(failedCommand||failedCreate||failedReturn));return()=>onInteractionState(false,false);},[ruleManager,ruleManagerBusy,workflowEditor,editing,actionForm,returnForm,locationChoice,failedCommand,failedCreate,failedReturn,editConflict,busy]);
 useEffect(()=>{
  const warn=(event:BeforeUnloadEvent)=>{if(ruleManager||workflowEditor||editing||actionForm||returnFormRef.current||locationChoiceRef.current||busyRef.current||returnPending.current||failedCommand||failedCreate||editConflict){event.preventDefault();event.returnValue='';}};
  window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
 },[ruleManager,workflowEditor,editing,actionForm,returnForm,failedCommand,failedCreate,editConflict]);
 function notify(stockChanged=false){
  if(!demo){try{channel.current?.postMessage({businessId,stockChanged});}catch{}onChanged();}
 }
 function begin(preserveStock=false){
  if(!scopeCurrent()||!listCurrent||isParentBusy()||busyRef.current)return false;
  busyRef.current=true;onInteractionState(true,true);setBusy(true);setError('');setSuccess('');loadSeq.current++;if(!preserveStock)invalidateStock();
  return true;
 }
 function end(preserveStock=false){
  if(!scopeCurrent())return;
  busyRef.current=false;setBusy(false);
  if(pendingRefresh.current)void refresh();else if(!preserveStock)setStockEpoch(n=>n+1);
 }
 function reportSourceConflict(error:OrderSourceConflictError){
  setSourceConflict(error);setSourceConflictLines(error.sourceKind==='catalog'?(error.affectedLineIds!==undefined?[...error.affectedLineIds]:editing?affectedCatalogLineIds(editing.form,editing.existing,error.sourceId):[]):[]);setFailedCommand(null);setFailedCreate(null);
  setError(error.message+' Заказ не изменён. Обновите справочник, явно выберите источник заново или отвяжите его.');
 }
 async function sourcePlaces(groups:readonly QuickLocationSource[]){const snapshot=await store!.readLocalLocations();if(snapshot.businessId!==businessId||groups.some(g=>g.sources.some(s=>s.directoryRevision!==snapshot.directoryRevision||s.generation!==snapshot.generation)))throw Error('Места хранения изменились. Обновите исходные данные.');return [{...systemLocationPin,name:SYSTEM_LOCATION_NAME},...snapshot.locations.filter(p=>!p.archived)];}
 function submitLocationChoice(choice:LocationChoice){if(locationChoiceRef.current!==choice||!scopeCurrent()||busyRef.current||isParentBusy())return;try{const groups=choice.groups.map(g=>({...g,sources:selectedSources(g.sources)}));setLocationChoice(null);if(choice.kind==='order')void runCommand({...choice.command,locationSources:groups[0].sources});else void executeCreate({...choice.attempt,locations:groups});}catch(e){setError(errorText(e));}}
 async function runCommand(command:LocationOrderCommand,retry=false):Promise<boolean>{
  const needsPreview=!retry&&!command.locationSources&&!!stockRef.current?.locationOptions&&['fulfill_line','manufacture_line'].includes(command.action.type);
  if(locationChoiceRef.current||(retry?failedCommandRef.current!==command:failedCommandRef.current!==null)||failedCreateRef.current||returnPending.current||returnFormRef.current||!begin(needsPreview))return false;
  let previewOnly=false;try{
   let next:Order;
   if(demo){
    const current=orders.find(o=>o.id===command.orderId);
    if(!current)throw new Error('Заказ не найден.');
    next=applyOrderCommand(current,command);
   }else{
    if(!store)throw new Error('Локальные данные недоступны.');
    if(needsPreview){try{const sources=await store.previewLocalOrderLocations(command);if(!scopeCurrent())return false;if(sources.length){const groups=[{lineId:'order',sources}],places=await sourcePlaces(groups);if(scopeCurrent())setLocationChoice({kind:'order',command,groups,places});previewOnly=true;return false;}}catch(e){if(scopeCurrent())setError(errorText(e));previewOnly=true;return false;}}
    next=await store.applyLocalOrder(command);
   }
   if(!scopeCurrent())return false;
   upsert(next);setSourceConflict(null);setSourceConflictLines([]);setFailedCommand(null);setActionForm(null);if(command.action.type==='replace_draft'||command.action.type==='set_details'){setEditing(null);setEditConflict(null);}setSuccess('Изменение сохранено'+(demo?' в демо.':' на устройстве.'));notify(['confirm','manufacture_line','fulfill_line','cancel_line','cancel_all'].includes(command.action.type));return true;
  }catch(e){if(!scopeCurrent())return false;if(e instanceof OrderSourceConflictError)reportSourceConflict(e);else if(e instanceof OrderStageConflictError){setError(e.message);setFailedCommand(null);onWorkspaceChanged();}else{setError(errorText(e));if(!demo)setFailedCommand(command);}pendingRefresh.current=true;return false;}
  finally{end(previewOnly);}
 }
 function commandFor(o:Order,action:OrderAction,opId:string=crypto.randomUUID()):OrderCommand{
  return {businessId,orderId:o.id,opId,expectedRevision:o.revision,action};
 }
 async function reviewFailed(){
  if(!failedCommand||failedCommandRef.current!==failedCommand||!store||busyRef.current||isParentBusy())return;
  if(!begin())return;
  try{
   const actual=await store.readLocalOrder(failedCommand.orderId);
   if(!scopeCurrent())return;
   if(!actual)throw new Error('Заказ не найден.');
   upsert(actual);
   if(['confirm','manufacture_line','fulfill_line','cancel_line','cancel_all'].includes(failedCommand.action.type)){
    const stock=await store.readLocalOrderStockSnapshot(actual.id);if(!scopeCurrent())return;if(!stock||stock.orderRevision!==actual.revision)throw new Error('Складские движения и актуальная версия заказа не подтверждены.');
   }
   const op=actual.operations.find(x=>x.id===failedCommand.opId);if(op&&(failedCommand.locationSources||failedCommand.discountGeneration!==undefined||failedCommand.bonusGeneration!==undefined)&&await store.reviewLocalOrderLocations(failedCommand)!=='committed')throw new Error('Найдена другая фактическая операция с тем же идентификатором.');if(!scopeCurrent())return;
   if(op&&(op.fingerprint!==orderActionFingerprint(failedCommand.action)||((failedCommand.action.type==='receive'||failedCommand.action.type==='refund')&&failedCommand.action.payment&&op.revision!==failedCommand.expectedRevision+1)))throw new Error('Найдена другая операция с тем же идентификатором.');
   if(op){setSuccess('Операция уже была сохранена. Повтор не нужен.');setEditing(null);setEditConflict(null);setActionForm(null);if(['confirm','manufacture_line','fulfill_line','cancel_line','cancel_all'].includes(failedCommand.action.type))notify(true);}
   else{
    setSuccess('Операция не записана. Версия обновлена; проверьте свои поля, прежде чем сохранять.');
    if(editing?.existing?.id===actual.id&&editing.existing.revision!==actual.revision){
     setEditConflict(makeEditConflict(editing.existing,actual,editing.form));
     setSuccess('Заказ изменён в другом окне. Сравните три версии и выберите, с какими данными продолжить.');
    }else{
     setEditing(prev=>prev?.existing?.id===actual.id?{...prev,existing:actual,detailsOnly:actual.confirmed,form:{...prev.form,opId:crypto.randomUUID()}}:prev);
    }
    if(failedCommand.action.type==='confirm'&&failedCommand.action.bonus&&bonusRef.current)setBonus({...bonusRef.current,choice:{requested:true}});if(failedCommand.action.type==='confirm'&&failedCommand.action.discount&&discountRef.current)setDiscount({...discountRef.current,choice:{requested:true}});setActionForm(prev=>prev?.materialSnapshot||prev?.discount||prev?.bonus||prev?.bonusGeneration!==undefined?null:prev?{...prev,intent:captureOrderIntent(actual)}:prev);
   }
   setFailedCommand(null);
  }catch(e){if(scopeCurrent())setError(errorText(e));}
  finally{end();}
 }
 function idleEditable(){return scopeCurrent()&&listCurrent&&!isParentBusy()&&!busyRef.current&&!returnPending.current&&!failedCommandRef.current&&!failedCreateRef.current&&!locationChoiceRef.current;}
 function formEditable(){return idleEditable()&&!workflowEditorRef.current&&!ruleManagerRef.current;}
 function workflowEditable(edit:WorkflowEdit){return idleEditable()&&workflowEditorRef.current===edit;}
 function openWorkflowEditor(){
  if(!onSaveWorkflow||!formEditable()||selectedIdRef.current||editingRef.current||actionFormRef.current||returnFormRef.current)return;
  setWorkflowEditor({base:structuredClone(workflow),draft:structuredClone(workflow)});setError('');setSuccess('');
 }
 function changeWorkflow(edit:WorkflowEdit,draft:OrderWorkflow){if(workflowEditable(edit))setWorkflowEditor({...edit,draft});}
 function moveWorkStage(edit:WorkflowEdit,index:number,direction:number){
  const to=index+direction;if(to<0||to>=edit.draft.stages.length)return;
  const stages=[...edit.draft.stages],stage=stages.splice(index,1)[0];stages.splice(to,0,stage);changeWorkflow(edit,{...edit.draft,stages});
 }
 function closeWorkflowEditor(edit:WorkflowEdit){if(workflowEditable(edit)&&(JSON.stringify(edit.base)===JSON.stringify(edit.draft)||window.confirm('Уйти без сохранения этапов?')))setWorkflowEditor(null);}
 async function saveWorkflowEditor(event:FormEvent,edit:WorkflowEdit){
  event.preventDefault();if(!onSaveWorkflow||!workflowEditable(edit)||!begin())return;
  try{
   if(await onSaveWorkflow(edit.base,edit.draft)&&scopeCurrent()){setWorkflowEditor(null);setGrouping(null);setSuccess('Этапы сохранены.');}
   else if(scopeCurrent())setError('Этапы не сохранены. Проверьте названия или актуальность настроек.');
  }catch(e){if(scopeCurrent())setError(errorText(e));}
  finally{end();}
 }
 function actionEditable(form:ActionForm){return actionFormRef.current===form&&formEditable();}
 function cancelAction(form:ActionForm){if(actionEditable(form))setActionForm(null);}
 function changeActionValue(form:ActionForm,value:string,resetEntries=false){if(actionEditable(form))setActionForm({...form,value,...(resetEntries?{entries:{}}:{})});}
 function editEditable(edit:Editing){return editingRef.current===edit&&formEditable();}
 function showEditing(edit:Editing,loaded?:{clients:Client[];catalog:CatalogItem[];pins:PinBasis|null}){
  choiceSeq.current++;setDiscount(null);setEditing(edit);setSourceConflict(null);setSourceConflictLines([]);setSourceSearch('');setCatalogSearch({});setError('');setSuccess('');
  if(!demo)setChoices(loaded?{...loaded,clientError:'',catalogError:'',pinError:loaded.pins?'':'Закрепления недоступны.',loading:false,sequence:choiceSeq.current}:{clients:null,catalog:null,clientError:'',catalogError:'',pins:null,pinError:'',loading:true,sequence:choiceSeq.current});
 }
 function startEditing(edit:Editing){
  if(!formEditable()||returnFormRef.current||actionFormRef.current||editingRef.current)return;
  showEditing(edit);
 }
 function openNew(){startEditing({...initialStageForm(makeOrderForm(),workflow),existing:null,detailsOnly:false});}
 function openQuickSale(){if(!demo)startEditing({form:makeOrderForm(),existing:null,detailsOnly:false,quick:emptyPayment()});}
 function openEdit(order:Order,detailsOnly:boolean){startEditing({form:formFromOrder(order),existing:order,detailsOnly});}
 async function openRepeat(order:Order){
  if(!formEditable()||returnFormRef.current||actionFormRef.current||editingRef.current||selectedIdRef.current!==order.id||!begin())return;
  try{
   if(!demo&&!store)throw new Error('Локальные данные недоступны.');
   const [current,clients,catalog,pins]=demo?[order,demoEntries.filter((entry):entry is Client=>'phone'in entry),demoEntries.filter((entry):entry is CatalogItem=>'priceRule'in entry),null]:await Promise.all([store!.readLocalOrder(order.id),store!.listLocalClients(),store!.listLocalCatalogItems(),store!.readState().then(row=>pinBasis(row,businessId)).catch(()=>null)]);
   if(!scopeCurrent()||selectedIdRef.current!==order.id)return;
   if(!current||current.id!==order.id||current.businessId!==businessId||current.revision!==order.revision)throw new Error('Заказ изменился. Обновите список и повторите.');
   const {form,...repeat}=repeatOrderForm(current,businessId,clients,catalog);
   showEditing({...initialStageForm(form,workflow),existing:null,detailsOnly:false,repeat},{clients,catalog,pins});
  }catch(e){if(scopeCurrent()){setError(errorText(e));pendingRefresh.current=true;}}
  finally{end();}
 }
 function openOrder(o:Order){if(!formEditable()||returnFormRef.current||actionFormRef.current||editingRef.current)return;invalidateStock();setSelectedId(o.id);setError('');setSuccess('');setFailedCommand(null);setFailedCreate(null);setSourceConflict(null);setSourceConflictLines([]);setActionForm(null);}
 function discardEdit(){if(editing&&editEditable(editing)&&window.confirm('Уйти без сохранения введённых данных?')){setEditing(null);setSourceConflict(null);setSourceConflictLines([]);setEditConflict(null);setError('');}}
 function changeField<K extends keyof OrderForm>(key:K,value:OrderForm[K]){
  if(!editing||!editEditable(editing))return;
  setEditing(prev=>prev?{...prev,form:{...prev.form,[key]:value},...(key==='workStage'?{automaticStage:undefined}:{}),...(prev.quick&&key==='lines'?{quick:emptyPayment()}:{})}:null);
 }
 function changeLine(id:string,patch:Partial<LineForm>){
  if(!editing||!editEditable(editing))return;
  setEditing(prev=>prev?{...prev,form:{...prev.form,lines:prev.form.lines.map(l=>l.id===id?{...l,...patch}:l)},...(prev.quick&&['quantity','unit','price'].some(key=>Object.hasOwn(patch,key))?{quick:emptyPayment()}:{})}:null);
 }
 function selectedSourceForm(form:OrderForm,resolvesConflict:boolean,lineId?:string){
  if(!editing||!editEditable(editing))return;
  const remaining=sourceConflict?.sourceKind==='catalog'&&resolvesConflict&&lineId?sourceConflictLines.filter(id=>id!==lineId):sourceConflictLines;
  const resolved=resolvesConflict&&(sourceConflict?.sourceKind!=='catalog'||remaining.length===0);
  let repeat=editing.repeat;
  if(repeat){const lineIssues={...repeat.lineIssues};if(lineId)delete lineIssues[lineId];repeat={...repeat,lineIssues,clientIssue:lineId?repeat.clientIssue:null};}
  setEditing({...editing,form:resolved?{...form,opId:crypto.randomUUID()}:form,...(repeat?{repeat}:{}),...(editing.quick?{quick:emptyPayment()}:{})});
  if(resolvesConflict)setSourceConflictLines(remaining);
  if(resolved){setSourceConflict(null);setError('');setSuccess('Источник выбран явно. Проверьте поля и сохраните заказ.');}
 }
 function resolvesCatalogLine(line:LineForm):boolean{
  return sourceConflict?.sourceKind==='catalog'&&(sourceConflictLines.includes(line.id)||(sourceConflict.affectedLineIds===undefined&&!sourceConflictLines.length&&line.catalogSnapshot?.catalogId===sourceConflict.sourceId));
 }
 function chooseClient(client:Client|null){
  if(!editing||!editEditable(editing))return;
  try{const next=client?selectOrderClient(editing.form,client,businessId):clearOrderClient(editing.form);selectedSourceForm(next,sourceConflict?.sourceKind==='client');}
  catch(e){setError(errorText(e));}
 }
 function chooseCatalog(lineId:string,item:CatalogItem|null){
  if(!editing||!editEditable(editing))return;
  const line=editing.form.lines.find(row=>row.id===lineId);if(!line)return;
  if(item&&(line.catalogSnapshot||line.label.trim()||line.price.trim()||line.cost.trim())&&!window.confirm('Выбранная позиция заменит название, единицу, цену и себестоимость. Количество останется. Продолжить?'))return;
  try{
   const next=item?selectCatalogLine(line,item,businessId):detachCatalogLine(line);
   selectedSourceForm({...editing.form,lines:editing.form.lines.map(row=>row.id===lineId?next:row)},resolvesCatalogLine(line),lineId);
  }catch(e){setError(errorText(e));}
 }
 async function changeCatalogPin(edit:Editing,basis:PinBasis,id:string,pinned:boolean,seq:number){
  if(!store||demo||edit.detailsOnly||!editEditable(edit)||choices.pins!==basis||choiceSeq.current!==seq||choices.loading||!begin())return;
  try{
   const saved=await store.setLocalCatalogPin({businessId,expectedRevision:basis.revision,expectedPinnedIds:basis.ids,catalogId:id,pinned});
   if(!scopeCurrent()||editingRef.current!==edit)return;
   const actual=pinBasis(saved,businessId),expected=pinned?[...basis.ids,id]:basis.ids.filter(value=>value!==id);
   if(actual.ids.length!==expected.length||actual.ids.some((value,i)=>value!==expected[i]))throw new Error('Закрепление не подтверждено.');
   setSuccess(pinned?'Позиция закреплена. Заказ не изменён.':'Закрепление снято. Заказ не изменён.');
   onWorkspaceChanged();try{workspaceChannel.current?.postMessage({businessId,revision:saved.revision});}catch{}
  }catch(e){if(scopeCurrent())setError(errorText(e)+' Обновляем закрепления.');}
  finally{if(scopeCurrent()){void refreshSources();end();}}
 }
 function removeLine(lineId:string){
  if(!editing||!editEditable(editing)||editing.form.lines.length<=1)return;
  const line=editing.form.lines.find(row=>row.id===lineId);
  selectedSourceForm({...editing.form,lines:editing.form.lines.filter(row=>row.id!==lineId)},!!line&&resolvesCatalogLine(line),lineId);
 }
 function changeQuickPayment(patch:Partial<QuickPayment>){
  if(editing?.quick&&editEditable(editing))setEditing({...editing,quick:{...editing.quick,...patch}});
 }
 async function executeCreate(attempt:CreateAttempt,retry=false){
  if(locationChoiceRef.current||(retry?failedCreateRef.current!==attempt:failedCreateRef.current!==null)||returnPending.current||returnFormRef.current||!begin())return;
  try{
   if(!demo&&!store)throw new Error('Локальные данные недоступны.');
   const quick=attempt.received!==undefined;if(quick&&demo)throw new Error('Быстрая продажа доступна в локальном бизнесе.');
   if(quick&&!retry&&!attempt.locations){try{const groups=await store!.previewLocalQuickSaleLocations(attempt.input,attempt.opId,attempt.received!,attempt.payment,attempt.discount);if(!scopeCurrent())return;if(groups.length){const places=await sourcePlaces(groups);if(scopeCurrent())setLocationChoice({kind:'quick',attempt,groups,places});return;}}catch(e){if(e instanceof OrderSourceConflictError)throw e;throw new QuickSaleRejectedError(e);}}
   const next=demo?createOrder(attempt.input):quick?await store!.completeLocalQuickSale(attempt.input,attempt.opId,attempt.received!,attempt.payment,attempt.locations,attempt.discount):await store!.createLocalOrder(attempt.input,attempt.opId,attempt.automaticStage);
   if(!scopeCurrent())return;
   upsert(next);setFailedCreate(null);setSourceConflict(null);setSourceConflictLines([]);setEditing(null);setSelectedId(next.id);setSuccess(quick?'Продажа сохранена на устройстве.':demo?'Черновик создан в демо.':'Черновик сохранён на устройстве.');notify(quick);
  }catch(e){if(!scopeCurrent())return;if(e instanceof OrderSourceConflictError)reportSourceConflict(e);else if(e instanceof OrderStageConflictError){setError(e.message);setFailedCreate(null);onWorkspaceChanged();}else if(e instanceof QuickSaleRejectedError){setError(e.message+' Продажа не сохранена. Проверьте данные.');setFailedCreate(null);if(attempt.discount&&discountRef.current){setDiscount({...discountRef.current,choice:{requested:true}});setEditing(prev=>prev?.quick?{...prev,quick:emptyPayment()}:prev);}}else{setError(errorText(e));if(!demo)setFailedCreate(attempt);}pendingRefresh.current=true;}
  finally{end();}
 }
 async function saveForm(event:FormEvent){
  event.preventDefault();if(!editing||!editEditable(editing)||sourceConflict||repeatReviewNeeded(editing)||editing.form.clientId!==null&&editing.form.clientSnapshot===null)return;
  const {form,existing,detailsOnly}=editing;
  if(initialStageChanged(editing,workflow)){setError('Начальный этап изменился. Выберите актуальный этап.');return;}
  try{
   if(existing){
    const command=commandFor(existing,orderEditAction(form,businessId,detailsOnly),form.opId);
    applyOrderCommand(existing,command); // Validate before persistence.
    if(await runCommand(command)&&scopeCurrent())setEditing(null);
   }else if(editing.quick){
    const attempt=captureOrderCreation(form,businessId),received=quickReceived(editing.quick,quickTotal(createOrder(attempt.input)));
    if(received===null){setError('Укажите подтверждённый способ и сумму полученной оплаты.');return;}
    const payment=received>0?paymentMetadata(editing.quick.payment):undefined,discount=approvedDiscount(createOrder(attempt.input));
    await executeCreate({...attempt,received,...(payment?{payment}:{}),...(discount?{discount}:{})});
   }else await executeCreate({...captureOrderCreation(form,businessId),automaticStage:editing.automaticStage});
  }catch(e){setError(errorText(e));}
 }
 const selected=orders.find(o=>o.id===selectedId)??null;
 const selectedSnapshotRef=useRef(selected);selectedSnapshotRef.current=selected;
 function choiceFor(o:Order,observed=discountRef.current):DiscountChoice{const key=JSON.stringify(discountBasisForOrder(o));if(!observed||observed.target!==o.id)return {requested:false};return observed.key===key?observed.choice:{requested:observed.choice.requested};}
 function approvedDiscount(o:Order){const choice=choiceFor(o);if(choice.requested&&!choice.approval)throw Error('Сначала рассчитайте актуальную скидку или явно выберите без скидки.');return choice.approval;}
 function quickTotal(o:Order){const choice=choiceFor(o);return choice.requested?choice.approval?.discount.quote.netKopecks??null:orderSummary(o).total;}
 function selector(o:Order,quick:boolean,disabled:boolean){const key=JSON.stringify(discountBasisForOrder(o)),choice=choiceFor(o,discountState);if(demo||!store)return null;return <DiscountSelector key={key} store={store} clientId={o.clientId} disabled={disabled} choice={choice} change={next=>{if(!scopeCurrent()||!formEditable())return;try{const current=quick&&editingRef.current?.quick?createOrder(captureOrderCreation(editingRef.current.form,businessId).input):!editingRef.current&&selectedIdRef.current===o.id?selectedSnapshotRef.current:null;if(!current||current.confirmed||JSON.stringify(discountBasisForOrder(current))!==key||actionFormRef.current||returnFormRef.current)return;setDiscount({target:o.id,key,choice:next});if(!quick&&bonusRef.current?.target===o.id)setBonus({...bonusRef.current,choice:{requested:bonusRef.current.choice.requested}});if(quick)setEditing(p=>p?.quick?{...p,quick:emptyPayment()}:p);}catch{}}} preview={selection=>quick?store.previewLocalQuickSaleDiscount(captureOrderCreation(editingRef.current!.form,businessId).input,selection):store.previewLocalOrderDiscount(o.id,selection)}/>;}
 function bonusKey(o:Order){return JSON.stringify([discountBasisForOrder(o),choiceFor(o).approval?.discount??null]);}
 function bonusChoice(o:Order,observed=bonusRef.current):BonusChoice{if(!observed||observed.target!==o.id)return {requested:false};return observed.key===bonusKey(o)?observed.choice:{requested:observed.choice.requested};}
 function approvedBonus(o:Order){const choice=bonusChoice(o);if(choice.requested&&!choice.approval)throw Error('Сначала рассчитайте актуальные бонусы или выберите без бонусов.');return choice.approval;}
 function bonusSelector(o:Order,disabled:boolean){if(demo||!store||!o.clientId)return null;const key=bonusKey(o),choice=bonusChoice(o,bonusState);return <BonusSelector key={key} store={store} clientId={o.clientId} disabled={disabled||choiceFor(o).requested&&!choiceFor(o).approval} choice={choice} change={next=>{if(!scopeCurrent()||!formEditable()||selectedSnapshotRef.current!==o||selectedIdRef.current!==o.id||o.confirmed||bonusKey(o)!==key||actionFormRef.current||returnFormRef.current)return;setBonus({target:o.id,key,choice:next});}} preview={selection=>store.previewLocalOrderBonus(o.id,{...selection,...(approvedDiscount(o)?{discount:approvedDiscount(o)!.discount}:{})})}/>;}
 const selectedChoice=selected?choiceFor(selected,discountState):{requested:false},selectedBonus=selected?bonusChoice(selected,bonusState):{requested:false},selectedPriced=selected&&(selectedChoice.approval||selectedBonus.approval)?{...selected,...(selectedChoice.approval?{discount:selectedChoice.approval.discount}:{}),...(selectedBonus.approval?{bonus:selectedBonus.approval.bonus}:{})}:selected;
 const selectedPrepayment=selectedPriced?(selectedPriced.confirmed?selectedPriced.prepayment??null:quotePrepayment(selectedPriced)):null;
 const priorityNames={low:'Низкий',normal:'Обычный',high:'Высокий'} as const;
 function assignPriority(value:string){if(!selected||selectedSnapshotRef.current!==selected||!formEditable()||editingRef.current||actionFormRef.current||returnFormRef.current||selectedIdRef.current!==selected.id||!['draft','confirmed','in_progress'].includes(selected.status)||selected.archived||!['low','normal','high'].includes(value)||orderPriority(selected)===value)return;void runCommand(commandFor(selected,{type:'set_priority',priority:value as OrderPriority}));}
 function assignWorkStage(id:string){
  if(!selected||!formEditable()||editingRef.current||actionFormRef.current||returnFormRef.current||selectedIdRef.current!==selected.id||!['draft','confirmed','in_progress'].includes(selected.status))return;
  const stage=id?workflow.stages.find(row=>row.id===id):null;if(id&&!stage)return;
  if((stage??null)===null&&!selected.workStage||stage&&selected.workStage?.id===stage.id&&selected.workStage.name===stage.name)return;
  void runCommand(commandFor(selected,{type:'set_work_stage',stage:stage??null}));
 }

 function changeArchive(value:boolean){
  if(!selected||!formEditable()||editingRef.current||actionFormRef.current||returnFormRef.current||selectedIdRef.current!==selected.id)return;
  if(value?!canArchiveOrder(selected):!selected.archived)return;
  const obligations=value?archiveObligations(selected):null;
  if(obligations&&!window.confirm(archivedBalance(selected)+' Архив не удаляет задолженность, оплату или возврат. Переместить заказ в архив?'))return;
  void runCommand(commandFor(selected,{type:'set_archived',archived:value,...(obligations?{acknowledgedObligations:obligations}:{})}));
 }
 useEffect(()=>{
  invalidateStock();setStockError('');
  if(!listCurrent||!selected||editingSources||demo||!store){setStockLoading(false);return;}
  const id=selected.id,revision=selected.revision;
  async function loadStock(){
   if(!scopeCurrent())return;
   if(busyRef.current){pendingRefresh.current=true;return;}
   invalidateStock();const seq=stockSeq.current;setStockLoading(true);setStockError('');
   try{
    const data=await store!.readLocalOrderStockSnapshot(id);if(!scopeCurrent()||seq!==stockSeq.current)return;
    if(!data||data.businessId!==businessId||data.orderId!==id||data.orderRevision!==revision)throw new Error('Заказ изменился. Обновите заказ и склад.');
    stockRef.current=data;snapshotStore.current=store;setStockSnapshot(data);
   }catch(e){if(scopeCurrent()&&seq===stockSeq.current)setStockError(errorText(e));}
   finally{if(scopeCurrent()&&seq===stockSeq.current)setStockLoading(false);}
  }
  const bc=!selected.confirmed&&'BroadcastChannel'in window?new BroadcastChannel(DIRECTORY_CHANNEL):null;
  if(bc)bc.onmessage=e=>{if(e.data?.businessId===businessId&&e.data.kind==='catalog')void loadStock();};
  const stopDay=watchStockCivilDay(()=>void loadStock());void loadStock();return()=>{stopDay();stockSeq.current++;stockRef.current=null;bc?.close();};
 },[scope,listCurrent,selectedId,selected?.revision,editingSources,stockEpoch]);
 const stock=!demo&&store&&snapshotStore.current===store&&selected&&stockSnapshot?.businessId===businessId&&stockSnapshot.orderId===selected.id&&stockSnapshot.orderRevision===selected.revision?stockSnapshot:null;
 const costingByLine=new Map(stock?.costingSources.map(row=>[row.lineId,row.snapshot]));
 function openPhysicalReturn(lineId:string){
  if(!selected||!formEditable()||actionFormRef.current||returnFormRef.current||editingRef.current||selectedIdRef.current!==selected.id||!stockRef.current||snapshotStore.current!==store)return;
  try{const intent=capturePhysicalReturn(selected,stockRef.current,lineId,crypto.randomUUID());setReturnForm({intent,value:formatQuantity(intent.maxMilli),...(intent.locations?{place:''}:{}),...(intent.expiry?{lots:[...intent.expiry.lots.map(l=>existingLotField(l,'0')),...(intent.expiry.legacyMilli?[existingLotField({id:intent.command.opId,expiresOn:null,quantityMilli:intent.expiry.legacyMilli},'0')]:[])]}:{})});setError('');setSuccess('');}catch(e){setError(errorText(e));}
 }
 function clearPhysicalReturn(retain=false){returnPending.current=null;setFailedReturn(null);if(!retain)setReturnForm(null);}
 async function runPhysicalReturn(command:StockReturnCommand){
  if(failedCommandRef.current||failedCreateRef.current||returnPending.current&&returnPending.current!==command||!begin())return;
  returnPending.current=command;setFailedReturn(command);
  try{
   if(!store||demo)throw new Error('Локальные данные склада недоступны.');
   await store.applyLocalStockReturn(command);if(!scopeCurrent())return;clearPhysicalReturn();setSuccess('Физический возврат сохранён. Денежные записи не изменены.');notify(true);
  }catch(e){if(scopeCurrent())setError(errorText(e));}
  finally{if(scopeCurrent()){pendingRefresh.current=true;end();}}
 }
 async function reviewPhysicalReturn(){
  const command=returnPending.current;if(!command||!store||!begin())return;
  try{
   if(command.location&&(await store.readLocalLocations()).generation!==command.expectedGeneration)throw Error('Данные восстановления изменились. Старый возврат больше не действует.');const ledger=await store.readLocalStock(command.catalogId),status=stockReceiptStatus(ledger,stockReturnReceiptCommand(command));if(!scopeCurrent())return;const retained=status!=='committed'&&!!(returnFormRef.current?.lots||returnFormRef.current?.intent.locations);clearPhysicalReturn(retained);if(retained&&status==='conflict'&&returnFormRef.current){const old=returnFormRef.current,opId=crypto.randomUUID();setReturnForm({...old,intent:{...old.intent,command:{...old.intent.command,opId}},lots:old.lots?.map(l=>l.id===old.intent.command.opId?{...l,id:opId}:l)});}
   if(status==='committed'){setSuccess('Физический возврат уже был сохранён. Повтор не нужен.');notify(true);}else if(status==='absent')setSuccess(retained?'Возврат не записан. Введённые партии сохранены в форме.':'Возврат не записан. Проверьте актуальные данные и откройте действие заново.');else setError(retained?'Этот идентификатор занят другой операцией. Введённые партии сохранены; проверьте склад.':'Этот идентификатор занят другой операцией. Проверьте склад.');
  }catch(e){if(scopeCurrent())setError(errorText(e));}
  finally{if(scopeCurrent()){pendingRefresh.current=true;end();}}
 }
 function rebasePhysicalReturn(base:NonNullable<typeof returnForm>){
  if(!base.lots&&!base.intent.locations||returnFormRef.current!==base||!selected||!formEditable()||!stockRef.current||selectedIdRef.current!==selected.id||!window.confirm('Проверили актуальную выдачу и хотите сохранить введённые партии возврата в обновлённой форме?'))return;
  try{const intent=capturePhysicalReturn(selected,stockRef.current,base.intent.command.lineId,crypto.randomUUID());if(!base.lots){setReturnForm({...base,intent});setError('');setSuccess('');return;}if(!intent.expiry)throw Error('Учёт партий изменился. Откройте актуальный возврат заново.');
   const latest=new Map(intent.expiry.lots.map(l=>[l.id,l]));if(intent.expiry.legacyMilli)latest.set(intent.command.opId,{id:intent.command.opId,expiresOn:null,quantityMilli:intent.expiry.legacyMilli});
   const lots:LotField[]=base.lots.map(l=>{const id=l.id===base.intent.command.opId?intent.command.opId:l.id,actual=latest.get(id);latest.delete(id);return {...l,id,limit:actual?.quantityMilli??0};});for(const l of latest.values())lots.push(existingLotField(l,'0'));
   setReturnForm({...base,intent,lots});setError('');setSuccess('');}catch(e){setError(errorText(e));}
 }
 function submitPhysicalReturn(event:FormEvent){
  event.preventDefault();if(!returnForm||returnFormRef.current!==returnForm||!selected||!formEditable())return;
  try{if(selected.revision!==returnForm.intent.command.expectedOrderRevision)throw new Error('Заказ изменился. Откройте возврат заново.');const lot=returnForm.lots&&returnForm.intent.expiry?lotFormEvidence(returnForm.lots,returnForm.intent.command.unit,returnForm.intent.expiry.day,'take'):undefined;const evidence=lot?{...lot,kind:'add' as const}:undefined;void runPhysicalReturn(preparePhysicalReturn(returnForm.intent,stockRef.current,lot?formatQuantity(lotTotal(lot.lots)):returnForm.value,evidence,returnForm.place));}catch(e){setError(errorText(e));}
 }

 const viewOrders=filterOrders(orders,filter,search);
 const actionLabels:Record<ActionForm['kind'],string>={receive:'Записать полученную оплату',refund:'Записать возврат денег',fulfill_line:'Отметить выполненное количество',cancel_line:'Отменить часть позиции',cancel_all:'Отменить оставшиеся позиции',set_price:'Уточнить согласованную цену',manufacture_line:'Отметить изготовление',confirm_materials:'Подтвердить норму и резерв материалов',confirm_prepayment:'Подтвердить условия предоплаты'};
 function openAction(kind:ActionForm['kind'],value='',lineId?:string){
  if(!selected||actionFormRef.current||returnFormRef.current||editingRef.current||selectedIdRef.current!==selected.id||!formEditable())return;
  const needsStock=kind==='confirm_materials'||!!selected.materialPlan&&['manufacture_line','fulfill_line','cancel_line','cancel_all'].includes(kind);
  if(needsStock&&(!stock||stockRef.current!==stock)){setError('Складские данные изменились. Обновите заказ.');return;}
  const bonusRelevant=!!selected.bonus&&['receive','refund','fulfill_line','cancel_line','cancel_all','set_price'].includes(kind),bonusGeneration=bonusRelevant?stockRef.current?.bonusGeneration:undefined;if(bonusRelevant&&(bonusGeneration===undefined||stockRef.current?.orderRevision!==selected.revision||snapshotStore.current!==store)){setError('Бонусы не подтверждены актуальной версией. Обновите заказ.');return;}
  const confirming=kind==='confirm_materials'||kind==='confirm_prepayment',discount=confirming?approvedDiscount(selected):undefined,bonus=confirming?approvedBonus(selected):undefined,prepayment=confirming?quotePrepayment({...selected,...(discount?{discount:discount.discount}:{}),...(bonus?{bonus:bonus.bonus}:{})}):null;
  setActionForm({kind,value,lineId,intent:captureOrderIntent(selected),...(bonusGeneration!==undefined?{bonusGeneration}:{}),...(bonus?{bonus}:{}),...(discount?{discount}:{}),...(kind==='receive'||kind==='refund'?{payment:emptyPaymentDetails()}:{}),...(needsStock?{materialSnapshot:stock!,entries:{}}:{}),...(prepayment?{prepayment,prepaymentDue:''}:{})});setError('');setSuccess('');
 }
 function confirmSelected(){
  if(!selected||selectedSnapshotRef.current!==selected||discountRef.current!==discountState||bonusRef.current!==bonusState||actionFormRef.current||returnFormRef.current||editingRef.current||selectedIdRef.current!==selected.id||!formEditable())return;
  try{const approval=approvedDiscount(selected),bonus=approvedBonus(selected);if(stock?.materialProposal)openAction('confirm_materials');else if(!stockLoading){if(quotePrepayment({...selected,...(approval?{discount:approval.discount}:{}),...(bonus?{bonus:bonus.bonus}:{})}))openAction('confirm_prepayment');else void runCommand({...commandFor(selected,{type:'confirm',...(approval?{discount:approval.discount}:{}),...(bonus?{bonus:bonus.bonus}:{})}),...(approval?{discountGeneration:approval.expectedGeneration}:{}),...(bonus?{bonusGeneration:bonus.expectedGeneration}:{})});}}catch(e){setError(errorText(e));}
 }
 function productionRows(form:ActionForm){
  if(!selected||!form.materialSnapshot||!form.lineId||(form.kind!=='manufacture_line'&&form.kind!=='fulfill_line'))return [];
  try{return materialProductionNorm(selected,form.lineId,parseQuantity(form.value),form.kind==='fulfill_line');}catch{return [];}
 }
 function entryValue(form:ActionForm,id:string,suggested:number|null){return form.entries?.[id]??(suggested===null?'':formatQuantity(suggested));}
 function combinedMaterialPreview(form:ActionForm,id:string){
  const g=form.materialSnapshot?.materialProposal?.groups.find(row=>row.catalogId===id);if(!g)return null;
  try{
   const material=BigInt(materialQuantity(entryValue(form,id,g.suggestedMilli)));
   const direct=form.materialSnapshot?.componentDemand?.groups.find(row=>row.catalogId===id)?.sources.filter(row=>row.componentId===null).reduce((n,row)=>n+BigInt(row.amount.quantityMilli??0),0n)??0n;
   const total=material+direct;if(total>BigInt(Number.MAX_SAFE_INTEGER))return <p className="notice error">Общее количество превышает допустимый предел.</p>;
   const required=Number(total),short=g.availableMilli===null?null:Math.max(0,required-g.availableMilli);
   return <p>Общая потребность с прямыми товарами: {stockQty(required,g.unit)} · Нехватка: {short===null?'Неизвестно':stockQty(short,g.unit)}</p>;
  }catch{return null;}
 }
 function materialEntry(form:ActionForm,id:string,value:string){if(actionEditable(form))setActionForm({...form,entries:{...form.entries,[id]:value}});}
 const production=actionForm?productionRows(actionForm):[];
 const staleMaterial=!!actionForm?.materialSnapshot&&stockRef.current!==actionForm.materialSnapshot;
 const stalePrepayment=!!actionForm?.prepayment&&(!selectedPrepayment||selected?.confirmed||actionForm.prepayment.amount!==selectedPrepayment.amount||prepaymentQuoteKey(actionForm.prepayment)!==prepaymentQuoteKey(selectedPrepayment));
 async function submitAction(event:FormEvent){
  event.preventDefault();if(!selected||!actionForm||!actionEditable(actionForm))return;
  try{
   if(stalePrepayment)throw new Error('Условия предоплаты изменились. Откройте расчёт заново.');
   let action:OrderAction;
   switch(actionForm.kind){
    case 'receive':case 'refund':{const payment=actionForm.payment?paymentMetadata(actionForm.payment):undefined;action={type:actionForm.kind,amount:parseMoney(actionForm.value),...(payment?{payment}:{})};break;}
    case 'manufacture_line':case 'fulfill_line':case 'cancel_line':action={type:actionForm.kind,lineId:actionForm.lineId!,quantityMilli:parseQuantity(actionForm.value)};break;
    case 'cancel_all':action={type:'cancel_all'};break;
    case 'confirm_prepayment':action={type:'confirm'};break;
    case 'confirm_materials':{
     const proposal=actionForm.materialSnapshot?.materialProposal;if(!proposal)throw new Error('Норма материалов не подтверждена.');
     action={type:'confirm',materialPlan:approveMaterialPlan(proposal,new Map(proposal.groups.map(g=>[g.catalogId,materialQuantity(entryValue(actionForm,g.catalogId,g.suggestedMilli))])))};break;
    }
    case 'set_price':action={type:'set_price',lineId:actionForm.lineId!,unitPrice:actionForm.value.trim()?parseMoney(actionForm.value):null};break;
   }
   if(action.type==='confirm'&&actionForm.bonus)action={...action,bonus:actionForm.bonus.bonus};
   if(action.type==='confirm'&&actionForm.discount)action={...action,discount:actionForm.discount.discount};
   if(action.type==='confirm'&&actionForm.prepayment){action={...action,prepayment:{kind:'agreed',amount:actionForm.prepayment.amount,dueDate:actionForm.prepaymentDue||null,quoteKey:prepaymentQuoteKey(actionForm.prepayment)}};}
   if(action.type==='fulfill_line'){
    const snapshot=stockRef.current,lineId=action.lineId,tracked=snapshot?.orderRevision===selected.revision?snapshot.view.lines.find(row=>row.binding.lineId===lineId&&row.binding.mode==='tracked'):undefined;
    if(tracked?.reservation&&action.quantityMilli>tracked.reservation.reservedMilli)throw new Error('Количество больше текущего физического резерва. Проверьте остаток склада.');
   }
   if(actionForm.materialSnapshot){
    const snapshot=actionForm.materialSnapshot;if(stockRef.current!==snapshot||stock!==snapshot)throw new Error('Заказ или склад изменился. Откройте расчёт заново.');
    if(action.type!=='confirm'){
     const tentative=commandFromIntent(actionForm.intent,selected,action);
     const actual=productionRows(actionForm).map(g=>({catalogId:g.catalogId,quantityMilli:materialQuantity(entryValue(actionForm,g.catalogId,g.quantityMilli))}));
     const material=prepareMaterialMovement(selected,tentative,snapshot.view.lines.map(row=>row.binding),new Map(snapshot.ledgerRevisions.map(p=>[p.catalogId,p.revision])),actual);
     action={...action,material} as OrderAction;
    }
   }
   const command={...commandFromIntent(actionForm.intent,selected,action),...(actionForm.discount?{discountGeneration:actionForm.discount.expectedGeneration}:{}),...(actionForm.bonusGeneration!==undefined?{bonusGeneration:actionForm.bonusGeneration}:actionForm.bonus?{bonusGeneration:actionForm.bonus.expectedGeneration}:{})};
   applyOrderCommand(selected,command); // Invalid input is editable, never an ambiguous save.
   await runCommand(command);
  }catch(e){setError(errorText(e));}
 }
 function orderCard(o:Order){
  const summary=orderSummary(o);
  return <article className="card order-card" key={o.id}><div className="order-top"><div><h2>{o.title}</h2><p className="muted">{o.dueDate?'Срок: '+o.dueDate:'Срок не установлен'}</p>{o.clientId!==null&&<p className="muted">Клиент: {clientCaption(o)}</p>}</div><span className="status">{STATUS_LABEL[o.status]}{o.archived?' · Архив':''}</span></div><p className="muted">Приоритет: {priorityNames[orderPriority(o)]}</p>{(o.workStage||['draft','confirmed','in_progress'].includes(o.status))&&<p className="muted">Этап: {workStageCaption(o,workflow)}</p>}<strong>{displayAmount(summary.total)}</strong><p className="muted">Получено: {formatMoney(summary.received)}{summary.refunded>0?' · Возвращено '+formatMoney(summary.refunded):''}</p><button className="btn secondary" onClick={()=>openOrder(o)} aria-label={'Открыть заказ: '+o.title}>Подробнее</button></article>;
 }
 const managerToken=ruleManagerToken.current,managerCurrent=()=>scopeCurrent()&&ruleManagerRef.current&&ruleManagerToken.current===managerToken;
 if(ruleManager&&bonusAccount&&selected?.clientId&&store&&!demo&&activeScope.current===scope)return <BonusAccountPanel key={businessId+':'+selected.id+':'+managerToken} store={store} order={selected} disabled={parentBusy} onClose={()=>{if(managerCurrent()){setBonusAccount(false);setRuleManager(false);}}} onChanged={()=>{if(managerCurrent())notify();}} onBusy={v=>{if(managerCurrent())setRuleManagerBusy(v);}}/>;
 if(ruleManager&&store&&!demo&&activeScope.current===scope){const Manager=bonusManager?BonusRuleManager:DiscountRuleManager;return <Manager key={businessId+':'+managerToken} store={store} businessId={businessId} disabled={parentBusy} onClose={()=>{if(managerCurrent())setRuleManager(false);}} onChanged={()=>{if(managerCurrent()){onWorkspaceChanged();notify();}}} onBusy={v=>{if(managerCurrent())setRuleManagerBusy(v);}}/>;}
 if(!listCurrent)return <><div className="heading"><h1>Заказы</h1></div>{activeScope.current===scope&&!loading&&loadError?<div className="notice error" role="alert">{loadError}<button className="btn secondary" onClick={()=>void refresh()}>Повторить загрузку</button></div>:<p role="status">Загружаем заказы…</p>}</>;
 const affectedPositions=editing?.form.lines.flatMap((line,index)=>sourceConflictLines.includes(line.id)?[`${index+1}: ${line.catalogSnapshot?.name??line.label}`]:[])??[];
 const sourceConflictCaption=sourceConflict?.sourceKind==='client'?`Клиент: ${editing?.form.clientSnapshot?.name??'выбранная запись'}`:affectedPositions.length?`Позиции: ${affectedPositions.join(', ')}`:'';
 const alerts=<>{locationChoice&&<section className="card"><h2>Подтвердите фактические места выдачи</h2><p>Предложение учитывает сроки годности и общий резерв. Можно выбрать другое место той же партии; недостаточный или несовместимый остаток будет отклонён.</p>{locationChoice.groups.map((group,gi)=><div key={group.lineId}>{group.lineId!=='order'&&<p>Позиция продажи {gi+1}</p>}{group.sources.map((source,si)=><div key={source.catalogId}><strong>{choices.catalog?.find(c=>c.id===source.catalogId)?.name??source.catalogId}</strong>{source.location.kind==='take'&&source.location.rows.map((r,ri)=><label key={ri}>{r.lotId?'Партия '+r.lotId.slice(0,8)+' · ':''}{stockQty(r.quantityMilli,source.unit)}<select aria-label={'Место выдачи '+(gi+1)+':'+(si+1)+':'+(ri+1)} value={actualPlaceKey(r.place)} disabled={busy||parentBusy} onChange={e=>{if(locationChoiceRef.current!==locationChoice||busyRef.current||isParentBusy())return;const p=locationChoice.places.find(p=>actualPlaceKey(p)===e.target.value);if(!p)return;setLocationChoice({...locationChoice,groups:locationChoice.groups.map((g,i)=>i!==gi?g:{...g,sources:g.sources.map((src,j)=>j!==si||src.location.kind!=='take'?src:{...src,location:{kind:'take',rows:src.location.rows.map((row,k)=>k!==ri?row:{...row,place:{id:p.id,revision:p.revision}})}})})});}}>{locationChoice.places.map(p=><option key={actualPlaceKey(p)} value={actualPlaceKey(p)}>{p.name}</option>)}</select></label>)}</div>)}</div>)}<button type="button" className="btn" disabled={busy||parentBusy} onClick={()=>submitLocationChoice(locationChoice)}>Подтвердить места выдачи</button><button type="button" className="btn secondary" disabled={busy||parentBusy} onClick={()=>{if(locationChoiceRef.current===locationChoice&&!busyRef.current)setLocationChoice(null);}}>Отмена выбора мест</button></section>}{error&&<div className="notice error" role="alert">{error}</div>}{success&&<div className="notice" role="status">{success}</div>}{sourceConflict&&<div className="notice"><strong>Источник требует проверки</strong>{sourceConflictCaption&&<p>{sourceConflictCaption}</p>}<p>Обновление списка не меняет выбранный снимок и согласованную цену. Выберите источник заново или явно отвяжите его.</p><button type="button" className="btn secondary" disabled={parentBusy||busy||choices.loading} onClick={()=>void refreshSources()}>Обновить справочники</button></div>}{failedCommand&&<section className="card"><h2>Проверьте сохранение</h2><p className="muted">Не отправляйте новую операцию, пока не проверена предыдущая.</p><div className="actions"><button className="btn secondary" disabled={parentBusy||busy} onClick={()=>void runCommand(failedCommand,true)}>Повторить ту же операцию</button>{!demo&&<button className="btn secondary" disabled={parentBusy||busy} onClick={()=>void reviewFailed()}>Сверить с базой</button>}</div></section>}{failedCreate&&<section className="card"><h2>{failedCreate.received!==undefined?'Проверьте сохранение быстрой продажи':'Проверьте создание заказа'}</h2><p className="muted">Результат не подтверждён. Повтор с теми же данными не создаст второй заказ.</p><button type="button" className="btn secondary" disabled={parentBusy||busy} onClick={()=>void executeCreate(failedCreate,true)}>Повторить ту же операцию</button></section>}{failedReturn&&busy&&<p role="status">Проверяем или сохраняем физический возврат…</p>}{failedReturn&&!busy&&<section className="card"><h2>Проверьте физический возврат</h2><p>Результат записи склада не подтверждён. Не создавайте другой возврат до проверки.</p><div className="actions"><button className="btn secondary" disabled={parentBusy||busy} onClick={()=>{if(returnPending.current===failedReturn)void runPhysicalReturn(failedReturn);}}>Повторить тот же физический возврат</button><button className="btn secondary" disabled={parentBusy||busy} onClick={()=>{if(returnPending.current===failedReturn)void reviewPhysicalReturn();}}>Сверить возврат с базой</button></div></section>}</>;
 const locked=parentBusy||busy||!!locationChoice||!!failedCommand||!!failedCreate||!!failedReturn;

 if(workflowEditor){
  const edit=workflowEditor,draft=edit.draft;
  return <><div className="heading"><div><h1>Настройка этапов</h1><p className="muted">Рабочие этапы не подтверждают заказ, не проводят оплату и не меняют склад.</p></div><button className="btn secondary" disabled={locked} onClick={()=>closeWorkflowEditor(edit)}>Отмена</button></div>{alerts}
   <section className="card"><form className="form" onSubmit={e=>void saveWorkflowEditor(e,edit)}>
    <label>Доска по умолчанию<select aria-label="Доска по умолчанию" value={draft.boardGrouping??'stage'} disabled={locked} onChange={e=>changeWorkflow(edit,{...draft,boardGrouping:e.target.value as OrderBoardGrouping})}><option value="stage">По этапам</option><option value="status">По системным статусам</option></select></label>
    <label className="check"><input type="checkbox" aria-label="Автоматически назначать первый этап" checked={draft.autoAssignFirst} disabled={locked} onChange={e=>changeWorkflow(edit,{...draft,autoAssignFirst:e.target.checked})}/> Автоматически назначать первый этап новым заказам</label>
    <p className="muted">У существующих заказов этапы не меняются.</p>
    {draft.stages.map((stage,index)=><div className="order-line-view" key={stage.id}>
     <label>Этап {index+1}<input aria-label={'Название этапа '+(index+1)} value={stage.name} required maxLength={80} disabled={locked} onChange={e=>changeWorkflow(edit,{...draft,stages:draft.stages.map((row,i)=>i===index?{...row,name:e.target.value}:row)})}/></label>
     <div className="actions"><button type="button" className="btn secondary" aria-label={'Переместить этап '+(index+1)+' выше'} disabled={locked||index===0} onClick={()=>moveWorkStage(edit,index,-1)}>Выше</button><button type="button" className="btn secondary" aria-label={'Переместить этап '+(index+1)+' ниже'} disabled={locked||index===draft.stages.length-1} onClick={()=>moveWorkStage(edit,index,1)}>Ниже</button></div>
    </div>)}
    <button type="button" className="btn secondary" disabled={locked} onClick={()=>changeWorkflow(edit,{...draft,stages:[...draft.stages,{id:crypto.randomUUID(),name:''}]})}>+ Добавить этап</button>
    <button type="submit" className="btn" disabled={locked}>Сохранить этапы</button>
   </form></section></>;
 }
 if(editConflict){
  const show=(label:string,f:OrderForm)=><section className="card"><h2>{label}</h2><p><strong>{f.title||'Без названия'}</strong></p><p className="muted">Срок: {f.dueDate||'Не установлен'}</p><p>Комментарий: {f.notes||'Нет'}</p><p>Клиент: {clientCaption(f)}</p>{f.lines.map(l=><div key={l.id} className="order-line-view"><strong>{l.label||'Без названия'}</strong><p>{l.quantity} {UNITS[l.unit]} · Цена в заказе {l.price||'Уточняется'} · Себестоимость в заказе за единицу {l.cost||'Неизвестна'}</p>{l.catalogSnapshot&&<p className="muted">Каталог при выборе: {catalogCaption(l)}</p>}</div>)}</section>;
  function choose(choice:'current'|'proposed'){
   if(!editConflict||!formEditable())return;
   setEditing(resolveOrderEdit(editConflict,choice));setEditConflict(null);setError('');setSuccess('Версия выбрана. Проверьте поля и явно сохраните изменения.');
  }
  return <><div className="heading"><div><h1>Заказ изменился в другом окне</h1><p className="muted">Ничего не перезаписано. Сравните версии перед решением.</p></div></div>{alerts}<div className="grid card-grid">{show('При открытии',editConflict.original)}{show('Сейчас в базе',editConflict.current)}{show('Ваш вариант',editConflict.proposed)}</div>{editConflict.actual.confirmed&&<div className="notice">Заказ уже подтверждён: состав и количество останутся как в базе, даже если вы сохраните свои детали.</div>}<div className="actions"><button className="btn secondary" disabled={locked} onClick={()=>choose('current')}>Загрузить актуальные данные</button><button className="btn" disabled={locked} onClick={()=>choose('proposed')}>{editConflict.actual.confirmed?'Оставить мои название, срок, комментарий и клиента':'Оставить мой вариант для проверки'}</button></div></>;
 }
 if(editing){
  const form=editing.form,preview=createOrderPreview(form,businessId),quick=editing.quick;let quickOrder:Order|null=null;if(quick)try{quickOrder=createOrder(captureOrderCreation(form,businessId).input);}catch{}const quickCost=quickOrder?quickTotal(quickOrder):null,received=quick?quickReceived(quick,quickCost):null;
  const initialStageStale=initialStageChanged(editing,workflow);
  const knownClients=demo?demoEntries.filter((entry):entry is Client=>'phone'in entry):choices.clients;
  const knownCatalog=demo?demoEntries.filter((entry):entry is CatalogItem=>'priceRule'in entry):choices.catalog;
  const clientOptions=knownClients?searchClients(knownClients.filter(row=>row.businessId===businessId),sourceSearch):[];
  const activeCatalog=knownCatalog?filterCatalog(knownCatalog.filter(row=>row.businessId===businessId&&(!quick||row.kind==='product'||row.kind==='service')),'active',''):[];
  const ordersEpoch=loadSeq.current,pins=choices.pins,ids=pins?.ids??[];
  const recent=!demo&&!editing.detailsOnly&&listCurrent&&!orderList?.refreshing&&!loading&&!loadError&&!choices.loading&&choices.sequence===choiceSeq.current&&pins!==null
   ?recentCatalogItems(orders,activeCatalog,businessId,ids):[];
  const catalogOption=(item:CatalogItem)=><option key={item.id} value={item.id}>{item.name} · {UNITS[item.unit]} · {displayAmount(item.unitPrice)}</option>;
  const unresolvedLegacyClient=form.clientId!==null&&form.clientSnapshot===null;
  return <><div className="heading"><div><h1>{quick?'Быстрая продажа':editing.repeat?'Повтор заказа: новый черновик':editing.existing?'Изменить заказ':'Новый заказ'}</h1><p className="muted">{quick?'Для уже переданных товаров и оказанных услуг, без клиента. Рецепты и наборы оформляйте обычным заказом.':editing.detailsOnly?'Редактируются название, срок, комментарий и клиент.':'Можно оформить вручную без клиента и каталога.'}</p></div><button className="btn secondary" disabled={locked} onClick={discardEdit}>Назад</button></div>{alerts}
  {editing.repeat&&<div className="notice">Это новый заказ с актуальными ценами. Проверьте количество и цены. Прежний срок, комментарий, оплата, исполнение и резерв не переносятся.</div>}
  <section className="card"><form className="form" onSubmit={saveForm}>
   <label>Название заказа (необязательно)<input value={form.title} maxLength={200} disabled={locked} onChange={e=>changeField('title',e.target.value)}/></label>
   {!editing.existing&&!quick&&<label>Начальный этап<select aria-label="Начальный этап" value={initialStageStale?':stale':form.workStage?.id??''} disabled={locked} onChange={e=>{const stage=workflow.stages.find(row=>row.id===e.target.value);if(stage||e.target.value==='')changeField('workStage',stage??null);}}><option value="">Не назначен</option>{initialStageStale&&<option value=":stale" disabled>{form.workStage?.name??'Не назначен'} (требуется проверка)</option>}{workflow.stages.map(stage=><option key={stage.id} value={stage.id}>{stage.name}</option>)}</select></label>}
   {initialStageStale&&<p className="notice error">Начальный этап изменился. Выберите актуальный этап.</p>}

   {!quick&&<label>Срок выполнения (необязательно)<input type="date" value={form.dueDate} disabled={locked} onChange={e=>changeField('dueDate',e.target.value)}/></label>}
   <label>Комментарий<textarea value={form.notes} maxLength={2000} disabled={locked} onChange={e=>changeField('notes',e.target.value)}/></label>
   {!quick&&<fieldset className="order-line-form"><legend>Клиент (необязательно)</legend><p><strong>{clientCaption(form)}</strong></p>{sourceConflict?.sourceKind==='client'&&<p className="notice error">Требуется заново выбрать или отвязать клиента: {form.clientSnapshot?.name??'выбранная запись'}.</p>}{unresolvedLegacyClient&&<p className="notice">Старая ссылка не подтверждена. Выберите клиента или очистите связь.</p>}
    {editing.repeat?.clientIssue&&<div className="notice"><p>Прежний клиент недоступен или его старая ссылка не подтверждена. Выберите клиента из справочника либо продолжите без него.</p><button type="button" className="btn secondary" disabled={locked} onClick={()=>chooseClient(null)}>Продолжить без клиента</button></div>}
    <label>Поиск клиента<input type="search" value={sourceSearch} disabled={locked} placeholder="Имя или телефон" onChange={e=>setSourceSearch(e.target.value)}/></label>
    <label>Выбрать клиента<select value="" disabled={locked||choices.loading||!clientOptions.length} onChange={e=>{const selected=clientOptions.find(row=>row.id===e.target.value);if(selected)chooseClient(selected);}}><option value="">Выбрать из справочника</option>{clientOptions.map(row=><option key={row.id} value={row.id}>{row.name}{row.phone?' · '+row.phone:''}</option>)}</select></label>
    {choices.loading&&!demo?<p role="status">Загружаем справочники…</p>:knownClients===null?<div className="notice error">Справочник клиентов недоступен. Можно продолжить без новой связи. {choices.clientError}<button type="button" className="btn secondary" disabled={locked} onClick={()=>void refreshSources()}>Повторить загрузку</button></div>:knownClients.length===0?<p className="muted">В справочнике пока нет клиентов.</p>:!clientOptions.length?<p className="muted">Нет клиентов по поиску.</p>:null}
    {form.clientId!==null&&<button type="button" className="btn secondary" disabled={locked} onClick={()=>chooseClient(null)}>Убрать связь с клиентом</button>}
   </fieldset>}
   {!editing.detailsOnly&&<><h2>Позиции</h2>
   {!demo&&!choices.loading&&choices.pinError&&<p className="muted">Закрепления не подтверждены. {choices.pinError}</p>}
   {!demo&&!choices.loading&&pins&&ids.length>0&&<div className="notice"><strong>Закреплённые позиции: {ids.length} из {CATALOG_PIN_LIMIT}</strong>{ids.map(id=>{const card=knownCatalog?.find(row=>row.id===id);return <p key={id}>{card?.name??id}{card&&!card.active?' (неактивна)':!card||!pinnable(card)?' (недоступна для быстрого выбора)':''} <button type="button" className="btn secondary" aria-label={'Снять закрепление '+id} disabled={locked||choices.sequence!==choiceSeq.current} onClick={()=>void changeCatalogPin(editing,pins,id,false,choices.sequence)}>Снять закрепление</button></p>;})}</div>}
   {knownCatalog===null&&!choices.loading&&<div className="notice error">Каталог недоступен. Можно вводить позиции вручную. {choices.catalogError}<button type="button" className="btn secondary" disabled={locked} onClick={()=>void refreshSources()}>Повторить загрузку</button></div>}
   {form.lines.map((l,i)=>{const term=catalogSearch[l.id]??'',catalogOptions=filterCatalog(activeCatalog,'all',term),suggestions=term.trim()?[]:recent,recentIds=new Set(suggestions.map(item=>item.id)),pinned=suggestions.filter(item=>ids.includes(item.id)&&pinnable(item)),unpinned=suggestions.filter(item=>!pinned.includes(item)),selectedCard=l.catalogSnapshot?activeCatalog.find(item=>item.id===l.catalogSnapshot!.catalogId&&pinnable(item)):undefined;return <fieldset className="order-line-form" key={l.id}><legend>Позиция {i+1}</legend>
    {sourceConflict?.sourceKind==='catalog'&&sourceConflictLines.includes(l.id)&&<p className="notice error">Позиция {i+1}: {l.catalogSnapshot?.name??l.label}. Требуется заново выбрать или отвязать источник.</p>}
    {editing.repeat?.lineIssues[l.id]&&<div className="notice"><p>{repeatLineLabels[editing.repeat.lineIssues[l.id]]} Выберите актуальную карточку или подтвердите ручную строку. Уточните цену и себестоимость.</p><button type="button" className="btn secondary" disabled={locked} onClick={()=>chooseCatalog(l.id,null)}>Оставить ручной строкой</button></div>}
    {l.catalogSnapshot&&<><p className="muted">Каталог при выборе: {catalogCaption(l)}</p>{!demo&&pins&&selectedCard&&!ids.includes(selectedCard.id)&&<button type="button" className="btn secondary" disabled={locked||choices.loading||choices.sequence!==choiceSeq.current||ids.length>=CATALOG_PIN_LIMIT} onClick={()=>void changeCatalogPin(editing,pins,selectedCard.id,true,choices.sequence)}>Закрепить позицию</button>}<button type="button" className="btn secondary" disabled={locked} onClick={()=>chooseCatalog(l.id,null)}>Отвязать каталог (сохранить введённые значения)</button></>}
    <label>Поиск в каталоге<input type="search" aria-label={'Поиск в каталоге: позиция '+(i+1)} value={catalogSearch[l.id]??''} disabled={locked||choices.loading||knownCatalog===null} placeholder="Название позиции" onChange={e=>{const value=e.target.value;setCatalogSearch(prev=>({...prev,[l.id]:value}));}}/></label>
    <label>Из каталога (необязательно)<select aria-label={'Выбрать из каталога: позиция '+(i+1)} value="" disabled={locked||choices.loading||!catalogOptions.length} onChange={e=>{const item=catalogOptions.find(row=>row.id===e.target.value);if(!demo&&(choices.loading||choiceSeq.current!==choices.sequence||item&&recentIds.has(item.id)&&loadSeq.current!==ordersEpoch))return;if(item)chooseCatalog(l.id,item);}}><option value="">Выбрать активную позицию</option>{suggestions.length>0?<>{pinned.length>0&&<optgroup label="Закреплённые позиции">{pinned.map(catalogOption)}</optgroup>}{unpinned.length>0&&<optgroup label="Недавние позиции (по дате заказа)">{unpinned.map(catalogOption)}</optgroup>}{catalogOptions.some(item=>!recentIds.has(item.id))&&<optgroup label="Другие позиции">{catalogOptions.filter(item=>!recentIds.has(item.id)).map(catalogOption)}</optgroup>}</>:catalogOptions.map(catalogOption)}</select></label>
    {knownCatalog!==null&&!choices.loading&&(activeCatalog.length===0?<p className="muted">Нет активных позиций. Можно заполнить вручную.</p>:catalogOptions.length===0?<p className="muted">Нет позиций по поиску.</p>:null)}
    <label>Название<input value={l.label} maxLength={200} required disabled={locked} onChange={e=>changeLine(l.id,{label:e.target.value})}/></label>
    <div className="order-field-grid"><label>Количество<input inputMode="decimal" value={l.quantity} required disabled={locked} onChange={e=>changeLine(l.id,{quantity:e.target.value})}/></label><label>Единица<select value={l.unit} disabled={locked||!!l.catalogSnapshot} onChange={e=>changeLine(l.id,{unit:e.target.value as Unit})}>{unitEntries.map(([id,caption])=><option key={id} value={id}>{caption}</option>)}</select></label></div>
    <p className="muted">Цена и себестоимость в заказе указываются за выбранную единицу. Их можно изменить, не меняя данные каталога на момент выбора.</p><div className="order-field-grid"><label>Цена за единицу, ₽<input inputMode="decimal" value={l.price} placeholder="Уточняется" disabled={locked} onChange={e=>changeLine(l.id,{price:e.target.value})}/></label><label>Себестоимость за единицу, ₽ (необязательно)<input inputMode="decimal" value={l.cost} placeholder="Неизвестна" disabled={locked} onChange={e=>changeLine(l.id,{cost:e.target.value})}/></label></div>
    {form.lines.length>1&&<button className="btn secondary" type="button" disabled={locked} onClick={()=>removeLine(l.id)}>Убрать позицию</button>}
   </fieldset>;})}
   <button className="btn secondary" type="button" disabled={locked} onClick={()=>changeField('lines',[...form.lines,makeLineForm()])}>+ Добавить позицию</button>
   <div className="notice"><strong>Итого: {preview?displayAmount(preview.total):'Проверьте позиции'}</strong></div></>}
   {quickOrder&&selector(quickOrder,true,locked)}{quick&&<fieldset className="order-line-form"><legend>Фактическая оплата</legend>
    <p className="muted">Укажите только уже полученные деньги. Приложение не проводит банковский платёж. Продажа завершит выдачу и спишет учтённые товары; при нехватке ничего не запишется.</p>
    <label>Полученная оплата<select aria-label="Полученная оплата" value={quick.choice} disabled={locked} onChange={e=>changeQuickPayment({choice:e.target.value as PaymentChoice,amount:'',payment:emptyPaymentDetails()})}><option value="">Выберите вариант</option><option value="full">Получена полностью</option><option value="partial">Получена частично</option><option value="none">Не получена</option></select></label>
    {quick.choice==='partial'&&<label>Фактически получено, ₽<input aria-label="Фактически получено, ₽" value={quick.amount} inputMode="decimal" disabled={locked} onChange={e=>changeQuickPayment({amount:e.target.value})}/></label>}
    {received!==null&&quickCost!==null&&<p><strong>Получено: {formatMoney(received)}</strong> · Осталось получить: {formatMoney(quickCost-received)}</p>}
    {quick.choice==='partial'&&received===null&&<p className="muted">Введите фактическую сумму больше нуля и меньше итога продажи.</p>}
    {received!==null&&received>0&&paymentFields(quick.payment,locked,patch=>changeQuickPayment({payment:{...quick.payment,...patch}}))}
   </fieldset>}
   <button type="submit" className="btn" disabled={locked||!!sourceConflict||unresolvedLegacyClient||repeatReviewNeeded(editing)||initialStageStale||!!quick&&received===null}>{busy?'Сохраняем…':quick?'Подтвердить продажу':editing.existing?'Сохранить изменения':'Сохранить заказ как черновик'}</button>
  </form></section></>;
 }
 if(selected){
  const s=orderSummary(selected),bonusPending=!!selected.bonus&&(stock?.bonusGeneration===undefined||stock.orderRevision!==selected.revision);
  return <><div className="heading"><div><p className="eyebrow">{STATUS_LABEL[selected.status]}{selected.archived?' · Архив':''}</p><h1>{selected.title}</h1><p className="muted">{selected.dueDate?'Срок: '+selected.dueDate:'Срок не установлен'}</p>{selected.clientId!==null&&<p className="muted">Клиент: {clientCaption(selected)}</p>}</div><button className="btn secondary" disabled={locked} onClick={()=>{if(!formEditable()||editingRef.current||selectedIdRef.current!==selected.id||returnFormRef.current!==returnForm||actionFormRef.current!==actionForm)return;if((actionFormRef.current||returnFormRef.current)&&!window.confirm('Отменить заполненное действие?'))return;invalidateStock();setSelectedId(null);setActionForm(null);setReturnForm(null);}}>К списку</button></div>{alerts}
  <section className="card"><h2>Расчёты</h2><div className="order-metrics"><div><span>{selected.confirmed?'Стоимость':'Предварительная стоимость'}</span><strong>{displayAmount(s.total)}</strong></div>{s.grossTotal!==undefined&&<><div><span>До скидок</span><strong>{displayAmount(s.grossTotal)}</strong></div><div><span>Скидки</span><strong>{displayAmount(s.totalDiscount??null)}</strong></div></>}{s.bonusDiscount!==undefined&&<div><span>Бонусами</span><strong>{displayAmount(s.bonusDiscount)}</strong></div>}{selected.confirmed&&<><div><span>Получено</span><strong>{formatMoney(s.received)}</strong></div><div><span>Возвращено</span><strong>{formatMoney(s.refunded)}</strong></div><div><span>Осталось получить</span><strong>{s.remainingDue===null?'Неизвестно':formatMoney(s.remainingDue)}</strong></div>{s.refundDue!==null&&s.refundDue>0&&<div className="refund"><span>Нужно вернуть</span><strong>{formatMoney(s.refundDue)}</strong></div>}<div><span>{stock?.actualCost?'Расчётная прибыль по выполненному':'Прибыль по выполненному'}</span><strong>{!selected.lines.some(l=>l.fulfilledMilli>0)?'Нет выполнения':s.recognizedProfit===null?'Неизвестна':formatMoney(s.recognizedProfit)}</strong></div></>}</div>
  {stock?.actualCost&&<div className="notice"><strong>Фактические складские затраты по заказу</strong><p>Выданные товары и израсходованные материалы: {costingAmount(stock.actualCost.consumedKopecks)} · Физические возвраты: {costingAmount(stock.actualCost.returnedKopecks)}.</p><p>Фактическая валовая маржа по прямой продаже: {stock.actualCost.stockMarginKopecks===null?'Не определена':formatMoney(stock.actualCost.stockMarginKopecks)}.</p><p className="muted">Только подтверждённые складские движения. Не чистая прибыль, не включает прочие расходы и не изменяет цену, оплату или сохранённый расчёт. Маржа показывается только для полностью учтённой прямой продажи без физических возвратов.</p></div>}
  {selectedPrepayment&&<div className="notice"><strong>{selected.confirmed?'Согласованная предоплата':'Предоплата по сохранённым условиям'}: {selectedPrepayment.amount===null?'Не определена: уточните цену':formatMoney(selectedPrepayment.amount)}</strong>
   <p className="muted">{selected.confirmed?'Условие на момент подтверждения. Не пересчитывается задним числом.':'Условия на момент выбора клиента и позиций. Чтобы обновить их, перевыберите карточки в черновике.'} Это не запись об оплате.</p>
   {selected.prepayment?.dueDate&&<p>Срок предоплаты: {selected.prepayment.dueDate}</p>}
   {selectedPrepayment.sources.map((source,i)=><p key={i} className="muted">{source.kind==='client'?'Клиент: ':'Позиция: '}{source.label} (версия {source.revision}) · {prepaymentCaption(source.rule,source.kind)}{source.kind==='catalog'&&source.rule.kind==='fixed'?' за единицу':''}</p>)}
  </div>}
  {selected.status==='draft'&&selector(selected,false,locked||!!actionForm||!!returnForm)}{selected.status==='draft'&&bonusSelector(selected,locked||!!actionForm||!!returnForm)}{selected.clientId&&!demo&&<button type="button" className="btn secondary" disabled={locked||!!actionForm||!!returnForm} onClick={()=>{if(formEditable()&&selectedSnapshotRef.current===selected&&!actionFormRef.current&&!returnFormRef.current){setBonusAccount(true);setRuleManager(true);}}}>Бонусный счёт клиента</button>}
  <div className="actions">{selected.status==='draft'?<><button className="btn" disabled={locked||!!actionForm||!!returnForm||stockLoading||selectedChoice.requested&&!selectedChoice.approval||selectedBonus.requested&&!selectedBonus.approval} onClick={confirmSelected}>Подтвердить заказ</button><button className="btn secondary" disabled={locked||!!actionForm||!!returnForm} onClick={()=>openEdit(selected,false)}>Изменить черновик</button></>:<>
    {s.remainingDue!==null&&s.remainingDue>0&&<button className="btn" disabled={locked||!!actionForm||!!returnForm||bonusPending} onClick={()=>openAction('receive',formatMoney(s.remainingDue!).replace(' ₽',''))}>Записать полученную оплату</button>}
    {s.refundDue!==null&&s.refundDue>0&&<button className="btn secondary" disabled={locked||!!actionForm||!!returnForm||bonusPending} onClick={()=>openAction('refund',formatMoney(s.refundDue!).replace(' ₽',''))}>Записать возврат денег</button>}
    <button className="btn secondary" disabled={locked||!!actionForm||!!returnForm} onClick={()=>openEdit(selected,true)}>Изменить детали</button>
  </>}<button className="btn secondary" disabled={locked||!!actionForm||!!returnForm} onClick={()=>void openRepeat(selected)}>Повторить заказ</button>{selected.archived?<button className="btn secondary" disabled={locked||!!actionForm||!!returnForm} onClick={()=>changeArchive(false)}>Вернуть в список</button>:canArchiveOrder(selected)?<button className="btn secondary" disabled={locked||!!actionForm||!!returnForm} onClick={()=>changeArchive(true)}>Переместить в архив</button>:null}</div>
  {selected.archived?<p className="muted">Заказ в архиве. Данные, оплаты и складские движения сохранены.</p>:canArchiveOrder(selected)?<p className="muted">Архив скрывает заказ из обычного списка и доски, не удаляя данные.</p>:null}
  {(selected.archived||canArchiveOrder(selected))&&archivedBalance(selected)&&<p className="notice">{archivedBalance(selected)} Заказ учитывается в финансах, оплату и возврат можно записать из архивной карточки.</p>}</section>
  <section className="card"><h2>Приоритет заказа</h2>{['draft','confirmed','in_progress'].includes(selected.status)&&!selected.archived?<label>Изменить приоритет<select aria-label="Приоритет заказа" value={orderPriority(selected)} disabled={locked||!!actionForm||!!returnForm} onChange={e=>assignPriority(e.target.value)}>{Object.entries(priorityNames).map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>:<p>{priorityNames[orderPriority(selected)]}</p>}<p className="muted">Не изменяет срок, статус, оплату или склад.</p></section>
  {(selected.workStage||['draft','confirmed','in_progress'].includes(selected.status))&&<section className="card"><h2>Рабочий этап</h2><p>{workStageCaption(selected,workflow)}</p>
   {['draft','confirmed','in_progress'].includes(selected.status)&&<label>Изменить этап<select aria-label="Рабочий этап" value={selected.workStage?.id??''} disabled={locked||!!actionForm||!!returnForm} onChange={e=>assignWorkStage(e.target.value)}><option value="">Не назначен</option>{selected.workStage&&!workflow.stages.some(row=>row.id===selected.workStage?.id)&&<option value={selected.workStage.id} disabled>{workStageCaption(selected,workflow)}</option>}{workflow.stages.map(stage=><option key={stage.id} value={stage.id}>{stage.name}</option>)}</select></label>}
   <p className="muted">Этап не изменяет фактический статус, оплату или склад.</p></section>}
  {actionForm&&<section className="card order-action" ref={actionRef}><h2 tabIndex={-1}>{actionLabels[actionForm.kind]}</h2>{actionForm.intent.expectedRevision!==selected.revision&&<div className="notice error" role="alert">Заказ изменился. Действие не будет применено к новой версии, пока не откроете его заново.</div>}{actionForm.lineId&&<p><strong>{selected.lines.find(l=>l.id===actionForm.lineId)?.label}</strong> · {selected.lines.find(l=>l.id===actionForm.lineId)?UNITS[selected.lines.find(l=>l.id===actionForm.lineId)!.unit]:''} · Остаток: {formatQuantity(selected.lines.filter(l=>l.id===actionForm.lineId).reduce((sum,l)=>sum+l.quantityMilli-l.fulfilledMilli-l.cancelledMilli,0))}</p>}<form className="form" onSubmit={submitAction}>
   {staleMaterial&&<p className="notice error">Заказ или склад изменился. Закройте действие и откройте его заново.</p>}
   {stalePrepayment&&<p className="notice error">Условия предоплаты изменились. Откройте расчёт заново.</p>}
   {actionForm.prepayment&&<div className="notice"><strong>Предоплата: {actionForm.prepayment.amount===null?'Сумма уточняется по согласованной цене':formatMoney(actionForm.prepayment.amount)}</strong>
    <p>Подтверждается условие заказа, а не факт получения денег.</p>
    {actionForm.prepayment.amount!==0&&<label>Срок предоплаты (необязательно)<input aria-label="Срок предоплаты" type="date" disabled={locked||staleMaterial||stalePrepayment} value={actionForm.prepaymentDue??''} onChange={e=>{if(actionEditable(actionForm))setActionForm({...actionForm,prepaymentDue:e.target.value});}}/></label>}
   </div>}
   {actionForm.kind==='confirm_materials'?<>
    <p>Проверьте общую норму по каждому материалу. Округление только суммарное; при нехватке заказ всё равно можно подтвердить. Фактическое списание будет позже, только с вашим подтверждением.</p>
    {actionForm.materialSnapshot?.materialProposal?.groups.length===0&&<p>Нет материалов с активным складским учётом. Изготовление будет отмечаться без складского расхода.</p>}
    {actionForm.materialSnapshot?.materialProposal?.groups.map(g=><div className="order-line-view" key={g.catalogId}><strong>{g.name}</strong><p>Точная общая норма: {shownNorm(g.exact,g.quantityMilli,g.unit)} · Доступно: {g.availableMilli===null?'Неизвестно':stockQty(g.availableMilli,g.unit)}.</p>
     {g.suggestedMilli===null?<p className="notice error">Норма превышает допустимое количество. Уточните количество заказа.</p>:g.quantityMilli===null?<label>Предлагаем округление вверх, можно исправить: {UNITS[g.unit]}<input name={'plan-'+g.catalogId} inputMode="decimal" required disabled={locked||staleMaterial} value={entryValue(actionForm,g.catalogId,g.suggestedMilli)} onChange={e=>materialEntry(actionForm,g.catalogId,e.target.value)}/></label>:<p>Потребность к резерву: {stockQty(g.quantityMilli,g.unit)}</p>}{combinedMaterialPreview(actionForm,g.catalogId)}
    </div>)}
    <p className="muted">Материалы без подтверждённой складской связи не резервируются. Прямые товары и материалы используют общий остаток.</p>
   </>:actionForm.kind==='confirm_prepayment'?null:actionForm.kind==='receive'||actionForm.kind==='refund'?<><p className="muted">Отметь только уже полученные или возвращённые деньги. Приложение не проводит банковский платёж. Сейчас {actionForm.kind==='receive'?'к получению':'к возврату'}: {displayAmount(actionForm.kind==='receive'?s.remainingDue:s.refundDue)}.</p><label>Сумма, ₽<input inputMode="decimal" value={actionForm.value} required disabled={locked} onChange={e=>changeActionValue(actionForm,e.target.value)}/></label>{actionForm.payment&&paymentFields(actionForm.payment,locked,patch=>{if(actionEditable(actionForm))setActionForm({...actionForm,payment:{...actionForm.payment!,...patch}});})}</>:actionForm.kind==='cancel_all'?<p>Все невыполненные позиции будут отменены. Уже выполненные и фактические платежи останутся в истории.</p>:<label>{actionForm.kind==='set_price'?'Цена за единицу, ₽':'Количество'}<input name="quantity" inputMode="decimal" value={actionForm.value} required={actionForm.kind!=='set_price'} disabled={locked||staleMaterial} onChange={e=>changeActionValue(actionForm,e.target.value,true)}/></label>}
   {production.length>0&&<div className="notice"><strong>Фактический расход материалов (можно исправить)</strong><p className="muted">Укажите реально использованное количество, даже если оно равно нулю. Норма отдельно от расхода.</p>{production.map(g=><label key={g.catalogId}>{actionForm.materialSnapshot?.view.materials?.find(m=>m.catalogId===g.catalogId)?.name??g.catalogId} · Норма: {shownNorm(g.exact,g.quantityMilli,g.unit)}<input name={'actual-'+g.catalogId} inputMode="decimal" required disabled={locked||staleMaterial} value={entryValue(actionForm,g.catalogId,g.quantityMilli)} onChange={e=>materialEntry(actionForm,g.catalogId,e.target.value)}/></label>)}</div>}
   {actionForm.kind==='fulfill_line'&&actionForm.materialSnapshot&&!production.length&&selected.lines.some(l=>l.id===actionForm.lineId&&l.manufacturedMilli!==undefined)&&<p className="muted">Учёт материалов: уже изготовленная часть выдаётся без повторного списания; неотслеживаемые материалы не списываются автоматически.</p>}
   <div className="actions"><button className="btn" type="submit" disabled={locked||staleMaterial||stalePrepayment||actionForm.intent.expectedRevision!==selected.revision||!!actionForm.materialSnapshot?.materialProposal?.groups.some(g=>g.suggestedMilli===null)}>{busy?'Сохраняем…':actionForm.kind==='confirm_materials'?'Подтвердить норму и заказ':actionForm.kind==='confirm_prepayment'?'Подтвердить условия и заказ':actionForm.kind==='manufacture_line'||production.length>0?'Подтвердить фактический расход':actionForm.kind==='receive'?'Подтвердить запись оплаты':actionForm.kind==='refund'?'Подтвердить возврат денег':actionForm.kind==='cancel_all'||actionForm.kind==='cancel_line'?'Подтвердить отмену':actionForm.kind==='fulfill_line'?'Подтвердить выполнение':'Сохранить цену'}</button><button className="btn secondary" type="button" disabled={locked} onClick={()=>cancelAction(actionForm)}>Отмена</button></div>
  </form></section>}
  {returnForm&&<section className="card order-action" ref={actionRef}><h2 tabIndex={-1}>Физический возврат товара</h2><p><strong>{selected.lines.find(l=>l.id===returnForm.intent.command.lineId)?.label}</strong> · Можно вернуть до {stockQty(returnForm.intent.maxMilli,returnForm.intent.command.unit)}.</p><p className="muted">Отметьте только фактически принятый обратно товар. Запись увеличит складской остаток, но не изменит оплату, задолженность или статус заказа.</p>
  {!stockLoading&&!stockReturnCurrent(returnForm.intent,stock)&&<div className="notice error" role="alert">Заказ или склад изменился. {returnForm.lots?'Введённые партии сохранены; проверьте актуальные данные.':'Откройте возврат заново.'}{(returnForm.lots||returnForm.intent.locations)&&stock&&<button type="button" disabled={locked||stockLoading} onClick={()=>rebasePhysicalReturn(returnForm)}>Обновить исходные данные партий</button>}</div>}
  <form className="form" onSubmit={submitPhysicalReturn}>{returnForm.intent.locations&&<label>Фактическое место возврата<select aria-label="Место возврата" value={returnForm.place??''} disabled={locked} onChange={e=>{if(formEditable()&&returnFormRef.current===returnForm)setReturnForm({...returnForm,place:e.target.value});}}><option value="">Выберите место</option>{[{...systemLocationPin,name:SYSTEM_LOCATION_NAME},...returnForm.intent.locations.places].map(p=><option key={actualPlaceKey(p)} value={actualPlaceKey(p)}>{p.name}</option>)}</select></label>}{returnForm.lots?<>{renderLotFields(returnForm.lots,next=>{if(formEditable()&&returnFormRef.current===returnForm)setReturnForm({...returnForm,lots:next});},locked,false)}</>:<label>Количество возврата, {UNITS[returnForm.intent.command.unit]}<input inputMode="decimal" required disabled={locked} value={returnForm.value} onChange={e=>{if(formEditable()&&returnFormRef.current===returnForm)setReturnForm({...returnForm,value:e.target.value});}}/></label>}<div className="actions"><button className="btn" type="submit" disabled={locked||stockLoading||!stockReturnCurrent(returnForm.intent,stock)}>Подтвердить физический возврат</button><button className="btn secondary" type="button" disabled={locked} onClick={()=>{if(formEditable()&&returnFormRef.current===returnForm)setReturnForm(null);}}>Отмена</button></div></form></section>}
  <OrderDocuments key={selected.id} order={selected} context={{businessId,businessName,demo,template:documentTemplate}} store={store} disabled={locked||!!actionForm||!!returnForm||!!loadError||loading} isParentBusy={isParentBusy} onObserved={upsert} onWorkspaceChanged={onWorkspaceChanged}/>
  {selected.notes&&<section className="card"><h2>Комментарий</h2><p>{selected.notes}</p></section>}
  {stock?.componentDemand?.hasRecipes&&demandView(stock.componentDemand,selected.id+'@'+selected.revision,expandedDemand,key=>{if(scopeCurrent())setExpandedDemand(expandedDemand===key?null:key);})}
  {stock?.view.materials&&<section className="card"><h2>Резерв материалов</h2><p className="muted">Общая потребность заказа; расход отражает только подтверждённое изготовление.</p>{stock.view.materials.map(({catalogId,name,unit,reservation:r})=><div key={catalogId} className="order-line-view"><strong>{name}</strong><p>Подтверждённая норма: {stockQty(r.plannedMilli,unit)} · В резерве: {stockQty(r.reservedMilli,unit)} · Нехватка: {stockQty(r.shortMilli,unit)}</p><p>Фактический расход: {stockQty(r.consumedMilli,unit)} · Закрыто нормы: {stockQty(r.closedMilli,unit)} · Отменено нормы: {stockQty(r.cancelledMilli,unit)}</p></div>)}{!stock.view.materials.length&&<p>Нет отслеживаемых материалов для этого заказа.</p>}</section>}
  <section className="card"><h2>Позиции заказа</h2>
   {stock?.expiryDay&&<p className="muted">Сроки годности проверены на {stock.expiryDay}. Для резерва и выдачи учитываются только годные партии; расходуются сначала партии с ближайшим сроком.</p>}{demo?<p className="muted">Складской учёт в демо не применяется.</p>:stockLoading?<p role="status">Проверяем склад и сохранённые источники расчётов…</p>:!stock?<div className="notice" role="status">Складские данные не подтверждены. Источники расчётов также не проверены. {stockError}<button className="btn secondary" disabled={locked} onClick={()=>void refresh()}>Обновить заказ и склад</button></div>:stock.view.state==='legacy'?<p className="muted">Историческое подтверждение: складская связь неизвестна. Резерв не рассчитан.</p>:stock.view.state==='draft'?<><p className="muted">Предварительный расчёт склада; фактический резерв определяется при подтверждении.</p>{stock.componentDemand?.hasRecipes&&<p className="muted">Прямые позиции ниже рассчитаны отдельно; окончательный резерв распределится из общего остатка вместе с материалами.</p>}{!stock.componentDemand?.hasRecipes&&stock.componentDemand?.unresolved.some(row=>row.reason==='manual_order')&&<p className="muted">Для ручных позиций нормы материалов не определены.</p>}{stock.preview.some(l=>(l.shortMilli??0)>0)&&<p className="notice">Есть нехватка. Подтверждение возможно; недостающее количество останется нехваткой.</p>}</>:null}
   {selected.lines.map(l=>{
   const remaining=l.quantityMilli-l.fulfilledMilli-l.cancelledMilli;
   const preview=stock?.view.state==='draft'?stock.preview.find(row=>row.lineId===l.id):undefined;
   const actual=stock?.view.state==='confirmed'?stock.view.lines.find(row=>row.binding.lineId===l.id):undefined,reservation=actual?.reservation;
   const canReturn=actual?.binding.mode==='tracked'&&!!reservation&&reservation.fulfilledMilli>reservation.returnedMilli;
   const costing=costingByLine.get(l.id),costingKey=costing?selected.id+'@'+selected.revision+'@'+l.id+'@'+costing.id+'@'+costing.revision:null;
   const compositionOpen=costingKey!==null&&expandedCosting===costingKey;
   return <div key={l.id} className="order-line-view"><strong>{l.label}</strong><p className="muted">{formatQuantity(l.quantityMilli)} {UNITS[l.unit]} · Цена в заказе: {displayAmount(l.unitPrice)} за единицу</p><p className="muted">Себестоимость в заказе за единицу: {l.unitCost===null?'Неизвестна':formatMoney(l.unitCost)}</p>{l.catalogSnapshot&&<p className="muted">Каталог при выборе: {catalogCaption(l)}</p>}{costing&&<><p className="muted">Расчёт при выборе: {costing.kind==='recipe'?'Рецепт':'Комплект'} «{costing.name}» · версия {costing.revision}</p><button className="btn secondary" aria-expanded={compositionOpen} onClick={()=>{if(scopeCurrent())setExpandedCosting(compositionOpen?null:costingKey);}}>{compositionOpen?'Скрыть':'Показать'} состав расчёта</button>{compositionOpen&&savedCostingDetails(costing)}</>}<p className="muted">Выполнено {formatQuantity(l.fulfilledMilli)} · Отменено {formatQuantity(l.cancelledMilli)} · Осталось {formatQuantity(remaining)}</p>{l.manufacturedMilli!==undefined&&<p>Изготовлено {formatQuantity(l.manufacturedMilli)} · Готово к выдаче {formatQuantity(ready(l))} · Осталось изготовить {formatQuantity(unmade(l))}</p>}{preview&&<p className={preview.error?'notice error':'muted'}>{preview.mode==='tracked'&&preview.reservedMilli!==null&&preview.shortMilli!==null?<>{stock?.materialProposal?'Прямая потребность: '+stockQty(l.quantityMilli,l.unit):<>Предварительный резерв: {stockQty(preview.reservedMilli,l.unit)} · Нехватка: {stockQty(preview.shortMilli,l.unit)}</>}</>:<>{preview.mode==='tracked'?'Складские данные не подтверждены.':stockModeLabel[preview.mode]}{preview.error?' · '+preview.error:''}</>}</p>}{actual&&<p className="muted">{actual.binding.mode==='tracked'&&reservation?<>В резерве: {stockQty(reservation.reservedMilli,l.unit)} · Нехватка: {stockQty(reservation.shortMilli,l.unit)} · Физически возвращено: {stockQty(reservation.returnedMilli,l.unit)}</>:actual.binding.mode==='tracked'?'Складские данные не подтверждены.':stockModeLabel[actual.binding.mode]}</p>}
    <div className="actions">{selected.confirmed&&l.manufacturedMilli!==undefined&&unmade(l)>0&&<button className="btn secondary" disabled={locked||!!actionForm||!!returnForm||!stock} onClick={()=>openAction('manufacture_line',formatQuantity(unmade(l)),l.id)}>Отметить изготовление</button>}{selected.confirmed&&remaining>0&&<><button className="btn secondary" disabled={locked||!!actionForm||!!returnForm||!!selected.materialPlan&&!stock||!!reservation&&reservation.reservedMilli===0||bonusPending} onClick={()=>openAction('fulfill_line',formatQuantity(reservation?Math.min(remaining,reservation.reservedMilli):l.manufacturedMilli!==undefined&&ready(l)>0?ready(l):remaining),l.id)}>Отметить выполнение</button><button className="btn secondary" disabled={locked||!!actionForm||!!returnForm||!!selected.materialPlan&&!stock||bonusPending} onClick={()=>openAction('cancel_line',formatQuantity(remaining),l.id)}>Отменить часть</button></>}
    {canReturn&&<button className="btn secondary" disabled={locked||!!actionForm||!!returnForm} onClick={()=>openPhysicalReturn(l.id)}>Физический возврат</button>}
    {selected.confirmed&&(l.unitPrice===null||l.fulfilledMilli===0)&&l.cancelledMilli<l.quantityMilli&&<button className="btn secondary" disabled={locked||!!actionForm||!!returnForm||bonusPending} onClick={()=>openAction('set_price',l.unitPrice===null?'':formatMoney(l.unitPrice).replace(' ₽',''),l.id)}>Уточнить цену</button>}</div>
   </div>;
  })}
  {selected.confirmed&&selected.lines.some(l=>l.quantityMilli>l.fulfilledMilli+l.cancelledMilli)&&<button className="btn secondary danger" disabled={locked||!!actionForm||!!returnForm||!!selected.materialPlan&&!stock||bonusPending} onClick={()=>openAction('cancel_all')}>Отменить остаток заказа</button>}
  </section>

  {selected.payments.length>0&&<section className="card"><h2>История оплат</h2>{selected.payments.map(p=><p key={p.operationId}>{p.kind==='received'?'Получено':'Возвращено'}: <strong>{formatMoney(p.amount)}</strong><br/><span className="muted">{paymentCaption(p.payment)}</span></p>)}</section>}
  </>;
 }
 return <><div className="heading"><div><h1>Заказы</h1><p className="muted">{demo?'Демо-заказы не затрагивают реальный бизнес.':'Локальный журнал заказов и оплат'}</p></div><div className="actions">{orders.length>0&&<button className="btn" disabled={parentBusy||loading||!!loadError||busy} onClick={openNew}>+ Новый заказ</button>}{!demo&&<><button className="btn secondary" disabled={parentBusy||loading||!!loadError||busy} onClick={openQuickSale}>+ Быстрая продажа</button><button className="btn secondary" disabled={parentBusy||loading||!!loadError||busy} onClick={()=>{if(formEditable()&&!selectedIdRef.current&&!editingRef.current){setBonusManager(false);setRuleManager(true);}}}>Правила скидок</button><button className="btn secondary" disabled={parentBusy||loading||!!loadError||busy} onClick={()=>{if(formEditable()&&!selectedIdRef.current&&!editingRef.current){setBonusManager(true);setRuleManager(true);}}}>Правила бонусов</button></>}</div></div>{alerts}
 {loadError&&<div className="notice error" role="alert">{loadError}<button className="btn secondary" onClick={()=>void refresh()}>Повторить загрузку</button></div>}
 {loading&&<p role="status">Загружаем заказы…</p>}
 {!loading&&!loadError&&<><section className="card order-filter"><div className="actions"><button className="btn secondary" aria-pressed={mode==='list'} onClick={()=>setMode('list')}>Список</button><button className="btn secondary" aria-pressed={mode==='board'} onClick={()=>setMode('board')}>Доска</button>{mode==='board'&&<><button className="btn secondary" aria-pressed={grouping==='stage'} onClick={()=>setGrouping('stage')}>По этапам</button><button className="btn secondary" aria-pressed={grouping==='status'} onClick={()=>setGrouping('status')}>По статусам</button></>}{onSaveWorkflow&&<button className="btn secondary" disabled={locked} onClick={openWorkflowEditor}>Настроить этапы</button>}</div><label>Поиск<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Название или позиция"/></label><label>Статус<select value={filter} onChange={e=>setFilter(e.target.value as OrderFilter)}><option value="all">Все заказы (кроме архива)</option>{ORDER_STATUSES.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}<option value="archive">Архив</option></select></label></section>
 {orders.length===0?<section className="card"><h2>Заказов ещё нет</h2><p className="muted">Создайте первый вручную, даже если у вас пока нет каталога и клиента.</p><button className="btn" disabled={parentBusy||busy} onClick={openNew}>Создать первый заказ</button></section>:!viewOrders.length?<section className="card"><h2>Нет заказов по фильтру</h2></section>:mode==='list'?<div className="grid card-grid">{viewOrders.map(orderCard)}</div>:<div className="order-board">{(grouping==='stage'?workflowBoard(orders,filter,search,workflow):orderBoard(orders,filter,search)).map(col=><section className="order-column" key={col.id}><h2>{col.label} ({col.orders.length})</h2>{col.orders.map(orderCard)}</section>)}</div>}
 </>}</>;
}
