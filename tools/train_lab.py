"""Matched CNN-T/F study. Run from repo root with EEGdenoiseNet directory."""
import csv
import hashlib
import json
from pathlib import Path
import sys

import torch
from torch.nn import functional as F

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "research"))
from train import Denoiser, SEED, mix, scores, split

WINDOW = torch.hann_window(100)
BANDS = [(1, 4), (4, 8), (8, 13), (11, 16), (13, 30)]
EPOCHS = 45


def log_powers(x):
    frames = x.unfold(1, 100, 50)
    frames = (frames - frames.mean(-1, keepdim=True)) * WINDOW
    psd = torch.fft.rfft(frames).abs().square().mean(1)
    powers = torch.stack([psd[:, a:b].sum(1) for a, b in BANDS], dim=1)
    return powers.clamp_min(1e-6).log()


def fit(kind, train, validation, weight, factory=None):
    torch.manual_seed(SEED)
    model = factory() if factory else Denoiser(kind)
    opt = torch.optim.Adam(model.parameters(), lr=.002)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(opt, EPOCHS, eta_min=.00015)
    vx, vy = mix(validation)
    history = []
    best = float("inf")
    for epoch in range(EPOCHS):
        x, y = mix(train)
        for ids in torch.randperm(len(x)).split(64):
            z = model(x[ids])
            loss = F.mse_loss(z, y[ids])
            if weight:
                loss += weight * F.l1_loss(log_powers(z), log_powers(y[ids]))
            opt.zero_grad()
            loss.backward()
            opt.step()
        schedule.step()
        with torch.no_grad():
            pred = model(vx)
            mse = F.mse_loss(pred, vy).item()
            spectral = F.l1_loss(log_powers(pred), log_powers(vy)).item()
            history.append(dict(mse=mse, log_band_mae=spectral))
            # Same selection criterion for both arms.
            if mse < best:
                best, selected = mse, epoch + 1
                state = {k: v.clone() for k, v in model.state_dict().items()}
        if (epoch + 1) % 5 == 0:
            print(kind, epoch+1, mse, spectral, flush=True)
    model.load_state_dict(state)
    return model.eval(), dict(epoch=selected, history=history)


def main(root):
    paths = [root / f"{s}_all_epochs.npy" for s in ("EEG", "EOG", "EMG")]
    parts = [split(p, SEED+i) for i, p in enumerate(paths)]
    train, validation, test = zip(*parts)
    weights = dict(version="NC-TF-2", seed=SEED)
    report = dict(seed=SEED, counts=[list(map(len, a)) for a in parts],
                  sha256={p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in paths},
                  validation={}, results={})
    models = {}
    for kind, weight in [("T", 0.), ("F", .05)]:
        model, report["validation"][kind] = fit(kind, train, validation, weight)
        models[kind] = model
        weights[kind] = dict(lam=weight, layers=[
            dict(d=l.dilation[0], w=l.weight.detach().flatten().tolist(),
                 b=l.bias.detach().tolist()) for l in model.layers])
    path = Path("model/lab-weights.js")
    path.write_text("export const models = " + json.dumps(weights, allow_nan=False) + ";\n")
    evaluate(report, models, test)


def evaluate(report, models, test):
    path = Path("model/lab-weights.js")
    with torch.no_grad():
        for idx, artifact in enumerate(["EOG", "EMG"]):
            for snr in [-5, 0, 5]:
                x, y = mix(test, snr, idx)
                report["results"][f"{artifact} {snr}"] = {
                    k: scores(y.numpy(), m(x).numpy(), x.numpy(), sigma=True) for k, m in models.items()}
        clean = test[0]
        report["clean"] = {k: scores(clean.numpy(), m(clean).numpy(), None, sigma=True)
                           for k, m in models.items()}
    report["weights_sha256"] = hashlib.sha256(path.read_bytes()).hexdigest()
    Path("research/lab.json").write_text(json.dumps(report, indent=2, allow_nan=False)+"\n")
    with open("research/lab.csv", "w", newline="") as out:
        writer = csv.DictWriter(out, ["condition", "model", *report["results"]["EOG 0"]["T"]],
                                lineterminator="\n")
        writer.writeheader()
        for cond, rows in {**report["results"], "clean": report["clean"]}.items():
            for kind, row in rows.items():
                writer.writerow(dict(condition=cond, model=kind, **row))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
