import test from "node:test";
import assert from "node:assert/strict";
import {request} from "node:http";
import {intent,qcSummary,eventSummary,stepSummary,reportText,safePacket,explanations,selectReview} from "../copilot.js";
import {server,prioritize} from "../tools/copilot-server.mjs";

const record={name:"PRIVATE.edf",names:["PRIVATE","VEOG"],events:[{label:"PRIVATE"}],origin:998877,
  fs:200, types:["EEG","EOG"],channels:[Float32Array.of(5,7,3),Float32Array.of(8,9,1)],qc:[{flags:["PRIVATE"]},{}]};
const qc=qcSummary(record,{valid:[],excluded:[{name:"PRIVATE",reason:"疑似削顶"}]});
const policy={id:"NC-auto-Mix",denoiser:"NC-Mix-1 CNN-F",epoch:16,detector:"test",strengths:[25,50,75,100],nsrDb:0,maxChangeDb:3};
const row={type:"blink",reason:"rollback",outcome:"riskRollback",start:17.25,end:17.45,reference:{name:"PRIVATE",r:.7},
  attempts:[{strength:25,failed:["Delta"],db:{Delta:-6},backgroundDeltaDb:-4}]};
const group={ch:0,rows:[row],windows:[]};
const event=eventSummary({row,group,policy});
const packet=JSON.parse(JSON.stringify({task:"event",goal:"sleep",event,qc}));

test("questions and imported identifiers stay local. Unknown fields and numeric arrays fail closed",()=>{
  assert.deepEqual(intent("PRIVATE 我正在研究睡眠慢波"),{task:"advice",goal:"sleep"});
  assert.equal(intent("为什么 EOG 参考不可靠？").task,"advice");
  assert.equal(intent("为什么这段眼电没有去掉？").task,"event");
  assert.equal(intent("Methods and QC report").task,"report");
  assert.ok(safePacket(packet));
  assert.doesNotMatch(JSON.stringify(packet),/PRIVATE|17\.25|998877|channels|events|name/);
  assert.deepEqual(qc.eogExcluded,["clipped"]);
  for (const extra of [{question:"PRIVATE"},{channels:[1,2]},{event:{kind:"PRIVATE"}},{steps:[1,2,3]},{qc:{name:"PRIVATE"}}])
    assert.ok(!safePacket({...packet,...extra}));
});

test("distinguish a failed Delta check from a pre-inference rhythm conflict",()=>{
  const en=p=>explanations(p).map(l=>l[1]).join(" ");
  assert.match(en(packet),/failed the Delta/);
  assert.doesNotMatch(en(packet),/before reconstruction/);
  const early=en({...packet,event:{decision:"rhythm",rhythms:["slow"]}});
  assert.match(early,/before reconstruction/);
  assert.doesNotMatch(early,/Delta check/);
  const unrelated=en({...packet,event:{decision:"apply",attempts:[{failed:[],deltaDb:-5}]}});
  assert.doesNotMatch(unrelated,/failed the Delta/);
});

test("Methods measures sequential input differences, skips EOG, keeps times and IC detail local",()=>{
  const next={...record,channels:[Float32Array.of(5,4,3),Float32Array.of(1,2,3)]};
  const steps=[{record,config:{mode:"ica",exclude:[2],ecgChannel:"PRIVATE"}},
    {record:next,config:{mode:"auto"},log:{policy,groups:[group],skipped:[],ranges:[],changed:0,affected:0}}];
  const text=reportText(record,steps,next.channels,qc);
  assert.match(text,/\[0.005, 0.01\)/);
  assert.match(text,/No EEG samples changed/);
  assert.match(text,/NC-Mix-1 CNN-F/);
  assert.match(text,/Rolled-back segments, 1/);
  assert.doesNotMatch(text,/PRIVATE/);
  const data=JSON.parse(JSON.stringify({task:"report",goal:"ERP",steps:steps.map(stepSummary),qc}));
  assert.ok(safePacket(data));
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE|exclude":|0\.005/);
});

test("only grounded reply indices can appear in the interface",async()=>{
  const lines=explanations(packet);
  for (const ids of [[],[0,0],[999],[-1],[0.5],["99% preserved"],{action:"filter"}])
    assert.throws(()=>selectReview(ids,lines,true));
  const mock=async(url,opts)=>{
    assert.equal(url,"https://api.openai.com/v1/responses");
    assert.equal(opts.headers.Authorization,"Bearer MOCK");
    assert.equal(JSON.parse(opts.body).store,false);
    assert.doesNotMatch(opts.body,/PRIVATE|MOCK/);
    return Response.json({output:[{type:"message",content:[{type:"output_text",text:'{"ids":[0],"command":"adjust"}'}]}]});
  };
  assert.deepEqual(await prioritize(packet,"MOCK",mock),{ids:[0]});
  await assert.rejects(prioritize(packet,null,mock));
});

async function settingsInfo(app) {
  const html=await new Promise((resolve,reject)=>{
    const req=request({host:"127.0.0.1",port:app.address().port,headers:{host:"127.0.0.1:8787"}},res=>{
      let body="";
      res.on("data",chunk=>body+=chunk);
      res.on("end",()=>resolve(body));
    });
    req.on("error",reject);
    req.end();
  });
  return JSON.parse(decodeURIComponent(html.match(/name="nc-copilot" content="([^"]+)"/)[1]));
}

test("proxy rejects cross-origin posts and malformed summaries without calling the provider",async t=>{
  let calls=0;
  const app=server("MOCK",async()=>{calls++;return Response.json({error:"MOCK"},{status:500});});
  await new Promise(resolve=>app.listen(0,"127.0.0.1",resolve));
  t.after(()=>app.close());
  let info=await settingsInfo(app);
  assert.ok(!JSON.stringify(info).includes("MOCK"));
  function post(data,origin="http://127.0.0.1:8787",path="/api/copilot") {
    return new Promise((resolve,reject)=>{
      const req=request({host:"127.0.0.1",port:app.address().port,path,method:"POST",
        headers:{host:"127.0.0.1:8787",origin,"content-type":"application/json","x-nc-version":info.version}}, res=>{
        res.resume();resolve(res.statusCode);
      });
      req.on("error",reject);
      req.end(JSON.stringify(data));
    });
  }
  assert.equal(await post(packet,"https://example.org"),403);
  assert.equal(await post({...packet,filename:"PRIVATE"}),400);
  assert.equal(await post({...packet,question:"a".repeat(17000)}),413);
  assert.equal(await post({question:"why",history:[],summary:{...packet,steps:[],name:"PRIVATE"}},undefined,"/api/chat"),400);
  assert.equal(calls,0);
  assert.equal(await post(packet),502);
  assert.equal(calls,1);
  const edit=data=>post(data,undefined,"/api/settings");
  const next={action:"save",provider:"custom",model:"model",base:"https://example.org/v1"};
  assert.equal(await edit(next),400);
  assert.equal(await edit({...next,base:"http://example.org",key:"NEWSECRET"}),400);
  assert.equal(await edit({...next,key:"NEWSECRET"}),200);
  assert.equal(await post(packet),409);
  info=await settingsInfo(app);
  assert.equal(info.base,next.base);
  assert.ok(!JSON.stringify(info).includes("NEWSECRET"));
  assert.equal(await edit({action:"clear"}),200);
  assert.equal((await settingsInfo(app)).ready,false);
  assert.equal(calls,1);
});

test("environment keys stay on their provider and out of saved settings",async t=>{
  const calls=[];
  const app=server(null,async(url,opts)=>{
    calls.push([new URL(url).hostname,opts.headers.Authorization,JSON.parse(opts.body).max_tokens]);
    return Response.json({choices:[{message:{content:'{"ids":[0]}'}}]});
  },undefined,undefined,{DEEPSEEK_API_KEY:"SECRET1",GEMINI_API_KEY:"SECRET2",OPENROUTER_API_KEY:"SECRET3"});
  await new Promise(resolve=>app.listen(0,"127.0.0.1",resolve));
  t.after(()=>app.close());
  async function edit(provider,action="test",remember=false) {
    const info=await settingsInfo(app);
    assert.doesNotMatch(JSON.stringify(info),/SECRET/);
    return new Promise((resolve,reject)=>{
      const req=request({host:"127.0.0.1",port:app.address().port,path:"/api/settings",method:"POST",
        headers:{host:"127.0.0.1:8787",origin:"http://127.0.0.1:8787","content-type":"application/json","x-nc-version":info.version}},
        res=>{res.resume();resolve(res.statusCode);});
      req.on("error",reject);
      req.end(JSON.stringify({provider,action,remember,base:"https://example.org",model:"test",key:""}));
    });
  }
  assert.equal(await edit("deepseek","save",true),400);
  assert.equal(await edit("deepseek","save"),200);
  assert.equal(await edit("custom"),400);
  for(const p of ["deepseek","gemini","openrouter"]) assert.equal(await edit(p),200);
  assert.deepEqual(calls,[
    ["api.deepseek.com","Bearer SECRET1",64],
    ["generativelanguage.googleapis.com","Bearer SECRET2",64],
    ["openrouter.ai","Bearer SECRET3",64]
  ]);
});

import {chatSummary,safeChat} from "../chat.js";
import {chat} from "../tools/copilot-server.mjs";
import {bindChat} from "../chat-ui.js";

const inputs=[packet,{...record,channels:[Array(10).fill(3)]},
  [{config:{mode:"filter",highpassHz:1,lowpassHz:30},metrics:{removed:2}}],
  [Array(10).fill(1)],0,0,0.05];
const data={question:"Why?",history:[],summary:chatSummary(...inputs)};
test("chat sends selected evidence and window aggregates, never imported identifiers",async()=>{
  assert.ok(safeChat(data));
  assert.equal(data.summary.visibleEEG.differenceRmsUv,2);
  assert.equal(data.summary.steps[0].highpassHz,1);
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE|17\.25|998877|channels|events|name/);
  for(const extra of [{question:" "},{question:"a".repeat(601)},{history:[{role:"system"}]},{raw:[1,2]}])
    assert.equal(safeChat({...data,...extra}),false);
  for(const provider of ["openai","deepseek","gemini","openrouter","custom"]){
    const reply=await chat(data,{provider,key:"MOCK",model:"test",base:"https://example.org"},async(url,opts)=>{
      const body=JSON.parse(opts.body);
      assert.equal(body.response_format,undefined);
      assert.equal(body.text,undefined);
      assert.deepEqual(JSON.parse(body.input??body.messages[1].content),data);
      return Response.json(provider==="openai"?{output:[{type:"message",content:[{type:"output_text",text:"Rollback"}]}]}:{choices:[{message:{content:"Rollback"}}]});
    });
    assert.deepEqual(reply,{answer:"Rollback"});
  }
});

test("preview requires confirmation, editing invalidates it, follow-ups are bounded and reset",async t=>{
  const nodes={},$=id=>nodes[id]??={scrollIntoView(){}};
  const sent=[];
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    assert.equal(url,"/api/chat");
    sent.push(JSON.parse(opts.body));
    return Response.json({answer:"Answer"});
  });
  const reset=bindChat({$,t:s=>s,modal:new EventTarget(),api:{ready:true,version:"v"},summary:()=>inputs});
  $("query").value="first";
  $("ask").onclick();
  $("query").oninput();
  await $("submit").onclick();
  assert.equal(sent.length,0);
  for(const q of ["a","b","c","d"]){
    $("query").value=q;
    $("ask").onclick();
    const preview=JSON.parse($("payload").textContent);
    await $("submit").onclick();
    assert.deepEqual(sent.at(-1),preview);
  }
  assert.deepEqual(sent.at(-1).history.map(x=>x.question),["b","c"]);
  reset();
  assert.equal($("thread").textContent,"");
  $("query").value="new";
  $("ask").onclick();
  assert.deepEqual(JSON.parse($("payload").textContent).history,[]);
});
