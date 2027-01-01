"""Summarize the serial decisions separately from independent counterfactual checks."""

import sys, json
from pathlib import Path
import numpy as np
import pandas as pd
import matplotlib.pyplot as plt
from run import archive, cfg, here
from metrics import score, mask, locate
from paired import paired


def table(name, rows):
    frame = pd.DataFrame(rows)
    csv = frame.copy()
    for col in csv.select_dtypes("object"):
        csv[col] = csv[col].map(lambda v: json.dumps(v) if isinstance(v, list) else v)
    csv.to_csv(here / (name + ".csv"), index=False, float_format="%.9g")
    return frame


def audit(work):
    per_event = []
    outcomes = []
    events = []
    probes = []
    trials = []
    decisions = []
    cases = [(r["subject"], None, r) for r in archive] + [
        (s, j, None) for s in cfg["test"] for j in range(4)
    ]
    for sid, j, row in cases:
        prefix = str(sid) if row else f"{sid}-{j}"
        d = json.loads((work / (prefix + ".json")).read_text())
        signals = np.fromfile(work / (prefix + ".bin"), "<f4").reshape(8, 2, -1).astype(float)
        cohort = "proxy" if row else "control" if j == 3 else "injected"
        windows = (
            row["leads"][0]["test"]
            if row
            else (
                []
                if j == 3
                else [[1650, 1650 + round(500 * cfg["lengthSec"][(cfg["test"].index(sid) + j) % 3])]]
            )
        )
        if not row:
            truth = np.fromfile(work / (prefix + ".ref"), "<f4").reshape(2, -1).astype(float)
        for li, lead in enumerate(["FP1", "FP2"]):
            info = dict(cohort=cohort, subject=sid, block=j, lead=lead)
            y = signals[0, li]
            m = mask(len(y), windows)
            logs = {arm: [e for e in entries if e["lead"] == lead] for arm, entries in d["logs"].items()}
            assert [(e["a"], e["b"]) for e in logs["B"]] == list(map(tuple, windows))
            for arm, entries in logs.items():
                for idx, e in enumerate(entries):
                    key = dict(**info, arm=arm, index=idx)
                    decisions.append(
                        dict(
                            **key,
                            **{k: v for k, v in e.items() if k not in ["attempts", "isolated", "lead"]},
                        )
                    )
                    for t in e.get("attempts", []):
                        trials.append(dict(**key, **t))
                    p = e.get("isolated")
                    if p:
                        for t in p["doses"]:
                            probes.append(dict(**key, conflict=p["conflict"], before=p.get("before"), **t))
            for k, (a, b) in enumerate(windows):
                hits = [(i, e) for i, e in enumerate(logs["A"]) if e["a"] < b and e["b"] > a]

                def iou(pair):
                    e = pair[1]
                    return (min(e["b"], b) - max(e["a"], a)) / (max(e["b"], b) - min(e["a"], a))

                best = max(hits, key=iou) if hits else None
                forced = logs["B"][k]
                p = forced["isolated"]
                late = {"rhythm", "weak", "rollback", "apply"}
                efficacy = {"reference", "residual", "projection"}
                events.append(
                    dict(
                        **info,
                        event=k,
                        a=a,
                        b=b,
                        A_indices=[i for i, e in hits],
                        best=best[0] if best else None,
                        iou=iou(best) if best else 0,
                        onsetMs=(best[1]["a"] - a) * 2 if best else None,
                        endMs=(best[1]["b"] - b) * 2 if best else None,
                        reasons=[e["reason"] for i, e in hits],
                        located=int(bool(hits)),
                        evidence=int(any(e["reason"] in late for i, e in hits)),
                        rhythmClear=int(any(e["reason"] in late - {"rhythm"} for i, e in hits)),
                        attempted=int(any("attempts" in e for i, e in hits)),
                        written=int(np.any(signals[1, li, a:b] != y[a:b])),
                        **{
                            name: int(p[name])
                            for name in ["qc", "windowQC", "mixed", "high", "spatialRule", "mixEvidence"]
                        },
                        persistent=int(bool(p.get("persistent"))),
                        forcedReason=forced["reason"],
                        ref=forced.get("ref"),
                        spatial=forced.get("spatial"),
                        weakRef=int(abs(forced.get("ref") or 0) < 0.65),
                        ocularFail=int(not forced.get("ocular")),
                        conflict=p["conflict"],
                        rhythm=int(bool(p["conflict"])),
                        nsr=p.get("before"),
                        weak=int(p.get("before", -np.inf) < 0),
                        rms=p["doses"][-1]["rms"],
                        peak=p["doses"][-1]["peak"],
                        projection=p["doses"][-1].get("projection"),
                        post=int(all(t["post"] for t in p["doses"])),
                        noGain=int(all(efficacy.intersection(t["failed"]) for t in p["doses"])),
                        fidelity=int(all(set(t["failed"]) - efficacy for t in p["doses"])),
                    )
                )
            pred = mask(len(y), [(e["a"], e["b"]) for e in logs["A"]])
            for ai, arm in enumerate("0ABCDEFG"):
                z = signals[ai, li]
                stats = dict(
                    **info,
                    arm=arm,
                    changedEvents=sum(np.any(z[a:b] != y[a:b]) for a, b in windows),
                    edits=np.count_nonzero(z != y),
                    total=len(windows),
                )
                if arm == "G":
                    assert np.array_equal(y[~m], z[~m])
                    assert all(y[i] == z[i] for a, b in windows for i in (a, b - 1))
                if arm in "CDEF":
                    assert [(e["a"], e["b"]) for e in logs[arm]] == [(e["a"], e["b"]) for e in logs["A"]]
                if row:
                    v = d["metrics"][arm + lead]
                    stats.update({k: v[k] for k in ["lockedUv", "absR", "peakToPeak"]})
                    for k, (a, b) in enumerate(windows):
                        edit = z[a:b] - y[a:b]
                        per_event.append(
                            dict(
                                **info,
                                arm=arm,
                                event=k,
                                **v["events"][k],
                                changed=int(np.any(edit)),
                                rms=np.mean(edit**2) ** 0.5,
                                peak=abs(edit).max(),
                            )
                        )
                    stats.update(
                        outside=np.mean((z[~m] - y[~m]) ** 2) ** 0.5, falseEdit=(z[~m] != y[~m]).mean()
                    )
                    if arm == "A":
                        saved = row["leads"][li]["methods"]["NC-auto-Mix"]
                        for k in ["lockedUv", "absR", "peakToPeak", "changedEvents"]:
                            assert np.isclose(stats[k], saved[k], rtol=0, atol=1e-8), (sid, lead, k)
                        assert stats["edits"] == saved["changed"]
                else:
                    stats.update(score(truth[li], y, z, m, 500, False))
                    if arm == "A":
                        loc = locate(m, pred, 500, 0.25)
                        stats.update({k: loc[k] for k in ["tp", "fp", "fn", "iou"]})
                outcomes.append(stats)
    table("proxy-event-results", per_event)
    table("decisions", decisions)
    table("attempts", trials)
    table("isolated", probes)
    events = table("events", events)
    assert len(events.query("cohort=='proxy'")) == 82 and len(events.query("cohort=='injected'")) == 60
    results = table("outcomes", outcomes)
    pairs = []
    for name, part in results.groupby("cohort"):
        keys = ["changedEvents", "outside", "falseEdit"] + (
            ["lockedUv", "absR"] if name == "proxy" else ["R", "D", "orthogonal", "inside"]
        )
        pairs.append(paired(part, "A", keys).assign(cohort=name))
        print(name, part.groupby("arm")[keys].mean().round(5).to_string())
    table("paired", pd.concat(pairs))
    plot(events)


def plot(events):
    fig, axes = plt.subplots(2, 2, figsize=(11, 6.8), layout="constrained")
    for col, (name, label) in enumerate([("proxy", "PURSUE proxy"), ("injected", "Known injection")]):
        part = events[events.cohort == name]
        steps = [len(part), *part[["located", "evidence", "rhythmClear", "attempted", "written"]].sum()]
        failures = part[
            ["weakRef", "ocularFail", "mixed", "rhythm", "weak", "post", "noGain", "fidelity"]
        ].sum()
        print(name, steps, failures.to_dict())
        ax = axes[0, col]
        ax.set_title(f"{label}   /   {len(part)} event–lead pairs", loc="left")
        bars = ax.barh(
            ["All", "Any overlap", "Evidence passed", "Rhythm passed", "CNN attempted", "Written"],
            steps,
            color="#157875",
        )
        ax.bar_label(bars, padding=4)
        ax = axes[1, col]
        ax.set_title("Isolated failures on fixed masks · overlap allowed", loc="left", fontsize=11)
        bars = ax.barh(
            [
                "Weak / absent EOG",
                "Ocular support",
                "Mixed",
                "Rhythm",
                "Pre-TCN",
                "Post-TCN (all)",
                "Efficacy (all)",
                "Fidelity (all)",
            ],
            failures,
            color="#b34e28",
        )
        ax.bar_label(bars, padding=4)
        for ax in axes[:, col]:
            ax.invert_yaxis()
            ax.set_xlim(0, len(part) * 1.12)
            ax.spines[:].set_visible(False)
            ax.tick_params(length=0)
            ax.set_xticks([])
    fig.savefig(here / "funnel.png", dpi=170)


if __name__ == "__main__":
    audit(Path(sys.argv[1]))
