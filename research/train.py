"""Train compact single-channel denoisers. Run from repository root."""
import hashlib
import json
import sys
import subprocess
from pathlib import Path

import numpy as np
import torch
from scipy.signal import resample_poly, welch
from torch import nn
from torch.nn import functional as F

SEED = 4821
torch.set_num_threads(2)


class Denoiser(nn.Module):
    def __init__(self, kind):
        super().__init__()
        self.unet = kind == "unet"
        lab = kind in ("T", "F")
        widths = [1] + [12 if lab else 6] * 4 + [1]
        self.layers = nn.ModuleList()
        for i, d in enumerate([1, 2, 4, 8 if lab else 2, 1]):
            channels = widths[i]
            if self.unet:
                d = 1
                if i >= 3:
                    channels *= 2
            self.layers.append(nn.Conv1d(channels, widths[i+1], 9, padding=4*d, dilation=d))

    def forward(self, x):
        z = x[:, None]
        skips = []
        for i, layer in enumerate(self.layers):
            if self.unet and i in (1, 2):
                skips.append(z)
                z = F.avg_pool1d(z, 2)
            if self.unet and i >= 3:
                z = torch.cat([F.interpolate(z, scale_factor=2), skips.pop()], dim=1)
            z = layer(z)
            if i < 4:
                z = F.relu(z)
        return x - z[:, 0]


def split(path, seed):
    a = np.unique(np.load(path), axis=0)
    assert a.shape[1] == 512 and np.isfinite(a).all()
    a = resample_poly(a, 25, 64, axis=1)
    a = a[a.std(1) > 1e-8]
    a = (a - a.mean(1, keepdims=True)) / a.std(1, keepdims=True)
    np.random.default_rng(seed).shuffle(a)
    return torch.tensor(a, dtype=torch.float32).tensor_split([int(.8*len(a)), int(.9*len(a))])


def mix(data, snr=None, kind=None):
    x, *noise = data
    n = len(x)
    if kind is None:
        a = torch.cat(noise)
        a = a[torch.randint(len(a), (n,))]
        snr = 10 * torch.rand(n, 1) - 5
        a[torch.rand(n) < .2] = 0
    else:
        a = noise[kind][torch.arange(n) % len(noise[kind])]
    y = x + a * 10 ** (-snr/20)
    scale = y.square().mean(1, True).sqrt().clamp_min(1e-6)
    return y / scale, x / scale


def fit(kind, train, val):
    torch.manual_seed(SEED)
    model = Denoiser(kind)
    optim = torch.optim.Adam(model.parameters(), lr=.003)
    torch.manual_seed(SEED+1)
    vx, vy = mix(val)
    best = float('inf')
    history = []
    for epoch in range(25):
        x, y = mix(train)
        for ids in torch.randperm(len(x)).split(64):
            loss = F.mse_loss(model(x[ids]), y[ids])
            optim.zero_grad()
            loss.backward()
            optim.step()
        with torch.no_grad():
            score = F.mse_loss(model(vx), vy).item()
        history.append(score)
        if score < best:
            best = score
            state = {k: v.clone() for k, v in model.state_dict().items()}
        if epoch % 5 == 4:
            print(kind, epoch+1, score, flush=True)
    model.load_state_dict(state)
    return model.eval(), history


def scores(y, pred, noisy, sigma=False):
    def rms(x):
        return np.sqrt(np.mean(x**2, axis=1))
    err = rms(pred-y)
    a = pred-pred.mean(1, keepdims=True)
    b = y-y.mean(1, keepdims=True)
    f, p = welch(y, 100, nperseg=100)
    q = welch(pred, 100, nperseg=100)[1]
    metrics = dict(RRMSE=err/rms(y), CC=(a*b).mean(1)/(rms(a)*rms(b)))
    if noisy is not None:
        metrics["deltaSNR"] = 20*np.log10(rms(noisy-y)/err)
    metrics["PSD_RRMSE"] = rms(q-p)/rms(p)
    bands = [('Delta',1,4),('Theta',4,8),('Alpha',8,13),('Beta',13,30)]
    if sigma:
        bands.append(('Sigma',11,16))
    for name, lo, hi in bands:
        idx = (f >= lo) & (f < hi)
        metrics[name+'_abs_dB'] = abs(10*np.log10(q[:,idx].sum(1)/p[:,idx].sum(1)))
    return {k: float(v.mean()) for k,v in metrics.items()}


def baseline(x, mode):
    js = """
    import {denoise} from './signal.js';
    import {readFileSync} from 'node:fs';
    const x = new Float32Array(Uint8Array.from(readFileSync(0)).buffer);
    const model = JSON.parse(readFileSync('model/spectral-mask.json'));
    const n = +process.argv[1], out = new Float32Array(x.length);
    for (let i=0;i<x.length;i+=n)
        out.set(denoise(x.subarray(i,i+n),100,100,process.argv[2],model),i);
    process.stdout.write(Buffer.from(out.buffer));
    """
    buf = subprocess.check_output(['node','--input-type=module','-e',js,str(x.shape[1]),mode],
                                  input=x.astype('float32').tobytes())
    return np.frombuffer(buf,dtype='float32').reshape(x.shape)


if __name__ == '__main__':
    paths = [Path(sys.argv[1])/f'{s}_all_epochs.npy' for s in ('EEG','EOG','EMG')]
    partitions = [split(p, SEED+i) for i,p in enumerate(paths)]
    train, val, test = zip(*partitions)
    report = dict(seed=SEED, sha256={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in paths},
                  counts=[list(map(len,a)) for a in partitions], validation={}, results={})
    weights = {}
    models = {}
    for kind in ['cnn','unet']:
        model, history = fit(kind, train, val)
        models[kind] = model
        report['validation'][kind] = history
        weights[kind] = [dict(w=l.weight.detach().flatten().tolist(), b=l.bias.detach().tolist(),
                              d=l.dilation[0]) for l in model.layers]
    with torch.no_grad():
        for idx, artifact in enumerate(['EOG','EMG']):
            for snr in [-5,0,5]:
                x,y = mix(test,snr,idx)
                pred = dict(raw=x, bandpass=torch.from_numpy(baseline(x.numpy(),"bandpass").copy()), **{k:m(x) for k,m in models.items()})
                report['results'][f'{artifact} {snr}'] = {
                    k:scores(y.numpy(),v.numpy(),x.numpy()) for k,v in pred.items()}
    Path('model/deep-weights.js').write_text('export const weights = '+json.dumps(weights,allow_nan=False)+';\n')
    Path('research/benchmark.json').write_text(json.dumps(report,indent=2,allow_nan=False)+'\n')
