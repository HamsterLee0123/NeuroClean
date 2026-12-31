"""Freeze before test. There is no reference argument in choose()."""
import hashlib, itertools, json
from pathlib import Path
import numpy as np
from data import cfg,here,rms

def load(path):
    with np.load(path.with_suffix('.npz')) as npz:
        arrays={k:npz[k].astype(float) for k in npz.files if k!='target'}
        if path.name.split('_')[0] not in ('real','video'):
            arrays['target']=npz['target'].astype('f4').astype(float)
    return json.loads(path.read_text()),arrays

def reason(t,rule):
    return t['fresh']+(['benefit'] if t['gain'] is None or t['gain']<rule['gain'] else [])+(
        ['offAxis'] if t['off']>rule['off'] else [])

def choose(meta,w,rule,mode='fresh',dose=None):
    y=w['G0']
    correction=np.zeros_like(y)
    choices=[]
    for e in meta['events']:
        trials=e['trials']
        good=[t for t in trials[1:] if (dose is None or t['alpha']==dose) and
              not (t['old'] if mode=='old' else reason(t,rule))]
        best=min(good,key=lambda t:(t['proxy'],t['alpha'])) if good else trials[0]
        a,b=e['a'],e['b']
        correction[a:b]=np.maximum(correction[a:b],best['alpha'])
        choices.append(best['alpha'])
    return y+correction*(w['B']-y),choices

def loss(z,w):
    x=w['target']; a=w['G0']-x; error=z-x
    if not a.any(): return float(rms(error)/rms(x))
    p=error@a/(a@a)
    return float(abs(p)+rms(error-p*a)/rms(x))

def develop(work):
    grid=[]
    for gain,off in itertools.product(cfg['gainGrid'],cfg['offAxisGrid']):
        row=dict(gain=gain,off=off)
        scores=[]
        for sid in cfg['development']:
            cases=[load(work/f'paired_{sid}_{j:02}.json') for j in range(4)]
            vals=[loss(choose(meta,w,row)[0],w) for meta,w in cases]
            scores.append(float(np.mean(vals[:3])+vals[-1]))
        grid.append(dict(**row,scores=scores,loss=float(np.mean(scores))))
    best=min(grid,key=lambda r:(r['loss'],r['off'],-r['gain']))
    digest={p:hashlib.sha256((here/p).read_bytes()).hexdigest() for p in
            ['protocol.json','baseline.sha256','data.sha256','guard.mjs','worker.mjs','select_guard.py','data.py']}
    lock=dict(rule=dict(gain=best['gain'],off=best['off']),grid=grid,digests=digest)
    file=here/'lock.json'
    if file.exists():
        if lock!=json.loads(file.read_text()): raise ValueError("Development replay differs from frozen rule")
    else:
        file.write_text(json.dumps(lock,indent=2)+'\n')
    print(lock['rule'],[round(g['loss'],6) for g in grid])

def frozen():
    lock=json.loads((here/'lock.json').read_text())
    for name,digest in lock['digests'].items():
        if hashlib.sha256((here/name).read_bytes()).hexdigest()!=digest: raise ValueError(name)
    return lock['rule']
