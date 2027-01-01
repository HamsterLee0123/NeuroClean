// Offline, one eight-second context at a time. No injected target enters selection.
import {autoClean, centered, nsr, effect, contextCheck, ocularAxis, background} from "../../auto-clean.js";
import {scanChannel,sharedEvents} from "../../detector.js";
import {mix} from "../../model/mix.js";
import {deepDenoise,resample,spectrum,bandPeak} from "../../preservation.js";
import {stft,rhythms} from "../../rhythm.js";
import {fitICA} from "../../fastica.js";
import {checkEOG,fitEOG} from "../../eog-regression.js";
import {qualityAt} from "../../quality.js";
import {correlation} from "../../joint.js";
import {bandPower,profileBlock} from "../../profile.js";

export const modes={rest:[8,13],erp:[1,4],tf:[8,13]};
const dot=(x,y)=>x.reduce((s,v,i)=>s+v*y[i],0);
const rms=x=>Math.sqrt(dot(x,x)/x.length);
const db=(x,y)=>10*Math.log10((y+1e-10)/(x+1e-10));

export function fitControls(fit,input) {
  const eeg=fit.types.flatMap((t,i)=>t==="EEG"?[i]:[]);
  const v=fit.types.indexOf("EOG"),h=fit.types.indexOf("ECG");
  const available={},errors={};
  if (!checkEOG(fit).valid.includes(v)) return {available,errors:{ICA:"EOG QC",OLS:"EOG QC"}};
  const ols=fitEOG(fit);
  if (ols.indices.length) {
    // The regression basis is fitted on a separate segment. Recover the
    // scalar gain of this one-reference OLS for application to unseen data.
    const u=centered(fit.channels[v]);
    const eye=centered(input.channels[v]);
    available.OLS=eeg.map(i=>{
      const x=fit.channels[i], y=ols.correct(x,i);
      const gain=dot(x.map((s,k)=>s-y[k]),u)/dot(u,u);
      return eye.map(s=>s*gain);
    });
  } else errors.OLS="No independent basis";
  try {
    const ica=fitICA({eeg:eeg.map(i=>fit.channels[i]),fs:fit.fs,eog:fit.channels[v],ecg:fit.channels[h]});
    const k=ica.scores.eog?.map((r,i)=>({i,r:Math.abs(r)}))
      .filter(({i,r})=>r>=.4 && Math.abs(ica.scores.ecg?.[i]??0)<.3 &&
        Math.abs(ica.mixing[0][i])+Math.abs(ica.mixing[1][i])>Math.abs(ica.mixing.at(-1)[i])+Math.abs(ica.mixing.at(-2)[i]))
      .sort((a,b)=>b.r-a.r)[0]?.i;
    if (k==null) errors.ICA="No eligible IC";
    else {
      const source=Float64Array.from(input.channels[0],(_,j)=>eeg.reduce((s,ch,i)=>s+input.channels[ch][j]*ica.unmix[k][i],ica.bias[k]));
      available.ICA=ica.mixing.map(row=>source.map(s=>row[k]*s));
      return {available,errors,ic:k};
    }
  } catch (e) {errors.ICA=e.message;}
  return {available,errors};
}

export function masked(raw,residual,a,b,fs,alpha) {
  const out=raw.slice();
  if (!alpha) return out;
  const fade=Math.max(1,Math.round(.05*fs));
  for(let j=a;j<b;j++) {
    const m=.5-.5*Math.cos(Math.PI*Math.min(1,(j-a)/fade,(b-1-j)/fade));
    out[j]-=alpha*m*residual[j];
  }
  return out;
}

export async function candidates(record,controls,offset=0) {
  const {channels,fs}=record;
  if (channels[0].length!==8*fs || fs<125) throw Error("Requires a native 8 s Mix-compatible context");
  const warnings=[];
  const byLead=record.types.map((t,i)=>{
    if(t!=="EEG") return [];
    const {events,muscleWarning}=scanChannel(channels[i],fs);
    if(muscleWarning!=null) warnings.push({channel:i,muscleCoverage:muscleWarning});
    return events;
  });
  const scan={byLead,events:sharedEvents(byLead,record),warnings};
  const baseline=await autoClean(record,scan,()=>{});
  const refs=checkEOG(record).valid;
  const ecg=record.types.indexOf("ECG");
  const leads=[];
  for(const ch of [0,1]) {
    const raw=channels[ch], analysis=centered(raw), x=resample(analysis,fs);
    const options=[],blocked={};
    const rows=baseline.log.groups.filter(g=>g.ch===ch).flatMap(g=>g.rows).filter(e=>e.type==="blink");
    let mixResidual;
    for(const e of rows) {
      const axis=ocularAxis(e,channels,fs);
      const reason=!["apply","rollback","rhythm","weak"].includes(e.reason)?e.reason:
        !axis || !refs.includes(e.eyeEvent.source)?"reference":!e.ocular.paired?"frontal":null;
      if (reason) {blocked[reason]=(blocked[reason]??0)+1;continue;}
      const {first:a,end:b}=axis;
      const pos=Math.max(0,Math.min(6,Math.round((e.start+e.end)/2-1)))*fs;
      const before=nsr(raw,fs,pos)?.eog;
      const frames=stft(x),original=rhythms(x,frames);
      const cleanDelta=y=>bandPower(spectrum(resample(centered(background(y,0,[axis])),fs)),[1,4]);
      const p=spectrum(x),d=cleanDelta(raw);
      if (!mixResidual) {
        const f=deepDenoise(analysis,fs,{mode:"F",strength:100},mix.models);
        mixResidual=analysis.map((v,i)=>v-f[i]);
      }
      const residuals={MixF:mixResidual};
      for(const [key,waves] of Object.entries(controls.available)) residuals[key]=waves[ch].subarray(offset,offset+raw.length);
      const protectedWindow=profileBlock(e,{times:record.events.map(v=>v.onset),window:[.25,.5],fs,study:"tf"});
      const erp=profileBlock(e,{times:[],window:[.25,.5],fs,study:"erp",validEOG:refs});
      const trials=[];
      for(const [method,residual] of Object.entries(residuals)) for(const alpha of [.25,.5,.75,1]) {
        const z=masked(raw,residual,a,b,fs,alpha);
        const change=raw.slice(a,b).map((v,i)=>v-z[a+i]);
        const gain=dot(change,axis.axis)/axis.energy;
        const offAxis=rms(change.map((v,i)=>v-gain*axis.axis[i]))/Math.max(1e-8,rms(centered(raw.subarray(a,b))));
        const check=effect(raw,z,fs,a,b,e,channels,0,axis);
        const y=resample(centered(z),fs),q=spectrum(y);
        const backgroundDeltaDb=db(d,cleanDelta(z));
        const guard=contextCheck(x,y,original,frames,backgroundDeltaDb);
        const fail=[...check.failed,...guard.failed];
        const after=nsr(z,fs,pos)?.eog;
        if (!Number.isFinite(before)||before<0||!Number.isFinite(after)||after>=before) fail.push("TCN");
        if(qualityAt(record.qc[ch],pos/fs,pos/fs+2)>1) fail.push("QC");
        const cardiacR=ecg>=0?correlation(change,channels[ecg].subarray(a,b),0,b-a):null;
        if(Math.abs(cardiacR)>=.4) fail.push("ECG");
        const ratio=check.projection?.[0]>0?check.projection[1]/check.projection[0]:null;
        const peak=bandPeak(p,[8,13])?.hz, next=bandPeak(q,[8,13])?.hz;
        const shift=peak==null?0:next==null?null:Math.abs(peak-next);
        trials.push({method,alpha,ratio,projection:check.projection,changeUv:rms(change),offAxis,
          reference:check.reference,backgroundDeltaDb,rhythms:guard.rhythms,highChange:check.highChange,
          bandDb:db(bandPower(p,[8,13]),bandPower(q,[8,13])),shift,cardiacR,fail,after,z});
      }
      options.push({a,b,old:e.reason,conflict:e.rhythms??[],protectedWindow,erp,before,trials});
    }
    leads.push({raw,baseline:baseline.clean[ch],options,blocked,detected:rows.length});
  }
  return leads;
}

export function failures(event,c,rule,early=false) {
  const failed=c.fail.slice();
  if (early && event.conflict.length) failed.push("earlyRhythm");
  if (!(c.ratio!=null && c.ratio<=1-rule.gain)) failed.push("benefit");
  if (!(c.offAxis<=rule.offAxis) || !(c.changeUv>0)) failed.push("distortion");
  if (rule.mode==="erp" && event.erp) failed.push("ERP");
  if (rule.mode!=="rest" && event.protectedWindow) failed.push("protected");
  if (rule.mode!=="erp" && !(Math.abs(c.bandDb)<=rule.bandDb)) failed.push("band");
  if (rule.mode==="rest" && !(c.shift!=null && c.shift<=.5)) failed.push("alpha");
  return [...new Set(failed)];
}

// Conservative cap: one local edit per lead/context; compare gain in µV
// over the same union of events, rather than ratios from different events.
export function choose(lead,rule,early=false) {
  let best={method:"original",alpha:0,z:lead.raw,changeUv:0,benefit:0};
  if (!Object.hasOwn(modes,rule.mode)) return {...best,reason:"unvalidated"};
  for(const event of lead.options) for(const c of event.trials) {
    if(failures(event,c,rule,early).length) continue;
    const benefit=c.projection[0]-c.projection[1];
    if(benefit>best.benefit || (benefit===best.benefit && c.changeUv<best.changeUv))
      best={...c,benefit,a:event.a,b:event.b,old:event.old};
  }
  if (!best.alpha) best.reason=lead.options.length?"guard":lead.detected?"evidence":"no detection";
  return best;
}
