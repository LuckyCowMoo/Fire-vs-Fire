"""FvF Heimdall 03 — 24-Channel FFT + ForensicNeXt AI Image Classifier Plugin for Fire vs Fire."""

from __future__ import annotations

from pathlib import Path
from typing import Tuple

try:
    from ._heimdall_base import HeimdallBaseClassifier
except Exception:  # pragma: no cover
    import importlib.util

    _base_path = Path(__file__).resolve().parent / "_heimdall_base.py"
    _spec = importlib.util.spec_from_file_location("classifier_heimdall_base", str(_base_path))
    if _spec is None or _spec.loader is None:
        raise
    _mod = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_mod)
    HeimdallBaseClassifier = _mod.HeimdallBaseClassifier


class FvfHeimdall03Classifier(HeimdallBaseClassifier):
    """FvF Heimdall 03 (ConvNeXt-V2 Base + 24-Channel FFT ForensicNeXt) image classifier."""

    MODEL_NAME: str = "FvF Heimdall 03"
    DEFAULT_BACKBONE: str = "convnextv2_base"
    USE_FORENSICNEXT: bool = True
    USE_GENRE_BRANCH: bool = False
    CHECKPOINT_CANDIDATES: Tuple[str, ...] = (
        "fvf_heimdall_03_int8.onnx",
        "fvf_heimdall_03_best.onnx",
        "fvf_heimdall_03_best.pt",
    )
    LEGACY_CHECKPOINT_SUBDIRS: Tuple[str, ...] = ("fvf_heimdall_03",)
