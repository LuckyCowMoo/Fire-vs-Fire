#!/usr/bin/env bash
# Fire vs Fire macOS Native Host installer (Apple Silicon arm64 and Intel x86_64).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
VENV_DIR="$REPO_ROOT/.venv"
HOST_SCRIPT="$SCRIPT_DIR/echo_host_V2.py"
ARCH="$(uname -m)"

FIREFOX_EXT_ID="${1:-firevsfire@luckycowmoo.github.io}"
HOST_NAME="com.aidetector.classifier"
SHIM_DIR="$HOME/Library/Application Support/FireVsFire"
SHIM_PATH="$SHIM_DIR/run_host.sh"

emit_stage() {
  if [ "${FVF_GUI_MODE:-0}" = "1" ]; then
    printf '[::FVF_STAGE::]%s|%s|%s\n' "$1" "$2" "$3"
  fi
}

emit_stage 5 12 "Checking macOS architecture and Python..."
echo "Architecture: macOS ($ARCH)"

# Ensure Homebrew paths are in PATH even when launched from Finder without login shell profile.
for bp in "/opt/homebrew/bin" "/usr/local/bin" "/Library/Frameworks/Python.framework/Versions/Current/bin"; do
  if [ -d "$bp" ] && [[ ":$PATH:" != *":$bp:"* ]]; then
    export PATH="$bp:$PATH"
  fi
done

check_python_candidate() {
  local cand="$1"
  [ -n "$cand" ] || return 1
  [ -x "$cand" ] || return 1
  local ver
  ver="$("$cand" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")' 2>/dev/null || true)"
  [ -n "$ver" ] || return 1
  local major="${ver%%.*}"
  local minor="${ver#*.}"
  if [ "$major" -eq 3 ] && [ "$minor" -ge 10 ] 2>/dev/null; then
    echo "$cand|$ver"
    return 0
  fi
  return 1
}

find_python() {
  local candidates=()
  if [ "$ARCH" = "x86_64" ]; then
    # PyTorch 2.2.2 Intel macOS wheels support Python 3.10-3.12.
    candidates=(
      "/usr/local/bin/python3.11"
      "/usr/local/bin/python3.12"
      "/usr/local/bin/python3.10"
      "/Library/Frameworks/Python.framework/Versions/3.11/bin/python3"
      "/Library/Frameworks/Python.framework/Versions/3.12/bin/python3"
      "/Library/Frameworks/Python.framework/Versions/3.10/bin/python3"
      "$(command -v python3.11 || true)"
      "$(command -v python3.12 || true)"
      "$(command -v python3.10 || true)"
      "/usr/local/bin/python3"
      "/opt/homebrew/bin/python3.11"
      "/opt/homebrew/bin/python3.12"
      "$(command -v python3 || true)"
    )
  else
    candidates=(
      "/opt/homebrew/bin/python3.12"
      "/opt/homebrew/bin/python3.11"
      "/opt/homebrew/bin/python3.13"
      "/opt/homebrew/bin/python3.10"
      "/Library/Frameworks/Python.framework/Versions/3.12/bin/python3"
      "/Library/Frameworks/Python.framework/Versions/3.11/bin/python3"
      "/Library/Frameworks/Python.framework/Versions/3.13/bin/python3"
      "/Library/Frameworks/Python.framework/Versions/3.10/bin/python3"
      "$(command -v python3.12 || true)"
      "$(command -v python3.11 || true)"
      "$(command -v python3.13 || true)"
      "$(command -v python3.10 || true)"
      "/opt/homebrew/bin/python3"
      "/usr/local/bin/python3"
      "$(command -v python3 || true)"
    )
  fi

  local local_py_dir="$REPO_ROOT/.python"
  if [ -d "$local_py_dir" ]; then
    while IFS= read -r local_bin; do
      [ -n "$local_bin" ] && candidates+=("$local_bin")
    done < <(find "$local_py_dir" -maxdepth 4 -type f -name 'python3*' 2>/dev/null | sort -r)
  fi

  local res=""
  for c in "${candidates[@]}"; do
    if res="$(check_python_candidate "$c")"; then
      echo "$res"
      return 0
    fi
  done
  return 1
}

install_portable_python_311() {
  local uv_target
  if [ "$ARCH" = "x86_64" ]; then
    uv_target="x86_64-apple-darwin"
  else
    uv_target="aarch64-apple-darwin"
  fi

  local uv_dir="$REPO_ROOT/.uv"
  local py_dir="$REPO_ROOT/.python"
  local uv_bin=""

  if [ -d "$uv_dir" ]; then
    uv_bin="$(find "$uv_dir" -maxdepth 3 -type f -name 'uv' 2>/dev/null | head -n 1 || true)"
  fi

  if [ -z "$uv_bin" ] || [ ! -x "$uv_bin" ]; then
    local uv_tar
    uv_tar="$(mktemp /tmp/fvf_uv.XXXXXX.tar.gz)"
    local uv_url="https://github.com/astral-sh/uv/releases/latest/download/uv-${uv_target}.tar.gz"
    emit_stage 12 22 "Downloading standalone Python runtime..."
    echo "Python 3.10+ not found. Auto-downloading standalone Python 3.11 ($uv_target)..."
    if ! curl -fsSL "$uv_url" -o "$uv_tar"; then
      rm -f "$uv_tar"
      return 1
    fi
    mkdir -p "$uv_dir"
    tar -xzf "$uv_tar" -C "$uv_dir"
    rm -f "$uv_tar"
    uv_bin="$(find "$uv_dir" -maxdepth 3 -type f -name 'uv' 2>/dev/null | head -n 1 || true)"
    [ -n "$uv_bin" ] && chmod +x "$uv_bin" || true
  fi

  [ -n "$uv_bin" ] && [ -x "$uv_bin" ] || return 1
  mkdir -p "$py_dir"
  "$uv_bin" python install 3.11 --install-dir "$py_dir" --no-progress
}

PY_FOUND="$(find_python || true)"
if [ -z "$PY_FOUND" ]; then
  if command -v brew >/dev/null 2>&1; then
    echo "Python 3.10+ not found. Installing python@3.11 via Homebrew..."
    brew install python@3.11 || true
    PY_FOUND="$(find_python || true)"
  fi
fi

if [ -z "$PY_FOUND" ]; then
  install_portable_python_311 || true
  PY_FOUND="$(find_python || true)"
fi

if [ -z "$PY_FOUND" ]; then
  echo ""
  echo "[!] Could not find or auto-install Python 3.10+."
  echo "    Check your internet connection, or install Python 3.11 from: https://www.python.org/downloads/macos/"
  exit 1
fi

PYTHON_BIN="${PY_FOUND%%|*}"
PYTHON_VER="${PY_FOUND#*|}"
PYTHON_MINOR="${PYTHON_VER#*.}"
echo "Using Python $PYTHON_VER at: $PYTHON_BIN"

# Install OpenMP runtime (needed by LightGBM Mimir classifier) if Homebrew is available.
if command -v brew >/dev/null 2>&1; then
  if ! brew list libomp >/dev/null 2>&1; then
    emit_stage 22 28 "Installing OpenMP acceleration runtime..."
    echo "Installing OpenMP runtime (libomp) via Homebrew for LightGBM..."
    brew install libomp || echo "[Warning] Could not install libomp via brew; LightGBM models may require 'brew install libomp'."
  fi
fi

# Create or validate virtual environment.
emit_stage 28 38 "Preparing isolated Python environment..."
RECREATE_VENV=0
if [ ! -x "$VENV_DIR/bin/python" ]; then
  RECREATE_VENV=1
elif ! "$VENV_DIR/bin/python" -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" 2>/dev/null; then
  RECREATE_VENV=1
fi

if [ "$RECREATE_VENV" -eq 1 ]; then
  echo "Creating Python virtual environment at .venv..."
  rm -rf "$VENV_DIR"
  "$PYTHON_BIN" -m venv "$VENV_DIR"
fi

VENV_PY="$VENV_DIR/bin/python"
echo "Upgrading pip and packaging tools..."
"$VENV_PY" -m pip install --upgrade pip setuptools wheel

if [ "$ARCH" = "x86_64" ]; then
  emit_stage 38 90 "Installing AI and hardware acceleration packages..."
  echo "Installing Intel Mac (x86_64) dependencies..."
  if [ "$PYTHON_MINOR" -le 12 ] 2>/dev/null; then
    if ! "$VENV_PY" -m pip install \
      "torch==2.2.2" \
      "torchvision==0.17.2" \
      "numpy>=1.24.1,<2.0" \
      "onnxruntime>=1.18.0,<1.24.0" \
      "timm>=1.0.20" \
      "safetensors>=0.4.0" \
      "PyWavelets>=1.5.0" \
      "scipy>=1.13.0" \
      "scikit-learn>=1.5.0" \
      "pillow>=10.0.0" \
      "tqdm>=4.66.0" \
      "transformers>=4.40.0" \
      "lightgbm>=4.3.0" \
      "joblib>=1.3.0" \
      "onnx>=1.16.0"; then
      echo "[Warning] Full PyTorch install failed on Intel Mac; installing ONNX-only runtime stack..."
      "$VENV_PY" -m pip install \
        "numpy>=1.24.1,<2.0" \
        "onnxruntime>=1.18.0,<1.24.0" \
        "PyWavelets>=1.5.0" \
        "scipy>=1.13.0" \
        "scikit-learn>=1.5.0" \
        "pillow>=10.0.0" \
        "tqdm>=4.66.0" \
        "transformers>=4.40.0" \
        "lightgbm>=4.3.0" \
        "joblib>=1.3.0" \
        "onnx>=1.16.0"
    fi
  else
    echo "[Warning] Python $PYTHON_VER detected on Intel Mac; PyTorch 2.2.2 requires Python 3.10-3.12."
    echo "          Installing ONNX runtime stack (all ONNX models remain supported)."
    "$VENV_PY" -m pip install \
      "numpy>=1.24.1,<2.0" \
      "onnxruntime>=1.18.0,<1.24.0" \
      "PyWavelets>=1.5.0" \
      "scipy>=1.13.0" \
      "scikit-learn>=1.5.0" \
      "pillow>=10.0.0" \
      "tqdm>=4.66.0" \
      "transformers>=4.40.0" \
      "lightgbm>=4.3.0" \
      "joblib>=1.3.0" \
      "onnx>=1.16.0"
  fi
else
  emit_stage 38 90 "Installing Apple Silicon AI & GPU acceleration..."
  echo "Installing Apple Silicon ($ARCH) dependencies (PyTorch MPS + ONNX CoreML/CPU)..."
  "$VENV_PY" -m pip install -r "$REPO_ROOT/requirements.txt"
fi

# Verify core imports.
emit_stage 91 95 "Verifying AI runtime..."
"$VENV_PY" -c "import PIL, numpy; print('Verified Python environment:', numpy.__version__)"
"$VENV_PY" -c "import onnxruntime as ort; print('ONNX Runtime providers:', ort.get_available_providers())" || true

# Write space-safe native host launcher shim and browser manifests via Python.
emit_stage 95 100 "Connecting Fire vs Fire to your browsers..."
"$VENV_PY" - "$VENV_PY" "$HOST_SCRIPT" "$SHIM_PATH" "$HOST_NAME" "$FIREFOX_EXT_ID" <<'PYEOF'
import json
import os
import shlex
import sys
from pathlib import Path

venv_py, host_script, shim_path_str, host_name, firefox_ext_id = sys.argv[1:6]
home = Path.home()
shim_path = Path(shim_path_str)
shim_path.parent.mkdir(parents=True, exist_ok=True)

shim_content = (
    "#!/usr/bin/env bash\n"
    f"exec {shlex.quote(venv_py)} -u -B {shlex.quote(host_script)} \"$@\"\n"
)
shim_path.write_text(shim_content, encoding="utf-8", newline="\n")
os.chmod(shim_path, 0o755)
print(f"Wrote launcher shim: {shim_path}")

# Discover any unpacked Chromium Fire Vs Fire extension IDs alongside store IDs.
known_chromium_ids = [
    "edenejcphnkefnicbnfgeidiihhbiiaa",
    "cmdmojmleokgadmlmanljfnodkklfjdh",
    "fgnohkfpjoljnhbhifhaogknkddfhhgj",
]

chromium_browser_bases = [
    ("Google Chrome", home / "Library/Application Support/Google/Chrome"),
    ("Microsoft Edge", home / "Library/Application Support/Microsoft Edge"),
    ("Brave", home / "Library/Application Support/BraveSoftware/Brave-Browser"),
    ("Chromium", home / "Library/Application Support/Chromium"),
    ("Vivaldi", home / "Library/Application Support/Vivaldi"),
    ("Arc", home / "Library/Application Support/Arc/User Data"),
]

discovered_ids = []
for _, base in chromium_browser_bases:
    if not base.exists():
        continue
    profile_dirs = [base / "Default"] + sorted(base.glob("Profile *"))
    for pdir in profile_dirs:
        if not pdir.is_dir():
            continue
        for pref_name in ("Secure Preferences", "Preferences"):
            pfile = pdir / pref_name
            if not pfile.exists():
                continue
            try:
                data = json.loads(pfile.read_text(encoding="utf-8", errors="ignore"))
                settings = ((data.get("extensions") or {}).get("settings")) or {}
                for ext_id, ext_info in settings.items():
                    if not isinstance(ext_info, dict):
                        continue
                    manifest = ext_info.get("manifest") or {}
                    ext_name = str(manifest.get("name") or "")
                    ext_path = str(ext_info.get("path") or "")
                    if "fire vs fire" in ext_name.lower() or "fire-vs-fire" in ext_path.lower():
                        if ext_id and ext_id not in discovered_ids:
                            discovered_ids.append(ext_id)
            except Exception:
                pass

all_chromium_ids = []
for eid in known_chromium_ids + discovered_ids:
    if eid and eid not in all_chromium_ids:
        all_chromium_ids.append(eid)

allowed_origins = [f"chrome-extension://{eid}/" for eid in all_chromium_ids]
if discovered_ids:
    print("Discovered local unpacked extension IDs:", ", ".join(discovered_ids))

firefox_manifest = {
    "name": host_name,
    "description": "Local AI classifier bridge (Firefox)",
    "path": str(shim_path),
    "type": "stdio",
    "allowed_extensions": [firefox_ext_id, "template@example.com"],
}

chromium_manifest = {
    "name": host_name,
    "description": "Local AI classifier bridge (Chromium)",
    "path": str(shim_path),
    "type": "stdio",
    "allowed_origins": allowed_origins,
}

# Register Firefox manifest.
ff_dir = home / "Library/Application Support/Mozilla/NativeMessagingHosts"
ff_dir.mkdir(parents=True, exist_ok=True)
ff_json = ff_dir / f"{host_name}.json"
ff_json.write_text(json.dumps(firefox_manifest, indent=4) + "\n", encoding="utf-8", newline="\n")
print(f"Registered Firefox manifest: {ff_json}")

# Register Chromium-family manifests.
for browser_name, base in chromium_browser_bases:
    nm_dir = base / "NativeMessagingHosts"
    nm_dir.mkdir(parents=True, exist_ok=True)
    nm_json = nm_dir / f"{host_name}.json"
    nm_json.write_text(json.dumps(chromium_manifest, indent=4) + "\n", encoding="utf-8", newline="\n")
    print(f"Registered {browser_name} manifest: {nm_json}")
PYEOF

echo ""
echo "Native Messaging manifests installed cleanly."
emit_stage 100 100 "Installation complete!"
