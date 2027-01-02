import {eyeEvents,eyeEvidence} from "./eye-sync.js";
import {bandPeak, resample, spectrum} from "./preservation.js";
import {rhythms} from "./rhythm.js";

export const presets={
  sleep:["睡眠","Sleep","慢波与纺锤波","Slow waves and spindles",.5,4,-.2,.8],
  erp:["清醒 / ERP","Awake / ERP","P3", "P3",1,4,.25,.5],
  rest:["静息态","Resting state","Alpha 峰与空间分布","Alpha peak and topography",8,13,-.2,.8],
  tf:["时频分析","Time–frequency","事件相关节律","Event-related rhythms",8,13,-.5,1],
  eye:["眼动联合 / FRP","Eye tracking / FRP","注视相关反应","Fixation-related responses",4,8,0,.5],
  custom:["自定义","Custom","自定义频带","Custom band",8,13,-.2,.8]
};

export function plan(record,p) {
  const reasons=[];
  const {fs,channels}=record;
  const targets=[p.study,p.target];
  const selected=new Set(p.conditions);
  const timed=targets.some(k=>["erp","tf","eye"].includes(k)) || p.conditions.length>0;
  const events=targets.includes("eye") ? eyeEvents(p).filter(e=>e.covered) : timed?record.events.filter(e=>e.source!=="New Segment" && (!selected.size || selected.has(e.label))):[];
  const method=p.method;
  if (method==="mix") {
    if (fs<125 || channels[0].length<8*fs) reasons.push("rate");
    if (targets.some(k=>["sleep","eye"].includes(k) || (p.recommended && k!=="erp"))) reasons.push("unvalidated");
    if (targets.includes("erp") && !p.validEOG.length) reasons.push("eog");
    if (timed && !events.some(e=>e.onset+Math.min(-.2,p.window[0])>=0 &&
      e.onset+p.window[1]<=channels[0].length/fs)) reasons.push("events");
  }
  if (method==="notch") {
    if (p.notchHz>=fs/2 || !p.mains.includes(p.notchHz)) reasons.push("mains");
    if (timed || (p.band[0]<=p.notchHz && p.band[1]>=p.notchHz)) reasons.push("global");
  }
  const mode=reasons.length?"observe":({mix:"auto",notch:"filter",observe:"observe"})[method];
  return {mode,reasons,events};
}

// Events are sorted on import. Include the pre-stimulus baseline and one
// native sample on both sides to protect against rounding at the taper.
export function profileBlock(e,p) {
  if (!p || e.type!=="blink") return;
  const times=p.times;
  let lo=0,hi=times.length;
  while (lo<hi) {
    const mid=(lo+hi)>>1;
    if (times[mid]+p.window[1]+1/p.fs<=e.start) lo=mid+1;
    else hi=mid;
  }
  if (lo<times.length && times[lo]+Math.min(-.2,p.window[0])-1/p.fs<e.end) return "profileWindow";
  if ((p.study==="erp" || p.target==="erp") && !(e.ocular?.paired && e.ocular.regional && e.ocular.refR>=.65 &&
      p.validEOG.includes(e.ocular.refIndex) && e.eyeEvent?.source===e.ocular.refIndex)) return "profileEOG";
}

export function bandPower(psd,band) {
  return psd.slice(Math.ceil(band[0]*4),Math.ceil(band[1]*4)).reduce((s,v)=>s+v,0);
}

export function profileGuard(p,before,after) {
  const a=bandPower(before,p.band),b=bandPower(after,p.band);
  const db=10*Math.log10((b+1e-10)/(a+1e-10));
  const fail=Math.abs(db)>1 || !Number.isFinite(db);
  if (p.study!=="rest" && p.target!=="rest") return {db,fail};
  const peak=bandPeak(before,[8,13])?.hz;
  const next=bandPeak(after,[8,13])?.hz;
  return {db,peak,next,fail:fail || (peak!=null && (next==null || Math.abs(peak-next)>.5))};
}

function epochs(record,clean,p,events) {
  const fs=record.fs, [a,b]=p.window.map(v=>Math.round(v*fs)),pre=Math.round(.2*fs);
  const groups=new Map();
  for (const e of events) {
    if (!groups.has(e.label)) groups.set(e.label,[]);
    groups.get(e.label).push(Math.round(e.onset*fs));
  }
  return Array.from(groups,([condition,all])=>{
    const valid=all.filter(i=>i>=Math.max(-a,pre) && i+b<=clean[0].length);
    const result={condition,total:all.length,complete:valid.length,retained:valid.length,completeFraction:valid.length/all.length,
      retainedFraction:valid.length?1:null};
    if (!valid.length) return result;
    if (events.length*(b-a+pre)*p.leads.length>50000000) return {...result,unassessed:"epoch workload limit"};
    function measure(signals) {
      const wave=new Float64Array(b-a);
      let mean=0,m2=0,n=0;
      for (const i of valid) {
        let amplitude=0;
        for (const ch of p.leads) {
          const x=signals[ch];
          let base=0;
          for (let j=i-pre;j<i;j++) base+=x[j]/pre;
          for (let j=a;j<b;j++) {
            const y=(x[i+j]-base)/p.leads.length;
            wave[j-a]+=y/valid.length;
            amplitude+=y;
          }
        }
        amplitude/=b-a;
        const d=amplitude-mean;
        mean+=d/++n;
        m2+=d*(amplitude-mean);
      }
      const max=wave.reduce((max,v)=>Math.max(max,v),-Infinity);
      const peak=wave.indexOf(max);
      return {wave,stats:{meanUv:mean,positivePeakUv:wave[peak],latencyMs:max>0?1000*(a+peak)/fs:null,
        smeUv:n>1?Math.sqrt(m2/(n*(n-1))):null}};
    }
    const x=measure(record.channels),y=measure(clean);
    const mse=x.wave.reduce((sum,v,i)=>sum+(v-y.wave[i])**2,0)/x.wave.length;
    return {...result,before:x.stats,after:y.stats,waveformChangeRmsUv:Math.sqrt(mse)};
  });
}

// Bounded, evenly spaced 8 s audit windows. Never use them as whole-night counts.
export function profileAudit(record,clean,p,events,eyeInput,checkDraft=false) {
  const {fs,channels,types}=record;
  const n=Math.round(fs*8),count=fs>=100?Math.min(8,Math.floor(clean[0].length/n)):0;
  const starts=Array.from({length:count},(_,i)=>Math.round(i*(clean[0].length-n)/Math.max(1,count-1)));
  const sleep=p.study==="sleep" || p.target==="sleep";
  // A composed plan is checked against its original input, not just the last stage.
  const reject = () => { throw Error("自定义方案未通过研究保护检查，已保留原样。"); };
  if (checkDraft) {
    if (!count) reject();
    let checked=0;
    for (const event of events) {
      const a=Math.max(checked,Math.floor((event.onset+Math.min(-.2,p.window[0]))*fs));
      const b=Math.ceil((event.onset+p.window[1])*fs);
      if (b<=a) continue;
      checked=b;
      if (types.some((type,ch)=>type==="EEG" && channels[ch].subarray(a,b).some((v,i)=>v!==clean[ch][a+i]))) reject();
    }
  }
  function measure(x) {
    const psd=new Float64Array(128);
    const counts={slow:0,spindle:0};
    for (const i of starts) {
      const segment=resample(x.subarray(i,i+n),fs);
      spectrum(segment).forEach((v,k)=>psd[k]+=v/count);
      if (sleep) for (const r of rhythms(segment)) if (r.type in counts) counts[r.type]++;
    }
    return {bandUv2:bandPower(psd,p.band),alphaHz:bandPeak(psd,[8,13])?.hz??null,
      ...(sleep?{deltaUv2:bandPower(psd,[.5,4]),sigmaUv2:bandPower(psd,[11,16]),...counts}:{})};
  }
  const spatial=count?p.leads.map(ch=>{
    const before=measure(channels[ch]);
    const same=starts.every(i=>channels[ch].subarray(i,i+n).every((v,j)=>v===clean[ch][i+j]));
    const after=same?before:measure(clean[ch]);
    if (checkDraft && !same) {
      if (sleep && (after.slow<before.slow || after.spindle<before.spindle)) reject();
      for (const i of starts) {
        const power=x=>spectrum(resample(x.subarray(i,i+n),fs));
        if (profileGuard(p,power(channels[ch]),power(clean[ch])).fail) reject();
      }
    }
    return {ch,before,after};
  }):[];
  const conditions=epochs(record,clean,p,events);
  const nonEEGIntact=types.every((t,i)=>t==="EEG" || channels[i].every((v,j)=>v===clean[i][j]));
  if (!nonEEGIntact || conditions.some(c=>c.waveformChangeRmsUv>0)) throw Error("Protected signals changed");
  let eye;
  if(p.eyeSync?.ok) {
    const reference={...record,channels:eyeInput?.original ?? channels};
    const isolated=events.filter(e=>!e.overlap);
    eye={
      blinkMatches:eyeEvidence(p.eyeSync,eyeInput?.byLead??[]),
      incomplete:eyeEvents(p).filter(e=>!e.covered).length,
      overlapping:events.length-isolated.length,
      comparison:eyeInput?.original?"imported-vs-current":"same-input",
      all:epochs(reference,clean,p,events),
      isolated:epochs(reference,clean,p,isolated)
    };
  }
  return {starts,spatial,conditions,nonEEGIntact,eye,
    unassessed:sleep?["K-complex","stage agreement"]:[]};
}
