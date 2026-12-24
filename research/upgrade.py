"""Train a spectral mask and matched synthetic controls from the repo root."""
import hashlib
import json
import sys
from pathlib import Path

import torch
from torch import nn
from train import SEED, split

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from train_lab import fit


class Mask(nn.Module):
    def __init__(self):
        super().__init__()
        self.net = nn.Sequential(nn.Linear(129, 32), nn.ReLU(), nn.Linear(32, 16),
                                 nn.ReLU(), nn.Linear(16, 129), nn.Sigmoid())

    def forward(self, x):
        z = torch.fft.rfft(x, n=256)
        mask = self.net(torch.log1p(z.abs()))
        return torch.fft.irfft(mask*z, n=256)[:, :200]


def synthetic(counts, seed):
    """Independent random spectra, smooth pulses and high-frequency bursts."""
    torch.manual_seed(seed)
    n, o, m = counts
    t = torch.arange(200)/100
    f = torch.fft.rfftfreq(200, .01)
    def rand(k):
        return torch.rand(k, 1)
    def noise(k, envelope):
        return torch.fft.irfft(torch.fft.rfft(torch.randn(k, 200))*envelope)
    def norm(x):
        return (x-x.mean(1, True))/x.std(1, correction=0, keepdim=True)
    eeg = noise(n, (1+f)**(-.5-rand(n)*.6) + rand(n)*torch.exp(-.5*((f-7-6*rand(n))/1.5)**2))
    eog = torch.exp(-.5*((t-.3-1.4*rand(o))/(.055+.14*rand(o)))**2)
    emg = noise(m, torch.sigmoid((f-17-10*rand(m))/3))
    emg *= .15+torch.exp(-.5*((t-.3-1.4*rand(m))/(.08+.35*rand(m)))**2)
    return norm(eeg), norm(eog*(2*(rand(o)>.5)-1)), norm(emg)


def parts(root):
    paths = [root / f'{s}_all_epochs.npy' for s in ('EEG','EOG','EMG')]
    hashes = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}
    for name in ['benchmark', 'lab']:
        assert hashes == json.loads(Path(f'research/{name}.json').read_text())['sha256']
    return tuple(zip(*(split(p, SEED+i) for i,p in enumerate(paths))))


def export(model):
    return {k: v.tolist() for k,v in model.state_dict().items()}


if __name__ == '__main__':
    train, val, _ = parts(Path(sys.argv[1]))
    history, controls = {}, {}
    for source in ['mixed', 'synthetic']:
        if source == 'synthetic':
            train = synthetic(map(len, train), SEED+10)
            val = synthetic(map(len, val), SEED+11)
        for k in (['mlp'] if source == 'mixed' else ['mlp','T','F']):
            model, history[source+'_'+k] = fit(k, train, val, .05 if k=='F' else 0.,
                                               factory=Mask if k=='mlp' else None)
            if source == 'mixed':
                layers = [dict(w=l.weight.flatten().tolist(), b=l.bias.tolist())
                          for l in model.net if isinstance(l, nn.Linear)]
                Path('model/mask.js').write_text('export const mask = '+json.dumps(layers, allow_nan=False)+';\n')
            else:
                controls[k] = export(model)
            Path('research/upgrade-history.json').write_text(json.dumps(history, indent=2, allow_nan=False)+'\n')
    Path('research/controls.json').write_text(json.dumps(controls, allow_nan=False)+'\n')
