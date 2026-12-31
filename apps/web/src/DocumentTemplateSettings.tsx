import {useLayoutEffect,useRef,useState} from 'react';
import type {Workspace} from '../../../packages/domain/src/workspace.ts';
import {DOCUMENT_TEMPLATE_KINDS,documentTemplate,documentTemplateDraft,type DocumentTemplate,type DocumentTemplateDraft,type DocumentTemplateKind} from '../../../packages/domain/src/document-template.ts';
import {logoUrl,readDocumentLogo} from './document-branding.ts';
const LABELS:Record<DocumentTemplateKind,string>={invoice:'Счёт',proposal:'Предложение',summary:'Сводка заказа',act:'Акт работ',estimate:'Смета',finance:'Финансовый отчёт',purchase:'Список к закупке'};
type Props={workspace:Workspace;disabled:boolean;demo:boolean;onSave:(expected:DocumentTemplate,draft:DocumentTemplateDraft)=>Promise<boolean>};
type Editor={base:DocumentTemplate;draft:DocumentTemplateDraft;source:number;generation:number};
export function DocumentTemplateSettings(props:Props){
 const {workspace,disabled,demo,onSave}=props;
 const current=demo?null:documentTemplate(workspace),key=JSON.stringify(current),[edit,setEdit]=useState<Editor|null>(null),[kind,setKind]=useState<DocumentTemplateKind>('invoice'),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const latest=useRef(props),active=useRef(false),generation=useRef(0),editor=useRef<Editor|null>(null),pending=useRef(false),operation=useRef(0);
 useLayoutEffect(()=>{latest.current=props;},[props]);
 useLayoutEffect(()=>{active.current=true;generation.current++;setBusy(false);if(editor.current)setNotice('Оформление изменилось. Загрузите актуальную версию.');return()=>{active.current=false;operation.current++;pending.current=false;};},[workspace.id,key,demo]);
 const currentEdit=edit!==null&&edit.generation===generation.current&&current!==null&&JSON.stringify(edit.base)===key;
 function canEdit(chosen:Editor){const live=latest.current;return active.current&&!live.demo&&!live.disabled&&!pending.current&&editor.current===chosen&&chosen.generation===generation.current&&JSON.stringify(documentTemplate(live.workspace))===JSON.stringify(chosen.base);}
 function set(value:Editor|null){editor.current=value;setEdit(value);}
 function open(){const live=latest.current;if(!active.current||live.demo||live.disabled||pending.current)return;const base=documentTemplate(live.workspace);set({base,draft:documentTemplateDraft(base),source:base.revision,generation:generation.current});setNotice('');}
 function change(chosen:Editor,patch:Partial<DocumentTemplateDraft>){if(canEdit(chosen)){set({...chosen,draft:{...chosen.draft,...patch}});setNotice('');}}
 function useVersion(chosen:Editor,revision:number){if(!canEdit(chosen))return;const old=documentTemplate(latest.current.workspace,revision);set({...chosen,source:revision,draft:documentTemplateDraft(old)});setNotice('');}
 async function upload(chosen:Editor,file:File){
  if(!canEdit(chosen))return;const token=++operation.current;pending.current=true;setBusy(true);setNotice('');
  try{const logo=await readDocumentLogo(file);if(active.current&&token===operation.current&&editor.current===chosen&&chosen.generation===generation.current&&!latest.current.demo)set({...chosen,draft:{...chosen.draft,logo}});}
  catch(e){if(active.current&&token===operation.current)setNotice(e instanceof Error?e.message:'Логотип не загружен.');}
  finally{if(token===operation.current){pending.current=false;setBusy(false);}}
 }
 async function save(chosen:Editor){
  if(!canEdit(chosen))return;const token=++operation.current;pending.current=true;setBusy(true);setNotice('');
  try{if(await onSave(chosen.base,chosen.draft)&&editor.current===chosen&&latest.current.workspace.id===chosen.base.businessId){set(null);setNotice('Оформление сохранено на устройстве.');}}
  catch(e){if(active.current&&token===operation.current)setNotice(e instanceof Error?e.message:'Оформление не сохранено.');}
  finally{if(token===operation.current){pending.current=false;setBusy(false);}}
 }
 if(demo)return <section className="card"><h2>Оформление документов</h2><p className="muted">Настройки документов доступны в реальном локальном бизнесе.</p></section>;
 const locked=disabled||busy||!currentEdit,changed=edit!==null&&JSON.stringify(edit.draft)!==JSON.stringify(documentTemplateDraft(edit.base));
 return <section className="card"><h2>Оформление документов</h2><p>Текущая версия: {current?.revision??0}. Логотип, цвет, реквизиты и дополнительные подписи. Суммы, получатель и обязательные названия документов не меняются.</p><p className="muted">PDF и печать используют логотип и акцент, CSV/XLSX — подписи и реквизиты. Сохранение оформления не создаёт новый заказ или документ.</p><p className="muted">Оформление применяется к счёту, предложению, сводке, акту, смете, финансовому отчёту и списку к закупке. CSV данных заказов остаётся обычной таблицей.</p>
 {!edit?<button className="btn secondary" disabled={disabled||busy} onClick={open}>Настроить оформление</button>:<>
  {!currentEdit&&<button className="btn secondary" disabled={disabled||busy} onClick={open}>Загрузить актуальную версию</button>}
  <div className="form"><label>Взять за основу версию<select disabled={locked} value={String(edit.source)} onChange={e=>useVersion(edit,Number(e.target.value))}>{Array.from({length:(workspace.documentTemplates?.versions.length??0)+1},(_,i)=><option key={i} value={i}>{i}{i===current?.revision?' — текущая':''}</option>)}</select></label>
   <label>Логотип PNG/JPEG<input type="file" accept="image/png,image/jpeg" disabled={locked} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void upload(edit,file);}}/></label><p className="muted">До 128 КиБ, до 1024 × 1024. При необходимости уменьшите изображение.</p>
   {edit.draft.logo&&<><img alt="Логотип документа" src={logoUrl(edit.draft.logo)} style={{maxWidth:160,maxHeight:100,objectFit:'contain'}}/><button className="btn secondary" disabled={locked} onClick={()=>change(edit,{logo:null})}>Убрать логотип</button></>}
   <label>Цвет акцента<input type="color" disabled={locked} value={edit.draft.accent??'#163b67'} onChange={e=>change(edit,{accent:e.target.value})}/></label><button className="btn secondary" disabled={locked||edit.draft.accent===null} onClick={()=>change(edit,{accent:null})}>Исходный цвет</button>
   <label>Реквизиты продавца<textarea maxLength={2000} disabled={locked} value={edit.draft.requisites} onChange={e=>change(edit,{requisites:e.target.value})}/></label>
   <label>Вид документа<select disabled={locked} value={kind} onChange={e=>{if(canEdit(edit)&&Object.hasOwn(LABELS,e.target.value))setKind(e.target.value as DocumentTemplateKind);}}>{DOCUMENT_TEMPLATE_KINDS.map(k=><option key={k} value={k}>{LABELS[k]}</option>)}</select></label>
   <label>Дополнительный заголовок<input type="text" maxLength={160} disabled={locked} value={edit.draft.documents[kind].subtitle} onChange={e=>change(edit,{documents:{...edit.draft.documents,[kind]:{...edit.draft.documents[kind],subtitle:e.target.value}}})}/></label>
   <label>Дополнительный текст продавца<textarea maxLength={2000} disabled={locked} value={edit.draft.documents[kind].extra} onChange={e=>change(edit,{documents:{...edit.draft.documents,[kind]:{...edit.draft.documents[kind],extra:e.target.value}}})}/></label>
   <p className="muted">Дополнительный заголовок будет подписан как текст продавца. Исходный вид документа и предупреждения остаются.</p>
   <div className="actions"><button className="btn" disabled={locked||!changed} onClick={()=>void save(edit)}>Сохранить оформление</button><button className="btn secondary" disabled={busy} onClick={()=>{if(editor.current===edit&&!pending.current){set(null);setNotice('');}}}>Отмена</button></div>
  </div>
 </>}{notice&&<p role="status">{notice}</p>}</section>;
}
