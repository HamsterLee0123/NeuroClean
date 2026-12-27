"""From repo root: python research/train_real.py BLINK_DATA BREAD_ROOT
Only measured inputs. The waveform targets are classical estimates, not clean truth.
"""

import csv
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

import numpy as np
from scipy.signal import butter, resample_poly, sosfiltfilt
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import precision_recall_fscore_support
import torch
from torch.nn import functional as F

from train import Denoiser, SEED
from upgrade import Mask
from train_lab import log_powers

EPOCHS = 20
manifest = {}
features = {"blink": [], "muscle": []}
pairs = [[], [], []]


def read(path):
    manifest[path.parent.name + "/" + path.name] = hashlib.sha256(
        path.read_bytes()
    ).hexdigest()
    return path


def windows(x, fs):
    # Run the browser feature implementation at the native recording rate.
    script = """
    import {extractWindows} from './model/features.js';
    import {readFileSync} from 'node:fs';
    const data = new Float32Array(Uint8Array.from(readFileSync(0)).buffer);
    const [fs,n] = process.argv.slice(1).map(Number), out=[];
    for(let i=0;i<data.length;i+=n)
      for(const w of extractWindows(data.subarray(i,i+n), fs))
        out.push((w.start+w.end)/2, ...w.features);
    process.stdout.write(Buffer.from(Float64Array.from(out).buffer));
    """
    buf = subprocess.check_output(
        ["node", "--input-type=module", "-e", script, str(fs), str(x.shape[-1])],
        input=x.astype("<f4").tobytes(),
    )
    return np.frombuffer(buf, dtype="<f8").reshape(-1, 9)


def add(split, x, target, task):
    scale = x.std()
    if scale > 1e-6:
        pairs[split].append(((x - x.mean()) / scale, (target - x.mean()) / scale, task))


def blink(root):
    for sid in range(20):
        split = 0 if sid < 14 else 1 if sid < 16 else 2
        path = root / "EEG-IO" / f"S{sid:02}"
        x = np.loadtxt(
            read(Path(f"{path}_data.csv")), delimiter=";", skiprows=1, usecols=(1, 2)
        ).T
        with read(Path(f"{path}_labels.csv")).open() as f:
            rows = csv.reader(f)
            key, count = next(rows)
            bad = [tuple(map(float, next(rows))) for _ in range(int(count))]
            assert key == "corrupt" and next(rows) == ["blinks"]
            labels = np.array([float(t) for t, _ in rows])

        def valid(t, margin):
            ok = (t >= margin) & (t + margin <= x.shape[1] / 250)
            for a, b in bad:
                ok &= (t + margin < a) | ((b >= 0) & (t - margin > b))
            return ok

        labels = labels[valid(labels, 0)]
        w = windows(x, 250)
        keep = valid(w[:, 0], 0.25)
        y = np.min(abs(w[keep, :1] - labels), axis=1) <= 0.15
        features["blink"].append((split, w[keep, 1:], y))
        for lead in x:
            # Median blink-locked template, estimated inside this recording only.
            signal = resample_poly(lead, 2, 5, padtype="line")
            centers = np.rint(labels[valid(labels, 1)] * 100).astype(int)
            if len(centers) < 3:
                continue
            epochs = np.stack([signal[c - 100 : c + 100] for c in centers])
            central = epochs[:, 60:140]
            centered = central - np.mean(central[:, [0, -1]], axis=1, keepdims=True)
            for i, epoch in enumerate(epochs):
                template = np.median(
                    np.delete(centered, i, axis=0), axis=0
                ) * np.hanning(80)
                gain = np.clip(
                    centered[i] @ template / max(template @ template, 1e-9), 0, 2
                )
                target = epoch.copy()
                target[60:140] -= gain * template
                add(split, epoch, target, "blink")


def jaw(root):
    for sid in range(5, 12):
        split = 0 if sid < 9 else 1 if sid == 9 else 2
        files = sorted(
            (root / "EO").glob(f"{sid}_*_eeg_EO_*.npy"),
            key=lambda p: list(map(int, re.findall(r"\d+", p.stem))),
        )
        files = [p for p in files if np.load(p, mmap_mode="r").shape[1] >= 8192][:20]
        assert len(files) == 20
        for task, n in [("kb_a", 10), ("kb_db", 5), ("kc_db", 5)]:
            for i in range(n):
                (p,) = (root / "artifacts").glob(f"{sid}_*_eeg_{task}_{i}.npy")
                files.append(p)
        epochs = []
        for p in files:
            x = np.load(read(p))
            a = (x.shape[1] - 8192) // 2
            assert x.shape[0] == 24 and a >= 0
            epochs.append(x[[2, 3, 7, 8], a : a + 8192] * 1e6)  # T7, F7, F8, T8
        x = np.stack(epochs)
        w = windows(x, 2048)
        features["muscle"].append(
            (split, w[:, 1:], np.repeat(np.arange(40) >= 20, len(w) // 40))
        )
        # Cap excess high-band RMS at the same subject/electrode's median rest level.
        z = resample_poly(x, 25, 512, axis=-1, padtype="line").reshape(40, 4, 2, 200)
        hi = sosfiltfilt(butter(4, 25, fs=100, btype="highpass", output="sos"), z)
        rms = np.sqrt(np.mean(hi**2, axis=-1, keepdims=True))
        rest = np.median(rms[:20], axis=(0, 2), keepdims=True)
        target = z - hi * np.maximum(0, 1 - rest / np.maximum(rms, 1e-9))
        for i, c, j in np.ndindex(z.shape[:-1]):
            raw = z[i, c, j]
            add(
                split,
                raw,
                raw if i < 20 else target[i, c, j],
                "rest" if i < 20 else "jaw",
            )


def detector(kind, rows):
    def subset(k):
        return [
            np.concatenate(col) for col in zip(*[(x, y) for s, x, y in rows if s == k])
        ]

    lr = LogisticRegression(
        max_iter=500, class_weight="balanced" if kind == "muscle" else None
    )
    lr.fit(*subset(0))
    x, y = subset(2)
    p, r, f, _ = precision_recall_fscore_support(
        y, lr.predict(x), average="binary", zero_division=0
    )
    return dict(
        weights=np.r_[lr.intercept_, lr.coef_[0]].tolist(),
        windows=len(y),
        positive=int(y.sum()),
        precision=p,
        recall=r,
        f1=f,
    )


def arrays(group):
    a, b, _ = zip(*group)
    return [torch.tensor(np.stack(v), dtype=torch.float32) for v in (a, b)]


def fit(kind):
    torch.manual_seed(SEED)
    net = Mask() if kind == "mlp" else Denoiser(kind)
    opt = torch.optim.Adam(net.parameters(), lr=0.002)
    x, y = arrays(pairs[0])
    vx, vy = arrays(pairs[1])
    best = float("inf")
    for epoch in range(EPOCHS):
        for ids in torch.randperm(len(x)).split(64):
            z = net(x[ids])
            loss = F.mse_loss(z, y[ids])
            if kind == "F":
                loss += 0.05 * F.l1_loss(log_powers(z), log_powers(y[ids]))
            opt.zero_grad()
            loss.backward()
            opt.step()
        with torch.no_grad():
            score = F.mse_loss(net(vx), vy).item()
            if score < best:
                best, selected = score, epoch + 1
                state = {k: v.clone() for k, v in net.state_dict().items()}
    net.load_state_dict(state)
    net.eval()
    errors = {}
    with torch.no_grad():
        for task in ("blink", "jaw", "rest"):
            a, b = arrays([row for row in pairs[2] if row[2] == task])
            errors[task] = F.mse_loss(net(a), b).item()
    layers = [
        dict(
            w=l.weight.detach().flatten().tolist(),
            b=l.bias.detach().tolist(),
            d=l.dilation[0] if hasattr(l, "dilation") else 1,
        )
        for l in net.modules()
        if isinstance(l, (torch.nn.Linear, torch.nn.Conv1d))
    ]
    print(kind, selected, errors, flush=True)
    return dict(layers=layers, epoch=selected, mse=errors)


if __name__ == "__main__":
    blink(Path(sys.argv[1]))
    jaw(Path(sys.argv[2]))
    counts = [
        {k: sum(r[2] == k for r in part) for k in ("blink", "jaw", "rest")}
        for part in pairs
    ]
    det = {k: detector(k, rows) for k, rows in features.items()}
    print(counts, det, flush=True)
    models = {k: fit(k) for k in ("F", "T", "cnn", "unet", "mlp")}
    data = dict(version="NC-Real-1", seed=SEED, counts=counts, models=models)
    Path("model/real.js").write_text(
        "export const real = " + json.dumps(data, allow_nan=False) + ";\n"
    )
    Path("model/real-detector.js").write_text(
        "export const realDetector = " + json.dumps(det, allow_nan=False) + ";\n"
    )
    Path("research/real.sha256").write_text(
        "".join(f"{digest}  {name}\n" for name, digest in sorted(manifest.items()))
    )
