"""PURSUE replay. No tuning and no substitution for missing independent references."""
import csv
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import mne
import numpy as np
from evaluate import order_pursue
from scipy.signal import butter, sosfiltfilt

root = Path(sys.argv[1])
mode = sys.argv[2] if len(sys.argv) > 2 else "local"
assert mode in ["whole","local","hp"]
mne.set_log_level("ERROR")
for line in Path("research/eye.sha256").read_text().splitlines():
    digest, name = line.split()
    assert hashlib.sha256((root / name).read_bytes()).hexdigest() == digest
rows = []
for sid in [1008,1009,1010,1011,1013]:
    raw = mne.io.read_raw_eeglab(root/f"{sid}_eeg.set", preload=True)
    order_pursue(raw)
    assert raw.info['sfreq'] == 500
    with open(root/f"{sid}_events.tsv") as f:
        events = [int(e["sample"]) for e in csv.DictReader(f,delimiter="\t")
                  if e["value"].isdigit() and 1<=int(e["value"])<=180]
    start = events[10]-500
    x = (raw.get_data(start=start,stop=start+32000)*1e6).astype("<f4")
    names = raw.ch_names
    assert x.shape == (32,32000)
    # Match the historical research-only ICA rule on EEG and VEOG L.
    picks = list(range(29))+[31]
    src = mne.io.RawArray(x[picks].astype(float)*1e-6,
            mne.create_info([names[i] for i in picks],500,["eeg"]*29+["eog"]))
    fit = src.copy().filter(1.,None,picks="all")
    for rank in [None,12]:
        ica = mne.preprocessing.ICA(n_components=rank,method="fastica",random_state=4821,max_iter=1000)
        ica.fit(fit,decim=2)
        if ica.n_iter_ < 1000: break
    if ica.n_iter_ >= 1000: raise RuntimeError(f"ICA failed to converge, {sid}")
    scores = ica.score_sources(fit,target="VEOG L",score_func="pearsonr",l_freq=1,h_freq=10)
    ica.exclude = np.flatnonzero(abs(scores)>=.4).tolist()
    out = ica.apply(src.copy()) if ica.exclude else src
    fp = (out.get_data(picks=["FP1","FP2"])*1e6).astype("<f4")
    # Preserve hardware and local quality flags measured before high-pass.
    filtered = b""
    if mode == "hp":
        filtered = sosfiltfilt(butter(2,.5,btype="highpass",fs=500,output="sos"),x[29:]).astype("<f4").tobytes()
    p = subprocess.run(["node","research/mix-real.mjs",json.dumps(names),mode],
        input=x.tobytes()+fp.tobytes()+filtered,stdout=subprocess.PIPE,check=True)
    row = dict(subject=sid, excluded=ica.exclude,rank=ica.n_components_,iterations=ica.n_iter_,**json.loads(p.stdout))
    rows.append(row)
    print(sid,[(v["channel"],len(v["test"]),v["reference"],v["regression"]["excluded"]) for v in row["leads"]],flush=True)
Path(f"research/mix-real-{mode}-guard.json").write_text(json.dumps(rows,ensure_ascii=False,indent=2,allow_nan=False)+"\n")
