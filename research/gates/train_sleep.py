from pathlib import Path
import json, hashlib, sys
import numpy as np
from scipy.signal import resample_poly, windows
from sleep import epochs
from metrics import events
from evaluate import sources, rms
from train import Denoiser, torch
import torch.nn.functional as F

here = Path(__file__).resolve().parent
cfg = json.loads((here / "sleep.json").read_text())
ids = cfg["train"] + cfg["validation"] + cfg["test"]
assert min(ids) >= 10 and len(set(ids)) == len(ids)
torch.set_num_threads(1)
torch.use_deterministic_algorithms(True)


def samples(root, split):
    eyes = sources(root)[["train", "validation", "test"].index(split)][1]
    if split == "test":
        eyes = eyes[161:]
    eyes = resample_poly(eyes, 25, 64, axis=1)
    ref = []
    inj = []
    meta = []
    qc = []
    for sid in cfg[split]:
        x, stage = epochs(root, sid)
        rng = np.random.default_rng(cfg["seed"] + sid)
        for code, kind in [(3, "slow"), (2, "spindle")]:
            order = rng.permutation(np.flatnonzero(stage == code))
            count = bad = examined = 0
            for i in order:
                examined += 1
                z = x[i].astype(float)
                marks = events(z, 100)[kind][0]
                eligible = [(a, b) for a, b in marks if 400 <= (a + b) // 2 <= 2600]
                if not eligible:
                    continue
                a, b = min(eligible, key=lambda pair: abs(sum(pair) - 3000))
                pos = (a + b) // 2 - 400
                y = z[pos : pos + 800]
                if (
                    not np.isfinite(y).all()
                    or abs(y).max() > 500
                    or np.ptp(y.reshape(-1, 50), axis=1).min() < 0.1
                    or abs(np.diff(y)).max() > 150
                    or np.any((np.diff(y)[:-1] == 0) & (np.diff(y)[1:] == 0))
                    or abs(y[:100].mean() - y[-100:].mean()) > 100
                ):
                    bad += 1
                    continue
                j = int(rng.integers(len(eyes)))
                length = [60, 80, 100][count % 3]
                start = int(np.clip(np.argmax(abs(eyes[j])) - length // 2, 0, 200 - length))
                noise = eyes[j, start : start + length] * windows.tukey(length, 0.15)
                amp = [25, 50, 75][(count // 3 + sid) % 3]
                t = 400 - length // 2 + int(rng.integers(-15, 16))
                u = np.zeros(800)
                u[t : t + length] = noise * amp / rms(noise)
                meta.append(
                    dict(
                        subject=sid,
                        stage=code,
                        epoch=int(i),
                        offset=int(pos),
                        first=int(a - pos),
                        end=int(b - pos),
                        eye=j + (161 if split == "test" else 0),
                        amp=amp,
                        t=t,
                        length=length,
                    )
                )
                ref.append(y)
                inj.append(u)
                count += 1
                if count == 18:
                    break
            qc.append(
                dict(subject=sid, stage=code, total=len(order), examined=examined, failedQC=bad, used=count)
            )
        print(split, sid, qc[-2]["used"], qc[-1]["used"], flush=True)
    (here / (split + "-samples.json")).write_text(json.dumps(dict(qc=qc, examples=meta), indent=1) + "\n")
    return np.array(ref, "f4"), np.array(inj, "f4"), meta


# Model sees the same 2 s standardized blocks as the browser. Loss sees
# 8 s of continuous overlap-add, preserving phase below 1 Hz.
def infer(model, x):
    frames = F.pad(x[:, None], (100, 100), mode="reflect")[:, 0].unfold(1, 200, 100)
    avg = frames.mean(-1, True)
    std = frames.std(-1, correction=0, keepdim=True).clamp_min(1e-9)
    q = ((frames - avg) / std).reshape(-1, 200)
    residual = (q - model(q)).reshape_as(frames) * std * torch.hann_window(200)
    return x - (residual[:, :-1, 100:] + residual[:, 1:, :100]).reshape_as(x)


def dataset(root, split):
    x, a, meta = samples(root, split)
    subjects = torch.tensor([r["subject"] for r in meta]).repeat(2)
    slow = torch.tensor([r["stage"] == 3 for r in meta]).repeat(2)
    return torch.tensor(np.vstack([x + a, x])), torch.tensor(np.vstack([x, x])), subjects, slow


def loss(z, x, y, slow, identity, weights):
    f, i, s = weights
    scale = x.std(1, correction=0, keepdim=True)
    err = (z - x) / scale
    value = err.square().mean()
    if i:
        value += i * ((z - y) / scale).square().mean(1).mul(identity).mean()
    if f:

        def bands(v):
            p = torch.fft.rfft((v - v.mean(1, True)) * torch.hann_window(800)).abs().square()
            return (
                torch.stack(
                    [p[:, a:b].sum(1) for a, b in [(3, 32), (32, 64), (64, 104), (88, 128), (104, 240)]], 1
                )
                .clamp_min(1e-6)
                .log()
            )

        value += f * F.l1_loss(bands(z), bands(x))
    if s:
        # Complex error includes timing. Bins 2..16 correspond to 0.25–2 Hz.
        low = torch.fft.rfft(err * torch.hann_window(800), norm="forward")[:, 2:17]
        value += s * (2 * low.abs().square().sum(1) * slow).mean()
    return value


def train(root):
    y, x, _, slow = dataset(root, "train")
    vy, vx, vs, _ = dataset(root, "validation")
    history = {}
    for name, weights in cfg["loss"].items():
        best = np.inf
        runs = []
        for rate in cfg["rates"]:
            torch.manual_seed(cfg["seed"])
            model = Denoiser("T")
            opt = torch.optim.Adam(model.parameters(), lr=rate)
            for epoch in range(1, cfg["epochs"] + 1):
                for idx in torch.randperm(len(x)).split(32):
                    pred = infer(model, y[idx])
                    objective = loss(pred, x[idx], y[idx], slow[idx], idx >= len(x) // 2, weights)
                    opt.zero_grad()
                    objective.backward()
                    opt.step()
                with torch.no_grad():
                    errors = (infer(model, vy) - vx).square().mean(1) / vx.var(1, correction=0)
                    score = float(torch.stack([errors[vs == sid].mean() for sid in vs.unique()]).mean())
                row = dict(rate=rate, epoch=epoch, score=score)
                runs.append(row)
                if score < best:
                    selected = row
                    best = score
                    state = {k: t.detach().numpy().copy() for k, t in model.state_dict().items()}
        path = here / (name + ".npz")
        np.savez(path, **state)
        history[name] = dict(
            selected=selected, runs=runs, sha256=hashlib.sha256(path.read_bytes()).hexdigest()
        )
        print(name, selected, flush=True)
    (here / "checkpoints.json").write_text(json.dumps(history, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    train(Path(sys.argv[1]))
