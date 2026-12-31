import {normalizeBonusRuleVersions,type BonusRuleVersion} from './loyalty-bonus.ts';
import {normalizeDiscountRuleVersions,type DiscountRuleVersion} from './loyalty-discount.ts';
import {normalizeLocationVersions,type StockLocationVersion} from './stock-locations.ts';
import {scopedAlertPreferences,type AlertPreferences} from './alert-preferences.ts';
import {normalizeStockMinimums,type StockMinimum} from './stock-minimum.ts';
import {normalizeDocumentTemplateProfile,type DocumentTemplateProfile} from './document-template.ts';
export const THEMES = {
  desk: 'Рабочий стол', calendar: 'Ежедневник', finance: 'Финансовый радар', modules: 'Модульная мастерская',
} as const;
export type ThemeId = keyof typeof THEMES;
export const MODULES = {
  orders: 'Заказы', clients: 'Клиенты', catalog: 'Товары и услуги', calculator: 'Себестоимость',
  stock: 'Склад', finance: 'Финансы', calendar: 'Календарь', documents: 'Документы',
} as const;
export type ModuleId = keyof typeof MODULES;
export type PageId = ModuleId | 'home' | 'settings';
type Profile = { name: string; tag: string; primary: readonly ModuleId[]; description: string };
export const PROFILES = {
  services: { name: 'Услуги', tag: 'Сфера услуг', primary: ['calendar','orders','clients'], description: 'Записи, клиенты и сроки' },
  confectionery: { name: 'Кондитеры', tag: 'Кондитерская', primary: ['orders','calculator','calendar'], description: 'Заказы и себестоимость' },
  repair: { name: 'Ремонт', tag: 'Ремонт и отделка', primary: ['orders','documents','finance'], description: 'Сметы, объекты и расходы' },
  retail: { name: 'Магазины', tag: 'Розничная торговля', primary: ['orders','stock','catalog'], description: 'Продажи и товарные остатки' },
  salon: { name: 'Салоны', tag: 'Салон и мастера', primary: ['calendar','clients','orders'], description: 'Запись и расписание' },
  universal: { name: 'Универсальный', tag: 'Универсальный бизнес', primary: ['orders','calendar','finance'], description: 'Ваш бизнес в одном месте' },
} as const satisfies Record<string, Profile>;
export type ProfileId = keyof typeof PROFILES;
export type CardSize = 'normal' | 'wide';
export type DashboardCard = { readonly module: ModuleId; readonly visible: boolean; readonly size: CardSize };
export type OrderStage={readonly id:string;readonly name:string};
export type OrderBoardGrouping='stage'|'status';
export type OrderWorkflow={readonly stages:readonly OrderStage[];readonly autoAssignFirst:boolean;readonly boardGrouping?:OrderBoardGrouping};
export type Workspace = { readonly cards: readonly DashboardCard[]; readonly id: string; readonly name: string; readonly profile: ProfileId; readonly orderWorkflow?:OrderWorkflow; readonly documentTemplates?:DocumentTemplateProfile; readonly pinnedCatalogIds?:readonly string[]; readonly stockMinimums?:readonly StockMinimum[]; readonly alertPreferences?:AlertPreferences; readonly stockLocations?:readonly StockLocationVersion[];readonly discountRules?:readonly DiscountRuleVersion[];readonly bonusRules?:readonly BonusRuleVersion[]; readonly modules: readonly ModuleId[]; readonly page: PageId };
export type WorkspaceState = { readonly version: 1; readonly theme: ThemeId; readonly workspace: Workspace | null };
const moduleIds = Object.keys(MODULES) as ModuleId[];
const has = <T extends object>(record: T, key: unknown): key is keyof T => typeof key === 'string' && Object.hasOwn(record, key);
const obj = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
function checkedAlertPreferences(value:unknown,businessId:string):AlertPreferences{const p=scopedAlertPreferences(value,businessId);if(!p.read.length&&!p.muted.length)throw Error('Пустые настройки уведомлений должны отсутствовать.');return p;}
function checkedName(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > 100) throw new Error('Введите название бизнеса (1–100 символов).');
  return value.trim();
}
function checkedId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(value)) throw new Error('Некорректный идентификатор бизнеса.');
  return value;
}
export const CATALOG_PIN_LIMIT=5;
export type CatalogPinCommand={readonly businessId:string;readonly expectedRevision:number;readonly expectedPinnedIds:readonly string[];readonly catalogId:string;readonly pinned:boolean};
function normalizeCatalogPins(value:unknown):string[]{
 if(!Array.isArray(value)||value.length>CATALOG_PIN_LIMIT||Object.keys(value).length!==value.length||[...value].some(id=>typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(id))||new Set(value).size!==value.length)throw new Error('Закрепления каталога: допускается до 5 разных позиций.');
 return [...value];
}
export function catalogPins(w:Pick<Workspace,'pinnedCatalogIds'>):readonly string[]{return w.pinnedCatalogIds??[];}
// Missing is the legacy format, not a request to discard a newer preference.
// Explicit [] means the seller removed all pins, and restores as such.
export function retainCatalogPins(current:WorkspaceState,proposed:WorkspaceState):WorkspaceState{
 const a=current.workspace,b=proposed.workspace;
 return a&&b&&a.id===b.id&&a.pinnedCatalogIds!==undefined&&b.pinnedCatalogIds===undefined?{...proposed,workspace:{...b,pinnedCatalogIds:a.pinnedCatalogIds}}:proposed;
}
export function setCatalogPin(state:WorkspaceState,command:CatalogPinCommand):WorkspaceState{
 const w=requireWorkspace(state);
 if(!obj(command)||!exactKeys(command,['businessId','expectedRevision','expectedPinnedIds','catalogId','pinned'])||command.businessId!==w.id||!Number.isSafeInteger(command.expectedRevision)||command.expectedRevision<0||typeof command.catalogId!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(command.catalogId)||typeof command.pinned!=='boolean')throw new Error('Некорректное закрепление каталога.');
 const expected=normalizeCatalogPins(command.expectedPinnedIds),current=catalogPins(w);
 if(current.length!==expected.length||current.some((id,i)=>id!==expected[i]))throw new Error('Закрепления изменились. Обновите список.');
 if(current.includes(command.catalogId)===command.pinned)return state;
 const pinnedCatalogIds=normalizeCatalogPins(command.pinned?[...current,command.catalogId]:current.filter(id=>id!==command.catalogId));
 return {...state,workspace:{...w,pinnedCatalogIds}};
}
const stagePresets:Record<ProfileId,readonly (readonly [string,string])[]>={
 services:[['new','Новая заявка'],['agreement','Согласование'],['scheduled','Запланировано'],['service','Оказание услуги']],
 confectionery:[['new','Новый заказ'],['agreement','Согласование'],['production','Изготовление'],['ready','Готов к выдаче']],
 repair:[['new','Новая заявка'],['estimate','Смета и согласование'],['work','Работы'],['acceptance','К приёмке']],
 retail:[['new','Новый заказ'],['packing','Комплектация'],['ready','Готов к выдаче']],
 salon:[['new','Новая запись'],['agreement','Подтверждение записи'],['service','Оказание услуги']],
 universal:[['new','Новый заказ'],['agreement','Согласование'],['work','В работе'],['ready','Готов к выдаче']],
};
export function normalizeOrderStage(value:unknown):OrderStage{
 if(!obj(value)||!exactKeys(value,['id','name'])||typeof value.id!=='string'||!/^([a-zA-Z0-9_-]{1,128})$/.test(value.id)||typeof value.name!=='string'||!value.name.trim()||value.name.trim().length>80||/[\r\n]/.test(value.name))throw new Error('Некорректный идентификатор или название этапа.');
 return {id:value.id,name:value.name.trim()};
}
function normalizeWorkflow(value:unknown):OrderWorkflow{
 if(!obj(value)||!exactKeys(value,['stages','autoAssignFirst',...(Object.hasOwn(value,'boardGrouping')?['boardGrouping']:[])])||Object.hasOwn(value,'boardGrouping')&&value.boardGrouping!=='stage'&&value.boardGrouping!=='status'||typeof value.autoAssignFirst!=='boolean'||!Array.isArray(value.stages)||value.stages.length===0||Object.keys(value.stages).length!==value.stages.length)throw new Error('Некорректная настройка этапов.');
 const stages=value.stages.map(normalizeOrderStage);
 if(new Set(stages.map(x=>x.id)).size!==stages.length||new Set(stages.map(x=>x.name.toLocaleLowerCase('ru-RU'))).size!==stages.length)throw new Error('Идентификаторы и названия этапов должны быть уникальны.');
 return {stages,autoAssignFirst:value.autoAssignFirst,...(value.boardGrouping==='stage'||value.boardGrouping==='status'?{boardGrouping:value.boardGrouping}:{})};
}
export function orderWorkflow(workspace:Pick<Workspace,'profile'|'orderWorkflow'>):OrderWorkflow{
 return workspace.orderWorkflow??{stages:stagePresets[workspace.profile].map(([id,name])=>({id:workspace.profile+'-'+id,name})),autoAssignFirst:true};
}
export function initialOrderStage(workflow:OrderWorkflow):OrderStage|null{
 return workflow.autoAssignFirst?{...workflow.stages[0]}:null;
}
export function sameOrderStage(a:OrderStage|null|undefined,b:OrderStage|null|undefined):boolean{
 return a&&b?a.id===b.id&&a.name===b.name:!a&&!b;
}
export function setOrderWorkflow(state:WorkspaceState,proposed:OrderWorkflow,expected?:OrderWorkflow):WorkspaceState{
 const w=requireWorkspace(state),current=orderWorkflow(w);
 if(expected!==undefined&&JSON.stringify(current)!==JSON.stringify(expected))throw new Error('Настройки этапов изменились. Закройте настройку и откройте заново.');
 const next=normalizeWorkflow(proposed),ids=new Set(next.stages.map(stage=>stage.id));
 if(current.stages.some(stage=>!ids.has(stage.id)))throw new Error('Нельзя удалить существующий этап. Можно переименовать его или изменить порядок.');
 return {...state,workspace:{...w,orderWorkflow:next}};
}
function defaultCards(profile: ProfileId): DashboardCard[] {
  return [...new Set([...PROFILES[profile].primary, ...moduleIds])].map(module => ({ module, visible: true, size: 'normal' }));
}
function requireWorkspace(state: WorkspaceState): Workspace {
  if (state.workspace === null) throw new Error('Сначала создайте бизнес.');
  return state.workspace;
}
export function initialState(): WorkspaceState { return { version: 1, theme: 'desk', workspace: null }; }
export function createWorkspace(state: WorkspaceState, id: string, name: string, profile: ProfileId): WorkspaceState {
  if (state.workspace) throw new Error('Локальный режим поддерживает один бизнес.');
  if (!has(PROFILES, profile)) throw new Error('Выберите профиль бизнеса.');
  if (id === 'demo') throw new Error('Зарезервированный идентификатор.');
  return { ...state, workspace: { id: checkedId(id), name: checkedName(name), profile, cards: defaultCards(profile), modules: [...moduleIds], page: 'home' } };
}
export function createDemoState(theme: ThemeId = 'desk'): WorkspaceState {
  return { version: 1, theme, workspace: { id: 'demo', name: 'Демо-бизнес', profile: 'confectionery', cards: defaultCards('confectionery'), modules: [...moduleIds], page: 'home' } };
}
export function setTheme(state: WorkspaceState, theme: ThemeId): WorkspaceState {
  if (!has(THEMES, theme)) throw new Error('Некорректное оформление.');
  return { ...state, theme };
}
export function setProfile(state: WorkspaceState, profile: ProfileId): WorkspaceState {
  if (!has(PROFILES, profile)) throw new Error('Выберите профиль бизнеса.');
  const w = requireWorkspace(state);
  const isDefaultOrder=defaultCards(w.profile).every((card,i)=>w.cards[i]?.module===card.module);
  const cards=isDefaultOrder?defaultCards(profile).map(card=>w.cards.find(old=>old.module===card.module)??card):w.cards;
  return { ...state, workspace: { ...w, profile, cards } };
}
export function navItems(state: WorkspaceState): PageId[] {
  if (!state.workspace) return ['home','settings'];
  const w = state.workspace;
  const primary: readonly ModuleId[] = PROFILES[w.profile].primary;
  return ['home', ...[...new Set([...primary, ...moduleIds])].filter(m => w.modules.includes(m)), 'settings'];
}
export function selectPage(state: WorkspaceState, page: PageId): WorkspaceState {
  const w = requireWorkspace(state);
  if (!navItems(state).includes(page)) throw new Error('Этот раздел недоступен.');
  return { ...state, workspace: { ...w, page } };
}
export function setModuleEnabled(state: WorkspaceState, module: ModuleId, enabled: boolean): WorkspaceState {
  const w = requireWorkspace(state);
  if (!has(MODULES, module) || typeof enabled !== 'boolean') throw new Error('Некорректный модуль.');
  const modules = enabled ? [...new Set([...w.modules,module])] : w.modules.filter(m => m !== module);
  return { ...state, workspace: { ...w, modules, page: !enabled && w.page === module ? 'home' : w.page } };
}
export function getCards(state: WorkspaceState): DashboardCard[] {
  const w = requireWorkspace(state);
  return w.cards.map(card => ({ ...card, visible: card.visible && w.modules.includes(card.module) }));
}
export function setCard(state: WorkspaceState, module: ModuleId, settings: { visible?: boolean; size?: CardSize }): WorkspaceState {
  const w = requireWorkspace(state);
  if (!has(MODULES, module) || (settings.visible !== undefined && typeof settings.visible !== 'boolean') || (settings.size !== undefined && !['normal','wide'].includes(settings.size))) throw new Error('Некорректная настройка карточки.');
  return { ...state, workspace: { ...w, cards: w.cards.map(card => card.module === module ? { ...card, visible: settings.visible ?? card.visible, size: settings.size ?? card.size } : card) } };
}
export function moveCard(state: WorkspaceState, module: ModuleId, index: number): WorkspaceState {
  const w = requireWorkspace(state);
  if (!has(MODULES,module) || !Number.isInteger(index) || index < 0 || index >= w.cards.length) throw new Error('Некорректная позиция карточки.');
  const cards = w.cards.filter(card => card.module !== module);
  const card = w.cards.find(card => card.module === module);
  if (!card) throw new Error('Карточка недоступна.');
  cards.splice(index, 0, card);
  return { ...state, workspace: { ...w, cards } };
}
export function resetCards(state: WorkspaceState): WorkspaceState {
  const w = requireWorkspace(state);
  return { ...state, workspace: { ...w, cards: defaultCards(w.profile) } };
}
export function validateSnapshot(input: unknown): WorkspaceState {
  if (!obj(input) || input.version !== 1 || !exactKeys(input,['version','theme','workspace'])) throw new Error('Не поддерживается версия локальных данных.');
  if (!has(THEMES, input.theme)) throw new Error('Некорректное оформление в архиве.');
  const state: WorkspaceState = { version: 1, theme: input.theme, workspace: null };
  if (input.workspace === null) return state;
  const w = input.workspace;
  if (!obj(w) || !exactKeys(w,['id','name','profile','modules','page','cards',...(Object.hasOwn(w,'orderWorkflow')?['orderWorkflow']:[]),...(Object.hasOwn(w,'documentTemplates')?['documentTemplates']:[]),...(Object.hasOwn(w,'pinnedCatalogIds')?['pinnedCatalogIds']:[]),...(Object.hasOwn(w,'stockMinimums')?['stockMinimums']:[]),...(Object.hasOwn(w,'alertPreferences')?['alertPreferences']:[]),...(Object.hasOwn(w,'stockLocations')?['stockLocations']:[]),...(Object.hasOwn(w,'discountRules')?['discountRules']:[]),...(Object.hasOwn(w,'bonusRules')?['bonusRules']:[])])) throw new Error('Некорректные данные бизнеса.');
  if (w.id === 'demo') throw new Error('Демо нельзя сохранять как реальный бизнес.');
  const id = checkedId(w.id), name = checkedName(w.name);
  if (!has(PROFILES, w.profile)) throw new Error('Некорректный профиль бизнеса.');
  if (!Array.isArray(w.modules) || !w.modules.every(m => has(MODULES, m)) || new Set(w.modules).size !== w.modules.length) throw new Error('Некорректный список модулей.');
  const modules = [...w.modules] as ModuleId[];
  if (w.page !== 'home' && w.page !== 'settings' && (!has(MODULES,w.page) || !modules.includes(w.page))) throw new Error('Некорректный открытый раздел.');
  if (!Array.isArray(w.cards) || w.cards.length !== moduleIds.length || !w.cards.every(c => obj(c) && exactKeys(c,['module','visible','size']) && has(MODULES,c.module) && typeof c.visible === 'boolean' && (c.size === 'normal' || c.size === 'wide')) || new Set(w.cards.map(c => c.module)).size !== moduleIds.length) throw new Error('Некорректные карточки.');
  const cards = w.cards.map(c => ({ module: c.module, visible: c.visible, size: c.size })) as DashboardCard[];
  return { ...state, workspace: { id, name, profile: w.profile, cards, modules, page: w.page as PageId,...(Object.hasOwn(w,'orderWorkflow')?{orderWorkflow:normalizeWorkflow(w.orderWorkflow)}:{}),...(Object.hasOwn(w,'documentTemplates')?{documentTemplates:normalizeDocumentTemplateProfile(w.documentTemplates,id)}:{}),...(Object.hasOwn(w,'pinnedCatalogIds')?{pinnedCatalogIds:normalizeCatalogPins(w.pinnedCatalogIds)}:{}),...(Object.hasOwn(w,'stockMinimums')?{stockMinimums:normalizeStockMinimums(w.stockMinimums)}:{}),...(Object.hasOwn(w,'alertPreferences')?{alertPreferences:checkedAlertPreferences(w.alertPreferences,id)}:{}),...(Object.hasOwn(w,'stockLocations')?{stockLocations:normalizeLocationVersions(w.stockLocations,id)}:{}),...(Object.hasOwn(w,'discountRules')?{discountRules:checkedDiscountRules(w.discountRules,id)}:{}),...(Object.hasOwn(w,'bonusRules')?{bonusRules:checkedBonusRules(w.bonusRules,id)}:{}) } };
}

/** Alert markers are changed only by the scoped notification transaction or a full restore. */
export function preserveAlertPreferences(current:WorkspaceState,proposed:WorkspaceState):WorkspaceState{const old=current.workspace,next=proposed.workspace;if(!next)return proposed;const saved=old?.id===next.id?old.alertPreferences:undefined;if(next.alertPreferences!==undefined&&JSON.stringify(saved)!==JSON.stringify(next.alertPreferences))throw Error('Настройки уведомлений меняются в списке уведомлений или полной резервной копией.');return saved!==undefined&&next.alertPreferences===undefined?{...proposed,workspace:{...next,alertPreferences:saved}}:proposed;}
export function withoutAlertPreferences(state:WorkspaceState):WorkspaceState{if(!state.workspace?.alertPreferences)return state;const {alertPreferences:_,...workspace}=state.workspace;return {...state,workspace};}

export function preserveStockLocations(current:WorkspaceState,proposed:WorkspaceState):WorkspaceState{const old=current.workspace,next=proposed.workspace;if(!next)return proposed;const saved=old?.id===next.id?old.stockLocations:undefined;if(next.stockLocations!==undefined&&JSON.stringify(saved)!==JSON.stringify(next.stockLocations))throw Error('Места хранения изменяются на складе или полной резервной копией.');return saved!==undefined&&next.stockLocations===undefined?{...proposed,workspace:{...next,stockLocations:saved}}:proposed;}
export function withoutStockLocations(state:WorkspaceState):WorkspaceState{if(!state.workspace?.stockLocations)return state;const {stockLocations:_,...workspace}=state.workspace;return {...state,workspace};}

function checkedDiscountRules(raw:unknown,id:string){const versions=normalizeDiscountRuleVersions(raw,id);if(!versions.length)throw Error('Пустая история скидок не записывается.');return versions;}
export function preserveDiscountRules(current:WorkspaceState,proposed:WorkspaceState):WorkspaceState{const old=current.workspace,next=proposed.workspace;if(!next)return proposed;const saved=old?.id===next.id?old.discountRules:undefined;if(next.discountRules!==undefined&&JSON.stringify(saved)!==JSON.stringify(next.discountRules))throw Error('Правила скидок изменяются в справочнике скидок или полной резервной копией.');return saved!==undefined&&next.discountRules===undefined?{...proposed,workspace:{...next,discountRules:saved}}:proposed;}
export function withoutDiscountRules(state:WorkspaceState):WorkspaceState{if(!state.workspace?.discountRules)return state;const {discountRules:_,...workspace}=state.workspace;return {...state,workspace};}

function checkedBonusRules(raw:unknown,id:string){const versions=normalizeBonusRuleVersions(raw,id);if(!versions.length)throw Error('Пустая история бонусов не записывается.');return versions;}
export function preserveBonusRules(current:WorkspaceState,proposed:WorkspaceState):WorkspaceState{const old=current.workspace,next=proposed.workspace;if(!next)return proposed;const saved=old?.id===next.id?old.bonusRules:undefined;if(next.bonusRules!==undefined&&JSON.stringify(saved)!==JSON.stringify(next.bonusRules))throw Error('Бонусные правила изменяются в справочнике или полной резервной копией.');return saved!==undefined&&next.bonusRules===undefined?{...proposed,workspace:{...next,bonusRules:saved}}:proposed;}
export function withoutBonusRules(state:WorkspaceState):WorkspaceState{if(!state.workspace?.bonusRules)return state;const {bonusRules:_,...workspace}=state.workspace;return {...state,workspace};}
