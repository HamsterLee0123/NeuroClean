import itertools,json,time,sys,platform
from collections import defaultdict
import numpy as np
import pandas as pd
from scipy.optimize import brentq
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import GroupKFold
from sleep import epochs,features,score as classify
from data import cfg,here,rms
from select_guard import choose,reason,frozen,load
from metrics import score,mask,locate,locked,spectral,corr

methods=['G0','G1','G2','G3','G4','G5','B','G6','G7','C21']
out=here/'results'
out.mkdir(exist_ok=True)
def save(name,rows):
    frame=pd.DataFrame(rows)
    frame.to_csv(out/(name+'.csv'),index=False,float_format='%.9g')
    return frame

def matched(blocks,method,target):
    # Solve on all absolute-affine pieces; no extrapolation, even on overshoot.
    if not all(method in w for _,w,_ in blocks): return None,'incomplete'
    slopes=[]
    for _,w,_ in blocks:
        a=w['G0']-w['target']
        slopes.append((w[method]-w['G0'])@a/(a@a))
    f=lambda t:np.mean(np.abs(1+t*np.array(slopes)))-target
    knots=sorted({0.,1.,*(-1/v for v in slopes if v < -1)})
    for l,h in zip(knots,knots[1:]):
        if f(l)>=0>=f(h):return brentq(f,l,h),'matched'
    return None,'unreachable'

def unavailable(m,k,d):
    if k=='G1':return 'no EOG' if d=='video' else 'reference QC '+str(m['reg']['excluded'])
    if k=='G2':return m['ica']['failure']
    if k=='G5':return 'no human labels'
    return '100 Hz below minimum'

def subject_stat(df):
    fields=['R','D','energy','orthogonal','inside','outside','rrmse','snrGain','correlation',
            'Delta','Theta','Alpha','Sigma','Beta','outsideDelta','edgeUv','changed','falseEdit','peak','p2p','absR','changeUv']
    key=['dataset','subject','condition','method']
    g=df.groupby(key)
    s=g[[k for k in fields if k in df]].mean()
    s['n']=g.size()
    for k in ['slow','spindle']:
        for post in ['N','Detected','Matched','Exposed','Kept']:
            s[k+post]=g[k+post].sum(min_count=1)
        s[k+'Retention']=s[k+'Matched']/s[k+'N']
    return s.reset_index()

def contrast(rows,dataset,level,a,b,key,dif):
    values=np.array(dif,float)
    values=values[np.isfinite(values)]
    n=len(values)
    if not n: return
    row=dict(dataset=dataset,level=level,left=a,right=b,metric=key,n=n,difference=values.mean())
    if n>1:
        rng=np.random.default_rng(cfg['seed'])
        l,h=np.percentile(rng.choice(values,(cfg['bootstrap'],n)).mean(axis=1),[2.5,97.5])
        row.update(lo=l,hi=h,dz=values.mean()/values.std(ddof=1) if values.std()>1e-12 else np.nan)
    rows.append(row)

def pairs(result,df,level,cols):
    for d,part in df.groupby('dataset'):
        if d=='net': continue
        indexed={k:v.set_index('subject') for k,v in part.groupby('method')}
        for a,b in itertools.combinations(indexed,2):
            both=indexed[a].index.intersection(indexed[b].index)
            for k in cols:
                if k in part:
                    contrast(result,d,level,a,b,k,indexed[a].loc[both,k]-indexed[b].loc[both,k])

def sleep_scores(root,records):
    xs=[];ys=[];groups=[];rows=[]
    for sid in cfg['sleep']:
        eeg,y=epochs(root,sid)
        xs.append(features(eeg[:,1100:1900]));ys.extend(y);groups.extend([sid]*len(y))
    x,y,g=np.vstack(xs),np.array(ys),np.array(groups)
    for train,test in GroupKFold(5).split(x,y,g):
        fit=RandomForestClassifier(n_estimators=120,class_weight='balanced',random_state=4821,n_jobs=2).fit(x[train],y[train])
        for sid in np.unique(g[test]):
            for dataset in ['identity','sleep']:
                blocks=records[dataset,str(sid)]
                for method in methods[:6]:
                    if not all(method in w for _,w,_ in blocks):continue
                    f=features(np.stack([w[method] for _,w,_ in blocks]))
                    actual=[m['stage'] for m,_,_ in blocks]
                    stats=classify(actual,fit.predict(f))
                    matrix=np.array(stats.pop('confusion'))
                    rows.append(dict(dataset=dataset,subject=str(sid),method=method,**stats,
                                     **dict(zip(['W','N1','N2','N3','REM'],matrix.diagonal()/matrix.sum(1)))))
    return save('staging',rows)

def analyze(root,work):
    rule=frozen()
    blocks=[];trials=[];cases=[];fail=[];locations=[];sweeps=[];timings=[];matches=[];chain=[];effects=[]
    records=defaultdict(list)
    for p in sorted(work.glob('*.json')):
        dataset,sid,j=p.stem.split('_')
        if dataset=='paired' and int(sid) in cfg['development']:continue
        meta,w=load(p)
        y=w['G0']; fs=meta['fs']; n=len(y)
        oracle=meta['mask']; known='target' in w
        m=mask(n,oracle or [])
        cond=('injected' if m.any() else 'control') if known else 'observed'
        tag=dict(dataset=dataset,subject=sid,block=int(j),condition=cond,fs=fs)
        if dataset=='identity':
            # A forced-write negative control for the mask arm.
            a,b=350,450
            fade=np.minimum(1,np.minimum(np.arange(100),np.arange(99,-1,-1))/5)
            w['forcedF']=y.copy()
            w['forcedF'][a:b]+=(.5-.5*np.cos(np.pi*fade))*(w['G4']-y)[a:b]
        if dataset=='video': w['manualCenter']=w.pop('G5')
        if dataset=='real':
            h=w['held']
            if np.ptp(h)<.1 or abs(corr(h,y))>=.99999 or max(abs(h))>=1000:
                meta['peaks']=[]
            if not meta['peaks']: fail.append(dict(**tag,method='label',reason='no usable HEOG peak'))
        if 'B' in w:
            t=time.perf_counter()
            w['G7'],selection=choose(meta,w,rule)
            meta['ms']['G7select']=1000*(time.perf_counter()-t)
            w['C21'],old=choose(meta,w,rule,'old')
            if known:
                for name,intervals in [('detector',meta['raw']),('resolved',meta['pred'])]:
                    locations.append(dict(**tag,mask=name,**locate(m,mask(n,intervals),fs,cfg['eventIoU'])))
            for e,d,c in zip(meta['events'],selection,old):
                a,b=e['a'],e['b']
                row=dict(**tag,a=a,b=b,baseline=e['reason'],G6=e['selected']/100,C21=c,G7=d,
                         status='modified_uncertain' if d else 'retained_uncertain')
                if known:
                    err=lambda z:rms(z[a:b]-w['target'][a:b])
                    row.update(before=err(y),after=err(w['G7']),old=err(w['G6']),overlap=m[a:b].mean())
                valid=0;passed=0
                for candidate in e['trials']:
                    value=candidate['alpha']
                    rejects=reason(candidate,rule) if value else []
                    valid+=int(value>0 and (candidate['gain'] or 0)>=rule['gain'])
                    passed+=int(value>0 and not rejects)
                    z=y[a:b]+value*(w['B'][a:b]-y[a:b])
                    trials.append(dict(**tag,a=a,b=b,**candidate,oldFailures='|'.join(candidate['old']),
                                       newFailures='|'.join(rejects),rmse=rms(z-w['target'][a:b]) if known else None,
                                       correction=rms(z-y[a:b])))
                cases.append(dict(**row,valid=valid,passed=passed))
            if known and m.any():
                for dose in cfg['alpha']:
                    for k,z in [('A',y+dose*(w['G5']-y)),('B',y+dose*(w['B']-y)),
                                ('C',choose(meta,w,rule,'old',dose)[0]),('D',choose(meta,w,rule,'fresh',dose)[0])]:
                        chain.append(dict(**tag,method=k,dose=dose,**score(w['target'],y,z,m,fs,False)))
        for k in methods:
            if k not in w and not(k=='G5' and dataset=='video'):
                fail.append(dict(**tag,method=k,reason=unavailable(meta,k,dataset)))
        timings.append(dict(**tag,**meta['ms'],icaBatchMs=meta['ica']['ms'],fitIterations=meta['ica'].get('iterations'),
                            excluded=meta['ica'].get('excluded'),raw=meta.get('raw'),resolved=meta.get('pred'),
                            oracle=oracle,heldPeaks=meta.get('peaks'),screen=meta.get('screen'),skipped=meta.get('skipped'),
                            source=meta.get('eye'),start=meta.get('start'),epoch=meta.get('epoch'),snr=meta.get('snr')))
        records[dataset,sid].append((meta,w,m))
        for k,z in w.items():
            if k in ['held','target']: continue
            row=dict(**tag,method=k,stage=meta.get('stage'),snr=meta.get('snr'),changeUv=rms(z-y))
            if known:
                row.update(score(w['target'],y,z,m,fs))
            else:
                row.update(locked(z,w.get('held'),meta['peaks'],fs),changed=np.mean(z!=y),
                           outside=rms((z-y)[~m]) if dataset=='video' else np.nan,**spectral(y,z,fs))
            blocks.append(row)
            if cond=='control': continue
            for alpha in cfg['alpha']:
                u=y+alpha*(z-y)
                if known: v=score(w['target'],y,u,m,fs,False)
                else: v=locked(u,w.get('held'),meta['peaks'],fs)
                sweeps.append(dict(**tag,method=k,alpha=alpha,changeUv=rms(u-y),**v))
    df=save('blocks',blocks)
    save('trials',pd.DataFrame(trials).drop(columns=['old','fresh']))
    save('events',cases);save('timing',timings);save('failures',fail)
    save('location',locations);save('chain',chain);save('sweep',sweeps)
    subjects=save('subjects',subject_stat(df))
    for (d,sid),entries in records.items():
        if d in ('real','video','identity'): continue
        injected=[e for e in entries if e[2].any()]
        for method in methods:
            for goal in cfg['target']:
                t,status=matched(injected,method,goal)
                row=dict(dataset=d,subject=sid,method=method,target=goal,status=status,alpha=t)
                if t is not None:
                    metrics=[]
                    for meta,w,m in injected:
                        u=w['G0']+t*(w[method]-w['G0'])
                        metrics.append(score(w['target'],w['G0'],u,m,meta['fs']))
                    part=pd.DataFrame(metrics)
                    row.update(part.mean().to_dict())
                    assert abs(row['R']-goal)<1e-7
                    for k in ['slow','spindle']:
                        for post in ['N','Matched','Exposed','Kept','Detected']: row[k+post]=part[k+post].sum()
                        if row[k+'N']: row[k+'Retention']=row[k+'Matched']/row[k+'N']
                matches.append(row)
    table=save('matched',matches)
    measures=['R','D','inside','orthogonal','outside','Delta','Theta','Alpha','Sigma','Beta','rrmse','slowRetention','spindleRetention']
    for target,part in table[table.status=='matched'].groupby('target'):
        pairs(effects,part,target,measures)
    for c,part in subjects.groupby('condition'):
        # Require complete blocks, including unmodified cases.
        part=part[part.n==part.groupby(['dataset','subject']).n.transform('max')]
        pairs(effects,part,c,measures+['changed','falseEdit','peak','absR','changeUv'])
    stage=sleep_scores(root,records)
    pairs(effects,stage,'staging',['macroF1','kappa','W','N1','N2','N3','REM'])
    save('paired-effects',effects)
