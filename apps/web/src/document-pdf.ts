import {accentRgb,logoUrl,type DocumentBranding} from './document-branding.ts';
import {jsPDF} from 'jspdf';

export type PdfPart={text:string;size?:number;accent?:boolean};
export type PdfGroup={kind:'section';title:string}|{kind:'block';parts:readonly PdfPart[];gap?:number};

const FONT='NotoSans-Regular.ttf';
/** A local build asset, also included in the offline shell. No external font
 * endpoint, customer data or rendering server is involved. */
export async function loadPdfFont():Promise<Uint8Array>{
 const response=await fetch(new URL('./assets/NotoSans-Regular.ttf',import.meta.url));
 if(!response.ok)throw new Error('Не удалось загрузить локальный шрифт PDF.');
 const bytes=new Uint8Array(await response.arrayBuffer());
 if(!bytes.length)throw new Error('Локальный шрифт PDF недоступен.');
 return bytes;
}
function base64(bytes:Uint8Array){
 let binary='';for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(binary);
}
/** Shared local A4 renderer. Content comes from the already-validated
 * document formatter, not from HTML, network, or mutable business state. */
export function renderDocumentPdf(groups:readonly PdfGroup[],pageHeader:string,fontBytes:Uint8Array,unsupportedHint:string,branding?:DocumentBranding):Uint8Array{
 const doc=new jsPDF({orientation:'portrait',unit:'mm',format:'a4',putOnlyUsedFonts:true,compress:false});
 doc.addFileToVFS(FONT,base64(fontBytes));doc.addFont(FONT,'NotoSans','normal');doc.setFont('NotoSans','normal');
 const font=doc.getFont().metadata as {characterToGlyph?:(code:number)=>number};
 if(typeof font.characterToGlyph!=='function')throw new Error('Локальный шрифт PDF не поддерживает Unicode.');
 // jsPDF's TTF text encoder uses UTF-16 code units. Fail explicitly for
 // absent/non-BMP glyphs rather than silently dropping a name or symbol.
 function checked(text:string){
  const normalized=text.replace(/\r\n?/g,'\n').replace(/\t/g,'    ');
  for(const ch of normalized){const cp=ch.codePointAt(0)!;if(ch!=='\n'&&(cp>0xffff||!font.characterToGlyph!(cp)))throw new Error('PDF-шрифт не поддерживает символ U+'+cp.toString(16).toUpperCase()+'. '+unsupportedHint);}
  return normalized;
 }
 const width=doc.internal.pageSize.getWidth(),height=doc.internal.pageSize.getHeight(),margin=16,contentWidth=width-2*margin,bottom=height-18;
 const chosenAccent=accentRgb(branding?.accent);
 // The selected color is always visible as a decorative bar; light colors
 // do not make factual text or the canonical heading illegible on white.
 const luminance=chosenAccent?.reduce((sum,c,i)=>{const s=c/255;return sum+[0.2126,0.7152,0.0722][i]*(s<=0.04045?s/12.92:((s+0.055)/1.055)**2.4);},0)??0;
 const accent:[number,number,number]=chosenAccent&&1.05/(luminance+0.05)>=4.5?chosenAccent:[22,59,103];
 let y=margin;
 if(chosenAccent){doc.setFillColor(...chosenAccent);doc.rect(margin,y,contentWidth,1.5,'F');y+=4;}
 if(branding?.logo){const logo=branding.logo,source=logoUrl(logo);
  try{const properties=doc.getImageProperties(source);if(properties.width!==logo.width||properties.height!==logo.height)throw new Error('Размер изображения изменился.');
   const factor=Math.min(48/logo.width,24/logo.height),w=logo.width*factor,h=logo.height*factor;
   doc.addImage(source,logo.mime==='image/png'?'PNG':'JPEG',margin,y,w,h);y+=h+4;
  }catch(e){throw new Error('Не удалось вставить локальный логотип в PDF.',{cause:e});}
 }
 function newPage(){
  doc.addPage();y=margin;doc.setFontSize(10);doc.setTextColor(43,60,78);doc.text(pageHeader,margin,y);y+=7;
 }
 function block(parts:readonly PdfPart[],gap=3){
  const lines=parts.flatMap(part=>{
   const size=part.size??10;doc.setFontSize(size);
   const wrapped=doc.splitTextToSize(checked(part.text),contentWidth) as string[];
   return wrapped.map(text=>({text,size,accent:!!part.accent,advance:size*0.43+0.9}));
  });
  const required=lines.reduce((n,line)=>n+line.advance,0);
  if(y+required>bottom&&required<=bottom-margin-7)newPage();
  for(const line of lines){
   if(y+line.advance>bottom)newPage();
   doc.setFontSize(line.size);if(line.accent)doc.setTextColor(...accent);else doc.setTextColor(24,38,53);
   doc.text(line.text,margin,y);y+=line.advance;
  }
  y+=gap;
 }
 function section(title:string){
  if(y+18>bottom)newPage();block([{text:title,size:13,accent:true}],1);
 }
 for(const group of groups){if(group.kind==='section')section(group.title);else block(group.parts,group.gap);}
 for(let i=1;i<=doc.getNumberOfPages();i++){doc.setPage(i);doc.setFontSize(9);doc.setTextColor(77,88,100);doc.text('Страница '+i+' из '+doc.getNumberOfPages(),margin,height-9);}
 const result=new Uint8Array(doc.output('arraybuffer'));
 if(result.length<1000||new TextDecoder().decode(result.subarray(0,5))!=='%PDF-')throw new Error('Не удалось сформировать PDF.');
 return result;
}
