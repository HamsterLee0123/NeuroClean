"""NC-Mix-1. Run with PYTHONPATH=tools from the repository root."""

import argparse
import json
import subprocess
import numpy as np
from pathlib import Path
import torch
import torch.nn.functional as F
from scipy.signal import resample_poly
from evaluate import sources
from train import Denoiser, SEED
from train_lab import log_powers


def sleep_negatives(root, subjects):
    from sleep import epochs
    segments = []
    for subject in subjects:
        x, stages = epochs(root, subject)
        # Native Fpz-Cz. Three non-overlapping windows per N2/N3 epoch.
        data = x[np.isin(stages, [2,3]), :2400].astype("<f4").ravel()
        result = subprocess.run(["node", "research/sleep-negatives.mjs"],
                                input=data.tobytes(), stdout=subprocess.PIPE, check=True)
        for kind, starts in json.loads(result.stdout).items():
            if not starts:
                raise ValueError(f"No {kind} candidates for subject {subject}")
            for i in np.linspace(0,len(starts)-1,min(100,len(starts)),dtype=int):
                a = starts[i]
                segments.append(data[a:a+200])
    raw = torch.tensor(np.stack(segments))
    return (raw-raw.mean(1,True))/raw.std(1,correction=0,keepdim=True)


def batches(data, sleep=None):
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
    if sleep is not None:
        # Paired ocular challenge and unmodified target for each hard negative.
        count = len(sleep)
        ocular = eye[torch.randint(len(eye), (count,))]
        scale = 10 ** ((5 - 10 * torch.rand(count, 1)) / 20)
        x = torch.cat([x, sleep + scale*ocular, sleep])
        eeg = torch.cat([eeg, sleep, sleep])
    mu, sd = x.mean(1, True), x.std(1, correction=0, keepdim=True)
    return (x - mu) / sd, (eeg - mu) / sd


def fit(kind, train, val, train_sleep=None, val_sleep=None):
    torch.manual_seed(SEED)
    model = Denoiser(kind)
    opt = torch.optim.Adam(model.parameters(), lr=0.002)
    vx, vy = batches(val, val_sleep)
    history = []
    best = float("inf")
    for epoch in range(1, 21):
        x, y = batches(train, train_sleep)
        for ids in torch.randperm(len(x)).split(64):
            z = model(x[ids])
            loss = F.mse_loss(z, y[ids])
            if train_sleep is not None:
                identity = ids >= len(x)-len(train_sleep)
                loss += ((z-x[ids]).square().mean(1)*identity).mean()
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
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("--sleep-train", nargs="+", type=int)
    parser.add_argument("--sleep-val", nargs="+", type=int)
    args = parser.parse_args()
    train_sleep = val_sleep = None
    variant = "mix"
    if args.sleep_train or args.sleep_val:
        ids = (args.sleep_train or []) + (args.sleep_val or [])
        if not args.sleep_train or not args.sleep_val or len(set(ids)) != len(ids) or min(ids) < 10:
            parser.error("Use distinct training and validation subjects, excluding test IDs 0–9")
        variant = "mix-sleep-experimental"
        train_sleep = sleep_negatives(args.root, args.sleep_train)
        val_sleep = sleep_negatives(args.root, args.sleep_val)
    train, val, test = sources(args.root)
    run = dict(
        torch=torch.__version__,
        seed=SEED,
        counts=[[len(x) for x in group] for group in (train, val, test)],
    )
    if train_sleep is not None:
        run.update(trainSubjects=args.sleep_train, validationSubjects=args.sleep_val,
                   sleepPairs=[len(train_sleep), len(val_sleep)], identityWeight=1)
    models = {}
    for kind in ("T", "F"):
        models[kind], run[kind] = fit(kind, train, val, train_sleep, val_sleep)
    Path(f"model/{variant}.js").write_text(
        "export const mix = "
        + json.dumps(dict(version="NC-Mix-1" if train_sleep is None else variant, models=models), allow_nan=False)
        + ";\n"
    )
    Path(f"research/{variant}-training.json").write_text(
        json.dumps(run, allow_nan=False, indent=2) + "\n"
    )
