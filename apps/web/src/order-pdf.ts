import type {OrderDocument} from './order-document.ts';
import {renderDocumentPdf,loadPdfFont,type PdfGroup} from './document-pdf.ts';

export const loadOrderPdfFont=loadPdfFont;
/** Render the existing, customer-facing template verbatim. Version is
 * explicit in the PDF, but prices/payments are never recomputed here. */
export function exportOrderDocumentPdf(document:OrderDocument,fontBytes:Uint8Array):Uint8Array{
 if(!document.text||!document.title||!Number.isSafeInteger(document.revision)||document.revision<0)throw new Error('Документ заказа недоступен для PDF.');
 const [heading,...lines]=document.text.split('\n');
 if(heading!==document.title)throw new Error('Предпросмотр документа не подтверждён.');
 const groups:PdfGroup[]=[{kind:'block',parts:[{text:heading,size:19,accent:true},...(document.kind==='act'?[]:[{text:'Версия заказа: '+document.revision}])],gap:3}];
 for(const line of lines)groups.push({kind:'block',parts:[{text:line}],gap:0});
 return renderDocumentPdf(groups,document.title+' — версия '+document.revision,fontBytes,'Скопируйте текст или исправьте символ.');
}
