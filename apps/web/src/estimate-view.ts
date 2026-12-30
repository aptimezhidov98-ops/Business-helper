import {calculateEstimate,type EstimateInput,type EstimateSnapshot,type EstimateUnit} from '../../../packages/domain/src/estimate.ts';
import {formatMoney,parseMoney,parseQuantity} from '../../../packages/domain/src/money.ts';
import {formatQuantity,UNITS} from './order-view.ts';
import {parseMarkupPercent} from './directory-view.ts';
import type {FullBackup} from './local-store.ts';
import {planEstimateVersion} from './costing-store.ts';
export const ESTIMATE_UNITS:Record<EstimateUnit,string>={...UNITS,m2:'м²',m3:'м³'};
const money=(n:number|null)=>n===null?'':formatMoney(n).replace(' ₽','');
export type EstimateRowForm={id:string;zone:string;label:string;kind:'material'|'labor';unit:EstimateUnit;quantity:string;reserve:string;pack:string;rate:string;basis:string};
export type EstimateForm={id:string;base:EstimateSnapshot|null;name:string;lines:EstimateRowForm[]};
export type EstimateAttempt={readonly input:EstimateInput;readonly expected:EstimateSnapshot|null;readonly opId:string;readonly snapshot:EstimateSnapshot};
export const sameEstimate=(a:EstimateSnapshot|null,b:EstimateSnapshot|null)=>JSON.stringify(a)===JSON.stringify(b); // normalized snapshots
export const makeEstimateRow=(id=crypto.randomUUID(),zone='Общая зона'):EstimateRowForm=>({id,zone,label:'',kind:'material',unit:'m2',quantity:'1',reserve:'0',pack:'',rate:'',basis:'1'});
export function makeEstimateForm(base:EstimateSnapshot|null=null):EstimateForm{
 return base?{id:base.id,base,name:base.name,lines:base.lines.map(l=>({id:l.id,zone:l.zone,label:l.label,kind:l.kind,unit:l.unit,quantity:formatQuantity(l.quantityMilli),reserve:l.kind==='material'?money(l.reserveBasisPoints):'0',pack:l.kind==='material'&&l.packageQuantityMilli!==null?formatQuantity(l.packageQuantityMilli):'',rate:money(l.rate.amount),basis:formatQuantity(l.rate.basisQuantityMilli)}))}:{id:crypto.randomUUID(),base:null,name:'',lines:[makeEstimateRow()]};
}
function inputFromForm(form:EstimateForm,businessId:string):EstimateInput{
 return {businessId,id:form.id,revision:(form.base?.revision??-1)+1,name:form.name,lines:form.lines.map(l=>({...{id:l.id,zone:l.zone,label:l.label,unit:l.unit,quantityMilli:parseQuantity(l.quantity),rate:{amount:l.rate.trim()?parseMoney(l.rate):null,basisQuantityMilli:parseQuantity(l.basis)}},...(l.kind==='material'?{kind:l.kind,reserveBasisPoints:parseMarkupPercent(l.reserve),packageQuantityMilli:l.pack.trim()?parseQuantity(l.pack):null}:{kind:l.kind})}))};
}
export function previewEstimate(form:EstimateForm,businessId:string):EstimateSnapshot{return calculateEstimate(inputFromForm(form,businessId));}
export function estimateFormCurrent(form:EstimateForm,latest:readonly EstimateSnapshot[]|null,businessId:string):boolean{
 return latest!==null&&(!form.base||form.base.businessId===businessId)&&sameEstimate(form.base,latest.find(s=>s.id===form.id)??null);
}
export function captureEstimate(form:EstimateForm,latest:readonly EstimateSnapshot[]|null,businessId:string,opId:string):EstimateAttempt{
 if(!estimateFormCurrent(form,latest,businessId))throw new Error('Версия сметы изменилась. Откройте актуальные данные.');
 const input=structuredClone(inputFromForm(form,businessId));return {input,expected:structuredClone(form.base),opId,snapshot:calculateEstimate(input)};
}
export function estimateReceiptStatus(archive:FullBackup,attempt:EstimateAttempt):'committed'|'absent'|'conflict'{
 if(archive.state.workspace?.id!==attempt.input.businessId)throw new Error('Смета относится к другому бизнесу.');
 if(archive.formatVersion!==4||!archive.costingVersions.some(v=>v.opId===attempt.opId))return 'absent';
 // A matching final snapshot is not sufficient after restore: the same
 // operation and revision can belong to a different historical predecessor.
 // Use the writer's exact replay proof, including the displayed base.
 try{
  const replay=planEstimateVersion(archive.costingVersions,attempt.input.businessId,attempt.input,attempt.expected,attempt.opId);
  return replay.replayed&&sameEstimate(replay.row.snapshot,attempt.snapshot)?'committed':'conflict';
 }catch{return 'conflict';}
}
