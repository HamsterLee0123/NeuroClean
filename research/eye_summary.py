"""Summarize saved runs without choosing any thresholds on test data."""

import json
from pathlib import Path
import numpy as np
from local_study import interval


def read(name):
    return [
        json.loads(s)
        for s in Path("research/eye-" + name + ".jsonl").read_text().splitlines()
    ]


external = read("external")
erp = read("erp")
assert (
    [row["subject"] for row in external]
    == [row["subject"] for row in erp]
    == ["1008", "1009", "1010", "1011", "1013"]
)
summary = {}
for arm in external[0]["metrics"]:
    metrics = [row["metrics"][arm] for row in external]
    result = {
        metric: interval([m[metric] for m in metrics])
        for metric in ("vEog", "erpRms", "changed")
    }
    result["pairedEyeChange"] = interval(
        [m["vEog"] - row["metrics"]["raw"]["vEog"] for m, row in zip(metrics, external)]
    )
    if arm != "ICA":
        for group in ("1-41", "101-141"):
            result[group] = interval(
                [
                    abs(
                        row["metrics"][arm]["contrastUV"][group]
                        - row["metrics"]["raw"]["contrastUV"][group]
                    )
                    for row in erp
                ]
            )
        for metric in ("meanUV", "minMs", "minMs30"):
            result[metric] = interval(
                [
                    np.mean(
                        [
                            abs(
                                v[metric]
                                - row["metrics"]["raw"]["codeGroups"][key][metric]
                            )
                            for key, v in row["metrics"][arm]["codeGroups"].items()
                        ]
                    )
                    for row in erp
                ]
            )
    summary[arm] = result

detection = []
for row in json.loads(Path("research/eye-controls.json").read_text()):
    for name, c in row["counts"].items():
        tp, fp, tn, fn = (c[k] for k in ("tp", "fp", "tn", "fn"))

        def ratio(x, n):
            return x / n if n else None

        detection.append(
            dict(
                artifact=row["artifact"],
                local=row["local"],
                db=row["db"],
                head=name,
                precision=ratio(tp, tp + fp),
                recall=ratio(tp, tp + fn),
                f1=ratio(2 * tp, 2 * tp + fp + fn),
                fpr=ratio(fp, tn + fp),
                windows=c["windows"],
            )
        )

Path("research/eye-summary.json").write_text(
    json.dumps(dict(external=summary, detection=detection), indent=2, allow_nan=False)
    + "\n"
)
for k, v in summary.items():
    print(k, {m: [round(t, 3) for t in values] for m, values in v.items()})
for d in detection:
    if d["local"] and d["head"] == d["artifact"]:
        print(d)
