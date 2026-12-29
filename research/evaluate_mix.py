"""Paired benchmark. Frozen JS inference, no threshold or checkpoint selection."""

import json
from pathlib import Path
import sys

import numpy as np
from scipy.signal.windows import tukey
from scipy.signal import resample_poly
from evaluate import power, rms, run, sources


def compare(ref, kind, snr, noise, local=False):
    mask = np.ones(512)
    if local:
        mask[:] = 0
        mask[128:384] = tukey(256, 0.10)
    if noise is None:
        x = ref.copy()
    else:
        a = mask * noise
        x = (ref + a * (15 * 10 ** (-snr / 20) / rms(a))[:, None]).astype("f4")
    ys, _ = run(x, 256, list(map(str, range(len(x)))), batch=True, study=True)
    if local:
        for key in ("F", "Mix-T", "Mix-F"):
            ys["Oracle-" + key] = x + mask * (ys[key] - x)
    baseline = power(ref, 256)
    a = x.astype(float) - ref

    def projection(y):
        return np.mean(((y - ref) * a).sum(1) / (a * a).sum(1))

    low_ref = rms(resample_poly(ref.astype(float), 25, 64, axis=1))

    def measure(y):
        e = rms(y - ref)
        row = dict(
            rrmse=np.mean(e / rms(ref)),
            rrmse100=np.mean(
                rms(resample_poly(y.astype(float) - ref, 25, 64, axis=1)) / low_ref
            ),
            changed=np.mean(y != x),
            modifiedEpochs=int(np.any(y != x, axis=1).sum()),
            bandMAE=np.abs(10 * np.log10(power(y, 256) / baseline)).mean(0).tolist(),
        )
        if noise is not None:
            row.update(
                projection=projection(y), deltaSNR=np.mean(20 * np.log10(rms(a) / e))
            )
        if local:
            row["outsideRms"] = rms((y - x)[:, mask == 0]).mean()
            row["insideRrmse"] = np.mean(
                rms((y - ref)[:, mask > 0]) / rms(ref[:, mask > 0])
            )
        return row

    result = dict(
        kind=kind,
        snr=snr,
        n=len(x),
        local=local,
        methods={k: measure(y) for k, y in ys.items()},
    )
    if snr == 0 and not local and len(x) > 32:
        # Descriptive matching on means only. Never extrapolate beyond full strength.
        curves = {}
        for key in ("BP", "T", "F", "Mix-T", "Mix-F"):
            gain = 1 - projection(ys[key])
            strengths = [0, 0.25, 0.5, 0.75, 1]
            matched = [v / gain for v in (0.1, 0.2, 0.3, 0.4, 0.5) if gain >= v]

            def point(t):
                row = measure(x + t * (ys[key].astype(float) - x))
                return [t, row["projection"], np.mean(row["bandMAE"][:5]), row["rrmse"]]

            curves[key] = dict(
                sweep=list(map(point, strengths)), matched=list(map(point, matched))
            )
        result["curves"] = curves
    print(json.dumps(result, allow_nan=False), flush=True)
    return result


if __name__ == "__main__":
    _, _, test = sources(Path(sys.argv[1]))
    assert min(map(len, test)) >= 160
    curves = {}
    for sl in (slice(0, 32), slice(32, 160)):
        eeg, eye, muscle = (x[sl] for x in test)
        ref = (15 * eeg).astype("f4")
        compare(ref, "identity", None, None)
        for kind, noise in (("EOG", eye), ("EMG", muscle)):
            row = compare(ref, kind, 0, noise)
            if len(ref) > 32:
                curves[kind] = row["curves"]
                compare(ref, kind, 0, noise, True)
                for snr in (-5, 5):
                    compare(ref, kind, snr, noise)
    Path("model/mix-curves.js").write_text(
        "export const curves = " + json.dumps(curves, allow_nan=False) + ";\n"
    )
