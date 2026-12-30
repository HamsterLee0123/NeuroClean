"""Run with python tests/test_mne_engine.py in the MNE environment."""
import json
import runpy
from tempfile import TemporaryDirectory
from unittest.mock import patch
from pathlib import Path

import mne
import numpy as np

engine = runpy.run_path(str(Path(__file__).resolve().parents[1] / "mne-engine.py"))
execute = engine["execute"]
fs = 200
t = np.arange(1000) / fs
x = np.array([np.sin(2*np.pi*f*t) for f in (8, 10, 12, 15)]) * 20
p = dict(names=["Fp1", "Fp2", "Cz", "Oz"], types=["EEG"]*4, fs=fs,
         events=[dict(onset=i, label="trial") for i in (0, 1, 2, 3)])
info = execute("copy", p, x)
assert info["default"] == "trial"
cfg = dict(lead="Fp1", start=0, montage="standard_1020", bads="Oz",
           average=True, lo=1, hi=40, event="trial")
result = execute("process", cfg)
np.testing.assert_allclose(result["before"], x[0], atol=1e-10)
assert not np.allclose(result["after"], x[0])
bad = execute("preview", dict(cfg, lead="Oz"))
assert bad["bad"] and bad["before"] == bad["after"]
ep = execute("epochs", cfg)
assert (ep["n"], ep["total"]) == (3, 4)
assert np.shape(ep["power"]) == (14, 201)
assert np.isfinite(ep["power"]).all()
try:
    execute("process", dict(cfg, hi=fs/2))
except ValueError:
    assert execute("preview", cfg)["after"] == result["after"]
else:
    raise AssertionError("Invalid cutoff should not replace the previous result")
assert execute("epochs", dict(cfg, event=""))["n"] == 5
# The desktop path must reproduce the same preprocessed samples and event counts.
with TemporaryDirectory() as tmp:
    path = Path(tmp) / "input_raw.fif"
    execute.__globals__["source"].save(path, fmt="double")
    with patch("sys.argv", ["neuroclean_mne.py", str(path)]):
        engine["main"](dict(cfg, lead="", ica=False, analysis=True))
    folder, = Path(tmp).glob("NeuroClean-*")
    raw = mne.io.read_raw_fif(folder / "neuroclean_raw.fif")
    np.testing.assert_allclose(raw.get_data()[0] * 1e6, result["after"], atol=1e-5)
    assert raw.info["bads"] == ["Oz"]
    log = json.loads((folder / "processing.json").read_text(encoding="utf-8"))
    assert log["settings"]["lead"] == "Fp1"
    assert log["epochs"] == {"kept": 3, "total": 4}
    assert np.loadtxt(folder / "MNE-Morlet.csv", delimiter=",", skiprows=1).shape == (201, 16)
print("MNE regression passed")
