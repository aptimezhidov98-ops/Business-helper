import {useLayoutEffect,useRef,useState} from 'react';
import type {LocalStore} from './local-store.ts';
import {equalSavedValue,normalizeSavedNote,SAVED_DOCUMENT_NOTE_LIMIT,isSavedPlanningRecord,type SavedDocumentView} from './saved-document.ts';
import {createPlanningRecord,type PlanningDocument} from './saved-report-document.ts';
type Lease={valid:()=>boolean;end:()=>void};
type Props={store:LocalStore|null;selection:object;scope:string;input:PlanningDocument;disabled:boolean;begin:()=>Lease|null};
type Attempt={id:string;input:PlanningDocument;note:string;checkOnly:boolean};
function matches(view:SavedDocumentView,a:Attempt):boolean{
 const row=view.record;
 if(!isSavedPlanningRecord(row)||row.id!==a.id||row.kind!==a.input.kind)return false;
 return equalSavedValue(row,createPlanningRecord(a.input,a.id,row.version,a.note,row.kind==='estimate'?row.payload.operationId:undefined))
  &&(a.input.kind!=='estimate'||'estimate'in view.document&&equalSavedValue(view.document.estimate,a.input.document.estimate));
}
export function PlanningSaveControl(props:Props){
 const {store,selection,scope}=props;
 const [generation,setGeneration]=useState(0),[note,setNote]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[attempt,setAttempt]=useState<Attempt|null>(null),[confirmed,setConfirmed]=useState<string|null>(null);
 const latest=useRef(props),epoch=useRef(0),working=useRef(false),noteRef=useRef(''),attemptRef=useRef<Attempt|null>(null),confirmedRef=useRef<string|null>(null);
 useLayoutEffect(()=>{latest.current=props;},[props]);
 function pending(a:Attempt|null){attemptRef.current=a;setAttempt(a);}
 useLayoutEffect(()=>{setGeneration(++epoch.current);working.current=false;setBusy(false);pending(null);confirmedRef.current=null;setConfirmed(null);noteRef.current='';setNote('');setMessage('');return()=>{epoch.current++;working.current=false;};},[store,selection,scope]);
 async function save(){
  const live=latest.current;if(generation!==epoch.current||!store||live.store!==store||live.selection!==selection||live.scope!==scope||live.disabled||working.current||confirmedRef.current===noteRef.current)return;
  let a=attemptRef.current;
  try{a??={id:crypto.randomUUID(),input:structuredClone(live.input),note:normalizeSavedNote(noteRef.current),checkOnly:false};}
  catch(e){setMessage(e instanceof Error?e.message:'Документ не подтверждён.');return;}
  const lease=live.begin();if(!lease)return;const request=epoch.current;working.current=true;setBusy(true);pending(a);setMessage('');
  const valid=()=>request===epoch.current&&lease.valid();
  let saveError:unknown=null;
  try{
   if(!a.checkOnly)try{await store.saveLocalPlanningDocument(a.input,a.note,a.id);}catch(e){saveError=e;}
   if(!valid())return;
   const actual=await store.readLocalSavedDocument(a.id);if(!valid())return;
   if(actual){
    if(!matches(actual,a)){pending(null);setMessage('Идентификатор занят другой версией. Проверьте сохранённые документы.');return;}
    pending(null);confirmedRef.current=noteRef.current;setConfirmed(noteRef.current);setMessage('Сохранённая версия '+actual.record.version+' подтверждена. Она доступна в разделе «Документы» → «Сохранённые документы».');return;
   }
   pending({...a,checkOnly:false});setMessage(saveError instanceof Error?saveError.message:'Сохранение не найдено. Повтор с тем же идентификатором не создаст дубликат.');
  }catch(e){if(valid()){pending({...a,checkOnly:true});setMessage('Сохранение пока не подтверждено. Проверьте его повторно; если вышли из предпросмотра, откройте список сохранённых документов.');}}
  finally{if(request===epoch.current){working.current=false;setBusy(false);}lease.end();}
 }
 const disabled=props.disabled||busy;
 return <div className="form"><label>Примечание продавца (необязательно)<textarea maxLength={SAVED_DOCUMENT_NOTE_LIMIT} disabled={disabled||!!attempt} value={note} onChange={e=>{if(generation!==epoch.current||working.current||attemptRef.current||latest.current.disabled)return;noteRef.current=e.target.value;setNote(e.target.value);}}/></label><button type="button" className="btn secondary" disabled={disabled||confirmed===note} onClick={()=>void save()}>{attempt?.checkOnly?'Проверить сохранение':attempt?'Повторить сохранение':'Сохранить версию'}</button>{message&&<p role="status">{message}</p>}</div>;
}
