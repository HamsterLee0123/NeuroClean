"""From repo root with PYTHONPATH=research. See ../mix-ablation.md."""
import sys
from data import Path,verify,cohorts,sleeping,video,here
from select_guard import develop,frozen

root,work=map(Path,sys.argv[1:3])
work.mkdir(parents=True,exist_ok=True)
phase=sys.argv[3]
if phase=='development':
    verify(root)
    cohorts(root,work,phase)
    develop(work)
else:
    frozen()
    if phase=='test': cohorts(root,work,phase)
    elif phase=='aux':
        import subprocess
        with (here/'blink.csv').open('w') as f:
            subprocess.run([sys.executable,here.parent/'validate_blink.py',root],stdout=f,check=True)
        sleeping(root,work)
        video(root,work)
    elif phase=='score':
        from score import analyze
        analyze(root,work)
    else: raise ValueError(phase)
