"""Evaluate saved, fixed outputs. Reference matching is retrospective only."""
from collections import Counter
import csv, json, sys
from pathlib import Path
import numpy as np
from scipy.optimize import brentq
from scipy.signal import butter, sosfiltfilt
from night import kept, delta, lock
from erp import names, fs

def rms(v):
    return float(np.sqrt(np.mean(v*v)))

def p3(z,events):
    trials={'target':[],'standard':[]}
    lo,hi=np.rint(np.array(lock['erp']['window'])*fs).astype(int)
    pre=round(.2*fs)
    for e in events:
        i=round(e['onset']*fs)
        if e['correct'] and i>=pre and i+hi<=len(z):
            trials[e['label']].append(z[i+lo:i+hi].mean()-z[i-pre:i].mean())
    a,b=trials.values()
    amp=np.mean(a)-np.mean(b) if a and b else np.nan
    sme=np.std(a,ddof=1)/np.sqrt(len(a)) if len(a)>1 else np.nan
    return len(a),len(b),amp,sme

def erp(root,sid,kind):
    p=str(root/f'p{sid}-{kind}')
    meta=json.loads(Path(p+'.json').read_text())
    params=np.load(root/f'p{sid}.npz')
    def read(s): return np.fromfile(p+s,'<f4').reshape(len(names),-1).astype(float)
    y=read('.bin')
    x=np.fromfile(root/f'p{sid}-real.bin','<f4').reshape(y.shape).astype(float)
    changes,log={},{}
    for name,ols in [('A','CA'),('B','C')]:
        report=json.loads(Path(p+'.'+name+'.json').read_text())
        mask=np.zeros_like(y)
        for row in report['rows']:
            if row['reason']!='apply': continue
            a,b=[round(row[k]*fs) for k in ('start','end')]
            j=np.arange(b-a)
            mask[row['ch'],a:b]=.5-.5*np.cos(np.pi*np.minimum(1,np.minimum(j,len(j)-1-j)/round(fs*.05)))
        changes[name]=read('.'+name)-y
        assert not changes[name][mask==0].any()
        changes[ols]=-params['gain'][:,None]*mask*(y[-1]-y[-1].mean())
        log[name]=dict(mode=report['mode'],reasons=report['reasons'],counts=dict(Counter(r['reason'] for r in report['rows'])))
    j=names.index('Pz')
    nt,ns,amp,sme=p3(x[j],meta['events'])
    def scientific(z):
        _,_,q,r=p3(z[j],meta['events'])
        return dict(targets=nt,standards=ns,P3=q,SME=r,P3error=abs(q-amp),SMEerror=abs(r-sme),PzRMS=rms(z[j]-x[j]))
    return x,y,changes,params['spans'],params['held'],scientific,log

def sleep(root,sid,kind):
    src=np.load(root/f's{sid}-{kind}.npz')
    x=np.load(root/f's{sid}-real.npz')['y'].astype(float)
    y=src['y'].astype(float)
    stages=src['stages']
    def scientific(z):
        out=dict(deltaDb=np.mean(abs(10*np.log10(delta(z)/delta(x)))))
        for k,label in [(2,'spindle'),(3,'slow')]:
            counts=[kept(u,v,k) for u,v in zip(x[stages==k],z[stages==k])]
            n,m,a=np.sum(counts,axis=0) if counts else (0,0,0)
            out.update({label+'N':int(n),label+'Kept':int(m),label+'Detected':int(a),label+'Retention':m/n if n else np.nan})
        return out
    log=dict(seconds=src['times'].tolist(),stages=stages.tolist(),accepted=src['accept'].tolist())
    return x,y,{k:src[k] for k in 'ABC'},None,src['ref'],scientific,log

def residual(x,y,change,spans,held,kind):
    if kind=='injected':
        a=y-x
        def cuts(v):
            return v[:,1450:1550] if spans is None else np.array([v[0,i:j] for i,j in spans])
        u=cuts(a)
        slopes=(cuts(change)*u).sum(axis=1)/(u*u).sum(axis=1)
        return (lambda t:float(np.mean(abs(1+t*slopes)))),1.
    rate=100 if spans is None else fs
    filt=butter(2,5,fs=rate,output='sos')
    def low(v):
        z=sosfiltfilt(filt,v if spans is None else v[0])
        return (z-z.mean(axis=-1,keepdims=True)).ravel()
    h,u,v=low(held if spans is None else held[None,:]),low(y),low(change)
    def proxy(t):
        z=u+t*v
        den=np.linalg.norm(z)*np.linalg.norm(h)
        return abs(z@h)/den if den>1e-10 else np.nan
    base=proxy(0)
    return (lambda t:proxy(t)/base if base>1e-8 else np.nan),base

def crossing(fn,grid,target):
    for a,b in zip(grid,grid[1:]):
        if fn(a)>=target>=fn(b):
            return brentq(lambda t:fn(t)-target,a,b)
    return None

def write(path,rows):
    with path.open('w',newline='') as f:
        w=csv.DictWriter(f,fieldnames=list(dict.fromkeys(k for r in rows for k in r)))
        w.writeheader()
        w.writerows(rows)

def run(root,out,split):
    out.mkdir(parents=True,exist_ok=True)
    points,rows,logs=[],[],[]
    grid=np.linspace(0,1,lock['steps']+1)
    for study,load in [('erp',erp),('sleep',sleep)]:
        for sid in lock[study][split]:
            for kind in ['real','injected']:
                x,y,methods,spans,held,science,log=load(root,sid,kind)
                key=dict(study=study,sid=sid,kind=kind)
                logs.append({**key,'audit':log})
                ref=0 if study=='erp' else slice(None)
                outside=np.ones(x[ref].shape,bool)
                if kind=='injected':
                    if spans is None: outside[:,1450:1550]=False
                    else:
                        for i,j in spans: outside[i:j]=False
                for name,change in methods.items():
                    ident=dict(**key,method=name)
                    fn,base=residual(x,y,change,spans,held,kind)
                    def metrics(t):
                        err=(y-x+t*change)[ref]
                        return dict(**ident,strength=t,residual=fn(t),rawProxy=base if kind=="real" else None,RMS=rms(err),outside=rms(err[outside]),changed=np.mean(change[ref]*t!=0))
                    points.extend(metrics(t) for t in grid)
                    for target in ['input','output',*lock['targets']]:
                        t=0. if target=='input' else 1. if target=='output' else crossing(fn,grid,target)
                        if t is None:
                            rows.append(dict(**ident,target=target,reachable=False))
                        else:
                            assert isinstance(target,str) or abs(fn(t)-target)<1e-6
                            rows.append(dict(**metrics(t),target=target,reachable=True,**science(y+t*change)))
    for r in points+rows+logs:
        if r['study']=='sleep': r['study']='sleep-supplement'
    write(out/'curves.csv',points)
    write(out/'subjects.csv',rows)
    (out/'audit.json').write_text(json.dumps(logs,indent=2))
    summary,paired=[],[]
    rng=np.random.default_rng(lock['seed'])
    for study in ['erp','sleep-supplement']:
        for kind in ['real','injected']:
            for target in ['input','output',*lock['targets']]:
                group=[r for r in rows if r['study']==study and r['kind']==kind and r['target']==target]
                keys=['residual','RMS','outside','changed']+(['P3error','SMEerror','PzRMS'] if study=='erp' else ['deltaDb','slowRetention','spindleRetention'])
                for name in sorted({r['method'] for r in group}):
                    avail=[r for r in group if r['method']==name and r['reachable']]
                    summary.append(dict(study=study,kind=kind,target=target,method=name,n=len(avail),
                        **{k:np.mean([r[k] for r in avail if np.isfinite(r[k])]) if any(np.isfinite(r[k]) for r in avail) else None for k in keys}))
                if target=='input': continue
                for other in ['A','C']:
                    for k in keys:
                        def values(m): return {r['sid']:r[k] for r in group if r['method']==m and r['reachable'] and np.isfinite(r[k])}
                        left,right=values('B'),values(other)
                        d=np.array([left[i]-right[i] for i in sorted(left.keys() & right.keys())])
                        row=dict(study=study,kind=kind,target=target,contrast='B-'+other,metric=k,n=len(d))
                        if len(d): row['mean']=np.mean(d)
                        if len(d)>1:
                            row['low'],row['high']=np.quantile(rng.choice(d,(10000,len(d))).mean(axis=1),[.025,.975])
                            if d.std(ddof=1)>0: row['dz']=d.mean()/d.std(ddof=1)
                        paired.append(row)
    write(out/'paired.csv',paired)
    write(out/'summary.csv',summary)

if __name__=='__main__':
    run(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3])
