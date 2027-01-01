import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {inspect} from "../../quality.js";
import {trace,correlation} from "../../joint.js";
import {modes,candidates,fitControls,choose,failures} from "./policy.mjs";

const [, ,root,out]=process.argv;
mkdirSync(out,{recursive:true});
const mean=x=>x.reduce((a,b)=>a+b,0)/x.length;
const rms=x=>Math.sqrt(mean(x.map(v=>v*v)));
const dot=(x,y)=>x.reduce((s,v,i)=>s+v*y[i],0);
const save=(name,data)=>writeFileSync(out+"/"+name+".json",JSON.stringify(data,(_,v)=>typeof v==="number"?+v.toPrecision(7):v,2)+"\n");

async function collect(ids,real=false) {
  const cases=[];
  for (const sid of ids) {
    const {fs,names,stimuli,masks}=JSON.parse(readFileSync(root+"/"+sid+".json"));
    const data=new Float32Array(readFileSync(root+"/"+sid+".bin").buffer);
    const row=i=>data.subarray(i*16000,(i+1)*16000);
    const rec=(start,a=0,n=16000)=>inspect({fs,names,units:names.map(()=>"μV"),
      channels:names.map((_,i)=>row(i+start).subarray(a,a+n))});
    const src=real?0:24;
    const controls=fitControls(rec(real?12:0),rec(src));
    for(let j=0;j<4;j++) {
      const pos=j*4000,offset=pos+(real?0:16000);
      const record=rec(src,pos,4000);
      record.events=stimuli.map(s=>({onset:(s-offset)/fs}));
      const leads=await candidates(record,controls,pos);
      for(const [i,lead] of leads.entries()) cases.push({
        sid,j,i,lead,errors:controls.errors,ic:controls.ic,mask:masks[j],
        target:real?null:row(12+i).subarray(pos,pos+4000),
        held:real?row(11).subarray(pos,pos+4000):null
      });
    }
    console.log(real?"real":"paired",sid);
  }
  return cases;
}

function evaluate(c,z) {
  const x=c.target, y=c.lead.raw;
  const change=rms(z.map((v,i)=>v-y[i]));
  if (!x) {
    const r=correlation(trace(z,500,"blink"),trace(c.held,500,"blink"),0,z.length);
    return {change,heldR:r==null?null:Math.abs(r)};
  }
  if (!c.mask) return {change,identity:change};
  const a=y.map((v,i)=>v-x[i]), err=z.map((v,i)=>v-x[i]);
  const r=dot(a,err)/dot(a,a),[start,end]=c.mask;
  return {change,projection:Math.abs(r),rmsError:rms(err),orthogonal:rms(err.map((v,i)=>v-r*a[i])),
    outside:rms(err.filter((_,i)=>i<start||i>=end))};
}
function calibrate(cases,mode) {
  const grid=[];
  for(const offAxis of [.25,.5,.75]) for(const gain of [.2,.1,.05]) for(const bandDb of mode==="erp"?[null]:[.5,1]) {
    const rule={mode,offAxis,gain,bandDb};
    const loss=mean(cases.map(c=>{
      const e=evaluate(c,choose(c.lead,rule).z);
      return e.identity==null?e.projection+(e.orthogonal+e.outside)/rms(c.target):e.identity/rms(c.target);
    }));
    grid.push({rule,loss});
  }
  return grid.sort((a,b)=>a.loss-b.loss);
}
const dev=await collect([1008,1009,1010,1011,1013]);
const grids=Object.keys(modes).map(mode=>calibrate(dev,mode));
const rules=grids.map(g=>g[0].rule);
save("development",grids);
save("frozen",rules);
const test=Array.from({length:10},(_,i)=>1014+i);
const scores=[],audit=[];
for (const real of [false,true]) {
  const cases=await collect(test,real);
  for(const c of cases) {
    const {sid,i,j,lead,errors,ic}=c;
    const id={sid,real,block:j,lead:i};
    audit.push({...id,mask:c.real?null:c.mask??null,errors,ic,detected:lead.detected,blocked:lead.blocked,events:lead.options.map(event=>({
      ...event,trials:event.trials.map(({z,...trial})=>({...trial,validation:evaluate(c,z),
        failures:Object.fromEntries(rules.map(r=>[r.mode,failures(event,trial,r)]))}))
    }))});
    for(const choice of [{method:"original",z:lead.raw},{method:"production",z:lead.baseline}])
      scores.push({...id,mode:choice.method,...evaluate(c,choice.z)});
    for(const rule of rules) for(const early of [true,false]) {
      const {method,alpha,z,reason,old,a,b}=choose(lead,rule,early);
      scores.push({...id,mode:rule.mode+(early?"-early":""),method,alpha,reason,old,a,b,...evaluate(c,z)});
    }
  }
}
save("audit",audit);
save("scores",scores);
const summary=[];
for(const mode of new Set(scores.map(s=>s.mode))) {
  const group=scores.filter(s=>s.mode===mode);
  const avg=k=>mean(group.filter(s=>s[k]!=null).map(s=>s[k]));
  summary.push({mode,projection:avg("projection"),orthogonal:avg("orthogonal"),outside:avg("outside"),
    rmsError:avg("rmsError"),identity:avg("identity"),heldR:avg("heldR"),
    pairedChanged:group.filter(s=>!s.real&&s.change>0).length,realChanged:group.filter(s=>s.real&&s.change>0).length});
}
save("summary",summary);
console.table(summary);
