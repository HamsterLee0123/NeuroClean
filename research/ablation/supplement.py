"""Additional within-subject checks; no decisions or parameter selection."""
import sys
from pathlib import Path
import numpy as np
import pandas as pd
from score import out,save,contrast
from select_guard import load,frozen,cfg,choose
from metrics import score,mask
from evaluate import rms

work=Path(sys.argv[1])
table=pd.read_csv(out/'matched.csv',dtype={'subject':str})
timecourse=[];eff=[];retained=[];n3=[]
for sid in cfg['sleep']:
    rows=[load(path) for path in sorted(work.glob(f'sleep_{sid}_*.json'))]
    for _,r in table.query("dataset=='sleep' and subject==@person and status=='matched'",local_dict={'person':str(sid)}).iterrows():
        for m,w in rows:
            if m['stage'] not in (2,3):continue
            y=w['G0'];z=y+r.alpha*(w[r.method]-y)
            row=score(w['target'],y,z,mask(len(y),m['mask']),100)
            n3.append(dict(subject=sid,target=r.target,method=r.method,stage=m['stage'],epoch=m['epoch'],**row))
sleep=save('matched-sleep',n3)
for (stage,target),part in sleep.groupby(['stage','target']):
    for key in ['Delta','Sigma','orthogonal','inside','outside','slowMatched','spindleMatched']:
        wide=part.pivot_table(index='subject',columns='method',values=key)
        for a,b in [('G4','G3'),('G5','G4'),('G5','G2'),('G5','G1')]:
            if b in wide and a in wide:
                contrast(eff,'N'+str(stage),target,a,b,key,wide[a]-wide[b])

rule=frozen()
for sid in cfg['test']:
    for domain in ['paired','real']:
        for path in sorted(work.glob(f'{domain}_{sid}_*.json')):
            m,w=load(path)
            z,choice=choose(m,w,rule)
            for i,e in enumerate(m['events']):
                a,b=e['a'],e['b']
                for t in e['trials'][1:]:
                    accepted=not t['fresh'] and t['gain'] is not None and t['gain']>=rule['gain'] and t['off']<=rule['off']
                    y=w['G0'][a:b];candidate=y+t['alpha']*(w['B'][a:b]-y)
                    row=dict(dataset=domain,subject=sid,id=path.stem,first=a,dose=t['alpha'],oldPass=not t['old'],
                             newPass=accepted,chosen=choice[i]==t['alpha'])
                    if domain=='paired':
                        x=w['target'][a:b];noise=y-x
                        row.update(rmseBefore=rms(noise),rmseAfter=rms(candidate-x),
                                   projection=abs((candidate-x)@noise/(noise@noise)) if noise.any() else np.nan)
                    retained.append(row)
            if domain!='real': continue
            # Peak-locked low-pass amplitude and changes outside the proxy windows
            # are observational. Keep all zero-change records in denominators.
            from metrics import locked
            if not m['peaks'] or max(abs(w['held']))>=1000: continue
            support=mask(4000,[(p-250,p+250) for p in m['peaks']])
            w['G7']=z
            for k in ('G0','G1','G2','G3','G4','B','G6','G7'):
                if k not in w:continue
                for t in cfg['alpha']:
                    v=w['G0']+t*(w[k]-w['G0'])
                    timecourse.append(dict(subject=sid,id=path.stem,method=k,alpha=t,
                        outsideProxyUv=rms((v-w['G0'])[~support]),**locked(v,w['held'],m['peaks'],500)))
save('real-proxy',timecourse)
cross=save('trial-comparison',retained)
for domain,part in cross.groupby('dataset'):
    for fn,subset in [('accepted',part.newPass),('newOnly',part.newPass&~part.oldPass),
                      ('withheld',part.oldPass&~part.newPass)]:
        counts=part[subset].groupby('subject').size().reindex(cfg['test'],fill_value=0)
        contrast(eff,domain,'doses',fn,'zero','count',counts)
    if domain=='paired':
        lower=(part.rmseAfter<part.rmseBefore)&(part.projection<1)
        for fn,subset in [('newOnlyUseful',part.newPass&~part.oldPass&lower),('withheldUseful',part.oldPass&~part.newPass&lower)]:
            counts=part[subset].groupby('subject').size().reindex(cfg['test'],fill_value=0)
            contrast(eff,domain,'doses',fn,'zero','count',counts)
save('secondary-effects',eff)
