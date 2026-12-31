// Research only. Reuse private pure checks without forking the production algorithm.
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inspect, qualityAt } from '../../quality.js';
import { scanChannel } from '../../detector.js';
import { fitEOG } from '../../eog-regression.js';
import { correlation, trace } from '../../joint.js';
import { deepDenoise, resample, powers } from '../../preservation.js';
import { mix } from '../../model/mix.js';
import { rhythms, stft } from '../../rhythm.js';

const url = new URL('../../auto-clean.js',import.meta.url);
const source = readFileSync(url,'utf8');
if (createHash('sha256').update(source).digest('hex') !== '6843b313a08800437862ef04236a5068d92518bfbb15e76ae6c94c811040a172')
  throw Error('Unfrozen guard');
const hook = registerHooks({load(id,ctx,next) {
  return id === url.href ? {shortCircuit:true,format:'module',
    source:source+'\nexport {effect, centered, nsr, contextCheck, ocularAxis, background};'} : next(id,ctx);
}});
const {autoClean,effect,centered,nsr,contextCheck,ocularAxis,background} = await import(url);
hook.deregister();
const config = JSON.parse(readFileSync(new URL('protocol.json', import.meta.url)));
const sum2 = x => x.reduce((s,v)=>s+v*v,0);
const max = x => x.reduce((s,v)=>Math.max(s,Math.abs(v)),0);
const mean = x => x.reduce((s,v)=>s+v,0)/x.length;

export function residual(x,fs,mode='F'){
  const u = centered(x);
  const z = deepDenoise(u,fs,{mode,strength:100},mix.models);
  return u.map((v,i)=>v-z[i]);
}
export function mask(n,intervals,fs){
  const m=new Float64Array(n), fade=Math.round(.05*fs);
  for(const [a,b] of intervals)
    for(let i=a;i<b;i++)
      m[i]=Math.max(m[i],.5-.5*Math.cos(Math.PI*Math.min(1,(i-a)/fade,(b-1-i)/fade)));
  return m;
}
export function apply(x,r,m,t){
  return x.map((v,i)=>v-t*m[i]*r[i]);
}

export async function block(channels,fs,names,oracle){
  const x=channels[0], n=x.length, now=()=>performance.now();
  const record=inspect({channels,fs,names,units:names.map(()=>'μV')});
  const ms={}, out={}, meta={ms,events:[]};
  let t=now();
  const reg=fitEOG(record);
  meta.reg=reg.report;
  if(reg.indices.length) out.G1=reg.correct(x,0);
  ms.G1=now()-t;
  t=now();
  out.G3=apply(x,residual(x,fs,'T'),new Float64Array(n).fill(1),1);
  ms.G3=now()-t;
  t=now();
  const r=residual(x,fs);
  out.G4=apply(x,r,new Float64Array(n).fill(1),1);
  ms.G4=now()-t;
  if(oracle){
    t=now();
    out.G5=apply(x,r,mask(n,oracle,fs),1);
    ms.G5=now()-t;
  }
  if(fs<125) return {out,meta};
  t=now();
  const warnings=[];
  const byLead=channels.map((y,i)=>{
    if(record.types[i]!=='EEG') return [];
    const {events,muscleWarning}=scanChannel(y,fs);
    if(muscleWarning!=null) warnings.push({channel:i,muscleCoverage:muscleWarning});
    return events;
  });
  meta.raw=byLead[0].filter(e=>e.type==='blink').map(e=>[Math.round(e.start*fs),Math.round(e.end*fs)]);
  ms.scan=now()-t;
  t=now();
  const {log,clean}=await autoClean(record,{byLead,warnings,events:[]},()=>{});
  out.G6=clean[0];
  ms.G6=now()-t;
  meta.skipped=log.skipped.find(g=>g.ch===0)?.flags;
  const rows=log.groups.filter(g=>g.ch===0).flatMap(g=>g.rows).filter(e=>e.type==='blink');
  const interval=e=>[Math.round(e.start*fs),Math.round(e.end*fs)];
  const resolved=rows.filter(e=>e.eyeEvent&&!e.eyeEvent.ambiguous);
  meta.pred=resolved.map(interval);
  meta.screen=rows.map(e=>[...interval(e),e.reason]);
  t=now();
  out.B=apply(x,r,mask(n,meta.pred,fs),1);
  ms.B=now()-t;
  const replay=x.slice();
  for(const e of resolved.filter(e=>e.changed)){
    const [a,b]=interval(e);
    const z=apply(x,r,mask(n,[[a,b]],fs),e.strength/100);
    replay.set(z.subarray(a,b),a);
  }
  if(!replay.every((v,i)=>v===out.G6[i])) throw Error('Production residual mismatch');
  t=now();
  const input=resample(centered(x),fs), frames=stft(input), neural=rhythms(input,frames);
  const delta=z=>powers(resample(centered(z),fs)).Delta;
  for (const e of resolved){
    const [a,b]=interval(e), m=mask(n,[[a,b]],fs), axis=ocularAxis(e,channels,fs);
    const event={a,b,reason:e.reason,selected:e.strength??0,baseline:e.attempts?.map(v=>[v.strength,v.failed]),trials:[]};
    meta.events.push(event);
    const ref=trace(channels[e.eyeEvent.source],fs,'blink').subarray(a,b);
    const q=centered(ref), energy=sum2(q);
    const dot=y=>y.reduce((s,v,i)=>s+v*q[i],0);
    const proxy=y=>Math.abs(dot(trace(y,fs,'blink').subarray(a,b)))/Math.sqrt(energy*q.length);
    const before=proxy(x);
    const flank=Math.round(.25*fs);
    const sensor=reg.primary;
    const reliable=axis && sensor===e.eyeEvent.source && qualityAt(record.qc[sensor],e.start-.25,e.end+.25)===0 &&
      qualityAt(record.qc[0],e.start,e.end)<2 && max(x)<1000 && max(channels[sensor])<1000 &&
      Math.abs(mean(x.slice(0,fs))-mean(x.slice(-fs)))<100 && e.ocular?.paired;
    const initial=e.attempts ? nsr(x,fs,Math.round(e.window*fs))?.eog : null;
    const baseDelta=axis?delta(background(x,0,[axis])):null;
    for(const alpha of config.alpha){
      const y=apply(x,r,m,alpha);
      const v=proxy(y), change=y.subarray(a,b).map((z,i)=>z-x[a+i]);
      const norm=sum2(centered(change));
      const off=norm ? Math.sqrt(Math.max(0,1-dot(change)**2/(energy*norm))) : 0;
      const common=[],old=[],fresh=[];
      const peak=max(centered(y.subarray(a,b)));
      if(alpha>0){
        if(!e.attempts) common.push(e.reason);
        if(!reliable) fresh.push('confidence');
        if(!Number.isFinite(v+before+off)||!before||!norm) common.push('invalid');
        if(!common.length){
          const check=effect(x,y,fs,a,b,e,channels,0,axis);
          for(const reason of check.failed) (reason==='spatial'?old:common).push(reason);
          if(!(nsr(y,fs,Math.round(e.window*fs))?.eog < initial)) common.push('NSR');
          if(!common.length){
            const db=axis ? 10*Math.log10((delta(background(y,0,[axis]))+1e-10)/(baseDelta+1e-10)) : undefined;
            const guard=contextCheck(input,resample(centered(y),fs),neural,frames,db);
            for(const reason of guard.failed) (reason==='Delta'?old:common).push(reason);
            if(guard.local.lowGamma.min < -3) fresh.push('HF');
          }
          if(!y.every((z,i)=>i>=a&&i<b||z===x[i])) fresh.push('outside');
          const l=Math.max(0,a-flank),h=Math.min(n,b+flank);
          if(max(centered(y.subarray(l,h)))>1.2*max(centered(x.subarray(l,h)))) fresh.push('peak');
        }
      }
      event.trials.push({alpha,proxy:v,peak,off,gain:before?1-v/before:null,old:common.concat(old),fresh:common.concat(fresh)});
    }
  }
  ms.grid=now()-t;
  return {out,meta};
}
