"""Fetch public PURSUE only. Verify with manifest before analysis."""
import subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

root = Path(sys.argv[1]) / "pursue"
root.mkdir(parents=True,exist_ok=True)

def fetch(s):
    for tail in ["events.tsv","eeg.set"]:
        name = f"sub-{s}/eeg/sub-{s}_task-FacePerception_{tail}"
        file = root / f"{s}_{tail}"
        if file.exists(): continue
        for url in ["https://s3.amazonaws.com/openneuro.org/ds007096/"+name,
                    "https://openneuro.org/crn/datasets/ds007096/snapshots/1.0.0/files/"+name.replace("/",":")]:
            tmp = file.with_suffix(".part")
            if not subprocess.call(["curl","-fsSL","--max-time","120","--retry","1",url,"-o",tmp]):
                tmp.replace(file)
                break
        print(file, file.stat().st_size if file.exists() else "missing",flush=True)

with ThreadPoolExecutor(4) as pool:
    list(pool.map(fetch,[1008,1009,1010,1011,1013,*range(1014,1024)]))

(root.parent/"EEG-IO").mkdir(exist_ok=True)
for sid in range(16,20):
    for tail in ["data","labels"]:
        name=f"EEG-IO/S{sid}_{tail}.csv"
        if (root.parent/name).exists(): continue
        subprocess.run(["curl","-fsSL","--retry","2","https://raw.githubusercontent.com/EkanshGupta/blink_auth/master/data/"+name,"-o",root.parent/name],check=True)
