import assert from 'node:assert/strict';
import {r2Store,remoteDatabase} from './remote';
const names=['CLOUDFLARE_ACCOUNT_ID','D1_DATABASE_ID','CLOUDFLARE_D1_TOKEN','D1_WRITE_BUDGET','R2_BUCKET','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY','R2_BUCKET_BUDGET_BYTES'];const saved=Object.fromEntries(names.map(n=>[n,process.env[n]]));const original=globalThis.fetch;
try{
 Object.assign(process.env,{CLOUDFLARE_ACCOUNT_ID:'test-account',D1_DATABASE_ID:'test-database',CLOUDFLARE_D1_TOKEN:'test-only',D1_WRITE_BUDGET:'1000',R2_BUCKET:'test-archive',R2_ACCESS_KEY_ID:'test-only',R2_SECRET_ACCESS_KEY:'test-only',R2_BUCKET_BUDGET_BYTES:'1000'});
 let puts=0,queries=0,lastHeaders=new Headers();
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));if(url.hostname.endsWith('r2.cloudflarestorage.com')){
   assert(new Headers(init?.headers).get('authorization')?.startsWith('AWS4-HMAC-SHA256 '));
   if(url.searchParams.get('list-type')==='2')return new Response('<ListBucketResult><Contents><Key>old.bin</Key><Size>900</Size></Contents></ListBucketResult>');
   if(init?.method==='PUT'){lastHeaders=new Headers(init.headers);puts++;return new Response(null,{status:200,headers:{etag:'test-etag'}});}return new Response('bytes');
  }
  const body=JSON.parse(String(init?.body));queries++;
  if(body.sql?.startsWith('SELECT coalesce'))return Response.json({success:true,result:[{success:true,results:[{n:0}]}]});
  if(body.sql?.startsWith('INSERT INTO sync_usage'))return Response.json({success:true,result:[{success:true}]});
  assert(Array.isArray(body.batch));return Response.json({success:true,result:body.batch.map(()=>({success:true,results:[{n:1}],meta:{rows_written:1}}))});
 };
 const r2=r2Store();await assert.rejects(()=>r2('PUT','new.bin',new Uint8Array(101)),/r2_bucket_budget_reached/);assert.equal(puts,0);
 await r2('PUT','old.bin',new Uint8Array(50));await r2('PUT','new.bin',new Uint8Array(950));assert.equal(puts,2);await assert.rejects(()=>r2('PUT','more.bin',new Uint8Array(1)),/r2_bucket_budget_reached/);
 assert.deepEqual(await r2.list('old'),['old.bin']);await r2('PUT','old.bin',new Uint8Array(50),{ifMatch:'test-etag'});assert.equal(lastHeaders.get('if-match'),'test-etag');assert.equal(r2.etag('old.bin'),'test-etag');assert(lastHeaders.get('authorization')?.includes('SignedHeaders=host;if-match;'));
 // Transient faults retry with a fresh signature; 404 and conditional PUTs do not.
 const answer=globalThis.fetch;let calls=0,fault:()=>Response=()=>{throw new DOMException('timeout','TimeoutError');};const faulty=(times:number)=>{calls=0;globalThis.fetch=async(input,init)=>{if(new URL(String(input)).searchParams.get('list-type')==='2')return answer(input,init);return ++calls<=times?fault():answer(input,init);};};
 process.env.R2_BUCKET_BUDGET_BYTES='100000';const flaky=r2Store({retryDelayMs:1});
 faulty(2);assert.equal(new TextDecoder().decode(await flaky('GET','old.bin')),'bytes');assert.equal(calls,3);
 faulty(3);await assert.rejects(()=>flaky('GET','old.bin'),/timeout/);assert.equal(calls,3);
 fault=()=>new Response('',{status:500});faulty(1);await flaky('PUT','old.bin',new Uint8Array(5));assert.equal(calls,2);
 faulty(1);await assert.rejects(()=>flaky('PUT','old.bin',new Uint8Array(5),{ifMatch:'e'}),/HTTP 500/);assert.equal(calls,1);
 fault=()=>new Response('',{status:404});faulty(1);await assert.rejects(()=>flaky('GET','none'),/R2 GET HTTP 404/);assert.equal(calls,1);
 globalThis.fetch=answer;
 const db=remoteDatabase('test');assert.equal((await db.query('SELECT 1'))[0].n,1);await db.batch([{sql:'UPDATE example SET value=?',params:[1]}]);assert(queries>=5);
 console.log('D1_REMOTE_MOCK_PASS R2 budget includes existing objects; overwrite reservations; transient retry; D1 batch protocol. Not a real Cloudflare call.');
}finally{globalThis.fetch=original;for(const name of names){if(saved[name]===undefined)delete process.env[name];else process.env[name]=saved[name];}}
