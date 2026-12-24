"""Build the offline dashboard from measured metrics and validation logs."""
import csv
import hashlib
import json
from pathlib import Path
from statistics import mean

root = Path('research')
def read(name):
    return json.loads((root / (name + '.json')).read_text())

lab, extra = read('lab'), read('upgrade-history')
curves = {**lab['validation'], 'mlp':extra['mixed_mlp']}
for k in ('mlp','T','F'):
    curves['syn_'+k] = extra['synthetic_'+k]
curves = {k: [round(h['mse'],6) for h in row['history']] for k,row in curves.items()}
for k, history in read('benchmark')['validation'].items():
    curves[k] = [round(v,6) for v in history]
data, val = {}, {}
with (root/'compare.csv').open() as f:
    for r in csv.DictReader(f):
        k = r['model']
        if r['subset']=='validation':
            if r['snr'] and k in ['cnn','unet','T','F','mlp']:
                val.setdefault(k,[]).append((float(r['RRMSE'])+float(r['PSD_RRMSE']))/2)
            continue
        key = (r['condition']+' '+r['snr']).strip()
        data.setdefault(k,{'metrics':{}})['metrics'][key] = {
            col:float(r[col]) if r[col] else None for col in list(r)[4:]}
selection = {k:mean(values) for k,values in val.items()}
for name, file in [('sleep','model/deep-weights.js'), ('lab-sleep','model/lab-weights.js'),
                   ('upgrade-sleep',None)]:
    report = read(name)
    assert report['epochs']==9913 and report['test_groups']==read('sleep')['test_groups']
    raw = report['pooled']['raw']['macroF1']
    assert raw == read('sleep')['pooled']['raw']['macroF1']
    for k,m in report['matched'].items():
        if file:
            path, digest = file, report['weights_sha256']
        elif k in report['weights_sha256']:
            path = 'model/mask.js' if k=='mlp' else 'research/controls.json'
            digest = report['weights_sha256'][k]
        else:
            path = None
        if path:
            assert hashlib.sha256(Path(path).read_bytes()).hexdigest()==digest
        data[k].update(fixed=report['pooled'][k]['macroF1'],matched=m['macroF1'])
assert len(data)==10 and all(len(m['metrics'])==7 and 'matched' in m for m in data.values())
study = dict(n=lab['counts'][0][-1],raw=raw,default=min(selection,key=selection.get),
             validation=selection, models=data, curves=curves, detection=read('detection'))
Path('model/study.js').write_text('export const study = '+json.dumps(study,allow_nan=False)+';\n')
