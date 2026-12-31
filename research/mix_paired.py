"""Matched, synchronized injection control using the historical Eye-2 montage."""
import hashlib
import json
from pathlib import Path
import sys
import numpy as np
from scipy.optimize import brentq
from eye2.benchmark import paired_input, traditional, NAMES, STEPS
from evaluate import sources, run

root = Path(sys.argv[1])
padding = "line" if "--line" in sys.argv else "constant"
out = "mix-paired-line" if padding == "line" else "mix-paired"
for line in Path("research/eye.sha256").read_text().splitlines():
    digest, name = line.split()
    assert hashlib.sha256((root / "pursue" / name).read_bytes()).hexdigest() == digest
noise = sources(root)[2][1]
rows = []
for j, sid in enumerate([1008,1009,1010,1011,1013]):
    base, injected, mask = paired_input(root/"pursue",sid,noise,j,padding)
    original = base[:-1] - base[:-1].mean(0)
    raw, methods, ica = traditional(injected)
    if ica.n_iter_ >= 1000:
        del methods["ica"]
    x = raw[:-1]
    cnn, _ = run(x,100,NAMES,batch="erp",study=True)
    methods.update({name:cnn[name] for name in ["Mix-T","Mix-F"]})
    z = x-original
    # The historical resampling protocol can introduce large endpoint transients.
    edge = np.arange(x.shape[1]) < 200
    edge |= edge[::-1]
    row = dict(subject=sid, iterations=ica.n_iter_, excluded=ica.exclude, methods={},
               edgeEnergyFraction=np.sum(original[:,edge]**2)/np.sum(original**2))
    # Sufficient statistics for the entire correction path, one dose per method.
    for name,y in methods.items():
        d = y-x
        row["methods"][name] = dict(
            projection=(d*z).sum()/(z*z).sum(),
            outsideUv=np.sqrt(np.mean(d[:,~mask]**2)),
            noise2=np.sum(z*z)/np.sum(original**2),
            delta2=np.sum(d*d)/np.sum(original**2))
    rows.append(row)
    print(sid,ica.n_iter_,flush=True)

report = {}
for name in ["ica","regression","Mix-T","Mix-F"]:
    stats = [row["methods"].get(name) for row in rows]
    if None in stats:
        continue  # no unmatched participant subsets on the shared curve
    def metrics(t):
        return dict(strength=t,
            residual=np.mean([abs(1+t*v["projection"]) for v in stats]),
            outsideUv=np.mean([t*v["outsideUv"] for v in stats]),
            rrmse=np.mean([np.sqrt(v["noise2"]*(1+2*t*v["projection"])+t*t*v["delta2"]) for v in stats]))
    sweep = [metrics(t) for t in STEPS]
    matched = {}
    for target in [.75,.90]:
        for a,b in zip(sweep,sweep[1:]):
            if a["residual"] >= target >= b["residual"]:
                matched[str(target)] = metrics(brentq(lambda t:metrics(t)["residual"]-target,
                                                      a["strength"],b["strength"]))
                break
    report[name] = dict(sweep=sweep,matched=matched)
    print(name,sweep[-1],matched,flush=True)
Path(f"research/{out}.json").write_text(json.dumps(dict(rows=rows,methods=report),indent=2,allow_nan=False)+"\n")
