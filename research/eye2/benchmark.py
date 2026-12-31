"""Frozen detector and matched-strength evaluation on held-out synchronized recordings."""

import csv
import json
import subprocess
import sys
from pathlib import Path

import mne
import numpy as np
from evaluate import order_pursue, sources
from scipy.io import loadmat
from scipy.signal import butter, resample_poly, sosfiltfilt

mne.set_log_level("ERROR")
ALIGNED = "--aligned" in sys.argv
DATA = "eye2b" if ALIGNED else "eye2"
OUT = Path("research/eye2")
if ALIGNED:
    OUT = OUT / "aligned"
    OUT.mkdir(exist_ok=True)
NAMES = ["F3", "F4", "F7", "F8", "C3", "C4", "P3", "P4", "O1", "O2", "Fz", "Cz", "Pz"]
STEPS = np.linspace(0, 1, 21)


def infer(inputs):
    n = len(inputs)
    p = subprocess.run(
        ["node", "research/eye2/run.mjs"] + (["--aligned"] if ALIGNED else []),
        input=inputs.astype("<f4").tobytes(),
        capture_output=True,
        check=True,
    )
    full, sel, new, scores, old = np.frombuffer(p.stdout, "<f4").reshape(5, n, 800)
    return (
        {"full": full, "selective": sel, "eye2": new},
        scores,
        old,
        json.loads(p.stderr),
    )


def preprocess(data):
    return sosfiltfilt(
        butter(4, [0.5, 40], fs=100, btype="bandpass", output="sos"), data
    )


def traditional(data):
    info = mne.create_info(NAMES + ["VEOG"], 100, ["eeg"] * 13 + ["eog"])
    rec = mne.io.RawArray(data * 1e-6, info).set_eeg_reference("average")
    raw = rec.get_data() * 1e6
    x = raw[:-1]
    ys = {
        "regression": mne.preprocessing.EOGRegression()
        .fit(rec)
        .apply(rec.copy())
        .get_data()[:-1]
        * 1e6
    }
    fit = rec.copy().filter(1, None, picks="all")
    ica = mne.preprocessing.ICA(
        n_components=12, random_state=4821, method="fastica", max_iter=1000
    )
    ica.fit(fit)
    score = ica.score_sources(
        fit, target="VEOG", score_func="pearsonr", l_freq=1, h_freq=10
    )
    ica.exclude = np.flatnonzero(abs(score) >= 0.4).tolist()
    ys["ica"] = ica.apply(rec.copy()).get_data()[:-1] * 1e6 if ica.exclude else x
    return raw, ys, ica


def compare(data):
    raw, ys, ica = traditional(data)
    x = raw[:-1]
    # Always exclude the target from context.
    rows = np.stack(
        [
            [row, x[int(i == 0)], x[12 if i != 12 else 11], raw[-1]]
            for i, row in enumerate(x)
        ]
    )
    blocks = rows.reshape(len(x), 4, -1, 800).transpose(0, 2, 1, 3).reshape(-1, 4, 800)
    waves, scores, old, counts = infer(blocks)
    ys.update({k: y.reshape(x.shape) for k, y in waves.items()})
    return (
        x,
        ys,
        {
            "iterations": int(ica.n_iter_),
            "removed": ica.exclude,
            "strengthCounts": counts,
        },
        scores.reshape(x.shape),
        old.reshape(x.shape),
    )


def table(path):
    with path.open() as stream:
        return list(csv.DictReader(stream, delimiter="\t"))


def warp(path, condition):
    # GTdata timestamps are not available to the cleaners.
    events = table(path / f"{condition}_events.tsv")
    a, b = [int(e["sample"]) for e in events if e["value"] == "65471"]
    labels = [r["name"] for r in table(path / f"{condition}_channels.tsv")]
    data = np.memmap(path / f"{condition}_eeg.fdt", dtype="<f4", mode="r").reshape(
        -1, len(labels)
    )
    # MNE BioSemi 128 locations closest to standard 32-channel labels.
    picks = [
        "D4",
        "C4",
        "D7",
        "C7",
        "D19",
        "B22",
        "A7",
        "B4",
        "A15",
        "A28",
        "C21",
        "A1",
        "A19",
        "C29",
        "C16",
    ]
    times = np.linspace(a, b, 153600)
    y = np.stack(
        [
            np.interp(times, np.arange(len(data)), data[:, labels.index(ch)])
            for ch in picks
        ]
    )
    y = np.vstack([y[:-2], y[-2:].mean(0) - y[:-2].mean(0)])
    return preprocess(resample_poly(y, 25, 128, axis=1))[:, 200:-200]


def phantom(path):
    gt = loadmat(path / "GTdata_croppedToRisingEdge.mat")["GTdata"][:, :12].T
    gt = preprocess(resample_poly(gt, 25, 128, axis=1))[:, 200:-200]
    gt /= gt.std(1, keepdims=True)
    inverse = np.linalg.pinv(gt)
    out = {}
    for cond in ["Brain", "Eyes"]:
        x, ys, meta, _, _ = compare(warp(path, cond))
        raw = x @ inverse

        def source_score(y):
            r = np.corrcoef(y, gt)[len(y) :, : len(y)]
            return {
                "brainR2Sum": float((r[:10] ** 2).sum(0).mean()),
                "eyeR2Sum": float((r[10:] ** 2).sum(0).mean()),
            }

        meta["sourceCheck"] = {k: source_score(y) for k, y in dict(raw=x, **ys).items()}
        curves = {}
        for k, y in ys.items():
            delta = (y - x) @ inverse
            curves[k] = [
                [
                    t,
                    np.linalg.norm((raw + t * delta)[:, 10:])
                    / np.linalg.norm(raw[:, 10:]),
                    np.linalg.norm(t * delta[:, :10]) / np.linalg.norm(raw[:, :10]),
                ]
                for t in STEPS
            ]
        meta["curves"] = curves
        out[cond] = meta
        print(cond, meta["sourceCheck"], meta["strengthCounts"])
    return out


def paired_input(root, sid, noise, j, padtype="constant"):
    raw = mne.io.read_raw_eeglab(root / f"{sid}_eeg.set", preload=True)
    order_pursue(raw)
    assert raw.info["sfreq"] == 500
    events = table(root / f"{sid}_events.tsv")
    stamps = [
        int(e["sample"])
        for e in events
        if e["value"].isdigit() and 1 <= int(e["value"]) <= 180
    ]
    a = stamps[10] - 500
    base = preprocess(
        resample_poly(
            raw.get_data(picks=NAMES + ["VEOG L"], start=a, stop=a + 32000) * 1e6,
            1,
            5,
            axis=1,
            padtype=padtype,
        )
    )
    spatial = np.array(
        [
            1,
            0.95,
            0.78,
            0.72,
            0.36,
            0.35,
            0.2,
            0.18,
            0.1,
            0.12,
            0.89,
            0.34,
            0.22,
            3.0,
        ]
    )
    injection = np.zeros(6400)
    mask = np.zeros(6400, bool)
    for i in range(8):
        start = i * 800 + 250
        v = resample_poly(noise[(200 if ALIGNED else 160) + 8 * j + i], 25, 64)
        v = (v - v.mean()) * np.minimum(
            1, np.minimum(np.arange(200), np.arange(199, -1, -1)) / 5
        )
        injection[start : start + 200] = (
            v * base[0, start : start + 200].std() / v.std()
        )
        mask[start : start + 200] = True
    return base, base + spatial[:, None] * injection, mask


def human(root, noise):
    out = []
    for j, sid in enumerate(range(1019, 1024) if ALIGNED else range(1014, 1019)):
        base, injected, mask = paired_input(root, sid, noise, j)
        original, ys, meta, _, _ = compare(base)

        def proxy(y, ref=base[-1]):
            return float(abs(np.corrcoef(np.vstack([y[:2], ref]))[-1, :2]).mean())

        meta["natural"] = {
            k: {
                "eye": proxy(y),
                "change": np.linalg.norm(y - original) / np.linalg.norm(original),
            }
            for k, y in dict(raw=original, **ys).items()
        }
        x, ys, extra, scores, old = compare(injected)
        z = x - original
        meta["subject"] = sid
        meta["injected"] = extra
        meta["detection"] = {}
        for k, v, t in [
            ("eye2", scores, 0.85 if ALIGNED else 0.72),
            ("eye1", old, 0.41),
        ]:
            hit = v[:2, ::25] >= t
            meta["detection"][k] = {
                "outside": hit[:, ~mask[::25]].mean(),
                "recall": hit[:, mask[::25]].mean(),
            }
        curves = {}
        for k, y in ys.items():
            correction = y - x
            coef = np.sum(correction * z) / np.sum(z * z)
            off = np.linalg.norm(correction - coef * z) / np.linalg.norm(original)
            curves[k] = [[t, abs(1 + t * coef), t * off] for t in STEPS]
        meta["curves"] = curves
        out.append(meta)
        print(sid, meta["detection"], extra["strengthCounts"])
    return out


if __name__ == "__main__":
    root = Path(sys.argv[1])
    study = human(root / DATA, sources(root / "nctrain")[2][1])
    (OUT / "human.json").write_text(json.dumps(study, allow_nan=False) + "\n")
    physical = phantom(root / "phantom")
    (OUT / "phantom.json").write_text(json.dumps(physical, allow_nan=False) + "\n")
