"""Research-only 100→125 Hz adapter. python research/sleep_adapter.py SLEEP_ROOT"""

import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import pyedflib
from scipy.signal import butter, resample_poly, sosfiltfilt
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import GroupKFold

from evaluate import run, rms
from sleep import epochs, features, SEED


def evaluate(root):
    for row in Path("research/sleep.sha256").read_text().splitlines():
        digest, name = row.split()
        assert hashlib.sha256((root / name).read_bytes()).hexdigest() == digest
    X, Y, groups, cases = [], [], [], []
    for subject in range(10):
        x, y = epochs(root, subject)
        X.extend(features(x))
        Y.extend(y)
        groups.extend([subject] * len(y))
        base = root / "sleep-cassette"
        with (
            pyedflib.EdfReader(str(next(base.glob(f"SC40{subject}1*-PSG.edf")))) as rec,
            pyedflib.EdfReader(
                str(next(base.glob(f"SC40{subject}1*-Hypnogram.edf")))
            ) as ann,
        ):
            assert rec.getStartdatetime() == ann.getStartdatetime()
            names = ["EEG Fpz-Cz", "EOG horizontal"]
            idx = [rec.getSignalLabels().index(s) for s in names]
            assert all(
                rec.getSampleFrequency(i) == 100 and rec.getPhysicalDimension(i) == "uV"
                for i in idx
            )
            annotations = list(zip(*ann.readAnnotations()))
            for stage, codes in [
                (2, ["Sleep stage 2"]),
                (3, ["Sleep stage 3", "Sleep stage 4"]),
            ]:
                starts = [
                    s
                    for a, d, label in annotations
                    if label in codes
                    for s in range(int(a), int(a + d) - 29, 30)
                ]
                for j in np.linspace(0, len(starts) - 1, 5, dtype=int):
                    pair = np.array(
                        [rec.readSignal(i, 100 * starts[j], 3000) for i in idx],
                        dtype="f4",
                    )
                    up = resample_poly(pair, 5, 4, axis=1)
                    ys, meta = run(up, 125, names)
                    # Always add only the residual, never replace the raw 100 Hz input.
                    raw = pair[0]
                    out = raw + resample_poly(ys["NC"][0] - up[0], 4, 5)
                    lo, hi = (11, 16) if stage == 2 else (0.5, 2)
                    a, b = sosfiltfilt(
                        butter(4, [lo, hi], fs=100, btype="bandpass", output="sos"),
                        [raw, out],
                    )
                    cases.append(
                        dict(
                            subject=subject,
                            stage=stage,
                            seconds=starts[j],
                            bandChange=float(rms(a - b) / rms(a)),
                            changed=float(np.mean(raw != out)),
                            trials=meta["funnel"]["trials"],
                            features=features(np.stack([raw, out])),
                        )
                    )
    X, Y, groups = map(np.asarray, (X, Y, groups))
    for train, test in GroupKFold(5).split(X, Y, groups):
        clf = RandomForestClassifier(
            n_estimators=120, random_state=SEED, class_weight="balanced", n_jobs=2
        )
        clf.fit(X[train], Y[train])
        for c in cases:
            if c["subject"] in groups[test]:
                c["predictions"] = clf.predict(c.pop("features")).tolist()
                print(json.dumps(c), flush=True)


if __name__ == "__main__":
    evaluate(Path(sys.argv[1]))
