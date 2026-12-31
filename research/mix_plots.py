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

# The grouped curve uses one strength per method. Here match within each
# participant separately, using the first crossing of |1 + strength * p|.
rows = json.loads(Path("research/mix-paired-line.json").read_text())["rows"]
fig, (ax, paired) = plt.subplots(1,2,figsize=(10,4.5),layout="constrained",width_ratios=[1.3,1])
fig.suptitle("PURSUE   /   Within-participant matching at 50% residual",weight="bold")
for i,row in enumerate(rows):
    matched = []
    for method in ("Mix-T","Mix-F"):
        v = row["methods"][method]
        slope = v["projection"]
        points = [(100*abs(1+k/20*slope),k/20*v["outsideUv"]) for k in range(21)]
        ax.plot(*zip(*points),".-",lw=1,ms=3,color=colors[method],alpha=.75,label=method if i==0 else None)
        if slope <= -.5:
            matched.append(-.5*v["outsideUv"]/slope)
    if len(matched) == 2:
        t,f = matched
        paired.barh(i,f-t,color=colors["Mix-F"] if f>t else colors["Mix-T"],height=.45)
        paired.text(f-t,i,f"  {f-t:+.3f}" if f>=t else f"{f-t:+.3f}  ",
                    ha="left" if f>=t else "right",va="center")
    else:
        paired.text(0,i,"  Unmatched")
ax.axvline(50,color="#444455",ls="--",lw=1)
ax.set(xlabel="Absolute residual projection (%)",ylabel="Outside-mask change, RMS (µV)")
ax.legend(frameon=False)
paired.set_yticks(range(len(rows)),[str(row["subject"]) for row in rows])
paired.invert_yaxis()
paired.axvline(0,color="#444455",lw=1)
paired.set(xlabel="Outside-mask RMS difference, F − T (µV)",xlim=(-.05,.14))
for panel in (ax,paired):
    panel.spines[["top","right"]].set_visible(False)
    panel.grid(axis="x",alpha=.18)
path = Path("assets/mix-subjects.svg")
fig.savefig(path,metadata={"Date":None})
path.write_text("\n".join(line.rstrip() for line in path.read_text().splitlines())+"\n")
