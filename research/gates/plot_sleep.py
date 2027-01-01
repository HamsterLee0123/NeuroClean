"""Show reachability alongside all paired points, including ties."""

import matplotlib.pyplot as plt
from pathlib import Path
import pandas as pd

here = Path(__file__).resolve().parent
df = pd.read_csv(here / "sleep-results.csv")
fig, axes = plt.subplots(2, 3, figsize=(11, 6.6), layout="constrained")
for axrow, (stage, label, band) in zip(axes, [(3, "N3 slow waves", "Delta"), (2, "N2 spindles", "Sigma")]):
    part = df.query("condition=='stageMatched' and stage==@stage")
    methods = ["Mix-F", "M0", "M1", "M2", "M3-noSlow", "M3"]
    rates = part.pivot(index="arm", columns="subject", values="alpha").loc[methods]
    ax = axrow[0]
    ax.barh(methods, rates.count(axis=1), color="#266b84")
    ax.set_xlim(0, len(rates.columns) + 0.5)
    ax.invert_yaxis()
    ax.set_title(f"{label}   /   R = 0.50", loc="left")
    ax.set_xlabel(f"Participants reaching target (of {len(rates.columns)})")
    for key, title, ax in zip(
        ["kept", band], ["Reference candidate retained", f"Local absolute {band} error (dB)"], axrow[1:]
    ):
        pairs = part.pivot(index="subject", columns="arm", values=key)[["Mix-F", "M3"]].dropna()
        for i, (sid, v) in enumerate(pairs.iterrows()):
            ax.plot([0, 1], v, "o-", alpha=0.6, color="#317589", ms=4)
        ax.plot([0, 1], pairs.mean(), "o-", color="#b3491e", lw=2.5)
        ax.set_xticks([0, 1], ["Mix-F", "M3"])
        ax.set_xlim(-0.28, 1.28)
        ax.set_title(title, fontsize=11)
        ax.set_xlabel(f"Paired participants n = {len(pairs)}  ·  mean in orange")
        if key == "kept":
            ax.set_ylim(-0.05, 1.05)
    for ax in axrow:
        ax.spines[["top", "right"]].set_visible(False)
fig.savefig(here / "sleep.png", dpi=170)
