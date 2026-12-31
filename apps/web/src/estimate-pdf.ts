import type {DocumentHistory} from './document-history.ts';
import type {DocumentTemplate} from '../../../packages/domain/src/document-template.ts';
import type {EstimateSnapshot} from '../../../packages/domain/src/estimate.ts';
import {buildEstimateDocument} from './estimate-document.ts';
import {renderDocumentPdf,loadPdfFont} from './document-pdf.ts';

export const loadEstimatePdfFont=loadPdfFont;
/** The estimate's accepted content and physical layout are unchanged. */
export function exportEstimatePdf(s:EstimateSnapshot,businessName:string,fontBytes:Uint8Array,template?:DocumentTemplate,history?:DocumentHistory):Uint8Array{
 if(s.formatVersion!==2||s.kind!=='estimate'||!businessName.trim()||s.lines.length<1||s.lines.length>1000)throw new Error('Смета недоступна для PDF.');
 const document=buildEstimateDocument(s,businessName,template,history);
 return renderDocumentPdf(document.groups,'Смета — версия '+s.revision,fontBytes,'Сохраните XLSX или исправьте символ.',document.branding);
}
