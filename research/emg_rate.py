"""Matched EMG pilot at two rates, scored on the native grid. No deployment weights."""

from pathlib import Path
import json, sys
import numpy as np
from scipy.signal import resample_poly
import torch
from evaluate import sources, rms, power
from train import Denoiser, SEED


def signal(x, rate):
    a = resample_poly(x, 25, 64, axis=1) if rate == 100 else x
    return torch.tensor(a, dtype=torch.float32)


def pairs(data, rate, seed):
    eeg, _, emg = data
    rng = np.random.default_rng(seed)
    noise = emg[rng.integers(len(emg), size=len(eeg))]
    factor = 10 ** (rng.uniform(-5, 5, len(eeg)) / 20) * (rng.random(len(eeg)) > 0.2)
    x = signal(eeg + noise * factor[:, None], rate)
    mean, sd = x.mean(1, True), x.std(1, correction=0, keepdim=True)
    return (x - mean) / sd, (signal(eeg, rate) - mean) / sd


def fit(train, val, rate):
    torch.manual_seed(SEED)
    model = Denoiser("T")
    if rate == 256:
        for layer, d in zip(model.layers, [1, 5, 10, 21, 4]):
            layer.dilation = (d,)
            layer.padding = (4 * d,)
    opt = torch.optim.Adam(model.parameters(), lr=0.002)
    vx, vy = pairs(val, rate, 6000)
    history = []
    for epoch in range(8):
        x, y = pairs(train, rate, 6010 + epoch)
        for i in torch.randperm(len(x)).split(64):
            loss = (model(x[i]) - y[i]).square().mean()
            opt.zero_grad()
            loss.backward()
            opt.step()
        with torch.no_grad():
            score = (model(vx) - vy).square().mean().item()
            history.append(score)
            if score == min(history):
                best = {k: v.clone() for k, v in model.state_dict().items()}
        print(rate, epoch, score)
    model.load_state_dict(best)
    return model.eval(), history


@torch.no_grad()
def check(model, rate, ref, x):
    z = signal(x, rate)
    sd = z.std(1, correction=0, keepdim=True)
    norm = (z - z.mean(1, True)) / sd
    residual = ((norm - model(norm)) * sd).numpy()
    if rate == 100:
        residual = resample_poly(residual, 64, 25, axis=1)
    y = x - residual
    return dict(
        rrmse=np.mean(rms(y - ref) / rms(ref)),
        bandDb=np.abs(10 * np.log10(power(y, 256) / power(ref, 256))).mean(0).tolist(),
    )


if __name__ == "__main__":
    train, val, test = sources(Path(sys.argv[1]))
    ref, _, noise = [a[32:160] for a in test]
    rows = {}
    for rate in (100, 256):
        net, h = fit(train, val, rate)
        rows[rate] = dict(
            validation=h,
            identity=check(net, rate, ref, ref),
            emg=check(net, rate, ref, ref + noise),
        )
    Path("research/emg-rate.json").write_text(
        json.dumps(rows, indent=2, allow_nan=False) + "\n"
    )
