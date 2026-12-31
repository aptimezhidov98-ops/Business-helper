import type {PurchaseDocument} from './purchase-document.ts';
import {renderDocumentPdf,loadPdfFont,type PdfGroup} from './document-pdf.ts';
export const loadPurchasePdfFont=loadPdfFont;
export function exportPurchaseDocumentPdf(document:PurchaseDocument,fontBytes:Uint8Array):Uint8Array{
 const [heading,...lines]=document.text.split('\n');if(!heading||heading!==document.title)throw new Error('Предпросмотр списка к закупке не подтверждён.');
 const groups:PdfGroup[]=[{kind:'block',parts:[{text:heading,size:19,accent:true}],gap:3}];
 for(const line of lines)groups.push({kind:'block',parts:[{text:line}],gap:0});
 return renderDocumentPdf(groups,document.title,fontBytes,'Исправьте символ или используйте печать / XLSX.',document.branding);
}
