"""FvF Heimdall 04 — Asymmetric Quad-Stream AI Image Classifier with Intrinsic Structural Grouping."""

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


class FvfHeimdall04Classifier(HeimdallBaseClassifier):
    """FvF Heimdall 04 (ConvNeXt-V2 Base + 24-Ch FFT ForensicNeXt + Intrinsic Structural Grouping)."""

    MODEL_NAME: str = "FvF Heimdall 04"
    DEFAULT_BACKBONE: str = "convnextv2_base"
    USE_FORENSICNEXT: bool = True
    USE_GENRE_BRANCH: bool = True
    CHECKPOINT_CANDIDATES: Tuple[str, ...] = (
        "fvf_heimdall_04_int8.onnx",
        "fvf_heimdall_04_best.onnx",
        "fvf_heimdall_04_best.pt",
    )
