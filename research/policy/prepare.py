"""From repository root: python research/policy/prepare.py FROZEN WORK."""
import csv, json, sys
from pathlib import Path
import numpy as np
from scipy.io import loadmat
from scipy.signal import butter, sosfiltfilt, resample_poly, windows
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from evaluate import sources

root,work=map(Path,sys.argv[1:])
work.mkdir(parents=True,exist_ok=True)
eyes=sources(root)[2][1]
fs=500
for split,ids in [('dev',[1008,1009,1010,1011,1013]),('test',range(1014,1024))]:
    for i,sid in enumerate(ids):
        path=root/'pursue'/str(sid)
        d=loadmat(str(path)+'_eeg.set',simplify_cells=True)
        d=d.get('EEG',d)
        assert d['srate']==fs
        labels=[ch['labels'].upper().strip() for ch in d['chanlocs']]
        names='FP1 FP2 F3 F4 C3 C4 P3 P4 O1 O2'.split()+['VEOG L','HEOG R']
        with open(str(path)+'_events.tsv') as f:
            stimuli=[int(e['sample']) for e in csv.DictReader(f,delimiter='\t')
                     if e['value'].isdigit() and 1<=int(e['value'])<=180]
        start=stimuli[10]-500
        x=d['data'][[labels.index(k) for k in names],start:start+32000].astype(float)
        assert x.shape==(12,32000)
        real,base=[sosfiltfilt(butter(2,.5,btype='highpass',fs=fs,output='sos'),v) for v in np.split(x,2,axis=1)]
        injected=base[:-1].copy()
        masks=[]
        for j,snr in enumerate([-5,0,5]):
            a=4000*j+1650
            n=round(fs*[.4,.7,1][(i+j)%3])
            u=resample_poly(eyes[(0 if split=='dev' else 15)+3*i+j],fs,256,padtype='line')
            pos=np.clip(np.argmax(abs(u))-n//2,0,len(u)-n)
            noise=u[pos:pos+n]*windows.tukey(n,.15)
            noise*=np.linalg.norm(base[0,a:a+n])/np.linalg.norm(noise)*10**(-snr/20)
            injected[:,a:a+n]+=np.array([1,.95,.62,.60,.34,.32,.2,.18,.09,.08,1.5])[:,None]*noise
            masks.append([1650,1650+n])
        np.vstack([real,base,injected]).astype('<f4').tofile(work/f'{sid}.bin')
        (work/f'{sid}.json').write_text(json.dumps(dict(split=split,fs=fs,names=names[:-1],masks=masks,
            stimuli=[s-start for s in stimuli if start-500<=s<start+32500])))
