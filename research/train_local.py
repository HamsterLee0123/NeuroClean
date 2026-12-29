"""Train only with EEGdenoiseNet train/validation splits. Run from repo root, PYTHONPATH=tools."""

import json
from pathlib import Path
import sys

import numpy as np
from scipy.signal import resample_poly
from sklearn.neural_network import MLPClassifier
from sklearn.preprocessing import StandardScaler
import torch
from train import Denoiser, SEED
from train_lab import log_powers
from evaluate import sources


def examples(data, seed, kind=None, snr=None, local=None):
    rng = np.random.default_rng(seed)
    eeg, eye, muscle = data
    n = len(eeg)
    # 0 = untouched, 1 = EOG, 2 = EMG. Never pair across splits.
    labels = (
        rng.choice([0, 1, 2], n, p=[0.25, 0.5, 0.25])
        if kind is None
        else np.full(n, kind)
    )
    length = rng.integers(2, 7, n)
    length = np.where(rng.random(n) < 0.5 if local is None else local, length, 8)
    start = rng.integers(9 - length)
    t = np.arange(512)[None, :]
    distance = np.minimum(
        t - start[:, None] * 64, (start + length)[:, None] * 64 - 1 - t
    )
    mask = np.sin(np.pi / 2 * np.clip(distance / 12, 0, 1)) ** 2
    mask[length == 8] = 1
    noise = np.where(
        (labels == 1)[:, None],
        eye[rng.integers(len(eye), size=n)],
        muscle[rng.integers(len(muscle), size=n)],
    )
    noise = noise * mask
    # Match power on the support, avoiding amplification simply because a burst is short.
    support = mask > 0
    db = rng.uniform(-5, 5, n) if snr is None else np.full(n, snr)
    ratio = np.sqrt((eeg**2 * support).sum(1) / (noise**2).sum(1).clip(1e-12))
    x = eeg + noise * ((labels != 0) * ratio * 10 ** (-db / 20))[:, None]
    return x, eeg, mask * labels[:, None], labels


def normalized(x):
    v = resample_poly(x, 25, 64, axis=1)
    mu, sd = v.mean(1, keepdims=True), v.std(1, keepdims=True).clip(1e-8)
    return (v - mu) / sd, mu, sd


def features(z):
    b = z.reshape(-1, 8, 25)

    def stats(x):
        return [
            x.std(-1),
            np.max(abs(x), -1),
            np.diff(x, axis=-1).std(-1),
            np.diff(x, n=2, axis=-1).std(-1),
            np.ptp(x, -1),
        ]

    f = stats(b) + [abs(b.mean(-1)), abs(b[:, :, -1] - b[:, :, 0])]
    f += [np.broadcast_to(v[:, None], f[0].shape) for v in stats(z)]
    return np.log1p(np.stack(f, -1)).reshape(-1, len(f))


def detection(data, seed):
    x, _, mask, labels = examples(data, seed)
    return (
        features(normalized(x)[0]),
        mask[:, 32::64].flatten().astype(int),
        labels.repeat(8),
    )


def detector(train, val):
    x, y, _ = detection(train, SEED)
    v, truth, labels = detection(val, SEED + 1)
    scale = StandardScaler().fit(x)
    net = MLPClassifier(
        hidden_layer_sizes=(16,), random_state=SEED, max_iter=100, batch_size=256
    ).fit(scale.transform(x), y)
    scores = net.predict_proba(scale.transform(v))
    thresholds = []
    for k in [1, 2]:

        def rank(t):
            pred = scores[:, k] >= t
            return (
                2 * np.sum(pred & (truth == k)) / (pred.sum() + np.sum(truth == k))
                if pred[labels == 0].mean() <= 0.05
                else -1
            )

        t = max(np.arange(1, 101) / 100, key=rank)
        thresholds.append(t)
        print("validation", k, t, rank(t))
    return dict(
        mean=scale.mean_.tolist(),
        sd=scale.scale_.tolist(),
        layers=[
            dict(w=w.tolist(), b=b.tolist())
            for w, b in zip(net.coefs_, net.intercepts_)
        ],
        thresholds=thresholds,
    )


def pairs(data, seed):
    x, eeg, mask, labels = examples(data, seed)
    z, mu, sd = normalized(x)
    target = np.where(
        (labels == 1)[:, None], (resample_poly(eeg, 25, 64, axis=1) - mu) / sd, z
    )
    gate = np.repeat(mask[:, 32::64] == 1, 25, axis=1).astype(float)
    return [torch.tensor(v, dtype=torch.float32) for v in (z, target, gate)]


def fit(train, val, weight):
    torch.manual_seed(SEED)
    model = Denoiser("F")
    opt = torch.optim.Adam(model.parameters(), lr=0.002)
    vx, vy, vm = pairs(val, SEED + 1)
    best = float("inf")
    history = []
    for epoch in range(1, 13):
        x, y, m = pairs(train, SEED + 10 + epoch)
        for i in torch.randperm(len(x)).split(64):
            raw = model(x[i])
            clean = x[i] + m[i] * (raw - x[i])
            loss = (
                (clean - y[i]).square().mean()
                + 0.05 * (log_powers(clean) - log_powers(y[i])).abs().mean()
                + weight * ((1 - m[i]) * (raw - x[i])).square().mean()
            )
            opt.zero_grad()
            loss.backward()
            opt.step()
        with torch.no_grad():
            z = model(vx)
            score = (z - vy).square().mean().item()
            history.append(score)
            print(weight, epoch, score)
            if score < best:
                best = score
                layers = [
                    dict(
                        w=l.weight.flatten().tolist(),
                        b=l.bias.tolist(),
                        d=l.dilation[0],
                    )
                    for l in model.layers
                ]
    return dict(
        weight=weight, epoch=int(np.argmin(history)) + 1, history=history, layers=layers
    )


if __name__ == "__main__":
    train, val, _ = sources(Path(sys.argv[1]))
    det = detector(train, val)
    trials = [fit(train, val, w) for w in (0.25, 1.0)]
    winner = min(trials, key=lambda row: min(row["history"]))
    model = dict(
        version="NC-Eye-1",
        detector=det,
        models={"F": winner},
        validation=[t["history"] for t in trials],
    )
    Path("model/eye.js").write_text(
        "export const eye = " + json.dumps(model, allow_nan=False) + ";\n"
    )
