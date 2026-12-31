import {historyLines,type DocumentHistory} from './document-history.ts';
import type {DocumentTemplate} from '../../../packages/domain/src/document-template.ts';
import {documentBranding,brandingLines,attachPrintBranding,type DocumentBranding} from './document-branding.ts';
import type {EstimateSnapshot,EstimateTotals} from '../../../packages/domain/src/estimate.ts';
import {formatMoney} from '../../../packages/domain/src/money.ts';
import type {KnownCost} from '../../../packages/domain/src/costing.ts';
import {formatQuantity} from './order-view.ts';
import {ESTIMATE_UNITS} from './estimate-view.ts';
import {printLocalDocument} from './print-document.ts';
import type {PdfPart,PdfGroup} from './document-pdf.ts';

const cost=(n:number|null)=>n===null?'Неизвестно':formatMoney(n);
const known=(value:KnownCost)=>cost(value.amount)+(value.amount===null?' — Известный подытог: '+formatMoney(value.knownSubtotal)+'; неизвестных ставок: '+value.unknownCount:'');
const totals=(value:EstimateTotals)=>['По расходу: '+known(value.consumption),'К закупке / работы: '+known(value.purchase)];
const percent=(value:number)=>{const whole=BigInt(value);return (whole/100n).toString()+','+(whole%100n).toString().padStart(2,'0');};
const plain=(text:string):PdfPart=>({text});

/** The PDF export and browser print use one saved-document content model.
 * Arithmetic and revision data come only from the validated snapshot. */
export function buildEstimateDocument(s:EstimateSnapshot,businessName:string,template?:DocumentTemplate,history?:DocumentHistory):{title:string;groups:PdfGroup[];branding?:DocumentBranding}{
 if(s.formatVersion!==2||s.kind!=='estimate'||!businessName.trim()||s.lines.length<1||s.lines.length>1000)throw new Error('Смета недоступна для документа.');
 const branding=documentBranding(s.businessId,'estimate',template),groups:PdfGroup[]=[];
 const block=(parts:readonly PdfPart[],gap?:number)=>{groups.push({kind:'block',parts,gap});};
 const section=(title:string)=>{groups.push({kind:'section',title});};
 block([{text:'Смета материалов и работ',size:19,accent:true},{text:s.name,size:14},plain('Исполнитель: '+businessName),plain('Версия '+s.revision+' · Идентификатор: '+s.id),...brandingLines(branding).map(plain),...historyLines(history).map(plain),plain('Ориентировочная смета, не официальная проектно-сметная документация. Закупка округляется отдельно по каждой строке.')],4);
 section('Итоги сметы');
 block([{text:'Материалы',accent:true},...totals(s.result.materials).map(plain),{text:'Работы',accent:true},plain('Работы: '+known(s.result.labor.purchase)),plain('Всего по расходу с запасом и работам: '+known(s.result.consumption)),{text:'Итог сметы: закупка + работы — '+known(s.result.purchase),size:13,accent:true}],5);
 section('Материалы и работы по позициям');
 for(const [index,row] of s.lines.entries()){
  const unit=ESTIMATE_UNITS[row.unit],qty=(n:number)=>formatQuantity(n)+' '+unit;
  const parts:PdfPart[]=[{text:(index+1)+'. '+row.zone+' · '+row.label+' · '+(row.kind==='material'?'Материал':'Работа'),accent:true},plain('Количество по норме: '+qty(row.quantityMilli))];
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
 return {title:'Смета — '+s.name+' — версия '+s.revision,groups,...(branding?{branding}:{})};
}

const PRINT_CSS='@page{size:A4;margin:16mm}body{margin:0;color:#182635;background:white;font:11pt/1.4 system-ui,sans-serif}main{width:auto}h1,h2,p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}h1{font-size:19pt}h2{font-size:14pt;break-after:avoid-page;page-break-after:avoid}h2,.accent{color:#163b67}p.large{font-size:13pt}.print-block{margin:0 0 3mm;break-inside:avoid-page;page-break-inside:avoid}section+ h2{margin-top:4mm}';

export function printEstimateDocument(s:EstimateSnapshot,businessName:string,template?:DocumentTemplate,logo:HTMLImageElement|null=null,history?:DocumentHistory):void{
 const document=buildEstimateDocument(s,businessName,template,history);
 printLocalDocument(document.title,'Печатная смета',PRINT_CSS,target=>{
  const main=target.createElement('main');
  for(const group of document.groups){
   if(group.kind==='section'){const heading=target.createElement('h2');heading.textContent=group.title;main.append(heading);continue;}
   const section=target.createElement('section');section.className='print-block';
   for(const part of group.parts){
    const text=target.createElement(part.size===19?'h1':part.size===14?'h2':'p');
    text.className=[part.accent?'accent':'',part.size===13?'large':''].filter(Boolean).join(' ');
    text.textContent=part.text;section.append(text);
   }
   main.append(section);
  }
  target.body.replaceChildren(main);attachPrintBranding(target,document.branding,logo);
 });
}
