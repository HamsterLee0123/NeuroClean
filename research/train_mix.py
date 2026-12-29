"""NC-Mix-1. Run with PYTHONPATH=tools from the repository root."""

import json
import sys
from pathlib import Path
import torch
import torch.nn.functional as F
from scipy.signal import resample_poly
from evaluate import sources
from train import Denoiser, SEED
from train_lab import log_powers


def batches(data):
    # Unit RMS at 256 Hz before resampling, as in the independent evaluation.
    eeg, eye, muscle = [
        torch.tensor(resample_poly(x, 25, 64, axis=1), dtype=torch.float32)
        for x in data
    ]
    n = len(eeg)
    choice = torch.rand(n, 1)
    noise = torch.where(
        choice < 0.4,
        eye[torch.randint(len(eye), (n,))],
        muscle[torch.randint(len(muscle), (n,))],
    )
    gain = 10 ** ((5 - 10 * torch.rand(n, 1)) / 20)
    x = eeg + (choice < 0.8) * gain * noise
    mu, sd = x.mean(1, True), x.std(1, correction=0, keepdim=True)
    return (x - mu) / sd, (eeg - mu) / sd


def fit(kind, train, val):
    torch.manual_seed(SEED)
    model = Denoiser(kind)
    opt = torch.optim.Adam(model.parameters(), lr=0.002)
    vx, vy = batches(val)
    history = []
    best = float("inf")
    for epoch in range(1, 21):
        x, y = batches(train)
        for ids in torch.randperm(len(x)).split(64):
            z = model(x[ids])
            loss = F.mse_loss(z, y[ids])
            if kind == "F":
                loss += 0.05 * F.l1_loss(log_powers(z), log_powers(y[ids]))
            opt.zero_grad()
            loss.backward()
            opt.step()
        with torch.no_grad():
            score = F.mse_loss(model(vx), vy).item()
            history.append(score)
            if score < best:
                best, selected = score, epoch
                state = {k: v.clone() for k, v in model.state_dict().items()}
        print(kind, epoch, score)
    model.load_state_dict(state)
    layers = [
        dict(
            w=l.weight.detach().flatten().tolist(),
            b=l.bias.detach().tolist(),
            d=l.dilation[0],
        )
        for l in model.layers
    ]
    # Software parity fixture only. No recording samples in the exported file.
    probe = torch.arange(200) / 100
    probe = (probe - probe.mean()) / probe.std(correction=0)
    return dict(epoch=selected, layers=layers), dict(
        validationMSE=history, probe=model(probe[None]).detach()[0].tolist()
    )


if __name__ == "__main__":
    train, val, test = sources(Path(sys.argv[1]))
    run = dict(
        torch=torch.__version__,
        seed=SEED,
        counts=[[len(x) for x in group] for group in (train, val, test)],
    )
    models = {}
    for kind in ("T", "F"):
        models[kind], run[kind] = fit(kind, train, val)
    Path("model/mix.js").write_text(
        "export const mix = "
        + json.dumps(dict(version="NC-Mix-1", models=models), allow_nan=False)
        + ";\n"
    )
    Path("research/mix-training.json").write_text(
        json.dumps(run, allow_nan=False, indent=2) + "\n"
    )
