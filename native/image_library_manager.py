"""Local replacement image library manager and on-device storage telemetry.

Stores curated public-domain image libraries (NASA Space Photography, The Met
Museum Open Access) under ``native/image_libraries/<id>/`` and references
user-chosen local folders in place via ``native/image_libraries/custom_libraries.json``.
"""

from __future__ import annotations

import base64
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
from io import BytesIO
import json
import math
import os
from pathlib import Path
import random
import re
import shutil
import ssl
import subprocess
import sys
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple
import urllib.parse
from urllib.request import Request, urlopen

IMAGE_EXTENSIONS = frozenset({".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"})
USER_AGENT = "FireVsFire/0.1.8 (https://github.com/LuckyCowMoo/Fire-vs-Fire)"
DEFAULT_PACK_COUNT = 240
MIN_IMAGE_DIM = 600
JPEG_QUALITY = 95

BUILTIN_LIBRARIES: Dict[str, Dict[str, Any]] = {
    "nasa_space": {
        "id": "nasa_space",
        "name": "NASA Space Photography",
        "description": "Nebulae, galaxies, Earth from orbit photography, and more captured by NASA.",
        "source": "NASA Images API (Public Domain)",
        "target_count": 300,
        "estimated_mb": 43,
    },
    "met_art": {
        "id": "met_art",
        "name": "The Met Open Access",
        "description": "Paintings and fine art from The Metropolitan Museum of Art.",
        "source": "The Met Collection API (CC0)",
        "target_count": DEFAULT_PACK_COUNT,
        "estimated_mb": 34,
    },
}

_EXCLUDED_NASA_IDS = frozenset({
    "9712113", "gsfc_20171208_archive_e000333", "gsfc_20171208_archive_e000357",
    "gsfc_20171208_archive_e000353", "gsfc_20171208_archive_e000119",
    "gsfc_20171208_archive_e000495", "gsfc_20171208_archive_e000179",
    "gsfc_20171208_archive_e002093",
    "pia20686", "pia20688", "pia03153", "pia01341", "pia00545",
    "pia09109", "pia04214", "pia24577", "pia21897", "pia21780",
    "pia25730", "pia24301", "pia24820", "pia22940", "pia14412",
    "pia24425", "pia24525", "pia23824", "pia23823", "pia25738", "pia25656",
    "nhq202206290023", "nhq202112230021", "nhq202112250019", "nhq202112250025",
    "nhq202202070002", "nhq202204200002", "nhq202207120010", "nhq202102180105",
    "nhq202608290007",
    "acd17-0168-001", "jsc2025e042500", "jsc2006e53521", "jsc2026e403171", "jsc2026e425223",
    "ksc-20260329-ph-kls01_0034", "ksc-2014-1718", "ksc-20170828-ph_jbs01_0236",
    "201107070009hq", "sts129-s-056", "sls_2026_apr20_cs3rollout_bch-17",
    "201311060025hq", "201305280002hq",
    "s112e05239", "iss072e422431", "s94-39771", "s113e05175",
    "iss036e013069", "iss036e014852", "iss010e14763", "iss010e20747",
    "iss040e088794", "iss042e238515", "s93-37890", "iss005e09725",
    "s96-12819", "s134e009126", "sts112-332-002", "iss036e012174",
    "sts082-344-018", "s112e05488", "sts112-336-035", "iss005e17071",
    "iss014e13528", "iss013e48752", "iss003e6261", "iss017e010985",
    "s65-11363", "6890492",
    "s75-30515", "arc-1971-as14-66-9228", "as09-23-3595", "s74-05269",
    "ast-05-263", "6972224", "6762209", "s68-56007", "ast-006-344",
    "s69-34040", "as09-23-3596", "ast-008-499", "s69-19794", "s68-17301",
    "0100729", "s74-17843", "ksc-2012-1845", "s69-19792", "s75-21063",
    "s73-02395", "s74-24913", "ast-006-318", "s66-05109", "108-ksc-68p-0407",
    "s69-26150", "ast-003-189", "ast-005-290", "s68-51302", "ast-3-191",
    "s75-22785", "ast-005-296", "ast-005-305", "s75-28504", "s75-27290",
    "arc-1974-ac73-9344", "ksc-2012-1867", "grc-1979-c-02339", "ksc-07pd-0076",
})

_EXCLUDED_NASA_SHOOT_PREFIXES = (
    "gsfc_20161102_2016-21507",
    "gsfc_20170331_2017-11028",
    "nhq20220629",
    "ksc-07pd-",
    "sls_2026_apr20_cs3rollout",
)

_NASA_REJECT_RE = re.compile(
    r"\b("
    r"artist|artists|art concept|art concepts|concept|illustration|illustrates|drawing|diagram|"
    r"chart|graph|plot|infographic|montage|photomontage|collage|poster|emblem|logo|patch|plaque|map of|"
    r"annotated|labeled|comparison|animation|simulation|simulated eva|exhibit|museum|schematic|blueprint|"
    r"briefing|town hall|panel|press conference|news conference|keynote|symposium|ceremony|award|visits|talking|"
    r"talks to|speaking|speech|interview|president|administrator|director|dr\.|selfie|"
    r"headshot|crew portrait|group photo|cryocooler|spin table|cleanroom|clean room|"
    r"high bay|laboratory|testing|inspection|inspecting|mating|packing|unboxing|unveiling|"
    r"revealed|mirror alignment|mirror segment|mirror halfway|alignment image|hardware|"
    r"mission control|flight controllers|on console|cockpit|cabin|hatchway|controls of|radio-telephone|backup crew|"
    r"protocol|pre-delivery|instrument|model|rocket model|spectrometer|"
    r"changeout room|inside the lunar module|history of|space agency astronaut|"
    r"virtual reality|chapea|wetf|quest airlock|in the airlock|in airlock|airlock|"
    r"stowed|overgarment|flight deck|middeck|sm during|pirs during|eva prep|prepares for eva|live at one times square"
    r")\b",
    re.IGNORECASE,
)

_OPAQUE_CODE_TITLE_RE = re.compile(
    r"^(?:n/a|[A-Z]{2,5}[-_]?\d+[-A-Z0-9_]*|iss\d+e\d+|as\d+-\d+-\d+|s\d+-\d+|\d{6,}|EMU\s*\d+.*)$",
    re.IGNORECASE,
)

_EXCLUDED_MET_TITLES = frozenset({
    "bacchiacca madonna col bambino",
    "cleopatra by cagnacci",
    "arthur bowen davies artemis",
    "joos van cleve the holy family",
    "joos van cleve virgin and child",
    "madonna and child painting by francesco granacci metropolitan museum of art new york city 20231006 130822",
    "master of the female half lengths virgin and child",
    "master of the mansi magdalen virgin and child",
    "portrait of louis n kenton 1900",
    "paul c zanne still life with apples and pears",
    "paul cezanne still life with apples and pears",
    "roses and lilies by henri fantin latour at the metropolitan museum of art",
    "the golden age oil on copper painting by joachim wtewael 1605",
    "angelica kauffmann the victory of eros 39 184 19",
    "eug ne delacroix les natchez 1835",
    "eugene delacroix les natchez 1835",
    "eve with cain and abel",
    "joos van cleve workshop the holy family",
    "mr and mrs i n phelps stokes 1897",
    "mrs hugh hammersley 1892",
    "metropolitan museum of art veronese boy with a greyhound",
    "portrait of a young woman by fragonard late 1770s metropolitan museum of art 65 226",
    "william morris hunt the bathers 1877",
    "bain la grenouill re by claude monet in the metropolitan museum of art",
    "bain a la grenouillere by claude monet in the metropolitan museum of art",
    "bacchiacca leda e il cigno",
    "henri lehmann study of a female nude the metropolitan museum of art",
    "lady with the rose charlotte louise burckhardt 1882",
    "joos van cleve the last judgment",
    "lucas cranach d venus und amor",
    "lucas cranach d a venus und amor",
    "metropolitan museum of art washington crossing the delaware dsc 3969 ad",
    "paul c zanne mont sainte victoire and the viaduct of the arc river valley",
    "paul cezanne mont sainte victoire and the viaduct of the arc river valley",
    "the wyndham sisters 1899",
    "william fraser of reelig",
    "amedeo modigliani reclining nude the metropolitan museum of art",
    "antonio zucchi three dancing nymphs and a reclining cupid in a landscape 1982 315",
    "anonymous portrait of george washington 83 2 102",
    "henri lehmann study of a female nude 2003 42 38",
    "lucas cranach d venus mit amor als honigdieb",
    "lucas cranach d a venus mit amor als honigdieb",
    "self portrait painting by rembrandt",
    "the lute player by caravaggio at metropolitan museum of art",
    "the feast of achelo s by peter paul rubens at metropolitan museum of art",
    "the feast of achelous by peter paul rubens at metropolitan museum of art",
    "anonymous landscape 13 100 59",
    "anonymous landscape in the style of ni zan 13 100 44",
    "anonymous landscape in the style of huang gongwang 13 100 63",
    "anonymous landscape of qin palaces 38 31 2",
    "anonymous landscape 13 100 49",
    "anonymous landscape 13 100 73",
    "anonymous rainy landscape 47 18 134",
})

_EXCLUDED_MET_SLUGS = frozenset({
    "bacchiacca_-_madonna_col_bambino_(metropolitan_museum_of_art)",
    "cleopatra_by_cagnacci_(metropolitan_museum_of_art)",
    "arthur_bowen_davies_-_artemis_(metropolitan_museum_of_art,_new_york)",
    "joos_van_cleve_-_the_holy_family_(metropolitan_museum_of_art)",
    "joos_van_cleve_-_virgin_and_child_(metropolitan_museum_of_art)",
    "madonna_and_child_%e2%80%93_painting_by_francesco_granacci,_metropolitan_museum_of_art,_new_york_city,_20231006_130822",
    "madonna_and_child_\u2013_painting_by_francesco_granacci,_metropolitan_museum_of_art,_new_york_city,_20231006_130822",
    "master_of_the_female_half-lengths_-_virgin_and_child_(metropolitan_museum_of_art)",
    "master_of_the_mansi_magdalen_-_virgin_and_child_(metropolitan_museum_of_art)",
    "master_of_the_female_half-lengths_-_virgin_and_child_(metropolitan_museum_of_art)fxd",
    "portrait_of_louis_n._kenton,_1900,_metropolitan_museum_of_art",
    "paul_c\u00e9zanne-still_life_with_apples_and_pears-the_metropolitan_museum_of_art",
    "roses_and_lilies_by_henri_fantin-latour_at_the_metropolitan_museum_of_art",
    "'the_golden_age',_oil_on_copper_painting_by_joachim_wtewael,_1605,_metropolitan_museum_of_art",
    "angelica_kauffmann_-_the_victory_of_eros_-_39.184.19_-_metropolitan_museum_of_art",
    "eug\u00e8ne_delacroix_-_les_natchez,_1835_(metropolitan_museum_of_art)",
    "eug\u00e8ne_delacroix_-_les_natchez,_1835_(metropolitan_museum_of_art)fxd",
    "eve_with_cain_and_abel_met_ep38.178",
    "joos_van_cleve_(workshop)_-_the_holy_family_(metropolitan_museum_of_art)",
    "mr._and_mrs._i.n._phelps_stokes,_1897,_metropolitan_museum_of_art",
    "mrs._hugh_hammersley,_1892,_metropolitan_museum_of_art",
    "metropolitan_museum_of_art,_veronese,_boy_with_a_greyhound",
    "'portrait_of_a_young_woman',_by_fragonard,_late_1770s,_metropolitan_museum_of_art,_65.226",
    "william_morris_hunt_-_the_bathers,_1877_(metropolitan_museum_of_art)",
    "bain_\u00e0_la_grenouill\u00e8re_by_claude_monet_in_the_metropolitan_museum_of_art",
    "bacchiacca_-_leda_e_il_cigno_(metropolitan_museum_of_art)",
    "henri_lehmann,_study_of_a_female_nude,_the_metropolitan_museum_of_art",
    "lady_with_the_rose_(charlotte_louise_burckhardt),_1882,_metropolitan_museum_of_art",
    "joos_van_cleve_-_the_last_judgment_(metropolitan_museum_of_art)",
    "lucas_cranach_d._\u00e4._-_venus_und_amor_(metropolitan_museum_of_art)",
    "metropolitan_museum_of_art,_veronese,_boy_with_a_greyhound-1",
    "metropolitan_museum_of_art_washington_crossing_the_delaware_dsc_3969_ad",
    "paul_c\u00e9zanne-mont_sainte-victoire_and_the_viaduct_of_the_arc_river_valley-metropolitan_museum_of_art",
    "the_wyndham_sisters,_1899,_metropolitan_museum_of_art",
    "william_fraser_of_reelig,_metropolitan_museum_of_art",
    "amedeo_modigliani_reclining_nude_the_metropolitan_museum_of_art",
    "antonio_zucchi_-_three_dancing_nymphs_and_a_reclining_cupid_in_a_landscape_-_1982.315_-_metropolitan_museum_of_art",
    "anonymous_-_portrait_of_george_washington_-_83.2.102_-_metropolitan_museum_of_art",
    "henri_lehmann_-_study_of_a_female_nude_-_2003.42.38_-_metropolitan_museum_of_art",
    "lucas_cranach_d._\u00e4._-_venus_mit_amor_als_honigdieb_(metropolitan_museum_of_art)",
    "self-portrait_painting_by_rembrandt-metropolitan_museum_of_art-2",
    "the_lute_player_by_caravaggio_at_metropolitan_museum_of_art",
    "the_feast_of_achelous_by_peter_paul_rubens_at_metropolitan_museum_of_art",
    "anonymous_-_landscape_-_13.100.59_-_metropolitan_museum_of_art",
    "anonymous_-_landscape_in_the_style_of_ni_zan_-_13.100.44_-_metropolitan_museum_of_art",
    "anonymous_-_landscape_in_the_style_of_huang_gongwang_-_13.100.63_-_metropolitan_museum_of_art",
    "anonymous_-_landscape_of_qin_palaces_-_38.31.2_-_metropolitan_museum_of_art",
    "anonymous_-_landscape_-_13.100.49_-_metropolitan_museum_of_art",
    "anonymous_-_landscape_-_13.100.73_-_metropolitan_museum_of_art",
    "anonymous_-_rainy_landscape_-_47.18.134_-_metropolitan_museum_of_art",
})

_custom_folder_cache: Dict[str, Tuple[float, List[Dict[str, Any]]]] = {}
_builtin_index_cache: Dict[str, Tuple[float, List[Dict[str, Any]]]] = {}
_disabled_lock = threading.Lock()
_session_used_lock = threading.Lock()
_session_used_keys: "OrderedDict[Tuple[str, str], set]" = OrderedDict()
_MAX_SESSION_USED_BUCKETS = 160


def _native_dir() -> Path:
    return Path(__file__).resolve().parent


def _repo_root() -> Path:
    return _native_dir().parent


def _libraries_root() -> Path:
    p = _native_dir() / "image_libraries"
    p.mkdir(parents=True, exist_ok=True)
    return p


def _curated_manifest_path() -> Path:
    return _native_dir() / "curated_image_libraries.json"


def _load_curated_whitelist(lib_id: str) -> List[Dict[str, str]]:
    """Load the vetted static whitelist of approved ``(title, url)`` entries for ``lib_id``."""
    manifest = _curated_manifest_path()
    if not manifest.is_file():
        return []
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
        items = data.get(lib_id) if isinstance(data, dict) else None
        if isinstance(items, list):
            return [
                {"url": str(it["url"]).strip(), "title": str(it.get("title") or "").strip()}
                for it in items
                if isinstance(it, dict) and str(it.get("url") or "").strip().startswith("http")
            ]
    except Exception:
        pass
    return []


def _custom_config_path() -> Path:
    return _libraries_root() / "custom_libraries.json"


def _disabled_config_path() -> Path:
    return _libraries_root() / "disabled_images.json"


def _load_disabled_map() -> Dict[str, List[str]]:
    cfg = _disabled_config_path()
    if not cfg.is_file():
        return {}
    try:
        data = json.loads(cfg.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return {
                str(k): [str(x) for x in v if x]
                for k, v in data.items()
                if isinstance(v, list)
            }
    except Exception:
        pass
    return {}


def _save_disabled_map(mapping: Dict[str, List[str]]) -> None:
    cfg = _disabled_config_path()
    cfg.parent.mkdir(parents=True, exist_ok=True)
    cleaned = {k: sorted(set(v)) for k, v in mapping.items() if v}
    cfg.write_text(json.dumps(cleaned, indent=2, ensure_ascii=False), encoding="utf-8")


def _get_disabled_set(lib_id: str) -> set:
    with _disabled_lock:
        return set(_load_disabled_map().get(lib_id, []))


def _clear_disabled_for_library(lib_id: str) -> None:
    with _disabled_lock:
        mapping = _load_disabled_map()
        if lib_id in mapping:
            mapping.pop(lib_id, None)
            _save_disabled_map(mapping)


def set_image_library_item_disabled(lib_id: str, image_key: str, disabled: bool) -> Dict[str, Any]:
    lid = str(lib_id or "").strip()
    key = str(image_key or "").strip()
    if not lid or not key:
        return {"ok": False, "error": "Missing libraryId or imageKey."}
    with _disabled_lock:
        mapping = _load_disabled_map()
        cur = set(mapping.get(lid, []))
        if disabled:
            cur.add(key)
        else:
            cur.discard(key)
        mapping[lid] = sorted(cur)
        _save_disabled_map(mapping)
    return {"ok": True, "libraryId": lid, "imageKey": key, "disabled": bool(disabled), "disabledCount": len(cur)}


def _get_ssl_contexts() -> List[Any]:
    contexts: List[Any] = []
    try:
        import certifi
        contexts.append(ssl.create_default_context(cafile=certifi.where()))
    except Exception:
        pass
    try:
        contexts.append(ssl.create_default_context())
    except Exception:
        pass
    try:
        contexts.append(ssl._create_unverified_context())
    except Exception:
        pass
    return contexts


def _http_get_bytes(url: str, timeout: float = 20.0) -> bytes:
    last_exc: Optional[Exception] = None
    req = Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
    for ctx in _get_ssl_contexts():
        try:
            with urlopen(req, context=ctx, timeout=timeout) as resp:
                return resp.read()
        except Exception as exc:
            last_exc = exc
            msg = f"{type(exc).__name__}: {exc}"
            if "SSL" not in msg and "CERTIFICATE" not in msg:
                raise
    if last_exc is not None:
        raise last_exc
    raise RuntimeError("No SSL contexts available")


def _dir_size_bytes(path: Path) -> int:
    if not path.exists():
        return 0
    if path.is_file():
        try:
            return path.stat().st_size
        except OSError:
            return 0
    total = 0
    for root, _dirs, files in os.walk(path):
        for fname in files:
            try:
                total += os.path.getsize(os.path.join(root, fname))
            except OSError:
                pass
    return total


def _load_custom_libraries() -> List[Dict[str, Any]]:
    cfg_path = _custom_config_path()
    if not cfg_path.is_file():
        return []
    try:
        data = json.loads(cfg_path.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return [entry for entry in data if isinstance(entry, dict) and entry.get("id") and entry.get("path")]
    except Exception:
        pass
    return []


def _save_custom_libraries(entries: List[Dict[str, Any]]) -> None:
    cfg_path = _custom_config_path()
    cfg_path.parent.mkdir(parents=True, exist_ok=True)
    cfg_path.write_text(json.dumps(entries, indent=2, ensure_ascii=False), encoding="utf-8")


def _scan_folder_images(folder: Path, limit: int = 2000) -> List[Dict[str, Any]]:
    """Scan a local folder for images and record their dimensions."""
    if not folder.is_dir():
        return []
    try:
        folder_mtime = folder.stat().st_mtime
    except OSError:
        folder_mtime = 0.0
    key = str(folder.resolve())
    cached = _custom_folder_cache.get(key)
    if cached and cached[0] == folder_mtime:
        return cached[1]

    try:
        from PIL import Image
    except Exception:
        Image = None

    entries: List[Dict[str, Any]] = []
    for root, _dirs, files in os.walk(folder):
        for fname in sorted(files):
            if len(entries) >= limit:
                break
            if Path(fname).suffix.lower() not in IMAGE_EXTENSIONS:
                continue
            fpath = Path(root) / fname
            w, h = 1000, 1000
            if Image is not None:
                try:
                    with Image.open(fpath) as im:
                        w, h = im.size
                except Exception:
                    continue
            if w <= 0 or h <= 0:
                continue
            entries.append({
                "path": str(fpath),
                "title": Path(fname).stem.replace("_", " ").replace("-", " ").strip() or fname,
                "width": int(w),
                "height": int(h),
                "aspect": round(float(w) / float(h), 4),
            })
        if len(entries) >= limit:
            break

    _custom_folder_cache[key] = (folder_mtime, entries)
    return entries


def _clean_wikimedia_title(raw_title: str) -> str:
    text = str(raw_title or "").strip()
    if text.lower().startswith("file:"):
        text = text[5:]
    text = re.sub(r"\.[A-Za-z0-9]{2,5}$", "", text)
    text = text.replace("_", " ")
    text = re.sub(r"\s*[-–—]\s*Metropolitan Museum of Art.*$", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s+MET\s+[A-Z0-9._-]+$", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s+", " ", text).strip(" ,-–—")
    return text


def _derive_image_name(lib_id: str, entry: Dict[str, Any], is_builtin: bool = False) -> str:
    title = str(entry.get("title") or "").strip()
    if title:
        return title
    fpath = Path(str(entry.get("path") or ""))
    stem = fpath.stem
    if is_builtin:
        num = stem.replace("img_", "")
        prefix = BUILTIN_LIBRARIES.get(lib_id, {}).get("name") or lib_id
        return f"{prefix} #{num}"
    return stem.replace("_", " ").replace("-", " ").strip() or fpath.name


def _read_builtin_index(lib_id: str) -> List[Dict[str, Any]]:
    lib_dir = _libraries_root() / lib_id
    idx_path = lib_dir / "index.json"
    if idx_path.is_file():
        try:
            mtime = idx_path.stat().st_mtime
        except OSError:
            mtime = 0.0
        cached = _builtin_index_cache.get(lib_id)
        if cached and cached[0] == mtime:
            return cached[1]
        try:
            items = json.loads(idx_path.read_text(encoding="utf-8"))
            if isinstance(items, list):
                valid = []
                for it in items:
                    if not isinstance(it, dict) or not it.get("filename"):
                        continue
                    fpath = lib_dir / it["filename"]
                    if fpath.is_file():
                        valid.append({
                            "path": str(fpath),
                            "key": str(it["filename"]),
                            "title": str(it.get("title") or "").strip(),
                            "url": str(it.get("url") or "").strip(),
                            "width": int(it.get("width") or 1000),
                            "height": int(it.get("height") or 1000),
                            "aspect": float(it.get("aspect") or 1.0),
                        })
                _builtin_index_cache[lib_id] = (mtime, valid)
                return valid
        except Exception:
            pass
    if lib_dir.is_dir():
        return _scan_folder_images(lib_dir)
    return []


def list_image_libraries() -> Dict[str, Any]:
    libraries: List[Dict[str, Any]] = []
    for lib_id, meta in BUILTIN_LIBRARIES.items():
        lib_dir = _libraries_root() / lib_id
        entries = _read_builtin_index(lib_id) if lib_dir.is_dir() else []
        disabled_set = _get_disabled_set(lib_id)
        active_count = sum(1 for e in entries if _entry_key(e, is_builtin=True) not in disabled_set)
        disabled_count = max(0, len(entries) - active_count)
        disk_bytes = _dir_size_bytes(lib_dir) if lib_dir.is_dir() else 0
        whitelist = _load_curated_whitelist(lib_id)
        target_count = len(whitelist) if whitelist else meta["target_count"]
        libraries.append({
            "id": lib_id,
            "name": meta["name"],
            "description": meta["description"],
            "source": meta["source"],
            "kind": "builtin",
            "installed": len(entries) > 0,
            "image_count": len(entries),
            "active_count": active_count,
            "disabled_count": disabled_count,
            "target_count": target_count,
            "disk_bytes": disk_bytes,
            "estimated_mb": meta.get("estimated_mb"),
        })

    for custom in _load_custom_libraries():
        folder = Path(custom["path"])
        exists = folder.is_dir()
        entries = _scan_folder_images(folder) if exists else []
        disabled_set = _get_disabled_set(custom["id"])
        active_count = sum(1 for e in entries if _entry_key(e, is_builtin=False) not in disabled_set)
        disabled_count = max(0, len(entries) - active_count)
        libraries.append({
            "id": custom["id"],
            "name": custom.get("name") or folder.name or "Local Folder",
            "description": custom["path"],
            "source": "Local Folder",
            "kind": "custom",
            "path": custom["path"],
            "installed": exists and len(entries) > 0,
            "folder_exists": exists,
            "image_count": len(entries),
            "active_count": active_count,
            "disabled_count": disabled_count,
            "disk_bytes": 0,
        })

    return {"ok": True, "libraries": libraries}


def _norm_title_key(title: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", " ", str(title or "").lower()).strip()
    return cleaned


def _nasa_shoot_group(nasa_id: str) -> str:
    """Collapse multi-angle NASA event/photoshoot burst IDs into a single dedup group key."""
    nid = str(nasa_id or "").strip().lower()
    if not nid:
        return ""
    # Strip trailing frame numbers from GSFC/KSC/JSC shoot IDs: e.g. GSFC_20161102_2016-21507_012 -> GSFC_20161102_2016-21507
    m = re.match(r"^(.+?)[_-]\d{2,4}$", nid)
    if m and len(m.group(1)) >= 8:
        return m.group(1)
    # Collapse NHQYYYYMMDDNNNN into daily shoot NHQYYYYMMDD
    m = re.match(r"^(nhq\d{8})\d{2,}$", nid)
    if m:
        return m.group(1)
    # Collapse KSC-YYYYMMDD-...-NNNN into daily KSC shoot
    m = re.match(r"^(ksc-\d{8})[-_].+$", nid)
    if m:
        return m.group(1)
    # Collapse KSC-YYP-NNNN / SYY-NNNNN bursts within same 10-frame roll
    m = re.match(r"^(iss\d+e\d+)\d{2}$", nid)
    if m:
        return m.group(1)
    return nid


def _compute_dhash(im_obj: Any) -> int:
    """Compute a 64-bit difference hash (dHash) to catch multi-angle / cropped near-duplicates."""
    from PIL import Image

    gray = im_obj.convert("L").resize((9, 8), Image.Resampling.BILINEAR)
    px = list(gray.getdata())
    bits = 0
    for row in range(8):
        base = row * 9
        for col in range(8):
            if px[base + col] > px[base + col + 1]:
                bits |= 1 << (row * 8 + col)
    return bits


def _is_dhash_duplicate(dhash: int, seen_dhashes: List[int], max_dist: int = 10) -> bool:
    for h in seen_dhashes:
        if (dhash ^ h).bit_count() <= max_dist:
            return True
    return False


def _is_curated_nasa_item(nasa_id: str, title: str, description: str = "", keywords: Optional[List[str]] = None) -> bool:
    nid_low = str(nasa_id or "").strip().lower()
    if not nid_low or nid_low in _EXCLUDED_NASA_IDS:
        return False
    if any(nid_low.startswith(pref) for pref in _EXCLUDED_NASA_SHOOT_PREFIXES):
        return False
    clean_title = str(title or "").strip()
    if len(clean_title) < 4 or len(clean_title) > 130 or _OPAQUE_CODE_TITLE_RE.match(clean_title):
        return False
    if _NASA_REJECT_RE.search(clean_title):
        return False
    kw_text = " ".join(str(k) for k in (keywords or []))
    desc_head = str(description or "")[:360]
    combined = f"{clean_title} {kw_text} {desc_head}"
    if _NASA_REJECT_RE.search(combined):
        return False
    return True


def _fetch_nasa_candidate_urls(limit: int, exclude_ids: Optional[set] = None, exclude_titles: Optional[set] = None) -> List[Dict[str, str]]:
    queries = [
        "nebula+hubble",
        "carina+nebula+webb",
        "pillars+of+creation",
        "galaxy+hubble+webb",
        "supernova+remnant+chandra",
        "planetary+nebula",
        "saturn+rings+cassini",
        "jupiter+juno",
        "mars+surface+perseverance",
        "earthrise+apollo",
        "aurora+iss+orbit",
        "space+shuttle+launch+liftoff",
        "saturn+v+liftoff",
        "artemis+sls+launch",
        "falcon+heavy+launch",
        "delta+iv+launch",
        "soyuz+launch+pad",
        "astronaut+spacewalk+eva",
        "extravehicular+activity+spacewalk",
        "astronaut+lunar+surface+apollo",
    ]
    candidates: List[Dict[str, str]] = []
    seen_urls = set()
    seen_groups = set(str(x).lower() for x in (exclude_ids or set()))
    seen_titles = set(str(x).lower() for x in (exclude_titles or set()))
    target = max(int(limit * 2.5), 650)

    for page in (1, 2, 3, 4):
        for q in queries:
            if len(candidates) >= target:
                return candidates
            api_url = f"https://images-api.nasa.gov/search?q={q}&media_type=image&page={page}&page_size=100"
            try:
                data = json.loads(_http_get_bytes(api_url, timeout=20.0).decode("utf-8"))
            except Exception:
                continue
            items = (data.get("collection") or {}).get("items") or []
            for item in items:
                links = item.get("links") or []
                href = None
                for lk in links:
                    if isinstance(lk, dict) and lk.get("render") == "image" and lk.get("href"):
                        href = str(lk["href"])
                        break
                if not href or href in seen_urls:
                    continue
                data_list = item.get("data") or []
                meta = data_list[0] if data_list and isinstance(data_list[0], dict) else {}
                title = str(meta.get("title") or "").strip()
                nasa_id = str(meta.get("nasa_id") or "").strip()
                if not nasa_id:
                    m_id = re.search(r"/image/([^/]+)/", href)
                    nasa_id = m_id.group(1) if m_id else ""
                desc = str(meta.get("description") or "")
                kws = meta.get("keywords") if isinstance(meta.get("keywords"), list) else []

                if not _is_curated_nasa_item(nasa_id, title, desc, kws):
                    continue

                norm_t = _norm_title_key(title)
                shoot_grp = _nasa_shoot_group(nasa_id)
                if norm_t in seen_titles or (shoot_grp and shoot_grp in seen_groups):
                    continue

                seen_urls.add(href)
                seen_titles.add(norm_t)
                if shoot_grp:
                    seen_groups.add(shoot_grp)
                candidates.append({"url": href, "title": title, "nasaId": nasa_id})
    return candidates


def _norm_met_dedup_key(title: str) -> str:
    clean = re.sub(r"(?:FXD|-\d+)$", "", str(title or "").strip(), flags=re.IGNORECASE)
    return _norm_title_key(clean)


def _is_excluded_met_candidate(img_url: str, title: str) -> bool:
    if _norm_title_key(title) in _EXCLUDED_MET_TITLES or _norm_met_dedup_key(title) in _EXCLUDED_MET_TITLES:
        return True
    parsed = urllib.parse.urlparse(str(img_url or ""))
    path_parts = [urllib.parse.unquote(p).lower() for p in parsed.path.split("/") if p]
    for part in path_parts:
        stem = re.sub(r"^\d+px-", "", part)
        stem = re.sub(r"\.[a-z0-9]{2,5}$", "", stem)
        if stem in _EXCLUDED_MET_SLUGS:
            return True
    return False


def _fetch_met_candidate_urls(limit: int) -> List[Dict[str, str]]:
    # Query Wikimedia Commons' verified Metropolitan Museum of Art CC0 uploads via batched API queries
    # so hundreds of paintings are fetched in seconds without tripping single-object REST rate limits.
    candidates: List[Dict[str, str]] = []
    seen = set()
    seen_titles = set()
    target = max(int(limit * 2.5), 620)
    terms = [
        "Metropolitan Museum of Art painting oil",
        "Metropolitan Museum of Art landscape painting",
        "Metropolitan Museum of Art portrait oil",
        "Metropolitan Museum of Art watercolor drawing",
        "Metropolitan Museum of Art canvas painting",
        "Metropolitan Museum of Art still life painting",
        "Metropolitan Museum of Art impressionist painting",
        "Metropolitan Museum of Art marine painting",
    ]
    for term in terms:
        for sroffset in (0, 50, 100, 150):
            if len(candidates) >= target:
                return candidates
            params = urllib.parse.urlencode({
                "action": "query",
                "generator": "search",
                "gsrnamespace": "6",
                "gsrsearch": term,
                "gsrlimit": "50",
                "gsroffset": str(sroffset),
                "prop": "imageinfo",
                "iiprop": "url|mime|size",
                "iiurlwidth": "1920",
                "format": "json",
            })
            api_url = f"https://commons.wikimedia.org/w/api.php?{params}"
            try:
                data = json.loads(_http_get_bytes(api_url, timeout=20.0).decode("utf-8"))
            except Exception:
                break
            pages = (data.get("query") or {}).get("pages") or {}
            if not pages:
                break
            for page in pages.values():
                ii = (page.get("imageinfo") or [{}])[0]
                if ii.get("mime") not in ("image/jpeg", "image/png", "image/webp"):
                    continue
                img_url = str(ii.get("thumburl") or ii.get("url") or "")
                if not img_url.startswith("http") or img_url in seen:
                    continue
                title = _clean_wikimedia_title(str(page.get("title") or ""))
                if _is_excluded_met_candidate(img_url, title):
                    continue
                dedup_key = _norm_met_dedup_key(title)
                if dedup_key and dedup_key in seen_titles:
                    continue
                seen.add(img_url)
                if dedup_key:
                    seen_titles.add(dedup_key)
                candidates.append({"url": img_url, "title": title})
                if len(candidates) >= target:
                    return candidates
    return candidates


def _download_image_bytes(url: str) -> Tuple[bytes, str]:
    # For NASA assets, require at least ~medium: prefer ~medium first, falling back to ~large if needed,
    # never falling back to ~small or ~thumb.
    m = re.search(r"~(?:orig|large|medium|small|thumb)(\.[A-Za-z0-9]+)$", url, re.IGNORECASE)
    if m:
        prefix = url[: m.start()]
        ext = m.group(1)
        candidates = [f"{prefix}~medium{ext}", f"{prefix}~large{ext}"]
    else:
        candidates = [url]

    last_exc: Optional[Exception] = None
    for cand in candidates:
        for attempt in range(2):
            try:
                raw = _http_get_bytes(cand, timeout=25.0)
                if raw and len(raw) >= 2048:
                    return raw, cand
            except Exception as exc:
                last_exc = exc
                if "429" in str(exc) and attempt == 0:
                    time.sleep(0.75)
                    continue
                break
    if last_exc is not None:
        raise last_exc
    return b"", url


def _download_and_save_jpeg(candidate: Any, dest_dir: Path, idx: int) -> Optional[Dict[str, Any]]:
    from PIL import Image

    if isinstance(candidate, dict):
        url = str(candidate.get("url") or "")
        title = str(candidate.get("title") or "").strip()
    else:
        url = str(candidate or "")
        title = ""
    if not url:
        return None

    raw, resolved_url = _download_image_bytes(url)
    if not raw or len(raw) < 2048:
        return None
    with Image.open(BytesIO(raw)) as im:
        fmt = (im.format or "").upper()
        mode = im.mode
        w, h = im.size
        if min(w, h) < MIN_IMAGE_DIM:
            return None
        dhash = _compute_dhash(im)
        fname = f"img_{idx:03d}.jpg"
        out_path = dest_dir / fname
        if fmt == "JPEG" and mode in ("RGB", "L"):
            # Preserve exact source JPEG bytes with zero recompression loss.
            out_path.write_bytes(raw)
        else:
            im.convert("RGB").save(out_path, format="JPEG", quality=JPEG_QUALITY)
        return {
            "filename": fname,
            "title": title,
            "url": resolved_url or url,
            "width": int(w),
            "height": int(h),
            "aspect": round(float(w) / float(h), 4),
            "_dhash": dhash,
        }


def install_image_library(
    lib_id: str,
    progress_cb: Optional[Callable[[int, str], None]] = None,
) -> Dict[str, Any]:
    if lib_id not in BUILTIN_LIBRARIES:
        return {"ok": False, "libraryId": lib_id, "error": f"Unknown built-in image library: {lib_id}"}

    meta = BUILTIN_LIBRARIES[lib_id]
    whitelist = _load_curated_whitelist(lib_id)
    if not whitelist:
        return {
            "ok": False,
            "libraryId": lib_id,
            "error": f"Curated whitelist missing or empty for '{lib_id}'. Refusing unvetted dynamic downloads.",
        }

    candidate_urls = whitelist
    target_count = len(candidate_urls)

    if progress_cb:
        progress_cb(5, f"Preparing {target_count} vetted {meta['name']} images...")

    lib_dir = _libraries_root() / lib_id
    tmp_dir = _libraries_root() / f".{lib_id}_tmp_{int(time.time())}"
    tmp_dir.mkdir(parents=True, exist_ok=True)

    saved: List[Dict[str, Any]] = []
    seen_dhashes: List[int] = []
    seen_norm_titles = set()
    try:
        if progress_cb:
            progress_cb(15, f"Downloading 0 / {target_count} images...")

        with ThreadPoolExecutor(max_workers=6) as pool:
            pending = {}
            url_iter = iter(enumerate(candidate_urls, start=1))

            for _ in range(min(12, len(candidate_urls))):
                try:
                    i, u = next(url_iter)
                    pending[pool.submit(_download_and_save_jpeg, u, tmp_dir, i)] = i
                except StopIteration:
                    break

            while pending and len(saved) < target_count:
                for fut in as_completed(list(pending.keys())):
                    pending.pop(fut, None)
                    try:
                        entry = fut.result()
                    except Exception:
                        entry = None
                    if entry is not None:
                        dhash = entry.pop("_dhash", None)
                        nt = _norm_title_key(entry.get("title") or "")
                        is_dup = (nt and nt in seen_norm_titles) or (
                            isinstance(dhash, int) and _is_dhash_duplicate(dhash, seen_dhashes)
                        )
                        if is_dup:
                            dup_path = tmp_dir / entry["filename"]
                            if dup_path.is_file():
                                try:
                                    dup_path.unlink()
                                except OSError:
                                    pass
                        else:
                            if nt:
                                seen_norm_titles.add(nt)
                            if isinstance(dhash, int):
                                seen_dhashes.append(dhash)
                            saved.append(entry)
                            pct = 15 + int((len(saved) / max(1, target_count)) * 82)
                            if progress_cb:
                                progress_cb(min(97, pct), f"Downloaded {len(saved)} / {target_count} images")
                    if len(saved) >= target_count:
                        break
                    try:
                        i, u = next(url_iter)
                        pending[pool.submit(_download_and_save_jpeg, u, tmp_dir, i)] = i
                    except StopIteration:
                        pass
                    break

        if not saved:
            shutil.rmtree(tmp_dir, ignore_errors=True)
            return {"ok": False, "libraryId": lib_id, "error": "Failed to download valid images for library."}

        saved = saved[:target_count]
        kept_files = {item["filename"] for item in saved if item.get("filename")}
        for leftover in tmp_dir.iterdir():
            if leftover.is_file() and leftover.name not in kept_files:
                try:
                    leftover.unlink()
                except OSError:
                    pass

        (tmp_dir / "index.json").write_text(json.dumps(saved, indent=2, ensure_ascii=False), encoding="utf-8")
        if lib_dir.exists():
            shutil.rmtree(lib_dir, ignore_errors=True)
        os.replace(tmp_dir, lib_dir)
        _builtin_index_cache.pop(lib_id, None)
        _clear_disabled_for_library(lib_id)

        if progress_cb:
            progress_cb(100, f"Installed ({len(saved)} images)")

        return {
            "ok": True,
            "libraryId": lib_id,
            "imageCount": len(saved),
            "diskBytes": _dir_size_bytes(lib_dir),
        }
    except Exception as exc:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        return {"ok": False, "libraryId": lib_id, "error": f"{type(exc).__name__}: {exc}"}


def uninstall_image_library(lib_id: str) -> Dict[str, Any]:
    if lib_id in BUILTIN_LIBRARIES:
        _builtin_index_cache.pop(lib_id, None)
        _clear_disabled_for_library(lib_id)
        lib_dir = _libraries_root() / lib_id
        if lib_dir.exists():
            shutil.rmtree(lib_dir, ignore_errors=True)
        return {"ok": True, "libraryId": lib_id}

    customs = _load_custom_libraries()
    remaining = [c for c in customs if c.get("id") != lib_id]
    if len(remaining) == len(customs):
        return {"ok": False, "libraryId": lib_id, "error": f"Library not found: {lib_id}"}
    _save_custom_libraries(remaining)
    _clear_disabled_for_library(lib_id)
    return {"ok": True, "libraryId": lib_id}


def pick_local_folder() -> Dict[str, Any]:
    """Open a native OS folder picker dialog and return the chosen folder record."""
    chosen_path = ""
    if sys.platform == "win32":
        ps_script = (
            "Add-Type -AssemblyName System.Windows.Forms; "
            "$f = New-Object System.Windows.Forms.FolderBrowserDialog; "
            "$f.Description = 'Select a folder containing replacement images for Fire vs Fire'; "
            "$f.ShowNewFolderButton = $false; "
            "$top = New-Object System.Windows.Forms.Form; $top.TopMost = $true; "
            "if ($f.ShowDialog($top) -eq [System.Windows.Forms.DialogResult]::OK) { "
            "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); "
            "Write-Output $f.SelectedPath }"
        )
        try:
            res = subprocess.run(
                ["powershell", "-NoProfile", "-STA", "-Command", ps_script],
                capture_output=True,
                text=True,
                timeout=180,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            chosen_path = (res.stdout or "").strip()
        except Exception as exc:
            return {"ok": False, "error": f"Folder dialog failed: {exc}"}
    elif sys.platform == "darwin":
        osa = 'POSIX path of (choose folder with prompt "Select a folder containing replacement images for Fire vs Fire")'
        try:
            res = subprocess.run(["osascript", "-e", osa], capture_output=True, text=True, timeout=180)
            if res.returncode == 0:
                chosen_path = (res.stdout or "").strip()
            elif "User canceled" in (res.stderr or "") or "-128" in (res.stderr or ""):
                chosen_path = ""
            else:
                return {"ok": False, "error": f"Folder dialog failed: {(res.stderr or '').strip()}"}
        except Exception as exc:
            return {"ok": False, "error": f"Folder dialog failed: {exc}"}
    else:
        try:
            import tkinter as tk
            from tkinter import filedialog
            root = tk.Tk()
            root.withdraw()
            chosen_path = filedialog.askdirectory(title="Select replacement image folder") or ""
            root.destroy()
        except Exception as exc:
            return {"ok": False, "error": f"Folder dialog failed: {exc}"}

    if not chosen_path:
        return {"ok": False, "cancelled": True, "error": "Folder selection cancelled."}

    return add_custom_image_library(chosen_path)


def add_custom_image_library(folder_path: str, name: Optional[str] = None) -> Dict[str, Any]:
    clean = str(folder_path or "").strip().strip('"').strip("'")
    if not clean:
        return {"ok": False, "error": "Folder path is empty."}
    folder = Path(clean)
    if not folder.is_dir():
        return {"ok": False, "error": f"Folder does not exist: {clean}"}

    entries = _scan_folder_images(folder)
    if not entries:
        return {"ok": False, "error": f"No supported image files found in: {clean}"}

    resolved = str(folder.resolve())
    customs = _load_custom_libraries()
    for existing in customs:
        if os.path.normcase(existing.get("path", "")) == os.path.normcase(resolved):
            return {
                "ok": True,
                "library": existing,
                "imageCount": len(entries),
                "alreadyExists": True,
            }

    short_hash = hashlib.sha256(resolved.lower().encode("utf-8")).hexdigest()[:10]
    lib_id = f"custom_{short_hash}"
    display_name = (name or folder.name or "Local Folder").strip()[:48]
    record = {
        "id": lib_id,
        "name": display_name,
        "path": resolved,
    }
    customs.append(record)
    _save_custom_libraries(customs)
    return {
        "ok": True,
        "library": record,
        "imageCount": len(entries),
    }


def _entry_key(entry: Dict[str, Any], is_builtin: bool = False) -> str:
    if entry.get("key"):
        return str(entry["key"])
    fpath_str = str(entry.get("path") or "")
    if is_builtin:
        return Path(fpath_str).name
    return hashlib.sha1(fpath_str.encode("utf-8")).hexdigest()[:12]


def _load_library_entries(lib_id: str) -> Tuple[bool, List[Dict[str, Any]]]:
    is_builtin = lib_id in BUILTIN_LIBRARIES
    if is_builtin:
        return True, _read_builtin_index(lib_id)
    for custom in _load_custom_libraries():
        if custom.get("id") == lib_id:
            return False, _scan_folder_images(Path(custom["path"]))
    return False, []


MAX_RAW_REPLACEMENT_BYTES = 450 * 1024
MAX_REPLACEMENT_DIM = 1280


def _encode_replacement_entry(
    chosen: Dict[str, Any],
    allow_raw_jpeg: bool = False,
    is_builtin: bool = False,
) -> Optional[Dict[str, Any]]:
    fpath = Path(chosen["path"])
    if not fpath.is_file():
        return None
    img_key = _entry_key(chosen, is_builtin=is_builtin)

    # Return compact raw JPEG bytes untouched; downscale oversized local/custom files so IPC stays fast.
    if fpath.suffix.lower() in (".jpg", ".jpeg"):
        try:
            fsize = fpath.stat().st_size
        except OSError:
            fsize = 0
        w = int(chosen.get("width") or 0)
        h = int(chosen.get("height") or 0)
        if 0 < fsize <= MAX_RAW_REPLACEMENT_BYTES and 0 < w <= MAX_REPLACEMENT_DIM and 0 < h <= MAX_REPLACEMENT_DIM:
            raw = fpath.read_bytes()
            if raw:
                b64 = base64.b64encode(raw).decode("ascii")
                asp = float(chosen.get("aspect") or (float(w) / float(h)))
                return {
                    "imageKey": img_key,
                    "dataUrl": f"data:image/jpeg;base64,{b64}",
                    "width": w,
                    "height": h,
                    "aspect": round(asp, 4),
                }

    from PIL import Image

    with Image.open(fpath) as im:
        im = im.convert("RGB")
        if max(im.size) > MAX_REPLACEMENT_DIM:
            resampling = getattr(Image, "Resampling", Image).LANCZOS
            im.thumbnail((MAX_REPLACEMENT_DIM, MAX_REPLACEMENT_DIM), resampling)
        buf = BytesIO()
        quality = JPEG_QUALITY if is_builtin and fpath.stat().st_size <= MAX_RAW_REPLACEMENT_BYTES else min(JPEG_QUALITY, 85)
        im.save(buf, format="JPEG", quality=quality)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        w, h = int(im.size[0]), int(im.size[1])
        return {
            "imageKey": img_key,
            "dataUrl": f"data:image/jpeg;base64,{b64}",
            "width": w,
            "height": h,
            "aspect": round(float(w) / float(max(1, h)), 4),
        }


def mark_replacement_used(lib_id: str, image_key: str, page_session_id: Optional[str] = None) -> None:
    """Record `image_key` as already shown on `page_session_id` for `lib_id`."""
    if not lib_id or not image_key or not page_session_id:
        return
    bucket_key = (str(page_session_id), str(lib_id))
    with _session_used_lock:
        used = _session_used_keys.get(bucket_key)
        if used is None:
            while len(_session_used_keys) >= _MAX_SESSION_USED_BUCKETS:
                _session_used_keys.popitem(last=False)
            used = set()
            _session_used_keys[bucket_key] = used
        else:
            _session_used_keys.move_to_end(bucket_key)
        used.add(str(image_key))


def clear_replacement_session(page_session_id: Optional[str] = None) -> None:
    """Drop per-page replacement deduplication state when a page/tab closes or reloads."""
    if not page_session_id:
        return
    sess = str(page_session_id)
    with _session_used_lock:
        to_del = [k for k in _session_used_keys.keys() if k[0] == sess]
        for k in to_del:
            _session_used_keys.pop(k, None)


def get_replacement_image(
    lib_id: str,
    target_aspect: float = 1.0,
    seed: Optional[str] = None,
    exclude_keys: Optional[List[str]] = None,
    page_session_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Select the closest-aspect-ratio unused enabled image from ``lib_id`` and return a JPEG data URL."""
    is_builtin, all_entries = _load_library_entries(lib_id)

    if not all_entries:
        return {"ok": False, "libraryId": lib_id, "error": f"Image library '{lib_id}' has no available images."}

    disabled_set = _get_disabled_set(lib_id)
    entries = [e for e in all_entries if _entry_key(e, is_builtin=is_builtin) not in disabled_set]
    if not entries:
        return {"ok": False, "libraryId": lib_id, "error": f"All images in '{lib_id}' are currently disabled."}

    total_count = len(entries)
    try:
        aspect = float(target_aspect)
        if not (0.1 <= aspect <= 10.0):
            aspect = 1.0
    except (TypeError, ValueError):
        aspect = 1.0

    log_target = math.log(max(0.1, aspect))
    base_exclude = set(str(k) for k in (exclude_keys or []) if k)
    bucket_key = (str(page_session_id), str(lib_id)) if page_session_id else None

    with _session_used_lock:
        session_used = set()
        if bucket_key is not None:
            bucket = _session_used_keys.get(bucket_key)
            if bucket is None:
                while len(_session_used_keys) >= _MAX_SESSION_USED_BUCKETS:
                    _session_used_keys.popitem(last=False)
                bucket = set()
                _session_used_keys[bucket_key] = bucket
            else:
                _session_used_keys.move_to_end(bucket_key)
            session_used = bucket

        exclude_set = base_exclude | session_used
        unused = [e for e in entries if _entry_key(e, is_builtin=is_builtin) not in exclude_set]
        exhausted = len(unused) == 0
        if exhausted and bucket_key is not None and session_used:
            session_used.clear()
            unused = [e for e in entries if _entry_key(e, is_builtin=is_builtin) not in base_exclude]
            if unused:
                pool_entries = unused
            else:
                pool_entries = entries
        else:
            pool_entries = entries if exhausted else unused

        ranked = sorted(
            pool_entries,
            key=lambda e: abs(math.log(max(0.1, float(e.get("aspect") or 1.0))) - log_target),
        )
        pool_size = min(len(ranked), max(4, min(16, len(ranked) // 6 or 1)))
        top_k = ranked[:pool_size]
        if seed:
            idx = int(hashlib.sha256(str(seed).encode("utf-8")).hexdigest()[:8], 16) % len(top_k)
            chosen = top_k[idx]
        else:
            chosen = random.choice(top_k)

        chosen_key = _entry_key(chosen, is_builtin=is_builtin)
        if bucket_key is not None and chosen_key:
            session_used.add(chosen_key)

    try:
        encoded = _encode_replacement_entry(chosen, allow_raw_jpeg=is_builtin, is_builtin=is_builtin)
        if not encoded:
            return {"ok": False, "libraryId": lib_id, "error": "Selected replacement image file is missing."}
        return {
            "ok": True,
            "libraryId": lib_id,
            "totalCount": total_count,
            "remainingCount": max(0, len(unused) - (0 if exhausted else 1)),
            "exhausted": exhausted,
            **encoded,
        }
    except Exception as exc:
        return {"ok": False, "libraryId": lib_id, "error": f"Failed encoding replacement image: {exc}"}


def get_replacement_images_batch(
    lib_id: str,
    count: int = 12,
    max_bytes: int = 2_400_000,
    exclude_keys: Optional[List[str]] = None,
    target_aspect: Optional[float] = None,
) -> Dict[str, Any]:
    """Return unused enabled encoded images (chunked automatically over Native Messaging if large)."""
    is_builtin, all_entries = _load_library_entries(lib_id)

    if not all_entries:
        return {"ok": False, "libraryId": lib_id, "images": [], "totalCount": 0, "remainingCount": 0, "error": f"Image library '{lib_id}' has no available images."}

    disabled_set = _get_disabled_set(lib_id)
    entries = [e for e in all_entries if _entry_key(e, is_builtin=is_builtin) not in disabled_set]
    if not entries:
        return {"ok": False, "libraryId": lib_id, "images": [], "totalCount": 0, "remainingCount": 0, "error": f"All images in '{lib_id}' are currently disabled."}

    total_count = len(entries)
    exclude_set = set(str(k) for k in (exclude_keys or []) if k)
    unused = [e for e in entries if _entry_key(e, is_builtin=is_builtin) not in exclude_set]
    if not unused:
        return {
            "ok": True,
            "libraryId": lib_id,
            "images": [],
            "totalCount": total_count,
            "remainingCount": 0,
            "exhausted": True,
        }

    target_count = max(1, min(int(count or 12), 40))
    byte_budget = max(500_000, min(int(max_bytes or 2_400_000), 4_000_000))

    aspect_num: Optional[float] = None
    if target_aspect is not None:
        try:
            val = float(target_aspect)
            if 0.1 <= val <= 10.0:
                aspect_num = val
        except (TypeError, ValueError):
            aspect_num = None

    if aspect_num is not None:
        log_target = math.log(max(0.1, aspect_num))
        ranked = sorted(
            unused,
            key=lambda e: abs(math.log(max(0.1, float(e.get("aspect") or 1.0))) - log_target),
        )
        # Prioritize close shape matches first, adding minor jitter only inside tight similar-aspect groups.
        front = ranked[:target_count]
        tail_diverse = ranked[target_count:]
        if len(front) > 4:
            band = front[:4]
            random.shuffle(band)
            front[:4] = band
        picks = front + tail_diverse[:target_count]
    else:
        sorted_entries = sorted(unused, key=lambda e: float(e.get("aspect") or 1.0))
        if len(sorted_entries) <= target_count:
            picks = list(sorted_entries)
            random.shuffle(picks)
        else:
            picks = []
            bucket_count = target_count
            for i in range(bucket_count):
                start = (i * len(sorted_entries)) // bucket_count
                end = ((i + 1) * len(sorted_entries)) // bucket_count
                if end <= start:
                    end = min(len(sorted_entries), start + 1)
                picks.append(random.choice(sorted_entries[start:end]))

    images: List[Dict[str, Any]] = []
    total_chars = 0
    for chosen in picks:
        if len(images) >= target_count:
            break
        try:
            encoded = _encode_replacement_entry(chosen, allow_raw_jpeg=is_builtin, is_builtin=is_builtin)
            if encoded:
                data_len = len(encoded.get("dataUrl") or "")
                if images and (total_chars + data_len) > byte_budget:
                    break
                images.append(encoded)
                total_chars += data_len
        except Exception:
            continue

    if not images:
        return {"ok": False, "libraryId": lib_id, "images": [], "totalCount": total_count, "remainingCount": len(unused), "error": "Failed encoding replacement batch."}

    return {
        "ok": True,
        "libraryId": lib_id,
        "images": images,
        "totalCount": total_count,
        "remainingCount": max(0, len(unused) - len(images)),
        "exhausted": False,
    }


def _encode_gallery_thumbnail(entry: Dict[str, Any], thumb_dim: int = 720) -> str:
    fpath = Path(str(entry.get("path") or ""))
    if not fpath.is_file():
        return ""
    try:
        from PIL import Image

        w = int(entry.get("width") or 0)
        h = int(entry.get("height") or 0)
        if fpath.suffix.lower() in (".jpg", ".jpeg") and w > 0 and h > 0 and max(w, h) <= thumb_dim:
            raw = fpath.read_bytes()
            if raw:
                return f"data:image/jpeg;base64,{base64.b64encode(raw).decode('ascii')}"

        with Image.open(fpath) as im:
            im = im.convert("RGB")
            if max(im.size) > thumb_dim:
                im.thumbnail((thumb_dim, thumb_dim), Image.Resampling.LANCZOS)
            buf = BytesIO()
            im.save(buf, format="JPEG", quality=92)
            b64 = base64.b64encode(buf.getvalue()).decode("ascii")
            return f"data:image/jpeg;base64,{b64}"
    except Exception:
        return ""


def get_image_library_item_full(lib_id: str, image_key: str) -> Dict[str, Any]:
    """Return full-resolution lossless image data URL for the Gallery lightbox."""
    lid = str(lib_id or "").strip()
    key = str(image_key or "").strip()
    is_builtin, entries = _load_library_entries(lid)
    for entry in entries:
        if _entry_key(entry, is_builtin=is_builtin) == key:
            encoded = _encode_replacement_entry(entry, allow_raw_jpeg=True, is_builtin=is_builtin)
            if not encoded:
                return {"ok": False, "error": "Image file is missing."}
            return {
                "ok": True,
                "libraryId": lid,
                "imageKey": key,
                "name": _derive_image_name(lid, entry, is_builtin=is_builtin),
                "disabled": key in _get_disabled_set(lid),
                **encoded,
            }
    return {"ok": False, "error": f"Image '{key}' not found in '{lid}'."}


def get_image_library_items(
    lib_id: str,
    offset: int = 0,
    limit: int = 24,
    filter_mode: str = "all",
    query: str = "",
) -> Dict[str, Any]:
    """Return a paginated slice of library items with names, disabled status, and compact thumbnails."""
    lid = str(lib_id or "").strip()
    is_builtin, entries = _load_library_entries(lid)

    lib_name = BUILTIN_LIBRARIES.get(lid, {}).get("name") or lid
    lib_source = BUILTIN_LIBRARIES.get(lid, {}).get("source") or ""
    if not is_builtin:
        for custom in _load_custom_libraries():
            if custom.get("id") == lid:
                lib_name = custom.get("name") or Path(custom["path"]).name or "Local Folder"
                lib_source = custom.get("path") or "Local Folder"
                break

    disabled_set = _get_disabled_set(lid)
    descriptors: List[Dict[str, Any]] = []
    enabled_count = 0
    disabled_count = 0
    for e in entries:
        key = _entry_key(e, is_builtin=is_builtin)
        is_disabled = key in disabled_set
        if is_disabled:
            disabled_count += 1
        else:
            enabled_count += 1
        name = _derive_image_name(lid, e, is_builtin=is_builtin)
        descriptors.append({
            "entry": e,
            "imageKey": key,
            "name": name,
            "width": int(e.get("width") or 0),
            "height": int(e.get("height") or 0),
            "aspect": round(float(e.get("aspect") or 1.0), 4),
            "disabled": is_disabled,
        })

    fmode = str(filter_mode or "all").lower()
    if fmode == "enabled":
        filtered = [d for d in descriptors if not d["disabled"]]
    elif fmode == "disabled":
        filtered = [d for d in descriptors if d["disabled"]]
    else:
        filtered = descriptors

    q = str(query or "").strip().lower()
    if q:
        filtered = [
            d for d in filtered
            if q in d["name"].lower() or q in d["imageKey"].lower()
        ]

    safe_limit = max(1, min(int(limit or 24), 30))
    safe_offset = max(0, int(offset or 0))
    page_slice = filtered[safe_offset:safe_offset + safe_limit]

    thumbs: List[str] = [""] * len(page_slice)
    if page_slice:
        with ThreadPoolExecutor(max_workers=6) as pool:
            fut_map = {
                pool.submit(_encode_gallery_thumbnail, item["entry"]): idx
                for idx, item in enumerate(page_slice)
            }
            for fut in as_completed(fut_map):
                idx = fut_map[fut]
                try:
                    thumbs[idx] = fut.result() or ""
                except Exception:
                    thumbs[idx] = ""

    items = []
    for idx, d in enumerate(page_slice):
        items.append({
            "imageKey": d["imageKey"],
            "name": d["name"],
            "url": str(d["entry"].get("url") or ""),
            "width": d["width"],
            "height": d["height"],
            "aspect": d["aspect"],
            "disabled": d["disabled"],
            "thumbUrl": thumbs[idx],
        })

    return {
        "ok": True,
        "libraryId": lid,
        "libraryName": lib_name,
        "librarySource": lib_source,
        "totalCount": len(descriptors),
        "enabledCount": enabled_count,
        "disabledCount": disabled_count,
        "filteredCount": len(filtered),
        "offset": safe_offset,
        "limit": safe_limit,
        "items": items,
    }


def get_disabled_image_library_items(lib_id: str) -> Dict[str, Any]:
    """Return every disabled item in ``lib_id`` with its name and source URL/path for curation."""
    lid = str(lib_id or "").strip()
    is_builtin, entries = _load_library_entries(lid)

    lib_name = BUILTIN_LIBRARIES.get(lid, {}).get("name") or lid
    if not is_builtin:
        for custom in _load_custom_libraries():
            if custom.get("id") == lid:
                lib_name = custom.get("name") or Path(custom["path"]).name or "Local Folder"
                break

    disabled_set = _get_disabled_set(lid)
    disabled_items: List[Dict[str, Any]] = []
    for e in entries:
        key = _entry_key(e, is_builtin=is_builtin)
        if key not in disabled_set:
            continue
        disabled_items.append({
            "imageKey": key,
            "name": _derive_image_name(lid, e, is_builtin=is_builtin),
            "url": str(e.get("url") or ""),
            "path": str(e.get("path") or "") if not is_builtin else "",
        })

    return {
        "ok": True,
        "libraryId": lid,
        "libraryName": lib_name,
        "items": disabled_items,
    }


def get_system_storage_info(host_version: str = "") -> Dict[str, Any]:
    """Compute Fire vs Fire on-device storage breakdown and Bellows module status."""
    repo = _repo_root()
    native = _native_dir()

    classifiers_dir = native / "classifiers"
    libraries_dir = native / "image_libraries"
    bellows_cache_dir = native / "bellows_cache"
    bellows_jobs_dir = native / "bellows_jobs"
    venv_dir = repo / ".venv"

    models_bytes = _dir_size_bytes(classifiers_dir)
    libraries_bytes = _dir_size_bytes(libraries_dir)
    bellows_bytes = _dir_size_bytes(bellows_cache_dir) + _dir_size_bytes(bellows_jobs_dir)
    venv_bytes = _dir_size_bytes(venv_dir)

    host_misc_bytes = 0
    excluded_native = {"classifiers", "image_libraries", "bellows_cache", "bellows_jobs", "__pycache__"}
    if native.is_dir():
        for child in native.iterdir():
            if child.name in excluded_native:
                continue
            host_misc_bytes += _dir_size_bytes(child)
    for top_name in (
        "install WINDOWS FireVsFire-NativeHost.bat",
        "uninstall WINDOWS FireVsFire-NativeHost.bat",
        "install APPLE FireVsFire-NativeHost.command",
        "uninstall APPLE FireVsFire-NativeHost.command",
        "requirements.txt",
        "manifest.json",
        "LICENSE",
    ):
        p = repo / top_name
        if p.is_file():
            host_misc_bytes += _dir_size_bytes(p)

    runtime_bytes = venv_bytes + host_misc_bytes
    total_bytes = models_bytes + libraries_bytes + bellows_bytes + runtime_bytes

    bellows_installed = all(
        (native / fname).is_file()
        for fname in ("bellows_ethics.py", "bellows_trainer.py", "bellows_host_handlers.py")
    )

    return {
        "ok": True,
        "hostVersion": host_version,
        "bellowsInstalled": bellows_installed,
        "storage": {
            "totalBytes": total_bytes,
            "modelsBytes": models_bytes,
            "librariesBytes": libraries_bytes,
            "bellowsBytes": bellows_bytes,
            "runtimeBytes": runtime_bytes,
        },
    }
