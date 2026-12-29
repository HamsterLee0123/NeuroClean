"""Matched ablations on the untouched outputs of the web module."""

import json
import subprocess
import sys
from pathlib import Path
import numpy as np
from evaluate import sources, rms, power


def run_local(x, fs, names=None, masks=None):
    opts = dict(fs=fs, n=x.shape[1], names=names, masks=masks)
    proc = subprocess.run(
        ["node", "research/local.mjs", json.dumps(opts)],
        input=x.astype("<f4").tobytes(),
        capture_output=True,
    )
    if proc.returncode:
        raise RuntimeError(proc.stderr.decode())
    meta = json.loads(proc.stderr)
    out = np.frombuffer(proc.stdout, "<f4").reshape(-1, *x.shape)
    return dict(zip(meta.pop("keys"), out, strict=True)), meta


def controls(root):
    from train_local import examples

    data = tuple(x[32:160] for x in sources(root)[2])
    ref = (15 * data[0]).astype("f4")
    rows = []
    for kind, name in enumerate(["none", "EOG", "EMG"]):
        for local in [False, True] if kind else [False]:
            for db in [-5, 0, 5] if kind else [None]:
                if local:
                    x, _, mask, _ = examples(data, 7041, kind=kind, snr=db, local=True)
                    x = (15 * x).astype("f4")
                else:
                    x = (
                        (ref + 15 * data[kind] * 10 ** (-db / 20)).astype("f4")
                        if kind
                        else ref.copy()
                    )
                    mask = np.full_like(ref, kind)
                truth = mask[:, 32::64].astype(int)
                outputs, meta = run_local(x, 256, masks=(truth == 1).tolist())
                det = np.asarray(meta.pop("detections"), dtype=bool)
                counts = {}
                for k in (1, 2):
                    y = truth == k
                    pred = det[:, :, k - 1]
                    counts[["EOG", "EMG"][k - 1]] = dict(
                        tp=int((y & pred).sum()),
                        fp=int((~y & pred).sum()),
                        fn=int((y & ~pred).sum()),
                        tn=int((~y & ~pred).sum()),
                        windows=int(pred.any(1).sum()),
                    )
                stats = {}
                outside = np.repeat(truth != 1, 64, 1)
                for key, y in dict(raw=x, **outputs).items():
                    err = rms(y - ref)
                    stats[key] = dict(
                        rrmse=np.mean(err / rms(ref)),
                        deltaSNR=np.mean(20 * np.log10(rms(x - ref) / err))
                        if kind
                        else None,
                        outsideRMS=float(rms((y - x)[outside]))
                        if outside.any()
                        else None,
                        changed=float(np.mean(x != y)),
                        bandDb=np.abs(10 * np.log10(power(y, 256) / power(ref, 256)))
                        .mean(0)
                        .tolist(),
                    )
                rows.append(
                    dict(
                        artifact=name,
                        local=local,
                        db=db,
                        counts=counts,
                        stats=stats,
                        **meta,
                    )
                )
                print(
                    name,
                    db,
                    local,
                    counts[name] if kind else counts,
                    [round(v["rrmse"], 3) for v in stats.values()],
                    meta,
                )
    Path("research/eye-controls.json").write_text(
        json.dumps(rows, allow_nan=False) + "\n"
    )


def interval(values):
    rng = np.random.default_rng(4821)
    boot = rng.choice(values, (10000, len(values))).mean(1)
    return [float(np.mean(values)), *np.quantile(boot, [0.025, 0.975]).tolist()]


if __name__ == "__main__":
    controls(Path(sys.argv[1]))
