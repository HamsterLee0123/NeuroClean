"""Draw the empirical frontiers without mixing the two injection protocols."""
import json
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

matplotlib.rcParams["svg.fonttype"] = "none"
matplotlib.rcParams["svg.hashsalt"] = "mix-local"
colors = {"BP":"#3765aa","Real-T":"#8794a3","Real-F":"#b58b43","Mix-T":"#08816e",
          "Mix-F":"#ac3c69","ica":"#3765aa","regression":"#ad6d1e"}
for name, title, targets in [
    ("mix-pareto","Single channel   /   128 EEG and EOG pairs",[50,75]),
    ("mix-paired","Multichannel   /   zero padding, strong edge artifacts",[75,90]),
    ("mix-paired-line","Multichannel   /   linear extension, 5 PURSUE participants",[75,90]),
]:
    data = json.loads(Path(f"research/{name}.json").read_text())
    fig, ax = plt.subplots(figsize=(9,4.8), layout="constrained")
    fig.suptitle(title, weight="bold", x=.06, ha="left")
    points = []
    for method, result in data.get("methods",data).items():
        label = {"ica":"ICA","regression":"EOG regression"}.get(method,method)
        xy = [(100*p["residual"],p["outsideUv"]) for p in result["sweep"]]
        points.extend(xy)
        ax.plot(*zip(*xy),".-",lw=2,ms=4,color=colors[method],label=label)
    best = float("inf")
    front = []
    for a,b in sorted(points):
        if b < best:
            front.append((a,b))
            best = b
    ax.scatter(*zip(*front),color="#202136",s=12,label="Pareto frontier",zorder=4)
    for t in targets:
        ax.axvline(t,linestyle="--",color="#888899",lw=.8)
    ax.set(xlabel="Mean absolute residual projection (%)",ylabel="Outside-mask change, RMS (µV)")
    ax.set_xlim(left=0)
    ax.set_ylim(bottom=0)
    ax.set_axisbelow(True)
    ax.grid(alpha=.18)
    ax.spines[["top","right"]].set_visible(False)
    ax.legend(frameon=False, loc="lower center", bbox_to_anchor=(.5,1), ncol=6, fontsize=9, columnspacing=1.4)
    path = Path(f"assets/{name}.svg")
    fig.savefig(path,metadata={"Date":None})
    path.write_text("\n".join(line.rstrip() for line in path.read_text().splitlines())+"\n")
