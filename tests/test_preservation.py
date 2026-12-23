"""Independent numerical checks. Requires CPU PyTorch, SciPy, numpy and Node."""

from pathlib import Path
import subprocess
import json
import unittest
import numpy as np
import torch
from scipy.signal import butter, sosfiltfilt, welch


class Lab(unittest.TestCase):
    def test_reference_implementations(self):
        root = Path(__file__).resolve().parents[1]
        script = """
        import {predict,filter,powers} from './preservation.js';
        const x=Float64Array.from({length:800},(_,i)=>12*Math.sin(i*.13)+Math.cos(i*.7)+40*Math.exp(-((i-61)**2)/400));
        console.log(JSON.stringify({x:[...x],p:powers(x),filtered:[...filter(x,.5,35)],
          T:[...predict(x.slice(0,200),'T')],F:[...predict(x.slice(0,200),'F')]}))
        """
        js = json.loads(
            subprocess.check_output(
                ["node", "--input-type=module", "-e", script], cwd=root
            )
        )
        x = np.array(js["x"])
        sos = np.vstack(
            [
                butter(2, 0.5, "highpass", fs=100, output="sos"),
                butter(2, 35, "lowpass", fs=100, output="sos"),
            ]
        )
        np.testing.assert_allclose(js["filtered"], sosfiltfilt(sos, x), atol=1e-8)
        hz, p = welch(x, fs=100, nperseg=400, window="hann")
        for name, (low, high) in zip(
            js["p"], [(1, 4), (4, 8), (8, 13), (11, 16), (13, 30)]
        ):
            np.testing.assert_allclose(
                js["p"][name], p[(hz >= low) & (hz < high)].sum() * 0.25, atol=1e-8
            )
        weights = json.loads(
            (root / "model/lab-weights.js")
            .read_text()
            .split("=", 1)[1]
            .strip()
            .rstrip(";")
        )
        x = torch.tensor(x[:200], dtype=torch.float32)
        scale = x.std(unbiased=False)
        for key in ("T", "F"):
            z = ((x - x.mean()) / scale)[None, None, :]
            for layer in weights[key]["layers"]:
                b = torch.tensor(layer["b"])
                d = layer["d"]
                w = torch.tensor(layer["w"]).view(len(b), z.shape[1], 9)
                z = torch.nn.functional.conv1d(z, w, b, padding=4 * d, dilation=d)
                if len(b) > 1:
                    z = z.relu()
            np.testing.assert_allclose(
                js[key], (x - z.flatten() * scale).numpy(), atol=4e-5
            )


if __name__ == "__main__":
    unittest.main()
