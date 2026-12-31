/** Ask the browser to print an isolated document, never the surrounding app.
 * A returned call is only a request; it does not prove a printer ran. */
export function printLocalDocument(title:string,frameTitle:string,css:string,render:(target:Document)=>void):void{
 const frame=window.document.createElement('iframe');
 frame.title=frameTitle;frame.setAttribute('aria-hidden','true');frame.style.cssText='position:fixed;left:-10000px;top:0;width:1px;height:1px;border:0;';
 window.document.body.append(frame);
 let removed=false;const cleanup=()=>{if(!removed){removed=true;frame.remove();}};
 try{
  const target=frame.contentDocument,printer=frame.contentWindow;
  if(!target||!printer||typeof printer.print!=='function')throw new Error('Печать недоступна в этом браузере.');
  target.title=title;
  const style=target.createElement('style');style.textContent=css;target.head.append(style);
  render(target);
  printer.addEventListener('afterprint',cleanup,{once:true});
  // Some browser providers omit afterprint. Preserve the frame through preview.
  window.setTimeout(cleanup,120000);
  printer.focus();printer.print();
 }catch(e){cleanup();throw e;}
}
