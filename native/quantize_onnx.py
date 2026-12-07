"""Dynamic INT8 Quantization Utility for Fire vs Fire Classifiers.

Quantizes FP32 ONNX neural network models to 8-bit integer (INT8) weights.
Benefits:
  - 4x reduction in model file size (e.g. 385 MB -> 98 MB)
  - 4x reduction in memory bandwidth
  - Unlocks peak matrix performance on Qualcomm Hexagon NPU (45 TOPS) and CPU
"""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path
from typing import Optional

try:
    from onnxruntime.quantization import quantize_dynamic, QuantType
except ImportError:
    print("[ERROR] onnxruntime is required for quantization: pip install onnxruntime")
    sys.exit(1)


def quantize_model(input_path: Path, output_path: Optional[Path] = None, weight_type: QuantType = QuantType.QUInt8) -> bool:
    if not input_path.is_file():
        print(f"[ERROR] Input model not found: {input_path}")
        return False

    if output_path is None:
        output_path = input_path.with_name(f"{input_path.stem}_int8{input_path.suffix}")

    orig_size_mb = input_path.stat().st_size / (1024 * 1024)
    print(f"\n[Quantize] Input: {input_path.name} ({orig_size_mb:.1f} MB)")
    print(f"[Quantize] Output: {output_path.name}")
    print("[Quantize] Target: Dynamic INT8 (QUInt8 / QInt8) quantization...")

    t0 = time.time()
    try:
        quantize_dynamic(
            model_input=str(input_path),
            model_output=str(output_path),
            weight_type=weight_type,
            per_channel=True,
            reduce_range=False,
        )
        duration_s = time.time() - t0
        new_size_mb = output_path.stat().st_size / (1024 * 1024)
        ratio = (1.0 - (new_size_mb / orig_size_mb)) * 100.0

        print(f"[SUCCESS] Quantized {output_path.name} in {duration_s:.2f}s")
        print(f"  -> Size: {orig_size_mb:.1f} MB -> {new_size_mb:.1f} MB ({ratio:.1f}% reduction)")
        return True
    except Exception as exc:
        print(f"[ERROR] Quantization failed: {exc}")
        return False


def export_heimdall_04_b_onnx(classifiers_dir: Optional[Path] = None) -> bool:
    """Export `fvf_heimdall_04_b_best.pt` to FP32 ONNX and INT8 ONNX, and verify parity."""
    import numpy as np
    import onnx
    import onnxruntime as ort
    import torch

    here = classifiers_dir or (Path(__file__).resolve().parent / "classifiers")
    pt_path = here / "fvf_heimdall_04_b_best.pt"
    fp32_path = here / "fvf_heimdall_04_b_best.onnx"
    int8_path = here / "fvf_heimdall_04_b_int8.onnx"

    if not pt_path.is_file():
        print(f"[ERROR] Heimdall 4.1 checkpoint not found: {pt_path}")
        return False

    if str(here) not in sys.path:
        sys.path.insert(0, str(here))
    from _heimdall_arch import ForensicChannelExtractor24, FvfAresModel

    print(f"[Export] Loading checkpoint: {pt_path}")
    ckpt = torch.load(pt_path, map_location="cpu", weights_only=False)
    backbone_name = ckpt.get("backbone_name", "convnextv2_base") if isinstance(ckpt, dict) else "convnextv2_base"
    img_size = int(ckpt.get("image_size", 256)) if isinstance(ckpt, dict) else 256
    ai_idx = int(ckpt.get("ai_class_index", 1)) if isinstance(ckpt, dict) else 1
    state = ckpt.get("model_state_dict", ckpt) if isinstance(ckpt, dict) else ckpt
    has_crops = int(ckpt.get("num_crops", 5)) if isinstance(ckpt, dict) else 5

    model = FvfAresModel(
        backbone_name=backbone_name,
        pretrained=False,
        num_crops=max(1, has_crops),
        use_forensicnext=True,
        use_genre_branch=True,
    )
    clean_state = {
        k: (v.float() if hasattr(v, "is_floating_point") and v.is_floating_point() else v)
        for k, v in state.items()
    }
    model.load_state_dict(clean_state, strict=False)
    model.eval()

    class _HeimdallOnnxExportWrapper(torch.nn.Module):
        def __init__(self, ares_model: FvfAresModel):
            super().__init__()
            self.m = ares_model

        def forward(self, global_rgb: torch.Tensor, forensic_3crops_24ch: torch.Tensor) -> torch.Tensor:
            rgb_norm = (global_rgb - self.m.rgb_mean) / self.m.rgb_std
            sem_feat = self.m.semantic_backbone(rgb_norm)
            if sem_feat.dim() > 2:
                sem_feat = sem_feat.mean(dim=(-2, -1))
            sem_feat = self.m.semantic_norm(sem_feat)

            b, k, c, h, w = forensic_3crops_24ch.shape
            flat_ch24 = forensic_3crops_24ch.reshape(b * k, c, h, w)
            crop_feats = self.m.forensic_backbone(flat_ch24).reshape(b, k, -1)

            agg = self.m.multi_crop_aggregator
            single = crop_feats[:, 0, :]
            zeros = torch.zeros_like(single)
            single_comb = torch.cat([single, zeros, zeros, single], dim=-1)

            role_emb = agg.crop_role_embed[:, :k, :]
            x = crop_feats + role_emb
            attn_weights = torch.softmax(agg.crop_attn(x), dim=1)
            attn_pool = (x * attn_weights).sum(dim=1)
            count_f = torch.ones_like(x[:, :, :1]).sum(dim=1)
            periph_count = torch.clamp(count_f - 1.0, min=1.0)
            periph_mean = (x.sum(dim=1) - x[:, 0, :]) / periph_count
            center_vs_periphery = x[:, 0, :] - periph_mean
            crop_std = x.var(dim=1, unbiased=False).add(1e-5).sqrt()
            crop_max = x.amax(dim=1)
            multi_comb = torch.cat([attn_pool, center_vs_periphery, crop_std, crop_max], dim=-1)

            combined = torch.where(count_f <= 1.5, single_comb, multi_comb)
            for_feat = agg.fusion_proj(combined)

            genre_inputs = None
            if self.m.use_genre_branch and self.m.genre_branch is not None and self.m.genre_enabled:
                genre_inputs, _, _ = self.m.genre_branch(global_rgb)

            return self.m._fuse_and_classify(sem_feat, for_feat, genre_inputs=genre_inputs)

    wrapper = _HeimdallOnnxExportWrapper(model).eval()
    extractor = ForensicChannelExtractor24(standardize_forensic=True).eval()

    torch.manual_seed(42)
    dummy_g = torch.rand(1, 3, img_size, img_size, dtype=torch.float32)
    dummy_n = torch.rand(1, 3, 3, img_size, img_size, dtype=torch.float32)
    with torch.no_grad():
        dummy_ch24 = extractor(dummy_n.reshape(3, 3, img_size, img_size)).reshape(1, 3, 24, img_size, img_size)
        pt_logits = model(dummy_g, dummy_n).numpy()
        wrap_logits = wrapper(dummy_g, dummy_ch24).numpy()
        dummy_ch24_1c = dummy_ch24[:, :1]
        pt_logits_1c = model(dummy_g, dummy_n[:, 0]).numpy()
        wrap_logits_1c = wrapper(dummy_g, dummy_ch24_1c).numpy()

    wrap_diff = float(np.max(np.abs(pt_logits - wrap_logits)))
    wrap_diff_1c = float(np.max(np.abs(pt_logits_1c - wrap_logits_1c)))
    print(f"[Export] Wrapper vs PyTorch max logit diff: 3-crop={wrap_diff:.6f}, 1-crop={wrap_diff_1c:.6f}")

    # Clean up any leftover external data files
    for stale in (fp32_path, Path(str(fp32_path) + ".data"), int8_path, Path(str(int8_path) + ".data")):
        if stale.exists():
            stale.unlink()

    t0 = time.time()
    torch.onnx.export(
        wrapper,
        (dummy_g, dummy_ch24),
        str(fp32_path),
        input_names=["global_rgb", "forensic_3crops_24ch"],
        output_names=["logits"],
        dynamic_axes={
            "global_rgb": {0: "batch_size"},
            "forensic_3crops_24ch": {0: "batch_size", 1: "num_crops"},
            "logits": {0: "batch_size"},
        },
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )
    # Ensure self-contained single .onnx binary with zero external .data sidecar
    fp32_data_sidecar = Path(str(fp32_path) + ".data")
    if fp32_data_sidecar.exists():
        m_fp32 = onnx.load(str(fp32_path), load_external_data=True)
        onnx.save_model(m_fp32, str(fp32_path), save_as_external_data=False)
        fp32_data_sidecar.unlink(missing_ok=True)
    print(f"[Export] Exported FP32 ONNX in {time.time() - t0:.2f}s ({fp32_path.stat().st_size / (1024 * 1024):.1f} MB)")

    t1 = time.time()
    quantize_dynamic(
        model_input=str(fp32_path),
        model_output=str(int8_path),
        weight_type=QuantType.QUInt8,
        per_channel=True,
        reduce_range=False,
        op_types_to_quantize=["MatMul", "Gemm"],
    )
    print("[Quantize] Used dynamic INT8 MatMul/Gemm quantization (MatMulInteger)")
    if not int8_path.is_file():
        print("[ERROR] Quantization did not produce output file.")
        return False
    int8_data_sidecar = Path(str(int8_path) + ".data")
    if int8_data_sidecar.exists():
        m_int8 = onnx.load(str(int8_path), load_external_data=True)
        onnx.save_model(m_int8, str(int8_path), save_as_external_data=False)
        int8_data_sidecar.unlink(missing_ok=True)
    print(f"[Quantize] Quantized INT8 ONNX in {time.time() - t1:.2f}s ({int8_path.stat().st_size / (1024 * 1024):.1f} MB)")

    # Parity verification in ONNX Runtime CPUExecutionProvider across 2 random samples (3-crop and 1-crop)
    sess = ort.InferenceSession(str(int8_path), providers=["CPUExecutionProvider"])
    test_g = torch.rand(2, 3, img_size, img_size, dtype=torch.float32)
    test_n = torch.rand(2, 3, 3, img_size, img_size, dtype=torch.float32)
    with torch.no_grad():
        test_ch24 = extractor(test_n.reshape(6, 3, img_size, img_size)).reshape(2, 3, 24, img_size, img_size)
        pt_probs_3c = torch.softmax(model(test_g, test_n), dim=-1)[:, ai_idx].numpy()
        pt_probs_1c = torch.softmax(model(test_g, test_n[:, 0]), dim=-1)[:, ai_idx].numpy()

    ort_logits_3c = sess.run(
        None,
        {
            "global_rgb": test_g.numpy().astype(np.float32),
            "forensic_3crops_24ch": test_ch24.numpy().astype(np.float32),
        },
    )[0]
    ort_logits_1c = sess.run(
        None,
        {
            "global_rgb": test_g.numpy().astype(np.float32),
            "forensic_3crops_24ch": test_ch24[:, :1].numpy().astype(np.float32),
        },
    )[0]
    ort_probs_3c = torch.softmax(torch.from_numpy(ort_logits_3c), dim=-1)[:, ai_idx].numpy()
    ort_probs_1c = torch.softmax(torch.from_numpy(ort_logits_1c), dim=-1)[:, ai_idx].numpy()
    mean_diff_3c = float(np.mean(np.abs(pt_probs_3c - ort_probs_3c)))
    max_diff_3c = float(np.max(np.abs(pt_probs_3c - ort_probs_3c)))
    mean_diff_1c = float(np.mean(np.abs(pt_probs_1c - ort_probs_1c)))
    max_diff_1c = float(np.max(np.abs(pt_probs_1c - ort_probs_1c)))
    print(f"[Verify] PyTorch vs INT8 ONNX prob diff 3-crop: mean={mean_diff_3c:.5f}, max={max_diff_3c:.5f}")
    print(f"[Verify] PyTorch vs INT8 ONNX prob diff 1-crop: mean={mean_diff_1c:.5f}, max={max_diff_1c:.5f}")
    if mean_diff_3c > 0.03 or mean_diff_1c > 0.03:
        print(f"[ERROR] Mean probability drift exceeded 0.03 (3c={mean_diff_3c:.5f}, 1c={mean_diff_1c:.5f})")
        return False
    return True


def export_heimdall_04_b_qnn_qdq(classifiers_dir: Optional[Path] = None) -> bool:
    """Export static-shape A16W8 QNN QDQ ONNX (`fvf_heimdall_04_b_qnn_qdq.onnx`) from FP32 ONNX."""
    import tempfile
    import numpy as np
    import onnx
    import onnxruntime as ort
    from PIL import Image
    from onnxruntime.quantization import CalibrationDataReader, CalibrationMethod, QuantType, quantize
    from onnxruntime.quantization.execution_providers.qnn import get_qnn_qdq_config, qnn_preprocess_model
    from onnxruntime.tools.onnx_model_utils import fix_output_shapes, make_input_shape_fixed

    here = classifiers_dir or (Path(__file__).resolve().parent / "classifiers")
    repo_root = here.parents[1]
    fp32_path = here / "fvf_heimdall_04_b_best.onnx"
    out_qdq_path = here / "fvf_heimdall_04_b_qnn_qdq.onnx"
    if not fp32_path.is_file():
        print(f"[ERROR] FP32 ONNX model not found: {fp32_path}")
        return False

    if str(here) not in sys.path:
        sys.path.insert(0, str(here))
    from _heimdall_arm64_np import ForensicChannelExtractor24Numpy, prepare_pair_3crop_np

    calib_paths: list[Path] = []
    nasa_dir = repo_root / "native" / "image_libraries" / "nasa_space"
    if nasa_dir.is_dir():
        calib_paths.extend(sorted(nasa_dir.glob("*.jpg"))[:20])
    preview = repo_root / "options" / "preview-fire.jpg"
    if preview.is_file():
        calib_paths.append(preview)
    if not calib_paths:
        print("[ERROR] No calibration images found for QNN A16W8 export.")
        return False

    ext_np = ForensicChannelExtractor24Numpy(standardize_forensic=True)
    calib_feeds = []
    for p in calib_paths:
        with Image.open(p) as im:
            g, n = prepare_pair_3crop_np(im.convert("RGB"), 256)
        ch24 = ext_np(n)[None, ...].astype(np.float32)
        calib_feeds.append({"global_rgb": g[None, ...].copy(), "forensic_3crops_24ch": ch24.copy()})

    class _CalibReader(CalibrationDataReader):
        def __init__(self) -> None:
            self._it = iter(calib_feeds)

        def get_next(self):
            return next(self._it, None)

        def rewind(self) -> None:
            self._it = iter(calib_feeds)

    with tempfile.TemporaryDirectory() as td:
        td_path = Path(td)
        static_fp32 = td_path / "static_fp32.onnx"
        preproc_fp32 = td_path / "preproc_fp32.onnx"
        m = onnx.load(str(fp32_path), load_external_data=True)
        make_input_shape_fixed(m.graph, "global_rgb", [1, 3, 256, 256])
        make_input_shape_fixed(m.graph, "forensic_3crops_24ch", [1, 3, 24, 256, 256])
        fix_output_shapes(m)
        onnx.save_model(m, str(static_fp32), save_as_external_data=False)

        modified = qnn_preprocess_model(str(static_fp32), str(preproc_fp32), fuse_layernorm=False, save_as_external_data=False)
        target_fp32 = preproc_fp32 if (modified and preproc_fp32.is_file()) else static_fp32

        q_cfg = get_qnn_qdq_config(
            target_fp32,
            _CalibReader(),
            calibrate_method=CalibrationMethod.MinMax,
            activation_type=QuantType.QUInt16,
            weight_type=QuantType.QUInt8,
            per_channel=False,
        )
        for stale in (out_qdq_path, Path(str(out_qdq_path) + ".data")):
            stale.unlink(missing_ok=True)
        quantize(str(target_fp32), str(out_qdq_path), q_cfg)
        sidecar = Path(str(out_qdq_path) + ".data")
        if sidecar.is_file():
            mq = onnx.load(str(out_qdq_path), load_external_data=True)
            onnx.save_model(mq, str(out_qdq_path), save_as_external_data=False)
            sidecar.unlink(missing_ok=True)

    print(f"[QNN Export] Saved {out_qdq_path.name} ({out_qdq_path.stat().st_size / (1024 * 1024):.1f} MB)")
    return out_qdq_path.is_file() and out_qdq_path.stat().st_size > 0


def main():
    parser = argparse.ArgumentParser(description="Quantize Fire vs Fire ONNX models to INT8.")
    parser.add_argument("--model", type=str, help="Path to input .onnx model")
    parser.add_argument("--output", type=str, default=None, help="Path for quantized .onnx output")
    parser.add_argument("--export-heimdall04b", action="store_true", help="Export and quantize fvf_heimdall_04_b_best.pt")
    parser.add_argument("--export-qnn-qdq", action="store_true", help="Export A16W8 static QNN QDQ ONNX for Windows ARM64 NPU")
    args = parser.parse_args()

    if args.export_heimdall04b:
        ok = export_heimdall_04_b_onnx()
        sys.exit(0 if ok else 1)

    if args.export_qnn_qdq:
        ok = export_heimdall_04_b_qnn_qdq()
        sys.exit(0 if ok else 1)

    if args.model:
        quantize_model(Path(args.model), Path(args.output) if args.output else None)
    else:
        # Auto-discover and quantize all FP32 models in native/classifiers
        classifiers_dir = Path(__file__).resolve().parent / "classifiers"
        models = [
            classifiers_dir / "fvf_heimdall_02_best.onnx",
            classifiers_dir / "fvf_heimdall_03_best.onnx",
            classifiers_dir / "spider_detector_resnet50.onnx",
        ]
        found = False
        for m in models:
            if m.is_file():
                found = True
                out = m.with_name(f"{m.stem.replace('_best', '')}_int8.onnx") if "fvf" in m.name else m.with_name(f"{m.stem}_int8.onnx")
                quantize_model(m, out)

        if not found:
            print("[INFO] No FP32 .onnx models found to quantize.")


if __name__ == "__main__":
    main()
