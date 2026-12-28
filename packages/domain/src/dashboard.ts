import { getCards, type CardSize, type ModuleId, type WorkspaceState } from './workspace.ts';

const summaries = {
  orders: { title: 'Ближайшие заказы', detail: 'Сроки, просроченные и ожидающие решения заказы.' },
  clients: { title: 'Работа с клиентами', detail: 'Новые обращения и история повторных заказов.' },
  catalog: { title: 'Популярные позиции', detail: 'Какие товары или услуги востребованы.' },
  calculator: { title: 'Затраты на заказ', detail: 'Оценка себестоимости и расхода материалов.' },
  stock: { title: 'Что нужно докупить', detail: 'Материалы и товары, запасы которых заканчиваются.' },
  finance: { title: 'Поступления и расходы', detail: 'Движение денег за выбранный период.' },
  calendar: { title: 'План на сегодня', detail: 'Записи, сроки и ближайшие дела.' },
  documents: { title: 'Документы к подготовке', detail: 'Счета, сметы и документы по заказам.' },
} as const satisfies Record<ModuleId, {title:string; detail:string}>;

export function dashboardTitle(module: ModuleId): string { return summaries[module].title; }
export type DashboardWidget = {
  readonly module: ModuleId;
  readonly title: string;
  readonly detail: string;
  readonly size: CardSize;
  readonly featured: boolean;
  readonly status: 'Ожидает подключения';
  readonly value: null;
};
export function dashboardOverview(state: WorkspaceState): {readonly widgets: readonly DashboardWidget[]} {
  if (!state.workspace) return { widgets: [] };
  const focus = state.theme === 'calendar' ? 'calendar' : state.theme === 'finance' ? 'finance' : null;
  // A1 has no real business records yet. Never equate missing data with zero.
  return {
    widgets: getCards(state).filter(card => card.visible).map(card => ({
      module: card.module, ...summaries[card.module], size: card.size,
      featured: card.module === focus, status: 'Ожидает подключения', value: null,
    })),
  };
}
