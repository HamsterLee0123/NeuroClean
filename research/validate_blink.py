"""Evaluate the current detector on held-out BLINK EEG-IO participants S16–S19."""
import csv
import json
from pathlib import Path
import subprocess
import sys

import numpy as np


ROOT = Path(__file__).resolve().parents[1]
JS = """
import {reviewSpatial} from './spatial.js';
import {inspect} from './quality.js';
import {readFileSync} from 'node:fs';
import {detectArtifacts, sharedEvents} from './detector.js';
const [fs,names] = JSON.parse(process.argv[1]);
const bytes = readFileSync(0);
const data = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
const n = data.length / names.length;
const channels = names.map((_, i) => data.subarray(i*n, (i+1)*n));
const leads = channels.map(x => detectArtifacts(x, fs));
const record = inspect({fs, names, channels, units:names.map(()=>'μV')});
const shared = reviewSpatial(record, leads, sharedEvents(leads,record));
const result = [...leads, shared, shared.filter(e=>e.ocular?.supported)];
console.log(JSON.stringify(result));
"""


def detect(x, fs, names):
    if len(x) != len(names) or not np.isfinite(x).all():
        raise ValueError("Invalid EEG channels")
    cmd = ["node", "--input-type=module", "-e", JS, json.dumps([fs, names])]
    return json.loads(subprocess.check_output(cmd, cwd=ROOT, input=x.astype('<f4').tobytes()))


def matches(truth, predictions, tolerance):
    # Earliest feasible pairing maximizes count for ordered points at fixed tolerance.
    i = 0
    hits = 0
    for t in sorted(truth):
        while i < len(predictions) and predictions[i] < t - tolerance - 1e-9:
            i += 1
        if i < len(predictions) and predictions[i] <= t + tolerance + 1e-9:
            i += 1
            hits += 1
    return hits


def blink_rows(folder):
    group = "EEG-IO"
    for i in range(16,20):
        name = f'S{i:02}'
        path = folder / group / name
        x = np.loadtxt(f'{path}_data.csv', delimiter=';', skiprows=1, usecols=(1, 2)).T
        events = detect(x, 250, ['Fp1', 'Fp2'])
        stop = x.shape[1] / 250
        with open(f'{path}_labels.csv') as f:
            lines = csv.reader(f)
            key, n = next(lines)
            bad = [tuple(map(float, next(lines))) for _ in range(int(n))]
            if key != 'corrupt' or next(lines) != ['blinks']:
                raise ValueError(f'Invalid annotation format {path}')
            labels = [float(t) for t, _ in lines]
        start = 0
        for a, b in sorted(bad) + [(stop, stop)]:
            end = min(stop, a)
            if start < end:
                truth = [t for t in labels if start <= t < end]
                for mode, es in zip(['Fp1', 'Fp2', 'shared', 'reviewed'], events):
                    centers = [(e['start']+e['end'])/2 for e in es if e['type'] == 'blink']
                    pred = sorted(t for t in centers if start <= t < end)
                    for ms in (125, 250, 500):
                        tp = matches(truth, pred, ms/1000)
                        yield (group, name, mode, ms, round(start, 4), round(end, 4),
                               tp, len(pred)-tp, len(truth)-tp)
            start = max(start, stop if b == -1 else b)

if __name__ == "__main__":
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow("dataset recording mode tolerance_ms start_s end_s TP FP FN".split())
    writer.writerows(blink_rows(Path(sys.argv[1])))
