'use strict';
// Standalone chart checks with a minimal DOM; no browser or source requests.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'..','hong-kong-property','market.js'),'utf8');
function render(rows,{partial=false,measure='rebased'}={}) {
 const nodes={}; const node=id=>nodes[id]??={innerHTML:'',textContent:'',value:'',checked:false};
 node('#trendEstate').value='fixture';node('#trendMeasure').value=measure;node('#showPartial').checked=partial;
 const t={id:'fixture',estate:'Fixture',source:'https://example.invalid',rows,fetchStatus:'ok',latestCompletedPeriod:rows.filter(r=>!r.partial).at(-1)?.period};
 const context={$:node,esc:String,num:String,pct:String,link:()=>'',formatPerArea:String,console,fixture:t};
 vm.runInNewContext(source+'\nlocalTrends={estates:[fixture]};renderLocalTrends();',context);
 return nodes;
}
function row(period,price=100,n=20,partial=false){return {period,sourceLabel:period,salePsf:price,transactions:n,partial,sampleCaution:n==null||n<10};}
const rows=[row('2021-09'),row('2026-03',110),row('2026-06',115),row('2026-09',120),row('2026-12',130,20,true)];
let out=render(rows);
assert.match(out['#localTrendPeriod'].textContent,/2021-09 → 2026-09/);
assert.doesNotMatch(out['#localTrendChart'].innerHTML,/2026-12|Q[1-4]|NaN/);
assert.equal((out['#localTrendChart'].innerHTML.match(/<circle /g)||[]).length,4);
assert.equal((out['#localTrendChart'].innerHTML.match(/stroke-width="2.4"/g)||[]).length,2,'do not connect the five-year gap');
out=render(rows,{partial:true});
assert.match(out['#localTrendChart'].innerHTML,/2026-12 PARTIAL/);
assert.match(out['#localTrendChart'].innerHTML,/stroke-dasharray="5 4"/);
out=render([row('2021-08'),row('2026-09',120)]);
assert.equal((out['#localTrendChart'].innerHTML.match(/<circle /g)||[]).length,0,'no nearby-month rebasing');
out=render([row('2021-09',100,9),row('2026-09',120)]);
assert.equal((out['#localTrendChart'].innerHTML.match(/<circle /g)||[]).length,0,'no weak baseline rebasing');
out=render([row('2026-12',130,20,true)]);
assert.match(out['#localTrendChart'].innerHTML,/No non-partial source observations/);
assert.doesNotMatch(out['#localTrendChart'].innerHTML,/NaN/);
console.log('Source-period frontend checks passed.');
