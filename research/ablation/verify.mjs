import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {inspect} from '../../quality.js';
import {mix} from '../../model/mix.js';
import {predict,deepDenoise} from '../../preservation.js';
import {apply,mask,residual,block} from './guard.mjs';
import {demo} from '../../signal.js';

const history=JSON.parse(readFileSync(new URL('../mix-training.json',import.meta.url)));
test('training probe, de-normalization and affine equivariance',()=>{
  const probe=Float64Array.from({length:200},(_,i)=>(i-99.5)/Math.sqrt((200**2-1)/12));
  for(const mode of ['T','F']){
    const base=predict(probe,mode,[],mix.models);
    const shifted=predict(probe.map(v=>87+15*v),mode,[],mix.models);
    assert.ok(base.every((v,i)=>Math.abs(v-history[mode].probe[i])<1e-4));
    assert.ok(base.every((v,i)=>Math.abs(87+15*v-shifted[i])<1e-9));
  }
});
test('volts and microvolts give equivalent EEG while stimulation stays digital',()=>{
  const x=Float64Array.from({length:2000},(_,i)=>23*Math.sin(.1*i));
  const rec=inspect({format:'CSV',names:['FP1','FP2','STIM'],units:['V','μV',''],types:['EEG','EEG','STIM'],
    fs:250,channels:[x.map(v=>v/1e6),x,Float64Array.from(x,()=>32)]});
  assert.ok(rec.channels[0].every((v,i)=>Math.abs(v-x[i])<1e-10));
  assert.equal(rec.channels[2][0],32);
});
test('half-open union, endpoint continuity and exact zero dose',()=>{
  const x=Float32Array.from({length:2000},(_,i)=>Math.sin(i));
  const m=mask(x.length,[[0,120],[90,121],[1990,2000]],250);
  const r=new Float64Array(x.length).fill(10);
  assert.deepEqual(apply(x,r,m,0),x);
  const z=apply(x,r,m,1);
  for(const i of [0,120,121,1989,1990,1999]) assert.equal(z[i],x[i]);
  assert.equal(m[75],1);
  assert.ok(m.every(v=>v>=0&&v<=1));
  assert.ok(m.every((v,i)=>i===0||Math.abs(v-m[i-1])<.13));
});
test('8s replay uses browser CNN and reproduces accepted smart edits sample for sample',async()=>{
  const {channels,names,fs}=demo('blink');
  const xs=channels.map(x=>x.slice(0,8*fs));
  const {out,meta}=await block(xs,fs,names,[[100,220]]);
  for(const mode of ['T','F']){
    const z=deepDenoise(xs[0],fs,{mode,strength:100},mix.models);
    const r=residual(xs[0],fs,mode);
    assert.ok(z.every((v,i)=>Math.abs(xs[0][i]-r[i]-v)<2e-5));
  }
  assert.ok(meta.events.some(e=>e.selected>0));
  assert.ok(meta.events.every(e=>e.trials.length===21));
  assert.notDeepEqual(out.G6,xs[0]);
});
