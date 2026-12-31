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
local = "--local" in sys.argv
if local:
    from evaluate import sources, rms
    from scipy.signal import resample_poly, windows
    eye = resample_poly(sources(root)[2][1],25,64,axis=1)[:,50:150]*windows.tukey(100,.1)
    eye = eye*(50/rms(eye))[:,None]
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
    payload = sample
    command = ["node","research/mix-sleep.mjs"]
    if local:
        command.append("--local")
        payload = np.c_[sample, eye[(50*sid+np.arange(len(sample))) % len(eye)]]
    p = subprocess.run(command, input=payload.astype("<f4").tobytes(),
                       capture_output=True, check=True)
    methods = json.loads(p.stderr)
    waves = np.frombuffer(p.stdout,"<f4").reshape(len(ids), len(methods), 3000)
    assert np.array_equal(waves[:,0], sample)
    n3 = y[ids] == 3
    delta = power(sample[n3], 100)[:,0]
    for col, (name,result) in enumerate(methods.items()):
        z = waves[:,col]
        db = 10*np.log10(power(z[n3],100)[:,0]/delta)
        if local:
            diff = z.astype(float)-sample
            assert not diff[:,:1450].any() and not diff[:,1550:].any()
            error = diff[:,1450:1550]
            local_base = power(sample[n3,1450:1550],100)[:,0]
            local_delta = power(z[n3,1450:1550],100)[:,0]
            result["insideAbsDeltaDb"] = float(abs(10*np.log10(local_delta/local_base)).mean())
            result["insideRmseUv"] = rms(error).mean()
            if name == "injected" or name.startswith(("ocular","matched")):
                noise = waves[:,list(methods).index("injected"),1450:1550].astype(float)-sample[:,1450:1550]
                result["residual"] = abs((error*noise).sum(1)/(noise**2).sum(1)).mean()
        else:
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
    if local:
        for key in ("residual","insideRmseUv","insideAbsDeltaDb","strength"):
            if key in values[0]:
                s[key] = np.mean([v[key] for v in values])
    else:
        s["n3Crossings"] = sum(v["n3Crossings"] for v in values)
    for kind in ["slow","spindle"]:
        s[kind] = {k:sum(v[kind][k] for v in values) for k in ["detected","matched"]}
    summary[name] = s
print(summary)
path = "research/mix-sleep-local.json" if local else "research/mix-sleep.json"
Path(path).write_text(json.dumps(dict(epochs=sum(r["n"] for r in rows) if local else len(y),rows=rows,summary=summary),allow_nan=False,indent=2)+"\n")
