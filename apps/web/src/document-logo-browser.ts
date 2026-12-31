import type {DocumentLogo} from '../../../packages/domain/src/document-template.ts';

export function logoUrl(logo:DocumentLogo):string{return 'data:'+logo.mime+';base64,'+logo.data;}
export function verifyDecoded(image:HTMLImageElement,logo:DocumentLogo){
 if(!image.complete||image.src!==logoUrl(logo)||image.naturalWidth!==logo.width||image.naturalHeight!==logo.height)throw new Error('Логотип не декодирован. Выберите другое изображение.');
}
/** Decode the local image before the final readonly source proof. The
 * original decoded element is adopted by the print frame, never loaded
 * again from an external URL. */
export async function prepareDocumentLogo(logo:DocumentLogo):Promise<HTMLImageElement>{
 const image=new window.Image();image.src=logoUrl(logo);
 try{await image.decode();verifyDecoded(image,logo);return image;}catch(e){throw new Error('Не удалось декодировать логотип. Выберите другое изображение.',{cause:e});}
}
