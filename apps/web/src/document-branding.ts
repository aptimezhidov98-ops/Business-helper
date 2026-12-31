import {DOCUMENT_LOGO_MAX_BYTES,documentLogo,defaultDocumentTemplate,type DocumentLogo,type DocumentTemplate,type DocumentTemplateKind} from '../../../packages/domain/src/document-template.ts';

/** A compact, immutable projection for one document kind. Canonical heading
 * and independently calculated data remain outside seller-supplied text. */
export type DocumentBranding={readonly revision:number;readonly logo:DocumentLogo|null;readonly accent:string|null;readonly subtitle:string;readonly requisites:string;readonly extra:string};
export function documentBranding(businessId:string,kind:DocumentTemplateKind,template?:DocumentTemplate):DocumentBranding|undefined{
 if(!template)return undefined;
 if(template.businessId!==businessId||!Number.isSafeInteger(template.revision)||template.revision<0)throw new Error('Оформление относится к другому бизнесу.');
 if(template.revision===0){if(JSON.stringify(template)!==JSON.stringify(defaultDocumentTemplate(businessId)))throw new Error('Исходное оформление не подтверждено.');return undefined;}
 accentRgb(template.accent);const entry=template.documents[kind];if(!entry)throw new Error('Оформление документа не подтверждено.');
 return Object.freeze({revision:template.revision,logo:template.logo,accent:template.accent,subtitle:entry.subtitle,requisites:template.requisites,extra:entry.extra});
}
export function brandingFields(branding?:DocumentBranding):readonly {label:string;value:string|number}[]{
 return branding?[{label:'Версия оформления',value:branding.revision},...(branding.subtitle?[{label:'Дополнительный заголовок продавца',value:branding.subtitle}]:[]),...(branding.requisites?[{label:'Реквизиты продавца',value:branding.requisites}]:[]),...(branding.extra?[{label:'Дополнительный текст продавца',value:branding.extra}]:[])]:[];
}
export function brandingLines(branding?:DocumentBranding):string[]{return brandingFields(branding).map(field=>field.label+': '+field.value);}
export function sameDocumentTemplate(a?:DocumentTemplate,b?:DocumentTemplate):boolean{return JSON.stringify(a??null)===JSON.stringify(b??null);}
export function logoUrl(logo:DocumentLogo):string{return 'data:'+logo.mime+';base64,'+logo.data;}
export function accentRgb(color:string|null|undefined):[number,number,number]|null{
 if(!color)return null;if(!/^#[0-9a-f]{6}$/.test(color))throw new Error('Цвет оформления не подтверждён.');return [1,3,5].map(i=>parseInt(color.slice(i,i+2),16)) as [number,number,number];
}
function verifyDecoded(image:HTMLImageElement,logo:DocumentLogo){
 if(!image.complete||image.src!==logoUrl(logo)||image.naturalWidth!==logo.width||image.naturalHeight!==logo.height)throw new Error('Логотип не декодирован. Выберите другое изображение.');
}
/** Decode the local image before the final readonly source proof. The
 * original decoded element is adopted by the print frame, never loaded
 * again from an external URL. */
export async function prepareDocumentLogo(logo:DocumentLogo):Promise<HTMLImageElement>{
 const image=new window.Image();image.src=logoUrl(logo);
 try{await image.decode();verifyDecoded(image,logo);return image;}catch(e){throw new Error('Не удалось декодировать логотип. Выберите другое изображение.',{cause:e});}
}
export async function readDocumentLogo(file:File):Promise<DocumentLogo>{
 if(file.size<1||file.size>DOCUMENT_LOGO_MAX_BYTES)throw new Error('Логотип должен быть PNG/JPEG до 128 КиБ. Уменьшите изображение или выберите другое.');
 const raw=new Uint8Array(await file.arrayBuffer());let binary='';
 for(let i=0;i<raw.length;i+=0x8000)binary+=String.fromCharCode(...raw.subarray(i,i+0x8000));
 const logo=documentLogo(file.type,btoa(binary));await prepareDocumentLogo(logo);return logo;
}
export function attachPrintLogo(target:Document,branding:DocumentBranding|undefined,image:HTMLImageElement|null):void{
 if(!branding?.logo)return;
 if(!image)throw new Error('Логотип не подготовлен к печати.');verifyDecoded(image,branding.logo);
 const node=target.adoptNode(image);verifyDecoded(node,branding.logo);node.alt='Логотип';node.style.cssText='max-width:48mm;max-height:24mm;width:auto;height:auto;object-fit:contain;display:block;margin:0 0 4mm';target.body.prepend(node);
 // Recheck after adoption/insertion: no print request for a loading image.
 verifyDecoded(node,branding.logo);
}

export function attachPrintBranding(target:Document,branding:DocumentBranding|undefined,logo:HTMLImageElement|null):void{
 attachPrintLogo(target,branding,logo);
 if(branding?.accent){accentRgb(branding.accent);const line=target.createElement('div');line.style.cssText='height:2mm;margin:0 0 4mm;background:'+branding.accent;target.body.prepend(line);}
}
