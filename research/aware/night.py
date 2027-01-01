"""Native 100 Hz supplemental experiment. No resampling of sleep recordings."""
import numpy as np
from scipy.signal import butter, sosfiltfilt, resample_poly, windows
from scipy.optimize import linear_sum_assignment
import pyedflib
from erp import lock, here, sources, sys, Path, json, subprocess

cfg=lock['sleep']
def bp(x,lo,hi):
    return sosfiltfilt(butter(2,[lo,hi],fs=100,btype='bandpass',output='sos'),x)

def regions(mask):
    return np.flatnonzero(np.diff(np.r_[False,mask,False])).reshape(-1,2)

def events(x,stage):
    if stage==3:
        slow=bp(x,.3,2)
        edges=np.flatnonzero((slow[:-1]>=0)&(slow[1:]<0))+1
        return [(a,b) for a,b in zip(edges,edges[1:]) if 80<=b-a<=200 and slow[a:b].min()<=-20
                and slow[a:b].max()>=20 and np.ptp(slow[a:b])>=75]
    sigma=bp(x,11,16)
    env=np.sqrt(np.convolve(sigma**2,np.ones(20)/20,mode='same'))
    return [(a,b) for a,b in regions(env>max(3,2*np.median(env))) if 50<=b-a<=200 and a>0 and b<len(x)]

def kept(x,z,stage):
    a,b=events(x,stage),events(z,stage)
    if not a or not b: return len(a),0,len(b)
    l,h=np.asarray(a)[:,None,:],np.asarray(b)[None,:,:]
    ok=np.maximum(0,np.minimum(l[...,1],h[...,1])-np.maximum(l[...,0],h[...,0]))>=.5*(
        np.maximum(l[...,1],h[...,1])-np.minimum(l[...,0],h[...,0]))
    return len(a),int(ok[linear_sum_assignment(-ok.astype(int))].sum()),len(b)

def delta(x):
    return np.mean(bp(x,.5,4)**2,axis=-1)

def allowed(y,z,stage):
    if abs(10*np.log10(delta(z)/delta(y)))>cfg['maxDeltaDb']: return False
    a,b,c=kept(y,z,stage)
    return a==b and all(np.corrcoef(y[i:j],z[i:j])[0,1]>=cfg['minShapeR'] for i,j in events(y,stage))

def mask(ref):
    low=bp(ref,.3,5)
    active=np.abs(low)>max(30,6*np.median(abs(low-np.median(low))))
    m=np.zeros(len(ref))
    for i,j in regions(active):
        a,b=max(0,i-30),min(len(ref),j+30)
        m[a:b]=np.maximum(m[a:b],windows.tukey(b-a,10/(b-a-1)))
    return m

def run(root,out,sid,eyes):
    def path(name): return str(next(root.glob(f'SC4{sid}1*-{name}.edf')))
    with pyedflib.EdfReader(path('PSG')) as f:
        start=f.getStartdatetime()
        ids=[f.getSignalLabels().index(n) for n in ['EEG Fpz-Cz','EOG horizontal']]
        assert all(f.getSampleFrequency(i)==100 and f.getPhysicalDimension(i)=='uV' for i in ids)
        x=np.stack([f.readSignal(i) for i in ids])
    with pyedflib.EdfReader(path('Hypnogram')) as f:
        assert f.getStartdatetime()==start
        t,d,labels=f.readAnnotations()
    rng=np.random.default_rng(lock['seed']+sid)
    epochs,fit,stages,times=[],[],[],[]
    for stage in [2,3]:
        pool=[i for a,b,l in zip(t,d,labels) if l in (['Sleep stage 2'] if stage==2 else ['Sleep stage 3','Sleep stage 4'])
              for i in range(int(a),int(a+b),30)]
        count=0
        for i in rng.permutation(pool):
            v=x[:,i*100:i*100+3000]
            if v.shape[1]!=3000 or abs(v).max()>500 or np.ptp(v,axis=1).min()<1: continue
            if count<3: fit.append(v)
            else:
                epochs.append(v)
                stages.append(stage)
                times.append(i)
            count+=1
            if count==cfg['epochsPerStage']+3: break
    train=np.concatenate(fit,axis=1)
    gain=np.cov(train)[0,1]/np.cov(train)[1,1]
    base=np.array(epochs,dtype='<f4')
    injected=base.copy()
    for j,y in enumerate(injected):
        v=eyes[j,45:145]*windows.tukey(100,.25)
        y[:,1450:1550]+=np.array([[1],[1.5]])*v/np.max(abs(v))*[75,125,175][j%3]
    for kind,data in [('real',base),('injected',injected)]:
        p=str(out/f's{sid}-{kind}')
        Path(p+'.json').write_text('{"fs":100}')
        y,ref=data.transpose(1,0,2)
        y.tofile(p+'.bin')
        subprocess.run(['node',here/'replay.mjs',p],check=True)
        m=np.array([mask(r) for r in ref])
        a=m*(np.fromfile(p+'.mix','<f4').reshape(y.shape)-y)
        accept=np.array([allowed(v,v+u,k) for v,u,k in zip(y,a,stages)])
        c=-gain*m*(ref-ref.mean(axis=1,keepdims=True))
        np.savez(p+'.npz',y=y,ref=ref,stages=stages,times=times,A=a,B=a*accept[:,None],C=c,accept=accept)
    print('sleep',sid,stages,flush=True)

if __name__=='__main__':
    root,frozen,out=map(Path,sys.argv[1:4])
    out.mkdir(exist_ok=True,parents=True)
    eyes=resample_poly(sources(frozen)[2][1],25,64,axis=1,padtype='line')
    for i,sid in enumerate(cfg[sys.argv[4]]):
        off=(50 if sys.argv[4]=='validation' else 90)+16*i
        run(root,out,sid,eyes[off:off+16])
