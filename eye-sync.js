import {split} from "./text-eeg.js";

export const syncLimits={minAnchors:3,minSpanSec:5,maxPpm:500,maxErrorMs:5,maxLeaveOneOutMs:10};
const aliases={synctime:"sync",sync:"sync",trigger:"sync",fixation:"fixation",fix:"fixation",
  efix:"fixation",saccade:"saccade",sac:"saccade",esacc:"saccade",blink:"blink",eblink:"blink"};

export function parseEye(text) {
  const rows=text.replace(/^\uFEFF/,"").split(/\r?\n/);
  if(rows.length<2 || rows.length>100001) throw Error("rows");
  const sep=rows[0].includes("\t")?"\t":",";
  const keys=split(rows.shift(),sep).map(s=>s.toLowerCase());
  const clocks=keys.filter(k=>/^time_(ms|s)$/.test(k));
  if (new Set(keys).size!==keys.length || !keys.includes("type") || clocks.length!==1) throw Error("columns");
  const ms=clocks[0]==="time_ms",scale=ms ? .001 : 1;
  if(keys.includes(ms?"duration_s":"duration_ms")) throw Error("columns");
  let last=-Infinity;
  return rows.filter(r=>r.trim()).map(r=>{
    const cells=split(r,sep);
    if(cells.length!==keys.length) throw Error("columns");
    const get=k=>cells[keys.indexOf(k)]??"";
    const kind=get("type").toLowerCase();
    if(!Object.hasOwn(aliases,kind)) throw Error("type");
    const raw=get(clocks[0]), time=Number(raw)*scale;
    const duration=Number(get(ms?"duration_ms":"duration_s"))*scale;
    if(!raw || !Number.isFinite(time) || !Number.isFinite(duration) || duration<0 || time<last) throw Error("time");
    last=time;
    if(aliases[kind]==="sync") {
      if(!get("trigger")) throw Error("trigger");
      return {type:"sync",time,trigger:get("trigger")};
    }
    return {type:aliases[kind],time,duration,label:get("condition")||aliases[kind]};
  });
}

// Match codes exactly (including the BrainVision numeric triggerCode alias).
// Repeated codes need equal multiplicity and a unique chronological pairing.
export function alignEye(rows,record) {
  const sync=rows.filter(e=>e.type==="sync");
  const codes=new Set(sync.map(s=>s.trigger));
  const eeg=[];
  for(const e of record.events) {
    if (e.source==="New Segment" || e.onset<0 || e.onset>=record.channels[0].length/record.fs) continue;
    const hits=[...new Set([e.label,e.triggerCode].filter(x=>x!=null).map(String))].filter(k=>codes.has(k));
    if(hits.length>1) throw Error("ambiguous");
    if(hits.length) eeg.push({code:hits[0],t:e.onset});
  }
  const n=sync.length;
  if(n<syncLimits.minAnchors) throw Error("anchors");
  if(eeg.length!==n || sync.some((s,i)=>s.trigger!==eeg[i].code ||
    (i && (s.time<=sync[i-1].time || eeg[i].t<=eeg[i-1].t)))) throw Error("match");
  const mean=xs=>xs.reduce((s,v)=>s+v,0)/xs.length;
  const x=mean(sync.map(s=>s.time)),y=mean(eeg.map(s=>s.t));
  const xx=sync.reduce((v,s)=>v+(s.time-x)**2,0);
  const slope=sync.reduce((v,s,i)=>v+(s.time-x)*(eeg[i].t-y),0)/xx;
  const map=t=>y+slope*(t-x);
  const anchors=sync.map((s,i)=>{
    const errorMs=(map(s.time)-eeg[i].t)*1000;
    // Predicted error if this anchor had not participated in the fit.
    const leverage=1/n+(s.time-x)**2/xx;
    return {trigger:s.trigger,eyeSec:s.time,eegSec:eeg[i].t,errorMs,looMs:leverage<1?errorMs/(1-leverage):Infinity};
  });
  const spanSec=eeg.at(-1).t-eeg[0].t;
  const driftPpm=(slope-1)*1e6;
  const max=k=>anchors.reduce((v,a)=>Math.max(v,Math.abs(a[k])),0);
  const maxErrorMs=max("errorMs"),maxLeaveOneOutMs=max("looMs");
  const failures=[];
  if(spanSec<syncLimits.minSpanSec) failures.push("span");
  if(!(Math.abs(driftPpm)<=syncLimits.maxPpm)) failures.push("drift");
  if(!(maxErrorMs<=syncLimits.maxErrorMs && maxLeaveOneOutMs<=syncLimits.maxLeaveOneOutMs)) failures.push("residual");
  const events=[];
  let excluded=0;
  for(const r of rows) {
    if(r.type==="sync") continue;
    if(r.time<sync[0].time || r.time+r.duration>sync.at(-1).time) {excluded++;continue;}
    if(!failures.length) events.push({type:r.type,onset:map(r.time),duration:r.duration*slope,label:r.label});
  }
  if(!events.length && !failures.length) failures.push("coverage");
  return {version:"NC-SYNC-1",limits:syncLimits,ok:!failures.length,failures,anchors,spanSec,
    offsetMs:1000*map(0),driftPpm,maxErrorMs,maxLeaveOneOutMs,
    rmsMs:Math.sqrt(mean(anchors.map(a=>a.errorMs**2))),excluded,events};
}

// All fixations, including other conditions, can overlap the target response.
// Do not interpret range-edge trials with unknown neighboring gaze events.
export function eyeEvents(profile) {
  const sync=profile.eyeSync;
  if(!sync?.ok) return [];
  const fix=sync.events.filter(e=>e.type==="fixation");
  const selected=new Set(profile.conditions);
  const from=Math.min(-.2,profile.window[0]),to=profile.window[1];
  return fix.map((e,i)=>({...e,
    overlap:(i>0 && fix[i-1].onset+to>e.onset+from) || (i+1<fix.length && fix[i+1].onset+from<e.onset+to),
    covered:e.onset+from>=sync.anchors[0].eegSec && e.onset+to<=sync.anchors.at(-1).eegSec
  })).filter(e=>!selected.size || selected.has(e.label));
}

export function eyeEvidence(sync,byLead) {
  if(!sync?.ok) return [];
  const hits=byLead.flat().filter(e=>e.type==="blink").sort((a,b)=>a.start-b.start);
  let j=0;
  return sync.events.map((e,i)=>{
    if(e.type!=="blink") return null;
    while(j<hits.length && hits[j].end<e.onset) j++;
    return {index:i,coincident:j<hits.length && hits[j].start<=e.onset+e.duration};
  }).filter(Boolean);
}
