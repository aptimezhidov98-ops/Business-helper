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
export type Workspace = { readonly cards: readonly DashboardCard[]; readonly id: string; readonly name: string; readonly profile: ProfileId; readonly modules: readonly ModuleId[]; readonly page: PageId };
export type WorkspaceState = { readonly version: 1; readonly theme: ThemeId; readonly workspace: Workspace | null };
const moduleIds = Object.keys(MODULES) as ModuleId[];
const has = <T extends object>(record: T, key: unknown): key is keyof T => typeof key === 'string' && Object.hasOwn(record, key);
const obj = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
function checkedName(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > 100) throw new Error('Введите название бизнеса (1–100 символов).');
  return value.trim();
}
function checkedId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(value)) throw new Error('Некорректный идентификатор бизнеса.');
  return value;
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
  if (!obj(w) || !exactKeys(w,['id','name','profile','modules','page','cards'])) throw new Error('Некорректные данные бизнеса.');
  if (w.id === 'demo') throw new Error('Демо нельзя сохранять как реальный бизнес.');
  const id = checkedId(w.id), name = checkedName(w.name);
  if (!has(PROFILES, w.profile)) throw new Error('Некорректный профиль бизнеса.');
  if (!Array.isArray(w.modules) || !w.modules.every(m => has(MODULES, m)) || new Set(w.modules).size !== w.modules.length) throw new Error('Некорректный список модулей.');
  const modules = [...w.modules] as ModuleId[];
  if (w.page !== 'home' && w.page !== 'settings' && (!has(MODULES,w.page) || !modules.includes(w.page))) throw new Error('Некорректный открытый раздел.');
  if (!Array.isArray(w.cards) || w.cards.length !== moduleIds.length || !w.cards.every(c => obj(c) && exactKeys(c,['module','visible','size']) && has(MODULES,c.module) && typeof c.visible === 'boolean' && (c.size === 'normal' || c.size === 'wide')) || new Set(w.cards.map(c => c.module)).size !== moduleIds.length) throw new Error('Некорректные карточки.');
  const cards = w.cards.map(c => ({ module: c.module, visible: c.visible, size: c.size })) as DashboardCard[];
  return { ...state, workspace: { id, name, profile: w.profile, cards, modules, page: w.page as PageId } };
}
