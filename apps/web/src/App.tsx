import {AlertsPanel} from './AlertsPanel.tsx';
import {documentTemplate,type DocumentTemplate,type DocumentTemplateDraft} from '../../../packages/domain/src/document-template.ts';
import {DocumentTemplateSettings} from './DocumentTemplateSettings.tsx';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  createDemoState, createWorkspace, initialState, MODULES, moveCard, navItems, PROFILES, resetCards,
  selectPage, setCard, setModuleEnabled, setProfile, setTheme, THEMES, orderWorkflow,setOrderWorkflow,
  type CardSize, type ModuleId, type PageId, type ProfileId, type ThemeId, type WorkspaceState,
} from '../../../packages/domain/src/workspace.ts';
import { OrdersPanel, ORDER_CHANNEL } from './OrdersPanel.tsx';
import { DirectoryPanel } from './DirectoryPanel.tsx';
import { StockPanel } from './StockPanel.tsx';
import { FinancePanel } from './FinancePanel.tsx';
import { CalendarPanel } from './CalendarPanel.tsx';
import { EstimatePanel } from './EstimatePanel.tsx';
import { CalculatorPanel } from './CalculatorPanel.tsx';
import type { DirectoryEntry } from './directory-view.ts';
import { orderDeadlines,localOrderDate } from './order-view.ts';
import { formatMoney } from '../../../packages/domain/src/money.ts';
import { businessSummary,type Order } from '../../../packages/domain/src/orders.ts';
import { dashboardOverview, dashboardTitle } from '../../../packages/domain/src/dashboard.ts';
import { openLocalStore, DraftConflictError, type BackupPreview, type LocalBackup, type LocalStore, type StateRecord, type SetupDraft } from './local-store.ts';
import { FULL_BACKUP_MAX_BYTES } from './local-backup.ts';

const pageName = (page: PageId) => page === 'home' ? 'Главная' : page === 'settings' ? 'Настройки' : MODULES[page];
const message = (error: unknown) => error instanceof Error ? error.message : 'Не удалось сохранить данные.';
const themes = Object.entries(THEMES) as [ThemeId, string][];
const profiles = Object.entries(PROFILES) as [ProfileId, (typeof PROFILES)[ProfileId]][];
const modules = Object.entries(MODULES) as [ModuleId, string][];
const icons: Record<PageId, string> = { home:'⌂',orders:'▤',clients:'♙',catalog:'▦',calculator:'≈',stock:'▣',finance:'₽',calendar:'▧',documents:'▱',settings:'⚙' };
const descriptions: Record<ModuleId, string> = {
  orders:'Заказы и сроки выполнения', clients:'Карточки и история клиентов', catalog:'Товары, услуги и цены',
  calculator:'Материалы и расчёт себестоимости', stock:'Остатки и закупки', finance:'Доходы, расходы и оплаты',
  calendar:'Записи и сроки', documents:'Сметы, счета и отчёты',
};

export function App() {
  const repository = useRef<LocalStore | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const busyRef = useRef(false);
  const [record, setRecord] = useState<StateRecord>({ revision: 0, state: initialState() });
  const [demo, setDemo] = useState<WorkspaceState | null>(null);
  const [demoDirectory,setDemoDirectory]=useState<DirectoryEntry[]>([]);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);
  const [name, setName] = useState('');
  const [profile, setNewProfile] = useState<ProfileId>('universal');
  const [allNav, setAllNav] = useState(false);
  const [windowPage,setWindowPage]=useState<PageId|null>(null);
  const [backup, setBackup] = useState<BackupPreview | null>(null);
  const [restoreViewEpoch,setRestoreViewEpoch]=useState(0);
  const [retry, setRetry] = useState(0);
  const [actualOrders,setActualOrders]=useState<Order[]|null>(null);
  const orderRefreshSeq=useRef(0);
  const orderInteraction=useRef({dirty:false,busy:false});
  const [draftStatus,setDraftStatus] = useState('');
  const draftSequence = useRef(0);
  const draftPending = useRef(false);
  const pendingDraft = useRef<Partial<SetupDraft>>({});
  const pendingRefresh=useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const view = demo ?? record.state;
  const w = view.workspace;
  const page = demo ? (w?.page??'home') : (windowPage??w?.page??'home');

  async function refreshFromStore() {
    const store=repository.current;
    if(!store)return;
    if(busyRef.current){pendingRefresh.current=true;return;}
    pendingRefresh.current=false;
    try {
      const next=await store.readState();
      if(repository.current===store) setRecord(prev=>prev.revision<=next.revision?next:prev);
    } catch(e) {if(repository.current===store)setErr(message(e));}
  }
  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const store = await openLocalStore();
        if (cancelled) { store.close(); return; }
        repository.current = store;
        if ('BroadcastChannel' in window) {
          const bc = new BroadcastChannel('business-helper-local');
          channel.current = bc;
          bc.onmessage = () => { if(!cancelled) void refreshFromStore(); };
        }
        const current = await store.readState();
        const draft = current.state.workspace ? null : await store.readSetupDraft();
        if (cancelled) return;
        setRecord(prev=>prev.revision<=current.revision?current:prev);
        setWindowPage(prev=>prev??current.state.workspace?.page??'home');
        if(draft){setName(draft.name);setNewProfile(draft.profile);setDraftStatus('Черновик сохранён на устройстве');}
        setReady(true); setErr('');
      } catch (e) { if (!cancelled) setErr(message(e)); }
    }
    void init();
    const refresh=()=>void refreshFromStore();
    window.addEventListener('focus',refresh);
    return () => { window.removeEventListener('focus',refresh);cancelled = true; channel.current?.close(); channel.current = null; repository.current?.close(); repository.current = null; };
  }, [retry]);
  useEffect(() => { document.documentElement.dataset.theme = view.theme; }, [view.theme]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (busyRef.current || draftPending.current) { event.preventDefault(); event.returnValue=''; }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [record.state.workspace, name]);

  async function commit(change: (s: WorkspaceState) => WorkspaceState, draftCreation?:{id:string;expected:SetupDraft},templateSave?:{expected:DocumentTemplate;draft:DocumentTemplateDraft}) {
    if (busyRef.current) return false;
    setErr(''); setSaved(false);
    if (demo) {
      if(templateSave)return false;
      try { setDemo(change(demo)); return true; } catch (e) { setErr(message(e)); return false; }
    }
    const store = repository.current;
    if (!store) { setErr('Хранилище недоступно. Повторите открытие.'); return false; }
    busyRef.current = true; setBusy(true);
    try {
      const next = draftCreation?await store.createFromDraft(draftCreation.id,draftCreation.expected):templateSave?await store.saveLocalDocumentTemplate(templateSave.expected,templateSave.draft):await store.updateState(change);
      setRecord(prev=>prev.revision<=next.revision?next:prev); setSaved(true); channel.current?.postMessage({ revision: next.revision });
      return true;
    } catch (e) {
      if(e instanceof DraftConflictError){
        draftSequence.current++;draftPending.current=false;pendingDraft.current={};
        setName(e.current.name);setNewProfile(e.current.profile);setDraftStatus('Черновик обновлён из другого окна');
      }
      setErr(message(e)); return false;
    }
    finally { busyRef.current = false; setBusy(false); if(pendingRefresh.current)void refreshFromStore(); }
  }
  function saveDraft(patch:Partial<SetupDraft>) {
    const store=repository.current;
    if(!store||busyRef.current)return;
    const sequence=++draftSequence.current;
    draftPending.current=true;pendingDraft.current={...pendingDraft.current,...patch};setDraftStatus('Сохраняем черновик…');
    void store.saveSetupDraft({...pendingDraft.current}).then(()=>{
      if(sequence===draftSequence.current){draftPending.current=false;pendingDraft.current={};setDraftStatus('Черновик сохранён на устройстве');}
    }).catch(e=>{
      if(sequence===draftSequence.current){setDraftStatus('Черновик не сохранён');setErr(message(e));}
    });
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) { setErr('Введите название бизнеса.'); nameInput.current?.focus(); return; }
    const id = crypto.randomUUID();
    if(await commit(s => createWorkspace(s, id, name, profile),{id,expected:{name,profile}})) {draftSequence.current++;draftPending.current=false;pendingDraft.current={};setDraftStatus('');}
  }
  async function refreshOrders(){
    if(demo||!record.state.workspace||!repository.current){setActualOrders(null);return;}
    const store=repository.current,seq=++orderRefreshSeq.current;
    try{const rows=await store.listLocalOrders();if(seq===orderRefreshSeq.current&&repository.current===store)setActualOrders(rows);}
    catch{if(seq===orderRefreshSeq.current)setActualOrders(null);}
  }
  useEffect(()=>{
    if(!ready)return;
    if(page==='finance'||page==='calendar'||page==='calculator'||page==='documents'){setActualOrders(null);return;}
    void refreshOrders();
    if(demo)return;
    const bc='BroadcastChannel'in window?new BroadcastChannel(ORDER_CHANNEL):null;
    if(bc)bc.onmessage=e=>{if(e.data?.businessId===record.state.workspace?.id)void refreshOrders();};
    const focus=()=>void refreshOrders();window.addEventListener('focus',focus);
    return()=>{bc?.close();orderRefreshSeq.current++;window.removeEventListener('focus',focus);};
  },[ready,record.state.workspace?.id,demo,page]);
  function canLeaveOrders(){
    if(page!=='orders'&&page!=='clients'&&page!=='catalog'&&page!=='stock'&&page!=='calculator'&&page!=='documents'&&page!=='finance')return true;
    if(orderInteraction.current.busy){setErr(page==='orders'?'Дождитесь сохранения заказа.':page==='stock'?'Сначала завершите или проверьте складское движение.':page==='calculator'?'Сначала завершите или проверьте сохранение расчёта.':page==='documents'?'Сначала завершите или проверьте сохранение сметы.':page==='finance'?'Сначала завершите или проверьте сохранение финансового движения.':'Сначала завершите или проверьте сохранение записи.');return false;}
    return !orderInteraction.current.dirty||window.confirm(page==='orders'?'В заказах есть несохранённые данные. Уйти без сохранения?':page==='stock'?'На складе есть несохранённые данные. Уйти без сохранения?':page==='calculator'?'Есть несохранённый расчёт. Уйти без сохранения?':page==='documents'?'Есть несохранённая смета. Уйти без сохранения?':page==='finance'?'Есть несохранённое финансовое движение. Уйти без сохранения?':'В справочнике есть несохранённые данные. Уйти без сохранения?');
  }
  function navigate(target: PageId) {
    if(target!==page&&!canLeaveOrders())return;
    setAllNav(false);
    if(target===page&&page==='finance')return;
    void commit(s => selectPage(s, target)).then(ok=>{
      if(!ok||demo)return;
      if(target!==page&&(page==='orders'||page==='clients'||page==='catalog'||page==='stock'||page==='calculator'||page==='documents'||page==='finance')&&orderInteraction.current.busy){setErr('Сначала завершите сохранение записи.');return;}
      setWindowPage(target);
    });
  }
  function saveDemoDirectory(entry:DirectoryEntry){
    if(!demo||entry.businessId!==demo.workspace?.id)throw new Error('Запись не относится к демо-бизнесу.');
    setDemoDirectory(current=>{
      const same=(row:DirectoryEntry)=>row.id===entry.id&&('phone'in row)===('phone'in entry);
      return current.some(same)?current.map(row=>same(row)?entry:row):[...current,entry];
    });
  }
  function enterDemo() {
    setErr(''); setAllNav(false); setDemoDirectory([]); setDemo(createDemoState(record.state.theme));
  }
  function leaveDemo() {
    if(!canLeaveOrders())return;
    setErr(''); setDemoDirectory([]); setDemo(null); setAllNav(false);
  }
  function downloadArchive(value:LocalBackup,filename:string) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value)], { type:'application/json' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = filename; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function download(previous=false) {
    if(busyRef.current||demo)return;
    try {
      const store=repository.current;
      if(!store)throw new Error('Хранилище недоступно.');
      const value=previous?await store.readRestoreReserve():await store.exportBackup('full');
      if(!value)throw new Error('Предыдущей локальной копии пока нет.');
      if(repository.current!==store)return;
      downloadArchive(value,previous?'business-helper-before-restore.json':value.formatVersion===11?'business-helper-full-backup-v11.json':value.formatVersion===10?'business-helper-full-backup-v10.json':value.formatVersion===9?'business-helper-full-backup-v9.json':value.formatVersion===8?'business-helper-full-backup-v8.json':value.formatVersion===7?'business-helper-full-backup-v7.json':value.formatVersion===6?'business-helper-full-backup-v6.json':value.formatVersion===5?'business-helper-full-backup-v5.json':value.formatVersion===4?'business-helper-full-backup-v4.json':value.formatVersion===2?'business-helper-full-backup-v2.json':'business-helper-full-backup.json');
      setErr('');
    } catch (e) { setErr(message(e)); }
  }
  async function preview(file: File | undefined) {
    const store=repository.current;
    if (!file||!store||busyRef.current||demo) return;
    busyRef.current=true;setBusy(true);setErr('');
    try {
      if (file.size > FULL_BACKUP_MAX_BYTES) throw new Error('Этот файл копии слишком большой.');
      const value=await store.previewBackup(JSON.parse(await file.text()));
      if(repository.current!==store)return;
      setBackup(value);
      dialog.current?.showModal();
    } catch (e) { setErr(message(e)); }
    finally { busyRef.current=false;setBusy(false);if(pendingRefresh.current)void refreshFromStore();if (importInput.current) importInput.current.value = ''; }
  }
  async function restore() {
    if (!backup || busyRef.current || !repository.current || demo) return;
    const store=repository.current;
    busyRef.current = true; setBusy(true); setErr(''); setSaved(false);
    try {
      const next = await store.restoreBackup(backup.value, backup);
      if(repository.current!==store)return;
      setRecord(prev=>prev.revision<=next.revision?next:prev); setSaved(true);
      if(backup.value.formatVersion!==1){
        draftSequence.current++;draftPending.current=false;pendingDraft.current={};setDraftStatus('');setErr('');
        setRestoreViewEpoch(value=>value+1);setWindowPage(next.state.workspace?.page??'home');
        if(!next.state.workspace){setName(backup.value.draft?.name??'');setNewProfile(backup.value.draft?.profile??'universal');setDraftStatus(backup.value.draft?'Черновик восстановлен':'');}
        void refreshOrders();
      }
      channel.current?.postMessage({ revision: next.revision });
      dialog.current?.close(); setBackup(null);
    } catch (e) { setErr(message(e)); }
    finally { busyRef.current = false; setBusy(false); if(pendingRefresh.current)void refreshFromStore(); }
  }
  async function recheckBackup() {
    const store=repository.current;
    if(!backup||busyRef.current||!store||demo)return;
    busyRef.current=true;setBusy(true);setErr('');
    try {
      const refreshed=await store.previewBackup(backup.value);
      if(repository.current===store)setBackup(refreshed);
    } catch(e){setErr(message(e));}
    finally{busyRef.current=false;setBusy(false);if(pendingRefresh.current)void refreshFromStore();}
  }
  const status = busy ? 'Сохранение…' : saved ? 'Сохранено на устройстве' : ready ? 'Локальный режим · без облака' : 'Открываем данные…';
  const notice = err && <div className="notice error" role="alert">{err}</div>;
  const themePicker = <div className="theme-grid">{themes.map(([id,label]) => <button key={id} type="button" className={'theme-option '+(view.theme===id?'selected':'')} aria-pressed={view.theme===id} disabled={busy} onClick={() => void commit(s => setTheme(s,id))}><span className={'swatch '+id}><i/><i/><i/></span>{label}</button>)}</div>;

  const backupDialog = <dialog ref={dialog} onClose={()=>setBackup(null)} onCancel={e=>{if(busyRef.current)e.preventDefault();}} aria-labelledby="backup-title">
    <h2 id="backup-title">{backup&&backup.value.formatVersion!==1?'Проверить полную копию':'Проверить копию настроек'}</h2>
    {backup&&<><p>Бизнес: {backup.value.state.workspace?.name??'Без бизнеса'} · {THEMES[backup.value.state.theme]}.</p>{backup.value.state.workspace&&backup.value.state.workspace.pinnedCatalogIds===undefined&&<p className="muted">В старой копии закрепления каталога не указаны. Текущие закрепления этого бизнеса сохранятся.</p>}
    {backup.value.formatVersion!==1&&backup.counts&&backup.currentCounts?<>
      <p><strong>В копии:</strong> заказов {backup.counts.orders}, клиентов {backup.counts.clients}, позиций каталога {backup.counts.catalog}, поставщиков {backup.counts.suppliers}, версий закупок {backup.counts.purchasePlans}, открытых закупок в пути {backup.counts.openPurchases}. Записей истории заказов и оплат {backup.counts.orderOperations}, истории справочников {backup.counts.directoryOperations}. Складских карточек {backup.counts.stockLedgers}, складских операций {backup.counts.stockEvents}, сохранённых документов {backup.counts.savedDocuments}, денежных движений вне заказов {backup.counts.cashMovements}.{(backup.value.formatVersion===4||backup.value.formatVersion===5||backup.value.formatVersion===6||backup.value.formatVersion===7||backup.value.formatVersion===8||backup.value.formatVersion===9||backup.value.formatVersion===10||backup.value.formatVersion===11)&&<> Расчётов {backup.counts.costingCalculations}, версий расчётов {backup.counts.costingVersions}.</>}</p>
      <p><strong>Сейчас:</strong> заказов {backup.currentCounts.orders}, клиентов {backup.currentCounts.clients}, позиций каталога {backup.currentCounts.catalog}, поставщиков {backup.currentCounts.suppliers}, версий закупок {backup.currentCounts.purchasePlans}, открытых закупок в пути {backup.currentCounts.openPurchases}, складских карточек {backup.currentCounts.stockLedgers}, сохранённых документов {backup.currentCounts.savedDocuments}, денежных движений вне заказов {backup.currentCounts.cashMovements}.{(backup.value.formatVersion===4||backup.value.formatVersion===5||backup.value.formatVersion===6||backup.value.formatVersion===7||backup.value.formatVersion===8||backup.value.formatVersion===9||backup.value.formatVersion===10||backup.value.formatVersion===11)&&<> Расчётов {backup.currentCounts.costingCalculations}, версий расчётов {backup.currentCounts.costingVersions}.</>}</p>
      {!!backup.currentCounts.expiryTracked&&<p className="notice">В текущих данных есть учёт партий и сроков годности: {backup.currentCounts.expiryTracked} позиций. Полное восстановление может заменить остатки, историю и партии. Сверьте копию перед подтверждением.</p>}{backup.currentCounts.openPurchases>0&&<p className="notice">В текущих данных есть незакрытые закупки в пути: {backup.currentCounts.openPurchases}. Полное восстановление может убрать или изменить ожидаемые поставки, даже если их количество в копии совпадает. Сверьте обязательства с поставщиками и сохраните текущую копию.</p>}
      <p className="notice">При подтверждении все текущие рабочие данные будут заменены данными копии. Слияния нет. Предыдущая полная копия сохранится локально только при успешном восстановлении. Для защиты от потери устройства скачайте отдельную копию.</p>
    </>:<p className="notice">Старый формат: только настройки. Заказы, клиенты, каталог, поставщики, склад, расчёты, сохранённые документы, минимальные остатки, места хранения, настройки уведомлений, черновики закупки и денежные движения вне заказов не будут заменены.</p>}
    </>}
    {busy&&<p role="status">Проверяем или восстанавливаем… Дождитесь окончания операции.</p>}{err&&<p role="alert" className="notice error">{err}</p>}
    <div className="actions"><button className="btn secondary" disabled={busy} onClick={()=>dialog.current?.close()}>Отмена</button>
      {backup&&backup.value.formatVersion!==1&&<button className="btn secondary" disabled={busy} onClick={()=>void download()}>Скачать текущую копию</button>}
      {err&&<button className="btn secondary" disabled={busy} onClick={()=>void recheckBackup()}>Перепроверить копию</button>}
      <button className="btn" disabled={busy||!!err||!backup} onClick={()=>void restore()}>Подтвердить восстановление</button>
    </div></dialog>;
  const restoreInput = <input hidden type="file" accept=".json,application/json" ref={importInput} onChange={e=>void preview(e.target.files?.[0])}/>;

  if (!ready) return <main className="welcome"><div className="brand"><span className="mark">БХ</span> Бизнес-хелпер</div><section className="card"><h1>Открываем рабочее пространство</h1>{notice}{err && <button className="btn" onClick={() => {setErr('');setRetry(x=>x+1);}}>Повторить</button>}</section></main>;
  if (!w) return <main className="welcome">
    <div className="brand"><span className="mark">БХ</span> Бизнес-хелпер</div>
    <section className="card setup"><p className="eyebrow">Ваше рабочее пространство</p><h1>Начните с вашего бизнеса</h1><p className="muted">Без регистрации. Название и сферу можно выбрать сейчас, остальные настройки заполнить позже.</p>
      <form className="form" onSubmit={submit}>
        <label>Название бизнеса<input ref={nameInput} value={name} onChange={e => {setName(e.target.value);saveDraft({name:e.target.value});}} disabled={busy} maxLength={100} required autoComplete="organization" /></label>
        <label>Сфера бизнеса<select value={profile} disabled={busy} onChange={e=>{const selected=e.target.value as ProfileId;setNewProfile(selected);saveDraft({profile:selected});}}>{profiles.map(([id,p])=><option key={id} value={id}>{p.name}</option>)}</select></label>
        {draftStatus&&<p className="muted" role="status">{draftStatus}</p>}{draftStatus==='Черновик не сохранён'&&<button type="button" className="btn secondary" disabled={busy} onClick={()=>saveDraft({})}>Повторить сохранение черновика</button>}{notice}<button className="btn" type="submit" disabled={busy}>Создать бизнес</button><button type="button" className="btn secondary" disabled={busy} onClick={()=>importInput.current?.click()}>Восстановить копию</button><button type="button" className="btn secondary" disabled={busy} onClick={enterDemo}>Открыть демо</button>
      </form>{restoreInput}{backupDialog}
    </section>
  </main>;

  const pages = navItems(view);
  const navButton = (target: PageId) => <button type="button" key={target} disabled={busy} className={'nav '+(target===page?'active':'')} aria-current={target===page?'page':undefined} onClick={()=>navigate(target)}><span aria-hidden="true">{icons[target]}</span><span>{pageName(target)}</span></button>;
  const mobilePages = [...new Set<PageId>(['home',...PROFILES[w.profile].primary.filter(m=>w.modules.includes(m)).slice(0,3)])];
  const overview = dashboardOverview(view);
  const rows=page==='home'&&!demo?actualOrders:null;
  const actual=rows?orderDeadlines(rows,localOrderDate()):null;
  const actualWidgets:Partial<Record<ModuleId,{value:string;status:string;detail:string}>>={};
  if(actual&&rows){
    actualWidgets.orders={value:String(actual.open.length),status:'активных заказов',detail:rows.filter(o=>o.status==='draft').length+' черновиков · '+actual.overdue.length+' просрочено'};
    actualWidgets.calendar={value:String(actual.dueToday.length),status:'сроков сегодня',detail:actual.next?'Ближайший: '+actual.next.title+' · '+actual.next.dueDate:'Нет открытых заказов со сроком'};
    // Individually valid order amounts may exceed the aggregate finance limit.
    // Failure of that widget must not hide valid deadlines or break navigation.
    try{const finance=businessSummary(rows);actualWidgets.finance={value:formatMoney(Math.abs(finance.received-finance.refunded)),status:finance.received>=finance.refunded?'чистые поступления':'чистые возвраты',detail:finance.unknownPriceOrders? 'Известно к получению: '+formatMoney(finance.knownRemainingDue)+' · К возврату: '+formatMoney(finance.knownRefundDue)+' · Итог неполный: '+finance.unknownPriceOrders+' без цены':'К получению: '+formatMoney(finance.remainingDue!)+' · К возврату: '+formatMoney(finance.refundDue!)};}
    catch(e){actualWidgets.finance={value:'Неизвестно',status:'Финансовый итог не подтверждён',detail:message(e)};}
  }
  const rawCards = w.cards;

  return <div className="layout">
    <aside className="sidebar"><div className="brand"><span className="mark">БХ</span><span>Бизнес-хелпер<small>Рабочее пространство</small></span></div>
      <div className="workspace"><strong>{w.name}</strong><small>{PROFILES[w.profile].tag}</small></div>
      <nav aria-label="Основное меню">{pages.map(navButton)}</nav><footer>{demo?'Демо · не сохраняется':'Данные на этом устройстве'}</footer>
    </aside>
    <main className="content">
      <header className="top"><div><p className="eyebrow">{demo?'Пример':PROFILES[w.profile].tag}</p><strong>{w.name}</strong></div><div className="top-actions">{demo ? <button className="btn secondary" onClick={leaveDemo}>{record.state.workspace?'Вернуться к бизнесу':'Вернуться к созданию бизнеса'}</button>:<span className="status" role="status">{status}</span>}</div></header>
      {demo && <div className="notice"><strong>Демонстрационный режим</strong><p>Изменения не затрагивают реальный бизнес.</p><button className="btn secondary" onClick={()=>{if(canLeaveOrders()){setDemoDirectory([]);setDemo(createDemoState(record.state.theme));}}}>Сбросить демо</button></div>}
      {notice}
      {page==='home' ? <>
        <div className="heading"><div><p className="eyebrow">Ваш бизнес</p><h1>{view.theme==='desk'?'Рабочий стол':THEMES[view.theme]}</h1><p className="muted">{PROFILES[w.profile].description}</p></div><button className="btn secondary" onClick={()=>navigate('settings')}>Настроить главную</button></div>
        <section className="overview-intro"><div><p className="eyebrow">Сводка бизнеса</p><h2>{new Date().toLocaleDateString('ru-RU',{weekday:'long',day:'numeric',month:'long'})}</h2><p className="muted">{actual?'Показатели заказов обновляются по локальным данным. Остальные разделы подключаются последовательно.':'Рабочие показатели появятся после подключения модулей. Сейчас можно настроить рабочее пространство.'}</p></div><span className="status">Локальная версия</span></section>
        {!demo&&repository.current&&<AlertsPanel key={w.id+':'+restoreViewEpoch} store={repository.current} businessId={w.id} parentBusy={busy} isParentBusy={()=>busyRef.current} onChanged={()=>{void refreshFromStore();channel.current?.postMessage({businessId:w.id});}}/>}
        <div className={'grid card-grid layout-'+view.theme} aria-label="Сводка показателей">
          {overview.widgets.map(widget=><section key={widget.module} className={'card overview-card '+widget.size+(widget.featured?' featured':'')} data-widget={widget.module}>
            <div className="overview-heading"><span className="overview-icon" aria-hidden="true">{icons[widget.module]}</span><h2>{widget.title}</h2></div>
            <div className="overview-value"><span aria-hidden={actualWidgets[widget.module]?undefined:true}>{actualWidgets[widget.module]?.value??"—"}</span><span className="muted">{actualWidgets[widget.module]?.status??widget.status}</span></div>
            <p className="muted">{actualWidgets[widget.module]?.detail??widget.detail}</p>
          </section>)}
        </div>
        {!overview.widgets.length && <section className="card"><h2>Показатели скрыты</h2><button className="btn" onClick={()=>navigate('settings')}>Настроить карточки</button></section>}
      </> : page==='orders' ? <OrdersPanel key={(demo?'demo':'local')+':'+w.id+':'+restoreViewEpoch} store={demo?null:repository.current} businessId={w.id} businessName={w.name} documentTemplate={!demo&&w.documentTemplates?documentTemplate(w):undefined} workflow={orderWorkflow(w)} onSaveWorkflow={(base,next)=>commit(state=>{if(state.workspace?.id!==w.id)throw new Error('Бизнес изменился. Закройте настройку и откройте заново.');return setOrderWorkflow(state,next,base);})} demo={!!demo} demoEntries={demoDirectory} parentBusy={busy} isParentBusy={()=>busyRef.current} onChanged={()=>void refreshOrders()} onWorkspaceChanged={()=>void refreshFromStore()} onInteractionState={(dirty,busy)=>{orderInteraction.current={dirty,busy};}}/> : (page==='clients'||page==='catalog') ? <DirectoryPanel key={(demo?'demo':'local')+':'+w.id+':'+page+':'+restoreViewEpoch} kind={page==='clients'?'client':'catalog'} profile={w.profile} parentBusy={busy} isParentBusy={()=>busyRef.current} store={demo?null:repository.current} businessId={w.id} demo={!!demo} demoEntries={demoDirectory} onDemoEntry={saveDemoDirectory} onInteractionState={(dirty,busy)=>{orderInteraction.current={dirty,busy};}}/> : page==='stock' ? <StockPanel key={(demo?'demo':'local')+':'+w.id+':'+restoreViewEpoch} store={demo?null:repository.current} businessId={w.id} businessName={w.name} demo={!!demo} parentBusy={busy} isParentBusy={()=>busyRef.current} onWorkspaceChanged={()=>void refreshFromStore()} onInteractionState={(dirty,busy)=>{orderInteraction.current={dirty,busy};}}/> : page==='finance' ? <FinancePanel key={(demo?'demo':'local')+':'+w.id+':'+restoreViewEpoch} store={demo?null:repository.current} businessId={w.id} businessName={w.name} demo={!!demo} parentBusy={busy} isParentBusy={()=>busyRef.current} onInteractionState={(dirty,busy)=>{orderInteraction.current={dirty,busy};}}/> : page==='calendar' ? <CalendarPanel key={(demo?'demo':'local')+':'+w.id+':'+restoreViewEpoch} store={demo?null:repository.current} businessId={w.id} demo={!!demo} parentBusy={busy} isParentBusy={()=>busyRef.current} onOpenOrders={pages.includes('orders')?()=>navigate('orders'):undefined}/> : page==='calculator' ? <CalculatorPanel key={(demo?'demo':'local')+':'+w.id+':'+restoreViewEpoch} store={demo?null:repository.current} businessId={w.id} demo={!!demo} parentBusy={busy} isParentBusy={()=>busyRef.current} onInteractionState={(dirty,busy)=>{orderInteraction.current={dirty,busy};}}/> : page==='documents' ? <EstimatePanel key={(demo?'demo':'local')+':'+w.id+':'+restoreViewEpoch} store={demo?null:repository.current} businessId={w.id} businessName={w.name} documentTemplate={!demo&&w.documentTemplates?documentTemplate(w):undefined} onWorkspaceChanged={()=>void refreshFromStore()} demo={!!demo} parentBusy={busy} isParentBusy={()=>busyRef.current} onInteractionState={(dirty,busy)=>{orderInteraction.current={dirty,busy};}}/> : page==='settings' ? <><div className="heading"><div><h1>Настройки</h1><p className="muted">Данные, оформление и разделы</p></div></div>
        <div className="grid settings-grid">
        <section className="card"><h2>Сфера бизнеса</h2><label className="form">Профиль<select disabled={busy} value={w.profile} onChange={e=>{const profile=e.target.value as ProfileId;void commit(s=>setProfile(s,profile));}}>{profiles.map(([id,p])=><option key={id} value={id}>{p.name}</option>)}</select></label><p className="muted">Профиль меняет меню, но сохраняет рабочие данные.</p></section>
        <section className="card"><h2>Оформление</h2>{themePicker}</section>
        <DocumentTemplateSettings key={(demo?'demo':'local')+':'+w.id+':'+restoreViewEpoch} workspace={w} disabled={busy} demo={!!demo} onSave={(expected,draft)=>commit(s=>s,undefined,{expected,draft})}/>
        <section className="card"><h2>Разделы</h2>{modules.map(([id,label])=><label key={id} className="check"><input type="checkbox" checked={w.modules.includes(id)} disabled={busy} onChange={e=>{const checked=e.target.checked; void commit(s=>setModuleEnabled(s,id,checked));}}/>{label}</label>)}</section>
        <section className="card"><h2>Карточки главной</h2>{rawCards.map((c,index)=><div className="card-config" key={c.module}><label className="check"><input type="checkbox" checked={c.visible} disabled={busy||!w.modules.includes(c.module)} onChange={e=>{const visible=e.target.checked;void commit(s=>setCard(s,c.module,{visible}));}}/>{dashboardTitle(c.module)}</label><div className="card-controls"><label>Размер<select aria-label={'Размер: '+dashboardTitle(c.module)} value={c.size} disabled={busy} onChange={e=>{const size=e.target.value as CardSize;void commit(s=>setCard(s,c.module,{size}));}}><option value="normal">Обычный</option><option value="wide">Широкий</option></select></label><button className="btn secondary" aria-label={'Выше: '+dashboardTitle(c.module)} disabled={busy||index===0} onClick={()=>void commit(s=>moveCard(s,c.module,index-1))}>↑</button><button className="btn secondary" aria-label={'Ниже: '+dashboardTitle(c.module)} disabled={busy||index===rawCards.length-1} onClick={()=>void commit(s=>moveCard(s,c.module,index+1))}>↓</button></div></div>)}<button className="btn secondary" disabled={busy} onClick={()=>void commit(resetCards)}>Вернуть исходный вид</button></section>
        <section className="card"><h2>Резервная копия</h2><p className="muted">Полная локальная копия настроек, заказов, записей оплат, клиентов, каталога, склада, сохранённых расчётов, документов и истории. Формат 4 содержит версии расчётов или приёмку закупок; старые форматы не могут удалить сохранённые расчёты. Если старые данные без расчётов, склада и новых подтверждений складских связей не помещаются в формат 3, файл полной копии будет явно помечен форматом 2. Данные не отправляются в облако. Копия содержит данные клиентов: храните её в защищённом месте вне устройства.</p><div className="actions"><button className="btn secondary" disabled={busy||!!demo} onClick={()=>void download()}>Скачать копию</button><button className="btn secondary" disabled={busy||!!demo} onClick={()=>importInput.current?.click()}>Восстановить</button><button className="btn secondary" disabled={busy||!!demo} onClick={()=>void download(true)}>Скачать предыдущую копию</button></div><p className="muted">Сохраняется одна предыдущая локальная копия перед успешным восстановлением или явной заменой карточек при импорте. Перед восстановлением закройте вкладки прежней версии приложения.</p>{restoreInput}</section>
        {!demo && <section className="card"><h2>Пример</h2><button className="btn secondary" onClick={enterDemo}>Открыть демо</button></section>}
        </div></> : <><div className="heading"><div><h1>{pageName(page)}</h1><p className="muted">{descriptions[page]}</p></div></div><section className="card"><h2>Раздел пока не подключён</h2><p className="muted">На данном этапе готовится локальное рабочее пространство. Здесь появятся рабочие функции на следующем этапе.</p><button className="btn secondary" onClick={()=>navigate('home')}>На главную</button></section></>}
    </main>
    <div className="mobile-nav"><nav className="bottom" aria-label="Меню телефона">{mobilePages.map(navButton)}<button type="button" className="nav" aria-expanded={allNav} onClick={()=>setAllNav(x=>!x)}><span aria-hidden="true">⋯</span><span>Ещё</span></button></nav>
    {allNav && <nav className="mobile-extra" aria-label="Все разделы">{pages.map(navButton)}</nav>}</div>
    {backupDialog}

  </div>;
}
