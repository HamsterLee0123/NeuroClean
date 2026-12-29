"""Known-reference controls and an independent, synchronous ERP recording pilot.
Run from the repository root. See auto-validation.md for sampling and limitations.
"""

import csv
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from time import perf_counter

import numpy as np
from scipy.signal import butter, sosfiltfilt, welch


def run(x, fs, names, batch=False, study=False):
    args = json.dumps(dict(fs=fs, names=names, batch=batch, study=study))
    p = subprocess.run(
        ["node", "research/evaluate.mjs", args],
        input=x.astype("<f4").tobytes(),
        capture_output=True,
        check=True,
    )
    meta = json.loads(p.stderr)
    out = np.frombuffer(p.stdout, "<f4").reshape(-1, *x.shape)
    outputs = dict(zip(meta["ms"], out, strict=True))
    start = perf_counter()
    bp = sosfiltfilt(butter(4, [0.5, 40], fs=fs, btype="bandpass", output="sos"), x)
    meta["ms"]["BP"] = 1000 * (perf_counter() - start)
    return {"raw": x, "BP": bp, **outputs}, meta


def rms(x):
    return np.sqrt(np.mean(np.square(x.astype(float)), axis=-1))


def power(x, fs):
    f, psd = welch(x, fs, nperseg=min(2 * fs, x.shape[-1]))
    return np.stack(
        [
            psd[..., (f >= a) & (f < b)].sum(-1)
            for a, b in [
                (1, 4),
                (4, 8),
                (8, 13),
                (11, 16),
                (13, 30),
                (30, 45),
                (45, 76),
            ]
        ],
        -1,
    )


def sources(root):
    hashes = json.loads(Path("research/lab.json").read_text())["sha256"]
    parts = []
    for seed, kind in enumerate(("EEG", "EOG", "EMG"), 4821):
        p = root / (kind + "_all_epochs.npy")
        assert hashlib.sha256(p.read_bytes()).hexdigest() == hashes[p.name]
        x = np.unique(np.load(p), axis=0)
        x = x[x.std(1) > 1e-8]
        np.random.default_rng(seed).shuffle(x)
        x = (x - x.mean(1, keepdims=True)) / x.std(1, keepdims=True)
        parts.append(np.split(x, [int(0.8 * len(x)), int(0.9 * len(x))]))
    return tuple(zip(*parts))


def controls(root):
    _, _, test = sources(root)
    ref = (15 * test[0][:32]).astype("f4")
    cases = {"identity": ref}
    for i, kind in enumerate(["EOG", "EMG"]):
        v = test[i + 1][:32]
        for snr in (-5, 0, 5):
            cases[kind + str(snr)] = (ref + v * 15 * 10 ** (-snr / 20)).astype("f4")
    for key, x in cases.items():
        ys, meta = run(x, 256, [str(j) for j in range(len(x))], True)
        # Retrospective comparison at equal mean projection onto the injected signal.
        # Use one scalar per condition, no label-dependent per-epoch selection.
        if key != "identity":
            noise = x.astype(float) - ref

            def projection(y):
                return np.mean(((y - ref) * noise).sum(1) / (noise**2).sum(1))

            gains = {m: 1 - projection(ys[m]) for m in ["BP", "F"]}
            if min(gains.values()) > 0:
                for method, gain in gains.items():
                    ys[method + "-matched"] = (
                        x + (ys[method].astype(float) - x) * min(gains.values()) / gain
                    )
        for method, y in ys.items():
            err = rms(y - ref)
            row = dict(
                case=key,
                method=method,
                n=len(x),
                ms=meta["ms"].get(method, 0 if method == "raw" else None),
                changed=float(np.mean(y != x)),
                modifiedEpochs=int(np.any(y != x, 1).sum()),
                rrmse=np.mean(err / rms(ref)),
                residualRms=err.mean(),
                bandMAE=np.abs(10 * np.log10(power(y, 256) / power(ref, 256)))
                .mean(0)
                .tolist(),
            )
            if key != "identity":
                row["residualProjection"] = projection(y)
                row["deltaSNR"] = np.mean(20 * np.log10(rms(x - ref) / err))
            print(json.dumps(row, allow_nan=False), flush=True)


def order_pursue(raw):
    # Normalize known labels, then order by channel type for the ICA comparator.
    names = {s.strip().upper(): s for s in raw.ch_names}
    refs = ["HEOG R", "HEOG L", "VEOG L"]
    required = refs + ["FP1", "FP2", "PO7", "PO8"]
    if len(names) != 32 or not set(required).issubset(names):
        raise ValueError("Missing or ambiguous PURSUE channel labels")
    raw.rename_channels({names[k]: k for k in required})
    raw.reorder_channels([s for s in raw.ch_names if s not in refs] + refs)


def external(root, study=False, full=False, local=False):
    import mne
    from mne.preprocessing import ICA

    mne.set_log_level("ERROR")
    subjects = ["1005", "1006", "1007"] if study else ["1001", "1002", "1004"]
    if local:
        from local_study import run_local

        subjects = ["1008", "1009", "1010", "1011", "1013"]
    for sid in subjects:
        file = root / (sid + "_eeg.set")
        raw = mne.io.read_raw_eeglab(file, preload=True)
        fs = int(raw.info["sfreq"])
        assert fs == 500 and len(raw.ch_names) == 32
        order_pursue(raw)
        names = raw.ch_names
        with open(root / (sid + "_events.tsv")) as source:
            events = [
                (int(e["sample"]), int(e["value"]))
                for e in csv.DictReader(source, delimiter="\t")
                if e["value"].isdigit() and 1 <= int(e["value"]) <= 180
            ]
        if local:
            assert sorted(c for _, c in events[:10]) == [
                1,
                2,
                3,
                4,
                5,
                6,
                101,
                102,
                103,
                104,
            ]
            events = events[10:]
            assert sorted(c for _, c in events) == sorted(
                (list(range(1, 81)) + list(range(101, 181))) * 2
            )
        if full:
            # PO7/8 only, full recordings. No spatial methods on a two-lead subset.
            roi = ["PO7", "PO8"]
            picks = roi + names[29:] if local else roi
            signal = (raw.get_data(picks=picks) * 1e6).astype("f4")
            if local:
                results, _ = run_local(signal, fs, names=picks)
                ys = {k: v[:2] for k, v in dict(raw=signal, **results).items()}
            else:
                ys, _ = run(signal, fs, roi, batch="erp", study=True)
            records = {}
            # Post-hoc sensitivity check: use a shared low-pass for peak timing.
            low = butter(4, 30, fs=fs, output="sos")
            for key, y in ys.items():
                by_code = {}
                for lo in (1, 41, 101, 141):
                    subset = [
                        i
                        for i, c in events
                        if lo <= c < lo + 40 and 50 <= i < signal.shape[1] - 200
                    ]
                    epochs = np.stack([y[:, i - 50 : i + 200] for i in subset])
                    trace = epochs.astype(float).mean((0, 1))
                    trace -= trace[:50].mean()
                    window = trace[120:151]
                    smooth = sosfiltfilt(low, trace)[120:151]
                    by_code[str(lo)] = dict(
                        n=len(subset),
                        meanUV=float(window.mean()),
                        minMs=140 + 2 * int(window.argmin()),
                        minMs30=140 + 2 * int(smooth.argmin()),
                    )
                records[key] = dict(
                    codeGroups=by_code,
                    contrastUV={
                        f"{a}-{b}": by_code[a]["meanUV"] - by_code[b]["meanUV"]
                        for a, b in [("1", "41"), ("101", "141")]
                    },
                )
            print(
                json.dumps(
                    dict(subject=sid, samples=signal.shape[1], metrics=records),
                    allow_nan=False,
                ),
                flush=True,
            )
            continue
        events = [s for s, _ in events]
        start = events[0] - fs
        x = (1e6 * raw.get_data(start=start, stop=start + fs * 64)).astype("f4")
        assert x.shape == (32, fs * 64)
        trials = [s - start for s in events if start + 50 <= s < start + 64 * fs - 200]

        def erp(z):
            epochs = np.stack(
                [
                    z[[names.index("PO7"), names.index("PO8")], i - 50 : i + 200]
                    for i in trials
                ]
            )
            return (epochs - epochs[:, :, :50].mean(-1, keepdims=True)).mean(0)

        eeg = x[:29]
        # ICA comparator only. Log retries explicitly and retain all participants.
        begin = perf_counter()
        info = mne.create_info(names, fs, ["eeg"] * 29 + ["eog"] * 3)
        src = mne.io.RawArray(x.astype(float) * 1e-6, info)
        fit = src.copy().filter(1.0, None, picks="all")
        ica = ICA(n_components=None, method="fastica", random_state=4821, max_iter=1000)
        ica.fit(fit, decim=2)
        initial_iterations = int(ica.n_iter_)
        if initial_iterations >= 1000:
            ica = ICA(
                n_components=12, method="fastica", random_state=4821, max_iter=1000
            )
            ica.fit(fit, decim=2)
        scores = ica.score_sources(
            fit, target="VEOG L", score_func="pearsonr", l_freq=1, h_freq=10
        )
        ica.exclude = np.where(abs(scores) >= 0.4)[0].tolist()
        cleaned = (
            (ica.apply(src.copy()).get_data()[:29] * 1e6).astype("f4")
            if ica.exclude
            else eeg
        )
        ms = (perf_counter() - begin) * 1000
        if local:
            results, meta = run_local(x, fs, names=names)
            ys = dict(raw=x, **results)
        else:
            ys, meta = run(x, fs, names, study=study)
            no_ref, off = run(eeg, fs, names[:29])
            ys["NC-noEOG"] = no_ref["NC"]
            meta["ms"].update({"NC-noEOG": off["ms"]["NC"], "ICA": ms})
            meta["withoutEOG"] = off["funnel"]
        ys["ICA"] = cleaned
        meta.update(
            firstFitIterations=initial_iterations,
            icaCount=len(ica.exclude),
            icaIterations=int(ica.n_iter_),
        )
        metrics = {}
        sos = butter(4, [1, 10], fs=fs, btype="bandpass", output="sos")
        for label, y in ys.items():
            z = y[:29]
            low = sosfiltfilt(
                sos,
                np.vstack(
                    (
                        z[names.index("FP1")],
                        z[names.index("FP2")],
                        x[names.index("VEOG L")],
                    )
                ),
            )
            metrics[label] = dict(
                erpRms=rms(erp(z) - erp(eeg)).mean(),
                changed=float(np.mean(z != eeg)),
                bandMAE=np.abs(10 * np.log10(power(z, fs) / power(eeg, fs)))
                .mean(0)
                .tolist(),
                vEog=float(np.abs(np.corrcoef(low)[2, :2]).mean()),
                editRms=rms(z - eeg).mean(),
            )
        print(
            json.dumps(
                dict(
                    subject=sid,
                    sha256=hashlib.sha256(file.read_bytes()).hexdigest(),
                    start=start,
                    trials=len(trials),
                    metrics=metrics,
                    **meta,
                ),
                allow_nan=False,
            ),
            flush=True,
        )


if __name__ == "__main__":
    {
        "external": external,
        "eye": lambda root: external(root, local=True),
        "eye-erp": lambda root: external(root, full=True, local=True),
        "controls": controls,
        "external-mix": lambda root: external(root, True),
        "erp": lambda root: external(root, True, True),
    }[sys.argv[1]](Path(sys.argv[2]))
