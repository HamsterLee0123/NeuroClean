"""Only hashes, derived scores and timing go in git. Keep native samples in the supplied scratch folder."""
from pathlib import Path
import csv, json, hashlib, subprocess, time, warnings
import numpy as np
from scipy.signal import butter, sosfiltfilt, resample_poly, windows, find_peaks
from evaluate import sources, rms, order_pursue
from sleep import epochs
import mne
mne.set_log_level("ERROR")

here=Path(__file__).resolve().parent
cfg=json.loads((here/'protocol.json').read_text())

def verify(root):
    for file,folder in [('baseline.sha256',here),('data.sha256',root)]:
        for line in (here/file).read_text().splitlines():
            digest,name=line.split()
            if hashlib.sha256((folder/name).read_bytes()).hexdigest()!=digest:
                raise ValueError(name)
    # Search every test 64-sample prefix/suffix inside training or validation
    # rows. Also check every earlier prefix/suffix inside a test row.
    counts={}
    for i,kind in enumerate(['EEG','EOG','EMG']):
        data=np.load(root/f'{kind}_all_epochs.npy')
        unique=np.unique(data,axis=0)
        x=unique[unique.std(1)>1e-8]
        np.random.default_rng(4821+i).shuffle(x)
        old,new=np.split(x,[int(.9*len(x))])
        hits=set()
        for left,right in [(old,new),(new,old)]:
            ends={seg.tobytes() for row in left for seg in (row[:64],row[-64:]) if np.ptp(seg)}
            for j,row in enumerate(right):
                if any(row[k:k+64].tobytes() in ends for k in range(449)):
                    hits.add(j)
        counts[kind]=dict(rows=len(data),dedup=len(unique),test=len(new),overlap=len(hits))
        if hits: raise ValueError((kind,hits))
    (here/'duplicates.json').write_text(json.dumps(counts,indent=2)+'\n')

def hp(x,fs):
    return sosfiltfilt(butter(2,.5,btype='highpass',fs=fs,output='sos'),x)

def inject(base,fs,eye,snr,length,at,pad='line',gain=None):
    a=round(fs*at); n=round(fs*length)
    u=resample_poly(eye,fs,256,padtype=pad)
    start=np.clip(np.argmax(abs(u))-n//2,0,len(u)-n)
    noise=u[start:start+n]*windows.tukey(n,.15)
    level=gain if gain is not None else rms(base[0,a:a+n])*10**(-snr/20)
    noise*=level/rms(noise)
    y=base.copy()
    scale=np.array([1,.95,.62,.60,.34,.32,.2,.18,.09,.08,1.5]) if len(y)==11 else np.array([1,.15,1.5]) if len(y)==3 else np.array([1,1.5])
    y[:,a:a+n]+=scale[:,None]*noise
    return y,[[a,a+n]]

def pursue(root,sid):
    file=root/'pursue'/str(sid)
    raw=mne.io.read_raw_eeglab(str(file)+'_eeg.set',preload=True)
    order_pursue(raw)
    assert raw.info['sfreq']==500
    with open(str(file)+'_events.tsv') as f:
        stimuli=[int(d['sample']) for d in csv.DictReader(f,delimiter='\t') if d['value'].isdigit() and 1<=int(d['value'])<=180]
    start=stimuli[10]-500
    names='FP1 FP2 F3 F4 C3 C4 P3 P4 O1 O2'.split()+['VEOG L','HEOG R']
    x=raw.get_data(picks=names,start=start,stop=start+32000)*1e6
    assert x.shape==(12,32000)
    return names[:-1],hp(x[:,:16000],500),hp(x[:,16000:],500),start

def ica(channels,fs):
    # channels: blocks x sensors x time. Never pass held-out HEOG or labels.
    b,c,n=channels.shape
    if c<3: return None,dict(failure='single EEG')
    x=channels.transpose(1,0,2).reshape(c,-1)*1e-6
    rec=mne.io.RawArray(x,mne.create_info(c,fs,['eeg']*(c-1)+['eog']))
    fit=rec.copy().filter(1,None,picks='all')
    model=mne.preprocessing.ICA(n_components=c-1,method='fastica',random_state=4821,max_iter=1000)
    model.fit(fit)
    if model.n_iter_>=1000: return None,dict(failure='nonconvergence',iterations=model.n_iter_)
    scores=model.score_sources(fit,target=fit.ch_names[-1],score_func='pearsonr',l_freq=1,h_freq=10)
    model.exclude=np.flatnonzero(abs(scores)>=.4).tolist()
    y=model.apply(rec.copy()).get_data()[0]*1e6 if model.exclude else x[0]*1e6
    return y.reshape(b,n).astype('f4'),dict(iterations=model.n_iter_,excluded=model.exclude,scores=scores.tolist())

def labels(h,fs):
    low=sosfiltfilt(butter(2,5,fs=fs,output='sos'),h)
    v=abs(low-np.median(low))
    peaks=find_peaks(v,height=max(30,6*np.median(v)),distance=fs)[0]
    return [int(p) for p in peaks if fs//2<=p<len(h)-fs//2 and max(abs(h[p-fs//2:p+fs//2]))<1000]

def run(work,key,fs,names,blocks,masks,truth,extra,hold=None):
    x=np.array(blocks,dtype='<f4')
    if not np.isfinite(x).all(): raise ValueError(key)
    t=time.perf_counter()
    clean,fit=ica(x,fs)
    fit['ms']=1000*(time.perf_counter()-t)
    args=json.dumps(dict(names=names,fs=fs,masks=masks))
    job=subprocess.run(['node',here/'worker.mjs',args],input=x.tobytes(),capture_output=True)
    if job.returncode: raise RuntimeError(job.stderr.decode())
    reports=json.loads(job.stderr)
    waves=iter(np.frombuffer(job.stdout,'<f4').reshape(-1,8*fs))
    for j,r in enumerate(reports):
        z={k:next(waves) for k in r['methods']}
        if clean is not None: z['G2']=clean[j]
        id=f'{key}_{j:02}'
        meta=dict(**r,fs=fs,names=names,ica=fit,mask=masks[j],**extra[j])
        if hold is not None:
            z['held']=hold[j]
            meta['peaks']=labels(hold[j],fs)
        np.savez(work/(id+'.npz'),G0=x[j,0],target=truth[j],**z)
        (work/(id+'.json')).write_text(json.dumps(meta,allow_nan=False))
    print(key,round(time.perf_counter()-t,2),flush=True)

def cohorts(root,work,phase):
    eeg,eyes,_=sources(root)[2]
    for i,sid in enumerate(cfg[phase]):
        names,real,orig,start=pursue(root,sid)
        blocks=[]; masks=[]; info=[]
        for j,snr in enumerate(cfg['snrDb']):
            block=orig[:-1,j*4000:(j+1)*4000]
            source=(0 if phase=='development' else 15)+3*i+j
            width=cfg['lengthSec'][(i+j)%3]
            y,m=(block,[]) if snr is None else inject(block,500,eyes[source],snr,width,3.3)
            blocks.append(y);masks.append(m)
            info.append(dict(snr=snr,eye=source if m else None,start=start+16000+j*4000))
        run(work,f'paired_{sid}',500,names,blocks,masks,orig[0].reshape(4,-1),info)
        if phase=='test':
            run(work,f'real_{sid}',500,names,real[:-1].reshape(11,4,-1).transpose(1,0,2),[None]*4,
                [None]*4,[dict(start=start+j*4000) for j in range(4)],real[-1].reshape(4,-1))
    if phase=='development': return
    for fs,pad in [(256,'line'),(128,'line'),(128,'constant'),(500,'line')]:
        blocks=[]; masks=[]; truth=[]; info=[]
        for i in range(16):
            original=resample_poly(15*eeg[i*4:i*4+4].ravel(),fs,256,padtype=pad)
            base=np.array([original,2*resample_poly(eeg[64+i*4:68+i*4].ravel(),fs,256,padtype=pad)])
            snr=cfg['snrDb'][i%4]
            width=cfg['lengthSec'][(i//4+i)%3]
            at=[.02,2.5,7.0,3.3][i//4]
            y,m=(base,[]) if snr is None else inject(base,fs,eyes[45+i],snr,width,at,pad)
            blocks.append(y);truth.append(original);masks.append(m);info.append(dict(snr=snr,pad=pad,eye=45+i if m else None))
        run(work,f'net_{fs}{pad}',fs,['FP1','VEOG'],blocks,masks,truth,info)

def sleeping(root,work):
    eyes=sources(root)[2][1]
    for sid in cfg['sleep']:
        leads=[]
        for name in ['EEG Fpz-Cz','EEG Pz-Oz','EOG horizontal']:
            x,y=epochs(root,sid,name)
            ids=np.concatenate([np.flatnonzero(y==s)[[0,-1]] for s in range(5)])
            assert len(set(ids))==10
            leads.append(x[ids,1100:1900])
        base=np.stack(leads,axis=1).astype(float)
        for cond in ('sleep','identity'):
            blocks=[]; masks=[]; info=[]
            for j,z in enumerate(base):
                k=61+sid*10+j
                u,m=inject(z,100,eyes[k],0,1,3.5,gain=50)
                blocks.append(u if cond=='sleep' else z); masks.append(m if cond=='sleep' else [])
                info.append(dict(stage=int(y[ids[j]]),epoch=int(ids[j]),eye=k if cond=='sleep' else None))
            run(work,f'{cond}_{sid}',100,['Fpz-Cz','Pz-Oz','HEOG'],blocks,masks,base[:,0],info)

def video(root,work):
    for sid in cfg['video']:
        path=root/'EEG-IO'/f'S{sid}'
        x=np.loadtxt(str(path)+'_data.csv',delimiter=';',skiprows=1,usecols=(1,2)).T
        with open(str(path)+'_labels.csv') as f:
            lines=csv.reader(f); _,n=next(lines)
            bad=[tuple(map(float,next(lines))) for _ in range(int(n))]
            next(lines); centers=[float(t) for t,_ in lines]
        blocks=[];masks=[];info=[]
        for t in range(0,x.shape[1]//250-7,8):
            if any(a<t+8 and (b<0 or b>t) for a,b in bad): continue
            block=hp(x[:,t*250:(t+8)*250],250)
            peaks=[round((p-t)*250) for p in centers if t+.5<=p<t+7.5]
            blocks.append(block); masks.append([[p-75,p+75] for p in peaks]);info.append(dict(peaks=peaks,start=t*250))
        run(work,f'video_{sid}',250,['Fp1','Fp2'],blocks,masks,[None]*len(blocks),info)
