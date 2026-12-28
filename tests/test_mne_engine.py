"""Run with python tests/test_mne_engine.py in the MNE environment."""
import runpy
from pathlib import Path

import numpy as np

execute = runpy.run_path(str(Path(__file__).resolve().parents[1] / "mne-engine.py"))["execute"]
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
print("MNE regression passed")
