import {jsPDF} from 'jspdf';
import type {EstimateSnapshot} from '../../../packages/domain/src/estimate.ts';
import {buildEstimateDocument,type TextPart} from './estimate-document.ts';

const FONT='NotoSans-Regular.ttf';
/** A local build asset, also included in the offline shell. No external font
 * endpoint, customer data or rendering server is involved. */
export async function loadEstimatePdfFont():Promise<Uint8Array>{
 const response=await fetch(new URL('./assets/NotoSans-Regular.ttf',import.meta.url));
 if(!response.ok)throw new Error('Не удалось загрузить локальный шрифт PDF.');
 const bytes=new Uint8Array(await response.arrayBuffer());
 if(!bytes.length)throw new Error('Локальный шрифт PDF недоступен.');
 return bytes;
}
function base64(bytes:Uint8Array){
 let binary='';for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(binary);
}
/** Real, searchable PDF from the already-validated saved snapshot. All
 * arithmetic stays in the estimate domain; no prices are recalculated here. */
export function exportEstimatePdf(s:EstimateSnapshot,businessName:string,fontBytes:Uint8Array):Uint8Array{
 if(s.formatVersion!==2||s.kind!=='estimate'||!businessName.trim()||s.lines.length<1||s.lines.length>1000)throw new Error('Смета недоступна для PDF.');
 const document=buildEstimateDocument(s,businessName);
 const doc=new jsPDF({orientation:'portrait',unit:'mm',format:'a4',putOnlyUsedFonts:true,compress:false});
 doc.addFileToVFS(FONT,base64(fontBytes));doc.addFont(FONT,'NotoSans','normal');doc.setFont('NotoSans','normal');
 const font=doc.getFont().metadata as {characterToGlyph?:(code:number)=>number};
 if(typeof font.characterToGlyph!=='function')throw new Error('Локальный шрифт PDF не поддерживает Unicode.');
 // jsPDF's TTF text encoder uses UTF-16 code units. Fail explicitly for
 // absent/non-BMP glyphs rather than silently dropping a name or symbol.
 function checked(text:string){
  const normalized=text.replace(/\r\n?/g,'\n').replace(/\t/g,'    ');
  for(const ch of normalized){const cp=ch.codePointAt(0)!;if(ch!=='\n'&&(cp>0xffff||!font.characterToGlyph!(cp)))throw new Error('PDF-шрифт не поддерживает символ U+'+cp.toString(16).toUpperCase()+'. Сохраните XLSX или исправьте символ.');}
  return normalized;
 }
 const width=doc.internal.pageSize.getWidth(),height=doc.internal.pageSize.getHeight(),margin=16,contentWidth=width-2*margin,bottom=height-18;
 let y=margin;
 function newPage(){
  doc.addPage();y=margin;doc.setFontSize(10);doc.setTextColor(43,60,78);doc.text('Смета — версия '+s.revision,margin,y);y+=7;
 }
 function block(parts:readonly TextPart[],gap=3){
  const lines=parts.flatMap(part=>{
   const size=part.size??10;doc.setFontSize(size);
   const wrapped=doc.splitTextToSize(checked(part.text),contentWidth) as string[];
   return wrapped.map(text=>({text,size,accent:!!part.accent,advance:size*0.43+0.9}));
  });
  const required=lines.reduce((n,line)=>n+line.advance,0);
  if(y+required>bottom&&required<=bottom-margin-7)newPage();
  for(const line of lines){
   if(y+line.advance>bottom)newPage();
   doc.setFontSize(line.size);if(line.accent)doc.setTextColor(22,59,103);else doc.setTextColor(24,38,53);
   doc.text(line.text,margin,y);y+=line.advance;
  }
  y+=gap;
 }
 function section(title:string){
  if(y+18>bottom)newPage();block([{text:title,size:13,accent:true}],1);
 }
 for(const group of document.groups){if(group.kind==='section')section(group.title);else block(group.parts,group.gap);}
 for(let i=1;i<=doc.getNumberOfPages();i++){doc.setPage(i);doc.setFontSize(9);doc.setTextColor(77,88,100);doc.text('Страница '+i+' из '+doc.getNumberOfPages(),margin,height-9);}
 const result=new Uint8Array(doc.output('arraybuffer'));
 if(result.length<1000||new TextDecoder().decode(result.subarray(0,5))!=='%PDF-')throw new Error('Не удалось сформировать PDF.');
 return result;
}
