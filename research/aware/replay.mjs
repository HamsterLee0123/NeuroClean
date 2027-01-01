import {readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {inspect} from "../../quality.js";
import {checkEOG} from "../../eog-regression.js";
import {processRecord} from "../../engine.js";
import {scanChannel,sharedEvents} from "../../detector.js";
import {plan} from "../../profile.js";
import {deepDenoise} from "../../preservation.js";
import {mix} from "../../model/mix.js";

const root=process.argv[2];
const lock=JSON.parse(readFileSync("research/aware/lock.json"));
if(createHash("sha256").update(readFileSync("model/mix.js")).digest("hex")!==lock.mixSHA256) throw Error("Weights changed");
const {names,events,fs}=JSON.parse(readFileSync(root+".json"));
const bytes=readFileSync(root+".bin");
const data=new Float32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4);
if(fs===100) {
  if(data.length%3000) throw Error("Incomplete epoch");
  const out=data.slice();
  for(let i=0;i<data.length;i+=3000)
    out.set(deepDenoise(data.subarray(i,i+3000),100,{mode:"F",strength:100},mix.models),i);
  writeFileSync(root+".mix",out);
} else {
  const n=data.length/names.length;
  const channels=names.map((_,i)=>data.subarray(i*n,(i+1)*n));
  const record=inspect({channels,names,events,fs,units:names.map(()=>"μV")});
  const warnings=[];
  const byLead=channels.map((x,i)=>{
    if(record.types[i]!=="EEG") return [];
    const {events,muscleWarning}=scanChannel(x,fs);
    if(muscleWarning!=null) warnings.push({channel:i,muscleCoverage:muscleWarning});
    return events;
  });
  const scan={byLead,warnings,events:sharedEvents(byLead,record)};
  const profile={version:"NC-RP-1",confirmed:true,study:"erp",target:"erp",method:"mix",conditions:[],
    window:lock.erp.window,band:[1,4],validEOG:checkEOG(record).valid,leads:[names.indexOf("Pz")]};
  for(const name of ["A","B"]) {
    const {mode,reasons}=plan(record,profile);
    const config=name==="A"?{mode:"auto"}:{mode,profile};
    const result=await processRecord({config,record,scan},()=>{});
    const dest=root+"."+name;
    const rows=(result.log?.groups??[]).flatMap(g=>g.rows.map(({start,end,reason,strength})=>({ch:g.ch,start,end,reason,strength})));
    const buf=new Float32Array(data.length);
    result.clean.forEach((x,i)=>buf.set(x,i*n));
    writeFileSync(dest,buf);
    writeFileSync(dest+".json",JSON.stringify({mode:config.mode,reasons:name==="A"?[]:reasons,rows}));
  }
}
