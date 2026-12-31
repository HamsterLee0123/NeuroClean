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
from mne.io.constants import FIFF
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
        elif re.match(r"^(?:RESP(?:IRATION|IRATORY)?|BREATH(?:ING)?)(?![A-Z])|^呼吸", label):
            types[name] = "resp"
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
    # Reapplying an unchanged type would reset a non-voltage RESP unit to volts.
    changes = {}
    for r, current_type in zip(profile, raw.get_channel_types()):
        target = "misc" if r["type"] == "AUX" else r["type"].lower()
        if target != current_type:
            changes[r["name"]] = target
    if changes:
        raw.set_channel_types(changes)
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
    picks = mne.pick_types(current.info, eeg=True, meg=False)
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
    return model, train


def projection_uv(model):
    # Undo MNE's EEG pre-whitening. Each column maps one activation to µV.
    return model.get_components() * model.pre_whitener_ * 1e6


def ica_evidence(raw, model):
    from scipy.signal import butter, sosfiltfilt, welch

    fs = raw.info["sfreq"]
    mixing = projection_uv(model)
    sources = model.get_sources(raw).get_data(reject_by_annotation="NaN")
    valid = np.isfinite(sources[0])
    edges = np.flatnonzero(np.diff(np.r_[False, valid, False]))
    spans = edges.reshape(-1, 2)
    # Never join samples across BAD intervals for spectral or filter estimates.
    n = min(round(fs), max(b - a for a, b in spans))
    power = np.zeros((len(sources), n // 2 + 1))
    windows = 0
    for a, b in spans:
        if b - a >= n:
            count = 1 + (b - a - n) // (n - n // 2)
            power += count * welch(sources[:, a:b], fs, nperseg=n, window="hann")[1]
            windows += count

    refs, scores = {}, {}
    for kind, lo, hi in (("eog", 1, 10), ("ecg", 8, 16)):
        picks = mne.pick_types(raw.info, meg=False, **{kind: True})
        hi = min(hi, .45 * fs)
        if not picks.size or hi <= lo:
            continue
        ref = raw.get_data(picks[:1])[0]
        if ref[valid].std() < 1e-9:
            continue
        sos = butter(2, [lo, hi], fs=fs, btype="bandpass", output="sos")
        chunks = [sosfiltfilt(sos, np.vstack([ref[a:b], sources[:, a:b]]))
                  for a, b in spans if b - a >= max(16, round(fs))]
        if chunks:
            with np.errstate(invalid="ignore"):
                r = np.corrcoef(np.concatenate(chunks, axis=1))[0, 1:]
            scores[kind] = [float(v) if np.isfinite(v) else None for v in r]
            refs[kind] = raw.ch_names[picks[0]]

    x = raw.get_data(model.ch_names, reject_by_annotation="omit")
    x *= 1e6
    x -= x.mean(axis=1, keepdims=True)
    s = sources if valid.all() else sources[:, valid]
    s -= s.mean(axis=1, keepdims=True)
    # Variance lost on removing a single projection. Avoid reconstructing N raw copies.
    cross = (mixing * (x @ s.T)).sum(axis=0)
    variance = (2 * cross - (mixing**2).sum(axis=0) * np.einsum("ij,ij->i", s, s)) / np.vdot(x, x)

    xy = []
    for ch in model.info["chs"]:
        u, v, z = ch["loc"][:3]
        if not np.isfinite([u, v, z]).all() or not np.linalg.norm([u, v, z]):
            xy.append(None)
            continue
        angle = np.arctan2(v, u)
        radius = 42 * np.arctan2(np.hypot(u, v), z) / (np.pi / 2)
        xy.append([50 + radius * np.cos(angle), 50 - radius * np.sin(angle)])
    return dict(names=model.ch_names, xy=xy, mixing=mixing.tolist(), refs=refs, scores=scores,
                variance=variance.tolist(), psd=(10 * np.log10(np.maximum(power / windows, 1e-8))).tolist(),
                df=fs / n)


def iclabel(train, model):
    print("ICLabel 适用于全脑平均参考、1–100 Hz、扩展 Infomax 和可靠电极坐标。"
          "本次使用 FastICA，分类仅供参考，分数不是删除概率。")
    print(f"本次拟合频带 {train.info['highpass']:g}–{train.info['lowpass']:g} Hz，请另行核对参考。")
    try:
        from mne_icalabel.iclabel import iclabel_label_components
        probabilities = iclabel_label_components(train, model, inplace=False, backend="onnx")
    except ImportError:
        print("ICLabel 未运行。可选安装 python -m pip install mne-icalabel onnxruntime")
        return
    except (ValueError, RuntimeError, np.linalg.LinAlgError) as exc:
        print("ICLabel 不可用，请检查坐标和数据。", exc)
        return
    classes = ["Brain", "Muscle", "Eye", "Heart", "Line noise", "Channel noise", "Other"]
    for i, row in enumerate(probabilities):
        print(f"IC {i} · ICLabel", " · ".join(f"{k} {v:.1%}" for k, v in zip(classes, row))
              if np.isfinite(row).all() else "无法分类")


def review_ica(model, train):
    import matplotlib.pyplot as plt

    evidence = ica_evidence(current, model)
    print("单成分解释方差可为负、不可相加。EOG / ECG 高相关不能证明整个成分应删除。")
    print("参考通道（未列出表示不可用）", evidence["refs"])
    if None in evidence["xy"]:
        print("电极坐标不完整，跳过 ICLabel。头皮图只显示已定位电极。")
    else:
        iclabel(train, model)
    for i, value in enumerate(evidence["variance"]):
        print(f"IC {i} · 解释方差 {value:.2%}", {k: r[i] for k, r in evidence["scores"].items()})
    print("头皮投影正红负蓝，逐成分归一化。r 为带通相关，EOG 1–10 Hz、ECG 8–16 Hz，上限为采样率的 45%。")
    mixing = np.array(evidence["mixing"])
    for start in range(0, model.n_components_, 6):
        count = min(6, model.n_components_ - start)
        fig, axes = plt.subplots(count, 2, squeeze=False, figsize=(8, 2 * count), layout="constrained")
        for i, (head, spectrum) in enumerate(axes, start):
            weights = mixing[:, i]
            scale = abs(weights).max()
            if any(evidence["xy"]):
                head.add_patch(plt.Circle((50, 50), 45, fill=False))
            else:
                head.text(50, 50, "No coordinates", ha="center")
            head.set(xlim=(-10, 110), ylim=(110, -10), aspect="equal", title=f"IC {i} · front ↑")
            head.axis("off")
            for pos, w in zip(evidence["xy"], weights):
                if pos:
                    head.scatter(*pos, c=[w], cmap="RdBu_r", vmin=-scale, vmax=scale)
            db = evidence["psd"][i]
            spectrum.plot(np.arange(len(db)) * evidence["df"], db)
            spectrum.set(xlabel="Hz", ylabel="PSD (dB/Hz)",
                         title=f"IC {i} · variance {evidence['variance'][i]:.1%} · max |weight| {model.ch_names[abs(weights).argmax()]}")
    plt.show(block=False)
    print("在成分窗口中点击要排除的成分，关闭窗口后预览差值。")
    model.plot_sources(current, block=True)
    ids = sorted(model.exclude)
    if not ids or len(ids) >= model.n_components_:
        print("未选或全部选中，保留全部成分。")
        return
    candidate = model.apply(current.copy(), exclude=ids)
    diff = current.get_data(model.ch_names) - candidate.get_data(model.ch_names)
    mne.io.RawArray(diff, model.info.copy(), first_samp=current.first_samp).plot(
        title="Removal preview · EEG before − after", block=True, remove_dc=False)
    if input(f"确认移除 IC {ids}？输入 YES 确认，直接回车保留。") == "YES":
        return candidate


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
    # Independent time-frequency epochs. MNE truncates the Gaussian at ±5 sigma.
    cycles = 6
    freqs = np.arange(4., min(31., fs / 2), 2.)
    pad = int(np.ceil(5 * cycles * fs / (2 * np.pi * 4)))
    left = round(ep.times[0] * fs) - pad
    right = left + len(ep.times) - 1 + 2 * pad
    onsets = ep.events[:, 0]
    valid = (onsets + left >= raw.first_samp) & (onsets + right <= raw.last_samp)
    n_tf, power = 0, []
    if len(freqs) and valid.any():
        extended = mne.Epochs(raw, ep.events[valid], tmin=left/fs, tmax=right/fs,
                              baseline=None, preload=True, reject_by_annotation=True)
        n_tf = len(extended)
        if n_tf:
            tf = tfr_array_morlet(extended.get_data(copy=False) * 1e6, fs, freqs,
                                   n_cycles=cycles, output="avg_power", n_jobs=1, zero_mean=True)
            power = tf[0, :, pad:pad + len(ep.times)].tolist()
    morlet = dict(kept=n_tf, eligible=len(ep), cycles=cycles, padding_s=pad/fs,
                  padding_samples=pad, baseline=None, zero_mean=True,
                  frequencies_hz=freqs.tolist())
    return dict(n=len(ep), total=total, event=label, lead=lead, morlet=morlet,
                times=ep.times.tolist(), wave=(ep.average().data[0] * 1e6).tolist(),
                power=power, freqs=freqs.tolist() if n_tf else [])


def bv_fields(path):
    data = path.read_bytes()
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("cp1252")
    fields = {}
    for line in text.splitlines():
        if line.strip().lower() == "[comment]":
            break
        key, sep, value = line.partition("=")
        key = key.strip().lower()
        if sep and re.fullmatch(r"datafile|markerfile|binaryformat|numberofchannels|datapoints|mk\d+", key):
            if key in fields:
                raise ValueError(f"BrainVision 字段重复，请核对 {key}")
            fields[key] = value.strip()
    return fields


def bv_ref(name):
    return re.sub(r"^(\./)+", "", name.replace("\\", "/")).lower()


def check_triplet(header, markers, eeg, names, confirmed=False):
    data = bv_ref(header.get("datafile", ""))
    marker = bv_ref(header.get("markerfile", ""))
    target = bv_ref(markers.get("datafile", ""))
    if not data.endswith(".eeg") or not marker.endswith(".vmrk"):
        raise ValueError("请核对 DataFile 和 MarkerFile。")
    if target and data != target:
        raise ValueError("标记和头文件引用了不同的 EEG 文件，请核对路径。")
    exact = (names["eeg"].lower() == data.split("/")[-1] and
             names["vmrk"].lower() == marker.split("/")[-1])
    if not exact and len({Path(name).stem.lower() for name in names.values()}) != 1:
        raise ValueError("所选文件与原引用不符，也不是同名三件套。")
    width = {"INT_16": 2, "UINT_16": 2, "INT_32": 4, "IEEE_FLOAT_32": 4}
    stride = width.get(header.get("binaryformat"), 0) * int(header.get("numberofchannels", 0))
    size = eeg.stat().st_size
    if stride <= 0 or not size or size % stride:
        raise ValueError("EEG 文件长度与通道数或采样格式不符。")
    total = size // stride
    if int(header.get("datapoints", total)) != total:
        raise ValueError("DataPoints 与 EEG 记录长度不符。")
    for key, value in markers.items():
        if not key.startswith("mk"):
            continue
        parts = value.split(",")
        if len(parts) < 4 or not parts[2].isdigit() or not (parts[3] or "0").isdigit():
            raise ValueError(f"{key} 标记位置或时长无效。")
        start, length = int(parts[2]) - 1, int(parts[3] or 0)
        if not 0 <= start < total or start + length > total:
            raise ValueError(f"{key} 标记超出 EEG 记录范围（共 {total} 个采样点）。")
        if parts[0] == "New Segment" and start:
            raise ValueError("发现多个 BrainVision 片段，请分别导入。")
    if not target or (not exact and marker[:-5] != data[:-4]):
        if confirmed is None:  # interactive desktop script only
            print("无法自动核实配套关系，请核对受试者、采集编号和文件", names, data, marker)
            confirmed = input("确认属于同一次采集请输入 YES，其他输入取消。") == "YES"
        if confirmed is not True:
            raise ValueError("配套关系证据不足，请先确认文件属于同一次采集。")


def read_triplet(folder, names=None, confirmed=False):
    # Only called on private staging copies. Validate before changing either reference.
    paths = {ext: folder / ("input." + ext) for ext in ("vhdr", "vmrk", "eeg")}
    if names is None:
        names = {ext: path.name for ext, path in paths.items()}
    check_triplet(bv_fields(paths["vhdr"]), bv_fields(paths["vmrk"]), paths["eeg"], names, confirmed)
    for ext in ("vhdr", "vmrk"):
        path = paths[ext]
        text = path.read_bytes()
        for key, suffix in [(b"DataFile", b"eeg"), (b"MarkerFile", b"vmrk")]:
            text = re.sub(rb"(?im)^[ \t]*" + key + rb"[ \t]*=[^\r\n]*",
                          key + b"=input." + suffix, text, count=1)
        path.write_bytes(text)
    return detect_aux(mne.io.read_raw_brainvision(paths["vhdr"], preload=True))


def open_recording(path):
    if path.suffix.lower() == ".fif":
        return detect_aux(mne.io.read_raw_fif(path, preload=True))
    if path.suffix.lower() != ".vhdr":
        raise ValueError("请选择 BrainVision .vhdr 或连续记录 .fif")
    header = bv_fields(path)
    files = {"vhdr": path}
    for ext, key in [("eeg", "datafile"), ("vmrk", "markerfile")]:
        ref = header.get(key, "").replace("\\", "/")
        files[ext] = path.parent / ref
    if all(f.is_file() for f in files.values()):
        names = {ext: f.name for ext, f in files.items()}
        check_triplet(header, bv_fields(files["vmrk"]), files["eeg"], names, None)
        return detect_aux(mne.io.read_raw_brainvision(path, preload=True))

    import shutil
    from tempfile import TemporaryDirectory

    files = {"vhdr": path, "vmrk": path.with_suffix(".vmrk"), "eeg": path.with_suffix(".eeg")}
    with TemporaryDirectory() as directory:
        for ext, f in files.items():
            shutil.copyfile(f, Path(directory) / ("input." + ext))
        return read_triplet(Path(directory), {ext: f.name for ext, f in files.items()}, None)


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
        model, train = fit_ica(p["count"])
        candidate = review_ica(model, train)
        if candidate is not None:
            current = candidate
            steps.append(f"ICA {model.n_components_} 成分 · 移除 IC {sorted(model.exclude)}")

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
        report["morlet"] = data["morlet"]
        report["epochs"] = dict(kept=data["n"], total=data["total"])
    (folder / "processing.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    if p["analysis"]:
        with (folder / "MNE-Morlet.csv").open("w", newline="", encoding="utf-8") as f:
            writer = csv.writer(f)
            writer.writerow(["time_s", "ERP_uV" if p["event"] else "mean_uV",
                             *[f"{v:g}Hz_uV2" for v in data["freqs"]]])
            writer.writerows(zip(data["times"], data["wave"], *data["power"]))
        print(p["lead"], "有效分段", data["n"], "/", data["total"],
              "Morlet 有效段", data["morlet"]["kept"], "/", data["n"])
        if not data["power"]:
            print("没有可用的时频分析段，请检查采样率、边界和 BAD 标注。CSV 只保存平均波形。")


if __name__ == "__main__" and CONFIG is not None:
    main(CONFIG)


# Browser adapter
decomposition = None
history = []


def brainvision(p):
    return read_triplet(Path("/tmp"), p["fileNames"], p.get("pairingConfirmed", False))


def from_workspace(p, channels):
    types = ["misc" if t == "AUX" else t.lower() for t in p["types"]]
    data = np.empty((len(types), len(channels[0])))
    info = mne.create_info(p["names"], p["fs"], types)
    units = p.get("units")
    for i, row in enumerate(channels):
        data[i] = row
        voltage = units[i] == "μV" if units else types[i] not in ("misc", "stim", "resp")
        if voltage:
            data[i] *= 1e-6
        elif types[i] == "resp":
            info["chs"][i]["unit"] = FIFF.FIFF_UNIT_NONE
    fs = p["fs"]
    # Other formats may use absolute timestamps rather than file offsets.
    first = round(p.get("origin", 0) * fs) if p.get("format") == "BrainVision" else 0
    raw = mne.io.RawArray(data, info, first_samp=first)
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
        result["weights"] = [0.] * decomposition.n_components_
        if lead in decomposition.ch_names:
            i = decomposition.ch_names.index(lead)
            result["weights"] = projection_uv(decomposition)[i].tolist()
    return result


def execute(action, p, channels=None):
    global source, current, decomposition, history
    if action in ("copy", "import"):
        raw = brainvision(p) if action == "import" else from_workspace(p, channels)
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
        model = fit_ica(p["count"])[0]
        evidence = ica_evidence(current, model)
        decomposition = model
        return dict(preview(p), evidence=evidence)
    if action == "exclude":
        if not 0 < len(set(p["exclude"])) < decomposition.n_components_:
            raise ValueError("请选择要移除的成分，并至少保留一个成分。")
        current = decomposition.apply(current.copy(), exclude=p["exclude"])
        history.append(f"ICA {decomposition.n_components_} 成分 · 移除 IC {p['exclude']}")
        decomposition = None
    if action == "epochs":
        return epochs(p)
    if action == "save":
        current.save("/tmp/neuroclean_raw.fif", overwrite=True)
        return {}
    return preview(p)
