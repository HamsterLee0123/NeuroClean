"""Train a two-head detector. No access to the locked test participants."""

import json
import sys
from pathlib import Path

import mne
import numpy as np
import torch
from evaluate import order_pursue, sources
from scipy.signal import resample_poly
from sleep import epochs
from torch import nn

torch.set_num_threads(2)
mne.set_log_level("ERROR")
SEED = 2903


def backgrounds(root, validation, aligned):
    # target, other frontal, non-frontal, EOG. Real synchronous blocks only.
    rows = []
    for sid in [1006, 1007] if validation else [1001, 1002, 1004, 1005]:
        raw = mne.io.read_raw_eeglab(root / "pursue" / f"{sid}_eeg.set", preload=True)
        order_pursue(raw)
        assert raw.info["sfreq"] == 500
        if aligned:
            from benchmark import NAMES, preprocess

            x = preprocess(
                resample_poly(
                    raw.get_data(picks=NAMES + ["VEOG L"]) * 1e6, 1, 5, axis=-1
                )
            )
            x[:-1] -= x[:-1].mean(0)
            for j in range(0, x.shape[1] - 799, 800):
                for target in (0, 1, 2, 3, 10):
                    rows.append(x[[target, int(target == 0), 12, -1], j : j + 800])
        else:
            x = resample_poly(
                raw.get_data(
                    picks=["FP1", "FP2", "Cz", "Pz", "VEOG L", "HEOG R", "HEOG L"]
                )
                * 1e6,
                1,
                5,
                axis=-1,
            )
            for j in range(0, x.shape[1] - 799, 800):
                a, b, c, d, v, r, l = x[:, j : j + 800]
                rows.append([a, b, (c + d) / 2, v])
                rows.append([b, a, (c + d) / 2, r - l])
    for sid in range(7, 10) if validation else range(7):
        channels = []
        for ch in ["EEG Fpz-Cz", "EEG Pz-Oz", "EOG horizontal"]:
            x, stage = epochs(root / "sleep", sid, ch)
            channels.append(x[:, 1100:1900])
        x, p, eog = channels
        for k, lo, hi in [(2, 11, 16), (3, 0.5, 4)]:
            ids = np.flatnonzero(stage == k)
            bins = np.fft.rfft(x[ids])[:, int(lo * 8) : int(hi * 8)]
            for i in ids[np.argsort((abs(bins) ** 2).sum(1))[-48:]]:
                rows.append([x[i], np.zeros(800), p[i], eog[i]])
    return np.asarray(rows, dtype="f4")


def mixtures(bg, noises, n, seed, aligned=False):
    rng = np.random.default_rng(seed)
    x = bg[rng.integers(len(bg), size=n)].copy()
    base = x[:, 0].copy()
    y = np.zeros((n, 2, 32), dtype="f4")
    eye = np.zeros_like(base)
    for i in range(n):
        anchor = rng.integers(0, 25)
        for k, prob in enumerate([0.64, 0.44]):
            if rng.random() >= prob:
                continue
            noise = noises[k][rng.integers(len(noises[k]))]
            size = rng.integers(2, 9)
            first = anchor if k == 0 or rng.random() < 0.5 else rng.integers(33 - size)
            a = first * 25
            b = a + size * 25
            v = noise[: b - a].copy()
            v -= v.mean()
            v *= (
                np.sin(
                    np.minimum(
                        1, np.minimum(np.arange(len(v)), np.arange(len(v))[::-1]) / 5
                    )
                    * np.pi
                    / 2
                )
                ** 2
            )
            v *= (
                base[i, a:b].std()
                / max(v.std(), 1e-6)
                * 10 ** (rng.uniform(-5, 5) / 20)
            )
            gain = (
                np.array(
                    [
                        1,
                        rng.uniform(0.45, 1.4),
                        rng.uniform(0, 0.3),
                        rng.choice([-1, 1]) * rng.uniform(1, 4),
                    ]
                )
                if not k
                else np.array([1, rng.uniform(0, 0.5), 0, 0])
            )
            if not x[i, 1].any():
                gain[1] = 0
            elif aligned and k == 0:
                # Frontal inputs after average reference. Permit opposite posterior polarity.
                gain[2] = rng.uniform(-1.5, -0.2)
                gain[3] *= 3
            x[i, :, a:b] += gain[:, None] * v
            y[i, k, first : first + size] = 1
            if not k:
                eye[i, a:b] = v
        if rng.random() < 0.2:
            x[i, 3] = 0
    return x, y, eye


def normalize(x):
    return torch.from_numpy(
        (x - x.mean(-1, keepdims=True)) / x.std(-1, keepdims=True).clip(1e-6)
    )


def fit(train, val, aligned):
    torch.manual_seed(SEED)
    net = nn.Sequential(
        nn.Conv1d(4, 16, 5, stride=5),
        nn.ReLU(),
        nn.Conv1d(16, 16, 5, padding=2),
        nn.ReLU(),
        nn.Conv1d(16, 16, 5, padding=4, dilation=2),
        nn.ReLU(),
        nn.Conv1d(16, 16, 5, padding=8, dilation=4),
        nn.ReLU(),
        nn.AvgPool1d(5),
        nn.Conv1d(16, 2, 1),
    )
    opt = torch.optim.Adam(net.parameters(), lr=0.003)
    vx, vy, _ = val
    v = normalize(vx)
    best = float("inf")
    loss = nn.BCEWithLogitsLoss(pos_weight=torch.tensor([4.0, 6.0])[:, None])
    for epoch in range(1, 21):
        x, y, _ = mixtures(*train, 2048, SEED + epoch, aligned)
        x, y = normalize(x), torch.from_numpy(y)
        for i in torch.randperm(len(y)).split(64):
            opt.zero_grad()
            loss(net(x[i]), y[i]).backward()
            opt.step()
        with torch.no_grad():
            logits = net(v)
            score = loss(logits, torch.from_numpy(vy)).item()
            if score < best:
                best = score
                chosen = epoch
                scores = torch.sigmoid(logits).numpy()
                layers = [
                    {
                        "w": l.weight.tolist(),
                        "b": l.bias.tolist(),
                        "stride": l.stride[0],
                        "d": l.dilation[0],
                        "pad": l.padding[0],
                    }
                    for l in net
                    if isinstance(l, nn.Conv1d)
                ]
        print(epoch, score)
    limits = []
    for k in range(2):
        truth = vy[:, k] > 0

        def objective(t, k=k, truth=truth):
            pred = scores[:, k] >= t
            tp = (pred & truth).sum()
            # Precision-weighted F0.5 and an explicit cap on out-of-mask alarms.
            return (
                1.25 * tp / (0.25 * truth.sum() + pred.sum())
                if pred[~truth].mean() <= 0.05
                else -1
            )

        limits.append(max(np.arange(1, 101) / 100, key=objective))
    print(chosen, limits)
    return {
        "version": "NC-Eye-2B" if aligned else "NC-Eye-2",
        "epoch": chosen,
        "limits": limits,
        "layers": layers,
    }


if __name__ == "__main__":
    root = Path(sys.argv[1])
    aligned = "--aligned" in sys.argv
    train, val, _ = sources(root / "nctrain")

    def dataset(split, validation):
        return backgrounds(root, validation, aligned), [
            resample_poly(a, 25, 64, axis=-1) for a in split[1:]
        ]

    val = mixtures(*dataset(val, True), 512, 2002, aligned)
    model = fit(dataset(train, False), val, aligned)
    dest = Path(sys.argv[2])
    (dest / "detector.json").write_text(json.dumps(model, allow_nan=False))
    np.concatenate([val[0], val[2][:, None]], axis=1).astype("<f4").tofile(
        dest / "validation.bin"
    )
