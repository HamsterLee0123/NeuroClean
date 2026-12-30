"""NeuroClean | Local MNE-Python
python -m pip install "mne>=1.8,<2" "scikit-learn>=1.4,<2"
python neuroclean_mne.py recording.vhdr
"""
import argparse
import csv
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
source = current = None

# Form settings are data only. No EEG samples or paths are embedded.
CONFIG = None


def detect_aux(raw):
    # Unconfigured desktop imports: MNE labels many BrainVision jacks as EEG.
    standard = {n.upper() for n in mne.channels.make_standard_montage("standard_1005").ch_names}
    types = {}
    for name in eeg_names(raw):
        label = re.sub(r"^EEG[ _:–-]*", "", name.upper().strip())
        site = re.sub(r"[-_ ](?:REF|AVG|LE|[AM][12])$", "", label)
        if re.search("EOG|^EYE", label):
            types[name] = "eog"
        elif re.search("ECG|EKG", label):
            types[name] = "ecg"
        elif "EMG" in label:
            types[name] = "emg"
        elif re.match(r"^(STI[M]?|TRIG(?:GER)?|STATUS|MARKER|EVENT)(?:$|[ _0-9-])", label):
            types[name] = "stim"
        elif site not in standard or site in {"A1", "A2", "M1", "M2"}:
            types[name] = "misc"
    if types:
        raw.set_channel_types(types)
    return raw


def apply_profile(raw, profile):
    if not profile:
        return
    if [r["name"] for r in profile] != raw.ch_names:
        raise ValueError("通道名称或顺序与配置不一致，请重新确认。")
    raw.set_channel_types({r["name"]: "misc" if r["type"] == "AUX" else r["type"].lower()
                           for r in profile})
    raw.info["bads"] = list(dict.fromkeys(raw.info["bads"] + [r["name"] for r in profile if r["bad"]]))


def eeg_names(raw):
    return [raw.ch_names[i] for i in mne.pick_types(raw.info, eeg=True, exclude=[])]


def preprocess(p):
    raw = source.copy()
    names = eeg_names(raw)
    bads = [s.strip() for s in re.split("[,，]", p["bads"]) if s.strip()]
    if not set(bads).issubset(names) or len(set(bads)) >= len(names):
        raise ValueError("请用逗号分隔 EEG 名称，至少保留一个好导联。")
    raw.info["bads"] = list(dict.fromkeys(raw.info["bads"] + bads))
    if not mne.pick_types(raw.info, eeg=True).size:
        raise ValueError("至少保留一个好导联。")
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
        eligible = {r["name"] for r in p["profile"] if r["ref"]} if p.get("profile") else set(names)
        refs = [n for n in names if n in eligible and n not in raw.info["bads"]]
        if len(refs) < 2:
            raise ValueError("平均参考至少需要勾选两路未标坏的 EEG。")
        raw.set_eeg_reference(ref_channels=refs)
        steps.append("平均参考 · " + ", ".join(refs))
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


def trial_groups(raw):
    # Auto-generated BrainVision codes may alias distinct descriptions.
    events, codes = mne.events_from_annotations(raw, event_id=None, regexp=None)
    names = {code: str(name) for name, code in codes.items()
             if name and not re.match(r"^(bad|edge|new segment(?:/|$))", name, re.I)}
    groups = {name: [] for name in names.values()}
    for sample, _, code in events:
        if code in names:
            groups[names[code]].append(int(sample))
    return groups


def event_epochs(raw, samples, lead, preload):
    times = np.unique(samples)
    events = np.column_stack((times, np.zeros_like(times), np.ones_like(times)))
    return mne.Epochs(raw, events, picks=[lead], tmin=-.2, tmax=.8,
                      baseline=(None, 0), preload=preload)


def trial_counts(raw):
    groups = trial_groups(raw)
    if not groups:
        return []
    # Check boundary and BAD rejections once per onset, including simultaneous conditions.
    lead = raw.ch_names[mne.pick_types(raw.info, eeg=True)[0]]
    probe = event_epochs(raw, [s for g in groups.values() for s in g], lead, False)
    probe.drop_bad()
    kept = set(probe.events[:, 0])
    return [dict(label=name, total=len(samples), kept=len(set(samples) & kept),
                 duplicates=len(samples) - len(set(samples))) for name, samples in groups.items()]


def epochs(p):
    lead, label = p["lead"], p["event"]
    if lead in current.info["bads"]:
        raise ValueError("请选择未标为坏道的 EEG。")
    raw = current.copy().pick([lead])
    fs = raw.info["sfreq"]
    if label:
        groups = trial_groups(raw)
        if label not in groups:
            raise ValueError(f"未找到完整事件名，可选 {list(groups)}")
        ep = event_epochs(raw, groups[label], lead, True)
        total = len(groups[label])
    else:
        ep = mne.make_fixed_length_epochs(raw, duration=1., preload=True)
        total = len(ep.drop_log)
    if not len(ep):
        raise ValueError("没有完整可用的分段，请检查标记与记录边界，或选用等长分段。")
    freqs = np.arange(4., min(31., fs / 2), 2.)
    if not len(freqs):
        raise ValueError("采样率过低，无法计算 4 Hz 以上的 Morlet 功率。")
    power = tfr_array_morlet(ep.get_data(copy=False) * 1e6, fs, freqs, n_cycles=freqs * .2,
                             output="avg_power", n_jobs=1, zero_mean=True)[0]
    return dict(n=len(ep), total=total, event=label, lead=lead,
                times=ep.times.tolist(), wave=(ep.average().data[0] * 1e6).tolist(),
                power=power.tolist(), freqs=freqs.tolist())


def read_triplet(folder):
    targets = []
    for ext in ("vhdr", "vmrk"):
        data = (folder / ("input." + ext)).read_bytes()
        target = re.search(rb"(?im)^[ \t]*DataFile[ \t]*=([^\r\n]+)", data)
        if target:
            targets.append(re.split(rb"[\\/]", target[1].strip())[-1].lower())
    if len(set(targets)) > 1:
        raise ValueError("标记和头文件引用了不同的 EEG 文件。")
    for ext in ("vhdr", "vmrk"):
        path = folder / ("input." + ext)
        text = path.read_bytes()
        for key, suffix in [(b"DataFile", b"eeg"), (b"MarkerFile", b"vmrk")]:
            text = re.sub(rb"(?im)^[ \t]*" + key + rb"[ \t]*=[^\r\n]*",
                          key + b"=input." + suffix, text)
        path.write_bytes(text)
    raw = mne.io.read_raw_brainvision(folder / "input.vhdr", preload=True)
    return detect_aux(raw)


def open_recording(path):
    if path.suffix.lower() == ".fif":
        return detect_aux(mne.io.read_raw_fif(path, preload=True))
    if path.suffix.lower() != ".vhdr":
        raise ValueError("请选择 BrainVision .vhdr 或连续记录 .fif")
    try:
        return detect_aux(mne.io.read_raw_brainvision(path, preload=True))
    except FileNotFoundError:
        # Same-stem fallback for a renamed triplet. No edits to the originals.
        import shutil
        from tempfile import TemporaryDirectory

        files = [path, path.with_suffix(".vmrk"), path.with_suffix(".eeg")]
        if not all(f.is_file() for f in files):
            raise
        print("未找到头文件指向的配套文件，将在临时目录读取同名三件套。")
        with TemporaryDirectory() as directory:
            for f in files:
                shutil.copyfile(f, Path(directory) / ("input" + f.suffix.lower()))
            return read_triplet(Path(directory))


def main(config):
    global source, current
    parser = argparse.ArgumentParser(description="NeuroClean · 本机 MNE 预处理")
    parser.add_argument("input", nargs="?", type=Path, help="BrainVision .vhdr 或连续记录 .fif")
    path = parser.parse_args().input
    if not path:
        from tkinter import Tk, filedialog
        root = Tk()
        root.withdraw()
        picked = filedialog.askopenfilename(filetypes=[("EEG", "*.vhdr *.fif")])
        root.destroy()
        if not picked:
            return
        path = Path(picked)
    source = open_recording(path)
    p = config.copy()
    apply_profile(source, p.get("profile"))
    if not p.get("profile"):
        excluded = [n for n, t in zip(source.ch_names, source.get_channel_types()) if t != "eeg"]
        if excluded:
            print("未使用模板。以下通道未参与 EEG 处理，请核对接线", excluded)
    if not eeg_names(source):
        raise ValueError("未找到 EEG 导联，请在网页确认通道类型并导出含配置的脚本。")
    current, steps = preprocess(p)
    if p["ica"]:
        model = fit_ica(p["count"])
        print("在成分窗口中点击要排除的成分，关闭窗口后在终端确认。")
        model.plot_sources(current, block=True)
        ids = sorted(model.exclude)
        if ids and len(ids) < model.n_components_:
            if input(f"确认移除 IC {ids}？输入 YES 确认，直接回车保留。") == "YES":
                model.apply(current)
                steps.append(f"ICA {model.n_components_} 成分 · 移除 IC {ids}")
        else:
            print("未选或全部选中，保留全部成分。")

    if p["analysis"]:
        if not p["lead"]:
            p["lead"] = current.ch_names[mne.pick_types(current.info, eeg=True)[0]]
        if p["lead"] not in eeg_names(current):
            raise ValueError(f"未找到 EEG 导联，可选 {eeg_names(current)}")
        conditions = trial_counts(current)
        for c in conditions:
            print(c["label"], "有效试次", c["kept"], "/", c["total"], "重复标记", c["duplicates"])
        data = epochs(p)

    from tempfile import mkdtemp
    folder = Path(mkdtemp(prefix="NeuroClean-", dir=path.resolve().parent))
    current.save(folder / "neuroclean_raw.fif")
    print("输出目录", folder)
    report = dict(mne=mne.__version__, settings=p, steps=steps, bads=current.info["bads"],
                  channel_types=dict(zip(current.ch_names, current.get_channel_types())))
    if p["analysis"]:
        report["conditions"] = conditions
        report["epochs"] = dict(kept=data["n"], total=data["total"])
    (folder / "processing.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    if p["analysis"]:
        with (folder / "MNE-Morlet.csv").open("w", newline="", encoding="utf-8") as f:
            writer = csv.writer(f)
            writer.writerow(["time_s", "ERP_uV" if p["event"] else "mean_uV",
                             *[f"{v:g}Hz_uV2" for v in data["freqs"]]])
            writer.writerows(zip(data["times"], data["wave"], *data["power"]))
        print(p["lead"], "有效分段", data["n"], "/", data["total"])


if __name__ == "__main__" and CONFIG is not None:
    main(CONFIG)


# Browser adapter
decomposition = None
history = []


def brainvision():
    return read_triplet(Path("/tmp"))


def from_workspace(p, channels):
    types = ["misc" if t == "AUX" else t.lower() for t in p["types"]]
    data = np.empty((len(types), len(channels[0])))
    units = p.get("units")
    for i, row in enumerate(channels):
        data[i] = row
        voltage = units[i] == "μV" if units else types[i] not in ("misc", "stim")
        if voltage:
            data[i] *= 1e-6
    fs = p["fs"]
    # Other formats may use absolute timestamps rather than file offsets.
    first = round(p.get("origin", 0) * fs) if p.get("format") == "BrainVision" else 0
    raw = mne.io.RawArray(data, mne.create_info(p["names"], fs, types), first_samp=first)
    events = p["events"]
    labels = []
    for e in events:
        kind, text = e.get("source"), e["label"]
        # EDF/BDF annotations already contain complete condition names.
        if kind and (e.get("trigger") or not p.get("format", "").startswith(("EDF", "BDF"))):
            text = f"{kind}/{text}"
        labels.append(text)
    raw.set_annotations(mne.Annotations([e["onset"] for e in events],
                                        [e.get("duration") or 0 for e in events], labels))
    return raw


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


def execute(action, p, channels=None):
    global source, current, decomposition, history
    if action in ("copy", "import"):
        raw = brainvision() if action == "import" else from_workspace(p, channels)
        apply_profile(raw, p.get("profile"))
        names = eeg_names(raw)
        if not mne.pick_types(raw.info, eeg=True).size:
            raise ValueError("没有可用的 EEG 导联。")
        conditions = trial_counts(raw)
        default = next((c["label"] for c in conditions if c["kept"]), "")
        source = current = raw
        decomposition, history = None, []
        return dict(names=names, profile=p.get("profile"), fs=raw.info["sfreq"], duration=raw.n_times/raw.info["sfreq"],
                    events=[c["label"] for c in conditions], conditions=conditions, default=default,
                    annotations=len(raw.annotations), channels=len(raw.ch_names))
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
