"""Fit a compact spectral mask to synthetic clean EEG and artifact power spectra."""
import json
from pathlib import Path

import numpy as np
from sklearn.neural_network import MLPRegressor
from threadpoolctl import threadpool_limits

rng = np.random.default_rng(19)
features, targets = [], []
for _ in range(1250):
    fs = int(rng.choice([100, 128, 200, 250, 256, 500, 512, 1000]))
    size = 2 ** round(np.log2(fs))
    f = np.arange(size // 2 + 1) * fs / size
    clean = (0.6 + f) ** -rng.uniform(1.2, 2.1) * (1 - np.exp(-(f / 1.8) ** 2))
    for center, amplitude, width in [(rng.uniform(7, 13), rng.uniform(.2, 6), 1.5), (rng.uniform(3, 7), rng.uniform(.1, 2), 1.8), (rng.uniform(15, 28), rng.uniform(0, .3), 3)]:
        clean += amplitude * np.exp(-.5 * ((f - center) / width) ** 2)
    clean *= rng.exponential(1, len(f))
    noise = 10 ** rng.uniform(-3.4, -.3) + rng.uniform(.02, 5) * np.exp(-f / rng.uniform(.4, 1.5))
    noise += 10 ** rng.uniform(-5, -.2) * np.clip((f - 18) / 20, 0, 1) * np.exp(-f / 110)
    line = rng.choice([50, 60]); noise += rng.uniform(0, 4) * np.exp(-.5 * ((f - line) / 1.1) ** 2)
    noise *= rng.exponential(1, len(f)); p = clean + noise
    base = np.mean(p[(f >= 3) & (f <= 30)]) + 1e-12
    floor = np.median(p[(f >= 35) & (f <= min(90, fs / 2))]) / base
    local = np.convolve(np.pad(p, 2, mode='edge'), np.ones(5)/5, mode='valid')
    x = np.column_stack([np.log1p(f)/4, np.clip(np.log10(p/base+1e-10),-5,3)/3, np.clip(np.log10(p/(local+1e-12)+1e-10),-4,1)/2, np.full(len(f), np.clip(np.log10(floor+1e-10),-5,3)/3), np.exp(-.5*(np.minimum(abs(f-50),abs(f-60))/1.5)**2)])
    features.append(x); targets.append(clean/(p+1e-12))
x, y = np.concatenate(features), np.concatenate(targets)
indices = rng.choice(len(y), 85000, replace=False)
model = MLPRegressor(hidden_layer_sizes=(16, 8), activation='tanh', max_iter=95, batch_size=512, learning_rate_init=.003, early_stopping=True, random_state=40)
with threadpool_limits(limits=1):
    model.fit(x[indices], y[indices])
out = {'weights':[w.round(7).tolist() for w in model.coefs_], 'biases':[b.round(7).tolist() for b in model.intercepts_]}
Path(__file__).with_name('spectral-mask.json').write_text(json.dumps(out,separators=(',',':')))
print('Held-out synthetic mask validation R²', round(model.best_validation_score_,3))
