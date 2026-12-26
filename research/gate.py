"""Run the two-second single-channel gate pilot from the repository root."""
import csv
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from train import SEED, mix, split

root = Path(sys.argv[1])
hashes = json.loads(Path('research/lab.json').read_text())['sha256']
test = []
for i, name in enumerate(('EEG', 'EOG', 'EMG')):
    path = root / f'{name}_all_epochs.npy'
    if hashlib.sha256(path.read_bytes()).hexdigest() != hashes[path.name]:
        raise ValueError(f'Unexpected dataset file: {path}')
    test.append(split(path, SEED+i)[2])
cases = {'clean': [test[0].tolist()] * 2}
for i, name in enumerate(('EOG', 'EMG')):
    for snr in (-5, 0, 5):
        cases[f'{name} {snr}'] = [x.tolist() for x in mix(test, snr, i)]
run = subprocess.run(['node', 'research/gate.mjs'], input=json.dumps(cases), text=True,
                     stdout=subprocess.PIPE, check=True)
def save(output):
    rows = []
    for label, n, model, threshold, active, full, gated in list(csv.reader(output.splitlines()))[1:]:
        rows.append([label, int(n), model, int(threshold), int(active), float(full), float(gated)])
    Path('model/gate-study.js').write_text(
        '// condition, n, model, threshold dB, triggered, full RRMSE, gated RRMSE\n'
        'export const pilot = [\n' + ',\n'.join('  '+json.dumps(r) for r in rows) + '\n];\n')

save(run.stdout)
