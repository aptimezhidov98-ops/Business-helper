import {nonNegativeInteger,positiveInteger} from './money.ts';
import type {StockLedgerV5,StockUnit} from './stock.ts';
import type {WorkspaceState} from './workspace.ts';

export type StockMinimum={readonly catalogId:string;readonly minimumMilli:number};
export type StockMinimumCommand={readonly businessId:string;readonly catalogId:string;readonly unit:StockUnit;readonly expectedWorkspaceRevision:number;readonly expectedGeneration:number;readonly expectedCatalogRevision:number;readonly expectedLedgerRevision:number;readonly minimumMilli:number};
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(v);
const units:readonly StockUnit[]=['piece','kg','g','liter','meter'];
// Only strictly-positive thresholds are stored. Empty array is an explicit
// removal, absent field is the legacy format. Existing archive bounds apply.
export function normalizeStockMinimums(value:unknown):StockMinimum[]{
 if(!Array.isArray(value)||value.length>20000||Object.keys(value).length!==value.length)throw Error('Некорректные минимальные остатки.');
 const result:StockMinimum[]=[];let last='';
 for(const row of value){if(!exact(row,['catalogId','minimumMilli'])||!validId(row.catalogId)||row.catalogId<=last)throw Error('Некорректная или повторяющаяся настройка минимального запаса.');last=row.catalogId;result.push({catalogId:row.catalogId,minimumMilli:positiveInteger(row.minimumMilli as number,'Минимальный запас')});}
 return result;
}
export function minimumQuantity(value:number,unit:StockUnit):number{
 nonNegativeInteger(value,'Минимальный запас');if(!units.includes(unit)||unit==='piece'&&value%1000!==0)throw Error('Для штучной позиции нужно целое количество.');return value;
}
export function validateStockMinimumCommand(value:unknown):StockMinimumCommand{
 if(!exact(value,['businessId','catalogId','unit','expectedWorkspaceRevision','expectedGeneration','expectedCatalogRevision','expectedLedgerRevision','minimumMilli'])||!validId(value.businessId)||!validId(value.catalogId))throw Error('Некорректная настройка минимального запаса.');
 for(const key of ['expectedWorkspaceRevision','expectedGeneration','expectedCatalogRevision','expectedLedgerRevision'])nonNegativeInteger(value[key] as number,'Версия данных');
 minimumQuantity(value.minimumMilli as number,value.unit as StockUnit);return value as StockMinimumCommand;
}
export function assertStockMinimumsTracked(values:readonly StockMinimum[]|undefined,ledgers:readonly StockLedgerV5[]):void{
 if(!values?.length)return;
 const byId=new Map(ledgers.map(l=>[l.scope.catalogId,l]));
 for(const row of values){const ledger=byId.get(row.catalogId);if(!ledger||!ledger.events.length)throw Error('Минимальный запас требует подтверждённого складского учёта.');minimumQuantity(row.minimumMilli,ledger.scope.unit);}
}
export function setStockMinimum(state:WorkspaceState,command:StockMinimumCommand):WorkspaceState{
 const w=state.workspace;if(!w||w.id!==command.businessId)throw Error('Настройка относится к другому бизнесу.');
 const current=w.stockMinimums??[],old=current.find(r=>r.catalogId===command.catalogId)?.minimumMilli??0;
 if(w.stockMinimums!==undefined&&old===command.minimumMilli)return state;
 const values=current.filter(r=>r.catalogId!==command.catalogId);if(command.minimumMilli)values.push({catalogId:command.catalogId,minimumMilli:command.minimumMilli});
 values.sort((a,b)=>a.catalogId<b.catalogId?-1:a.catalogId>b.catalogId?1:0);
 return {...state,workspace:{...w,stockMinimums:normalizeStockMinimums(values)}};
}
// Stock settings are not settings-only data: their references require ledgers.
// Ordinary workspace edits cannot change them, and a legacy settings restore
// retains them. Full backups restore the exact field (including absence).
export function preserveStockMinimums(current:WorkspaceState,proposed:WorkspaceState):WorkspaceState{
 const old=current.workspace,next=proposed.workspace;if(!next)return proposed;
 const saved=old?.id===next.id?old.stockMinimums:undefined;
 if(next.stockMinimums!==undefined&&JSON.stringify(saved)!==JSON.stringify(next.stockMinimums))throw Error('Минимальные остатки изменяются на складе или полной резервной копией.');
 return saved!==undefined&&next.stockMinimums===undefined?{...proposed,workspace:{...next,stockMinimums:saved}}:proposed;
}
export function withoutStockMinimums(state:WorkspaceState):WorkspaceState{
 if(!state.workspace||state.workspace.stockMinimums===undefined)return state;
 const {stockMinimums:_,...workspace}=state.workspace;return {...state,workspace};
}
