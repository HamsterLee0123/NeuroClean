"""Aggregate leads/blocks before resampling paired participants."""
import csv
import json
import sys
from pathlib import Path

import numpy as np

out = Path(sys.argv[1])
scores = json.loads((out/'scores.json').read_text())
subjects = sorted({s['sid'] for s in scores})
modes = list(dict.fromkeys(s['mode'] for s in scores))
metrics = ['projection', 'rmsError', 'orthogonal', 'outside', 'identity', 'heldR']
means = {}
with (out/'subjects.csv').open('w', newline='') as f:
    w = csv.writer(f)
    w.writerow(['mode','sid',*metrics])
    for mode in modes:
        rows = []
        for sid in subjects:
            group = [s for s in scores if s['sid']==sid and s['mode']==mode]
            row = []
            for k in metrics:
                values = [s[k] for s in group if s.get(k) is not None]
                row.append(np.mean(values) if values else np.nan)
            rows.append(row)
            w.writerow([mode,sid,*row])
        means[mode] = np.array(rows)

rng = np.random.default_rng(4821)
with (out/'paired.csv').open('w', newline='') as f:
    w = csv.writer(f)
    w.writerow(['mode','minus','metric','n','mean_diff','ci_low','ci_high','paired_dz'])
    for mode in ['rest','erp','tf']:
        for other in [mode+'-early','production','original']:
            for k,d in zip(metrics,(means[mode]-means[other]).T):
                d = d[np.isfinite(d)]
                if not len(d):
                    w.writerow([mode,other,k,0])
                    continue
                boot = rng.choice(d,(10000,len(d))).mean(axis=1)
                sd = d.std(ddof=1) if len(d)>1 else 0
                w.writerow([mode,other,k,len(d),d.mean(),*np.quantile(boot,[.025,.975]),d.mean()/sd if sd else ''])
