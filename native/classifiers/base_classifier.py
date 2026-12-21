"""
Base classifier interface for modular content classification and AI detection.

All classifiers placed in native/classifiers/ must inherit from BaseClassifier
to be automatically discovered, registered, and managed by the Native Host.

Supports multi-modal pipelines:
- 'image': PIL Image objects
- 'text': Text strings / token sequences
- 'audio': Audio waveforms / spectrograms
- 'video': Video frames / streams

CORE CONTRACT:
=============
To integrate with the orchestrator, implement the 6 abstract methods:
1. get_supported_modalities() -> Set[str]
   Return supported modalities (e.g. {'image'}, {'text'}).
2. load_model() -> tuple[bool, Optional[str]]
   Initialize your model / engine. Return (True, None) on success or (False, "reason") on failure.
   Set self._is_loaded = True when ready.
3. preprocess_batch(inputs, modality) -> tuple[Any, List[int]]
   Transform raw inputs into model input format.
   Return (batch_tensor, valid_indices) where valid_indices maps batch items back to inputs.
4. classify_batch(batch_tensor) -> List[float]
   Execute inference. Return a list of float scores in [0.0, 1.0] matching batch size,
   or -1.0 for processing errors.
5. get_device_info() -> Dict[str, Any]
   Diagnostic metadata for the extension UI (e.g. {'device': 'cuda', 'name': 'NVIDIA RTX 4080'}).
6. get_model_name() -> str
   Human-readable model name (e.g. 'FvF Heimdall 04').

OPTIONAL EXTENSIONS:
====================
- get_label() -> str:
  Badge text shown in the browser UI (e.g. "AI generated", "Spider", "Deepfake").
  Defaults to "AI generated".
- get_suggested_threshold() -> Optional[float]:
  Optional default threshold in [0.0, 1.0] (e.g. 0.50 or 0.75) used when creating
  a new category with this classifier. Defaults to None (UI uses 75%).
- REQUIRED_PACKAGES: List[str]:
  PyPI packages needed by this classifier (e.g. ["onnxruntime-directml>=1.18.0"]).
  The Native Host checks these on load and can auto-install missing packages.
- unload_model():
  Called when freeing resources/VRAM during inactivity or modality switches.

CRITICAL PROTOCOL RULE:
=======================
Never use print() or write to sys.stdout!
The browser extension communicates with the Native Host via binary length-prefixed
JSON on stdout. Any raw stdout output corrupts the protocol framing.
Always use self._log_to_stderr() or print(..., file=sys.stderr) for debug logging.
"""

from abc import ABC, abstractmethod
from typing import List, Dict, Any, Optional, Set, Tuple
from pathlib import Path
import os
import platform
import sys


class BaseClassifier(ABC):
    REQUIRED_PACKAGES: List[str] = []
    ARGUMENTS: List[Dict[str, Any]] = []
    _is_snapdragon_cached: Optional[bool] = None

    @classmethod
    def is_snapdragon_system(cls) -> bool:
        """Return True on Qualcomm Snapdragon / Windows-on-ARM NPU devices only."""
        if cls._is_snapdragon_cached is not None:
            return cls._is_snapdragon_cached
        detected = False
        try:
            if sys.platform == "win32":
                mach = (platform.machine() or os.environ.get("PROCESSOR_ARCHITECTURE") or "").strip().lower()
                proc = f"{platform.processor()} {os.environ.get('PROCESSOR_IDENTIFIER', '')}".lower()
                if mach in ("arm64", "aarch64") or "snapdragon" in proc or "qualcomm" in proc:
                    detected = True
                elif "onnxruntime" in sys.modules:
                    ort_mod = sys.modules["onnxruntime"]
                    if "QNNExecutionProvider" in (ort_mod.get_available_providers() or ()):
                        detected = True
        except Exception:
            detected = False
        cls._is_snapdragon_cached = detected
        return detected

    @staticmethod
    def is_native_windows_arm64() -> bool:
        """Return True only when running inside a native Windows ARM64 Python process."""
        return sys.platform == "win32" and (platform.machine() or "").strip().lower() in ("arm64", "aarch64")

    @staticmethod
    def is_qnn_compatible_onnx(onnx_path: Path) -> bool:
        """Return True if an ONNX graph is eligible for Hexagon NPU QNN execution."""
        stem = Path(onnx_path).stem.lower()
        if "int8" in stem and "qdq" not in stem and "qnn" not in stem:
            return False
        return True

    @staticmethod
    def softmax_class_probs_np(logits: Any, class_index: int = 1) -> List[float]:
        """Compute softmax probabilities for `class_index` in float64 NumPy without PyTorch."""
        import numpy as np

        arr = np.asarray(logits, dtype=np.float64)
        if arr.ndim == 1:
            arr = arr[None, :]
        shifted = arr - np.max(arr, axis=-1, keepdims=True)
        exp_arr = np.exp(shifted)
        probs = exp_arr / np.sum(exp_arr, axis=-1, keepdims=True)
        return [float(x) for x in probs[:, class_index].tolist()]
    
    def __init__(self, model_path: Optional[Path] = None):
        """
        Initialize the classifier.
        
        Args:
            model_path: Optional path to model weights. If None, uses default.
        """
        self.model_path = model_path
        self.model = None
        self.device = None
        self._is_loaded = False
        self._active_args: Dict[str, Any] = {}
    
    @abstractmethod
    def get_supported_modalities(self) -> Set[str]:
        """
        Get modalities this classifier supports.
        
        Returns:
            Set of modalities (e.g., {'image'}, {'text'}, {'image', 'text'})
        """
        pass
    
    @abstractmethod
    def load_model(self) -> tuple[bool, Optional[str]]:
        """
        Load the model weights and prepare for inference.
        
        Returns:
            Tuple of (success: bool, error_reason: Optional[str])
            - (True, None) if successful
            - (False, "error_reason") if failed
        """
        pass
    
    @abstractmethod
    def preprocess_batch(self, inputs: List[Any], modality: str) -> tuple[Any, List[int]]:
        """
        Preprocess a batch of inputs for inference.
        
        Args:
            inputs: List of inputs (PIL Images, text strings, audio data, etc.)
            modality: Type of input ('image', 'text', 'audio', 'video')
        
        Returns:
            Tuple of (batch_tensor, valid_indices)
            - batch_tensor: Preprocessed tensor ready for model (e.g., torch.Tensor)
            - valid_indices: Indices of successfully preprocessed inputs
        """
        pass
    
    @abstractmethod
    def classify_batch(self, batch_tensor: Any) -> List[float]:
        """
        Run inference on a preprocessed batch.
        
        Args:
            batch_tensor: Preprocessed batch from preprocess_batch()
        
        Returns:
            List of scores in [0.0, 1.0] range where:
            - 1.0 = definitely AI-generated
            - 0.0 = definitely real/human-made
            - -1.0 = classification error
        """
        pass
    
    @abstractmethod
    def get_device_info(self) -> Dict[str, Any]:
        """
        Get information about the device being used for inference.
        
        Returns:
            Dict with keys:
            - 'device': str (e.g., 'cuda', 'cpu', 'privateuseone:0')
            - 'name': str (e.g., 'AMD Radeon RX 7900 XTX')
            - 'backend': str (e.g., 'DirectML', 'CUDA', 'CPU')
        """
        pass
    
    @abstractmethod
    def get_model_name(self) -> str:
        """
        Get a human-readable name for this classifier.
        
        Returns:
            Model name (e.g., 'ResNet50-FFT', 'EfficientNet-B3')
        """
        pass

    def get_label(self) -> str:
        """
        Get the human-readable badge label for this classifier.

        Returns:
            Label shown in the UI badge (e.g., 'AI generated', 'Spider').
            Override this in subclasses to provide a more specific label.

        Notes:
            This is optional. Existing classifiers inherit the default label
            without needing any code changes.
        """
        return "AI generated"

    def get_suggested_threshold(self) -> Optional[float]:
        """
        Get the suggested detection threshold in [0.0, 1.0] when creating a
        new category with this classifier.

        Returns:
            Float in [0.0, 1.0] (e.g., 0.50 for 50%, 0.75 for 75%), or None
            if no suggestion is provided (the UI defaults to 0.75 / 75%).
        """
        return None

    def get_arguments(self) -> List[Dict[str, Any]]:
        """Return optional configurable UI arguments declared by this classifier."""
        raw = getattr(self, "ARGUMENTS", None)
        if not isinstance(raw, (list, tuple)):
            return []
        supported_types = {"slider", "toggle", "text", "dropdown"}
        out: List[Dict[str, Any]] = []
        for entry in raw:
            if not isinstance(entry, dict):
                continue
            key = str(entry.get("key") or "").strip()
            atype = str(entry.get("type") or "").strip().lower()
            if not key or atype not in supported_types:
                continue
            item: Dict[str, Any] = {
                "key": key,
                "label": str(entry.get("label") or key),
                "type": atype,
            }
            if atype == "slider":
                min_v = entry.get("min", 0)
                max_v = entry.get("max", 1)
                step_v = entry.get("step", 1)
                default_v = entry.get("default", min_v)
                item["min"] = min_v
                item["max"] = max_v
                item["step"] = step_v
                item["default"] = default_v
                if entry.get("unit") is not None:
                    item["unit"] = str(entry.get("unit"))
            elif atype == "toggle":
                item["default"] = bool(entry.get("default", False))
            elif atype == "text":
                item["default"] = str(entry.get("default", ""))
                if entry.get("placeholder") is not None:
                    item["placeholder"] = str(entry.get("placeholder"))
            elif atype == "dropdown":
                opts: List[Dict[str, str]] = []
                for opt in entry.get("options") or []:
                    if isinstance(opt, dict):
                        ov = str(opt.get("value") if opt.get("value") is not None else "")
                        ol = str(opt.get("label") or ov)
                        if ov:
                            opts.append({"value": ov, "label": ol})
                    elif isinstance(opt, str) and opt:
                        opts.append({"value": opt, "label": opt})
                item["options"] = opts
                default_v = entry.get("default")
                valid_vals = [o["value"] for o in opts]
                if default_v is not None and str(default_v) in valid_vals:
                    item["default"] = str(default_v)
                else:
                    item["default"] = valid_vals[0] if valid_vals else ""
            out.append(item)
        return out

    def get_default_arguments(self) -> Dict[str, Any]:
        """Return default key/value map for all declared classifier arguments."""
        return {arg["key"]: arg.get("default") for arg in self.get_arguments() if arg.get("key")}

    def normalize_arguments(self, raw_args: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        """Validate and coerce `raw_args` against declared argument definitions."""
        schema = self.get_arguments()
        if not schema:
            return {}
        incoming = raw_args if isinstance(raw_args, dict) else {}
        normalized: Dict[str, Any] = {}
        for arg in schema:
            key = arg["key"]
            atype = arg["type"]
            val = incoming.get(key, arg.get("default"))
            if atype == "slider":
                min_v = float(arg.get("min", 0))
                max_v = float(arg.get("max", 1))
                if max_v < min_v:
                    min_v, max_v = max_v, min_v
                try:
                    num = float(val)
                except (TypeError, ValueError):
                    num = float(arg.get("default", min_v))
                clamped = max(min_v, min(max_v, num))
                step_raw = arg.get("step", 1)
                default_raw = arg.get("default", min_v)
                is_int_schema = (
                    isinstance(arg.get("min", 0), int)
                    and isinstance(arg.get("max", 1), int)
                    and isinstance(step_raw, int)
                    and isinstance(default_raw, int)
                )
                normalized[key] = int(round(clamped)) if is_int_schema else clamped
            elif atype == "toggle":
                if isinstance(val, str):
                    normalized[key] = val.strip().lower() in ("1", "true", "yes", "on")
                else:
                    normalized[key] = bool(val)
            elif atype == "text":
                normalized[key] = "" if val is None else str(val)
            elif atype == "dropdown":
                valid_vals = [str(opt["value"]) for opt in arg.get("options", [])]
                str_val = "" if val is None else str(val)
                if str_val in valid_vals:
                    normalized[key] = str_val
                else:
                    normalized[key] = str(arg.get("default", ""))
        return normalized

    def set_runtime_arguments(self, raw_args: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        """Apply validated runtime arguments for upcoming inference calls."""
        self._active_args = self.normalize_arguments(raw_args)
        self.on_arguments_changed(self._active_args)
        return self._active_args

    def on_arguments_changed(self, args: Dict[str, Any]) -> None:
        """Optional hook called whenever runtime arguments are updated."""
        return None
    
    def is_loaded(self) -> bool:
        """Check if model is loaded and ready for inference."""
        return self._is_loaded
    
    def unload_model(self):
        """
        Unload model from memory (for lazy loading).
        Override this method if you need custom cleanup.
        """
        self.model = None
        if hasattr(self, "ort_session"):
            self.ort_session = None
        self._is_loaded = False
        try:
            import gc
            gc.collect()
            import torch
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
            elif hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
                torch.mps.empty_cache()
        except Exception:
            pass
    
    def process_batch(self, inputs: List[Any], modality: str) -> List[float]:
        """
        Convenience method that combines preprocessing and classification.
        
        Args:
            inputs: List of inputs (PIL Images, text strings, audio data, etc.)
            modality: Type of input ('image', 'text', 'audio', 'video')
        
        Returns:
            List of scores (same length as input items)
            Returns -1.0 for items that failed preprocessing or if model loading fails
        """
        if not self.is_loaded():
            success, error = self.load_model()
            if not success:
                return [-1.0] * len(inputs)
        
        batch_tensor, valid_indices = self.preprocess_batch(inputs, modality)
        
        if not valid_indices:
            return [-1.0] * len(inputs)
        
        scores = self.classify_batch(batch_tensor)
        
        # Fill in results, marking failed inputs as -1.0
        results = [-1.0] * len(inputs)
        for idx, score in zip(valid_indices, scores):
            results[idx] = score
        
        return results

    def process_item(self, item_input: Any, modality: str, args: Optional[Dict[str, Any]] = None) -> float:
        """
        Convenience method for single-item inference (preprocess + classify 1 item).
        Subclasses may override this if they have a specialized single-item path,
        otherwise it delegates cleanly to process_batch([item_input], modality).

        Args:
            item_input: Single input item (PIL Image, text string, audio/video data)
            modality: Type of input ('image', 'text', 'audio', 'video')
            args: Optional runtime arguments dictionary validated via `set_runtime_arguments`

        Returns:
            Float score in [0.0, 1.0] or -1.0 on error
        """
        if item_input is None or (modality == 'text' and item_input == ''):
            return -1.0
        if args is not None:
            self.set_runtime_arguments(args)
        scores = self.process_batch([item_input], modality)
        if not scores:
            return -1.0
        return float(scores[0])

    def get_estimated_memory_mb(self) -> float:
        """
        Return the estimated RAM/VRAM footprint of this classifier in MB when loaded.
        Used by the Native Host ModelMemoryManager to decide how many models can stay
        warm concurrently in memory ("keep the engine running") without exhausting
        hardware resources on lower-end consumer systems.

        Subclasses can override this or set `ESTIMATED_MEMORY_MB` on the class.
        Defaults to 2.2x the model weight file size on disk (plus 150 MB runtime buffer),
        or 350.0 MB if the weight file size is unknown.
        """
        explicit = getattr(self, "ESTIMATED_MEMORY_MB", None)
        if isinstance(explicit, (int, float)) and explicit > 0:
            return float(explicit)
        try:
            mpath = getattr(self, "model_path", None)
            if mpath is None and hasattr(self, "_find_checkpoint") and callable(self._find_checkpoint):
                mpath = self._find_checkpoint()
            if mpath and Path(mpath).is_file():
                size_mb = Path(mpath).stat().st_size / (1024 * 1024)
                return round(max(150.0, size_mb * 2.2 + 150.0), 1)
        except Exception:
            pass
        return 350.0

    @staticmethod
    def get_system_memory_info() -> Dict[str, float]:
        """
        Probe current system RAM and GPU VRAM availability in MB.
        Works zero-dependency across Windows, Linux, and macOS.

        Returns:
            Dict with keys:
            - 'ram_total_mb': float
            - 'ram_avail_mb': float
            - 'vram_total_mb': float (0.0 if no dedicated CUDA GPU queried)
            - 'vram_avail_mb': float (0.0 if no dedicated CUDA GPU queried)
        """
        ram_total_mb = 8192.0
        ram_avail_mb = 4096.0
        vram_total_mb = 0.0
        vram_avail_mb = 0.0

        try:
            if sys.platform == "win32":
                import ctypes

                class MEMORYSTATUSEX(ctypes.Structure):
                    _fields_ = [
                        ("dwLength", ctypes.c_ulong),
                        ("dwMemoryLoad", ctypes.c_ulong),
                        ("ullTotalPhys", ctypes.c_ulonglong),
                        ("ullAvailPhys", ctypes.c_ulonglong),
                        ("ullTotalPageFile", ctypes.c_ulonglong),
                        ("ullAvailPageFile", ctypes.c_ulonglong),
                        ("ullTotalVirtual", ctypes.c_ulonglong),
                        ("ullAvailVirtual", ctypes.c_ulonglong),
                        ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                    ]

                stat = MEMORYSTATUSEX()
                stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
                if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                    ram_total_mb = stat.ullTotalPhys / (1024 * 1024)
                    ram_avail_mb = stat.ullAvailPhys / (1024 * 1024)
            elif hasattr(sys, "platform") and Path("/proc/meminfo").is_file():
                meminfo = {}
                with open("/proc/meminfo", "r", encoding="utf-8") as f:
                    for line in f:
                        parts = line.split(":")
                        if len(parts) == 2:
                            key = parts[0].strip()
                            val_kb = int(parts[1].strip().split()[0])
                            meminfo[key] = val_kb / 1024.0
                ram_total_mb = meminfo.get("MemTotal", ram_total_mb)
                ram_avail_mb = meminfo.get("MemAvailable", meminfo.get("MemFree", ram_avail_mb))
            elif sys.platform == "darwin":
                import re
                import subprocess

                total_out = subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True, timeout=2.0).strip()
                if total_out.isdigit():
                    ram_total_mb = int(total_out) / (1024 * 1024)
                vm_out = subprocess.check_output(["vm_stat"], text=True, timeout=2.0)
                ps_match = re.search(r"page size of (\d+) bytes", vm_out)
                page_size = int(ps_match.group(1)) if ps_match else 4096
                avail_pages = 0
                for label in ("Pages free", "Pages inactive", "Pages speculative", "Pages purgeable"):
                    m = re.search(rf"^{re.escape(label)}:\s+(\d+)\.", vm_out, flags=re.MULTILINE)
                    if m:
                        avail_pages += int(m.group(1))
                if avail_pages > 0:
                    ram_avail_mb = (avail_pages * page_size) / (1024 * 1024)
        except Exception:
            pass

        try:
            import torch
            if torch.cuda.is_available():
                free_b, total_b = torch.cuda.mem_get_info()
                vram_avail_mb = free_b / (1024 * 1024)
                vram_total_mb = total_b / (1024 * 1024)
        except Exception:
            pass

        return {
            "ram_total_mb": round(ram_total_mb, 1),
            "ram_avail_mb": round(ram_avail_mb, 1),
            "vram_total_mb": round(vram_total_mb, 1),
            "vram_avail_mb": round(vram_avail_mb, 1),
        }

    # ============================================================================
    # OPTIONAL HELPER METHODS (use these to avoid code duplication)
    # ============================================================================
    
    def _log_to_stderr(self, message: str) -> None:
        """
        Safe logging to stderr (doesn't corrupt native messaging output).
        Use this instead of print() for all debug/status messages.
        
        Args:
            message: Message to log
        """
        try:
            print(message, file=sys.stderr, flush=True)
        except Exception:
            pass
    
    def _try_cuda_then_directml(self, lib_torch=None) -> Any:
        """
        Optional helper method for PyTorch-based models on Windows/macOS/Linux.
        
        Attempts device discovery in order: CUDA -> Apple Silicon MPS -> DirectML -> CPU.
        Provided purely as an optional utility; classifiers are free to manage their own devices.
        
        Args:
            lib_torch: torch module (if None, attempts dynamic import)
        
        Returns:
            Device object (torch.device or equivalent)
        """
        if lib_torch is None:
            try:
                import torch
                lib_torch = torch
            except ImportError:
                self._log_to_stderr("torch not available")
                return None
        
        # Try CUDA first (NVIDIA GPUs)
        if lib_torch.cuda.is_available():
            device = lib_torch.device('cuda')
            try:
                device_name = lib_torch.cuda.get_device_name(0)
            except Exception:
                device_name = 'CUDA GPU'
            if hasattr(self, '_device_info'):
                self._device_info = {
                    'device': 'cuda',
                    'name': device_name,
                    'backend': 'CUDA'
                }
            self._log_to_stderr(f"✓ Using GPU (CUDA): {device_name}")
            return device

        # Try Apple Silicon MPS (Metal Performance Shaders / Apple Neural Engine via MPSGraph)
        if hasattr(lib_torch.backends, 'mps') and lib_torch.backends.mps.is_available():
            try:
                device = lib_torch.device('mps')
                if hasattr(self, '_device_info'):
                    self._device_info = {
                        'device': 'mps',
                        'name': 'Apple Silicon (Metal/ANE)',
                        'backend': 'MPS'
                    }
                self._log_to_stderr("✓ Using Apple Silicon GPU/ANE (MPS)")
                return device
            except Exception as e:
                self._log_to_stderr(f"Apple Silicon MPS failed: {e}")

        # Try DirectML (AMD/Intel GPU & Windows NPU)
        try:
            import torch_directml
            device = torch_directml.device()
            device_name = torch_directml.device_name(0)
            if hasattr(self, '_device_info'):
                self._device_info = {
                    'device': 'privateuseone:0',
                    'name': device_name,
                    'backend': 'DirectML'
                }
            self._log_to_stderr(f"✓ Using GPU (DirectML): {device_name}")
            return device
        except ImportError:
            pass
        except Exception as e:
            self._log_to_stderr(f"DirectML failed: {e}")
        
        # Fallback to CPU
        device = lib_torch.device('cpu')
        if hasattr(self, '_device_info'):
            self._device_info = {
                'device': 'cpu',
                'name': 'CPU',
                'backend': 'CPU'
            }
        self._log_to_stderr("⚠ Using CPU (GPU not available)")
        return device
    

    @staticmethod
    def get_preferred_onnx_providers() -> List[str]:
        """Global hardware execution provider hierarchy for ONNX Runtime.
        Ordered strictly by capability, performance, and efficiency:
          1. CUDAExecutionProvider      - NVIDIA GPUs (RTX 5080, 4090, 3060, etc.)
          2. CoreMLExecutionProvider    - Apple Silicon (Apple Neural Engine + Metal GPU on macOS)
          3. QNNExecutionProvider       - Qualcomm Snapdragon X Elite Hexagon NPU (45 TOPS)
          4. OpenVINOExecutionProvider  - Intel Core Ultra NPU & Arc GPUs
          5. DmlExecutionProvider       - Windows DirectML (Qualcomm Adreno GPU, AMD Radeon, Intel)
          6. CPUExecutionProvider       - Multithreaded CPU fallback
        """
        return [
            "CUDAExecutionProvider",
            "CoreMLExecutionProvider",
            "QNNExecutionProvider",
            "OpenVINOExecutionProvider",
            "DmlExecutionProvider",
            "CPUExecutionProvider",
        ]

    @staticmethod
    def ensure_qnn_ep_registered(ort_module: Any = None) -> bool:
        """Register the onnxruntime-qnn plugin EP on native Windows ARM64 when installed."""
        if not BaseClassifier.is_native_windows_arm64():
            return False
        try:
            ort = ort_module
            if ort is None:
                import onnxruntime as ort
            if "QNNExecutionProvider" in (ort.get_available_providers() or ()):
                return True
            if not hasattr(ort, "register_execution_provider_library"):
                return False
            import onnxruntime_qnn

            ep_name = onnxruntime_qnn.get_ep_name() if hasattr(onnxruntime_qnn, "get_ep_name") else "QNNExecutionProvider"
            lib_path = onnxruntime_qnn.get_library_path()
            ort.register_execution_provider_library(ep_name, lib_path)
            return "QNNExecutionProvider" in (ort.get_available_providers() or ())
        except Exception:
            return False

    @staticmethod
    def get_onnx_provider_options(chosen_providers: List[str]) -> List[Dict[str, Any]]:
        """Configure provider-specific accelerator options."""
        options = []
        is_arm64 = BaseClassifier.is_native_windows_arm64()
        for p in chosen_providers:
            if p == "QNNExecutionProvider":
                if is_arm64:
                    qnn_backend = "QnnHtp.dll"
                    try:
                        import onnxruntime_qnn

                        if hasattr(onnxruntime_qnn, "get_qnn_htp_path"):
                            htp_p = Path(onnxruntime_qnn.get_qnn_htp_path())
                            if htp_p.is_file():
                                qnn_backend = str(htp_p)
                    except Exception:
                        pass
                    if qnn_backend == "QnnHtp.dll":
                        try:
                            import onnxruntime as ort

                            capi_htp = Path(ort.__file__).resolve().parent / "capi" / "QnnHtp.dll"
                            if capi_htp.is_file():
                                qnn_backend = str(capi_htp)
                        except Exception:
                            pass
                    options.append({
                        "backend_path": qnn_backend,
                        "profiling_level": "off",
                        "enable_htp_fp16_precision": "1",
                        "htp_performance_mode": "burst",
                    })
                else:
                    options.append({
                        "backend_path": "QnnHtp.dll",
                        "profiling_level": "off",
                        "enable_htp_fp16_precision": "1",
                    })
            elif p == "CoreMLExecutionProvider":
                options.append({"coreml_flags": "0x001"})  # ANE + GPU + CPU
            else:
                options.append({})
        return options

    @staticmethod
    def configure_onnx_session_options(sess_opts: Any, ort_module: Any = None) -> Any:
        """Enable graph optimizations; apply UI anti-lag thread throttling only on Snapdragon devices."""
        if ort_module is not None and hasattr(ort_module, "GraphOptimizationLevel"):
            sess_opts.graph_optimization_level = ort_module.GraphOptimizationLevel.ORT_ENABLE_ALL
        if BaseClassifier.is_snapdragon_system():
            cpu_cnt = os.cpu_count() or 4
            sess_opts.intra_op_num_threads = max(2, min(6, cpu_cnt // 2))
            sess_opts.inter_op_num_threads = 1
            try:
                sess_opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
            except Exception:
                pass
        return sess_opts

    @staticmethod
    def filter_onnx_providers_for_model(onnx_path: Path, providers: List[str]) -> List[str]:
        """Select hardware ONNX providers while keeping x64 Snapdragon on CPU and QNN on compatible ARM64 graphs."""
        filtered = list(providers or [])
        if BaseClassifier.is_native_windows_arm64():
            filtered = [p for p in filtered if p != "DmlExecutionProvider"]
            if not BaseClassifier.is_qnn_compatible_onnx(onnx_path):
                filtered = [p for p in filtered if p != "QNNExecutionProvider"]
            return filtered or ["CPUExecutionProvider"]
        if BaseClassifier.is_snapdragon_system():
            filtered = [p for p in filtered if p not in ("QNNExecutionProvider", "DmlExecutionProvider")]
        if "int8" in Path(onnx_path).stem.lower():
            filtered = [p for p in filtered if p != "DmlExecutionProvider"]
        return filtered or ["CPUExecutionProvider"]

    @staticmethod
    def create_onnx_session_with_qnn_cache(
        onnx_path: Path,
        sess_opts: Any,
        providers: List[str],
        provider_options: Optional[List[Dict[str, Any]]] = None,
    ) -> Any:
        """Create an ORT InferenceSession, binding plugin QNN NPU device and caching context binaries on Windows ARM64."""
        import onnxruntime as ort

        def _make_opts(enable_qnn_compile_ctx: Optional[Path] = None) -> Any:
            opts_obj = ort.SessionOptions()
            BaseClassifier.configure_onnx_session_options(opts_obj, ort)
            if sess_opts is not None and hasattr(sess_opts, "log_severity_level"):
                opts_obj.log_severity_level = sess_opts.log_severity_level
            if enable_qnn_compile_ctx is not None:
                opts_obj.add_session_config_entry("ep.context_enable", "1")
                opts_obj.add_session_config_entry("ep.context_embed_mode", "1")
                opts_obj.add_session_config_entry("ep.context_file_path", str(enable_qnn_compile_ctx))
            return opts_obj

        def _open_sess(model_file: Path, enable_qnn_compile_ctx: Optional[Path] = None) -> Any:
            use_qnn = bool(providers and providers[0] == "QNNExecutionProvider")
            if use_qnn and BaseClassifier.is_native_windows_arm64() and hasattr(ort, "get_ep_devices"):
                BaseClassifier.ensure_qnn_ep_registered(ort)
                npu_devs = [
                    d for d in ort.get_ep_devices()
                    if d.ep_name == "QNNExecutionProvider" and "NPU" in str(d.device.type)
                ]
                opts_obj = _make_opts(enable_qnn_compile_ctx)
                if npu_devs and hasattr(opts_obj, "add_provider_for_devices"):
                    qnn_opts = (
                        dict(provider_options[0])
                        if provider_options
                        else BaseClassifier.get_onnx_provider_options(["QNNExecutionProvider"])[0]
                    )
                    opts_obj.add_provider_for_devices(npu_devs, qnn_opts)
                    return ort.InferenceSession(str(model_file), sess_options=opts_obj)

            opts_obj = _make_opts(enable_qnn_compile_ctx) if enable_qnn_compile_ctx is not None else sess_opts
            if provider_options:
                try:
                    return ort.InferenceSession(
                        str(model_file),
                        sess_options=opts_obj,
                        providers=providers,
                        provider_options=provider_options,
                    )
                except Exception:
                    pass
            return ort.InferenceSession(str(model_file), sess_options=opts_obj, providers=providers)

        if not BaseClassifier.is_native_windows_arm64() or not providers or providers[0] != "QNNExecutionProvider":
            return _open_sess(onnx_path)

        model_path = Path(onnx_path)
        if model_path.stem.endswith("_qnn_ctx"):
            return _open_sess(model_path)

        cache_dir = model_path.parent / ".qnn_cache"
        ctx_path: Optional[Path] = None
        try:
            cache_dir.mkdir(parents=True, exist_ok=True)
            st = model_path.stat()
            ctx_path = cache_dir / f"{model_path.stem}_{st.st_size}_{st.st_mtime_ns}_{ort.__version__}_qnn_ctx.onnx"
            if ctx_path.is_file() and ctx_path.stat().st_size > 0:
                try:
                    return _open_sess(ctx_path)
                except Exception:
                    ctx_path.unlink(missing_ok=True)

            for stale in cache_dir.glob(f"{model_path.stem}_*_qnn_ctx.onnx"):
                if stale != ctx_path:
                    stale.unlink(missing_ok=True)

            return _open_sess(model_path, enable_qnn_compile_ctx=ctx_path)
        except Exception as qnn_ctx_exc:
            if ctx_path is not None and ctx_path.exists():
                ctx_path.unlink(missing_ok=True)
            print(
                f"[BaseClassifier] QNN context cache failed for {model_path.name} ({qnn_ctx_exc}); retrying uncached",
                file=sys.stderr,
                flush=True,
            )
            return _open_sess(model_path)

    @staticmethod
    def ensure_cuda_dll_paths() -> None:
        """Expose PyTorch's bundled CUDA/cuDNN DLLs so ONNX Runtime GPU loads cleanly on Windows."""
        if sys.platform != "win32":
            return
        try:
            import importlib.util

            spec = importlib.util.find_spec("torch")
            if spec and spec.origin:
                lib_dir = Path(spec.origin).resolve().parent / "lib"
                if lib_dir.is_dir():
                    lib_str = str(lib_dir)
                    if hasattr(os, "add_dll_directory"):
                        try:
                            os.add_dll_directory(lib_str)
                        except Exception:
                            pass
                    path_env = os.environ.get("PATH", "")
                    if lib_str.lower() not in path_env.lower():
                        os.environ["PATH"] = f"{lib_str}{os.pathsep}{path_env}"
        except Exception:
            pass

    @staticmethod
    def has_hardware_pytorch_backend(torch_module: Any) -> bool:
        """Return True if PyTorch can execute on a local GPU (CUDA, MPS, or DirectML)."""
        if torch_module is None:
            return False
        try:
            if torch_module.cuda.is_available():
                return True
        except Exception:
            pass
        try:
            if hasattr(torch_module.backends, "mps") and torch_module.backends.mps.is_available():
                return True
        except Exception:
            pass
        try:
            import torch_directml  # noqa: F401
            return True
        except Exception:
            return False

    @staticmethod
    def select_onnx_providers(onnx_path: Path, ort_module: Any, allow_cpu_fallback: bool = True) -> List[str]:
        """Order ONNX Runtime execution providers, optionally excluding CPU fallback."""
        BaseClassifier.ensure_qnn_ep_registered(ort_module)
        avail = list(ort_module.get_available_providers() or [])
        preferred = BaseClassifier.get_preferred_onnx_providers()
        chosen = [p for p in preferred if p in avail]
        chosen = BaseClassifier.filter_onnx_providers_for_model(onnx_path, chosen)
        if not allow_cpu_fallback:
            chosen = [p for p in chosen if p not in ("CPUExecutionProvider", "AzureExecutionProvider")]
        elif not chosen:
            chosen = ["CPUExecutionProvider"]
        return chosen

    def load_onnx_or_pytorch_with_preference(
        self,
        torch_module: Any,
        onnx_cands: List[Path],
        pt_cands: List[Path],
        try_onnx_fn: Any,
        try_pt_fn: Any,
    ) -> Tuple[bool, Optional[str]]:
        """Automatically select the fastest runtime for the current hardware configuration."""
        last_err: Optional[str] = None

        def _try_all_onnx(allow_cpu_fallback: bool) -> bool:
            for onnx_cand in onnx_cands:
                if try_onnx_fn(onnx_cand, allow_cpu_fallback):
                    return True
            return False

        def _try_all_pt() -> bool:
            nonlocal last_err
            for pt_cand in pt_cands:
                ok, err = try_pt_fn(pt_cand)
                if ok:
                    return True
                last_err = err
            return False

        # 1. Windows/Linux NVIDIA CUDA -> PyTorch CUDA (.pt) first (GPU preprocessing + BF16/FP16)
        has_cuda = False
        try:
            has_cuda = bool(torch_module is not None and torch_module.cuda.is_available())
        except Exception:
            has_cuda = False
        if has_cuda and pt_cands and _try_all_pt():
            return True, None

        # 2. Hardware ONNX EP (CUDA / CoreML / OpenVINO / DirectML on AMD/Intel) when not falling back to CPU
        has_hw_pt = BaseClassifier.has_hardware_pytorch_backend(torch_module)
        if _try_all_onnx(False):
            return True, None

        # 3. Hardware PyTorch GPU (Apple MPS / DirectML GPU on AMD/Intel) when available
        if has_hw_pt and _try_all_pt():
            return True, None

        # 4. CPU emulation via ONNX (INT8 CPU for Intel/AMD CPU-only & Qualcomm Snapdragon), then CPU PyTorch
        if _try_all_onnx(True):
            return True, None
        if _try_all_pt():
            return True, None

        return False, last_err or "load_failed"

    def _ensure_imports_safely(self, import_dict: Dict[str, str]) -> bool:
        """
        Safely import multiple libraries with clear error reporting.
        
        Args:
            import_dict: Dict mapping attribute names to module names
                        e.g., {'torch': 'torch', 'np': 'numpy', 'Image': 'PIL.Image'}
        
        Returns:
            True if all imports succeeded, False otherwise
        
        Example:
            success = self._ensure_imports_safely({
                'torch': 'torch',
                'nn': 'torch.nn',
                'np': 'numpy',
            })
            if success:
                self.torch, self.nn, self.np = [module_instances]
        """
        try:
            for attr_name, module_path in import_dict.items():
                try:
                    parts = module_path.split('.')
                    module = __import__(module_path)
                    for part in parts[1:]:
                        module = getattr(module, part)
                    setattr(self, attr_name, module)
                except ImportError:
                    self._log_to_stderr(f"Failed to import {module_path}")
                    return False
            return True
        except Exception as e:
            self._log_to_stderr(f"Import error: {e}")
            return False
