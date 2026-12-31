/** Shared UI source transitions. XLSX is loaded only when selected or exported. */
import {CSV_MAX_BYTES,parseDirectoryTable,guessDelimiter,emptyImportConfig,proposeDirectoryMapping,tableRows,exportDirectoryCsv,type Delimiter,type ImportConfig} from './directory-csv.ts';
import type {DirectoryXlsx,XlsxSheetTable} from './directory-xlsx.ts';
import type {DirectoryKind} from './directory-store.ts';
import type {DirectoryEntry} from './directory-view.ts';

export type CsvSource={format:'csv';name:string;bytes:Uint8Array;delimiter:Delimiter|'';table:string[][]|null};
export type XlsxSource={format:'xlsx';name:string;workbook:DirectoryXlsx;sheet:string;table:XlsxSheetTable|null};
export type DirectoryTableSource=CsvSource|XlsxSource;
type Selection<S extends DirectoryTableSource|null=DirectoryTableSource>={source:S;config:ImportConfig;error:string};
const errorText=(error:unknown)=>error instanceof Error?error.message:'Не удалось прочитать таблицу.';

export function selectCsvDelimiter(source:CsvSource,delimiter:Delimiter|'',config:ImportConfig,keepMapping:boolean):Selection<CsvSource>{
 const next={...config,delimiter:delimiter||config.delimiter,hasHeader:null};
 const fresh={...source,delimiter,table:null};
 if(!delimiter)return {source:fresh,config:next,error:''};
 try{
  const table=parseDirectoryTable(source.bytes,delimiter);
  return {source:{...fresh,table},config:proposeDirectoryMapping(next,table[0],keepMapping),error:''};
 }catch(e){return {source:fresh,config:next,error:errorText(e)};}
}
export function selectDirectorySheet(source:XlsxSource,sheet:string,config:ImportConfig,keepMapping:boolean):Selection<XlsxSource>{
 const next={...config,hasHeader:null};
 const fresh={...source,sheet,table:null};
 if(!sheet)return {source:fresh,config:next,error:''};
 try{
  const table=source.workbook.readSheet(sheet);
  if(!table.rows[0]?.length)throw new Error('Выбранный лист XLSX пуст.');
  return {source:{...fresh,table},config:proposeDirectoryMapping(next,table.rows[0],keepMapping),error:''};
 }catch(e){return {source:fresh,config:next,error:errorText(e)};}
}
export async function openDirectoryTable(name:string,bytes:Uint8Array,config:ImportConfig,keepMapping:boolean):Promise<Selection>{
 if(bytes.byteLength>CSV_MAX_BYTES)throw new Error('Файл больше 2 МиБ.');
 const next=keepMapping?{...config,hasHeader:null}:emptyImportConfig(config.kind,';');
 if(/\.xlsx$/i.test(name)){
  const {openDirectoryXlsx}=await import('./directory-xlsx.ts'),workbook=await openDirectoryXlsx(bytes);
  const source:XlsxSource={format:'xlsx',name,workbook,sheet:'',table:null};
  return selectDirectorySheet(source,workbook.visibleSheets.length===1?workbook.visibleSheets[0]:'',next,keepMapping);
 }
 if(!/\.(?:csv|tsv)$/i.test(name))throw new Error('Выберите файл CSV, TSV или обычный XLSX.');
 const delimiter=keepMapping?next.delimiter:guessDelimiter(bytes);
 const source:CsvSource={format:'csv',name,bytes,delimiter:delimiter??'',table:null};
 if(delimiter===null)return {source,config:next,error:'Не удалось однозначно определить разделитель. Выберите его вручную.'};
 return selectCsvDelimiter(source,delimiter,next,keepMapping);
}
export function applyDirectoryTemplate(source:DirectoryTableSource|null,config:ImportConfig):Selection<DirectoryTableSource|null>{
 if(source?.format==='csv')return selectCsvDelimiter(source,config.delimiter,config,true);
 if(source?.format==='xlsx'){
  const next={...config,hasHeader:null};
  // Keep the selected sheet and its exact parsed metadata; only map indices.
  return {source,config:source.table?proposeDirectoryMapping(next,tableRows(source.table)[0],true):next,error:''};
 }
 return {source:null,config:{...config,hasHeader:null},error:''};
}
export type DirectoryDownload={name:string;type:string;data:string|Uint8Array<ArrayBuffer>};
export async function prepareDirectoryDownload(kind:DirectoryKind,entries:readonly DirectoryEntry[],format:'csv'|'xlsx'):Promise<DirectoryDownload>{
 const stem=kind==='client'?'clients':'catalog';
 if(format==='csv')return {name:stem+'.csv',type:'text/csv;charset=utf-8',data:exportDirectoryCsv(kind,entries)};
 const {exportDirectoryXlsx}=await import('./directory-xlsx.ts');
 return {name:stem+'.xlsx',type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',data:new Uint8Array(exportDirectoryXlsx(kind,entries))};
}
