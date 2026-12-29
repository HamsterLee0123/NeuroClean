"""Matched single-channel and horizontal EOG stress tests."""

import hashlib, json, sys
from pathlib import Path

import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import GroupKFold
from sleep import features, epochs, score, SEED
from local_study import run_local, interval
from evaluate import power

root = Path(sys.argv[1])
for line in Path("research/sleep.sha256").read_text().splitlines():
    digest, name = line.split()
    assert hashlib.sha256((root / name).read_bytes()).hexdigest() == digest

rows = []
xs, ys, groups = [], [], []
for subject in range(10):
    x, y = epochs(root, subject)
    xs.append(features(x))
    ys.append(y)
    groups.extend([subject] * len(y))
    selected = []
    for stage in range(5):
        ix = np.flatnonzero(y == stage)
        selected.extend(ix[np.linspace(0, len(ix) - 1, min(len(ix), 10), dtype=int)])
    sample = x[selected]
    labels = y[selected]
    out, info = run_local(sample, 100)
    eog, stages = epochs(root, subject, "EOG horizontal")
    assert np.array_equal(y, stages)
    paired, refs = run_local(
        np.stack([sample, eog[selected]], axis=1).reshape(-1, 3000),
        100,
        names=["EEG Fpz-Cz", "EOG horizontal"],
    )
    assert np.array_equal(paired["full"][::2], out["full"])
    out.update({k + "EOG": paired[k][::2] for k in ("predicted", "guarded")})
    n3 = labels == 3
    delta = power(sample[n3], 100)[:, 0]
    metrics = {}
    for name, z in dict(raw=sample, **out).items():
        db = 10 * np.log10(power(z[n3], 100)[:, 0] / delta)
        metrics[name] = dict(
            deltaDb=float(db.mean()),
            absDeltaDb=float(abs(db).mean()),
            changed=float(np.mean(sample != z)),
            features=features(z),
        )
    rows.append(
        dict(
            subject=subject,
            n=len(selected),
            n3=int(n3.sum()),
            metrics=metrics,
            withReference=refs,
            labels=labels,
            **info,
        )
    )
    print(subject, len(selected))

x, y, groups = np.concatenate(xs), np.concatenate(ys), np.asarray(groups)
for train, test in GroupKFold(5).split(x, y, groups):
    clf = RandomForestClassifier(
        n_estimators=120, random_state=SEED, class_weight="balanced", n_jobs=2
    ).fit(x[train], y[train])
    for i in np.unique(groups[test]):
        row = rows[i]
        labels = row.pop("labels")
        for metric in row["metrics"].values():
            p = clf.predict(metric.pop("features"))
            metric.update(
                score(labels, p), n3Recall=float(np.mean(p[labels == 3] == 3))
            )
summary = {
    key: {
        m: interval([r["metrics"][key][m] for r in rows])
        for m in ["macroF1", "n3Recall", "absDeltaDb", "deltaDb", "changed"]
    }
    for key in metrics
}
Path("research/eye-sleep.json").write_text(
    json.dumps(dict(subjects=rows, summary=summary), allow_nan=False) + "\n"
)
print(summary)
