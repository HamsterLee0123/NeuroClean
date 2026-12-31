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

# Without a profile, AUX scaling still depends on the unit and STIM stays digital.
p = dict(names=["Cz", "AUX1", "TEMP", "STI 014"], fs=fs, events=[],
         types=["EEG", "AUX", "AUX", "STIM"], units=["μV", "μV", "°C", "编码"])
values = np.tile([[10.], [20.], [37.], [0.]], (1, 400))
values[3, 100:110] = 32
execute("copy", p, values)
with TemporaryDirectory() as tmp:
    path = Path(tmp) / "mixed_raw.fif"
    execute.__globals__["source"].save(path)
    raw = mne.io.read_raw_fif(path)
    assert raw.get_channel_types() == ["eeg", "misc", "misc", "stim"]
    np.testing.assert_allclose(raw.get_data()[:2], values[:2] * 1e-6)
    np.testing.assert_array_equal(raw.get_data()[2:], values[2:])
    np.testing.assert_array_equal(mne.find_events(raw), [[100, 0, 32]])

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

# No mutation before validation, including when a user confirms an uncertain pair.
with TemporaryDirectory() as tmp:
    root = Path(tmp)
    paths = {ext: root / ("input." + ext) for ext in ("vhdr", "vmrk", "eeg")}
    names = {ext: "renamed." + ext for ext in paths}
    header = """Brain Vision Data Exchange Header File Version 1.0
[Common Infos]
DataFile=old.eeg
MarkerFile=old.vmrk
DataFormat=BINARY
DataOrientation=MULTIPLEXED
NumberOfChannels=1
SamplingInterval=5000
DataPoints=500
[Binary Infos]
BinaryFormat=INT_16
[Channel Infos]
Ch1=Cz,,1,µV
"""
    marker = """Brain Vision Data Exchange Marker File, Version 1.0
[Common Infos]
DataFile=old.eeg
[Marker Infos]
Mk1=Stimulus,S 1,500,1,0
"""
    def reject(h=header, m=marker, size=1000, selected=names, confirmed=True):
        paths["vhdr"].write_text(h)
        paths["vmrk"].write_text(m)
        paths["eeg"].write_bytes(bytes(size))
        try:
            engine["read_triplet"](root, selected, confirmed)
        except ValueError:
            assert paths["vhdr"].read_text() == h and paths["vmrk"].read_text() == m
        else:
            raise AssertionError("Inconsistent triplet was accepted")

    reject(m=marker.replace("old.eeg", "B.eeg"))
    reject(m=marker.replace("old.eeg", "B/old.eeg"))
    reject(m=marker.replace("old.eeg", "old.eeg\nDataFile=other.eeg"))
    reject(selected=dict(names, vmrk="B.vmrk"))
    reject(size=999)
    reject(size=998)
    reject(m=marker.replace("500,1", "501,0"))
    reject(m=marker.replace("500,1", "500,2"))
    reject(m=marker.replace("DataFile=old.eeg", ""), confirmed=False)
    assert engine["read_triplet"](root, names, True).n_times == 500
    paths["vhdr"].write_text(header)
    paths["vmrk"].write_text(marker)
    assert engine["read_triplet"](root, names).n_times == 500
print("BrainVision consistency checks passed")

# Pure tones must peak on their own row, including the first and last time bins.
for frequency in (4, 6, 8, 10, 12, 20, 30):
    tone = np.sin(2 * np.pi * frequency * np.arange(10 * fs) / fs)
    p = dict(names=["Cz"], types=["EEG"], fs=fs, events=[])
    execute("copy", p, [tone])
    tf = execute("epochs", dict(event="", lead="Cz"))
    assert tf["n"] == 10 and tf["morlet"]["kept"] == 6
    assert np.all(np.array(tf["freqs"])[np.argmax(tf["power"], axis=0)] == frequency)
    if frequency == 6:
        print("6 Hz input, mean power at 4 and 6 Hz", np.mean(tf["power"], axis=1)[:2])

# No fabricated context for short records or BAD annotations in the added margin.
p["events"] = [dict(label="stim", onset=.5), dict(label="stim", onset=4.)]
execute("copy", p, [tone])
cfg = dict(event="stim", lead="Cz")
data = execute("epochs", cfg)
assert data["n"] == 2 and data["morlet"]["kept"] == 1
execute.__globals__["current"].annotations.append(3., .1, "BAD contact")
limited = execute("epochs", cfg)
assert limited["n"] == 2 and limited["wave"] == data["wave"]
assert limited["morlet"]["kept"] == 0 and not limited["power"] and not limited["freqs"]
print("Morlet frequency and real-context regression passed")

# ICA evidence and previews refer to the current output, without applying any exclusions.
t = np.arange(12 * fs) / fs
tones = np.array([np.sin(2*np.pi*f*t) for f in (3, 10, 12, 20)]) * 20
p = dict(names=["Fp1", "Fz", "Cz", "Oz", "VEOG", "ECG"], fs=fs, events=[],
         types=["EEG"] * 4 + ["EOG", "ECG"])
execute("copy", p, np.vstack([tones, tones[0], tones[2]]))
cfg = dict(lead="Cz", start=0, count=4, bads="", montage="standard_1020",
           average=False, lo=None, hi=None)
execute("process", cfg)
before = execute.__globals__["current"]
result = execute("fit", cfg)
json.dumps(result, allow_nan=False)
evidence = result["evidence"]
assert all(evidence["xy"]) and evidence["refs"] == {"eog": "VEOG", "ecg": "ECG"}
ids = []
for kind, hz in (("eog", 3), ("ecg", 12)):
    scores = np.abs(evidence["scores"][kind])
    k = int(scores.argmax())
    assert scores[k] > .99
    assert np.argmax(evidence["psd"][k]) * evidence["df"] == hz
    ids.append(k)
assert execute.__globals__["decomposition"].exclude == []
preview = execute("preview", dict(cfg, start=5))
delta = np.array(preview["weights"])[ids] @ np.array(preview["ics"])[ids]
assert execute.__globals__["current"] is before
out = execute("exclude", dict(cfg, start=5, exclude=ids))
np.testing.assert_allclose(np.subtract(preview["after"], out["after"]), delta, atol=1e-10)
np.testing.assert_array_equal(before.get_data()[4:], execute.__globals__["current"].get_data()[4:])
assert "ics" not in out

execute("copy", p, np.vstack([tones, tones[0], np.zeros_like(t)]))
cfg.update(montage="", bads="Oz")
execute.__globals__["source"].annotations.append(2., 1., "BAD contact")
execute("process", cfg)
result = execute("fit", cfg)
assert result["evidence"]["xy"] == [None] * 3
assert "ecg" not in result["evidence"]["scores"]
assert not any(execute("preview", dict(cfg, lead="Oz"))["weights"])
x = execute.__globals__["current"].get_data(reject_by_annotation="omit")[:3]
execute("exclude", dict(cfg, exclude=[0]))
y = execute.__globals__["current"].get_data(reject_by_annotation="omit")[:3]
np.testing.assert_allclose(1 - y.var(axis=1).sum()/x.var(axis=1).sum(), result["evidence"]["variance"][0])
print("ICA evidence, reference availability and removal preview passed")

# Respiration sensors can be voltage leads or unscaled transducer samples.
resp = dict(names=["Cz", "Resp belt", "Flow"], fs=fs, events=[],
            types=["EEG", "RESP", "RESP"], units=["μV", "μV", "L/s"])
resp["profile"] = [dict(name=n, type=t, bad=False) for n,t in zip(resp["names"],resp["types"])]
execute("copy", resp, np.tile([[10.], [30.], [37.]], (1,400)))
with TemporaryDirectory() as tmp:
    path = Path(tmp) / "resp_raw.fif"
    execute.__globals__["source"].save(path)
    raw = mne.io.read_raw_fif(path)
    assert raw.get_channel_types() == ["eeg", "resp", "resp"]
    np.testing.assert_allclose(raw.get_data()[:,0], [10e-6,30e-6,37])
    assert raw.info["chs"][2]["unit"] == engine["FIFF"].FIFF_UNIT_NONE
print("RESP channel and unit checks passed")
