import numpy as np
from scipy.signal import butter,sosfiltfilt,welch
from scipy.optimize import linear_sum_assignment
from functools import lru_cache
from evaluate import rms

bands=dict(Delta=(1,4),Theta=(4,8),Alpha=(8,13),Sigma=(11,16),Beta=(13,30))
def corr(x,y):
    u,v=x-x.mean(),y-y.mean()
    return float(u@v/np.sqrt((u@u)*(v@v))) if u@u>1e-12 and v@v>1e-12 else np.nan

def mask(n,ranges):
    a=np.zeros(n,bool)
    for l,h in ranges: a[l:h]=True
    return a

def intervals(m):
    return np.flatnonzero(np.diff(np.r_[False,m,False])).reshape(-1,2)

def match(a,b,limit):
    if not len(a) or not len(b): return []
    u=np.asarray(a)[:,None,:]; v=np.asarray(b)[None,:,:]
    iou=np.maximum(0,np.minimum(u[...,1],v[...,1])-np.maximum(u[...,0],v[...,0]))/(
        np.maximum(u[...,1],v[...,1])-np.minimum(u[...,0],v[...,0]))
    ok=iou>=limit
    return [(i,j) for i,j in zip(*linear_sum_assignment(-(ok*(1+len(a)+iou)))) if ok[i,j]]

def locate(truth,pred,fs,limit):
    a,b=intervals(truth),intervals(pred)
    pairs=match(a,b,limit)
    union=(truth|pred).sum()
    return dict(tp=len(pairs),fp=len(b)-len(pairs),fn=len(a)-len(pairs),
                iou=(truth&pred).sum()/union if union else np.nan,
                outside=pred[~truth].mean(),intersection=(truth&pred).sum(),union=union,
                onsetSumMs=sum(abs(a[i,0]-b[j,0]) for i,j in pairs)*1000/fs,
                endSumMs=sum(abs(a[i,1]-b[j,1]) for i,j in pairs)*1000/fs)

@lru_cache(None)
def filt(fs,low,high):
    return butter(2,[low,high],fs=fs,btype='bandpass',output='sos')

def events(x,fs):
    slow=sosfiltfilt(filt(fs,.3,2),x)
    edges=np.flatnonzero((slow[:-1]>=0)&(slow[1:]<0))+1
    cycles=[(a,b) for a,b in zip(edges,edges[1:]) if .8*fs<=b-a<=2*fs and
            slow[a:b].min()<=-20 and slow[a:b].max()>=20 and np.ptp(slow[a:b])>=75]
    sigma=sosfiltfilt(filt(fs,11,16),x)
    box=np.ones(round(.2*fs))
    env=np.sqrt(np.convolve(sigma**2,box/len(box),mode='same'))
    bursts=[(a,b) for a,b in intervals(env>max(3,2*np.median(env))) if .5*fs<=b-a<=2*fs and a>0 and b<len(x)]
    return dict(slow=(cycles,slow),spindle=(bursts,sigma))

def neural(x,y,fs,m):
    result={}
    after=events(y,fs)
    for k,(before,v) in events(x,fs).items():
        found,u=after[k]
        pairs=match(before,found,.5)
        exposed=[i for i,(a,b) in enumerate(before) if m[a:b].any()]
        result.update({k+'N':len(before),k+'Matched':len(pairs),k+'Detected':len(found),
                       k+'Exposed':len(exposed),k+'Kept':sum(i in exposed for i,j in pairs)})
        for key,fn in [('AmplitudeUv',lambda a,b,c,d:abs(np.ptp(v[a:b])-np.ptp(u[c:d]))),
                       ('ShapeR',lambda a,b,c,d:corr(v[a:b],u[a:b])),
                       ('OnsetMs',lambda a,b,c,d:1000*abs(a-c)/fs)]:
            result[k+key]=np.mean([fn(*before[i],*found[j]) for i,j in pairs]) if pairs else np.nan
    return result

def spectral(x,z,fs):
    f,p=welch(np.stack([x,z]),fs,nperseg=min(2*fs,len(x)))
    return {k:abs(10*np.log10((b+1e-12)/(a+1e-12))) for k,(l,h) in bands.items()
            for a,b in [p[:,(f>=l)&(f<h)].sum(1)]}

def score(x,y,z,m,fs,full=True):
    a=y-x; err=z-x; delta=z-y
    p=err@a/(a@a) if a.any() else 0
    d=rms(err)
    out=dict(R=abs(p) if a.any() else np.nan,D=d,energy=err@err/len(x),orthogonal=rms(err-p*a),
             inside=rms(err[m]) if m.any() else np.nan,outside=rms(err[~m]),rrmse=d/rms(x),
             snrGain=20*np.log10(rms(a)/max(d,1e-12)) if a.any() else np.nan,
             correlation=corr(x,z),changed=np.mean(delta!=0),falseEdit=np.mean(delta[~m]!=0))
    if full:
        out.update(neural(x,z,fs,m),**spectral(x,z,fs))
        # No concatenation across the masked gap. Length-weight disjoint spectra.
        pieces=[(b-a,spectral(x[a:b],z[a:b],fs)) for a,b in intervals(~m) if b-a>=fs]
        for k in bands:
            out['outside'+k]=sum(n*v[k] for n,v in pieces)/sum(n for n,_ in pieces) if pieces else np.nan
        out['edgeUv']=max((abs(delta[i]-delta[i-1]) for i in np.flatnonzero(np.diff(m))+1),default=0)
        out['maxCorrectionStepUv']=max(abs(np.diff(delta)))
    return out

def locked(z,h,peaks,fs):
    half=fs//2
    def windows(x):
        low=sosfiltfilt(butter(2,5,fs=fs,output='sos'),x)
        return np.array([low[i-half:i+half] for i in peaks])
    a=windows(z)
    b=windows(h) if h is not None else None
    if len(a):
        avg=(a-a[:,:round(.2*fs)].mean(1,keepdims=True)).mean(0)
        return dict(peak=max(abs(avg[fs//4:3*fs//4])),p2p=np.mean(np.ptp(a,axis=1)),
                    absR=np.mean([abs(corr(x,y)) for x,y in zip(a,b)]) if b is not None else np.nan)
    return dict(peak=np.nan,p2p=np.nan,absR=np.nan)
