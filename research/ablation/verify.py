"""Checks on published tables. No source recordings needed."""
from pathlib import Path
import numpy as np
import pandas as pd
from select_guard import frozen,cfg
from score import out,matched

def table(file):
    return pd.read_csv(out/(file+'.csv'),dtype={'subject':str})

frozen()
assert set(cfg['development']).isdisjoint(cfg['test'])
assert np.allclose(cfg['alpha'],np.arange(21)/20)
b=table('blocks')
for dataset,n in dict(real=40,paired=40,sleep=100,identity=100,net=64,video=45).items():
    raw=b[(b.dataset==dataset)&(b.method=='G0')]
    assert len(raw)==n
    if dataset in ('paired','real'): assert set(map(int,raw.subject))==set(cfg['test'])
assert not len(b[(b.fs==100)&b.method.isin(['G6','G7','C21','B'])])
assert (b[b.method=='G5'].outside==0).all()
assert not b[b.method=='G0'].changed.any()
assert (table('sweep').query('alpha==0').changeUv==0).all()
trials=table('trials')
assert (trials.groupby(['dataset','subject','block','a']).alpha.nunique()==21).all()
assert (trials[trials.alpha==0].correction==0).all()
assert table('events').query('G7>0').groupby(['dataset','subject','block']).size().max()<=1
q=table('matched')
hit=q.status=='matched'
assert np.allclose(q.R[hit],q.target[hit],atol=1e-7) and q.alpha[hit].between(0,1).all()
assert q.alpha[~hit].isna().all()
# An overshoot gives two crossings and must match the first one.
w={'G0':np.array([1.,0.]),'target':np.zeros(2),'test':np.array([-1.,2.])}
assert matched([(None,w,None)],'test',.5)==(.25,'matched')
assert matched([(None,w,None)],'G0',.9)==(None,'unreachable')
assert matched([(None,w,None)],'missing',.9)==(None,'incomplete')
print('Protocol, cohort coverage, mask, dose and matching checks passed.')
