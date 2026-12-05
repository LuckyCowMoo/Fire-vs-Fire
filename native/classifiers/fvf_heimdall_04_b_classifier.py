"""FvF Heimdall 04 B — AI Image Classifier with Intrinsic Structural Grouping & Asymmetric Anti-FP Calibration."""

from __future__ import annotations

from pathlib import Path
from typing import Optional, Tuple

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


class FvfHeimdall04BClassifier(HeimdallBaseClassifier):
    """FvF Heimdall 04 B (ConvNeXt-V2 Base + 24-Ch FFT ForensicNeXt + Intrinsic Structural Grouping + AFPL)."""

    MODEL_NAME: str = "FvF Heimdall 4.1"
    SUGGESTED_THRESHOLD: Optional[float] = 0.75
    ARGUMENTS = [
        {
            "key": "investigation",
            "label": "Investigation",
            "type": "dropdown",
            "default": "full",
            "options": [
                {"value": "full", "label": "full (slow)"},
                {"value": "fast", "label": "1/3 (fast)"},
            ],
        },
        {
            "key": "runtime",
            "label": "Runtime Engine",
            "type": "dropdown",
            "default": "auto",
            "options": [
                {"value": "auto", "label": "Auto (GPU Priority)"},
                {"value": "pytorch", "label": "PyTorch (.pt)"},
                {"value": "onnx", "label": "ONNX Runtime (.onnx)"},
            ],
        },
    ]
    DEFAULT_BACKBONE: str = "convnextv2_base"
    USE_FORENSICNEXT: bool = True
    USE_GENRE_BRANCH: bool = True
    CHECKPOINT_CANDIDATES: Tuple[str, ...] = (
        "fvf_heimdall_04_b_int8.onnx",
        "fvf_heimdall_04_b_best.onnx",
        "fvf_heimdall_04_b_best.pt",
    )
    LEGACY_CHECKPOINT_SUBDIRS: Tuple[str, ...] = ("fvf_heimdall_04_b",)
