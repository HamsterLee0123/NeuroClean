"""Test only once checkpoints have been frozen. No labels enter the networks."""

import json, sys, hashlib, subprocess
from pathlib import Path
import numpy as np
import pandas as pd
from scipy.optimize import brentq
from metrics import events, match, spectral, score
from train_sleep import samples, infer, Denoiser, torch, cfg, here
from paired import paired


def load(name):
    model = Denoiser("T")
    if name.startswith("Mix-"):
        models = json.loads(Path("model/mix.js").read_text().split("=", 1)[1].strip().rstrip(";"))["models"]
        for layer, w in zip(model.layers, models[name[-1]]["layers"], strict=True):
            assert layer.dilation[0] == w["d"]
            layer.load_state_dict(
                dict(weight=torch.tensor(w["w"]).reshape_as(layer.weight), bias=torch.tensor(w["b"]))
            )
    else:
        path = here / (name + ".npz")
        assert (
            hashlib.sha256(path.read_bytes()).hexdigest()
            == json.loads((here / "checkpoints.json").read_text())[name]["sha256"]
        )
        model.load_state_dict({k: torch.tensor(v) for k, v in np.load(path).items()})
    return model.eval()


def dose(a, correction):
    p = (a * correction).sum(1) / (a * a).sum(1)
    # Convex piecewise-linear absolute projection. Stop at first crossing.
    f = lambda t: np.abs(1 + t * p).mean() - 0.5
    for t in sorted(-1 / p[p < -1]) + [1.0]:
        if f(t) <= 0:
            return brentq(f, 0, t)
    return None


def audit(x, y, z, m):
    original = events(x, 100)
    result = events(z, 100)
    k = "slow" if m["stage"] == 3 else "spindle"
    mask = np.zeros(800, bool)
    mask[m["t"] : m["t"] + m["length"]] = True
    metrics = score(x, y, z, mask, 100, False)
    metrics.update(spectral(x[300:500], z[300:500], 100))
    metrics["step"] = int(abs(np.diff(z - y)).max() > 1.2 * abs(np.diff(y)).max())
    metrics["extra"] = sum(
        len(result[j][0]) - len(match(original[j][0], result[j][0], 0.5)) for j in original
    )
    target = [(m["first"], m["end"])]
    metrics["kept"] = int(bool(match(target, result[k][0], 0.5)))
    metrics["slowError"] = np.mean((original["slow"][1] - result["slow"][1]) ** 2) ** 0.5
    return metrics


def evaluate(root):
    x, a, meta = samples(root, "test")
    y = x + a
    subject = np.array([m["subject"] for m in meta])
    rows = []
    for name in ["input", "Mix-T", "Mix-F", *cfg["loss"]]:
        data = np.vstack([y, x])
        with torch.no_grad():
            if name == "input":
                out = data
            else:
                model = load(name)
                out = torch.cat([infer(model, b) for b in torch.tensor(data).split(64)]).numpy()
        if name.startswith("Mix-"):
            code = """import {deepDenoise} from './preservation.js';import {mix} from './model/mix.js';
            console.log(JSON.stringify(Array.from(deepDenoise(Float64Array.from(JSON.parse(process.argv[1])),100,
              {mode:process.argv[2],strength:100},mix.models))))"""
            browser = json.loads(
                subprocess.check_output(
                    ["node", "--input-type=module", "-e", code, json.dumps(data[0].tolist()), name[-1]]
                )
            )
            np.testing.assert_allclose(out[0], browser, atol=0.001, rtol=0)
        for sid in cfg["test"]:
            idx = np.flatnonzero(subject == sid)
            alpha = dose(a[idx].astype(float), (out[idx] - y[idx]).astype(float))
            conditions = [
                ("full", 1.0, idx),
                ("identity", 1.0, idx),
                ("matched", alpha, idx),
                ("matchedIdentity", alpha, idx),
            ]
            for stage in [2, 3]:
                ix = [i for i in idx if meta[i]["stage"] == stage]
                if ix:
                    t = dose(a[ix].astype(float), (out[ix] - y[ix]).astype(float))
                    conditions.append(("stageMatched", t, ix))
            for cond, t, indices in conditions:
                for i in indices:
                    m = meta[i]
                    info = dict(
                        subject=sid, stage=m["stage"], epoch=m["epoch"], arm=name, condition=cond, alpha=t
                    )
                    if t is not None:
                        j = i + len(x) if cond in ["identity", "matchedIdentity"] else i
                        v = data[j].astype(float)
                        z = v + t * (out[j] - v)
                        info.update(audit(x[i].astype(float), v, z, m))
                    rows.append(info)
        print(name, flush=True)
    frame = pd.DataFrame(rows)
    keys = ["R", "D", "orthogonal", "outside", "Delta", "Sigma", "kept", "slowError", "step", "extra"]
    means = frame.groupby(["condition", "stage", "subject", "arm"])[["alpha", *keys]].mean().reset_index()
    stage_match = means.query("condition=='stageMatched'").dropna(subset=["alpha"])
    np.testing.assert_allclose(stage_match.R, 0.5, atol=1e-6)
    means.to_csv(here / "sleep-results.csv", index=False, float_format="%.9g")
    combos = []
    for (cond, stage), part in means.groupby(["condition", "stage"]):
        for baseline in ["Mix-F", "M3-noSlow"]:
            combos.append(paired(part, baseline, keys).assign(condition=cond, stage=stage))
    pd.concat(combos).to_csv(here / "sleep-paired.csv", index=False, float_format="%.9g")


if __name__ == "__main__":
    evaluate(Path(sys.argv[1]))
