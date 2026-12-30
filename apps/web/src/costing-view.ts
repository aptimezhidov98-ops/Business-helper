import {calculateCosting,type CatalogCostRate,type CostCategory,type CostingInput,type CostingLineInput,type CostingSnapshot} from '../../../packages/domain/src/costing.ts';
import {snapshotCatalogItem,type CatalogItem,type PriceRule} from '../../../packages/domain/src/catalog.ts';
import {formatMoney,parseMoney,parseQuantity} from '../../../packages/domain/src/money.ts';
import type {Unit} from '../../../packages/domain/src/orders.ts';
import type {FullBackup,LocalStore} from './local-store.ts';
import {parseMarkupPercent} from './directory-view.ts';
import {formatQuantity} from './order-view.ts';
export const COSTING_CHANNEL='bh-costing-v1';
export type CostingLineForm={id:string;label:string;category:CostCategory;quantity:string;unit:Unit;rateMode:'manual'|'catalog';manualAmount:string;basisQuantity:string;basisUnit:Unit;pin:CatalogCostRate|null};
export type CostingForm={id:string;expectedRevision:number|null;name:string;kind:'recipe'|'kit';outputQuantity:string;outputUnit:Unit;lines:CostingLineForm[];overheadMode:'fixed'|'percent';overheadValues:Record<'fixed'|'percent',string>;priceMode:PriceRule['kind'];priceValues:Record<PriceRule['kind'],string>};
export type CostingViewData={businessId:string;generation:number;latest:readonly CostingSnapshot[];catalog:readonly CatalogItem[]};
export type CostingAttempt={readonly input:CostingInput;readonly expectedRevision:number|null;readonly opId:string;readonly snapshot:CostingSnapshot};
export const sameCosting=(a:CostingSnapshot,b:CostingSnapshot)=>JSON.stringify(a)===JSON.stringify(b); // canonical domain snapshots
const moneyField=(value:number|null)=>value===null?'':formatMoney(value).replace(' ₽','');
const optionalMoney=(value:string)=>value.trim()?parseMoney(value):null;
export const costingPercent=(bp:number|null)=>bp===null?'Неизвестно':moneyField(bp)+' %';
export function makeCostingLine(id:string=crypto.randomUUID()):CostingLineForm{return {id,label:'',category:'material',quantity:'1',unit:'piece',rateMode:'manual',manualAmount:'',basisQuantity:'1',basisUnit:'piece',pin:null};}
export function makeCostingForm(id:string=crypto.randomUUID(),lineId:string=crypto.randomUUID()):CostingForm{return {id,expectedRevision:null,name:'',kind:'recipe',outputQuantity:'1',outputUnit:'piece',lines:[makeCostingLine(lineId)],overheadMode:'fixed',overheadValues:{fixed:'0',percent:''},priceMode:'manual',priceValues:{manual:'',markup:'',fixed_profit:''}};}
export function formFromCosting(s:CostingSnapshot):CostingForm{
 return {id:s.id,expectedRevision:s.revision,name:s.name,kind:s.kind,outputQuantity:formatQuantity(s.output.quantityMilli),outputUnit:s.output.unit,
  lines:s.lines.map(l=>({id:l.id,label:l.label,category:l.category,quantity:formatQuantity(l.consumed.quantityMilli),unit:l.consumed.unit,rateMode:l.rate.kind,manualAmount:moneyField(l.rate.amount),basisQuantity:formatQuantity(l.rate.basis.quantityMilli),basisUnit:l.rate.basis.unit,pin:l.rate.kind==='catalog'?structuredClone(l.rate):null})),
  overheadMode:s.overhead.kind,overheadValues:{fixed:s.overhead.kind==='fixed'?moneyField(s.overhead.amount):'0',percent:s.overhead.kind==='percent'?moneyField(s.overhead.basisPoints):''},
  priceMode:s.priceRule.kind,priceValues:{manual:s.priceRule.kind==='manual'?moneyField(s.priceRule.unitPrice):'',markup:s.priceRule.kind==='markup'?moneyField(s.priceRule.basisPoints):'',fixed_profit:s.priceRule.kind==='fixed_profit'?moneyField(s.priceRule.profit):''}};
}
export function eligibleCostingSource(item:CatalogItem,businessId:string){return item.businessId===businessId&&item.active&&(item.kind==='product'||item.kind==='service');}
function pinSource(item:CatalogItem,businessId:string):CatalogCostRate{
 if(!eligibleCostingSource(item,businessId)||item.kind!=='product'&&item.kind!=='service')throw new Error('Выберите активный товар или услугу этого бизнеса.');
 const source=snapshotCatalogItem(item,businessId);return {kind:'catalog',sourceKind:item.kind,source,amount:source.unitCost,basis:{quantityMilli:1000,unit:source.unit}};
}
export function chooseCostingSource(line:CostingLineForm,item:CatalogItem,businessId:string):CostingLineForm{return {...line,rateMode:'catalog',pin:pinSource(item,businessId),label:line.label.trim()?line.label:item.name};}
export function sourceMatches(pin:CatalogCostRate,item:CatalogItem|undefined,businessId:string):boolean{try{return !!item&&JSON.stringify(pinSource(item,businessId))===JSON.stringify(pin);}catch{return false;}}
function inputFromForm(form:CostingForm,businessId:string,catalog:readonly CatalogItem[],historicalPreview:boolean){
 const staleSources:string[]=[];const byId=new Map(catalog.map(item=>[item.id,item]));
 const lines:CostingLineInput[]=form.lines.map(line=>{
  const common={id:line.id,label:line.label,category:line.category,consumed:{quantityMilli:parseQuantity(line.quantity),unit:line.unit}};
  if(line.rateMode==='manual')return {...common,rate:{kind:'manual',amount:optionalMoney(line.manualAmount),basis:{quantityMilli:parseQuantity(line.basisQuantity),unit:line.basisUnit}}};
  const pin=line.pin;if(!pin)throw new Error('Выберите источник ставки '+line.label+'.');const item=byId.get(pin.source.catalogId);
  if(item&&sourceMatches(pin,item,businessId))return {...common,rate:{kind:'catalog',item}};
  if(!historicalPreview)throw new Error('Источник ставки изменился. Явно выберите актуальную карточку или ручную ставку.');
  // Preview only: preserve the exact historical rate as arithmetic, never manufacture a current catalog item or a save authority.
  staleSources.push(line.id);return {...common,rate:{kind:'manual',amount:pin.amount,basis:pin.basis}};
 });
 const overhead=form.overheadMode==='fixed'?{kind:'fixed' as const,amount:optionalMoney(form.overheadValues.fixed)}:{kind:'percent' as const,basisPoints:parseMarkupPercent(form.overheadValues.percent)};
 const priceRule:PriceRule=form.priceMode==='manual'?{kind:'manual',unitPrice:optionalMoney(form.priceValues.manual)}:form.priceMode==='markup'?{kind:'markup',basisPoints:parseMarkupPercent(form.priceValues.markup)}:{kind:'fixed_profit',profit:parseMoney(form.priceValues.fixed_profit)};
 const input:CostingInput={businessId,id:form.id,revision:form.expectedRevision===null?0:form.expectedRevision+1,name:form.name,kind:form.kind,output:{quantityMilli:parseQuantity(form.outputQuantity),unit:form.outputUnit},lines,overhead,priceRule};
 return {input,staleSources};
}
export function previewCosting(form:CostingForm,businessId:string,catalog:readonly CatalogItem[]){const {input,staleSources}=inputFromForm(form,businessId,catalog,true);return {snapshot:calculateCosting(input),staleSources};}
export async function readCostingView(store:Pick<LocalStore,'listLocalCostings'|'readDirectorySnapshot'>,businessId:string):Promise<CostingViewData>{
 const [latest,directory]=await Promise.all([store.listLocalCostings(),store.readDirectorySnapshot('catalog')]);
 if(directory.businessId!==businessId||directory.kind!=='catalog'||latest.some(s=>s.businessId!==businessId)||new Set(latest.map(s=>s.id)).size!==latest.length||directory.entries.some(e=>e.businessId!==businessId||!('priceRule'in e)))throw new Error('Расчёты или каталог относятся к другому бизнесу.');
 return {businessId,generation:directory.generation,latest,catalog:directory.entries.filter((e):e is CatalogItem=>'priceRule'in e)};
}
export function costingFormCurrent(form:CostingForm,data:CostingViewData|null,businessId:string):boolean{return !!data&&data.businessId===businessId&&(data.latest.find(s=>s.id===form.id)?.revision??null)===form.expectedRevision;}
export function captureCostingAttempt(form:CostingForm,businessId:string,data:CostingViewData,opId:string):CostingAttempt{
 if(!costingFormCurrent(form,data,businessId))throw new Error('Версия расчёта изменилась. Откройте актуальную версию.');
 const input=structuredClone(inputFromForm(form,businessId,data.catalog,false).input);return {input,expectedRevision:form.expectedRevision,opId,snapshot:calculateCosting(input)};
}
export function costingReceiptStatus(archive:FullBackup,attempt:CostingAttempt):'committed'|'absent'|'conflict'{
 if(archive.state.workspace?.id!==attempt.input.businessId)throw new Error('Расчёт относится к другому бизнесу.');
 const row=archive.formatVersion===4?archive.costingVersions.find(v=>v.opId===attempt.opId):undefined;return row?sameCosting(row.snapshot,attempt.snapshot)?'committed':'conflict':'absent';
}
