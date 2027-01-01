"""Check frozen inputs, outputs, split integrity and signal invariants."""

from pathlib import Path
import hashlib, sys, json
import numpy as np
import pandas as pd
from evaluate_sleep import dose, load
from train_sleep import cfg, here, infer, torch, loss, samples


def verify(root):
    prev = here.parent / "ablation"
    for folder, file in [
        (prev, prev / "baseline.sha256"),
        (root, prev / "data.sha256"),
        (root, here / "sleep.sha256"),
        (here, here / "baseline.sha256"),
    ]:
        for line in file.read_text().splitlines():
            digest, path = line.split()
            if file == prev / "data.sha256" and not path.startswith("pursue/"):
                continue
            assert hashlib.sha256((folder / path).read_bytes()).hexdigest() == digest, path

    # A hidden crossing between 0 and 1 is reachable even if R(1) is high.
    x = np.ones((2, 10))
    assert dose(x, -2 * x) == 0.25 and dose(x, -0.3 * x) is None
    assert dose(x, -0.5 * x) == 1.0
    for name in cfg["loss"]:
        model = load(name)
        with torch.no_grad():
            flat = torch.ones((1, 800)) * 35
            torch.testing.assert_close(infer(model, flat), flat)
            y = torch.sin(torch.arange(800) * 0.03)[None, :]
            torch.testing.assert_close(
                infer(model, 2 * y + 7), 2 * infer(model, y) + 7, atol=1e-4, rtol=1e-4
            )
            yes = torch.tensor([True])
            assert loss(y, y, y, yes, yes, cfg["loss"][name]) == 0
    for group in ["train", "validation", "test"]:
        manifest = here / (group + "-samples.json")
        if not manifest.exists():
            samples(root, group)
        examples = json.loads(manifest.read_text())["examples"]
        assert {r["subject"] for r in examples} == set(cfg[group])
        assert len({(r["subject"], r["epoch"]) for r in examples}) == len(examples)
        assert all(0 <= r["t"] < r["t"] + r["length"] <= 800 for r in examples)
    results = pd.read_csv(here / "outcomes.csv")
    assert len(results) == 8 * (10 + 80)
    assert results.query("cohort=='proxy' and arm=='A'").changedEvents.sum() == 11
    events = pd.read_csv(here / "events.csv")
    for key in ["proxy", "injected"]:
        rows = events[events.cohort == key]
        chain = rows[["located", "evidence", "rhythmClear", "attempted", "written"]].to_numpy()
        assert np.all(np.diff(chain, axis=1) <= 0)
    doses = pd.read_csv(here / "isolated.csv").query("arm=='B'")
    assert len(doses) == 4 * len(events)
    for _, part in doses.groupby(["cohort", "subject", "block", "lead", "index"], dropna=False):
        assert list(part.strength) == [25, 50, 75, 100]
        np.testing.assert_allclose(part.rms, part.strength * part.rms.iloc[-1] / 100, atol=1e-4)
    tests = pd.read_csv(here / "sleep-results.csv")
    matched = tests.query("condition=='stageMatched' and alpha==alpha")
    assert matched.alpha.between(0, 1).all()
    np.testing.assert_allclose(matched.R, 0.5, atol=1e-6)
    print("PASS · input hashes, disjoint epochs, loss, scaling, gate funnel, four doses, matched targets")


if __name__ == "__main__":
    verify(Path(sys.argv[1]))
