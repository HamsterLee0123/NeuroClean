"""Locked first nights 10–14 or 15–19. Fixed raw-trained stager, equal per-subject weight."""

import json
import sys
from pathlib import Path

import numpy as np
from benchmark import ALIGNED, DATA, OUT, infer
from evaluate import power
from local_study import interval
from sklearn.ensemble import RandomForestClassifier
from sleep import SEED, epochs, features, score

root = Path(sys.argv[1])
train, labels = zip(*(epochs(root / "sleep", i) for i in range(10)))
clf = RandomForestClassifier(
    n_estimators=120, random_state=SEED, class_weight="balanced", n_jobs=2
)
clf.fit(np.concatenate([features(x) for x in train]), np.concatenate(labels))
rows = []
for sid in range(15, 20) if ALIGNED else range(10, 15):
    x, y = epochs(root / DATA, sid)
    ids = []
    for k in range(5):
        loc = np.flatnonzero(y == k)
        ids.extend(loc[np.linspace(0, len(loc) - 1, min(len(loc), 10), dtype=int)])
    ref = x[ids]
    data = [ref, np.zeros_like(ref)]
    for name in ["EEG Pz-Oz", "EOG horizontal"]:
        z, stages = epochs(root / DATA, sid, name)
        assert np.array_equal(y, stages)
        data.append(z[ids])
    blocks = np.pad(np.stack(data, axis=1), ((0, 0), (0, 0), (0, 200)), mode="reflect")
    waves, _, _, counts = infer(
        blocks.reshape(len(ids), 4, 4, 800).transpose(0, 2, 1, 3).reshape(-1, 4, 800)
    )
    n3 = y[ids] == 3
    result = {}
    for k, v in dict(raw=ref, **waves).items():
        z = v.reshape(len(ids), -1)[:, :3000]
        pred = clf.predict(features(z))
        db = 10 * np.log10(power(z[n3], 100)[:, 0] / power(ref[n3], 100)[:, 0])
        result[k] = dict(
            **score(y[ids], pred),
            n3Recall=float(np.mean(pred[n3] == 3)),
            deltaDb=float(np.mean(db)),
            absDeltaDb=float(np.mean(abs(db))),
            changed=np.mean(z != ref),
        )
    rows.append(
        {
            "subject": sid,
            "metrics": result,
            "n": len(ids),
            "n3": int(n3.sum()),
            "strengthCounts": counts,
        }
    )
    print(sid, len(ids), result["eye2"])
summary = {
    k: {
        s: interval([r["metrics"][k][s] for r in rows])
        for s in ["n3Recall", "macroF1", "deltaDb", "absDeltaDb", "changed"]
    }
    for k in result
}
(OUT / "sleep.json").write_text(
    json.dumps({"subjects": rows, "summary": summary}, allow_nan=False) + "\n"
)
