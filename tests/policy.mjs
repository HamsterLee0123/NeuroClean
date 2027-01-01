import test from "node:test";
import assert from "node:assert/strict";
import {masked,choose} from "../research/policy/policy.mjs";

const raw=new Float32Array(100).fill(8);
const trial={method:"MixF",alpha:.5,ratio:.6,projection:[10,6],offAxis:.1,changeUv:2,bandDb:.2,shift:0,fail:[],
  z:masked(raw,raw,10,90,200,.5)};
const rule={mode:"rest",gain:.2,offAxis:.25,bandDb:.5};
const lead={raw,options:[{conflict:["slow"],a:10,b:90,trials:[trial]}]};

test("taper and zero strength preserve boundaries and source",()=>{
  assert.deepEqual(masked(raw,raw,10,90,200,0),raw);
  assert.ok(raw.every(x=>x===8));
  assert.ok(trial.z.every((v,i)=>i<=10 || i>=89?v===8:v<8));
  assert.equal(trial.z[50],4);
});

test("rhythm timing ablation permits assessment but retains morphology and profile vetoes",()=>{
  assert.equal(choose(lead,rule,true).z,raw);
  assert.equal(choose(lead,rule).z,trial.z);
  const check=(event,c,mode="rest")=>choose({raw,options:[{...lead.options[0],...event,trials:[{...trial,...c}]}]},{...rule,mode});
  for(const c of [{fail:["morphology"]},{ratio:null},{ratio:.95},{offAxis:.26},{shift:null},{bandDb:1}])
    assert.equal(check({},c).z,raw);
  assert.equal(check({protectedWindow:"profileWindow"},{},"tf").z,raw);
  assert.equal(check({erp:"profileEOG"},{},"erp").z,raw);
  assert.equal(check({},{},"sleep").reason,"unvalidated");
  assert.equal(choose({raw,options:[],detected:1},rule).reason,"evidence");
});

test("minimize residual within constraints, breaking ties by RMS",()=>{
  const trials=[trial,{...trial,method:"ICA",changeUv:1},{...trial,method:"OLS",ratio:.5,projection:[10,5]}];
  const select=()=>choose({raw,options:[{...lead.options[0],trials}]},rule);
  assert.equal(select().method,"OLS");
  trials[2].fail=["TCN"];
  assert.equal(select().method,"ICA");
});
