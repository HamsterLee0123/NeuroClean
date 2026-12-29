"""Equal-person curves and 95% subject bootstrap intervals, including no-ops."""

import json
from pathlib import Path

import numpy as np
from local_study import interval

root = Path("research/eye2")


def summarize(directory):
    human = json.loads((directory / "human.json").read_text())
    physical = json.loads((directory / "phantom.json").read_text())
    sleep = json.loads((directory / "sleep.json").read_text())["subjects"]
    methods = human[0]["curves"].keys()
    ci = {}
    for method in methods:
        ci[method] = {
            name: interval([s["curves"][method][-1][axis] for s in human])
            for axis, name in [(1, "residual"), (2, "distortion")]
        }
    for key in ["eye1", "eye2"]:
        for s in human:
            # Exactly 1/4 of each recording has added eye signal.
            d = s["detection"][key]
            positive = d["recall"] + 3 * d["outside"]
            d["precision"] = d["recall"] / positive if positive else 0
            d["f1"] = 2 * d["recall"] / (1 + positive)
        for metric in ["recall", "outside", "precision", "f1"]:
            ci.setdefault(key, {})[metric] = interval(
                [s["detection"][key][metric] for s in human]
            )
    for key in human[0]["natural"]:
        ci.setdefault(key, {})["eyeCorrelation"] = interval(
            [s["natural"][key]["eye"] for s in human]
        )
        ci[key]["change"] = interval([s["natural"][key]["change"] for s in human])
    ci["pairedN3Delta"] = interval(
        [
            s["metrics"]["eye2"]["n3Recall"] - s["metrics"]["raw"]["n3Recall"]
            for s in sleep
        ]
    )
    (directory / "intervals.json").write_text(
        json.dumps(ci, indent=2, allow_nan=False) + "\n"
    )
    curves = {
        key: np.mean([s["curves"][key] for s in human], axis=0) for key in methods
    }

    def pairs(data):
        return {k: np.round(np.asarray(v)[:, 1:], 7).tolist() for k, v in data.items()}

    return {"phantom": pairs(physical["Eyes"]["curves"]), "human": pairs(curves)}


study = {"A": summarize(root), "B": summarize(root / "aligned")}
Path("model/eye2-study.js").write_text(
    "export const study = " + json.dumps(study, allow_nan=False) + ";\n"
)
