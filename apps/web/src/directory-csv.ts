import {createClient,phoneSuggestionKey} from '../../../packages/domain/src/clients.ts';
import {createCatalogItem,type CatalogKind,type PriceRule} from '../../../packages/domain/src/catalog.ts';
import type {Unit} from '../../../packages/domain/src/orders.ts';
import {CATALOG_KIND_LABELS,PRICE_MODE_LABELS,formFromDirectory,toClientInput,toCatalogInput,type DirectoryEntry} from './directory-view.ts';
import {UNITS} from './order-view.ts';
import type {DirectoryAppendCommand,DirectoryAppendPlan,DirectoryImportSnapshot,DirectoryKind} from './directory-store.ts';
import type {XlsxSheetTable,XlsxIssueReason} from './directory-xlsx.ts';

export const CSV_MAX_BYTES=2*1024*1024;
const MAX_ROWS=1000,MAX_COLUMNS=80,MAX_TEMPLATE_BYTES=8192;
export type Delimiter=';'|','|'\t';
const DELIMITERS:readonly Delimiter[]=[';',',','\t'];
export type ImportField='name'|'phone'|'contact'|'note'|'itemKind'|'unit'|'active'|'cost'|'priceMode'|'priceValue';
export type CatalogDefaults=Partial<{itemKind:CatalogKind;unit:Unit;active:boolean;priceMode:PriceRule['kind']}>;
export type ImportConfig={kind:DirectoryKind;delimiter:Delimiter;hasHeader:boolean|null;mapping:Partial<Record<ImportField,number>>;defaults:CatalogDefaults};
export const IMPORT_FIELDS:Record<DirectoryKind,readonly ImportField[]>={client:['name','phone','contact','note'],catalog:['name','itemKind','unit','active','cost','priceMode','priceValue']};
export const FIELD_LABELS:Record<ImportField,string>={name:'Название / имя',phone:'Телефон',contact:'Другой контакт',note:'Заметка',itemKind:'Вид позиции',unit:'Единица',active:'Активность',cost:'Себестоимость за единицу, ₽',priceMode:'Способ расчёта цены',priceValue:'Цена / наценка % / прибыль'};
const ALIASES:Record<ImportField,readonly string[]>={
 name:['имя','фио','ф.и.о.','клиент','название','наименование','товар','услуга','name','client','product'],
 phone:['телефон','номер телефона','мобильный','phone','mobile'],
 contact:['контакт','другой контакт','почта','email','e-mail','contact'],
 note:['заметка','примечание','комментарий','note','comment'],
 itemKind:['вид позиции','вид','тип','kind','itemkind'],
 unit:['единица','единица измерения','ед. изм.','ед','unit'],
 active:['активность','активна','активный','доступность','active'],
 cost:['себестоимость','себестоимость за единицу','себестоимость за единицу, ₽','unitcost','cost'],
 priceMode:['способ расчёта цены','режим цены','pricemode','price mode'],
 priceValue:['цена','цена за единицу','цена за единицу, ₽','цена / наценка % / прибыль','наценка','наценка %','прибыль','price','pricevalue','unitprice','markup','profit'],
};
const fold=(s:string)=>s.trim().toLocaleLowerCase('ru-RU').replace(/\s+/gu,' ');
const badTable=()=>new Error('Некорректный CSV/TSV. Проверьте разделитель, кавычки и кодировку UTF-8.');
const tooLarge=()=>new Error('Файл превышает предел: 2 МиБ, до 1000 строк данных и 80 столбцов.');

export function parseDirectoryTable(raw:Uint8Array,delimiter:Delimiter):string[][]{
 if(!DELIMITERS.includes(delimiter))throw badTable();
 if(raw.byteLength>CSV_MAX_BYTES)throw tooLarge();
 let text:string;
 try{text=new TextDecoder('utf-8',{fatal:true}).decode(raw);}catch{throw badTable();}
 if(!text||text.includes('\u0000'))throw badTable();
 const rows:string[][]=[];
 let row:string[]=[],field='',state:'plain'|'quoted'|'closed'='plain',pending=false;
 function pushField(){if(row.length>=MAX_COLUMNS)throw tooLarge();row.push(field);field='';state='plain';}
 function pushRow(){pushField();if(rows.length>=MAX_ROWS+1)throw tooLarge();rows.push(row);row=[];pending=false;}
 for(let i=0;i<text.length;i++){
  const char=text[i];pending=true;
  if(state==='quoted'){
   if(char==='"'){
    if(text[i+1]==='"'){field+='"';i++;}else state='closed';
   }else field+=char;
   continue;
  }
  if(char===delimiter){pushField();continue;}
  if(char==='\r'||char==='\n'){if(char==='\r'&&text[i+1]==='\n')i++;pushRow();continue;}
  if(state==='closed')throw badTable();
  if(char==='"'){if(field.length)throw badTable();state='quoted';}else field+=char;
 }
 if(state==='quoted')throw badTable();
 if(pending||row.length)pushRow();
 if(!rows.length)throw badTable();
 return rows;
}
export function guessDelimiter(raw:Uint8Array):Delimiter|null{
 const candidates=DELIMITERS.filter(delimiter=>{
  try{const rows=parseDirectoryTable(raw,delimiter);return rows[0].length>1&&rows.every(row=>row.length===rows[0].length);}catch{return false;}
 });
 return candidates.length===1?candidates[0]:null;
}
export function guessDirectoryMapping(kind:DirectoryKind,headers:readonly string[]):ImportConfig['mapping']{
 const out:ImportConfig['mapping']={};
 for(const field of IMPORT_FIELDS[kind]){
  const aliases=ALIASES[field],matches=headers.flatMap((header,i)=>aliases.includes(fold(header))?[i]:[]);
  if(matches.length===1)out[field]=matches[0];
 }
 return out;
}
export function emptyImportConfig(kind:DirectoryKind,delimiter:Delimiter):ImportConfig{return {kind,delimiter,hasHeader:null,mapping:{},defaults:{}};}
export function proposeDirectoryMapping(next:ImportConfig,firstRow:readonly string[],keepMapping:boolean):ImportConfig{
 // An alias is a mapping hint, not proof that row 1 is a header.
 // Even a reusable scheme must not skip the first row of a new source.
 return {...next,hasHeader:null,mapping:keepMapping?{...next.mapping}:guessDirectoryMapping(next.kind,firstRow)};
}

function object(value:unknown):value is Record<string,unknown>{return typeof value==='object'&&value!==null&&!Array.isArray(value);}
function validEnum<T extends string>(value:unknown,labels:Record<T,string>):value is T{return typeof value==='string'&&Object.hasOwn(labels,value);}
function checkConfig(value:unknown,kind:DirectoryKind):ImportConfig&{hasHeader:boolean}{
 if(object(value)&&value.hasHeader===null)throw new Error('Укажите, содержит ли первая строка заголовки.');
 if(!object(value)||Object.keys(value).length!==5||value.kind!==kind||!DELIMITERS.includes(value.delimiter as Delimiter)||typeof value.hasHeader!=='boolean'||!object(value.mapping)||!object(value.defaults))throw new Error('Некорректная схема сопоставления.');
 const mapping:ImportConfig['mapping']={},used=new Set<number>();
 for(const [field,column] of Object.entries(value.mapping)){
  if(!IMPORT_FIELDS[kind].includes(field as ImportField)||typeof column!=='number'||!Number.isSafeInteger(column)||column<0||column>=MAX_COLUMNS||used.has(column))throw new Error('Каждому полю назначьте отдельный столбец.');
  used.add(column);mapping[field as ImportField]=column;
 }
 const defaults=value.defaults;
 if(Object.keys(defaults).some(key=>kind==='client'||!['itemKind','unit','active','priceMode'].includes(key))||
    ('itemKind'in defaults&&!validEnum(defaults.itemKind,CATALOG_KIND_LABELS))||
    ('unit'in defaults&&!validEnum(defaults.unit,UNITS))||
    ('active'in defaults&&typeof defaults.active!=='boolean')||
    ('priceMode'in defaults&&!validEnum(defaults.priceMode,PRICE_MODE_LABELS)))throw new Error('Некорректные значения по умолчанию.');
 return {kind,delimiter:value.delimiter as Delimiter,hasHeader:value.hasHeader,mapping,defaults:{...defaults} as CatalogDefaults};
}
export function encodeMappingTemplate(config:ImportConfig):string{return JSON.stringify({formatVersion:1,...checkConfig(config,config.kind)},null,2);}
export function decodeMappingTemplate(text:string,kind:DirectoryKind):ImportConfig{
 if(new TextEncoder().encode(text).byteLength>MAX_TEMPLATE_BYTES)throw new Error('Шаблон сопоставления слишком большой.');
 let value:unknown;try{value=JSON.parse(text);}catch{throw new Error('Некорректный шаблон сопоставления.');}
 if(!object(value)||value.formatVersion!==1)throw new Error('Неизвестный формат шаблона сопоставления.');
 const {formatVersion:_version,...config}=value;return checkConfig(config,kind);
}
function enumValue<T extends string>(raw:string,labels:Record<T,string>,fallback:T|undefined,label:string):T{
 if(!raw.trim()){
  if(fallback!==undefined)return fallback;
  throw new Error('Укажите '+label+' или явное значение по умолчанию.');
 }
 const normalized=fold(raw);
 const match=(Object.entries(labels) as [T,string][]).find(([key,name])=>fold(key)===normalized||fold(name)===normalized);
 if(!match)throw new Error('Неизвестное значение: '+label+'.');
 return match[0];
}
function activity(raw:string,fallback:boolean|undefined):boolean{
 if(!raw.trim()){if(fallback!==undefined)return fallback;throw new Error('Укажите доступность позиции.');}
 const value=fold(raw);if(['true','1','да','активна','активная'].includes(value))return true;
 if(['false','0','нет','неактивна','неактивная'].includes(value))return false;
 throw new Error('Некорректная доступность позиции.');
}
export type ImportDecision='include'|'separate'|'skip';
export type ImportPreviewRow={readonly number:number;readonly entry:DirectoryEntry|null;readonly command:DirectoryAppendCommand|null;readonly error:string;readonly duplicates:readonly string[]};
export type ImportPreview={readonly snapshot:DirectoryImportSnapshot;readonly rows:readonly ImportPreviewRow[]};
function rowValues(snapshot:DirectoryImportSnapshot,config:ImportConfig,row:readonly string[]):{entry:DirectoryEntry;command:DirectoryAppendCommand}{
 const cell=(field:ImportField)=>config.mapping[field]===undefined?'':row[config.mapping[field]!];
 const id=crypto.randomUUID(),opId=crypto.randomUUID(),name=cell('name');
 if(config.kind==='client'){
  const input=toClientInput({kind:'client',id,opId,name,phone:cell('phone'),contact:cell('contact'),note:cell('note')},snapshot.businessId);
  return {entry:createClient(input),command:{kind:'client',input,opId,expectedRevision:null}};
 }
 const d=config.defaults;
 const input=toCatalogInput({kind:'catalog',id,opId,name,itemKind:enumValue(cell('itemKind'),CATALOG_KIND_LABELS,d.itemKind,'вид позиции'),
  unit:enumValue(cell('unit'),UNITS,d.unit,'единицу измерения'),active:activity(cell('active'),d.active),
  cost:cell('cost'),priceMode:enumValue(cell('priceMode'),PRICE_MODE_LABELS,d.priceMode,'способ расчёта цены'),priceValue:cell('priceValue')},snapshot.businessId);
 return {entry:createCatalogItem(input),command:{kind:'catalog',input,opId,expectedRevision:null}};
}
function duplicateKeys(entry:DirectoryEntry):string[]{
 const keys=['name:'+fold(entry.name)];
 if('phone'in entry&&entry.phone?.trim()){
  const raw=entry.phone.trim(),exact=phoneSuggestionKey(raw)??raw;
  keys.push('phone:'+exact);
  // CSV export prefixes phone cells with one apostrophe. Add a comparison
  // key only for phone-like text, without removing it from the stored value.
  if(raw.startsWith("'")){
   const rest=raw.slice(1).trim();
   const phoneLike=/^\+?[0-9(][0-9 \u00a0\u202f()-]*$/.test(rest)&&/[0-9]/.test(rest);
   const normalized=phoneSuggestionKey(rest)??(phoneLike?rest:null);
   if(normalized!==null&&normalized!==exact)keys.push('phone:'+normalized);
  }
 }
 return keys;
}
function duplicateIndex(snapshot:DirectoryImportSnapshot,rows:readonly ImportPreviewRow[]){
 const index=new Map<string,{key:string;label:string}[]>();
 function add(entry:DirectoryEntry,key:string,label:string){
  for(const candidate of duplicateKeys(entry)){const list=index.get(candidate)??[];list.push({key,label});index.set(candidate,list);}
 }
 for(const entry of snapshot.entries)add(entry,'existing:'+entry.id,'В справочнике: '+entry.name);
 for(const row of rows)if(row.entry)add(row.entry,'row:'+row.number,'Строка '+row.number+': '+row.entry.name);
 return index;
}
export type DirectoryImportTable=readonly (readonly string[])[]|XlsxSheetTable;
function isXlsxTable(table:DirectoryImportTable):table is XlsxSheetTable{return !Array.isArray(table);}
export function tableRows(table:DirectoryImportTable):readonly (readonly string[])[]{return isXlsxTable(table)?table.rows:table;}
export function mappingFitsTable(config:ImportConfig,table:DirectoryImportTable):boolean{
 const width=tableRows(table)[0]?.length??0;
 return width>0&&Object.values(config.mapping).every(column=>Number.isSafeInteger(column)&&column>=0&&column<width);
}
const XLSX_ISSUES:Record<XlsxIssueReason,string>={
 formula:'формула, включая сохранённый результат',error:'ошибка Excel',number_format:'неоднозначный формат числа',
 ambiguous_number:'неоднозначное число',unsupported_cell:'неподдерживаемая ячейка',
};
function xlsxRowValidator(table:XlsxSheetTable,config:ImportConfig){
 const issues=new Map(table.issues.map(issue=>[issue.row+':'+issue.column,issue]));
 const mapped=Object.entries(config.mapping) as [ImportField,number][];
 return (number:number,row:readonly string[])=>{
  const kinds=table.kinds[number-1];if(!kinds||kinds.length!==row.length)throw new Error('Не удалось проверить типы ячеек XLSX.');
  for(const [field,column] of mapped){
   const kind=kinds[column],issue=issues.get(number+':'+(column+1));
   const location=issue?.address??xlsxColumn(column+1)+number;
   const prefix='XLSX '+location+' ('+FIELD_LABELS[field]+'): ';
   if(issue||kind==='issue')throw new Error(prefix+(issue?XLSX_ISSUES[issue.reason]:'неподтверждённое значение')+'. Исправьте или пропустите строку.');
   if(kind==='boolean'&&field!=='active')throw new Error(prefix+'логическое значение допустимо только для активности.');
   if(!['blank','text','number','zero-padded','boolean'].includes(kind)||(kind==='blank'&&row[column]!==''))throw new Error(prefix+'неподтверждённый тип ячейки.');
  }
 };
}
function xlsxColumn(column:number):string{
 let label='';while(column){column--;label=String.fromCharCode(65+column%26)+label;column=Math.floor(column/26);}return label;
}
export function previewDirectoryImport(snapshot:DirectoryImportSnapshot,source:DirectoryImportTable,rawConfig:ImportConfig):ImportPreview{
 const table=tableRows(source),config=checkConfig(rawConfig,snapshot.kind),offset=config.hasHeader?1:0,width=table[0]?.length??0;
 const validateRow=isXlsxTable(source)?xlsxRowValidator(source,config):undefined;
 if(config.mapping.name===undefined)throw new Error('Сопоставьте обязательное поле имени или названия.');
 if(!width||width>MAX_COLUMNS||table.length-offset<1||table.length-offset>MAX_ROWS||Object.values(config.mapping).some(column=>column>=width))throw new Error('Проверьте строки и сопоставление столбцов.');
 const rows:ImportPreviewRow[]=table.slice(offset).map((row,i)=>{
  const number=i+offset+1;
  try{
   if(row.length!==width||row.some(cell=>typeof cell!=='string'))throw new Error('Число столбцов не совпадает. Исключите строку или исправьте файл.');
   validateRow?.(number,row);
   const {entry,command}=rowValues(snapshot,config,row);
   return {number,entry,command,error:'',duplicates:[]};
  }catch(error){return {number,entry:null,command:null,error:error instanceof Error?error.message:'Некорректная строка.',duplicates:[]};}
 });
 const index=duplicateIndex(snapshot,rows);
 return {snapshot,rows:rows.map(row=>{
  if(!row.entry)return row;
  const matches=new Map<string,string>();
  for(const key of duplicateKeys(row.entry)){
   for(const match of index.get(key)??[]){
    if(match.key==='row:'+row.number)continue;
    matches.set(match.key,match.label);if(matches.size>=5)break;
   }
   if(matches.size>=5)break;
  }
  return {...row,duplicates:[...matches.values()]};
 })};
}
export function createAppendPlan(preview:ImportPreview,decisions:Readonly<Record<number,ImportDecision>>):DirectoryAppendPlan{
 const commands:DirectoryAppendCommand[]=[];
 for(const row of preview.rows){
  const decision=decisions[row.number]??(row.error||row.duplicates.length?null:'include');
  if(decision==='skip')continue;
  if(!row.command||row.error||(row.duplicates.length?decision!=='separate':decision!=='include'&&decision!=='separate'))throw new Error('Выберите действие для каждой ошибочной или совпадающей строки.');
  commands.push(row.command);
 }
 if(!commands.length)throw new Error('Выберите хотя бы одну строку для добавления.');
 return {snapshot:preview.snapshot,commands};
}
// Quoting alone does not neutralize spreadsheet formulas or leading zeroes.
function safeCell(raw:string,phone=false):string{
 const dangerous=/^[\s\u0000-\u001f]*[=+\-@＝＋－＠]/u.test(raw)||/^[\t\r\n]/u.test(raw);
 const value=raw&&(dangerous||phone)?"'"+raw:raw;
 return '"'+value.replace(/"/g,'""')+'"';
}
export function exportDirectoryCsv(kind:DirectoryKind,entries:readonly DirectoryEntry[]):string{
 const headers=kind==='client'?['Имя','Телефон','Другой контакт','Заметка']:['Название','Вид позиции','Единица','Активность','Себестоимость за единицу, ₽','Способ расчёта цены','Цена / наценка % / прибыль'];
 const lines=[headers.map(value=>safeCell(value)).join(';')];
 for(const entry of entries){
  const form=formFromDirectory(entry,'export');
  if(form.kind!==kind)throw new Error('Запись относится к другому справочнику.');
  const values=form.kind==='client'?[form.name,form.phone,form.contact,form.note]:[form.name,form.itemKind,form.unit,String(form.active),form.cost,form.priceMode,form.priceValue];
  lines.push(values.map((value,i)=>safeCell(value,kind==='client'&&i===1)).join(';'));
 }
 return '\ufeff'+lines.join('\r\n')+'\r\n';
}
