"""Weak supervision using isolated EEGdenoiseNet sources and injected RMS."""
from pathlib import Path
import json
import subprocess
import sys
import numpy as np
from scipy.signal import resample_poly
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import precision_recall_fscore_support
from upgrade import SEED, parts


def windows(data, seed):
    rng = np.random.default_rng(seed)
    eeg, eye, muscle = [v.numpy() for v in data]
    features, labels = [], []
    for fs in [64, 100, 128, 256, 512]:
        n = len(eeg)
        sd = rng.uniform(5, 18, (n, 1))
        brain = resample_poly(eeg, fs, 100, axis=1)*sd
        t = np.arange(2*fs)/fs
        def burst(src, width, amplitude):
            z = resample_poly(src[rng.integers(len(src), size=n)], fs, 100, axis=1)
            center = rng.uniform(.4, 1.6, (n, 1))
            z *= np.exp(-.5*((t-center)/width)**2)
            z /= np.maximum(abs(z).max(1, keepdims=True), 1e-6)
            return z*rng.uniform(*amplitude, (n,1))*(rng.random((n,1)) < .45)
        e = burst(eye, .18, (50, 180))
        m = burst(muscle, .22, (30, 110)) if fs >= 80 else np.zeros_like(e)
        # Include brief electrode transients as negative examples.
        brain[np.arange(n), rng.integers(2*fs, size=n)] += rng.uniform(-120,120,n)*(rng.random(n)<.25)
        step = (fs+4)//8
        starts = np.arange(0,2*fs,step)
        def active(z, threshold):
            power = np.add.reduceat(z*z, starts, axis=1)/np.diff(np.r_[starts,2*fs])
            return (power>threshold**2).astype(int).ravel()
        labels.append(np.stack([active(e, 32), active(m, 12) if fs>=80 else -np.ones(n*len(starts),int)],1))
        script = """
        import {extractWindows} from './model/features.js';
        import {readFileSync} from 'node:fs';
        const x = new Float32Array(Uint8Array.from(readFileSync(0)).buffer);
        const fs = +process.argv[1], rows = [];
        for(let j=0;j<x.length;j+=2*fs)
          for(const w of extractWindows(x.slice(j,j+2*fs),fs)) rows.push(w.features);
        process.stdout.write(Buffer.from(Float64Array.from(rows.flat()).buffer));
        """
        arr = subprocess.check_output(['node','--input-type=module','-e',script,str(fs)],
                                      input=(brain+e+m).astype('float32').tobytes())
        features.append(np.frombuffer(arr,dtype='float64').reshape(-1,8))
    return np.concatenate(features), np.concatenate(labels)


if __name__ == '__main__':
    train, _, test = parts(Path(sys.argv[1]))
    x, y = windows(train, SEED)
    tx, ty = windows(test, SEED+1)
    weights, results = {}, {}
    for j, kind in enumerate(['blink','muscle']):
        ids = y[:,j]>=0
        classifier = LogisticRegression(max_iter=500).fit(x[ids], y[ids,j])
        weights[kind] = np.r_[classifier.intercept_, classifier.coef_[0]].tolist()
        ids = ty[:,j]>=0
        ref = ty[ids,j]
        pred = classifier.predict(tx[ids])
        p,r,f,_ = precision_recall_fscore_support(ref,pred,average='binary')
        results[kind] = dict(windows=len(ref),positive=int(ref.sum()),precision=p,recall=r,f1=f)
    print(results)
    Path('model/detector-weights.js').write_text('export const weights = '+json.dumps(weights,indent=2)+';\n')
    Path('research/detection.json').write_text(json.dumps(results,indent=2)+'\n')
