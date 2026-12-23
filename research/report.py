"""Refresh the website's results and spreadsheet from matching research runs."""
import csv
import hashlib
import json
from pathlib import Path

benchmark = json.loads(Path('research/benchmark.json').read_text())
sleep = json.loads(Path('research/sleep.json').read_text())
assert sleep['weights_sha256'] == hashlib.sha256(Path('model/deep-weights.js').read_bytes()).hexdigest()
with open('research/metrics.csv','w',newline='') as out:
    writer = csv.writer(out,lineterminator='\n')
    writer.writerow(['artifact','input_dB','method',*benchmark['results']['EOG 0']['raw']])
    for condition, methods in benchmark['results'].items():
        for method, row in methods.items():
            writer.writerow([*condition.split(),method,*row.values()])
summary = dict(n=benchmark['counts'][0][-1], raw=sleep['pooled']['raw']['macroF1'])
for k in ['cnn','unet']:
    summary[k] = dict(fixed=sleep['pooled'][k]['macroF1'], matched=sleep['matched'][k]['macroF1'],
                      scores=[benchmark['results'][a+' 0'][k] for a in ['EOG','EMG']])
Path('model/deep-results.js').write_text('export const benchmark = '+json.dumps(summary)+';\n')
