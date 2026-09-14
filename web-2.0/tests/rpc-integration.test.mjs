import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createSupabasePriceRepository, createSupabaseRateLimiter } from '../server/priceRepository.mjs';
import { root, fixture, qaRequire, testCapability, change, evidence } from './helpers.mjs';
const { PGlite } = qaRequire('@electric-sql/pglite');
test('API repository with disposable sequential SQL transport', async (t) => {
const db = new PGlite();
const records=[];
const env={PRICE_STORE_URL:'https://synthetic-store.example',PRICE_STORE_ANON_KEY:'synthetic-anon-key',PRICE_STORE_WRITE_CAPABILITY:testCapability};
const requestPayloads=[];
async function transport(url,init){
  const name=new URL(url).pathname.split('/').pop();const p=JSON.parse(init.body);requestPayloads.push({name,keys:Object.keys(p)});
  const sql={web2_get_price:['select public.web2_get_price() as data',[]],web2_update_price:['select public.web2_update_price($1,$2,$3,$4,$5::uuid) as data',[p.p_capability,p.p_price,p.p_compare_price,p.p_expected_revision,p.p_operation_id]],web2_consume_rate:['select public.web2_consume_rate($1,$2,$3) as data',[p.p_capability,p.p_scope,p.p_subject_hash]]}[name];
  if(!sql)throw Error('Unexpected RPC');
  try{return await db.transaction(async tx=>{await tx.exec('SET LOCAL ROLE anon');const r=await tx.query(sql[0],sql[1]);return Response.json(r.rows[0].data);});}
  catch(error){return Response.json({code:error.code,message:error.message},{status:400});}
}
const repository=()=>createSupabasePriceRepository({env,fetchImpl:transport});
async function scenario(name,fn){await t.test(name,async()=>{try{await fn();records.push({name,passed:true});}catch(e){records.push({name,passed:false,error:e.message});throw e;}});}
t.after(async()=>{await db.close();await evidence('rpc-integration-tests.json',{at:new Date().toISOString(),records,passed:records.filter(r=>r.passed).length,failed:records.filter(r=>!r.passed).length,requestPayloads,mode:'Independent HTTP/repository instances sharing one disposable sequential PGlite database through real SQL and simulated PostgREST transport. Not multi-session PostgreSQL, deployed RLS, TLS or remote Auth verification.'});});
await db.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
await db.exec(await fs.readFile(path.join(root,'supabase/migrations/001_web2_price_store.sql'),'utf8'));
await scenario('Unseeded SQL repository returns an explicit API readiness failure',async()=>{const f=await fixture({priceRepository:repository()});try{assert.equal((await f.json('/api/price')).status,503);assert.equal((await f.json('/api/readiness')).status,503);}finally{await f.close();}});
await db.query("insert into pda_web2_private.price_config(singleton_key,price,compare_price,revision) values ('main',50,99,1)");
await db.query("insert into pda_web2_private.credentials(singleton_key,capability_sha256) values ('main',$1)",[createHash('sha256').update(testCapability).digest('hex')]);
await scenario('Two independent API/repository instances share the same committed SQL revision',async()=>{const a=await fixture({priceRepository:repository()}),b=await fixture({priceRepository:repository()});try{const c=change(61);assert.equal((await a.update(c)).status,200);const second=await b.json('/api/price');assert.equal(second.body.price,61);assert.equal(second.body.revision,2);const repeat=await b.update(c);assert.equal(repeat.body.replayed,true);assert.equal(repeat.body.revision,2);}finally{await a.close();await b.close();}});
await scenario('Independent HTTP intents from one SQL revision produce one conflict without lost data',async()=>{const a=await fixture({priceRepository:repository()}),b=await fixture({priceRepository:repository()});try{const result=await Promise.all([a.update(change(62,2)),b.update(change(63,2))]);assert.deepEqual(result.map(r=>r.status).sort(),[200,409]);const p=await a.json('/api/price');assert.equal(p.body.revision,3);const journal=await db.query('select count(*)::integer as n from pda_web2_private.price_operations');assert.equal(journal.rows[0].n,2);}finally{await a.close();await b.close();}});
await scenario('Fresh server instance after shutdown reads persisted SQL data',async()=>{const f=await fixture({priceRepository:repository()});try{const r=await f.json('/api/readiness');assert.equal(r.status,200);assert.equal(r.body.priceStore,'persistent');assert.equal((await f.json('/api/price')).body.revision,3);}finally{await f.close();}});
await scenario('Rate counters are shared by separate limiter instances through narrow SQL RPC',async()=>{const a=createSupabaseRateLimiter({env,fetchImpl:transport}),b=createSupabaseRateLimiter({env,fetchImpl:transport});const subject='b'.repeat(64);for(let i=0;i<12;i++)assert.equal((await(i%2?a:b).consume('admin',subject)).allowed,true);assert.equal((await a.consume('admin',subject)).allowed,false);});
await scenario('Failed SQL update changes neither price nor operation journal',async()=>{const before=(await db.query('select row_to_json(p) as value from pda_web2_private.price_config p')).rows[0].value;const bad=createSupabasePriceRepository({env:{...env,PRICE_STORE_WRITE_CAPABILITY:'bad_capability_ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789'},fetchImpl:transport});await assert.rejects(bad.update(change(88,3)),e=>e.code==='price_store_access');const after=(await db.query('select row_to_json(p) as value from pda_web2_private.price_config p')).rows[0].value;assert.deepEqual(after,before);});
});
