import test from "node:test";
import assert from "node:assert/strict";
import {localGoal,draft,validObjective} from "../research-draft.js";
import {suggest} from "../tools/copilot-server.mjs";

test("intent yields a preset only, uncertain objectives require review",()=>{
  for(const [s,g] of [["我想研究睡眠中的慢波与记忆巩固。","nrem"],["FRP","eye"],["P300","erp"],["alpha","rest"],["sleep and ERP","custom"],["unknown","custom"]])
    assert.equal(localGoal(s),g);
  const plan=draft("nrem","LLM");
  assert.equal(plan.study,"sleep");
  assert.match(plan.measures,/density/);
  assert.match(plan.protect,/spindles/);
  assert.ok(!("method" in plan || "strength" in plan));
  assert.throws(()=>draft("apply","LLM"));
});

test("profile request includes only the approved objective and accepts one allowlisted choice",async()=>{
  const input={objective:"slow waves"};
  const config={model:"test",provider:"openai",base:"https://example.org",key:"test"};
  const call=reply=>suggest(input,config,async(url,options)=>{
    assert.deepEqual(JSON.parse(JSON.parse(options.body).input),input);
    return {ok:true,json:async()=>({output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(reply)}]}]})};
  });
  assert.deepEqual(await call({ids:[0]}),{goal:"nrem"});
  for(const val of [{ids:[0],strength:100},{ids:[-1]},{ids:[9]},{ids:[1,2]},{ids:["0"]}]) await assert.rejects(call(val));
  for(const val of [{...input,eeg:[0]},{objective:" "},{objective:"a".repeat(301)}]) assert.ok(!validObjective(val));
});
