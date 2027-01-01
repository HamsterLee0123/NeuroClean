from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess, sys, hashlib

root = Path(sys.argv[1])


def fetch(line):
    hashval, name = line.split()
    p = root / name
    p.parent.mkdir(exist_ok=True, parents=True)
    if not p.exists():
        t = p.with_suffix(".tmp")
        subprocess.run(
            [
                "curl",
                "--retry",
                "2",
                "--max-time",
                "180",
                "-fsSL",
                "https://physionet.org/files/sleep-edfx/1.0.0/" + name,
                "-o",
                t,
            ],
            check=True,
        )
        if hashlib.sha256(t.read_bytes()).hexdigest() != hashval:
            raise ValueError(name)
        t.rename(p)
    assert hashlib.sha256(p.read_bytes()).hexdigest() == hashval
    print(name, flush=True)


with ThreadPoolExecutor(4) as pool:
    list(pool.map(fetch, Path(__file__).with_name("sleep.sha256").read_text().splitlines()))
