"""Run from repo root with the test output directory as the argument."""
import csv, json, sys
from pathlib import Path
import numpy as np
from score import lock, crossing, residual, p3
from night import mask, kept

grid=np.linspace(0,1,21)
assert crossing(lambda t:1-.2*t,grid,.5) is None
assert abs(crossing(lambda t:1-.4*t,grid,.75)-.625)<1e-9
a=np.array([[1.,2.,0.,-1.,-2.]])
r,_=residual(a*0,a,np.array([[-1.,-2.,0.,-1.,-2.]]),[(0,2),(3,5)],None,'injected')
assert r(1)==1  # absolute per site, no cancellation
r,_=residual(a*0,a,-a,[(0,2),(3,5)],None,'injected')
assert r(1)==0 and r(.5)==.5
assert not mask(np.zeros(3000)).any()
x=np.sin(2*np.pi*np.arange(3000)/100)*60
n,m,d=kept(x,x,3)
assert n>0 and n==m==d
p=np.zeros(256*4)
p[256+77:256+154]=4
p[512+77:512+154]=8
nt,ns,amp,sme=p3(p,[dict(onset=i,correct=True,label='target' if i<3 else 'standard') for i in [1,2,3]])
assert (nt,ns,amp)==(2,1,6) and abs(sme-2)<1e-9
root=Path(sys.argv[1])
rows=list(csv.DictReader((root/'subjects.csv').open()))
for study,label in [('sleep','sleep-supplement'),('erp','erp')]:
    spec=lock[study]
    assert not set(spec['validation']).intersection(spec['test'])
    for condition in ['real','injected']:
        for method in 'ABC':
            group=[r for r in rows if (r['study'],r['kind'],r['method'])==(label,condition,method)]
            assert len(group)==len(spec['test'])*(2+len(lock['targets']))
            assert {int(r['sid']) for r in group}==set(spec['test'])
            for r in group:
                if r['reachable']=='False':
                    assert not r['residual'] and not r['strength']
                elif r['target'] not in ('input','output'):
                    assert 0<=float(r['strength'])<=1 and abs(float(r['residual'])-float(r['target']))<1e-6
print("All checks passed.")
