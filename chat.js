import {safePacket,stepSummary} from "./copilot.js";

export function chatSummary(packet,record,pipeline,output,channel,offset,span) {
  const summary={...packet,steps:pipeline.map(stepSummary),baseline:record.drift?.mode ?? "off",importECG:!!record.beforeECG};
  const x=record.channels[channel],y=output[channel];
  if (record.types[channel]==="EEG" && x && y) {
    const start=Math.max(0,Math.round(offset*record.fs));
    const end=Math.min(x.length,y.length,Math.round((offset+span)*record.fs));
    let a=0,b=0,d=0;
    for(let i=start;i<end;i++){
      a+=x[i]**2;
      b+=y[i]**2;
      d+=(x[i]-y[i])**2;
    }
    if(end-start>=8 && Number.isFinite(a+b+d)){
      const rms=sum=>+Math.sqrt(sum/(end-start)).toPrecision(5);
      summary.visibleEEG={seconds:(end-start)/record.fs,inputRmsUv:rms(a),outputRmsUv:rms(b),differenceRmsUv:rms(d)};
    }
  }
  return JSON.parse(JSON.stringify(summary));
}

const text=(s,n)=>typeof s==="string" && !!s.trim() && s.length<=n;
export function safeChat(data){
  return !!data && Object.keys(data).length===3 && text(data.question,600) &&
    Array.isArray(data.history) && data.history.length<=2 &&
    data.history.every(h=>h && Object.keys(h).length===2 && text(h.question,600) && text(h.answer,2400)) &&
    safePacket(data.summary) && Array.isArray(data.summary.steps);
}
