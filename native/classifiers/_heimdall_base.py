"""Shared base implementation for FvF Heimdall image classifiers (02 / 03 / 04 / 04 B).

Provides lazy-imported GPU/ONNX/DirectML/MPS/CPU execution, checkpoint discovery,
GPU tensor slicing/resizing, and batched inference so versioned Heimdall plugins only
declare their model metadata and architecture flags.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

try:
    from .base_classifier import BaseClassifier
except Exception:  # pragma: no cover
    import importlib.util

    _base_path = Path(__file__).resolve().parent / "base_classifier.py"
    _spec = importlib.util.spec_from_file_location("classifier_harness_base", str(_base_path))
    if _spec is None or _spec.loader is None:
        raise
    _mod = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_mod)
    BaseClassifier = _mod.BaseClassifier


class HeimdallBaseClassifier(BaseClassifier):
    """Shared base class for FvF Heimdall AI image classifiers."""

    REQUIRED_PACKAGES: List[str] = ["torch", "torchvision", "pillow", "numpy", "timm"]
    MODEL_NAME: str = "FvF Heimdall"
    LABEL: str = "AI generated"
    SUGGESTED_THRESHOLD: Optional[float] = None
    DEFAULT_BACKBONE: str = "convnextv2_base"
    USE_FORENSICNEXT: bool = True
    USE_GENRE_BRANCH: bool = False
    CHECKPOINT_CANDIDATES: Tuple[str, ...] = ()
    LEGACY_CHECKPOINT_SUBDIRS: Tuple[str, ...] = ()

    def __init__(self, model_path: Optional[Path] = None) -> None:
        super().__init__(model_path)
        self._configured_model_path = model_path
        self.torch = None
        self.F = None
        self.np = None
        self.Image = None
        self.ort_session = None
        self._extractor = None
        self._arm64_np_mode: bool = False
        self._prepare_pair_np = None
        self._extractor_np_cls = None

        self._device_info: Dict[str, Any] = {
            "device": "unknown",
            "name": "Not loaded",
            "backend": "N/A",
        }
        self._image_size: int = 256
        self._num_crops: int = 5
        self._max_crops: int = 3
        self._onnx_dynamic_crops: bool = False
        self._ai_class_index: int = 1
        self._use_fp16: bool = False
        self._amp_dtype: Any = None
        self._gpu_micro_batch_size: int = 8

    def _log(self, message: str) -> None:
        self._log_to_stderr(f"[{self.MODEL_NAME}] {message}")

    def get_supported_modalities(self) -> Set[str]:
        return {"image"}

    def get_model_name(self) -> str:
        return self.MODEL_NAME

    def get_label(self) -> str:
        return self.LABEL

    def get_suggested_threshold(self) -> Optional[float]:
        return self.SUGGESTED_THRESHOLD

    def get_device_info(self) -> Dict[str, Any]:
        if not self._is_loaded:
            return {"device": "unknown", "name": "Not loaded", "backend": "N/A"}
        return self._device_info

    def _ensure_imports(self) -> bool:
        if self._arm64_np_mode and self.np is not None:
            return True
        if self.torch is not None:
            return True
        if BaseClassifier.is_native_windows_arm64():
            try:
                import numpy as np
                from PIL import Image

                try:
                    from ._heimdall_arm64_np import ForensicChannelExtractor24Numpy, prepare_pair_3crop_np
                except Exception:
                    from _heimdall_arm64_np import ForensicChannelExtractor24Numpy, prepare_pair_3crop_np

                self.np = np
                self.Image = Image
                self._prepare_pair_np = prepare_pair_3crop_np
                self._extractor_np_cls = ForensicChannelExtractor24Numpy
                self._arm64_np_mode = True
                return True
            except Exception as exc:
                self._log(f"Failed to import ARM64 NumPy libraries: {exc}")
                return False
        try:
            import numpy as np
            import torch
            import torch.nn.functional as F
            from PIL import Image

            self.torch = torch
            self.F = F
            self.np = np
            self.Image = Image
            return True
        except Exception as exc:
            self._log(f"Failed to import core libraries: {exc}")
            return False

    def _find_onnx_candidates(self) -> List[Path]:
        candidates: List[Path] = []
        seen: Set[Path] = set()
        if self._configured_model_path is not None:
            mp = Path(self._configured_model_path)
            if mp.suffix.lower() == ".onnx" and mp.is_file():
                return [mp]
        if self.model_path:
            mp = Path(self.model_path)
            if mp.suffix.lower() == ".onnx" and mp.is_file():
                resolved = mp.resolve()
                candidates.append(mp)
                seen.add(resolved)
        here = Path(__file__).resolve().parent
        if BaseClassifier.is_native_windows_arm64():
            prefixes: List[str] = []
            for filename in self.CHECKPOINT_CANDIDATES:
                if not filename.lower().endswith(".onnx"):
                    continue
                stem = Path(filename).stem
                for tag in ("_int8", "_best"):
                    if stem.endswith(tag):
                        stem = stem[: -len(tag)]
                        break
                if stem and stem not in prefixes:
                    prefixes.append(stem)
            for prefix in prefixes:
                for qnn_suffix in ("qnn_ctx.onnx", "qnn_qdq.onnx", "qnn_fp16.onnx"):
                    cand = here / f"{prefix}_{qnn_suffix}"
                    if cand.is_file() and cand.resolve() not in seen:
                        candidates.append(cand)
                        seen.add(cand.resolve())
        for filename in self.CHECKPOINT_CANDIDATES:
            if not filename.lower().endswith(".onnx"):
                continue
            cand = here / filename
            if cand.is_file() and cand.resolve() not in seen:
                candidates.append(cand)
                seen.add(cand.resolve())
        return candidates

    def _find_pt_candidates(self) -> List[Path]:
        candidates: List[Path] = []
        seen: Set[Path] = set()
        if self.model_path:
            mp = Path(self.model_path)
            if mp.suffix.lower() == ".pt" and mp.is_file():
                resolved = mp.resolve()
                candidates.append(mp)
                seen.add(resolved)
        here = Path(__file__).resolve().parent
        repo_root = here.parents[1]
        for filename in self.CHECKPOINT_CANDIDATES:
            if not filename.lower().endswith(".pt"):
                continue
            cand = here / filename
            if cand.is_file() and cand.resolve() not in seen:
                candidates.append(cand)
                seen.add(cand.resolve())
        for subdir in self.LEGACY_CHECKPOINT_SUBDIRS:
            cand = repo_root / "checkpoints" / subdir / "best_inference_fp16.pt"
            if cand.is_file() and cand.resolve() not in seen:
                candidates.append(cand)
                seen.add(cand.resolve())
        return candidates

    def _find_checkpoint(self) -> Optional[Path]:
        if self.model_path and Path(self.model_path).exists():
            return Path(self.model_path)

        pt_cands = self._find_pt_candidates()
        onnx_cands = self._find_onnx_candidates()
        if self.torch is not None:
            try:
                if self.torch.cuda.is_available() and pt_cands:
                    return pt_cands[0]
            except Exception:
                pass
        if onnx_cands:
            return onnx_cands[0]
        if pt_cands:
            return pt_cands[0]
        return None

    def _setup_device(self) -> None:
        torch = self.torch
        # 1. Prioritize NVIDIA CUDA
        if torch.cuda.is_available():
            self.device = torch.device("cuda")
            torch.backends.cudnn.benchmark = False
            torch.backends.cuda.matmul.allow_tf32 = True
            torch.backends.cudnn.allow_tf32 = True
            try:
                name = torch.cuda.get_device_name(0)
            except Exception:
                name = "NVIDIA CUDA GPU"
            self._use_fp16 = True
            self._amp_dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
            self._device_info = {"device": "cuda", "name": name, "backend": "CUDA"}
            self._log(f"Using GPU (CUDA): {name} (dtype={self._amp_dtype})")
            return

        # 2. Try Apple Silicon MPS
        if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            try:
                self.device = torch.device("mps")
                self._use_fp16 = True
                self._amp_dtype = torch.float16
                self._device_info = {"device": "mps", "name": "Apple Silicon (Metal/ANE)", "backend": "MPS"}
                self._log("Using Apple Silicon GPU/ANE (MPS)")
                return
            except Exception:
                pass

        # 3. Try DirectML (AMD / Intel / Windows GPU & NPU)
        try:
            import torch_directml

            self.device = torch_directml.device()
            name = torch_directml.device_name(0)
            self._use_fp16 = False
            self._device_info = {"device": "privateuseone:0", "name": name, "backend": "DirectML"}
            self._log(f"Using GPU/NPU (DirectML): {name}")
            return
        except Exception:
            pass

        # 4. CPU SIMD fallback
        self.device = torch.device("cpu")
        self._use_fp16 = False
        self._num_crops = 1
        self._gpu_micro_batch_size = 2
        try:
            self.torch.set_num_threads(min(8, os.cpu_count() or 4))
        except Exception:
            pass
        self._device_info = {"device": "cpu", "name": "CPU (Multithreaded SIMD)", "backend": "CPU"}
        self._log("Using CPU (Multithreaded SIMD, 1-crop mode)")

    def _make_onnx_dummy_feed(self, session: Any) -> Dict[str, Any]:
        np = self.np
        s = int(self._image_size or 256)
        dummy_feed: Dict[str, Any] = {}
        for inp in session.get_inputs():
            name = inp.name
            if name == "global_rgb":
                dummy_feed[name] = np.zeros((1, 3, s, s), dtype=np.float32)
            elif name == "forensic_3crops_24ch":
                dummy_feed[name] = np.zeros((1, 3, 24, s, s), dtype=np.float32)
            elif name == "forensic_24ch":
                dummy_feed[name] = np.zeros((1, 24, s, s), dtype=np.float32)
            elif name == "native_rgb":
                shape = getattr(inp, "shape", ())
                if len(shape) == 5:
                    k_dim = shape[1] if isinstance(shape[1], int) and shape[1] > 0 else 5
                    dummy_feed[name] = np.zeros((1, k_dim, 3, s, s), dtype=np.float32)
                else:
                    dummy_feed[name] = np.zeros((1, 3, s, s), dtype=np.float32)
            else:
                shape = [d if isinstance(d, int) and d > 0 else 1 for d in getattr(inp, "shape", (1,))]
                dummy_feed[name] = np.zeros(tuple(shape), dtype=np.float32)
        return dummy_feed

    def _create_verified_onnx_session(self, onnx_path: Path, providers: List[str], opts: Optional[List[Dict[str, Any]]] = None) -> Any:
        import onnxruntime as ort

        sess_opts = ort.SessionOptions()
        BaseClassifier.configure_onnx_session_options(sess_opts, ort)
        if BaseClassifier.is_native_windows_arm64():
            session = BaseClassifier.create_onnx_session_with_qnn_cache(onnx_path, sess_opts, providers, opts)
        elif opts:
            try:
                session = ort.InferenceSession(
                    str(onnx_path), sess_options=sess_opts, providers=providers, provider_options=opts
                )
            except Exception:
                session = ort.InferenceSession(str(onnx_path), sess_options=sess_opts, providers=providers)
        else:
            session = ort.InferenceSession(str(onnx_path), sess_options=sess_opts, providers=providers)

        # Verify actual execution works with a 1-sample dummy pass (guards against kernel failures on first run)
        session.run(None, self._make_onnx_dummy_feed(session))
        return session

    def _try_load_onnx(self, onnx_path: Path, allow_cpu_fallback: bool = True) -> bool:
        try:
            BaseClassifier.ensure_cuda_dll_paths()
            import onnxruntime as ort

            chosen = BaseClassifier.select_onnx_providers(onnx_path, ort, allow_cpu_fallback=allow_cpu_fallback)
            if not chosen:
                return False
            opts = BaseClassifier.get_onnx_provider_options(chosen)
            session = None
            try:
                session = self._create_verified_onnx_session(onnx_path, chosen, opts)
            except Exception as ep_exc:
                if allow_cpu_fallback and chosen != ["CPUExecutionProvider"]:
                    self._log(f"ONNX provider {chosen} failed ({ep_exc}); retrying CPUExecutionProvider")
                    session = self._create_verified_onnx_session(onnx_path, ["CPUExecutionProvider"], None)
                else:
                    raise

            self.ort_session = session
            active_ep = self.ort_session.get_providers()[0]
            self.device = self.torch.device("cpu") if self.torch is not None else "cpu"
            self._device_info = {
                "device": active_ep,
                "name": f"ONNX Runtime ({active_ep})",
                "backend": active_ep.replace("ExecutionProvider", ""),
            }
            self.model_path = onnx_path
            inputs_meta = {inp.name: inp for inp in self.ort_session.get_inputs()}
            self._onnx_dynamic_crops = False
            if BaseClassifier.is_native_windows_arm64():
                self._max_crops = 3
                self._num_crops = 3
            elif "forensic_3crops_24ch" in inputs_meta:
                in_shape = getattr(inputs_meta["forensic_3crops_24ch"], "shape", (None, 3))
                dim1 = in_shape[1] if len(in_shape) >= 2 else 3
                self._onnx_dynamic_crops = not isinstance(dim1, int)
                self._max_crops = 3
                self._num_crops = 3
            elif "native_rgb" in inputs_meta and len(getattr(inputs_meta["native_rgb"], "shape", ())) == 5:
                k_dim = inputs_meta["native_rgb"].shape[1]
                self._num_crops = k_dim if isinstance(k_dim, int) and k_dim > 0 else 5
                self._max_crops = self._num_crops
            else:
                self._num_crops = 1
                self._max_crops = 1

            self._is_loaded = True
            self._log(f"Loaded ONNX model {onnx_path.name} via {active_ep} ({self._num_crops}-crop mode)")
            return True
        except Exception as exc:
            self.ort_session = None
            self._log(f"ONNX load skipped/failed ({exc}); falling back to PyTorch")
            return False

    def _load_pytorch_checkpoint(self, ckpt_path: Path) -> Tuple[bool, Optional[str]]:
        self._setup_device()

        try:
            try:
                from ._heimdall_arch import FvfAresModel
            except Exception:
                from _heimdall_arch import FvfAresModel

            ckpt = self.torch.load(ckpt_path, map_location="cpu", weights_only=False)
            backbone_name = (
                ckpt.get("backbone_name", self.DEFAULT_BACKBONE) if isinstance(ckpt, dict) else self.DEFAULT_BACKBONE
            )
            self._image_size = int(ckpt.get("image_size", 256)) if isinstance(ckpt, dict) else 256
            self._ai_class_index = int(ckpt.get("ai_class_index", 1)) if isinstance(ckpt, dict) else 1

            state = ckpt.get("model_state_dict", ckpt) if isinstance(ckpt, dict) else ckpt
            has_multicrop = any("multi_crop_aggregator" in k for k in state.keys())
            has_crops = (
                int(ckpt.get("num_crops", 5 if has_multicrop else 1))
                if isinstance(ckpt, dict)
                else (5 if has_multicrop else 1)
            )
            has_investigation = any(a.get("key") == "investigation" for a in self.get_arguments())
            if self.device.type == "cpu" and not has_investigation:
                self._num_crops = 1
                self._max_crops = 1
            elif has_investigation:
                self._max_crops = max(1, min(3, has_crops))
                self._num_crops = self._max_crops
            else:
                self._num_crops = has_crops
                self._max_crops = max(1, has_crops)

            model = FvfAresModel(
                backbone_name=backbone_name,
                pretrained=False,
                num_crops=max(1, has_crops),
                use_forensicnext=self.USE_FORENSICNEXT,
                use_genre_branch=self.USE_GENRE_BRANCH,
            )
            clean_state = {
                k: (v.float() if hasattr(v, "is_floating_point") and v.is_floating_point() else v)
                for k, v in state.items()
            }
            model.load_state_dict(clean_state, strict=False)
            model.eval()
            model.to(self.device)

            # Warmup CUDA kernels across single-item and micro-batch sizes
            if self.device.type == "cuda":
                with self.torch.no_grad(), self.torch.amp.autocast(device_type="cuda", dtype=self._amp_dtype):
                    for bsz in (1, self._gpu_micro_batch_size):
                        dummy_g = self.torch.zeros(bsz, 3, self._image_size, self._image_size, device=self.device)
                        if self._num_crops > 1:
                            dummy_n = self.torch.zeros(
                                bsz, self._num_crops, 3, self._image_size, self._image_size, device=self.device
                            )
                        else:
                            dummy_n = dummy_g
                        _ = model(dummy_g, dummy_n)
                self.torch.cuda.synchronize()

            self.model = model
            self.model_path = ckpt_path
            self._is_loaded = True
            val_acc = ckpt.get("val_acc", 0.0) if isinstance(ckpt, dict) else 0.0
            epoch = ckpt.get("epoch", "?") if isinstance(ckpt, dict) else "?"
            self._log(
                f"Loaded {ckpt_path.name} (backbone={backbone_name}, crops={self._num_crops}, "
                f"epoch={epoch}, val_acc={float(val_acc):.4f})"
            )
            return True, None
        except Exception as exc:
            self._log(f"Failed to load {self.MODEL_NAME} PyTorch checkpoint: {exc}")
            return False, f"load_failed: {exc}"

    def unload_model(self) -> None:
        super().unload_model()
        self.model_path = self._configured_model_path

    def load_model(self) -> Tuple[bool, Optional[str]]:
        if self._is_loaded:
            return True, None
        if not self._ensure_imports():
            return False, "import_failed"

        onnx_cands = self._find_onnx_candidates()
        pt_cands = self._find_pt_candidates()
        if not onnx_cands and not pt_cands:
            fallback_name = self.CHECKPOINT_CANDIDATES[-1] if self.CHECKPOINT_CANDIDATES else "checkpoint.pt"
            return False, f"{self.MODEL_NAME} checkpoint not found (place {fallback_name} in native/classifiers/)"

        return self.load_onnx_or_pytorch_with_preference(
            self.torch,
            onnx_cands,
            pt_cands,
            self._try_load_onnx,
            self._load_pytorch_checkpoint,
        )

    def _prepare_pair_gpu(self, img: Any) -> Tuple[Any, Any]:
        """Hardware-adaptive image preprocessor executing directly on target device."""
        s = self._image_size
        np = self.np
        torch = self.torch
        F = self.F

        if getattr(img, "mode", None) != "RGB":
            img = img.convert("RGB")

        arr = np.array(img, dtype=np.uint8, copy=True)
        target_dev = self.device if self.ort_session is None else torch.device("cpu")
        t_u8 = torch.from_numpy(arr).to(target_dev, non_blocking=True)

        x = t_u8.permute(2, 0, 1).unsqueeze(0).to(dtype=torch.float32).div_(255.0)
        _, _, h, w = x.shape

        if h == s and w == s:
            glob_t = x.squeeze(0)
        else:
            glob_t = F.interpolate(
                x, size=(s, s), mode="bicubic", align_corners=False, antialias=True
            ).clamp_(0.0, 1.0).squeeze(0)

        if h < s or w < s:
            pad_h = max(0, s - h)
            pad_w = max(0, s - w)
            pad_mode = "reflect" if (h > pad_h and w > pad_w) else "replicate"
            x = F.pad(x, (0, pad_w, 0, pad_h), mode=pad_mode)
            _, _, h, w = x.shape

        max_y = max(0, h - s)
        max_x = max(0, w - s)
        mid_y = max_y // 2
        mid_x = max_x // 2

        effective_crops = self._resolve_effective_crops()
        if effective_crops <= 1:
            crop_t = x[0, :, mid_y : mid_y + s, mid_x : mid_x + s]
            return glob_t.contiguous(), crop_t.contiguous()

        if effective_crops == 3:
            coords = [
                (mid_y, mid_x),
                (0, 0),
                (0, mid_x),
            ]
        else:
            coords = [
                (mid_y, mid_x),
                (0, 0),
                (max_y, max_x),
                (0, mid_x),
                (mid_y, max_x),
            ][: effective_crops]

        crops = [x[0, :, top : top + s, left : left + s] for top, left in coords]
        crops_t = torch.stack(crops, dim=0)
        return glob_t.contiguous(), crops_t.contiguous()

    def _resolve_effective_crops(self) -> int:
        if BaseClassifier.is_native_windows_arm64():
            return 3
        inv = self._active_args.get("investigation")
        if inv == "fast":
            return 1
        if inv == "full":
            return max(1, self._max_crops)
        return max(1, self._num_crops)

    def preprocess_batch(self, inputs: List[Any], modality: str) -> Tuple[Any, List[int]]:
        if modality != "image" or not self._is_loaded:
            return None, []

        if self._arm64_np_mode or self.torch is None:
            np = self.np
            global_list = []
            native_list = []
            valid_indices: List[int] = []
            for idx, item in enumerate(inputs):
                try:
                    if item is None:
                        continue
                    glob_np, crop_np = self._prepare_pair_np(item, self._image_size)
                    global_list.append(glob_np)
                    native_list.append(crop_np)
                    valid_indices.append(idx)
                except Exception as exc:
                    self._log(f"Preprocess failed on image {idx}: {exc}")
                    continue
            if not valid_indices:
                return None, []
            return {
                "global_rgb": np.stack(global_list, axis=0).astype(np.float32),
                "native_rgb": np.stack(native_list, axis=0).astype(np.float32),
            }, valid_indices

        global_list = []
        native_list = []
        valid_indices: List[int] = []

        with self.torch.no_grad():
            for idx, item in enumerate(inputs):
                try:
                    if item is None:
                        continue
                    glob_t, crop_t = self._prepare_pair_gpu(item)
                    global_list.append(glob_t)
                    native_list.append(crop_t)
                    valid_indices.append(idx)
                except Exception as exc:
                    self._log(f"Preprocess failed on image {idx}: {exc}")
                    continue

            if not valid_indices:
                return None, []

            glob_batch = self.torch.stack(global_list, dim=0)
            nat_batch = self.torch.stack(native_list, dim=0)

        return {"global_rgb": glob_batch, "native_rgb": nat_batch}, valid_indices

    def _get_extractor(self) -> Any:
        if self._extractor is None:
            if self._arm64_np_mode or self.torch is None:
                self._extractor = self._extractor_np_cls(standardize_forensic=True)
            else:
                try:
                    from ._heimdall_arch import ForensicChannelExtractor24
                except Exception:
                    from _heimdall_arch import ForensicChannelExtractor24
                self._extractor = ForensicChannelExtractor24(standardize_forensic=True)
                self._extractor.eval()
        return self._extractor

    def _run_ort_session_batch(self, feed_dict: Dict[str, Any], n_total: int) -> Any:
        inps = self.ort_session.get_inputs()
        is_static_b1 = bool(
            n_total > 1
            and inps
            and len(getattr(inps[0], "shape", ())) >= 1
            and inps[0].shape[0] == 1
        )
        if not is_static_b1:
            return self.ort_session.run(None, feed_dict)[0]
        chunks = []
        for i in range(n_total):
            sub_feed = {k: v[i : i + 1] for k, v in feed_dict.items()}
            chunks.append(self.ort_session.run(None, sub_feed)[0])
        return self.np.concatenate(chunks, axis=0)

    def classify_batch(self, batch_tensor: Any) -> List[float]:
        if not self._is_loaded or batch_tensor is None:
            return []

        glob_rgb = batch_tensor["global_rgb"]
        nat_rgb = batch_tensor["native_rgb"]
        n_total = int(glob_rgb.shape[0])

        try:
            if self.ort_session is not None:
                try:
                    input_names = [inp.name for inp in self.ort_session.get_inputs()]
                    feed_dict: Dict[str, Any] = {}
                    if "global_rgb" in input_names:
                        if hasattr(glob_rgb, "cpu"):
                            feed_dict["global_rgb"] = glob_rgb.cpu().numpy().astype(self.np.float32)
                        else:
                            feed_dict["global_rgb"] = self.np.asarray(glob_rgb, dtype=self.np.float32)

                    if "forensic_3crops_24ch" in input_names:
                        if self._arm64_np_mode or self.torch is None:
                            b, k, c, h, w = nat_rgb.shape
                            flat_crops = nat_rgb.reshape(b * k, c, h, w)
                            ch24 = self._get_extractor()(flat_crops).reshape(b, k, 24, h, w)
                            feed_dict["forensic_3crops_24ch"] = self.np.asarray(ch24, dtype=self.np.float32)
                        else:
                            with self.torch.no_grad():
                                if nat_rgb.dim() == 5:
                                    b, k, c, h, w = nat_rgb.shape
                                    flat_crops = nat_rgb.reshape(b * k, c, h, w)
                                    ch24_flat = self._get_extractor()(flat_crops)
                                    ch24 = ch24_flat.reshape(b, k, 24, h, w)
                                else:
                                    ch24_single = self._get_extractor()(nat_rgb).unsqueeze(1)
                                    ch24 = ch24_single if self._onnx_dynamic_crops else ch24_single.repeat(1, 3, 1, 1, 1)
                            feed_dict["forensic_3crops_24ch"] = ch24.cpu().numpy().astype(self.np.float32)
                    elif "forensic_24ch" in input_names:
                        if self._arm64_np_mode or self.torch is None:
                            crop_single = nat_rgb[:, 0] if nat_rgb.ndim == 5 else nat_rgb
                            ch24 = self._get_extractor()(crop_single)
                            feed_dict["forensic_24ch"] = self.np.asarray(ch24, dtype=self.np.float32)
                        else:
                            with self.torch.no_grad():
                                crop_single = nat_rgb[:, 0] if nat_rgb.dim() == 5 else nat_rgb
                                ch24 = self._get_extractor()(crop_single)
                            feed_dict["forensic_24ch"] = ch24.cpu().numpy().astype(self.np.float32)
                    elif "native_rgb" in input_names:
                        if hasattr(nat_rgb, "cpu"):
                            feed_dict["native_rgb"] = nat_rgb.cpu().numpy().astype(self.np.float32)
                        else:
                            feed_dict["native_rgb"] = self.np.asarray(nat_rgb, dtype=self.np.float32)

                    try:
                        logits_np = self._run_ort_session_batch(feed_dict, n_total)
                    except Exception as run_exc:
                        active_ep = self.ort_session.get_providers()[0]
                        if active_ep != "CPUExecutionProvider" and self.model_path and str(self.model_path).lower().endswith(".onnx"):
                            self._log(f"ONNX runtime {active_ep} failed ({run_exc}); switching to CPUExecutionProvider")
                            self.ort_session = self._create_verified_onnx_session(
                                Path(self.model_path), ["CPUExecutionProvider"], None
                            )
                            self._device_info = {
                                "device": "CPUExecutionProvider",
                                "name": "ONNX Runtime (CPUExecutionProvider)",
                                "backend": "CPU",
                            }
                            logits_np = self._run_ort_session_batch(feed_dict, n_total)
                        else:
                            raise

                    if self.torch is None:
                        return BaseClassifier.softmax_class_probs_np(logits_np, self._ai_class_index)
                    logits = self.torch.from_numpy(logits_np)
                    probs = self.torch.softmax(logits, dim=-1)[:, self._ai_class_index]
                    return [float(x) for x in probs.tolist()]
                except Exception as ort_exc:
                    if self.torch is None:
                        raise
                    pt_cands = self._find_pt_candidates()
                    if not pt_cands:
                        raise
                    self._log(f"ONNX inference failed ({ort_exc}); falling back to PyTorch {pt_cands[0].name}")
                    self.ort_session = None
                    ok, _ = self._load_pytorch_checkpoint(pt_cands[0])
                    if not ok:
                        raise
                    glob_rgb = glob_rgb.to(self.device)
                    nat_rgb = nat_rgb.to(self.device)
                    if nat_rgb.dim() == 5 and self._num_crops == 1:
                        nat_rgb = nat_rgb[:, 0]

            all_probs: List[float] = []
            mb = max(1, self._gpu_micro_batch_size)
            with self.torch.no_grad():
                for start in range(0, n_total, mb):
                    end = min(start + mb, n_total)
                    g_sub = glob_rgb[start:end]
                    n_sub = nat_rgb[start:end]
                    if self._use_fp16 and self.device.type == "cuda":
                        with self.torch.amp.autocast(device_type="cuda", dtype=self._amp_dtype):
                            logits = self.model(g_sub, n_sub)
                    else:
                        logits = self.model(g_sub, n_sub)
                    probs = self.torch.softmax(logits.float(), dim=-1)[:, self._ai_class_index]
                    all_probs.extend(float(x) for x in probs.detach().cpu().tolist())

            return all_probs
        except Exception as exc:
            self._log(f"Inference failed: {exc}")
            return [-1.0] * n_total
