import test from "node:test";
import assert from "node:assert/strict";
import {changedSources} from "../lib/impact";
import {extract,needsCheck} from "../lib/evidence";
import {type Job,type Row} from "../lib/ledger";
test("A correction propagates through reuse and does not affect unrelated records",()=>{
 const rows=[{id:"one",stage:"Released",data:{}},{id:"two",stage:"Released",data:{reused:"one"}},{id:"fix",stage:"Draft",data:{previous:"one"}}] as Row[];
 const target={reused:"two"} as Job;
 assert.deepEqual(changedSources(target,rows),[]);
 rows[2].stage="Released";
 assert.deepEqual(changedSources(target,rows),["one"]);
 assert.deepEqual(changedSources({} as Job,rows),[]);
});
test("Fields use individual scores and preserve the review thresholds",()=>{
 const r=extract(["2026-04-01 to 2027-03-31","total 4300 L"],1,{},{"total 4300 L":.83});
 const checks=needsCheck({files:[{reading:r,id:"x"}]} as Job);
 assert.deepEqual(checks.map(c=>c.id),["x.litres"]);
});
test("Corrections propagate through converted reuse without following unrelated units",()=>{
 const rows=[
  {id:"one",stage:"Released",data:{fuel:"Diesel",unit:"t"}},
  {id:"two",stage:"Released",data:{fuel:"Diesel",unit:"t",reused:"one"}},
  {id:"fix",stage:"Released",data:{previous:"one"}},
 ] as Row[];
 assert.deepEqual(changedSources({fuel:"Diesel",unit:"kg",reused:"two"} as Job,rows),["one"]);
 assert.deepEqual(changedSources({fuel:"Diesel",unit:"L",reused:"two"} as Job,rows),[]);
 rows[1].data.reused="two";
 assert.deepEqual(changedSources({fuel:"Diesel",unit:"kg",reused:"two"} as Job,rows),[]);
});
