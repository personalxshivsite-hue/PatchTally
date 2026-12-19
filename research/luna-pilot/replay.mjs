import {evaluate} from './grade.mjs'
const tasks=[]
for(let i=1;i<=3;i++){
 const [a,b]=await Promise.all(['a','b'].map(async arm=>evaluate(await import('./'+arm+i+'.mjs'))))
 for(const [index,name] of ['merge','retry','chunks'].entries()){
  const run=checks=>({status:checks.every(Boolean)?'accepted':'failed',attempts:[{tokens:null,reviewSeconds:null,costMicros:null}]})
  tasks.push({id:name+'-'+i,baseline:run(a[index]),candidate:run(b[index])})
 }
}
console.log(JSON.stringify({version:1,synthetic:false,commit:'luna-pilot-v1',environment:'codex-cloud',evaluator:'node-assert-v1',baseline:'direct',candidate:'self-test',tasks},null,2))
