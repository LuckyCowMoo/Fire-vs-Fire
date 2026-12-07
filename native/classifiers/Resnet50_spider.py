"""ResNet-50 spider detector classifier.

This module is intentionally self-contained so it can be auto-discovered by
the classifier registry without depending on any other classifier files.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple
import sys

try:
    from .base_classifier import BaseClassifier
except Exception:  # pragma: no cover
    import importlib.util

    _base_path = Path(__file__).resolve().parent / "base_classifier.py"
    _spec = importlib.util.spec_from_file_location("classifier_base", str(_base_path))
    if _spec is None or _spec.loader is None:
        raise ImportError("Could not load base_classifier")
    _mod = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_mod)
    BaseClassifier = _mod.BaseClassifier


class ResNet50SpiderClassifier(BaseClassifier):
    """ResNet-50 image classifier for spider detection."""

    def __init__(self, model_path: Optional[Path] = None):
        super().__init__(model_path)
        self._configured_model_path = model_path

        self.torch = None
        self.nn = None
        self.models = None
        self.transforms = None
        self.Image = None
        self.np = None
        self._arm64_np_mode: bool = False
        self._SpiderResNet50 = None

        self._preprocess = None
        self.ort_session = None
        self._device_info: Dict[str, Any] = {
            "device": "unknown",
            "name": "Not loaded",
            "backend": "N/A",
        }
        self.model_path = model_path

    def _log(self, message: str) -> None:
        try:
            print(message, file=sys.stderr, flush=True)
        except Exception:
            pass

    def _ensure_imports(self) -> bool:
        if self._arm64_np_mode and self.np is not None:
            return True
        if self.torch is not None:
            return True

        if BaseClassifier.is_native_windows_arm64():
            try:
                import numpy as np
                from PIL import Image

                self.np = np
                self.Image = Image
                self._arm64_np_mode = True
                mean = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape(3, 1, 1)
                std = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape(3, 1, 1)

                def _np_preprocess(pil_img: Any) -> Any:
                    resized = pil_img.resize((224, 224), Image.Resampling.BILINEAR)
                    arr = np.asarray(resized, dtype=np.float32) / np.float32(255.0)
                    chw = np.transpose(arr, (2, 0, 1))
                    return np.ascontiguousarray((chw - mean) / std, dtype=np.float32)

                self._preprocess = _np_preprocess
                return True
            except Exception as exc:
                self._log(f"[ResNet50Spider] Failed to import ARM64 NumPy libraries: {exc}")
                return False

        try:
            import torch
            import torch.nn as nn
            from torchvision import models, transforms
            from PIL import Image

            self.torch = torch
            self.nn = nn
            self.models = models
            self.transforms = transforms
            self.Image = Image

            class SpiderResNet50(self.nn.Module):
                def __init__(self, models_mod, nn_mod):
                    super().__init__()
                    self.backbone = models_mod.resnet50(weights=None)
                    self.backbone.fc = nn_mod.Identity()
                    self.head = nn_mod.Sequential(
                        nn_mod.Dropout(p=0.2),
                        nn_mod.Linear(2048, 2),
                    )

                def forward(self, x):
                    x = self.backbone(x)
                    return self.head(x)

            self._SpiderResNet50 = SpiderResNet50
            self._preprocess = transforms.Compose([
                transforms.Resize((224, 224)),
                transforms.ToTensor(),
                transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
            ])
            return True
        except Exception as exc:
            self._log(f"[ResNet50Spider] Failed to import libraries: {exc}")
            return False

    def _find_onnx_candidates(self) -> List[Path]:
        if self._configured_model_path is not None:
            mp = Path(self._configured_model_path)
            if mp.suffix.lower() == ".onnx" and mp.is_file():
                return [mp]
        candidates: List[Path] = []
        seen: Set[Path] = set()
        search_dirs: List[Path] = []
        if self.model_path:
            mp = Path(self.model_path)
            if mp.suffix.lower() == ".onnx" and mp.is_file():
                candidates.append(mp)
                seen.add(mp.resolve())
            search_dirs.append(mp.parent)
        search_dirs.append(Path(__file__).resolve().parent)
        for base_dir in search_dirs:
            names = [
                "spider_detector_resnet50_int8.onnx",
                "spider_detector_resnet50.onnx",
            ]
            if BaseClassifier.is_native_windows_arm64():
                names = [
                    "spider_detector_resnet50_qnn_ctx.onnx",
                    "spider_detector_resnet50_qnn_qdq.onnx",
                    "spider_detector_resnet50_qnn_fp16.onnx",
                ] + names
            for fname in names:
                cand = base_dir / fname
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
                candidates.append(mp)
                seen.add(mp.resolve())
        here = Path(__file__).resolve().parent
        pt_cand = here / "spider_detector_resnet50.pt"
        if pt_cand.is_file() and pt_cand.resolve() not in seen:
            candidates.append(pt_cand)
            seen.add(pt_cand.resolve())
        return candidates

    def _find_checkpoint(self) -> Optional[Path]:
        if self.model_path and Path(self.model_path).exists():
            return Path(self.model_path)
        onnx_cands = self._find_onnx_candidates()
        if onnx_cands:
            return onnx_cands[0]
        pt_cands = self._find_pt_candidates()
        if pt_cands:
            return pt_cands[0]
        return None

    def _create_verified_onnx_session(
        self, onnx_path: Path, providers: List[str], opts: Optional[List[Dict[str, Any]]] = None
    ) -> Any:
        import numpy as np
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

        inp_name = session.get_inputs()[0].name
        session.run(None, {inp_name: np.zeros((1, 3, 224, 224), dtype=np.float32)})
        return session

    def _try_load_onnx(self, onnx_path: Path, allow_cpu_fallback: bool = True) -> bool:
        try:
            BaseClassifier.ensure_cuda_dll_paths()
            import onnxruntime as ort

            chosen = BaseClassifier.select_onnx_providers(onnx_path, ort, allow_cpu_fallback=allow_cpu_fallback)
            if not chosen:
                return False
            opts = BaseClassifier.get_onnx_provider_options(chosen)
            try:
                self.ort_session = self._create_verified_onnx_session(onnx_path, chosen, opts)
            except Exception as ep_exc:
                if allow_cpu_fallback and chosen != ["CPUExecutionProvider"]:
                    self._log(f"ONNX provider {chosen} failed ({ep_exc}); retrying CPUExecutionProvider")
                    self.ort_session = self._create_verified_onnx_session(
                        onnx_path, ["CPUExecutionProvider"], None
                    )
                else:
                    raise

            active_ep = self.ort_session.get_providers()[0]
            self.device = self.torch.device("cpu") if self.torch is not None else "cpu"
            self._device_info = {
                "device": active_ep,
                "name": f"ONNX Runtime ({active_ep})",
                "backend": active_ep.replace("ExecutionProvider", ""),
            }
            self.model_path = onnx_path
            self._is_loaded = True
            self._log(f"Loaded ONNX model {onnx_path.name} via {active_ep}")
            return True
        except Exception as exc:
            self.ort_session = None
            self._log(f"ONNX load skipped/failed ({exc}); falling back to PyTorch")
            return False

    def _setup_device(self) -> None:
        # 1. NVIDIA CUDA first
        if self.torch.cuda.is_available():
            self.device = self.torch.device("cuda")
            try:
                device_name = self.torch.cuda.get_device_name(0)
            except Exception:
                device_name = "CUDA GPU"
            self._device_info = {
                "device": "cuda",
                "name": device_name,
                "backend": "CUDA",
            }
            self._log(f"[ResNet50Spider] Using GPU: {device_name} (CUDA)")
            return

        # 2. Apple Silicon MPS
        if hasattr(self.torch.backends, "mps") and self.torch.backends.mps.is_available():
            try:
                self.device = self.torch.device("mps")
                self._device_info = {
                    "device": "mps",
                    "name": "Apple Silicon (Metal/ANE)",
                    "backend": "MPS",
                }
                self._log("[ResNet50Spider] Using Apple Silicon GPU/ANE (MPS)")
                return
            except Exception:
                pass

        # 3. DirectML (AMD/Intel GPU & Windows NPU)
        try:
            import torch_directml
            self.device = torch_directml.device()
            try:
                device_name = torch_directml.device_name(0)
            except Exception:
                device_name = "DirectML GPU"
            self._device_info = {
                "device": "privateuseone:0",
                "name": device_name,
                "backend": "DirectML",
            }
            self._log(f"[ResNet50Spider] Using GPU: {device_name} (DirectML)")
            return
        except Exception:
            pass

        # 4. Multithreaded CPU fallback
        self.device = self.torch.device("cpu")
        try:
            import os
            self.torch.set_num_threads(min(8, os.cpu_count() or 4))
        except Exception:
            pass
        self._device_info = {
            "device": "cpu",
            "name": "CPU (Multithreaded)",
            "backend": "CPU",
        }
        self._log("[ResNet50Spider] Using CPU")

    def get_supported_modalities(self) -> Set[str]:
        return {"image"}

    def _load_pytorch_checkpoint(self, pt_path: Path) -> Tuple[bool, Optional[str]]:
        self.model_path = pt_path
        try:
            self._setup_device()

            model = self._SpiderResNet50(self.models, self.nn)

            checkpoint = self.torch.load(self.model_path, map_location="cpu", weights_only=False)
            if isinstance(checkpoint, dict):
                if "model_state_dict" in checkpoint:
                    state = checkpoint["model_state_dict"]
                elif "state_dict" in checkpoint:
                    state = checkpoint["state_dict"]
                else:
                    state = checkpoint
            else:
                state = checkpoint

            if isinstance(state, dict) and state:
                if all(isinstance(k, str) and k.startswith("module.") for k in state.keys()):
                    state = {k.split("module.", 1)[1]: v for k, v in state.items()}
                if all(isinstance(k, str) and k.startswith("backbone.") for k in state.keys()):
                    state = {k.split("backbone.", 1)[1]: v for k, v in state.items()}

            model.load_state_dict(state, strict=False)
            model.eval()
            model = model.to(self.device)

            self.model = model
            self._is_loaded = True
            self._log(f"[ResNet50Spider] Loaded PyTorch model from: {self.model_path}")
            return True, None
        except Exception as exc:
            self._log(f"[ResNet50Spider] Failed to load model: {exc}")
            return False, "load_failed"

    def load_model(self) -> Tuple[bool, Optional[str]]:
        if self._is_loaded:
            return True, None

        if not self._ensure_imports():
            return False, "import_failed"

        onnx_cands = self._find_onnx_candidates()
        pt_cands = self._find_pt_candidates()
        if not onnx_cands and not pt_cands:
            return False, "Spider ResNet-50 checkpoint not found"

        return self.load_onnx_or_pytorch_with_preference(
            self.torch,
            onnx_cands,
            pt_cands,
            self._try_load_onnx,
            self._load_pytorch_checkpoint,
        )

    def preprocess_batch(self, inputs: List[Any], modality: str) -> Tuple[Any, List[int]]:
        if modality != "image":
            return None, []

        if not self._is_loaded or self._preprocess is None:
            return None, []

        valid_tensors = []
        valid_indices: List[int] = []

        for idx, item in enumerate(inputs):
            try:
                if isinstance(item, self.Image.Image):
                    image = item.convert("RGB")
                else:
                    image = self.Image.open(item).convert("RGB")
                tensor = self._preprocess(image)
                valid_tensors.append(tensor)
                valid_indices.append(idx)
            except Exception:
                continue

        if not valid_tensors:
            return None, []

        if self._arm64_np_mode or self.torch is None:
            return self.np.stack(valid_tensors, axis=0).astype(self.np.float32), valid_indices

        target_dev = self.device if (self.ort_session is None and self.device is not None) else self.torch.device("cpu")
        batch_tensor = self.torch.stack(valid_tensors).to(target_dev)
        return batch_tensor, valid_indices

    def _run_spider_ort(self, inp_name: str, inp_np: Any) -> Any:
        inps = self.ort_session.get_inputs()
        if inp_np.shape[0] > 1 and inps and len(getattr(inps[0], "shape", ())) >= 1 and inps[0].shape[0] == 1:
            import numpy as np

            return np.concatenate(
                [self.ort_session.run(None, {inp_name: inp_np[i : i + 1]})[0] for i in range(inp_np.shape[0])],
                axis=0,
            )
        return self.ort_session.run(None, {inp_name: inp_np})[0]

    def classify_batch(self, batch_tensor: Any) -> List[float]:
        if not self._is_loaded or batch_tensor is None:
            return []

        try:
            if self.ort_session is not None:
                try:
                    inp_name = self.ort_session.get_inputs()[0].name
                    inp_np = batch_tensor.cpu().numpy() if hasattr(batch_tensor, "cpu") else batch_tensor
                    try:
                        logits_np = self._run_spider_ort(inp_name, inp_np)
                    except Exception as run_exc:
                        active_ep = self.ort_session.get_providers()[0]
                        if active_ep != "CPUExecutionProvider" and self.model_path and str(self.model_path).lower().endswith(".onnx"):
                            self._log(f"[ResNet50Spider] ONNX {active_ep} failed ({run_exc}); switching to CPUExecutionProvider")
                            self.ort_session = self._create_verified_onnx_session(
                                Path(self.model_path), ["CPUExecutionProvider"], None
                            )
                            self._device_info = {
                                "device": "CPUExecutionProvider",
                                "name": "ONNX Runtime (CPUExecutionProvider)",
                                "backend": "CPU",
                            }
                            logits_np = self._run_spider_ort(inp_name, inp_np)
                        else:
                            raise
                    if self.torch is None:
                        return BaseClassifier.softmax_class_probs_np(logits_np, 1)
                    logits_t = self.torch.from_numpy(logits_np)
                    probs = self.torch.softmax(logits_t, dim=1)
                    return [float(s) for s in probs[:, 1].tolist()]
                except Exception as ort_exc:
                    if self.torch is None:
                        raise
                    pt_cands = self._find_pt_candidates()
                    if not pt_cands:
                        raise
                    self._log(f"[ResNet50Spider] ONNX failed ({ort_exc}); falling back to PyTorch {pt_cands[0].name}")
                    self.ort_session = None
                    ok, _ = self._load_pytorch_checkpoint(pt_cands[0])
                    if not ok:
                        raise
                    batch_tensor = batch_tensor.to(self.device)

            with self.torch.no_grad():
                logits = self.model(batch_tensor)
                probs = self.torch.softmax(logits, dim=1)

            spider_probs = probs[:, 1].detach().cpu().numpy()
            return [float(score) for score in spider_probs]
        except Exception as exc:
            self._log(f"[ResNet50Spider] Inference failed: {exc}")
            return [-1.0] * batch_tensor.shape[0]

    def get_device_info(self) -> Dict[str, Any]:
        if not self._is_loaded:
            return {"device": "unknown", "name": "Not loaded", "backend": "N/A"}
        return self._device_info

    def get_model_name(self) -> str:
        return "ResNet50 Spider"
    
    
    def get_label(self) -> str:
        return "Spider"


if __name__ == "__main__":
    from PIL import Image

    print("Instantiating classifier...")
    c = ResNet50SpiderClassifier()
    print("Using model file:", c.model_path)
    success, err = c.load_model()
    print("Load result:", success, err)
    if success:
        print("Device info:", c.get_device_info())
        sample_image = Path("spider_dataset/spiders/spider_000000.jpg")
        if sample_image.exists():
            print("Opening sample image:", sample_image)
            img = Image.open(sample_image).convert("RGB")
            print("Running inference...")
            scores = c.process_batch([img], "image")
            print("Scores:", scores)
        else:
            print("Sample image not found, skipping inference test.")