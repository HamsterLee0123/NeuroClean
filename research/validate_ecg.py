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
import {makeArtifactProcessor} from './artifacts.js';
import {checkECG, prepareECG, laggedECG} from './cardiac.js';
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
const delayed = clean.map((v,i)=>i<54?v:v+0.06*(ecg[i-54]-mean));
const cfg = {targets:['ecg'],strength:100,ecgChannel:'ECG'};
const raw = {...d,channels:[ecg,delayed,clean],cardiac:undefined};
const report = [];
const lag = laggedECG(raw,cfg,report);
const sync = makeArtifactProcessor(raw,cfg);
console.log(JSON.stringify([checkECG(ecg,fs).peaks ?? [], rmse(dirty), rmse(d.channels[1]), rmse(d.channels[2]),
  rmse(delayed),rmse(sync(delayed,1)),rmse(lag(delayed,1)),rmse(lag(clean,2)),report[0].ms]));
"""


def evaluate(path):
    record = wfdb.rdrecord(str(path), channels=[0])
    assert record.fs == 360 and record.units == ["mV"]
    data = (record.p_signal[:, 0] * 1000).astype("<f4").tobytes()
    out = subprocess.check_output(["node", "--input-type=module", "-e", JS],
                                  input=data, cwd=Path(__file__).resolve().parents[1])
    peaks, *metrics = json.loads(out)
    ann = wfdb.rdann(str(path), "atr")
    truth = [t for t, s in zip(ann.sample, ann.symbol) if s in "NLRBAaJSVFrejnE/fQ"]
    hits = matches(truth, peaks, round(0.05 * record.fs))
    return [path.name, record.sig_name[0], bool(peaks), hits, len(peaks)-hits,
            len(truth)-hits, *metrics]


if __name__ == "__main__":
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow("record lead accepted TP FP FN before_uV after_uV control_uV delayed_uV sync_uV lagged_uV lag_control_uV lag_ms".split())
    for n in range(100, 106):
        writer.writerow(evaluate(Path(sys.argv[1]) / str(n)))
