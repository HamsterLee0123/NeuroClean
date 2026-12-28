"""MNE operations for one browser worker. Inputs are held in memory, in volts."""
import json
import re
import warnings
from pathlib import Path

import mne
import numpy as np
from mne.preprocessing import ICA
from mne.time_frequency import tfr_array_morlet
from sklearn.exceptions import ConvergenceWarning

mne.set_log_level("ERROR")
source = current = decomposition = None
history = []


def brainvision():
    # Resolve renamed triplets only inside the worker's private file system.
    for ext in ("vhdr", "vmrk"):
        path = Path("/tmp/input." + ext)
        text = path.read_bytes()
        for key, suffix in [(b"DataFile", b"eeg"), (b"MarkerFile", b"vmrk")]:
            text = re.sub(rb"(?im)^[ \t]*" + key + rb"[ \t]*=[^\r\n]*",
                          key + b"=input." + suffix, text)
        path.write_bytes(text)
    raw = mne.io.read_raw_brainvision("/tmp/input.vhdr", preload=True)
    types = {}
    for name in raw.ch_names:
        match = re.search(r"(?i)^(?:EEG[ _-]*)?([HV]?EOG|ECG|EKG|EMG)", name)
        if match:
            kind = match[1].lower()
            types[name] = "eog" if kind.endswith("eog") else "ecg" if kind == "ekg" else kind
    if types:
        raw.set_channel_types(types)
    return raw


def from_workspace(p, channels):
    types = [t.lower() if t in ("EEG", "EOG", "ECG", "EMG") else "misc" for t in p["types"]]
    data = np.empty((len(types), len(channels[0])))
    for i, row in enumerate(channels):
        data[i] = row
    data *= 1e-6
    raw = mne.io.RawArray(data, mne.create_info(p["names"], p["fs"], types))
    events = p["events"]
    raw.set_annotations(mne.Annotations([e["onset"] for e in events],
                                        [e.get("duration") or 0 for e in events],
                                        [e["label"] for e in events]))
    return raw


def eeg_names(raw):
    return [raw.ch_names[i] for i in mne.pick_types(raw.info, eeg=True, exclude=[])]


def preprocess(p):
    raw = source.copy()
    names = eeg_names(raw)
    bads = [s.strip() for s in re.split("[,，]", p["bads"]) if s.strip()]
    if not set(bads).issubset(names) or len(set(bads)) >= len(names):
        raise ValueError("请用逗号分隔 EEG 名称，至少保留一个好导联。")
    raw.info["bads"] = bads
    steps = []
    if p["montage"]:
        raw.set_montage(p["montage"], match_case=False, on_missing="ignore")
        matched = sum(np.isfinite(raw.info["chs"][raw.ch_names.index(n)]["loc"][:3]).all()
                      for n in names)
        if not matched:
            raise ValueError("没有匹配的 EEG 电极，请检查通道名称或保留原布局。")
        steps.append(f"{p['montage']} · 有坐标 {matched}/{len(names)}")
    if bads:
        steps.append("标记坏道 " + ", ".join(bads))
    if p["average"]:
        if len(set(names) - set(bads)) < 2:
            raise ValueError("平均参考至少需要两路有效 EEG。")
        raw.set_eeg_reference("average")
        steps.append("平均参考")
    lo, hi = p["lo"], p["hi"]
    if lo is not None or hi is not None:
        if any(v is not None and not 0 < v < raw.info["sfreq"]/2 for v in [lo, hi]) or (lo and hi and lo >= hi):
            raise ValueError("截止频率应在 0 与采样率的一半之间，高通须低于低通。")
        raw.filter(lo, hi, picks=mne.pick_types(raw.info, eeg=True), method="iir", n_jobs=1)
        steps.append(f"{lo or 'DC'}–{hi or 'Nyquist'} Hz")
    return raw, steps


def fit_ica(count):
    picks = mne.pick_types(current.info, eeg=True)
    if len(picks) < 2:
        raise ValueError("ICA 至少需要两路有效 EEG。")
    train = current.copy().pick(picks)
    if train.info["highpass"] < 1:
        train.filter(1., None, method="iir")
    rank = mne.compute_rank(train, rank=None)["eeg"]
    if rank < 2:
        raise ValueError("有效秩不足，无法分离成分。")
    model = ICA(n_components=min(count, rank), method="fastica", random_state=97, max_iter=500)
    with warnings.catch_warnings():
        warnings.simplefilter("error", ConvergenceWarning)
        try:
            model.fit(train)
        except ConvergenceWarning:
            raise ValueError("FastICA 在 500 次迭代内未收敛。请减少成分数或检查坏道。")
    return model


def preview(p):
    fs = current.info["sfreq"]
    lead = p["lead"]
    a = min(round(p["start"] * fs), current.n_times - 1)
    b = min(a + round(fs * 5), current.n_times)
    def trace(raw):
        return (raw.get_data([lead], start=a, stop=b)[0] * 1e6).tolist()
    result = dict(before=trace(source), after=trace(current), start=a/fs,
                  bad=lead in current.info["bads"], steps=history)
    if decomposition is not None:
        chunk = decomposition.get_sources(current, start=a, stop=b)
        result["ics"] = chunk.get_data().tolist()
    return result


def epochs(p):
    lead, label = p["lead"], p["event"]
    if lead in current.info["bads"]:
        raise ValueError("请选择未标为坏道的 EEG。")
    raw = current.copy().pick([lead])
    fs = raw.info["sfreq"]
    if label:
        events, codes = mne.events_from_annotations(raw)
        ep = mne.Epochs(raw, events, event_id={label: codes[label]}, tmin=-.2, tmax=.8,
                        baseline=(None, 0), preload=True)
    else:
        ep = mne.make_fixed_length_epochs(raw, duration=1., preload=True)
    if not len(ep):
        raise ValueError("没有完整可用的分段，请检查标记与记录边界，或选用等长分段。")
    freqs = np.arange(4., min(31., fs / 2), 2.)
    if not len(freqs):
        raise ValueError("采样率过低，无法计算 4 Hz 以上的 Morlet 功率。")
    power = tfr_array_morlet(ep.get_data(copy=False) * 1e6, fs, freqs, n_cycles=freqs * .2,
                             output="avg_power", n_jobs=1, zero_mean=True)[0]
    return dict(n=len(ep), total=len(ep.drop_log) - sum("IGNORED" in x for x in ep.drop_log),
                times=ep.times.tolist(), wave=(ep.average().data[0] * 1e6).tolist(),
                power=power.tolist(), freqs=freqs.tolist())


def execute(action, p, channels=None):
    global source, current, decomposition, history
    if action in ("copy", "import"):
        raw = brainvision() if action == "import" else from_workspace(p, channels)
        names = eeg_names(raw)
        if not names:
            raise ValueError("没有可用的 EEG 导联。")
        events, codes = mne.events_from_annotations(raw)
        fs = raw.info["sfreq"]
        valid = {code for t, _, code in events
                 if round(.2*fs) <= t - raw.first_samp < raw.n_times - round(.8*fs)}
        default = next((name for name, code in codes.items() if code in valid), "")
        source = current = raw
        decomposition, history = None, []
        return dict(names=names, fs=raw.info["sfreq"], duration=raw.n_times/raw.info["sfreq"],
                    events=list(codes), default=default, annotations=len(raw.annotations), channels=len(raw.ch_names))
    if action == "process":
        current, history = preprocess(p)
        decomposition = None
    if action == "fit":
        decomposition = fit_ica(p["count"])
    if action == "exclude":
        current = decomposition.apply(current.copy(), exclude=p["exclude"])
        history.append(f"ICA {decomposition.n_components_} 成分 · 移除 IC {p['exclude']}")
        decomposition = None
    if action == "epochs":
        return epochs(p)
    if action == "save":
        current.save("/tmp/neuroclean_raw.fif", overwrite=True)
        return {}
    return preview(p)
