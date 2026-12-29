"""python research/compare_auto.py REPO BLINK_DATA BREAD_ROOT val|test > results.csv"""
import csv
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from scipy.signal import butter, sosfiltfilt

repo, blink, bread, subset = sys.argv[1:]
assert subset in ("val", "test")
js = """
import {autoClean} from './auto-clean.js';
import {inspect} from './quality.js';
import {scanChannel} from './detector.js';
import {readFileSync} from 'node:fs';
const [fs,names]=JSON.parse(process.argv[1]), buf=readFileSync(0);
const x=new Float32Array(buf.buffer,buf.byteOffset,buf.length/4), n=x.length/names.length;
const channels=names.map((_,i)=>x.subarray(n*i,n*(i+1)));
const record=inspect({channels,names,fs,types:names.map(()=>'EEG'), units:names.map(()=>'μV')});
const start=performance.now();
const warnings=[];
const byLead=channels.map((x,channel)=>{
 const {events,muscleWarning}=scanChannel(x,fs);
 if(muscleWarning!=null) warnings.push({channel,muscleCoverage:muscleWarning});
 return events;
});
const {clean,log}=await autoClean(record,{byLead,warnings,events:[]},()=>{});
const rows=log.groups.flatMap(g=>g.rows);
const info=[log.skipped.length,rows.filter(e=>e.reason==='rollback').length,...[25,50,75,100].map(s=>rows.filter(e=>e.reason==='apply' && (e.strength??100)===s).length)];
const reasons=['localQC','unsupported','persistent','unresolvedHigh','protectedPeak','mixed','rhythm','weak'];
info.push(...reasons.map(reason=>rows.filter(e=>e.reason===reason).length),
          log.tcn.flat().filter(w=>'nsr' in w).length,performance.now()-start);
process.stdout.write(Buffer.from(new Float32Array(info).buffer));
for(const c of clean) process.stdout.write(Buffer.from(Float32Array.from(c).buffer));
"""
writer = csv.writer(sys.stdout, lineterminator="\n")
writer.writerow("subject task n changed delta2 input2 proxy2 residual2 skipped rejected s25 s50 s75 s100 qc unsupported persistent unresolvedHigh protectedPeak mixed rhythm weak tcnWindows ms".split())

def run(sid, x, fs, names, masks):
    x = (x - x.mean(axis=1, keepdims=True)).astype("<f4")
    data = subprocess.check_output(["node", "--input-type=module", "-e", js, json.dumps([fs,names])],
                                   cwd=repo, input=x.tobytes())
    result = np.frombuffer(data, dtype="<f4")
    y = result[16:].reshape(x.shape)
    # Independent evaluation filter, distinct from the online guard.
    filt = butter(4, [1,4] if fs == 250 else [25,45], fs=fs, btype="bandpass", output="sos")
    a,b = sosfiltfilt(filt, [x,y])
    for task,mask in masks.items():
        sums = [float(np.sum(v[:,mask].astype(float)**2)) for v in (y-x,x,a,b)]
        writer.writerow([sid,task,x[:,mask].size,np.count_nonzero((x!=y)[:,mask]),*sums,*result[:15].astype(int),round(float(result[15]),2)])
    sys.stdout.flush()

for sid in ([14,15] if subset=="val" else range(16,20)):
    path = Path(blink)/"EEG-IO"/f"S{sid}"
    x=np.loadtxt(f"{path}_data.csv",delimiter=";",skiprows=1,usecols=(1,2)).T
    with open(f"{path}_labels.csv") as f:
        rows=csv.reader(f)
        _,count=next(rows)
        bad=[tuple(map(float,next(rows))) for _ in range(int(count))]
        assert next(rows)==["blinks"]
        labels=[float(t) for t,_ in rows]
    t=np.arange(x.shape[1])/250
    hit=np.any([abs(t-p)<=.25 for p in labels],axis=0)
    valid=np.ones(len(t),bool)
    for l,r in bad:
        valid[(t>=l)&((t<=r)|(r<0))]=False
    for l,r in np.diff(np.r_[0,valid,0]).nonzero()[0].reshape(-1,2):
        for l in range(l,r-1999,2000):
            r=l+2000
            run("S"+str(sid),x[:,l:r],250,["Fp1","Fp2"],{"blink":hit[l:r],"outside":~hit[l:r]})

for sid in ([9] if subset=="val" else [10,11]):
    for folder in ["EO","artifacts"]:
        for f in sorted((Path(bread)/folder).glob(f"{sid}_*.npy")):
            x=np.load(f)
            if x.shape[1]<16384: continue
            mid=x.shape[1]//2
            run("B"+str(sid), x[[2,3,7,8],mid-8192:mid+8192]*1e6,2048,["T7","F7","F8","T8"],
                {"rest" if folder=="EO" else "jaw": np.ones(16384,bool)})
