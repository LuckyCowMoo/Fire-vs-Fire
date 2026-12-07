"""Pure-NumPy / SciPy 24-channel forensic feature extractor and 3-crop preprocessor.

Used strictly on PyTorch-free Native Windows ARM64 runtimes to match
`HeimdallBaseClassifier._prepare_pair_gpu` (fixed 3-crop) and
`ForensicChannelExtractor24` numerically without requiring PyTorch.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Tuple

import numpy as np
from PIL import Image

try:
    from scipy.fft import fft2 as _fft2_impl
except Exception:  # pragma: no cover
    _fft2_impl = np.fft.fft2


def _fft2_float32(arr: np.ndarray) -> np.ndarray:
    """Compute 2D FFT along the last two axes cleanly on float32 inputs."""
    return _fft2_impl(arr.astype(np.float32, copy=False), axes=(-2, -1))


def _build_srm_kernels_np() -> Tuple[np.ndarray, np.ndarray]:
    lap = np.array([[0.0, 1.0, 0.0], [1.0, -4.0, 1.0], [0.0, 1.0, 0.0]], dtype=np.float32)
    sobel_x = np.array([[-1.0, 0.0, 1.0], [-2.0, 0.0, 2.0], [-1.0, 0.0, 1.0]], dtype=np.float32) / np.float32(4.0)
    sobel_y = np.array([[-1.0, -2.0, -1.0], [0.0, 0.0, 0.0], [1.0, 2.0, 1.0]], dtype=np.float32) / np.float32(4.0)

    srm_kv = (
        np.array(
            [
                [0.0, 0.0, 0.0, 0.0, 0.0],
                [0.0, -1.0, 2.0, -1.0, 0.0],
                [0.0, 2.0, -4.0, 2.0, 0.0],
                [0.0, -1.0, 2.0, -1.0, 0.0],
                [0.0, 0.0, 0.0, 0.0, 0.0],
            ],
            dtype=np.float32,
        )
        / np.float32(4.0)
    )
    srm_sq5 = (
        np.array(
            [
                [-1.0, 2.0, -2.0, 2.0, -1.0],
                [2.0, -6.0, 8.0, -6.0, 2.0],
                [-2.0, 8.0, -12.0, 8.0, -2.0],
                [2.0, -6.0, 8.0, -6.0, 2.0],
                [-1.0, 2.0, -2.0, 2.0, -1.0],
            ],
            dtype=np.float32,
        )
        / np.float32(12.0)
    )

    k3 = np.stack([lap, sobel_x, sobel_y], axis=0)[:, None, :, :].astype(np.float32)
    k5 = np.stack([srm_kv, srm_sq5], axis=0)[:, None, :, :].astype(np.float32)
    return k3, k5


def _build_db4_wavelet_kernels_np() -> np.ndarray:
    h = np.array(
        [
            -0.010597401785069032,
            0.0328830116668852,
            0.030841381835560764,
            -0.18703481171909309,
            -0.027983769416859854,
            0.6308807679298589,
            0.7148465705529157,
            0.2303778133088965,
        ],
        dtype=np.float32,
    )
    signs = np.power(np.float32(-1.0), np.arange(8, dtype=np.float32)).astype(np.float32)
    g = (signs * h[::-1]).astype(np.float32)
    lh = np.outer(h, g).astype(np.float32)
    hl = np.outer(g, h).astype(np.float32)
    hh = np.outer(g, g).astype(np.float32)
    return np.stack([lh, hl, hh], axis=0)[:, None, :, :].astype(np.float32)


def _build_lbp_neighbor_kernels_np() -> np.ndarray:
    offsets = [
        (-1, -1),
        (-1, 0),
        (-1, 1),
        (0, 1),
        (1, 1),
        (1, 0),
        (1, -1),
        (0, -1),
    ]
    kernels: List[np.ndarray] = []
    for dr, dc in offsets:
        k = np.zeros((3, 3), dtype=np.float32)
        k[1, 1] = -1.0
        k[1 + dr, 1 + dc] = 1.0
        kernels.append(k)
    return np.stack(kernels, axis=0)[:, None, :, :].astype(np.float32)


def _build_dct8_hf_kernels_np() -> Tuple[np.ndarray, np.ndarray]:
    axial_kernels: List[np.ndarray] = []
    diag_kernels: List[np.ndarray] = []
    coords = np.arange(8, dtype=np.float32)
    basis_1d = []
    for u in range(8):
        alpha = math.sqrt(1.0 / 8.0) if u == 0 else math.sqrt(2.0 / 8.0)
        vec = (alpha * np.cos((2.0 * coords + 1.0) * u * math.pi / 16.0)).astype(np.float32)
        basis_1d.append(vec)
    for u in range(8):
        for v in range(8):
            k2d = np.outer(basis_1d[u], basis_1d[v]).astype(np.float32)
            if (u >= 4 and v <= 1) or (v >= 4 and u <= 1):
                axial_kernels.append(k2d)
            elif u >= 4 and v >= 4:
                diag_kernels.append(k2d)
    k_axial = np.stack(axial_kernels, axis=0)[:, None, :, :].astype(np.float32)
    k_diag = np.stack(diag_kernels, axis=0)[:, None, :, :].astype(np.float32)
    return k_axial, k_diag


def _conv2d_single_in_channel(
    x: np.ndarray,
    weight_flat_t: np.ndarray,
    kh: int,
    kw: int,
    pad: int = 0,
    stride: int = 1,
    pad_mode: str = "constant",
) -> np.ndarray:
    """Compute exact PyTorch F.conv2d on a single-channel input tensor (B, 1, H, W)."""
    if pad > 0:
        x_in = np.pad(x, ((0, 0), (0, 0), (pad, pad), (pad, pad)), mode=pad_mode)
    else:
        x_in = x

    patches = np.lib.stride_tricks.sliding_window_view(x_in, (kh, kw), axis=(-2, -1))
    if stride > 1:
        patches = patches[:, :, ::stride, ::stride, :, :]

    b, _, out_h, out_w, _, _ = patches.shape
    mat = patches.reshape(b * out_h * out_w, kh * kw)
    out = mat @ weight_flat_t
    return out.reshape(b, out_h, out_w, -1).transpose(0, 3, 1, 2).astype(np.float32, copy=False)


def _avg_pool2d_k9_s1_p4(x: np.ndarray) -> np.ndarray:
    """Exact match for PyTorch F.avg_pool2d(x, kernel_size=9, stride=1, padding=4)."""
    x_pad = np.pad(x, ((0, 0), (0, 0), (4, 4), (4, 4)), mode="constant")
    w_win = np.lib.stride_tricks.sliding_window_view(x_pad, 9, axis=-1)
    h_sum = w_win.sum(axis=-1, dtype=np.float32)
    h_win = np.lib.stride_tricks.sliding_window_view(h_sum, 9, axis=-2)
    return (h_win.sum(axis=-1, dtype=np.float32) / np.float32(81.0)).astype(np.float32, copy=False)


class ForensicChannelExtractor24Numpy:
    """NumPy/SciPy equivalent of `ForensicChannelExtractor24` for PyTorch-free ARM64."""

    def __init__(self, standardize_forensic: bool = True) -> None:
        self.standardize_forensic = standardize_forensic
        self.num_channels = 24

        k3, k5 = _build_srm_kernels_np()
        k_wave = _build_db4_wavelet_kernels_np()
        k_lbp = _build_lbp_neighbor_kernels_np()
        k_dct_axial, k_dct_diag = _build_dct8_hf_kernels_np()

        self._k3_t = np.ascontiguousarray(k3.reshape(3, 9).T)
        self._k3_lbp_t = np.ascontiguousarray(np.concatenate([k3, k_lbp], axis=0).reshape(11, 9).T)
        self._k5_t = np.ascontiguousarray(k5.reshape(2, 25).T)
        self._k_wave_t = np.ascontiguousarray(k_wave.reshape(3, 64).T)
        self._k_dct_both_t = np.ascontiguousarray(
            np.concatenate([k_dct_axial, k_dct_diag], axis=0).reshape(32, 64).T
        )
        self._lbp_weights = (np.array([1, 2, 4, 8, 16, 32, 64, 128], dtype=np.float32) / np.float32(255.0)).reshape(
            1, 8, 1, 1
        )
        self._interp_cache: Dict[Tuple[int, int, int, int], Tuple[Any, ...]] = {}
        self._hp_mask_cache: Dict[Tuple[int, int], np.ndarray] = {}

    def _get_bilinear_map(self, in_h: int, in_w: int, out_h: int, out_w: int) -> Tuple[Any, ...]:
        key = (in_h, in_w, out_h, out_w)
        cached = self._interp_cache.get(key)
        if cached is not None:
            return cached

        def _axis_map(in_len: int, out_len: int) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
            if in_len == out_len:
                idx = np.arange(out_len, dtype=np.int32)
                ones = np.ones(out_len, dtype=np.float32)
                zeros = np.zeros(out_len, dtype=np.float32)
                return idx, idx, ones, zeros
            src = (np.arange(out_len, dtype=np.float32) + np.float32(0.5)) * np.float32(in_len / out_len) - np.float32(0.5)
            src = np.clip(src, 0.0, float(in_len - 1)).astype(np.float32)
            i0 = np.floor(src).astype(np.int32)
            i1 = np.minimum(i0 + 1, in_len - 1)
            w1 = (src - i0).astype(np.float32)
            w0 = (np.float32(1.0) - w1).astype(np.float32)
            return i0, i1, w0, w1

        y0, y1, wy0, wy1 = _axis_map(in_h, out_h)
        x0, x1, wx0, wx1 = _axis_map(in_w, out_w)
        res = (y0, y1, wy0[:, None], wy1[:, None], x0, x1, wx0[None, :], wx1[None, :])
        self._interp_cache[key] = res
        return res

    def _bilinear_resize(self, x: np.ndarray, out_h: int, out_w: int) -> np.ndarray:
        _, _, in_h, in_w = x.shape
        if in_h == out_h and in_w == out_w:
            return x
        y0, y1, wy0, wy1, x0, x1, wx0, wx1 = self._get_bilinear_map(in_h, in_w, out_h, out_w)
        horz = x[:, :, :, x0] * wx0[None, None, :, :] + x[:, :, :, x1] * wx1[None, None, :, :]
        return (horz[:, :, y0, :] * wy0[None, None, :, :] + horz[:, :, y1, :] * wy1[None, None, :, :]).astype(
            np.float32, copy=False
        )

    def _get_hp_mask(self, h: int, w: int) -> np.ndarray:
        key = (h, w)
        cached = self._hp_mask_cache.get(key)
        if cached is not None:
            return cached
        cy, cx = h // 2, w // 2
        yy, xx = np.meshgrid(np.arange(h, dtype=np.float32), np.arange(w, dtype=np.float32), indexing="ij")
        dist = np.sqrt((yy - cy) ** 2 + (xx - cx) ** 2)
        mask = (dist > (min(h, w) // 16)).astype(np.float32)[None, None, :, :]
        self._hp_mask_cache[key] = mask
        return mask

    def __call__(self, rgb: np.ndarray) -> np.ndarray:
        """Compute 24-channel forensic stack from RGB float32 array in [0, 1]."""
        squeeze_batch = False
        if rgb.ndim == 3:
            rgb = rgb[None, ...]
            squeeze_batch = True

        rgb = np.ascontiguousarray(rgb, dtype=np.float32)
        _, _, h, w = rgb.shape
        r = rgb[:, 0:1, :, :]
        g = rgb[:, 1:2, :, :]
        b = rgb[:, 2:3, :, :]

        # 1. YCbCr color channels
        y = np.float32(0.299) * r + np.float32(0.587) * g + np.float32(0.114) * b
        cb = np.float32(-0.168736) * r - np.float32(0.331264) * g + np.float32(0.500) * b
        cr = np.float32(0.500) * r - np.float32(0.418688) * g - np.float32(0.081312) * b

        # 2. Native-scale 3x3 (f3 + lbp) and 5x5 SRM residuals
        f3_and_lbp = _conv2d_single_in_channel(y, self._k3_lbp_t, 3, 3, pad=1, stride=1, pad_mode="constant")
        f3_native = f3_and_lbp[:, :3, :, :]
        lbp_diffs = f3_and_lbp[:, 3:, :, :]
        f5_native = _conv2d_single_in_channel(y, self._k5_t, 5, 5, pad=2, stride=1, pad_mode="constant")
        res_native = np.concatenate([f3_native, f5_native], axis=1)

        # 3. Half-scale SRM residuals + bilinear upsample
        hh, hw = h // 2, w // 2
        y_half = y[:, :, : hh * 2, : hw * 2].reshape(y.shape[0], 1, hh, 2, hw, 2).mean(axis=(3, 5), dtype=np.float32)
        f3_half = _conv2d_single_in_channel(y_half, self._k3_t, 3, 3, pad=1, stride=1, pad_mode="constant")
        f5_half = _conv2d_single_in_channel(y_half, self._k5_t, 5, 5, pad=2, stride=1, pad_mode="constant")
        res_half = self._bilinear_resize(np.concatenate([f3_half, f5_half], axis=1), h, w)

        # 4. Daubechies-4 (db4) wavelet detail subbands
        wave_sub = _conv2d_single_in_channel(y, self._k_wave_t, 8, 8, pad=3, stride=2, pad_mode="reflect")
        wave = self._bilinear_resize(wave_sub, h, w)

        # 5. PRNU sensor noise residual
        edge_mag = np.maximum(np.abs(f3_native[:, 1:2]) + np.abs(f3_native[:, 2:3]), np.float32(1e-5))
        edge_gate = np.float32(1.0) / (np.float32(1.0) + np.float32(15.0) * edge_mag)
        prnu = f5_native[:, 1:2] * edge_gate

        # 6. Soft-LBP micro-texture contrast
        lbp_bits = np.float32(1.0) / (np.float32(1.0) + np.exp(-np.clip(lbp_diffs * np.float32(64.0), -40.0, 40.0)))
        lbp = (lbp_bits * self._lbp_weights).sum(axis=1, keepdims=True, dtype=np.float32)

        # 7. Localized 8x8 DCT high-frequency spectral energy
        dct_both = _conv2d_single_in_channel(y, self._k_dct_both_t, 8, 8, pad=2, stride=2, pad_mode="reflect")
        energy_axial = np.log1p(np.abs(dct_both[:, :16]).mean(axis=1, keepdims=True, dtype=np.float32) * np.float32(16.0))
        energy_diag = np.log1p(np.abs(dct_both[:, 16:]).mean(axis=1, keepdims=True, dtype=np.float32) * np.float32(16.0))
        dct_channels = self._bilinear_resize(np.concatenate([energy_axial, energy_diag], axis=1), h, w)

        forensic_17 = np.concatenate([res_native, res_half, wave, prnu, lbp, dct_channels], axis=1)
        if self.standardize_forensic:
            mean = forensic_17.mean(axis=(-2, -1), keepdims=True, dtype=np.float32)
            std = np.maximum(forensic_17.std(axis=(-2, -1), keepdims=True, ddof=1).astype(np.float32), np.float32(1e-5))
            forensic_17 = np.clip((forensic_17 - mean) / std, -6.0, 6.0)

        y_norm = (y - np.float32(0.5)) * np.float32(2.0)
        cb_norm = cb * np.float32(2.0)
        cr_norm = cr * np.float32(2.0)
        base_20_feats = np.concatenate([y_norm, cb_norm, cr_norm, forensic_17], axis=1)

        # 8. 2D FFT spectral channels (20..23)
        fft_y = np.fft.fftshift(_fft2_float32(y), axes=(-2, -1))
        log_mag_y = np.log1p(np.abs(fft_y).astype(np.float32))
        ch_fft0 = (log_mag_y - log_mag_y.mean(axis=(-2, -1), keepdims=True)) / (
            log_mag_y.std(axis=(-2, -1), keepdims=True, ddof=1).astype(np.float32) + np.float32(1e-6)
        )

        hp_mag = log_mag_y * self._get_hp_mask(h, w)
        ch_fft1 = (hp_mag - hp_mag.mean(axis=(-2, -1), keepdims=True)) / (
            hp_mag.std(axis=(-2, -1), keepdims=True, ddof=1).astype(np.float32) + np.float32(1e-6)
        )

        fft_c = np.fft.fftshift(_fft2_float32(cb - cr), axes=(-2, -1))
        log_mag_c = np.log1p(np.abs(fft_c).astype(np.float32))
        ch_fft2 = (log_mag_c - log_mag_c.mean(axis=(-2, -1), keepdims=True)) / (
            log_mag_c.std(axis=(-2, -1), keepdims=True, ddof=1).astype(np.float32) + np.float32(1e-6)
        )

        blurred_spec = _avg_pool2d_k9_s1_p4(log_mag_y)
        spec_residual = log_mag_y - blurred_spec
        ch_fft3 = (spec_residual - spec_residual.mean(axis=(-2, -1), keepdims=True)) / (
            spec_residual.std(axis=(-2, -1), keepdims=True, ddof=1).astype(np.float32) + np.float32(1e-6)
        )

        out = np.concatenate([base_20_feats, ch_fft0, ch_fft1, ch_fft2, ch_fft3], axis=1).astype(np.float32, copy=False)
        if squeeze_batch:
            return out[0]
        return out


def prepare_pair_3crop_np(img: Any, image_size: int = 256) -> Tuple[np.ndarray, np.ndarray]:
    """PyTorch-free global RGB + fixed 3-crop native RGB preprocessor."""
    s = int(image_size)
    if not isinstance(img, Image.Image):
        img = Image.open(img)
    if getattr(img, "mode", None) != "RGB":
        img = img.convert("RGB")

    w, h = img.size
    arr_u8 = np.asarray(img, dtype=np.uint8)
    x = np.ascontiguousarray(arr_u8.transpose(2, 0, 1), dtype=np.float32) / np.float32(255.0)

    if h == s and w == s:
        glob = x
    else:
        glob_img = img.resize((s, s), Image.Resampling.BICUBIC)
        glob = np.ascontiguousarray(
            np.asarray(glob_img, dtype=np.uint8).transpose(2, 0, 1), dtype=np.float32
        ) / np.float32(255.0)
        glob = np.clip(glob, 0.0, 1.0)

    if h < s or w < s:
        pad_h = max(0, s - h)
        pad_w = max(0, s - w)
        pad_mode = "reflect" if (h > pad_h and w > pad_w) else "edge"
        x = np.pad(x, ((0, 0), (0, pad_h), (0, pad_w)), mode=pad_mode)
        _, h, w = x.shape

    max_y = max(0, h - s)
    max_x = max(0, w - s)
    mid_y = max_y // 2
    mid_x = max_x // 2

    coords = (
        (mid_y, mid_x),
        (0, 0),
        (0, mid_x),
    )
    crops = np.stack([x[:, top : top + s, left : left + s] for top, left in coords], axis=0)
    return np.ascontiguousarray(glob, dtype=np.float32), np.ascontiguousarray(crops, dtype=np.float32)
