"""Check the browser ECG gate on MIT-BIH 100–105. Requires wfdb and Node."""
import csv
import json
from pathlib import Path
import subprocess
import sys

import numpy as np
import wfdb

from validate_blink import matches

JS = """
import {checkECG, prepareECG} from './cardiac.js';
import {readFileSync} from 'node:fs';
const buf = readFileSync(0);
const ecg = new Float32Array(buf.buffer, buf.byteOffset, buf.length/4);
const fs = 360;
const mean = ecg.reduce((s,v)=>s+v,0)/ecg.length;
const clean = ecg.map((_,i)=>10*Math.sin(2*Math.PI*10*i/fs)+3*Math.sin(2*Math.PI*3*i/fs));
const dirty = clean.map((v,i)=>v+0.06*(ecg[i]-mean));
const d = prepareECG({channels:[ecg,dirty,clean],fs,blockers:[],types:['ECG','EEG','EEG'],
  names:['ECG','injected','control'],qc:[]}, 'ECG');
const rmse = x => Math.sqrt(x.reduce((s,v,i)=>s+(v-clean[i])**2,0)/x.length);
console.log(JSON.stringify([checkECG(ecg,fs).peaks ?? [], rmse(dirty), rmse(d.channels[1]), rmse(d.channels[2])]));
"""


def evaluate(path):
    record = wfdb.rdrecord(str(path), channels=[0])
    assert record.fs == 360 and record.units == ["mV"]
    data = (record.p_signal[:, 0] * 1000).astype("<f4").tobytes()
    out = subprocess.check_output(["node", "--input-type=module", "-e", JS],
                                  input=data, cwd=Path(__file__).resolve().parents[1])
    peaks, before, after, control = json.loads(out)
    ann = wfdb.rdann(str(path), "atr")
    truth = [t for t, s in zip(ann.sample, ann.symbol) if s in "NLRBAaJSVFrejnE/fQ"]
    hits = matches(truth, peaks, round(0.05 * record.fs))
    return [path.name, record.sig_name[0], bool(peaks), hits, len(peaks)-hits,
            len(truth)-hits, before, after, control]


if __name__ == "__main__":
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow("record lead accepted TP FP FN before_uV after_uV control_uV".split())
    for n in range(100, 106):
        writer.writerow(evaluate(Path(sys.argv[1]) / str(n)))
