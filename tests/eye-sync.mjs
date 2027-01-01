import test from "node:test";
import assert from "node:assert/strict";
import {alignEye,parseEye,eyeEvents,eyeEvidence} from "../eye-sync.js";
import {chatSummary} from "../chat.js";
import {plan,profileAudit} from "../profile.js";
import {processRecord} from "../engine.js";

const csv=`type,time_ms,duration_ms,trigger,condition
blink,99500,20,,
SYNCTIME,100000,,1,
fixation,101000,120,,A
saccade,101130,40,,
fixation,101200,80,,B
blink,101500,80,,
fixation,103000,250,,A
SYNCTIME,105000,,2,
fixation,109950,10,,A
SYNCTIME,110000,,3,
blink,111000,20,,`;
const record={fs:100,channels:[new Float32Array(1200)],types:["EEG"],
  events:[1,6.001,11.002].map((onset,i)=>({onset,label:"S "+(i+1),triggerCode:String(i+1)}))};
const rows=parseEye(csv);
const sync=alignEye(rows,record);
const p={study:"eye",target:"eye",method:"observe",confirmed:true,eyeVerified:true,eyeSync:sync,window:[0,.5],band:[4,8],conditions:["A"],leads:[0]};

test("CSV and TSV fit clock offset and drift, scale durations, exclude extrapolation",()=>{
  assert.deepEqual(parseEye(csv.replaceAll(",","\t")),rows);
  assert.ok(sync.ok);
  assert.ok(Math.abs(sync.driftPpm-200)<1e-6);
  assert.ok(Math.abs(sync.offsetMs+99020)<1e-5);
  assert.ok(Math.abs(sync.events[0].onset-2.0002)<1e-8);
  assert.ok(Math.abs(sync.events[0].duration-.120024)<1e-8);
  assert.equal(sync.excluded,2);
  assert.deepEqual(parseEye('type,time_s,duration_s,condition\nEFIX,1.5,.2,"a,b"')[0],{type:"fixation",time:1.5,duration:.2,label:"a,b"});
});

test("bad order, mixed clocks, unmatched triggers and unreliable fits cannot fuse",async()=>{
  await assert.rejects(processRecord({record,config:{mode:"observe",profile:{...p,eyeVerified:false}}},()=>{}));
  assert.throws(()=>parseEye(csv.replace("duration_ms","duration_s")));
  assert.throws(()=>parseEye(csv.replace("101000","50000")));
  assert.throws(()=>alignEye(rows.filter(e=>e.trigger!=="1"),record));
  assert.throws(()=>alignEye(rows,{...record,events:record.events.slice(1)}));
  for(const triggers of [[1,6.1,11],[1,6.01,11.02],[1,6.008,11]]) {
    const bad=alignEye(rows,{...record,events:record.events.map((e,i)=>({...e,onset:triggers[i]}))});
    assert.equal(bad.ok,false);
    assert.deepEqual(bad.events,[]);
    await assert.rejects(processRecord({record,config:{mode:"observe",profile:{...p,eyeSync:bad}}},()=>{}));
  }
  assert.deepEqual(plan(record,{...p,eyeSync:null}).events,[]);
});

test("FRP uses fixations only, checks overlap across conditions and compares earlier processing",()=>{
  assert.deepEqual(eyeEvents(p).map(e=>[e.overlap,e.covered]),[[true,true],[false,true],[false,false]]);
  const {events}=plan(record,p);
  assert.equal(events.length,2);
  const original=[record.channels[0].slice()];
  original[0].fill(5,400,450);
  const byLead=[[{type:"blink",start:2.51,end:2.7}]];
  const eye=profileAudit(record,record.channels,p,events,{original,byLead}).eye;
  assert.equal(eye.overlapping,1);
  assert.equal(eye.incomplete,1);
  assert.equal(eye.isolated[0].complete,1);
  assert.equal(eye.isolated[0].waveformChangeRmsUv,5);
  assert.equal(eye.all[0].waveformChangeRmsUv,2.5);
  assert.equal(eye.blinkMatches[0].coincident,true);
  assert.equal(eyeEvidence(sync,[[]])[0].coincident,false);
  assert.equal(record.events.length,3);
});

test("API summary excludes eye clock, events and user labels",()=>{
  const config={mode:"observe",profile:{...p,conditions:["private"]}};
  const metrics={removed:0,profileAudit:{eye:{all:[{condition:"private"}]}}};
  const summary=chatSummary({},record,[{config,metrics}],record.channels,0,0,1);
  assert.deepEqual(summary.steps,[{method:"observe",changeRmsUv:0}]);
  assert.doesNotMatch(JSON.stringify(summary),/private|eyeSync|events|anchors|offsetMs/);
});
