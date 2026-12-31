"""Local contamination on the frozen 128-pair pool. No extrapolation."""
import json
import sys
from pathlib import Path
import numpy as np
from scipy.signal.windows import tukey
from scipy.optimize import brentq
from evaluate import sources, run, rms, power

_, _, test = sources(Path(sys.argv[1]))
eeg, eye = [z[32:160] for z in test[:2]]
ref = (15*eeg).astype("f4")
mask = np.zeros(512)
mask[128:384] = tukey(256,.10)
a = mask*eye
x = (ref+a*(15/rms(a))[:,None]).astype("f4")
noise = x.astype(float)-ref
names = list(map(str,range(len(x))))
outputs, _ = run(x,256,names,batch=True,study=True)
controls, _ = run(ref,256,names,batch=True,study=True)
base = power(ref,256)[:,0]
report = {}
for name in ["BP","T","F","Mix-T","Mix-F"]:
    delta = outputs[name].astype(float)-x
    def residual(t):
        return np.mean(abs(((noise+t*delta)*noise).sum(1)/(noise*noise).sum(1)))
    def metrics(t):
        y = x+t*delta
        return dict(strength=float(t), residual=residual(t), outsideUv=rms((y-x)[:,mask==0]).mean(),
                    rrmse=(rms(y-ref)/rms(ref)).mean(),
                    deltaErrorDb=np.mean(abs(10*np.log10(power(y,256)[:,0]/base))))
    sweep = [metrics(t) for t in np.linspace(0,1,21)]
    matched = {}
    for target in [.5,.75]:
        for left,right in zip(sweep,sweep[1:]):
            if left["residual"] >= target >= right["residual"]:
                t = brentq(lambda t:residual(t)-target,left["strength"],right["strength"])
                matched[str(target)] = metrics(t)
                break
    label = "Real-"+name if name in ("T","F") else name
    report[label] = dict(identityRrmse=(rms(controls[name]-ref)/rms(ref)).mean(),sweep=sweep,matched=matched)
    print(label,sweep[-1],matched,flush=True)
Path("research/mix-pareto.json").write_text(json.dumps(report,allow_nan=False,indent=2)+"\n")
