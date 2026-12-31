"""Run the frozen NC-Eye-1 sleep protocol with browser Mix inference."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import GroupKFold
from sleep import epochs, features, score, SEED
from evaluate import power
from scipy.signal import butter, sosfiltfilt


def slow_crossings(epochs):
    # Independent continuous 30 s check, without the browser's 8 s window boundaries.
    sos = butter(2, [.3,2], btype="bandpass", fs=100, output="sos")
    count = 0
    for y in sosfiltfilt(sos, epochs):
        edges = np.flatnonzero((y[:-1] >= 0) & (y[1:] < 0)) + 1
        for a,b in zip(edges,edges[1:]):
            cycle = y[a:b]
            if 80 <= b-a <= 200 and cycle.min() <= -20 and cycle.max() >= 20 and np.ptp(cycle) >= 75:
                count += 1
    return count


root = Path(sys.argv[1])
for line in Path("research/sleep.sha256").read_text().splitlines():
    digest, name = line.split()
    assert hashlib.sha256((root / name).read_bytes()).hexdigest() == digest
xs, ys, groups, rows = [], [], [], []
for sid in range(10):
    x, y = epochs(root, sid)
    xs.append(features(x))
    ys.append(y)
    groups.extend([sid]*len(y))
    ids = []
    for stage in range(5):
        ix = np.flatnonzero(y == stage)
        ids.extend(ix[np.linspace(0, len(ix)-1, min(10,len(ix)), dtype=int)])
    sample = x[ids]
    p = subprocess.run(["node","research/mix-sleep.mjs"], input=sample.astype("<f4").tobytes(),
                       capture_output=True, check=True)
    methods = json.loads(p.stderr)
    waves = np.frombuffer(p.stdout,"<f4").reshape(len(ids), len(methods), 3000)
    assert np.array_equal(waves[:,0], sample)
    n3 = y[ids] == 3
    delta = power(sample[n3], 100)[:,0]
    for col, result in enumerate(methods.values()):
        z = waves[:,col]
        db = 10*np.log10(power(z[n3],100)[:,0]/delta)
        result["n3Crossings"] = slow_crossings(z[n3])
        result.update(deltaDb=float(db.mean()), absDeltaDb=float(abs(db).mean()), features=features(z))
    rows.append(dict(subject=sid, labels=y[ids], n=len(ids), methods=methods))
    print("Sleep", sid, flush=True)
x, y, groups = np.concatenate(xs), np.concatenate(ys), np.array(groups)
for train, test in GroupKFold(5).split(x,y,groups):
    model = RandomForestClassifier(n_estimators=120, random_state=SEED,
        class_weight="balanced", n_jobs=2).fit(x[train],y[train])
    for sid in np.unique(groups[test]):
        row = rows[sid]
        labels = row.pop("labels")
        for result in row["methods"].values():
            pred = model.predict(result.pop("features"))
            result["macroF1"] = score(labels,pred)["macroF1"]
summary = {}
for name in methods:
    values = [r["methods"][name] for r in rows]
    s = {k:float(np.mean([v[k] for v in values])) for k in ["macroF1","deltaDb","absDeltaDb"]}
    s["n3Crossings"] = sum(v["n3Crossings"] for v in values)
    for kind in ["slow","spindle"]:
        s[kind] = {k:sum(v[kind][k] for v in values) for k in ["detected","matched"]}
    summary[name] = s
print(summary)
Path("research/mix-sleep.json").write_text(json.dumps(dict(epochs=len(y),rows=rows,summary=summary),allow_nan=False,indent=2)+"\n")
