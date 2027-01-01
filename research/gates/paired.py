import numpy as np
import pandas as pd


def paired(frame, baseline, measures):
    # One mean per participant, then paired resampling across participants.
    means = frame.groupby(["arm", "subject"])[measures].mean()
    out = []
    for arm, group in means.groupby(level=0):
        if arm == baseline:
            continue
        diff = group.loc[arm] - means.loc[baseline]
        for k in measures:
            d = diff[k].dropna().to_numpy()
            if not len(d):
                continue
            lo, hi = np.percentile(
                np.random.default_rng(4821).choice(d, (10000, len(d))).mean(1), [2.5, 97.5]
            )
            out.append(
                dict(
                    arm=arm,
                    baseline=baseline,
                    metric=k,
                    n=len(d),
                    difference=d.mean(),
                    low=lo,
                    high=hi,
                    dz=d.mean() / d.std(ddof=1) if len(d) > 1 and d.std(ddof=1) > 1e-12 else None,
                )
            )
    return pd.DataFrame(out)
