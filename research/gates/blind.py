"""Build a local offline review page. Never commit the rendered HTML."""

import base64, json, sys
from pathlib import Path
import numpy as np
from scipy.signal import butter, sosfiltfilt
from run import archive, recording

root, dest = map(Path, sys.argv[1:])
records = []
for row in np.random.default_rng(4821).permutation(archive):
    sid = row["subject"]
    names, x, origin = recording(root, sid)
    view = x[[names.index(k) for k in ["VEOG L", "HEOG R", "HEOG L", "FP1", "FP2", "F3", "F4"]]]
    filtered = sosfiltfilt(butter(2, [0.5, 15], fs=500, btype="bandpass", output="sos"), view)
    records.append(dict(sid=sid, origin=origin, data=base64.b64encode(filtered.astype("<f4")).decode()))
template = Path(__file__).with_name("blind.html").read_text()
dest.write_text(template.replace('"RECORDS_JSON"', json.dumps(records)))
