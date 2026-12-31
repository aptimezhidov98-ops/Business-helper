/** Test DOM with the real production renderer's created elements and print
 * request, not a physical printer/browser. */
export function fakePrintWindow(){
 type Element={tag:string;textContent:string;className:string;children:Element[];style:{cssText:string};src?:string;complete?:boolean;append:(node:Element)=>void;prepend:(node:Element)=>void;replaceChildren:(...nodes:Element[])=>void};
 const element=(tag:string):Element=>{const children:Element[]=[];return {tag,textContent:'',className:'',children,style:{cssText:''},append(node){children.push(node);},prepend(node){children.unshift(node);},replaceChildren(...nodes){children.splice(0,children.length,...nodes);}};};
 const frames:{label:string;target:{title:string;head:Element;body:Element;createElement:(tag:string)=>Element;adoptNode:(node:Element)=>Element};printCalls:number;removed:number;focusCalls:number;after?:()=>void}[]=[];
 let throwPrint=false,decodeCalls=0,held=false,release=()=>{},gate=Promise.resolve();
 class Image{
  tag='img';src='';complete=false;naturalWidth=0;naturalHeight=0;alt='';style={cssText:''};textContent='';className='';children:Element[]=[];
  async decode(){decodeCalls++;if(held)await gate;this.complete=true;this.naturalWidth=2;this.naturalHeight=2;}
 }

 const window={
  Image,document:{createElement(tag:string){
    if(tag!=='iframe')throw Error('Outer UI must not be used for printing');
    const target={title:'',head:element('head'),body:element('body'),createElement:element,adoptNode:(node:Element)=>node};
    const observed={label:'',target,printCalls:0,removed:0,focusCalls:0,after:undefined as (()=>void)|undefined};
    frames.push(observed);
    return {get title(){return observed.label;},set title(v:string){observed.label=v;},style:{cssText:''},setAttribute(){},contentDocument:target,
      contentWindow:{addEventListener(name:string,cb:()=>void){if(name==='afterprint')observed.after=cb;},focus(){observed.focusCalls++;},print(){if(throwPrint)throw Error('Печать недоступна');observed.printCalls++;}},remove(){observed.removed++;}};
  },body:{append(){}}},
  setTimeout(){return 0;},addEventListener(){},removeEventListener(){},confirm(){return true;}
 };
 const text=(node:Element):string=>[node.textContent,...node.children.map(text)].filter(Boolean).join('\n');
 return {window,frames,text,failPrint(){throwPrint=true;},logoDecodes:()=>decodeCalls,holdLogo(){held=true;gate=new Promise<void>(ok=>{release=ok;});},releaseLogo(){held=false;release();}};
}
