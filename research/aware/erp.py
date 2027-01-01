import csv, json, sys, subprocess
from pathlib import Path
import numpy as np
from scipy.signal import butter, sosfiltfilt, resample_poly, windows
sys.path.insert(0,'research')
from evaluate import sources

here=Path(__file__).parent
lock=json.loads((here/'lock.json').read_text())
names='FP1 FP2 F3 F4 C3 C4 P3 P4 Pz O1 O2 VEOG'.split()
fs=256

def run(root,eyes,out,sid,index):
    path=str(root/f'sub-{sid:03d}_task-P3_')
    def table(k):
        with open(path+k+'.tsv') as f:
            return list(csv.DictReader(f,delimiter='\t'))
    assert json.loads(Path(path+'eeg.json').read_text())['SamplingFrequency']==1024
    labels=[v['name'] for v in table('channels')]
    ev=table('events')
    raw=np.fromfile(path+'eeg.fdt','<f4').reshape(-1,len(labels)).T
    start=round(float(next(e['onset'] for e in ev if e['trial_type']=='stimulus'))*1024)-1024
    n=lock['erp']['seconds']*fs
    raw=raw[:,start:start+4*n+64*1024].astype(float)
    raw-=(raw[labels.index('P9')]+raw[labels.index('P10')])/2
    x=raw[[labels.index(k) for k in names[:-1]+['VEOG_lower','HEOG_left','HEOG_right']]]
    x=resample_poly(sosfiltfilt(butter(2,.1,'highpass',fs=1024,output='sos'),x),1,4,axis=-1,padtype='line')
    # HEOG is never seen by the selector. Estimate OLS from the next minute.
    held=x[-2,:n]-x[-1,:n]
    fit=x[:-2,n+4*fs:]
    fit=fit-fit.mean(axis=1,keepdims=True)
    gain=fit@fit[-1]/(fit[-1]@fit[-1])
    base=x[:-2,:n].astype('<f4')
    events=[]
    for i,r in enumerate(ev[:-1]):
        t=float(r['onset'])-start/1024
        if r['trial_type']=='stimulus' and 0<=t<n/fs:
            events.append(dict(onset=t,label='target' if int(r['value'])%11==0 else 'standard',correct=ev[i+1]['value']=='201'))
    # Fixed spread of six trials, alternating inside and outside the P3 window.
    trials=[e for e in events if 1<=e['onset']<n/fs-2]
    injected=base.copy()
    spans=[]
    for j,k in enumerate(np.linspace(0,len(trials)-1,6,dtype=int)):
        a=round((trials[k]['onset']+(.1 if j%2==0 else .72))*fs)
        b=a+154
        u=eyes[6*index+j]
        left=np.clip(np.argmax(abs(u))-77,0,len(u)-154)
        v=u[left:left+154]*windows.tukey(154,.25)
        v=v/np.max(abs(v))*[75,125,175][j%3]
        injected[:,a:b]+=np.array([1,.95,.6,.6,.35,.35,.2,.2,.2,.1,.1,-1.5])[:,None]*v
        spans.append([a,b])
    np.savez(out/f'p{sid}.npz',held=held,gain=gain,spans=spans)
    for kind,y in [('real',base),('injected',injected)]:
        p=str(out/f'p{sid}-{kind}')
        Path(p+'.json').write_text(json.dumps(dict(fs=fs,names=names,events=events)))
        y.tofile(p+'.bin')
        subprocess.run(['node',here/'replay.mjs',p],check=True)
        print('P3',sid,kind,flush=True)

if __name__=='__main__':
    root,frozen,out=map(Path,sys.argv[1:4])
    out.mkdir(exist_ok=True,parents=True)
    eyes=sources(frozen)[2][1]
    for sid in lock['erp'][sys.argv[4]]:
        run(root,eyes,out,sid,sid-1)
