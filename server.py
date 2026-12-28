"""Optional loopback-only MNE/SciPy processing for EEG windows and multichannel ICA."""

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


class ICAInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fs: FiniteFloat = Field(ge=32, le=2048)
    eeg: list[list[FiniteFloat]] = Field(min_length=2, max_length=128)
    eog: list[FiniteFloat] | None = None
    ecg: list[FiniteFloat] | None = None


@app.post("/api/ica")
def decompose(data: ICAInput):
    n, size = len(data.eeg), len(data.eeg[0])
    refs = {k: v for k,v in [('eog',data.eog), ('ecg',data.ecg)] if v is not None}
    rows = [*data.eeg, *refs.values()]
    if (size < 10*data.fs or len(rows)*size > 3000000 or
            any(len(row) != size for row in rows)):
        raise HTTPException(422, "请使用至少 10 秒、等长、合计不超过 300 万点的记录。")
    info = mne.create_info([f"EEG{i}" for i in range(n)]+list(refs),
                           data.fs, ["eeg"]*n+list(refs))
    raw = mne.io.RawArray(np.asarray(rows)*1e-6, info, verbose=False)
    fitted = raw.copy().filter(1., None, picks="eeg", verbose=False)
    eeg = fitted.get_data(picks="eeg")
    if np.min(eeg.std(axis=1)) < 1e-9:
        raise HTTPException(422, "存在平直 EEG 导联，请先检查通道类型和信号质量。")
    singular = np.linalg.svd(eeg-eeg.mean(1,keepdims=True), compute_uv=False)
    rank = int(np.sum(singular > singular[0]*1e-3))
    if rank < 2:
        raise HTTPException(422, "有效秩不足 2，请检查重复或线性相关的 EEG 导联。")
    ica = mne.preprocessing.ICA(n_components=min(rank, 12), method="fastica",
                                random_state=97, max_iter=600, fit_params=dict(algorithm="deflation"))
    ica.fit(fitted, picks="eeg", verbose=False)
    if ica.n_iter_ >= 600:
        raise HTTPException(422, "ICA 未收敛，请检查坏道，或改用更长、稳定的记录。")
    scores = {}
    for kind, values in refs.items():
        if np.std(values) < .001:
            continue
        if kind == 'eog':
            _, r = ica.find_bads_eog(raw, ch_name=kind, verbose=False)
        else:
            _, r = ica.find_bads_ecg(raw, ch_name=kind, method="correlation",
                                     h_freq=min(16.,data.fs*.45), verbose=False)
        if np.isfinite(r).all():
            scores[kind] = r.tolist()
    # Single EEG sensor type, no noise covariance. Undo MNE's pre-whitening
    # to express each component contribution in microvolts on the original grid.
    mixing = ica.get_components()*ica.pre_whitener_*1e6
    projection = ica.unmixing_matrix_ @ ica.pca_components_[:ica.n_components_]
    bias = -projection @ ica.pca_mean_
    unmix = projection / ica.pre_whitener_.T * 1e-6
    return dict(unmix=unmix.tolist(), bias=bias.tolist(), mixing=mixing.tolist(), scores=scores,
                rank=rank, iterations=int(ica.n_iter_), version=mne.__version__)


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
            and (path.suffix in {".js", ".css"} or path.name == "mne-engine.py")
            or path.parent in {root / "assets", root / "model"}
            and path.suffix
            in {".png", ".woff", ".woff2", ".webp", ".svg", ".js", ".json"}
        )
    ):
        return FileResponse(path)
    raise HTTPException(404)
