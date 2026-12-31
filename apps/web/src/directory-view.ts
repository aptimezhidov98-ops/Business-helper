import { createClient,phoneSuggestionKey,type Client,type ClientEditInput } from '../../../packages/domain/src/clients.ts';
import { createCatalogItem,type CatalogItem,type CatalogEditInput,type CatalogKind,type PriceRule } from '../../../packages/domain/src/catalog.ts';
import { formatMoney,nonNegativeInteger,parseMoney,positiveInteger } from '../../../packages/domain/src/money.ts';
import {orderSummary,type Unit,type Order,type OrderSummary} from '../../../packages/domain/src/orders.ts';
import type {LocalStore} from './local-store.ts';
import {normalizePrepaymentRule,type PrepaymentRule} from '../../../packages/domain/src/prepayment.ts';
import { UNITS } from './order-view.ts';
import type { ProfileId } from '../../../packages/domain/src/workspace.ts';

export const DIRECTORY_CHANNEL='bh-directory-v4';
export const CATALOG_KIND_LABELS:Record<CatalogKind,string>={product:'Товар',service:'Услуга',recipe:'Рецепт',kit:'Комплект'};
export const PRICE_MODE_LABELS:Record<PriceRule['kind'],string>={manual:'Ручная цена',markup:'Себестоимость + наценка',fixed_profit:'Себестоимость + желаемая прибыль'};
export type PrepaymentForm={mode:'inherit'|'none'|'fixed'|'percent';value:string};
export type ClientForm={kind:'client';id:string;opId:string;name:string;phone:string;contact:string;note:string}&{prepayment?:PrepaymentForm};
export type CatalogForm={kind:'catalog';id:string;opId:string;name:string;itemKind:CatalogKind;unit:Unit;active:boolean;cost:string;priceMode:PriceRule['kind'];priceValue:string}&{prepayment?:PrepaymentForm};
export type DirectoryForm=ClientForm|CatalogForm;
export type DirectoryEntry=Client|CatalogItem;
export type DirectoryEdit={form:DirectoryForm;original:DirectoryEntry|null};
export type DirectoryCommand=
 | {readonly kind:'client';readonly input:ClientEditInput;readonly expectedRevision:number|null;readonly opId:string}
 | {readonly kind:'catalog';readonly input:CatalogEditInput;readonly expectedRevision:number|null;readonly opId:string};
export type DirectoryConflict={original:DirectoryEntry;current:DirectoryEntry;proposed:DirectoryEntry};
export type CatalogFilter='active'|'inactive'|'all';
export function makeClientForm(id:string=crypto.randomUUID(),opId:string=crypto.randomUUID()):ClientForm{return {kind:'client',id,opId,name:'',phone:'',contact:'',note:''};}
export function makeCatalogForm(id:string=crypto.randomUUID(),opId:string=crypto.randomUUID(),profile?:ProfileId):CatalogForm{
 const service=profile==='services'||profile==='salon';
 return {kind:'catalog',id,opId,name:'',itemKind:service?'service':'product',unit:service?'service':'piece',active:true,cost:'',priceMode:'manual',priceValue:''};
}
export type PriceDrafts=Partial<Record<PriceRule['kind'],string>>;
export function switchCatalogPriceMode(form:CatalogForm,mode:PriceRule['kind'],drafts:PriceDrafts){
 const next={...drafts,[form.priceMode]:form.priceValue};
 return {form:{...form,priceMode:mode,priceValue:next[mode]??''},drafts:next};
}
const moneyField=(value:number|null)=>value===null?'':formatMoney(value).replace(' ₽','');
export function prepaymentForm(rule:PrepaymentRule|undefined,kind:'client'|'catalog'):PrepaymentForm{
 return rule?{mode:rule.kind,value:rule.kind==='none'?'':moneyField(rule.kind==='fixed'?rule.amount:rule.basisPoints)}:{mode:kind==='client'?'inherit':'none',value:''};
}
export function prepaymentCaption(rule:PrepaymentRule|undefined,kind:'client'|'catalog'):string{
 if(!rule)return kind==='client'?'По товарам и услугам':'Без предоплаты';
 if(rule.kind==='none')return 'Без предоплаты';
 return rule.kind==='fixed'?formatMoney(rule.amount)+' (фикс.)':moneyField(rule.basisPoints)+' %';
}
function parsePrepayment(form:DirectoryForm):PrepaymentRule|null|undefined{
 const draft=form.prepayment;if(!draft)return undefined;
 if(draft.mode==='inherit'&&form.kind==='client')return null;
 if(draft.mode==='none')return {kind:'none'};
 try{
  if(draft.mode==='fixed')return normalizePrepaymentRule({kind:'fixed',amount:parseMoney(draft.value)});
  if(draft.mode==='percent')return normalizePrepaymentRule({kind:'percent',basisPoints:parseMarkupPercent(draft.value)});
 }catch{throw new Error('Проверьте значение предоплаты: положительная сумма или процент до 100.');}
 throw new Error('Некорректное условие предоплаты.');
}
export function formFromDirectory(entry:DirectoryEntry,opId:string=crypto.randomUUID()):DirectoryForm{
 if('phone'in entry)return {kind:'client',id:entry.id,opId,name:entry.name,phone:entry.phone??'',contact:entry.contact??'',note:entry.note??'',...(entry.prepaymentRule?{prepayment:prepaymentForm(entry.prepaymentRule,'client')}:{})};
 const rule=entry.priceRule;
 const priceValue=moneyField(rule.kind==='manual'?rule.unitPrice:rule.kind==='markup'?rule.basisPoints:rule.profit);
 return {kind:'catalog',id:entry.id,opId,name:entry.name,itemKind:entry.kind,unit:entry.unit,active:entry.active,cost:moneyField(entry.unitCost),priceMode:rule.kind,priceValue,...(entry.prepaymentRule?{prepayment:prepaymentForm(entry.prepaymentRule,'catalog')}:{})};
}
export function toClientInput(form:ClientForm,businessId:string):ClientEditInput{
 const rule=parsePrepayment(form);
 const client=createClient({businessId,id:form.id,name:form.name,phone:form.phone,contact:form.contact,note:form.note,prepaymentRule:rule});
 return {businessId:client.businessId,id:client.id,name:client.name,phone:client.phone,contact:client.contact,note:client.note,...(rule!==undefined?{prepaymentRule:client.prepaymentRule??null}:{})};
}
export function parseMarkupPercent(value:string):number{return parseMoney(value.trim().replace(/\s*%$/,''));}
function priceRule(form:CatalogForm):PriceRule{
 switch(form.priceMode){
  case 'manual':return {kind:'manual',unitPrice:form.priceValue.trim()?parseMoney(form.priceValue):null};
  case 'markup':return {kind:'markup',basisPoints:parseMarkupPercent(form.priceValue)};
  case 'fixed_profit':return {kind:'fixed_profit',profit:parseMoney(form.priceValue)};
 }
}
export function toCatalogInput(form:CatalogForm,businessId:string):CatalogEditInput{
 const rule=parsePrepayment(form);
 const entry=createCatalogItem({businessId,id:form.id,name:form.name,kind:form.itemKind,unit:form.unit,active:form.active,unitCost:form.cost.trim()?parseMoney(form.cost):null,priceRule:priceRule(form),prepaymentRule:rule});
 return {businessId:entry.businessId,id:entry.id,name:entry.name,kind:entry.kind,unit:entry.unit,active:entry.active,unitCost:entry.unitCost,priceRule:entry.priceRule,...(rule!==undefined?{prepaymentRule:entry.prepaymentRule??null}:{})};
}
export function previewCatalog(form:CatalogForm,businessId:string):CatalogItem|null{
 try{return createCatalogItem(toCatalogInput(form,businessId));}catch{return null;}
}
const folded=(text:string)=>text.toLocaleLowerCase('ru-RU');
function byName(a:DirectoryEntry,b:DirectoryEntry){return a.name.localeCompare(b.name,'ru-RU')||a.id.localeCompare(b.id);}
export function searchClients(rows:readonly Client[],query:string):Client[]{
 const term=folded(query.trim()),key=phoneSuggestionKey(query),digits=query.trim().replace(/[ +\u00a0\u202f()-]/g,'');
 return rows.filter(row=>{
  if(!term||[row.name,row.phone??'',row.contact??''].some(text=>folded(text).includes(term)))return true;
  const phone=phoneSuggestionKey(row.phone);
  return phone!==null&&(key!==null?phone===key:/^[0-9]+$/.test(digits)&&phone.includes(digits));
 }).sort(byName);
}
export function filterCatalog(rows:readonly CatalogItem[],filter:CatalogFilter,query:string):CatalogItem[]{
 const term=folded(query.trim());
 return rows.filter(row=>(filter==='all'||row.active===(filter==='active'))&&(!term||folded(row.name).includes(term))).sort(byName);
}
export function directoryFields(entry:DirectoryEntry):{label:string;value:string}[]{
 const field=(label:string,value:string|null)=>({label,value:value??'Не указано'});
 if('phone'in entry)return [field('Имя',entry.name),field('Телефон',entry.phone),field('Другой контакт',entry.contact),field('Заметка',entry.note),field('Предоплата',prepaymentCaption(entry.prepaymentRule,'client'))];
 const rule=entry.priceRule,mode=rule.kind==='markup'?PRICE_MODE_LABELS.markup+' · '+moneyField(rule.basisPoints)+' %':rule.kind==='fixed_profit'?PRICE_MODE_LABELS.fixed_profit+' · '+formatMoney(rule.profit):PRICE_MODE_LABELS.manual;
 return [field('Название',entry.name),field('Вид',CATALOG_KIND_LABELS[entry.kind]),field('Единица',UNITS[entry.unit]),field('Доступность',entry.active?'Активна':'Неактивна'),field('Себестоимость за единицу',entry.unitCost===null?'Неизвестна':formatMoney(entry.unitCost)),field('Способ расчёта',mode),field('Цена за единицу',entry.unitPrice===null?'Уточняется':formatMoney(entry.unitPrice)),field('Предоплата',prepaymentCaption(entry.prepaymentRule,'catalog'))];
}
const entryKind=(entry:DirectoryEntry)=>'phone'in entry?'client':'catalog';
export function prepareDirectoryCommand(editing:DirectoryEdit,businessId:string):DirectoryCommand{
 const {form,original}=editing;
 if(original&&(entryKind(original)!==form.kind||original.id!==form.id||original.businessId!==businessId))throw new Error('Запись относится к другому бизнесу или справочнику.');
 const expectedRevision=original?nonNegativeInteger(original.revision,'Версия'):null;
 if(expectedRevision!==null)positiveInteger(expectedRevision+1,'Версия');
 if(form.kind==='client')return {kind:form.kind,input:toClientInput(form,businessId),opId:form.opId,expectedRevision};
 return {kind:form.kind,input:toCatalogInput(form,businessId),opId:form.opId,expectedRevision};
}
export function makeDirectoryConflict(original:DirectoryEntry,current:DirectoryEntry|null,command:DirectoryCommand):DirectoryConflict{
 if(!current||entryKind(original)!==command.kind||entryKind(current)!==command.kind||current.id!==original.id||current.businessId!==original.businessId||command.input.id!==original.id||command.input.businessId!==original.businessId||command.expectedRevision!==original.revision||current.revision<=original.revision)throw new Error('Не удалось подтвердить актуальную версию записи.');
 const proposed=command.kind==='client'?createClient(command.input):createCatalogItem(command.input);
 return {original,current,proposed:{...proposed,revision:positiveInteger(original.revision+1,'Версия')}};
}
export function resolveDirectoryConflict(conflict:DirectoryConflict,choice:'current'|'proposed',opId:string=crypto.randomUUID()):DirectoryEdit{
 return {original:conflict.current,form:formFromDirectory(choice==='current'?conflict.current:conflict.proposed,opId)};
}

export type ClientOrderHistory={readonly client:Client;readonly linked:readonly {readonly order:Order;readonly summary:OrderSummary}[];readonly unverified:readonly Order[]};
/** One current workspace observation. Never match by phone/name; an old ID
 * without a saved client snapshot is explicitly not an attested association. */
export async function readClientOrderHistory(store:Pick<LocalStore,'readState'|'readLocalClient'|'listLocalOrders'>,businessId:string,clientId:string):Promise<ClientOrderHistory>{
 const before=await store.readState();
 if(before.state.workspace?.id!==businessId)throw new Error('История относится к другому бизнесу.');
 const [client,orders]=await Promise.all([store.readLocalClient(clientId),store.listLocalOrders()]);
 const after=await store.readState();
 if(after.state.workspace?.id!==businessId||after.revision!==before.revision)throw new Error('Рабочее пространство изменилось. Обновите историю.');
 if(!client||client.id!==clientId||client.businessId!==businessId)throw new Error('Карточка клиента больше недоступна.');
 if(orders.some(order=>order.businessId!==businessId))throw new Error('Заказы относятся к другому бизнесу.');
 const linked:ClientOrderHistory['linked'][number][]=[],unverified:Order[]=[];
 const matches=orders.filter(order=>order.clientId===clientId).sort((a,b)=>(b.createdAt??'').localeCompare(a.createdAt??'')||a.id.localeCompare(b.id));
 for(const order of matches){
  const source=order.clientSnapshot;
  if(!source){unverified.push(order);continue;}
  if(source.businessId!==businessId||source.clientId!==client.id||source.clientRevision>client.revision||source.clientRevision===client.revision&&source.name!==client.name)throw new Error('Связь заказа с клиентом не подтверждена. Обновите историю.');
  linked.push({order,summary:orderSummary(order)});
 }
 return {client,linked,unverified};
}
