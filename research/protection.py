"""Paired exploratory stress test. From root: python research/protection.py SLEEP_EDF_ROOT"""
import hashlib
import json
from pathlib import Path
import subprocess
import sys

import numpy as np
import pyedflib

root = Path(sys.argv[1])
files = []
for line in Path("research/sleep.sha256").read_text().splitlines():
    digest, name = line.split()
    path = root / name
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(name)
    files.append(path)

# Systematic sample of ten unique 30 s epochs per subject per stage.
windows = []
for psg in sorted(p for p in files if p.name.endswith("PSG.edf")):
    hyp, = [p for p in files if p.name.startswith(psg.name[:6]) and p != psg]
    with pyedflib.EdfReader(str(psg)) as rec, pyedflib.EdfReader(str(hyp)) as ann:
        assert rec.getStartdatetime() == ann.getStartdatetime()
        channels = [rec.getSignalLabels().index(s) for s in ("EEG Fpz-Cz", "EOG horizontal")]
        assert all(rec.getSampleFrequency(i) == 100 and rec.getPhysicalDimension(i) == "uV" for i in channels)
        annotations = list(zip(*ann.readAnnotations()))
        for codes in (["Sleep stage 2"], ["Sleep stage 3", "Sleep stage 4"]):
            starts = [t for a, d, label in annotations if label in codes
                      for t in range(int(a), int(a+d)-29, 30)]
            assert len(starts) >= 10
            for j in np.linspace(0, len(starts)-1, 10, dtype=int):
                windows.append([rec.readSignal(i, (starts[j]+11)*100, 800).tolist() for i in channels])

assert len(windows) == 200
out = subprocess.check_output(["node","research/protection.mjs"], input=json.dumps(windows), text=True)
# subject × stage × window × sign × method. Resample subjects, never individual windows.
errors = np.array(json.loads(out)).reshape(10,2,10,3,5,2).mean(axis=2)
rng = np.random.default_rng(4821)
idx = rng.integers(10, size=(10000,10))
results = {}
for stage, values in zip(["N2","N3"], errors.swapaxes(0,1)):
    results[stage] = []
    for trial in [values[:,0], values[:,1:].mean(axis=1)]:
        matrix = trial[...,0]
        delta = matrix[:,4] - matrix[:,3]
        ci = np.percentile(delta[idx].mean(axis=1), [2.5,97.5])
        results[stage].append(dict(deltaDb=trial[...,1].mean(axis=0).tolist(), means=matrix.mean(axis=0).tolist(),
            paired=[float(delta.mean()), *ci.tolist()], subjects=matrix.tolist()))
Path("model/protection-study.js").write_text("export const sleepAudit = "+json.dumps(results)+";\n")
