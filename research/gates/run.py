"""Replay public PURSUE. Files with sample data stay in the work directory."""

from pathlib import Path
import csv, json, subprocess, sys
import mne
import numpy as np
from evaluate import order_pursue, sources
from data import hp, inject, pursue, cfg

here = Path(__file__).resolve().parent
archive = json.loads((here.parent / "mix-real-hp-guard.json").read_text())


def recording(root, sid):
    path = root / "pursue" / str(sid)
    raw = mne.io.read_raw_eeglab(str(path) + "_eeg.set", preload=True)
    order_pursue(raw)
    with open(str(path) + "_events.tsv") as f:
        stimuli = [
            int(d["sample"])
            for d in csv.DictReader(f, delimiter="\t")
            if d["value"].isdigit() and 1 <= int(d["value"]) <= 180
        ]
    origin = stimuli[10] - 500
    assert raw.info["sfreq"] == 500
    x = (raw.get_data(start=origin, stop=origin + 32000) * 1e6).astype("<f4")
    return raw.ch_names, x, origin


def replay(work, key, names, y, windows, truth=None):
    path = work / key
    n = y.shape[1]
    args = dict(path=str(path), n=n, names=names, windows=windows)
    if truth is None:
        y = np.vstack([y, hp(y[29:], 500)])
    else:
        truth[:2].astype("<f4").tofile(str(path) + ".ref")
    subprocess.run(
        ["node", here / "replay.mjs", json.dumps(args)], input=y.astype("<f4").tobytes(), check=True
    )
    print(key, flush=True)


def run(root, work):
    work.mkdir(exist_ok=True)
    for row in archive:
        sid = row["subject"]
        names, x, origin = recording(root, sid)
        windows = row["leads"][0]["test"]
        assert windows == row["leads"][1]["test"]
        replay(work, str(sid), names, x, windows)
    eyes = sources(root)[2][1]
    for i, sid in enumerate(cfg["test"]):
        names, _, blocks, _ = pursue(root, sid)
        for j, snr in enumerate(cfg["snrDb"]):
            x = blocks[:-1, j * 4000 : (j + 1) * 4000]
            y, m = (
                inject(x, 500, eyes[15 + 3 * i + j], snr, [0.4, 0.7, 1][(i + j) % 3], 3.3)
                if j < 3
                else (x, [])
            )
            replay(work, f"{sid}-{j}", names, y, m, x)


if __name__ == "__main__":
    run(*map(Path, sys.argv[1:]))
