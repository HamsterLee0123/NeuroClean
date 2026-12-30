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

# One 400 µV AUX-only pulse must not appear on any EEG channel.
raw = mne.io.RawArray(np.zeros((4, 1000)), mne.create_info(["Fp1","Fp2","Cz","AUX1"],fs,"eeg"))
raw._data[3, 500] = 400e-6
engine["detect_aux"](raw)
assert raw.get_channel_types() == ["eeg","eeg","eeg","misc"]
execute.__globals__["source"] = raw
avg = dict(average=True, montage="", bads="", lo=None, hi=None)
out, _ = engine["preprocess"](avg)
np.testing.assert_array_equal(out.get_data(), raw.get_data())

# Only Fp1 and Fp2 form the reference. Cz receives it. Oz stays unchanged.
names = ["Fp1","Fp2","Cz","Oz","AUX1","STI 014"]
types = ["EEG"] * 4 + ["AUX","STIM"]
profile = [dict(name=name,type=types[i],bad=i==3,ref=i<2) for i,name in enumerate(names)]
p = dict(names=names, types=types, fs=fs, events=[], profile=profile,
         units=["μV"]*4+["°C","编码"])
values = np.tile(np.array([10.,30.,40.,900.,37.,32.])[:,None],(1,1000))
execute("copy",p,values)
execute("process",dict(avg,profile=profile,lead="Cz",start=0))
out=execute.__globals__["current"]
np.testing.assert_allclose(out.get_data()[:,0],[-10e-6,10e-6,20e-6,900e-6,37.,32.])
assert out.info["bads"] == ["Oz"]
assert out.get_channel_types()[-2:] == ["misc","stim"]
try:
    engine["preprocess"](dict(avg, profile=profile, bads="Fp1"))
except ValueError:
    pass
else:
    raise AssertionError("Only one reference left")
try:
    engine["apply_profile"](raw,profile)
except ValueError:
    pass
else:
    raise AssertionError("Mismatched template accepted")
print("Channel isolation and reference regression passed")

# Match full conditions even when one numeric trigger is shared. Guard against
# merging simultaneous conditions, duplicate weighting and segment time shifts.
events = [
    dict(source="New Segment", label="", onset=0),
    dict(source="Stimulus", label="S 1", onset=0.05),
    dict(source="Stimulus", label="S 1", onset=1., duration=.02),
    dict(source="Stimulus", label="S 1", onset=1., duration=.02),
    dict(source="Stimulus", label="S  1", onset=1.),
    dict(source="Response", label="S 1", onset=3., duration=.015),
    dict(source="Stimulus", label="S 2", onset=4.9),
]
p = dict(names=["Cz"], types=["EEG"], fs=fs, format="BrainVision", origin=240, events=events)
values = np.zeros((1, 1000))
values[0, [220, 620]] = [50., -50.]
info = execute("copy", p, values)
counts = {c["label"]: (c["total"], c["duplicates"], c["kept"]) for c in info["conditions"]}
assert counts == {"Stimulus/S 1": (3, 1, 1), "Response/S 1": (1, 0, 1),
                  "Stimulus/S  1": (1, 0, 1), "Stimulus/S 2": (1, 0, 0)}
for name, expected in [("Stimulus/S 1", 50), ("Response/S 1", -50)]:
    ep = execute("epochs", dict(lead="Cz", event=name))
    assert ep["n"] == 1 and ep["total"] == counts[name][0]
    assert np.isclose(ep["wave"][ep["times"].index(.1)], expected)
try:
    execute("epochs", dict(lead="Cz", event="S 1"))
except ValueError:
    pass
else:
    raise AssertionError("A partial condition must never select multiple sources")
raw = execute.__globals__["current"]
assert raw.first_samp == 240 * fs
i = list(raw.annotations.description).index("Response/S 1")
assert round(raw.annotations.onset[i] * fs) == 243 * fs
assert np.isclose(raw.annotations.duration[i], .015)
raw.annotations.append(243.05, .1, "BAD movement")
assert next(c for c in engine["trial_counts"](raw) if c["label"] == "Response/S 1")["kept"] == 0
print("ERP condition identity, trial counts and original samples passed")
