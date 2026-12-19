import assert from 'node:assert/strict'
const groups = [
 [m=>assert.deepEqual(m.merge([[3,6],[0,3],[2,5],[9,9]]),[[0,6]]),m=>assert.deepEqual(m.merge([[2,1],[-3,-1],[-1,0],[4,5]]),[[-3,0],[4,5]]),m=>assert.deepEqual(m.merge(Object.freeze([Object.freeze([5,9]),Object.freeze([1,6])])),[[1,9]]),m=>assert.deepEqual(m.merge([]),[])],
 ...[],
 [m=>assert.equal(m.retry(' 0 ',0),0),m=>assert.equal(m.retry('12.5',0),null),m=>assert.equal(m.retry('Wed, 01 Jan 2025 00:00:00 GMT',1735689599876),124),m=>assert.equal(m.retry('Thu, 01 Jan 2025 00:00:00 GMT',0),null),m=>assert.equal(m.retry('9'.repeat(500),0),60000),m=>assert.equal(m.retry(null,0),null),m=>assert.equal(m.retry('-1',0),null)],
 [m=>assert.deepEqual(m.chunks('😀a中z',4),['😀','a中','z']),m=>assert.deepEqual(m.chunks('',1),[]),m=>assert.throws(()=>m.chunks('😀',3),RangeError),m=>assert.deepEqual(m.chunks('aéé',3),['aé','é'])]
]
export function evaluate(m){return groups.map(g=>g.map(test=>{try{test(m);return true}catch{return false}}))}
