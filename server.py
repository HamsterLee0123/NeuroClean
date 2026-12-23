"""Optional loopback-only MNE/SciPy processing for the selected 8 s window."""

from pathlib import Path
from typing import Literal

import mne
import numpy as np
from scipy.signal import butter, sosfiltfilt
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, HTMLResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware
from pydantic import BaseModel, ConfigDict, Field, FiniteFloat

root = Path(__file__).parent
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(
    TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"]
)


class Epoch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    signal: list[FiniteFloat] = Field(max_length=16384)
    reference: list[FiniteFloat] | None = Field(max_length=16384)
    fs: FiniteFloat = Field(ge=100, le=2048)
    lo: Literal[0.3, 0.5, 1]
    hi: Literal[30, 35, 40]


@app.post("/api/preprocess")
def preprocess(epoch: Epoch):
    def sample(values):
        if len(values) != int(epoch.fs * 8 + 0.5):
            raise HTTPException(422, "Expected eight seconds")
        x = np.asarray(values, dtype=float)
        return (
            x
            if len(x) == 800
            else mne.filter.resample(
                x, up=800, down=len(x), method="polyphase", verbose=False
            )
        )

    x = sample(epoch.signal)
    pulse = np.zeros(800)
    pulse[300:500] = np.exp(-0.5 * ((np.arange(300, 500) - 400) / 13.0) ** 2)
    pulse *= np.linalg.norm(x[300:500]) / np.linalg.norm(pulse)
    sos = np.vstack(
        [
            butter(2, epoch.lo, "highpass", fs=100, output="sos"),
            butter(2, epoch.hi, "lowpass", fs=100, output="sos"),
        ]
    )
    return dict(
        x=x.tolist(),
        reference=sample(epoch.reference).tolist() if epoch.reference else None,
        filtered=sosfiltfilt(
            sos, np.stack([x, x + pulse, x - pulse]), padlen=15
        ).tolist(),
    )


@app.get("/")
def home():
    page = (root / "index.html").read_text(encoding="utf-8")
    return HTMLResponse(
        page.replace("<head>", '<head><meta name="local-mne" content="enabled">')
    )


@app.get("/{name:path}")
def asset(name: str):
    path = (root / name).resolve()
    if (
        path.is_relative_to(root)
        and path.is_file()
        and (
            path.parent == root
            and path.suffix in {".js", ".css"}
            or path.parent in {root / "assets", root / "model"}
            and path.suffix
            in {".png", ".woff", ".woff2", ".webp", ".svg", ".js", ".json"}
        )
    ):
        return FileResponse(path)
    raise HTTPException(404)
