import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cacheKey,clearQueryMemory,fetchOnce,previous,storedParams,rememberParams,RequestCancelledError,requestDisposition} from './queryMemory.ts';
test('canonical cache scope, in-flight coalescing, previous data retained after failure, empty results replace',async()=>{
 const s=()=>{}, t=()=>{}; const a=cacheKey('services','grades',{xn:2026,xq:2});assert.equal(a,cacheKey('services','grades',{xq:2,xn:2026}));assert.notEqual(a,cacheKey('services','grades',{xq:1,xn:2026}));const p=Promise.withResolvers();let runs=0;
 const first=fetchOnce(s,a,()=>{runs++;return p.promise});const joined=fetchOnce(s,a,()=>{throw new Error('duplicate')});assert.equal(first,joined);p.resolve(['fixture']);await joined;assert.equal(runs,1);assert.deepEqual(previous(s,a).value,['fixture']);assert.equal(previous(t,a),undefined);
 await assert.rejects(fetchOnce(s,a,async()=>{throw Error('offline')}));assert.deepEqual(previous(s,a).value,['fixture']);await fetchOnce(s,a,async()=>[]);assert.deepEqual(previous(s,a).value,[]);
});
test('clearing a scope cancels its old request and prevents cache resurrection',async()=>{
 const scope=()=>{};const pending=Promise.withResolvers();const old=fetchOnce(scope,'old',()=>pending.promise);
 clearQueryMemory(scope);pending.resolve('old-account');await assert.rejects(old,RequestCancelledError);
 assert.equal(previous(scope,'old'),undefined);
 await fetchOnce(scope,'new',async()=> 'new-account');assert.equal(previous(scope,'new').value,'new-account');
});
test('request policy distinguishes retryable, permanent and lifecycle failures',()=>{
 assert.equal(requestDisposition('network: 连接失败'),'retryable');
 assert.equal(requestDisposition('upstream-unavailable: 稍后重试'),'retryable');
 assert.equal(requestDisposition('invalid-args: 查询条件无效'),'permanent');
 assert.equal(requestDisposition('restricted: 当前版本不支持'),'permanent');
 assert.equal(requestDisposition('账号已切换，本次查询已取消。'),'cancelled');
});
test('clear discards late results, stored filters and prior snapshots; cache stays bounded',async()=>{
 const s=()=>{};rememberParams(s,'exams',{xn:2026,xq:1});const pending=Promise.withResolvers();const old=fetchOnce(s,'k',()=>pending.promise);clearQueryMemory(s);await fetchOnce(s,'k',async()=>22);pending.resolve(11);await assert.rejects(old,RequestCancelledError);assert.equal(previous(s,'k').value,22);assert.equal(storedParams(s,'exams'),undefined);for(let i=0;i<65;i++)await fetchOnce(s,`v${i}`,async()=>i);assert.equal(previous(s,'v0'),undefined);assert.equal(previous(s,'v64').value,64);
});
