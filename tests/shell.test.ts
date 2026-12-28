import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createWorker } from '../scripts/build-shell.ts';

test('shell worker only intercepts its exact static asset paths and root navigation', () => {
  const handlers = new Map<string, (event: unknown)=>void>();
  const cached: string[] = [];
  const deleted: string[] = [];
  const cache = { addAll: async (assets: string[])=>{ cached.push(...assets); }, match: async (request: string)=>request };
  const ctx = { URL, self: { location: { origin:'https://example.test' }, addEventListener:(type: string, handler: (event:unknown)=>void)=>handlers.set(type,handler), clients:{claim:async()=>{}} },
    caches: { open: async()=>cache, keys:async()=>['bh-shell-old','bh-shell-abcdef','other'], delete:async(key:string)=>{deleted.push(key);} }, fetch: async()=>null };
  vm.runInNewContext(createWorker('abcdef',['/','/index.html','/assets/main.js','/manifest.webmanifest','/icon.svg']),ctx);
  let pending: Promise<unknown>|undefined;
  const waitUntil = (p:Promise<unknown>)=>{pending=p;};
  handlers.get('install')!({waitUntil});
  return pending!.then(async()=>{
    assert.deepEqual(cached,['/','/index.html','/assets/main.js','/manifest.webmanifest','/icon.svg']);
    handlers.get('activate')!({waitUntil});
    await pending;
    assert.deepEqual(deleted,['bh-shell-old']);
    function intercepted(url:string,method='GET',mode='cors'){
      let result:unknown;
      handlers.get('fetch')!({request:{url,method,mode},respondWith:(p:unknown)=>{result=p;}});
      return result!==undefined;
    }
    assert.ok(intercepted('https://example.test/assets/main.js'));
    assert.ok(intercepted('https://example.test/','GET','navigate'));
    assert.ok(!intercepted('https://example.test/api/orders'));
    assert.ok(!intercepted('https://example.test/assets/main.js?customer=1'));
    assert.ok(!intercepted('https://other.test/assets/main.js'));
    assert.ok(!intercepted('https://example.test/assets/main.js','POST'));
  });
});
