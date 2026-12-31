import assert from 'node:assert/strict';
/** Validate emitted jsPDF's actual uncompressed text and ToUnicode map;
 * a general-purpose independent PDF reader is also exercised outside this portable test. */
export function readPdfText(raw:Uint8Array){
 assert.ok(raw instanceof Uint8Array&&raw.byteLength>1000);
 const document=Buffer.from(raw).toString('latin1');
 assert.match(document,/^%PDF-1\.[3-7]/);assert.match(document,/\/FontFile2\b/);assert.match(document,/\/ToUnicode\b/);
 const crossref=Number(document.match(/startxref\s+(\d+)\s+%%EOF/)?.[1]);assert.ok(crossref>0&&document.slice(crossref,crossref+4)==='xref');
 assert.doesNotMatch(document,/\/JavaScript\b|\/OpenAction\s+<<|\/EmbeddedFiles\b/);
 const pages=(document.match(/\/Type \/Page\b/g)??[]).length;assert.ok(pages>0);
 const map=new Map<string,string>();
 for(const block of document.matchAll(/\d+\s+beginbfchar\s+([\s\S]*?)endbfchar/g))for(const m of block[1].matchAll(/<([0-9a-f]{4})>\s*<([0-9a-f]+)>/gi)){
  let value='';for(let i=0;i<m[2].length;i+=4)value+=String.fromCharCode(parseInt(m[2].slice(i,i+4),16));map.set(m[1].toLowerCase(),value);
 }
 assert.ok(map.size>0,'Missing embedded Unicode map');
 const text:string[]=[];
 for(const m of document.matchAll(/<([0-9a-f]+)>\s+Tj\b/gi)){
  assert.equal(m[1].length%4,0);let line='';for(let i=0;i<m[1].length;i+=4){const glyph=m[1].slice(i,i+4).toLowerCase();assert.ok(map.has(glyph),'Unmapped glyph in PDF text: '+glyph);line+=map.get(glyph);}text.push(line);
 }
 return {pages,text:text.join('\n')};
}
