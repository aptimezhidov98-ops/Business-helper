import {jsPDF} from 'jspdf';
import type {EstimateSnapshot,EstimateTotals} from '../../../packages/domain/src/estimate.ts';
import {formatMoney} from '../../../packages/domain/src/money.ts';
import type {KnownCost} from '../../../packages/domain/src/costing.ts';
import {formatQuantity} from './order-view.ts';
import {ESTIMATE_UNITS} from './estimate-view.ts';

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
const cost=(n:number|null)=>n===null?'Неизвестно':formatMoney(n);
const known=(value:KnownCost)=>cost(value.amount)+(value.amount===null?' — Известный подытог: '+formatMoney(value.knownSubtotal)+'; неизвестных ставок: '+value.unknownCount:'');
const totals=(value:EstimateTotals)=>['По расходу: '+known(value.consumption),'К закупке / работы: '+known(value.purchase)];
const percent=(value:number)=>{const whole=BigInt(value);return (whole/100n).toString()+','+(whole%100n).toString().padStart(2,'0');};
type TextPart={text:string;size?:number;accent?:boolean};
const plain=(text:string):TextPart=>({text});
/** Real, searchable PDF from the already-validated saved snapshot. All
 * arithmetic stays in the estimate domain; no prices are recalculated here. */
export function exportEstimatePdf(s:EstimateSnapshot,businessName:string,fontBytes:Uint8Array):Uint8Array{
 if(s.formatVersion!==2||s.kind!=='estimate'||!businessName.trim()||s.lines.length<1||s.lines.length>1000)throw new Error('Смета недоступна для PDF.');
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
 block([{text:'Смета материалов и работ',size:19,accent:true},{text:s.name,size:14},plain('Исполнитель: '+businessName),plain('Версия '+s.revision+' · Идентификатор: '+s.id),plain('Ориентировочная смета, не официальная проектно-сметная документация. Закупка округляется отдельно по каждой строке.')],4);
 section('Итоги сметы');
 block([{text:'Материалы',accent:true},...totals(s.result.materials).map(plain),{text:'Работы',accent:true},plain('Работы: '+known(s.result.labor.purchase)),plain('Всего по расходу с запасом и работам: '+known(s.result.consumption)),{text:'Итог сметы: закупка + работы — '+known(s.result.purchase),size:13,accent:true}],5);
 section('Материалы и работы по позициям');
 for(const [index,row] of s.lines.entries()){
  const unit=ESTIMATE_UNITS[row.unit],qty=(n:number)=>formatQuantity(n)+' '+unit;
  const parts:TextPart[]=[{text:(index+1)+'. '+row.zone+' · '+row.label+' · '+(row.kind==='material'?'Материал':'Работа'),accent:true},plain('Количество по норме: '+qty(row.quantityMilli))];
  if(row.kind==='material'){
   parts.push(plain('Запас: '+percent(row.reserveBasisPoints)+' % · С запасом: '+row.requiredQuantity.replace('.',',')+' '+unit));
   parts.push(plain('К закупке: '+qty(row.purchaseQuantityMilli)+(row.packageQuantityMilli===null?'':' · Упаковка: '+qty(row.packageQuantityMilli)+' · '+row.packages+' упак.')));
  }
  parts.push(plain('Ставка: '+cost(row.rate.amount)+' за '+qty(row.rate.basisQuantityMilli)));
  parts.push(plain(row.kind==='material'?'По расходу с запасом: '+cost(row.consumptionCost)+' · Закупка: '+cost(row.purchaseCost):'Работы: '+cost(row.purchaseCost)));
  block(parts,3);
 }
 section('Итоги по зонам');
 for(const zone of s.result.zones)block([{text:zone.zone,accent:true},...totals(zone).map(plain)],3);
 for(let i=1;i<=doc.getNumberOfPages();i++){doc.setPage(i);doc.setFontSize(9);doc.setTextColor(77,88,100);doc.text('Страница '+i+' из '+doc.getNumberOfPages(),margin,height-9);}
 const result=new Uint8Array(doc.output('arraybuffer'));
 if(result.length<1000||new TextDecoder().decode(result.subarray(0,5))!=='%PDF-')throw new Error('Не удалось сформировать PDF.');
 return result;
}
