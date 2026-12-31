export const ALERT_KINDS=['deadline','shortage','minimum','expiry','debt'] as const;
export type AlertKind=typeof ALERT_KINDS[number];
export type AlertReadMarker={readonly key:string;readonly evidence:string};
export type AlertPreferences={readonly read:readonly AlertReadMarker[];readonly muted:readonly AlertKind[]};
const READ_LIMIT=20000;
export const alertId=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(v);
const kind=(v:unknown):v is AlertKind=>ALERT_KINDS.includes(v as AlertKind);
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
function isKey(value:unknown):value is string{if(typeof value!=='string'||value.length>300)return false;try{const p=JSON.parse(value);return Array.isArray(p)&&p.length===3&&alertId(p[0])&&kind(p[1])&&alertId(p[2])&&JSON.stringify(p)===value;}catch{return false;}}
/** Metadata only; a read marker cannot create an alert or change its source. */
export function normalizeAlertPreferences(raw:unknown):AlertPreferences{
 if(!exact(raw,['read','muted'])||!Array.isArray(raw.read)||raw.read.length>READ_LIMIT||Object.keys(raw.read).length!==raw.read.length||!Array.isArray(raw.muted)||Object.keys(raw.muted).length!==raw.muted.length||raw.muted.length>ALERT_KINDS.length||!raw.muted.every(kind)||new Set(raw.muted).size!==raw.muted.length)throw Error('Некорректные настройки уведомлений.');
 const read:AlertReadMarker[]=[];let prev='';for(const row of raw.read){if(!exact(row,['key','evidence'])||!isKey(row.key)||row.key<=prev||typeof row.evidence!=='string'||!row.evidence.length||row.evidence.length>512)throw Error('Некорректная отметка уведомления.');prev=row.key;read.push({key:row.key,evidence:row.evidence});}
 const muted=raw.muted;return {read,muted:ALERT_KINDS.filter(k=>muted.includes(k))};
}
export const emptyAlertPreferences=():AlertPreferences=>({read:[],muted:[]});
export function setAlertMuted(preferences:AlertPreferences|undefined,value:AlertKind,muted:boolean):AlertPreferences{
 if(!kind(value)||typeof muted!=='boolean')throw Error('Некорректный вид уведомления.');const p=preferences===undefined?emptyAlertPreferences():normalizeAlertPreferences(preferences),next=new Set(p.muted);if(muted)next.add(value);else next.delete(value);return normalizeAlertPreferences({read:p.read,muted:[...next]});
}

export function scopedAlertPreferences(raw:unknown,businessId:string):AlertPreferences{const value=normalizeAlertPreferences(raw);if(value.read.some(r=>JSON.parse(r.key)[0]!==businessId))throw Error('Уведомления относятся к другому бизнесу.');return value;}
