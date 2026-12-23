"""Train matched residual CNNs on EEGdenoiseNet 256 Hz EEG and EOG epochs.
Run from the project root with the dataset's data directory as argument.
"""

import sys
import json
import hashlib
from pathlib import Path
import numpy as np
from scipy.signal import resample_poly
import torch
from torch import nn

torch.set_num_threads(2)
seed = 1729
digests = {}


def load(kind):
    path = Path(sys.argv[1]) / (kind + "_all_epochs.npy")
    digests[kind] = hashlib.sha256(path.read_bytes()).hexdigest()
    data = np.unique(np.load(path), axis=0)
    assert data.shape[1] == 512 and np.isfinite(data).all()
    data = resample_poly(data, 25, 64, axis=1)
    data -= data.mean(axis=1, keepdims=True)
    data = data[data.std(axis=1) > 1e-8]
    data /= data.std(axis=1, keepdims=True)
    np.random.default_rng(seed + len(data)).shuffle(data)
    n = int(0.8 * len(data))
    return torch.tensor(data[:n], dtype=torch.float32), torch.tensor(
        data[n:], dtype=torch.float32
    )


eeg, eeg_test = load("EEG")
eog, eog_test = load("EOG")


def mix(x, noise):
    n = len(x)
    a = noise[torch.randint(len(noise), (n,))]
    a = a * (2 * torch.randint(2, (n, 1)) - 1) * 10 ** ((torch.rand(n, 1) - 0.5) * 0.5)
    a[torch.rand(n) < 0.2] = 0
    y = x + a
    scale = y.square().mean(1, True).sqrt()
    return (y / scale)[:, None, :], (x / scale)[:, None, :]


window = torch.hann_window(200)


def spectrum(x):
    return torch.log(torch.fft.rfft(x * window)[:, :, 2:71].abs().square() + 1e-5)


def train(lam):
    torch.manual_seed(seed)
    layers = []
    for i, dilation in enumerate([1, 2, 4, 8, 1]):
        layers.append(
            nn.Conv1d(
                12 if i else 1,
                12 if i < 4 else 1,
                9,
                padding=dilation * 4,
                dilation=dilation,
            )
        )
        if i < 4:
            layers.append(nn.ReLU())
    net = nn.Sequential(*layers)
    optimizer = torch.optim.Adam(net.parameters(), lr=0.001)
    for epoch in range(30):
        for ids in torch.randperm(len(eeg)).split(64):
            y, x = mix(eeg[ids], eog)
            z = y - net(y)
            loss = (z - x).square().mean()
            if lam:
                loss += lam * (spectrum(z) - spectrum(x)).abs().mean()
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
        if epoch % 5 == 4:
            print(lam, epoch + 1, loss.item(), flush=True)
    with torch.no_grad():
        torch.manual_seed(seed + 1)
        y, x = mix(eeg_test, eog_test)
        z = y - net(y)

        def relative(t):
            return float(((t - x).norm(dim=2) / x.norm(dim=2)).mean())

        print("held-out epochs", len(y), "input", relative(y), "output", relative(z))
        return dict(
            lam=lam,
            testRRMSE=relative(z),
            inputRRMSE=relative(y),
            layers=[
                dict(d=l.dilation[0], w=l.weight.flatten().tolist(), b=l.bias.tolist())
                for l in layers
                if isinstance(l, nn.Conv1d)
            ],
        )


model = dict(
    version="NC-EOG-1",
    seed=seed,
    sha256=digests,
    trainSizes=[len(eeg), len(eog)],
    testSizes=[len(eeg_test), len(eog_test)],
    T=train(0),
    F=train(0.01),
)
Path("model/lab-weights.js").write_text(
    "export const models = " + json.dumps(model, separators=(",", ":")) + ";\n"
)
