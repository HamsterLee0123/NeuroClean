"""Convert Shaikh et al.'s MIT-licensed best_tcn_run9.keras (see REFERENCES.md)."""
from pathlib import Path
import base64
import hashlib
import sys
import keras
import numpy as np

src = Path(sys.argv[1])
digest = 'd9cff29a153d5a961862ebb811c916df9e7ded46bd914a29dead8d3e3bb1cb25'
if hashlib.sha256(src.read_bytes()).hexdigest() != digest:
    raise ValueError('Expected the published run 9 checkpoint listed in REFERENCES.md')
model = keras.models.load_model(src, compile=False)
layers = ['stem']
for d in (1, 2, 4, 8, 16, 32):
    layers += [f'tcn_d{d}_conv', f'tcn_d{d}_ln']
layers += ['conv1d_89', 'dense_59', 'oc_out', 'emg_out']
blob = b''.join(w.astype('<f4').tobytes() for name in layers
                for w in model.get_layer(name).get_weights())
Path('model/tcn-weights.js').write_text(
    '// Shaikh et al. (2026), best_tcn_run9.keras. MIT, see TCN-LICENSE.txt\n'
    'export const encoded = "' + base64.b64encode(blob).decode() + '";\n')
