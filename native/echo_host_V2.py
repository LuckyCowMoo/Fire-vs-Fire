#!/usr/bin/env python3
"""
PYTHON ENVIRONMENT: .venv (Python 3.10+ with GPU/NPU acceleration via CUDA / MPS / CoreML / DirectML)
LOG FILE: ../native_host_v2.log

Dynamic Prioritisation & Single-Item Streaming Architecture:
- Dedicated I/O Thread + Priority Inference Worker Thread ("Keep the Engine Running").
- Content-Addressed RAM Cache (SHA-256) checked on the I/O thread BEFORE queueing (<1ms cache hits)
  plus in-flight deduplication across tabs, windows, and LAN sources.
- Zero-Internet Native Host: Only decodes base64/data payloads; never fetches external URLs.
- PacketAssembler: Reassembles chunked single items (>512 KB) under the 1 MB Native Messaging limit.
- Dynamic Context & Priority Scheduling:
  * P0: Hovered item under user pointer in active tab
  * P1: Active tab & in viewport (or boosted by scroll)
  * P2: Active tab & offscreen
  * P3: Background tab / inactive window
  * Instant queue purge on `dropContext` (tab closed or navigated away).
- Multi-Model Hardware Memory Manager: Keeps multiple simultaneous classifiers warm in RAM/VRAM
  when hardware permits, with automatic LRU eviction on low-memory systems and idle timeout unloading.
"""

import sys
import json
import copy
import heapq
import math
import time
import hashlib
import threading
import gc
import statistics
import zipfile
from pathlib import Path
from collections import OrderedDict
from io import BytesIO
import urllib.parse
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from typing import List, Dict, Any, Optional, Tuple, Set
from datetime import datetime
import os
import re
import shutil
import ssl

# Suppress noisy tokenizer / HF Hub output before child imports run
os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

from host_ipc import (
    LOG_FILE_LOCAL,
    LOG_FILE_ROOT,
    LOG_FILE_TEMP,
    log,
    read_message,
    send_message,
    PacketAssembler,
    decode_image_payload,
)
from content_cache import (
    MAX_CACHE_SIZE,
    classification_cache,
    ContentCache,
    build_ensemble_results,
    make_classifier_cache_id,
)

log("[START] Echo Host V2 (Dynamic Prioritisation Engine) starting")

# Import classifier registry and BaseClassifier
from model_registry import get_registry
from classifiers.base_classifier import BaseClassifier
from bellows_host_handlers import (
    bellows_preflight,
    bellows_check_ethics,
    bellows_prepare_session,
    bellows_add_samples,
    bellows_remove_sample,
    bellows_start_training,
    bellows_get_status,
    bellows_stop_training,
    bellows_cleanup_storage,
    is_bellows_training_active,
)
from image_library_manager import (
    list_image_libraries,
    install_image_library,
    uninstall_image_library,
    pick_local_folder,
    add_custom_image_library,
    get_replacement_image,
    get_replacement_images_batch,
    get_image_library_items,
    get_image_library_item_full,
    get_disabled_image_library_items,
    set_image_library_item_disabled,
    clear_replacement_session,
    get_system_storage_info,
)

# ============================================================================
# Multi-Model Hardware Memory Manager ("Keep the Engine Running")
# ============================================================================

class ModelMemoryManager:
    """
    Manages loaded BaseClassifier instances across modalities and categories
    (e.g., AI image + Spider image + AI text running simultaneously).
    - Keeps active models warm in RAM/VRAM so single-item inference has 0ms spool-up.
    - Probes hardware RAM/VRAM via `BaseClassifier.get_system_memory_info()` before loading
      a new model; on memory-constrained systems, evicts the least-recently-used (LRU) model.
    - Periodically unloads all models after `inactivity_timeout_minutes` of total queue silence.
    """

    # Reserve at least 400 MB of system RAM (and 250 MB VRAM when on CUDA) as safety headroom
    MIN_FREE_RAM_MB = 400.0
    MIN_FREE_VRAM_MB = 250.0

    def __init__(self, inactivity_timeout_minutes: float = 15.0):
        self.registry = get_registry()
        self.inactivity_timeout_minutes = inactivity_timeout_minutes
        self.last_activity_time = time.time()
        self._lock = threading.Lock()
        # clf_id -> last_used_timestamp (in LRU order)
        self._active_lru: "OrderedDict[str, float]" = OrderedDict()

    def touch_activity(self, clf_id: Optional[str] = None) -> None:
        now = time.time()
        self.last_activity_time = now
        if clf_id:
            with self._lock:
                self._active_lru[clf_id] = now
                self._active_lru.move_to_end(clf_id)

    def acquire_classifier(self, clf_id: str, lazy_load: bool = False) -> Optional[BaseClassifier]:
        """
        Return a loaded classifier ready for inference, managing multi-model memory pressure.
        """
        classifier = self.registry.get_classifier(clf_id, lazy_load=True)
        if classifier is None:
            return None

        if classifier.is_loaded():
            self.touch_activity(clf_id)
            return classifier

        # Check checkpoint availability BEFORE evicting warm models
        find_ckpt = getattr(classifier, "_find_checkpoint", None)
        if callable(find_ckpt) and find_ckpt() is None:
            log(f"[MemoryManager] Classifier '{clf_id}' checkpoint missing on disk; skipping load")
            return None

        # Need to load `classifier`. Check if hardware memory requires evicting an older loaded model.
        needed_mb = classifier.get_estimated_memory_mb()
        mem_info = BaseClassifier.get_system_memory_info()
        ram_avail = mem_info.get("ram_avail_mb", 4096.0)
        vram_avail = mem_info.get("vram_avail_mb", 0.0)
        vram_total = mem_info.get("vram_total_mb", 0.0)

        with self._lock:
            loaded_ids = [
                cid for cid in list(self._active_lru.keys())
                if cid != clf_id and self._is_clf_loaded(cid)
            ]

        # Evict LRU models if:
        # 1) User explicitly requested strict lazyLoad (only 1 model in memory at a time), OR
        # 2) Free RAM or CUDA VRAM would drop below safety headroom
        need_evict = bool(lazy_load and len(loaded_ids) >= 1)
        if not need_evict and loaded_ids:
            if (ram_avail - needed_mb) < self.MIN_FREE_RAM_MB:
                need_evict = True
            elif vram_total > 0 and (vram_avail - needed_mb) < self.MIN_FREE_VRAM_MB:
                need_evict = True

        if need_evict and loaded_ids:
            for victim_id in loaded_ids:
                log(
                    f"[MemoryManager] Evicting LRU classifier '{victim_id}' to make room for '{clf_id}' "
                    f"(avail RAM={ram_avail:.0f}MB, needed={needed_mb:.0f}MB, lazy_load={lazy_load})"
                )
                self.unload_classifier(victim_id)
                mem_info = BaseClassifier.get_system_memory_info()
                ram_avail = mem_info.get("ram_avail_mb", 4096.0)
                vram_avail = mem_info.get("vram_avail_mb", 0.0)
                if not lazy_load:
                    ram_ok = (ram_avail - needed_mb) >= self.MIN_FREE_RAM_MB
                    vram_ok = (vram_total == 0) or ((vram_avail - needed_mb) >= self.MIN_FREE_VRAM_MB)
                    if ram_ok and vram_ok:
                        break

        t0 = time.time()
        success, err = classifier.load_model()
        load_ms = int((time.time() - t0) * 1000)
        if not success:
            log(f"[MemoryManager] Failed to load '{clf_id}': {err}")
            return None

        self.touch_activity(clf_id)
        log(f"[MemoryManager] Loaded '{clf_id}' in {load_ms}ms (active models: {self.get_loaded_models()})")
        return classifier

    def _is_clf_loaded(self, clf_id: str) -> bool:
        inst = self.registry.get_classifier(clf_id, lazy_load=True)
        return bool(inst and inst.is_loaded())

    def unload_classifier(self, clf_id: str) -> None:
        norm_target = clf_id.replace("_", "") if clf_id else ""
        with self._lock:
            keys_to_pop = [
                k for k in self._active_lru.keys()
                if k == clf_id or (norm_target and k.replace("_", "") == norm_target)
            ]
            for k in keys_to_pop:
                self._active_lru.pop(k, None)
        try:
            self.registry.unload_classifier(clf_id)
            gc.collect()
        except Exception as exc:
            log(f"[MemoryManager] Error unloading {clf_id}: {exc}")

    def check_idle_unload(self, queue_empty: bool) -> None:
        if not queue_empty:
            self.last_activity_time = time.time()
            return
        with self._lock:
            if not self._active_lru:
                return
            elapsed_min = (time.time() - self.last_activity_time) / 60.0
            if elapsed_min < self.inactivity_timeout_minutes:
                return
            to_unload = list(self._active_lru.keys())

        for cid in to_unload:
            log(f"[MemoryManager] Unloading '{cid}' after {elapsed_min:.1f}m of inactivity")
            self.unload_classifier(cid)

    def get_loaded_models(self) -> List[str]:
        with self._lock:
            return [cid for cid in self._active_lru.keys() if self._is_clf_loaded(cid)]

    def unload_all(self) -> None:
        with self._lock:
            cids = list(self._active_lru.keys())
        for cid in cids:
            self.unload_classifier(cid)


# ============================================================================
# Dynamic Priority Queue & Continuous Single-Item Inference Engine
# ============================================================================

class PriorityClassificationEngine:
    """
    Manages the priority task queue, browser tab/viewport context, in-flight
    deduplication, and the background inference worker thread.
    """

    def __init__(self, cache: ContentCache, memory_manager: ModelMemoryManager):
        self.cache = cache
        self.memory_manager = memory_manager
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._seq_counter = 0

        # Active tab tracking per sourceId (and windowId -> activeTabId)
        # sourceId -> {"activeTabId": Any, "activeWindowId": Any, "activeTabsByWindow": Dict[Any, Any]}
        self._source_context: Dict[str, Dict[str, Any]] = {}

        # Currently hovered pending item per sourceId -> {"tabId": Any, "pageId": Any, "itemId": Any}
        self._hover_by_source: Dict[str, Dict[str, Any]] = {}

        # Pending tasks keyed by content_hash for automatic deduplication!
        # content_hash -> task_dict
        self._pending_by_hash: Dict[str, Dict[str, Any]] = {}

        # Currently executing task (0 or 1) and active ensemble
        self._in_flight_task: Optional[Dict[str, Any]] = None
        self._in_flight_ensemble: Optional[Dict[str, Any]] = None
        # Track current active category per priority tier (P0 -> P1 -> P2 -> P3)
        self._current_category_by_priority: Dict[int, str] = {}
        # Asynchronous priority ingestion queue so main() never stalls on PIL decoding
        self._ingest_lock = threading.Lock()
        self._ingest_cond = threading.Condition(self._ingest_lock)
        self._ingest_heap: List[Tuple[int, int, Dict[str, Any]]] = []
        self._ingest_seq = 0
        # Deduplicate pushed replacement images per (sourceId, pageKey, itemId, libId)
        self._streamed_replacements: "OrderedDict[Tuple[str, str, str, str], bool]" = OrderedDict()
        self._running = True

        self._ingest_thread = threading.Thread(
            target=self._ingest_loop,
            name="FvF-IngestWorker",
            daemon=True,
        )
        self._ingest_thread.start()

        self._worker_thread = threading.Thread(
            target=self._worker_loop,
            name="FvF-InferenceWorker",
            daemon=True,
        )
        self._worker_thread.start()

    def _compute_subscriber_priority(self, sub: Dict[str, Any]) -> int:
        """
        Compute priority tier for a subscriber:
        - 0 (P0): Hovered item in active tab
        - 1 (P1): Active Tab + inViewport
        - 2 (P2): Active Tab + offscreen
        - 3 (P3): Background Tab / Inactive Window
        """
        source_id = sub.get("sourceId") or "local"
        tab_id = sub.get("tabId")
        win_id = sub.get("windowId")
        page_id = sub.get("pageId")
        item_id = sub.get("itemId") or sub.get("id")
        in_viewport = bool(sub.get("inViewport", False))

        ctx = self._source_context.get(source_id)
        if not ctx:
            # If no tab context received yet, treat tab as active
            is_active_tab = True
        else:
            active_tab = ctx.get("activeTabId")
            active_tabs_by_win = ctx.get("activeTabsByWindow") or {}
            if tab_id is None:
                is_active_tab = True
            elif active_tab is not None and tab_id == active_tab:
                is_active_tab = True
            elif win_id is not None and (win_id not in active_tabs_by_win or active_tabs_by_win.get(win_id) == tab_id):
                # Active tab in an open browser window (multi-window support, or newly opened window)
                is_active_tab = True
            else:
                is_active_tab = False

        hover = self._hover_by_source.get(source_id)
        if (
            is_active_tab
            and hover
            and hover.get("itemId") is not None
            and item_id == hover["itemId"]
        ):
            hover_page = hover.get("pageId")
            hover_tab = hover.get("tabId")
            if hover_page:
                if page_id == hover_page:
                    return 0
            elif hover_tab is not None:
                if tab_id == hover_tab:
                    return 0
            else:
                return 0

        if is_active_tab:
            return 1 if in_viewport else 2
        return 3

    def _recompute_task_priority_unlocked(self, task: Dict[str, Any]) -> None:
        subs = task.get("subscribers") or []
        if not subs:
            task["priority"] = 99
            return
        best = min(self._compute_subscriber_priority(s) for s in subs)
        task["priority"] = best

    def _get_remaining_count_unlocked(self) -> int:
        """
        Return total number of subscriber items remaining (ingesting + queued + in-flight).
        """
        queued_subs = sum(len(t.get("subscribers", [])) for t in self._pending_by_hash.values())
        inflight_subs = len(self._in_flight_task.get("subscribers", [])) if self._in_flight_task else 0
        with self._ingest_lock:
            ingest_cnt = len(self._ingest_heap)
        return queued_subs + inflight_subs + ingest_cnt

    def enqueue_ingest(self, item_msg: Dict[str, Any]) -> None:
        """Queue an assembled `submitItem` off the stdin thread, decoding viewport items first."""
        tier = 0 if item_msg.get("inViewport") else 1
        with self._ingest_cond:
            self._ingest_seq += 1
            heapq.heappush(self._ingest_heap, (tier, self._ingest_seq, item_msg))
            self._ingest_cond.notify()

    def _ingest_loop(self) -> None:
        log("[IngestWorker] Priority item ingestion thread started")
        while self._running:
            with self._ingest_cond:
                while self._running and not self._ingest_heap:
                    self._ingest_cond.wait(timeout=15.0)
                if not self._running:
                    break
            item_msg: Optional[Dict[str, Any]] = None
            # Acquire _cond before _ingest_lock to preserve global lock ordering
            with self._cond:
                with self._ingest_lock:
                    if self._ingest_heap:
                        best_idx = 0
                        best_key = (
                            self._compute_subscriber_priority(self._ingest_heap[0][2]),
                            self._ingest_heap[0][1],
                        )
                        for idx in range(1, len(self._ingest_heap)):
                            cand = self._ingest_heap[idx]
                            cand_key = (self._compute_subscriber_priority(cand[2]), cand[1])
                            if cand_key < best_key:
                                best_idx = idx
                                best_key = cand_key
                        item_msg = self._ingest_heap.pop(best_idx)[2]
            if item_msg is None:
                continue
            try:
                self.submit_item(item_msg)
            except Exception as exc:
                log(f"[IngestWorker] Error submitting item: {exc}")

    def emit_queue_status(self) -> None:
        with self._lock:
            remaining = self._get_remaining_count_unlocked()
            queued_unique = len(self._pending_by_hash)
            in_flight = 1 if self._in_flight_task is not None else 0
        send_message({
            "version": 2,
            "type": "queueStatus",
            "remainingCount": remaining,
            "queuedUniqueCount": queued_unique,
            "inFlightCount": in_flight,
            "timestamp": int(time.time() * 1000),
        })

    def update_tab_context(self, msg: Dict[str, Any]) -> None:
        source_id = msg.get("sourceId") or "local"
        active_tab_id = msg.get("activeTabId") if "activeTabId" in msg else msg.get("tabId")
        window_id = msg.get("windowId")

        with self._cond:
            ctx = self._source_context.setdefault(
                source_id,
                {"activeTabId": None, "activeWindowId": None, "activeTabsByWindow": {}},
            )
            if active_tab_id is not None:
                ctx["activeTabId"] = active_tab_id
            if window_id is not None:
                ctx["activeWindowId"] = window_id
                if active_tab_id is not None:
                    ctx["activeTabsByWindow"][window_id] = active_tab_id

            for task in self._pending_by_hash.values():
                self._recompute_task_priority_unlocked(task)
            self._cond.notify_all()

        log(f"[PriorityEngine] Updated tab context for source={source_id}: activeTab={active_tab_id}, window={window_id}")

    def set_hover_item(self, msg: Dict[str, Any]) -> None:
        source_id = msg.get("sourceId") or "local"
        item_id = msg.get("itemId")
        tab_id = msg.get("tabId")
        page_id = msg.get("pageId")

        got_p0 = False
        with self._cond:
            if not item_id:
                self._hover_by_source.pop(source_id, None)
            else:
                self._hover_by_source[source_id] = {
                    "tabId": tab_id,
                    "pageId": page_id,
                    "itemId": item_id,
                }

            for task in self._pending_by_hash.values():
                self._recompute_task_priority_unlocked(task)
                if item_id and task.get("priority") == 0:
                    if any(s.get("itemId") == item_id for s in (task.get("subscribers") or [])):
                        got_p0 = True

            self._cond.notify_all()

        if item_id and got_p0:
            log(f"[PriorityEngine] Hover boost (P0) for item={str(item_id)[:65]} tab={tab_id}")

    def boost_items(self, msg: Dict[str, Any]) -> None:
        source_id = msg.get("sourceId") or "local"
        tab_id = msg.get("tabId")
        page_id = msg.get("pageId")
        item_ids = set(msg.get("itemIds") or [])
        if not item_ids:
            return

        boosted = 0
        with self._cond:
            for task in self._pending_by_hash.values():
                changed = False
                for sub in task.get("subscribers", []):
                    if sub.get("itemId") in item_ids:
                        if (page_id and sub.get("pageId") == page_id) or (tab_id is not None and sub.get("tabId") == tab_id) or (not page_id and tab_id is None):
                            if not sub.get("inViewport"):
                                sub["inViewport"] = True
                                changed = True
                                boosted += 1
                if changed:
                    self._recompute_task_priority_unlocked(task)
            if boosted > 0:
                self._cond.notify_all()

        if boosted > 0:
            log(f"[PriorityEngine] Boosted {boosted} item(s) into viewport priority (P1) for tab={tab_id}")

    def drop_context(self, msg: Dict[str, Any]) -> int:
        source_id = msg.get("sourceId")
        tab_id = msg.get("tabId")
        page_id = msg.get("pageId")

        removed_subs = 0
        with self._cond:
            to_delete_hashes = []
            for chash, task in self._pending_by_hash.items():
                subs = task.get("subscribers") or []
                kept = []
                for sub in subs:
                    match_page = bool(page_id and sub.get("pageId") == page_id)
                    match_tab = bool(
                        tab_id is not None
                        and sub.get("tabId") == tab_id
                        and (not source_id or sub.get("sourceId") == source_id)
                        and not page_id
                    )
                    if match_page or match_tab:
                        removed_subs += 1
                    else:
                        kept.append(sub)
                if not kept:
                    to_delete_hashes.append(chash)
                elif len(kept) != len(subs):
                    task["subscribers"] = kept
                    self._recompute_task_priority_unlocked(task)

            for chash in to_delete_hashes:
                self._pending_by_hash.pop(chash, None)

            # Also prune subscribers on the currently in-flight task if their page/tab closed
            if self._in_flight_task:
                subs = self._in_flight_task.get("subscribers") or []
                kept = []
                for sub in subs:
                    match_page = bool(page_id and sub.get("pageId") == page_id)
                    match_tab = bool(
                        tab_id is not None
                        and sub.get("tabId") == tab_id
                        and (not source_id or sub.get("sourceId") == source_id)
                        and not page_id
                    )
                    if match_page or match_tab:
                        removed_subs += 1
                    else:
                        kept.append(sub)
                self._in_flight_task["subscribers"] = kept

            for sid in list(self._hover_by_source.keys()):
                if source_id and sid != source_id:
                    continue
                hover = self._hover_by_source[sid]
                match_page = bool(page_id and hover.get("pageId") == page_id)
                match_tab = bool(tab_id is not None and hover.get("tabId") == tab_id and not page_id)
                if match_page or match_tab:
                    self._hover_by_source.pop(sid, None)

            with self._ingest_lock:
                if self._ingest_heap:
                    kept_ingest = []
                    for entry in self._ingest_heap:
                        imsg = entry[2]
                        match_page = bool(page_id and imsg.get("pageId") == page_id)
                        match_tab = bool(
                            tab_id is not None
                            and imsg.get("tabId") == tab_id
                            and (not source_id or imsg.get("sourceId") == source_id)
                            and not page_id
                        )
                        if match_page or match_tab:
                            removed_subs += 1
                        else:
                            kept_ingest.append(entry)
                    if len(kept_ingest) != len(self._ingest_heap):
                        heapq.heapify(kept_ingest)
                        self._ingest_heap = kept_ingest

            page_key = page_id or (f"tab-{tab_id}" if tab_id is not None else None)
            if page_key:
                for sk in list(self._streamed_replacements.keys()):
                    if sk[1] == page_key and (not source_id or sk[0] == source_id):
                        self._streamed_replacements.pop(sk, None)

            self._cond.notify_all()

        if page_id:
            clear_replacement_session(page_id)
        elif tab_id is not None:
            clear_replacement_session(f"tab-{tab_id}")

        if removed_subs > 0:
            log(f"[PriorityEngine] Dropped {removed_subs} pending item(s) for closed/navigated context (tab={tab_id}, page={page_id})")
        self.emit_queue_status()
        return removed_subs

    def cancel_items(self, msg: Dict[str, Any]) -> int:
        raw_ids = msg.get("itemIds") or []
        item_ids = {str(x) for x in raw_ids if x}
        if not item_ids:
            return 0

        source_id = msg.get("sourceId")
        tab_id = msg.get("tabId")
        page_id = msg.get("pageId")

        def _matches_sub(entry_dict: Dict[str, Any]) -> bool:
            iid = entry_dict.get("itemId") or entry_dict.get("id")
            if iid not in item_ids:
                return False
            if page_id:
                return entry_dict.get("pageId") == page_id
            if tab_id is not None and entry_dict.get("tabId") == tab_id:
                return not source_id or entry_dict.get("sourceId") == source_id
            return False

        removed = 0
        with self._cond:
            to_delete_hashes = []
            for chash, task in self._pending_by_hash.items():
                subs = task.get("subscribers") or []
                kept = [sub for sub in subs if not _matches_sub(sub)]
                removed += len(subs) - len(kept)
                if not kept:
                    to_delete_hashes.append(chash)
                elif len(kept) != len(subs):
                    task["subscribers"] = kept
                    self._recompute_task_priority_unlocked(task)

            for chash in to_delete_hashes:
                self._pending_by_hash.pop(chash, None)

            if self._in_flight_task:
                subs = self._in_flight_task.get("subscribers") or []
                kept = [sub for sub in subs if not _matches_sub(sub)]
                removed += len(subs) - len(kept)
                self._in_flight_task["subscribers"] = kept

            for sid in list(self._hover_by_source.keys()):
                hover = self._hover_by_source[sid]
                if (not source_id or sid == source_id) and _matches_sub(hover):
                    self._hover_by_source.pop(sid, None)

            with self._ingest_lock:
                if self._ingest_heap:
                    kept_ingest = [entry for entry in self._ingest_heap if not _matches_sub(entry[2])]
                    removed += len(self._ingest_heap) - len(kept_ingest)
                    if len(kept_ingest) != len(self._ingest_heap):
                        heapq.heapify(kept_ingest)
                        self._ingest_heap = kept_ingest

            if removed > 0:
                self._cond.notify_all()

        if removed > 0:
            log(f"[PriorityEngine] Cancelled {removed} superseded item(s) (tab={tab_id}, page={page_id})")
            self.emit_queue_status()
        return removed

    def cancel_all(self) -> None:
        with self._cond:
            count = len(self._pending_by_hash)
            self._pending_by_hash.clear()
            self._current_category_by_priority.clear()
            self._streamed_replacements.clear()
            if self._in_flight_task:
                self._in_flight_task["subscribers"] = []
                self._in_flight_task["pending_ensembles"] = []
            with self._ingest_lock:
                count += len(self._ingest_heap)
                self._ingest_heap.clear()
            self._cond.notify_all()
        log(f"[PriorityEngine] Cleared all {count} queued tasks")
        self.emit_queue_status()

    def submit_item(self, item_msg: Dict[str, Any]) -> None:
        """
        Handle a reassembled single item on the I/O thread:
        1. Compute content SHA-256 hash.
        2. Check RAM `ContentCache` immediately before queueing.
           If all required classifiers for the item's ensembles are cached, emit
           `classifyItemResult` immediately (<1ms) and skip queueing.
        3. If already in-flight or queued with the same `content_hash`, attach as a
           subscriber and promote task priority if needed.
        4. Otherwise enqueue into the priority queue and wake the inference worker.
        """
        item_id = item_msg.get("itemId") or item_msg.get("id")
        if not item_id:
            return

        modality = item_msg.get("modality") or "image"
        source_id = item_msg.get("sourceId") or "local"
        window_id = item_msg.get("windowId")
        tab_id = item_msg.get("tabId")
        page_id = item_msg.get("pageId")
        in_viewport = bool(item_msg.get("inViewport", True))
        request_id = item_msg.get("requestId")
        job_id = item_msg.get("jobId")

        model_config = item_msg.get("model") or {}
        ensembles = _normalize_ensembles(model_config, modality)
        if not ensembles:
            return

        if window_id is not None and tab_id is not None:
            with self._cond:
                ctx = self._source_context.setdefault(
                    source_id,
                    {"activeTabId": None, "activeWindowId": None, "activeTabsByWindow": {}},
                )
                active_tabs_by_win = ctx.setdefault("activeTabsByWindow", {})
                if window_id not in active_tabs_by_win:
                    active_tabs_by_win[window_id] = tab_id

        if is_bellows_training_active():
            paused_results = build_ensemble_results(ensembles, {}, duration_ms=0, cached=False)
            for er in paused_results:
                er["notes"] = "paused_bellows_training"
            self._emit_item_results(
                subscriber={
                    "sourceId": source_id,
                    "windowId": window_id,
                    "tabId": tab_id,
                    "pageId": page_id,
                    "itemId": item_id,
                    "requestId": request_id,
                    "jobId": job_id,
                    "modality": modality,
                },
                ensemble_results=paused_results,
            )
            return
        lazy_load = bool(model_config.get("lazyLoad", False))
        inactivity_timeout = float(model_config.get("inactivityTimeout", 15))
        self.memory_manager.inactivity_timeout_minutes = max(1.0, inactivity_timeout)

        raw_payload = item_msg.get("data") or item_msg.get("url") or item_msg.get("text") or ""

        # Decode or extract content and compute SHA-256 content hash
        decoded_input: Any = None
        decode_error: Optional[str] = None
        aspect_ratio: float = 1.0
        raw_aspect = item_msg.get("aspectRatio")
        if raw_aspect is not None:
            try:
                val = float(raw_aspect)
                if 0.1 <= val <= 10.0:
                    aspect_ratio = val
            except (TypeError, ValueError):
                pass
        if modality == "image":
            pil_img, raw_bytes, err = decode_image_payload(raw_payload)
            decoded_input = pil_img
            decode_error = err
            if raw_aspect is None and pil_img is not None:
                try:
                    w, h = pil_img.size
                    if w > 0 and h > 0:
                        aspect_ratio = max(0.1, min(10.0, float(w) / float(h)))
                except Exception:
                    pass
            content_hash = ContentCache.compute_content_hash("image", raw_bytes if raw_bytes else raw_payload, fallback_id=item_id)
        elif modality == "text":
            text_val = raw_payload if isinstance(raw_payload, str) else str(raw_payload)
            decoded_input = text_val
            if not text_val.strip():
                decode_error = "empty_text"
            content_hash = ContentCache.compute_content_hash("text", text_val, fallback_id=item_id)
        else:
            decoded_input = raw_payload
            content_hash = ContentCache.compute_content_hash(modality, str(raw_payload), fallback_id=item_id)

        self.cache.register_item_hash(item_id, content_hash)

        # Fast-path 1: Check RAM cache BEFORE touching the queue!
        all_cached, cached_ens_results, _missing = self.cache.evaluate_ensembles_from_cache(
            content_hash, ensembles, item_id=item_id
        )
        if all_cached and cached_ens_results:
            log(f"[Cache] Instant RAM cache hit (<1ms) for {modality} item: {str(item_id)[:65]}")
            self._emit_item_results(
                subscriber={
                    "sourceId": source_id,
                    "windowId": window_id,
                    "tabId": tab_id,
                    "pageId": page_id,
                    "itemId": item_id,
                    "requestId": request_id,
                    "jobId": job_id,
                    "modality": modality,
                    "aspectRatio": aspect_ratio,
                    "ensembles": ensembles,
                },
                ensemble_results=cached_ens_results,
            )
            self.emit_queue_status()
            return

        # Partial cache hit: if some ensembles are already cached while another category is new,
        # emit the ready ensemble results immediately so they never wait behind uncached models!
        ready_cached_ensembles = []
        pending_ensembles = []
        for ens in ensembles:
            ens_ok, ens_res, _ = self.cache.evaluate_ensembles_from_cache(content_hash, [ens], item_id=item_id)
            if ens_ok and ens_res:
                ready_cached_ensembles.extend(ens_res)
            else:
                pending_ensembles.append(ens)

        if ready_cached_ensembles:
            self._emit_item_results(
                subscriber={
                    "sourceId": source_id,
                    "windowId": window_id,
                    "tabId": tab_id,
                    "pageId": page_id,
                    "itemId": item_id,
                    "requestId": request_id,
                    "jobId": job_id,
                    "modality": modality,
                    "aspectRatio": aspect_ratio,
                    "ensembles": ensembles,
                },
                ensemble_results=ready_cached_ensembles,
            )

        if not pending_ensembles:
            # Everything for this item was already cached! No queue work needed.
            self.emit_queue_status()
            return

        # Fast-path 2: If decoding failed (e.g. corrupt image or rejected remote URL), return error result immediately
        if decode_error is not None or decoded_input is None:
            log(f"[PriorityEngine] Skipping queue for {str(item_id)[:65]} due to decode error: {decode_error}")
            err_results = [
                {
                    "ensembleId": ens.get("id") or f"default_{modality}",
                    "score": 0.5,
                    "label": "uncertain",
                    "display_label": "AI generated",
                    "classifiers": {},
                    "model": ",".join(ens.get("classifiers") or []),
                    "durationMs": 0,
                    "notes": decode_error or "invalid_input",
                }
                for ens in ensembles
            ]
            self._emit_item_results(
                subscriber={
                    "sourceId": source_id,
                    "windowId": window_id,
                    "tabId": tab_id,
                    "pageId": page_id,
                    "itemId": item_id,
                    "requestId": request_id,
                    "jobId": job_id,
                    "modality": modality,
                    "aspectRatio": aspect_ratio,
                    "ensembles": ensembles,
                },
                ensemble_results=err_results,
            )
            self.emit_queue_status()
            return

        subscriber = {
            "sourceId": source_id,
            "windowId": window_id,
            "tabId": tab_id,
            "pageId": page_id,
            "itemId": item_id,
            "inViewport": in_viewport,
            "requestId": request_id,
            "jobId": job_id,
            "modality": modality,
            "aspectRatio": aspect_ratio,
            "ensembles": ensembles,
            "lazyLoad": lazy_load,
        }

        with self._cond:
            # Check if identical content is currently in-flight
            if self._in_flight_task and self._in_flight_task.get("content_hash") == content_hash:
                self._in_flight_task["subscribers"].append(subscriber)
                self._merge_ensembles_into_task_unlocked(self._in_flight_task, pending_ensembles)
                log(f"[PriorityEngine] Attached duplicate item {str(item_id)[:50]} to in-flight task {content_hash[:10]}")
                remaining = self._get_remaining_count_unlocked()
            elif content_hash in self._pending_by_hash:
                task = self._pending_by_hash[content_hash]
                task["subscribers"].append(subscriber)
                self._merge_ensembles_into_task_unlocked(task, pending_ensembles)
                self._recompute_task_priority_unlocked(task)
                self._cond.notify_all()
                log(f"[PriorityEngine] Deduplicated queued item {str(item_id)[:50]} (hash={content_hash[:10]}, priority=P{task['priority']})")
                remaining = self._get_remaining_count_unlocked()
            else:
                self._seq_counter += 1
                task = {
                    "content_hash": content_hash,
                    "modality": modality,
                    "decoded_input": decoded_input,
                    "subscribers": [subscriber],
                    "pending_ensembles": list(pending_ensembles),
                    "completed_scores": {},
                    "classifier_ids": self._collect_classifier_ids(ensembles),
                    "lazy_load": lazy_load,
                    "seq": self._seq_counter,
                    "priority": 2,
                    "created_at": time.time(),
                }
                self._recompute_task_priority_unlocked(task)
                self._pending_by_hash[content_hash] = task
                self._cond.notify_all()
                remaining = self._get_remaining_count_unlocked()

        send_message({
            "version": 2,
            "type": "queueStatus",
            "remainingCount": remaining,
            "queuedUniqueCount": len(self._pending_by_hash),
            "inFlightCount": 1 if self._in_flight_task is not None else 0,
            "timestamp": int(time.time() * 1000),
        })

    @staticmethod
    def _collect_classifier_ids(ensembles: List[Dict[str, Any]]) -> List[str]:
        out: List[str] = []
        for ens in ensembles:
            cids = ens.get("classifiers") or []
            if isinstance(cids, str):
                cids = [cids]
            for c in cids:
                if c and c not in out:
                    out.append(c)
        return out

    def _merge_ensembles_into_task_unlocked(self, task: Dict[str, Any], ensembles: List[Dict[str, Any]]) -> None:
        existing = task.setdefault("classifier_ids", [])
        for cid in self._collect_classifier_ids(ensembles):
            if cid not in existing:
                existing.append(cid)
        pending = task.setdefault("pending_ensembles", [])
        existing_ens_ids = {e.get("id") for e in pending}
        for ens in ensembles:
            eid = ens.get("id")
            if eid not in existing_ens_ids:
                is_cached, _, _ = self.cache.evaluate_ensembles_from_cache(task["content_hash"], [ens])
                if not is_cached:
                    pending.append(ens)
                    existing_ens_ids.add(eid)

    def _select_next_work_unit_unlocked(self) -> Optional[Tuple[Dict[str, Any], Dict[str, Any]]]:
        """
        Multi-Category Priority Ladder Scheduler:
        For each content priority level (P0 -> P1 -> P2 -> P3):
          - Pick the highest category priority tier (1=Highest .. 10=Lowest) pending in this tier.
          - Categorize all content items for one category at that category priority.
          - Only move to lower-priority categories or lower content tiers once done.
        """
        active_tasks = [t for t in self._pending_by_hash.values() if t.get("pending_ensembles")]
        if not active_tasks:
            return None

        # 1. Identify highest content priority tier with pending work (0=Hover, 1=Viewport, 2=Offscreen, 3=Background)
        min_p = min(t.get("priority", 2) for t in active_tasks)
        tier_tasks = [t for t in active_tasks if t.get("priority", 2) == min_p]
        tier_tasks.sort(key=lambda t: t.get("seq", 0))

        # 2. Restrict to the highest pending category priority within this content tier
        min_cat_p = min(
            _get_ensemble_priority(e)
            for t in tier_tasks
            for e in t.get("pending_ensembles", [])
        )

        # 3. Reuse currently active category only if it is still pending at min_cat_p
        active_ens_id = self._current_category_by_priority.get(min_p)
        if not active_ens_id or not any(
            any(e.get("id") == active_ens_id and _get_ensemble_priority(e) == min_cat_p for e in t.get("pending_ensembles", []))
            for t in tier_tasks
        ):
            chosen_ens = None
            for t in tier_tasks:
                for e in t.get("pending_ensembles", []):
                    if _get_ensemble_priority(e) == min_cat_p:
                        chosen_ens = e
                        break
                if chosen_ens is not None:
                    break
            active_ens = chosen_ens or tier_tasks[0]["pending_ensembles"][0]
            active_ens_id = active_ens.get("id") or "default"
            self._current_category_by_priority[min_p] = active_ens_id

        # 4. Find the oldest task in this tier that still needs this active category
        target_task = next(
            (t for t in tier_tasks if any(e.get("id") == active_ens_id for e in t.get("pending_ensembles", []))),
            None
        )
        if target_task is None:
            target_task = tier_tasks[0]
            target_ens = target_task["pending_ensembles"][0]
            self._current_category_by_priority[min_p] = target_ens.get("id") or "default"
        else:
            target_ens = next(e for e in target_task["pending_ensembles"] if e.get("id") == active_ens_id)

        return target_task, target_ens

    def _worker_loop(self) -> None:
        log("[InferenceWorker] Background single-item priority inference thread started")
        while self._running:
            task: Optional[Dict[str, Any]] = None
            target_ens: Optional[Dict[str, Any]] = None
            with self._cond:
                while self._running and not any(t.get("pending_ensembles") for t in self._pending_by_hash.values()):
                    self._cond.wait(timeout=15.0)
                    if not self._pending_by_hash:
                        # Check if warm models should be unloaded due to prolonged inactivity
                        self.memory_manager.check_idle_unload(queue_empty=True)
                if not self._running:
                    break
                work_unit = self._select_next_work_unit_unlocked()
                if work_unit:
                    task, target_ens = work_unit
                    self._in_flight_task = task
                    self._in_flight_ensemble = target_ens

            if not task or not target_ens:
                continue

            try:
                self._execute_single_ensemble_step(task, target_ens)
            except Exception as exc:
                log(f"[InferenceWorker] Error executing ensemble step: {exc}")
                import traceback
                log(traceback.format_exc())
            finally:
                with self._cond:
                    self._in_flight_task = None
                    self._in_flight_ensemble = None
                self.emit_queue_status()

    def _execute_single_ensemble_step(self, task: Dict[str, Any], target_ens: Dict[str, Any]) -> None:
        content_hash = task["content_hash"]
        modality = task["modality"]
        decoded_input = task["decoded_input"]
        lazy_load = bool(task.get("lazy_load", False))
        ens_id = target_ens.get("id") or f"default_{modality}"

        with self._lock:
            initial_subs = list(task.get("subscribers") or [])

        if not initial_subs:
            with self._lock:
                task["pending_ensembles"] = [e for e in task.get("pending_ensembles", []) if e.get("id") != ens_id]
                if not task["pending_ensembles"]:
                    self._pending_by_hash.pop(content_hash, None)
            return

        first_item_id = initial_subs[0].get("itemId")
        task_scores = task.setdefault("completed_scores", {})
        t0 = time.time()

        raw_cids = target_ens.get("classifiers") or []
        classifier_ids = [raw_cids] if isinstance(raw_cids, str) else list(raw_cids)
        ens_clf_args = target_ens.get("classifierArgs") if isinstance(target_ens.get("classifierArgs"), dict) else {}

        for cid in classifier_ids:
            raw_args = ens_clf_args.get(cid) if isinstance(ens_clf_args.get(cid), dict) else None
            cache_cid = make_classifier_cache_id(cid, raw_args)
            if cache_cid in task_scores:
                continue
            cached_hit = self.cache.get_classifier_score(content_hash, cache_cid, item_id=first_item_id)
            if cached_hit is not None:
                task_scores[cache_cid] = cached_hit
                continue

            with self._lock:
                if not task.get("subscribers"):
                    log(f"[InferenceWorker] Aborting in-flight ensemble step for {content_hash[:10]} (all subscribers dropped)")
                    return

            classifier = self.memory_manager.acquire_classifier(cid, lazy_load=lazy_load)
            if classifier is None:
                log(f"[InferenceWorker] Classifier '{cid}' unavailable; skipping")
                continue

            supported = classifier.get_supported_modalities()
            if modality not in supported:
                log(f"[InferenceWorker] Classifier '{cid}' does not support modality '{modality}'")
                continue

            if hasattr(classifier, "set_runtime_arguments") and callable(classifier.set_runtime_arguments):
                try:
                    classifier.set_runtime_arguments(raw_args)
                except Exception as arg_exc:
                    log(f"[InferenceWorker] Failed setting args for '{cid}': {arg_exc}")

            try:
                clf_label = classifier.get_label() or "AI generated"
            except Exception:
                clf_label = "AI generated"

            try:
                clf_name = classifier.get_model_name() or cid
            except Exception:
                clf_name = cid

            c_t0 = time.perf_counter()
            try:
                score = classifier.process_item(decoded_input, modality)
            except Exception as exc:
                log(f"[InferenceWorker] '{cid}' failed during process_item: {exc}")
                score = -1.0
            c_ms_float = max(0.001, (time.perf_counter() - c_t0) * 1000.0)
            c_ms = round(c_ms_float, 3)

            if score >= 0.0:
                record_classifier_timing(cid, c_ms_float, modality=modality)
                score_record = {
                    "score": round(float(score), 4),
                    "label": clf_label,
                    "model_name": clf_name,
                    "durationMs": c_ms,
                }
                task_scores[cache_cid] = score_record

                with self._lock:
                    current_subs = list(task.get("subscribers") or [])
                self.cache.set_classifier_score(
                    content_hash=content_hash,
                    classifier_id=cache_cid,
                    score=score,
                    label=clf_label,
                    model_name=clf_name,
                    item_id=first_item_id,
                )
                for s in current_subs:
                    sid = s.get("itemId")
                    if sid:
                        self.cache.register_item_hash(sid, content_hash)

            if lazy_load:
                self.memory_manager.unload_classifier(cid)

        total_ms = int((time.time() - t0) * 1000)

        # Build ensemble result for this completed category
        ens_results = build_ensemble_results([target_ens], task_scores, duration_ms=total_ms, cached=False)

        with self._lock:
            current_subs = list(task.get("subscribers") or [])

        for sub in current_subs:
            sub_item_id = sub.get("itemId")
            if sub_item_id:
                for er in ens_results:
                    classification_cache[(sub_item_id, er["ensembleId"])] = {
                        "label": er["label"],
                        "score": er["score"],
                        "display_label": er["display_label"],
                        "classifiers": er["classifiers"],
                        "model": er["model"],
                        "timestamp": time.time(),
                    }
            self._emit_item_results(sub, ens_results)

        # Mark this category complete on the task
        with self._lock:
            task["pending_ensembles"] = [e for e in task.get("pending_ensembles", []) if e.get("id") != ens_id]
            if not task["pending_ensembles"]:
                self._pending_by_hash.pop(content_hash, None)

    def _reserve_replacement_library(
        self, subscriber: Dict[str, Any], ensemble_results: List[Dict[str, Any]]
    ) -> Optional[str]:
        """Return and reserve the matched replacement libraryId for immediate streaming."""
        modality = subscriber.get("modality") or "image"
        item_id = subscriber.get("itemId")
        if modality != "image" or not item_id:
            return None

        ensembles = subscriber.get("ensembles") or []
        ens_by_id: Dict[str, Tuple[int, Dict[str, Any]]] = {}
        for idx, ens in enumerate(ensembles):
            if isinstance(ens, dict) and ens.get("id"):
                ens_by_id[str(ens["id"])] = (int(ens.get("order", idx)), ens)

        candidates: List[Tuple[int, str]] = []
        for er in ensemble_results:
            if not er or er.get("label") == "uncertain":
                continue
            try:
                score = float(er.get("score", -1.0))
            except (TypeError, ValueError):
                continue
            if score < 0.0:
                continue
            eid = str(er.get("ensembleId") or "")
            entry = ens_by_id.get(eid)
            if not entry:
                continue
            order_idx, ens_cfg = entry
            try:
                threshold = float(ens_cfg.get("threshold", 0.5))
            except (TypeError, ValueError):
                threshold = 0.5
            if score < threshold:
                continue
            rep_mode = str(ens_cfg.get("replaceMode") or "off").strip()
            rep_lib = str(ens_cfg.get("replaceLibraryId") or "").strip()
            if rep_mode != "off" and rep_lib:
                candidates.append((order_idx, rep_lib))

        if not candidates:
            return None

        candidates.sort(key=lambda pair: pair[0])
        chosen_lib = candidates[0][1]
        source_id = str(subscriber.get("sourceId") or "local")
        page_key = str(
            subscriber.get("pageId")
            or (f"tab-{subscriber.get('tabId')}" if subscriber.get("tabId") is not None else "default")
        )
        stream_key = (source_id, page_key, str(item_id), chosen_lib)

        with self._lock:
            if stream_key in self._streamed_replacements:
                return None
            self._streamed_replacements[stream_key] = True
            self._streamed_replacements.move_to_end(stream_key)
            while len(self._streamed_replacements) > 2500:
                self._streamed_replacements.popitem(last=False)

        return chosen_lib

    def _stream_replacement_image(self, subscriber: Dict[str, Any], lib_id: str) -> None:
        """Encode and immediately stream one replacement image right behind `classifyItemResult`."""
        item_id = subscriber.get("itemId")
        page_key = str(
            subscriber.get("pageId")
            or (f"tab-{subscriber.get('tabId')}" if subscriber.get("tabId") is not None else "default")
        )
        aspect_ratio = subscriber.get("aspectRatio", 1.0)
        try:
            rep = get_replacement_image(lib_id, aspect_ratio, seed=item_id, page_session_id=page_key)
        except Exception as exc:
            rep = {"ok": False, "libraryId": lib_id, "error": f"{type(exc).__name__}: {exc}"}

        msg: Dict[str, Any] = {
            "version": 2,
            "type": "classifyReplacementImage",
            "sourceId": subscriber.get("sourceId") or "local",
            "windowId": subscriber.get("windowId"),
            "tabId": subscriber.get("tabId"),
            "pageId": subscriber.get("pageId"),
            "itemId": item_id,
            "libraryId": lib_id,
            "ok": bool(rep and rep.get("ok")),
            "imageKey": (rep.get("imageKey") or "") if rep else "",
            "dataUrl": (rep.get("dataUrl") or "") if rep else "",
            "width": rep.get("width", 0) if rep else 0,
            "height": rep.get("height", 0) if rep else 0,
            "aspect": rep.get("aspect", 1.0) if rep else 1.0,
            "timestamp": int(time.time() * 1000),
        }
        if not msg["ok"] and rep and rep.get("error"):
            msg["error"] = rep.get("error")
        send_message(msg)

    def _emit_item_results(self, subscriber: Dict[str, Any], ensemble_results: List[Dict[str, Any]]) -> None:
        item_id = subscriber.get("itemId")
        modality = subscriber.get("modality") or "image"
        source_id = subscriber.get("sourceId") or "local"
        window_id = subscriber.get("windowId")
        tab_id = subscriber.get("tabId")
        page_id = subscriber.get("pageId")
        job_id = subscriber.get("jobId")
        request_id = subscriber.get("requestId")

        with self._lock:
            remaining = self._get_remaining_count_unlocked()

        matched_rep_lib = self._reserve_replacement_library(subscriber, ensemble_results)

        # Emit single-item streaming result message
        results_payload = []
        for er in ensemble_results:
            res_obj = {
                "id": item_id,
                "modality": modality,
                "ensembleId": er["ensembleId"],
                "label": er["label"],
                "score": er["score"],
                "display_label": er["display_label"],
                "classifiers": er["classifiers"],
                "model": er["model"],
                "durationMs": er.get("durationMs", 0),
                "cached": er.get("cached", False),
            }
            if er.get("notes"):
                res_obj["notes"] = er["notes"]
            results_payload.append(res_obj)

        out_msg: Dict[str, Any] = {
            "version": 2,
            "type": "classifyItemResult",
            "sourceId": source_id,
            "windowId": window_id,
            "tabId": tab_id,
            "pageId": page_id,
            "itemId": item_id,
            "modality": modality,
            "jobId": job_id,
            "requestId": request_id,
            "remainingCount": remaining,
            "results": results_payload,
            "timestamp": int(time.time() * 1000),
        }
        if matched_rep_lib:
            out_msg["replacementIncoming"] = True
            out_msg["replacementLibraryId"] = matched_rep_lib

        send_message(out_msg)

        if matched_rep_lib:
            self._stream_replacement_image(subscriber, matched_rep_lib)


# ============================================================================
# Ensemble Normalization & Model Listing
# ============================================================================

def _get_ensemble_priority(ens: Dict[str, Any]) -> int:
    """Return clamped category priority (1=Highest .. 10=Lowest, default 5)."""
    try:
        val = int(round(float(ens.get("priority", 5))))
    except (TypeError, ValueError):
        return 5
    return max(1, min(10, val))


def _normalize_ensembles(model_config: Dict[str, Any], modality: str) -> List[Dict[str, Any]]:
    ensembles_by_modality = model_config.get('ensemblesByModality')
    if isinstance(ensembles_by_modality, dict) and modality in ensembles_by_modality:
        ensembles = ensembles_by_modality.get(modality)
        if not isinstance(ensembles, list):
            return []
        return sorted(ensembles, key=_get_ensemble_priority)

    classifier_ids = model_config.get('classifiers')
    if classifier_ids:
        if isinstance(classifier_ids, str):
            classifier_ids = [classifier_ids]
        return [{
            'id': f'default_{modality}',
            'classifiers': classifier_ids,
            'weights': model_config.get('weights', None),
        }]

    if modality == 'image':
        reg = get_registry()
        c04b = reg.get_classifier('fvf_heimdall04_b', lazy_load=True)
        has_04b = c04b is not None and callable(getattr(c04b, '_find_checkpoint', None)) and c04b._find_checkpoint() is not None
        default_clfs = ['fvf_heimdall04_b'] if has_04b else ['fvf_heimdall04']
    else:
        reg = get_registry()
        c04t = reg.get_classifier('fvf_mimir_04_b', lazy_load=True)
        has_04t = c04t is not None and callable(getattr(c04t, '_find_checkpoint', None)) and c04t._find_checkpoint() is not None
        if has_04t:
            default_clfs = ['fvf_mimir_04_b']
        else:
            c03 = reg.get_classifier('fvf_mimir_03_b', lazy_load=True)
            has_03 = c03 is not None and callable(getattr(c03, '_find_checkpoint', None)) and c03._find_checkpoint() is not None
            default_clfs = ['fvf_mimir_03_b'] if has_03 else ['fvf_mimir_02']
    return [{
        'id': f'default_{modality}',
        'classifiers': default_clfs,
        'weights': model_config.get('weights', None),
    }]


def list_models(
    request_id: Optional[str] = None,
    check_updates: bool = False,
    force_update_check: bool = False,
) -> Dict[str, Any]:
    """List available classifiers from registry with optional folder rescan and update check."""
    registry = get_registry()
    available = [c for c in registry.list_available_details(force_rescan=bool(force_update_check)) if c.get("weights_ready")]

    response: Dict[str, Any] = {
        'ok': True,
        'classifiers': available,
        'model_files': [],
        'classifierTimings': get_classifier_timings_snapshot(),
    }
    if check_updates:
        try:
            if force_update_check:
                response['updates'] = _compute_update_status(force_remote=True, timeout=2.5)
            else:
                now = time.time()
                cached_updates = _last_update_status_cache
                is_fresh = cached_updates is not None and (now - _last_update_status_time) < _UPDATE_STATUS_CACHE_TTL
                if cached_updates is not None:
                    response['updates'] = copy.deepcopy(cached_updates)
                if not is_fresh:
                    _schedule_background_update_check()
        except Exception as exc:
            log(f"[Updater] Failed piggybacked update check in list_models: {exc}")
    if request_id:
        response['requestId'] = request_id
    return response


# ============================================================================
# Catalog & Release-Diff Updater Helpers
# ============================================================================

HOST_VERSION = "2.5.1"
GITHUB_RELEASE_LATEST_API = "https://api.github.com/repos/LuckyCowMoo/Fire-vs-Fire/releases/latest"
GITHUB_RELEASES_API = "https://api.github.com/repos/LuckyCowMoo/Fire-vs-Fire/releases"
OFFICIAL_CATALOG_URL = "https://raw.githubusercontent.com/LuckyCowMoo/Fire-vs-Fire/FVF-clean/native/official_models.json"
DEFAULT_HOST_FILES = (
    "install APPLE FireVsFire-NativeHost.command",
    "uninstall APPLE FireVsFire-NativeHost.command",
    "install WINDOWS FireVsFire-NativeHost.bat",
    "uninstall WINDOWS FireVsFire-NativeHost.bat",
    "native/install-macos.sh",
    "native/uninstall-macos.sh",
    "native/run_host.sh",
    "native/echo_host_V2.py",
    "native/host_ipc.py",
    "native/content_cache.py",
    "native/model_registry.py",
    "native/image_library_manager.py",
    "native/official_models.json",
    "native/bellows_ethics.py",
    "native/bellows_trainer.py",
    "native/bellows_host_handlers.py",
    "native/classifiers/base_classifier.py",
    "native/classifiers/_heimdall_arch.py",
    "native/classifiers/_heimdall_arm64_np.py",
    "native/classifiers/_heimdall_base.py",
    "native/classifiers/Resnet50_spider.py",
    "native/classifiers/mimir_extractor.py",
)
ALLOWED_GITHUB_PREFIXES = (
    "https://raw.githubusercontent.com/LuckyCowMoo/Fire-vs-Fire/",
    "https://media.githubusercontent.com/media/LuckyCowMoo/Fire-vs-Fire/",
    "https://github.com/LuckyCowMoo/Fire-vs-Fire/releases/",
)
WEIGHT_EXTENSIONS = (".pt", ".onnx", ".joblib", ".bin", ".pth", ".safetensors")
_TEXT_FILE_EXTENSIONS = frozenset({
    ".py", ".json", ".bat", ".ps1", ".reg", ".sh", ".command", ".txt", ".md",
    ".js", ".html", ".css", ".svg", ".yaml", ".yml",
})
_MACHINE_LOCAL_HOST_PATHS = frozenset({
    "manifest.json",
    "native/manifest.chrome.json",
    "native/manifest.edge.json",
    "native/manifest.firefox.json",
    "native/register-chrome-host.reg",
    "native/register-firefox-host.reg",
})
_HASH_CACHE_SIZE_THRESHOLD = 2 * 1024 * 1024
_CATALOG_REMOTE_CACHE_TTL = 120.0
_CATALOG_FORCE_MIN_INTERVAL = 10.0
_RELEASE_CACHE_TTL = 600.0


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


def _urlopen_response_with_ssl_fallback(req: Request, timeout: float = 5.0) -> Tuple[bytes, Dict[str, str]]:
    last_exc: Optional[Exception] = None
    for ctx in _get_ssl_contexts():
        try:
            with urlopen(req, context=ctx, timeout=timeout) as resp:
                hdrs = {k.lower(): v for k, v in resp.headers.items()}
                return resp.read(), hdrs
        except Exception as exc:
            last_exc = exc
            err_msg = f"{type(exc).__name__}: {exc}"
            if "SSL" not in err_msg and "CERTIFICATE" not in err_msg:
                raise
    if last_exc is not None:
        raise last_exc
    raise RuntimeError("No SSL contexts available")


def _urlopen_with_ssl_fallback(req: Request, timeout: float = 5.0) -> bytes:
    body, _ = _urlopen_response_with_ssl_fallback(req, timeout=timeout)
    return body


def _normalize_repo_rel_path(rel_path: str) -> str:
    return str(rel_path or "").strip().lstrip("/").replace("\\", "/")


def _is_text_rel_path(rel_path: str) -> bool:
    norm = _normalize_repo_rel_path(rel_path)
    p = Path(norm)
    return p.suffix.lower() in _TEXT_FILE_EXTENSIONS or p.name.lower() == "license"


def _is_machine_local_host_path(rel_path: str) -> bool:
    norm = _normalize_repo_rel_path(rel_path).lower()
    if not norm or norm.endswith("/"):
        return True
    if norm in _MACHINE_LOCAL_HOST_PATHS:
        return True
    parts = [part for part in norm.split("/") if part]
    if any(part in (".venv", ".git", "__pycache__", "dist") or part.startswith(".") for part in parts):
        return True
    if norm.endswith(".log"):
        return True
    return False


def _compute_sha256_bytes(data: bytes, normalize_eol: bool = False) -> str:
    if normalize_eol:
        data = data.replace(b"\r\n", b"\n")
    return hashlib.sha256(data).hexdigest().lower()


def _normalize_digest_hex(raw_digest: Any) -> Optional[str]:
    if not isinstance(raw_digest, str):
        return None
    val = raw_digest.strip().lower()
    if val.startswith("sha256:"):
        val = val[7:]
    if len(val) == 64 and all(c in "0123456789abcdef" for c in val):
        return val
    return None


def _read_json_file_safe(path: Path) -> Dict[str, Any]:
    if not path.is_file():
        return {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
            return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _write_json_file_safe(path: Path, data: Dict[str, Any]) -> None:
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    try:
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2)
        os.replace(tmp_path, path)
    except Exception as exc:
        log(f"[Updater] Failed writing {path.name}: {exc}")
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except Exception:
            pass


_local_hash_mem_cache: Optional[Dict[str, Dict[str, Any]]] = None


def _get_local_file_sha256(path: Path, normalize_eol: Optional[bool] = None) -> Optional[str]:
    global _local_hash_mem_cache
    if not path.is_file():
        return None
    if normalize_eol is None:
        normalize_eol = _is_text_rel_path(path.name)

    try:
        st = path.stat()
    except OSError:
        return None

    size = int(st.st_size)
    mtime_ns = int(getattr(st, "st_mtime_ns", int(st.st_mtime * 1e9)))

    if not normalize_eol and size >= _HASH_CACHE_SIZE_THRESHOLD:
        cache_path = Path(__file__).resolve().parent / ".local_file_hashes.json"
        if _local_hash_mem_cache is None:
            raw_cache = _read_json_file_safe(cache_path)
            _local_hash_mem_cache = {
                str(k): v for k, v in raw_cache.items() if isinstance(v, dict)
            }
        cache_key = str(path.resolve())
        cached = _local_hash_mem_cache.get(cache_key)
        if (
            cached
            and cached.get("size") == size
            and cached.get("mtime_ns") == mtime_ns
            and _normalize_digest_hex(cached.get("sha256"))
        ):
            return _normalize_digest_hex(cached.get("sha256"))

    try:
        if normalize_eol:
            digest = _compute_sha256_bytes(path.read_bytes(), normalize_eol=True)
        else:
            h = hashlib.sha256()
            with open(path, "rb") as fh:
                while True:
                    chunk = fh.read(4 * 1024 * 1024)
                    if not chunk:
                        break
                    h.update(chunk)
            digest = h.hexdigest().lower()
    except OSError:
        return None

    if not normalize_eol and size >= _HASH_CACHE_SIZE_THRESHOLD and _local_hash_mem_cache is not None:
        cache_path = Path(__file__).resolve().parent / ".local_file_hashes.json"
        _local_hash_mem_cache[str(path.resolve())] = {
            "size": size,
            "mtime_ns": mtime_ns,
            "sha256": digest,
        }
        _write_json_file_safe(cache_path, _local_hash_mem_cache)

    return digest


_release_remote_cache: Optional[Dict[str, Any]] = None
_release_remote_cache_time: float = 0.0


def _release_cache_path() -> Path:
    return Path(__file__).resolve().parent / ".release_cache.json"


def _normalize_github_release(raw_rel: Dict[str, Any], etag: Optional[str] = None) -> Dict[str, Any]:
    assets_by_name: Dict[str, Dict[str, Any]] = {}
    for asset in raw_rel.get("assets") or []:
        if not isinstance(asset, dict):
            continue
        name = str(asset.get("name") or "").strip()
        if not name:
            continue
        assets_by_name[name] = {
            "name": name,
            "size": int(asset.get("size") or 0),
            "digest": _normalize_digest_hex(asset.get("digest")),
            "updated_at": str(asset.get("updated_at") or ""),
            "browser_download_url": str(asset.get("browser_download_url") or ""),
        }

    return {
        "tag_name": str(raw_rel.get("tag_name") or ""),
        "name": str(raw_rel.get("name") or raw_rel.get("tag_name") or ""),
        "html_url": str(raw_rel.get("html_url") or "https://github.com/LuckyCowMoo/Fire-vs-Fire/releases"),
        "target_commitish": str(raw_rel.get("target_commitish") or ""),
        "published_at": str(raw_rel.get("published_at") or ""),
        "body": str(raw_rel.get("body") or ""),
        "assets_by_name": assets_by_name,
        "etag": etag or str(raw_rel.get("etag") or ""),
    }


def _find_native_host_zip_asset(release: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not isinstance(release, dict):
        return None
    assets = release.get("assets_by_name") or {}
    if "FireVsFire-NativeHost.zip" in assets:
        return assets["FireVsFire-NativeHost.zip"]
    for name, info in assets.items():
        low = name.lower()
        if low.startswith("firevsfire-nativehost") and low.endswith(".zip"):
            return info
    return None


def _fetch_latest_github_release(force: bool = False, timeout: float = 4.0) -> Tuple[Optional[Dict[str, Any]], bool]:
    """Fetch current GitHub release metadata with ETag conditional validation."""
    global _release_remote_cache, _release_remote_cache_time
    now = time.time()
    if (
        not force
        and _release_remote_cache is not None
        and (now - _release_remote_cache_time) < _RELEASE_CACHE_TTL
    ):
        return copy.deepcopy(_release_remote_cache), True

    disk_cache = _read_json_file_safe(_release_cache_path())
    cached_rel = disk_cache.get("release") if isinstance(disk_cache.get("release"), dict) else None
    cached_etag = str(disk_cache.get("etag") or "")

    headers = {
        "User-Agent": f"FireVsFire-NativeHost/{HOST_VERSION}",
        "Accept": "application/vnd.github+json",
    }
    if cached_etag and cached_rel:
        headers["If-None-Match"] = cached_etag

    try:
        req = Request(GITHUB_RELEASE_LATEST_API, headers=headers)
        try:
            raw_bytes, resp_headers = _urlopen_response_with_ssl_fallback(req, timeout=timeout)
            raw_rel = json.loads(raw_bytes.decode("utf-8"))
            new_etag = resp_headers.get("etag", "")
        except HTTPError as http_err:
            if http_err.code == 304 and cached_rel is not None:
                _release_remote_cache = copy.deepcopy(cached_rel)
                _release_remote_cache_time = now
                log("[ReleaseCheck] GitHub release metadata unchanged (304 Not Modified)")
                return copy.deepcopy(cached_rel), True
            if http_err.code == 404:
                req_all = Request(GITHUB_RELEASES_API, headers={
                    "User-Agent": f"FireVsFire-NativeHost/{HOST_VERSION}",
                    "Accept": "application/vnd.github+json",
                })
                raw_bytes, resp_headers = _urlopen_response_with_ssl_fallback(req_all, timeout=timeout)
                rel_list = json.loads(raw_bytes.decode("utf-8"))
                non_drafts = [r for r in (rel_list or []) if isinstance(r, dict) and not r.get("draft")]
                if not non_drafts:
                    raise RuntimeError("No published releases found on GitHub")
                raw_rel = non_drafts[0]
                new_etag = resp_headers.get("etag", "")
            else:
                raise

        if isinstance(raw_rel, dict) and raw_rel.get("tag_name"):
            normalized = _normalize_github_release(raw_rel, etag=new_etag)
            _release_remote_cache = normalized
            _release_remote_cache_time = now
            disk_cache["etag"] = new_etag
            disk_cache["release"] = normalized
            _write_json_file_safe(_release_cache_path(), disk_cache)
            log(f"[ReleaseCheck] Loaded GitHub release '{normalized.get('tag_name')}' metadata")
            return copy.deepcopy(normalized), True
    except Exception as exc:
        log(f"[ReleaseCheck] Failed fetching GitHub release metadata: {exc}")

    if _release_remote_cache is not None:
        return copy.deepcopy(_release_remote_cache), False
    if cached_rel is not None:
        return copy.deepcopy(cached_rel), False
    return None, False


def _asset_cache_key(asset: Dict[str, Any]) -> str:
    return str(
        asset.get("digest")
        or f"size:{asset.get('size', 0)}|at:{asset.get('updated_at', '')}"
    )


def _manifest_from_zip_bytes(raw_bytes: bytes, asset: Dict[str, Any], release: Dict[str, Any]) -> Dict[str, Any]:
    files_hashes: Dict[str, str] = {}
    with zipfile.ZipFile(BytesIO(raw_bytes)) as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            norm = _normalize_repo_rel_path(info.filename)
            if _is_machine_local_host_path(norm):
                continue
            entry_bytes = zf.read(info.filename)
            files_hashes[norm] = _compute_sha256_bytes(
                entry_bytes,
                normalize_eol=_is_text_rel_path(norm),
            )
    return {
        "asset_name": asset.get("name") or "FireVsFire-NativeHost.zip",
        "asset_key": _asset_cache_key(asset),
        "asset_digest": asset.get("digest") or "",
        "asset_size": int(asset.get("size") or len(raw_bytes)),
        "asset_updated_at": asset.get("updated_at") or "",
        "tag_name": release.get("tag_name") or "",
        "files": files_hashes,
    }


def _get_release_zip_manifest(release: Dict[str, Any], timeout: float = 8.0) -> Optional[Dict[str, Any]]:
    asset = _find_native_host_zip_asset(release)
    if not asset:
        return None
    target_key = _asset_cache_key(asset)
    disk_cache = _read_json_file_safe(_release_cache_path())
    cached_manifest = disk_cache.get("zip_manifest")
    if (
        isinstance(cached_manifest, dict)
        and cached_manifest.get("asset_key") == target_key
        and isinstance(cached_manifest.get("files"), dict)
        and cached_manifest.get("files")
    ):
        return cached_manifest

    dl_url = str(asset.get("browser_download_url") or "")
    if not dl_url or not _is_allowed_official_url(dl_url):
        return None

    try:
        req = Request(
            dl_url,
            headers={"User-Agent": f"FireVsFire-NativeHost/{HOST_VERSION}", "Cache-Control": "no-cache"},
        )
        raw_bytes = _urlopen_with_ssl_fallback(req, timeout=timeout)
        expected_digest = asset.get("digest")
        if expected_digest:
            actual_digest = hashlib.sha256(raw_bytes).hexdigest().lower()
            if actual_digest != expected_digest:
                raise RuntimeError(f"Release zip SHA-256 mismatch ({actual_digest[:12]} != {expected_digest[:12]})")
        manifest = _manifest_from_zip_bytes(raw_bytes, asset, release)
        disk_cache["zip_manifest"] = manifest
        _write_json_file_safe(_release_cache_path(), disk_cache)
        log(f"[ReleaseCheck] Indexed {len(manifest['files'])} files from release archive {asset.get('name')}")
        return manifest
    except Exception as exc:
        log(f"[ReleaseCheck] Failed fetching release zip manifest: {exc}")
        return None


def _parse_model_family_and_rank(model: Dict[str, Any]) -> Tuple[Optional[str], int]:
    if not isinstance(model, dict):
        return None, -1
    raw_name = str(model.get("name") or model.get("id") or "")
    m = re.search(
        r"(heimdall|mimir|mímir|huginn|bragi)[\s_v-]*0*(\d+)(?:\.(\d+))?(?:[\s_-]*([a-z])(?:\b|$))?",
        raw_name,
        re.IGNORECASE,
    )
    if not m:
        return None, -1
    family = m.group(1).lower()
    if family == "mímir":
        family = "mimir"
    major = int(m.group(2))
    minor = int(m.group(3)) if m.group(3) else 0
    suffix = (ord(m.group(4).lower()) - 96) if m.group(4) else 0
    return family, major * 10000 + minor * 100 + suffix


def _is_allowed_official_url(url: str) -> bool:
    if not isinstance(url, str):
        return False
    return any(url.startswith(prefix) for prefix in ALLOWED_GITHUB_PREFIXES)


def _resolve_safe_repo_path(relative_path: str) -> Optional[Path]:
    if not relative_path or ".." in relative_path:
        return None
    repo_root = Path(__file__).resolve().parent.parent
    target = (repo_root / relative_path).resolve()
    try:
        target.relative_to(repo_root)
    except ValueError:
        return None
    return target


_catalog_remote_cache: Optional[Dict[str, Any]] = None
_catalog_remote_cache_time: float = 0.0


def _load_local_catalog_raw() -> Optional[Dict[str, Any]]:
    local_catalog_path = Path(__file__).resolve().parent / "official_models.json"
    if not local_catalog_path.exists():
        return None
    try:
        with open(local_catalog_path, "r", encoding="utf-8") as fh:
            local_data = json.load(fh)
            if isinstance(local_data, dict) and isinstance(local_data.get("models"), list):
                return copy.deepcopy(local_data)
    except Exception as exc:
        log(f"[Catalog] Failed to load local official_models.json: {exc}")
    return None


def _fetch_remote_catalog(force: bool = False, timeout: float = 2.5) -> Tuple[Optional[Dict[str, Any]], bool]:
    global _catalog_remote_cache, _catalog_remote_cache_time
    now = time.time()
    if _catalog_remote_cache is not None:
        age = now - _catalog_remote_cache_time
        if (not force and age < _CATALOG_REMOTE_CACHE_TTL) or (force and age < _CATALOG_FORCE_MIN_INTERVAL):
            return copy.deepcopy(_catalog_remote_cache), True

    try:
        req = Request(
            OFFICIAL_CATALOG_URL,
            headers={"User-Agent": f"FireVsFire-NativeHost/{HOST_VERSION}", "Cache-Control": "no-cache"},
        )
        raw = _urlopen_with_ssl_fallback(req, timeout=timeout).decode("utf-8")
        candidate = json.loads(raw)
        if isinstance(candidate, dict) and isinstance(candidate.get("models"), list):
            _catalog_remote_cache = candidate
            _catalog_remote_cache_time = now
            log("[Catalog] Loaded latest official_models.json from GitHub")
            return copy.deepcopy(candidate), True
    except Exception as exc:
        log(f"[Catalog] Remote GitHub fetch fell back to cache/local: {exc}")

    if _catalog_remote_cache is not None:
        return copy.deepcopy(_catalog_remote_cache), False
    return None, False


def _installed_versions_path() -> Path:
    return Path(__file__).resolve().parent / ".installed_versions.json"


def _read_installed_versions() -> Dict[str, str]:
    path = _installed_versions_path()
    if not path.exists():
        return {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
            if isinstance(data, dict):
                return {str(k): str(v) for k, v in data.items() if k and v}
    except Exception as exc:
        log(f"[Catalog] Failed to read .installed_versions.json: {exc}")
    return {}


def _write_installed_versions(versions: Dict[str, str]) -> None:
    path = _installed_versions_path()
    tmp_path = path.with_suffix(".json.tmp")
    try:
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump(versions, fh, indent=2)
        os.replace(tmp_path, path)
    except Exception as exc:
        log(f"[Catalog] Failed to write .installed_versions.json: {exc}")
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except Exception:
            pass


def _record_installed_model_version(model_id: str, version: str) -> None:
    if not model_id or not version:
        return
    versions = _read_installed_versions()
    versions[model_id] = version
    _write_installed_versions(versions)


def _remove_installed_model_version(model_id: str) -> None:
    if not model_id:
        return
    versions = _read_installed_versions()
    if model_id in versions:
        versions.pop(model_id, None)
        _write_installed_versions(versions)


# ============================================================================
# Persistent Machine-Local Classifier Timing Store & Benchmarking
# ============================================================================

_TIMINGS_LOCK = threading.Lock()
_TIMINGS_CACHE: Optional[Dict[str, Dict[str, Any]]] = None
_TIMINGS_LAST_FLUSH_TS = 0.0
_TIMINGS_DIRTY = False
_TIMINGS_WINDOW_SIZE = 20
_TIMINGS_EMA_ALPHA = 0.25


def _classifier_timings_path() -> Path:
    return Path(__file__).resolve().parent / ".classifier_timings.json"


def _load_classifier_timings_unlocked() -> Dict[str, Dict[str, Any]]:
    global _TIMINGS_CACHE
    if _TIMINGS_CACHE is not None:
        return _TIMINGS_CACHE
    path = _classifier_timings_path()
    loaded: Dict[str, Dict[str, Any]] = {}
    if path.exists():
        try:
            with open(path, "r", encoding="utf-8") as fh:
                raw = json.load(fh)
            if isinstance(raw, dict):
                for cid, entry in raw.items():
                    if not isinstance(cid, str) or not isinstance(entry, dict):
                        continue
                    avg_ms = entry.get("avgMs")
                    if not isinstance(avg_ms, (int, float)) or not math.isfinite(avg_ms) or avg_ms <= 0:
                        continue
                    recent = [
                        float(x) for x in (entry.get("recentMs") or [])
                        if isinstance(x, (int, float)) and math.isfinite(x) and 0 < x <= 120000.0
                    ][-_TIMINGS_WINDOW_SIZE:]
                    loaded[cid] = {
                        "avgMs": round(float(avg_ms), 3),
                        "lastMs": round(float(entry.get("lastMs") or avg_ms), 3),
                        "count": int(entry.get("count") or len(recent) or 1),
                        "recentMs": recent,
                        "updatedAt": int(entry.get("updatedAt") or 0),
                        "source": str(entry.get("source") or "live"),
                        "modality": str(entry.get("modality") or ""),
                    }
        except Exception as exc:
            log(f"[Timings] Failed to read .classifier_timings.json: {exc}")
    _TIMINGS_CACHE = loaded
    return _TIMINGS_CACHE


def _flush_classifier_timings_unlocked(force: bool = False) -> None:
    global _TIMINGS_LAST_FLUSH_TS, _TIMINGS_DIRTY
    if _TIMINGS_CACHE is None or (not _TIMINGS_DIRTY and not force):
        return
    now = time.time()
    if not force and (now - _TIMINGS_LAST_FLUSH_TS) < 4.0:
        return
    path = _classifier_timings_path()
    tmp_path = path.with_suffix(".json.tmp")
    try:
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump(_TIMINGS_CACHE, fh, indent=2)
        os.replace(tmp_path, path)
        _TIMINGS_LAST_FLUSH_TS = now
        _TIMINGS_DIRTY = False
    except Exception as exc:
        log(f"[Timings] Failed to write .classifier_timings.json: {exc}")
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except Exception:
            pass


def get_classifier_timings_snapshot() -> Dict[str, Dict[str, Any]]:
    with _TIMINGS_LOCK:
        cache = _load_classifier_timings_unlocked()
        if _TIMINGS_DIRTY:
            _flush_classifier_timings_unlocked(force=True)
        out: Dict[str, Dict[str, Any]] = {}
        for cid, entry in cache.items():
            out[cid] = {
                "avgMs": entry["avgMs"],
                "lastMs": entry["lastMs"],
                "count": entry["count"],
                "updatedAt": entry["updatedAt"],
                "source": entry.get("source", "live"),
                "modality": entry.get("modality", ""),
            }
        return out


def record_classifier_timing(
    classifier_id: str,
    duration_ms: float,
    modality: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    global _TIMINGS_DIRTY
    if not classifier_id or not isinstance(duration_ms, (int, float)):
        return None
    if not math.isfinite(duration_ms) or duration_ms <= 0.0 or duration_ms > 120000.0:
        return None

    with _TIMINGS_LOCK:
        cache = _load_classifier_timings_unlocked()
        prev = cache.get(classifier_id)
        if prev is None:
            recent = [round(float(duration_ms), 3)]
            entry = {
                "avgMs": round(float(duration_ms), 3),
                "lastMs": round(float(duration_ms), 3),
                "count": 1,
                "recentMs": recent,
                "updatedAt": int(time.time() * 1000),
                "source": "live",
                "modality": str(modality or ""),
            }
        else:
            recent = list(prev.get("recentMs") or [])
            if len(recent) >= 3:
                med = statistics.median(recent)
                if duration_ms > max(500.0, med * 4.5):
                    last_two_high = len(recent) >= 2 and recent[-1] > med * 2.5 and recent[-2] > med * 2.5
                    if not last_two_high:
                        return {
                            "avgMs": prev["avgMs"],
                            "lastMs": prev["lastMs"],
                            "count": prev["count"],
                            "updatedAt": prev["updatedAt"],
                            "source": prev.get("source", "live"),
                            "modality": prev.get("modality", ""),
                        }
            recent.append(round(float(duration_ms), 3))
            if len(recent) > _TIMINGS_WINDOW_SIZE:
                recent = recent[-_TIMINGS_WINDOW_SIZE:]
            prev_avg = float(prev["avgMs"])
            ema = (1.0 - _TIMINGS_EMA_ALPHA) * prev_avg + _TIMINGS_EMA_ALPHA * float(duration_ms)
            entry = {
                "avgMs": round(ema, 3),
                "lastMs": round(float(duration_ms), 3),
                "count": int(prev.get("count", 0)) + 1,
                "recentMs": recent,
                "updatedAt": int(time.time() * 1000),
                "source": "live",
                "modality": str(modality or prev.get("modality") or ""),
            }
        cache[classifier_id] = entry
        _TIMINGS_DIRTY = True
        _flush_classifier_timings_unlocked(force=False)
        return {
            "avgMs": entry["avgMs"],
            "lastMs": entry["lastMs"],
            "count": entry["count"],
            "updatedAt": entry["updatedAt"],
            "source": entry["source"],
            "modality": entry["modality"],
        }


def record_classifier_benchmark(
    classifier_id: str,
    samples_ms: List[float],
    modality: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    global _TIMINGS_DIRTY
    clean = [round(float(x), 3) for x in samples_ms if isinstance(x, (int, float)) and math.isfinite(x) and 0 < x <= 120000.0]
    if not classifier_id or not clean:
        return None
    if len(clean) >= 4:
        ordered = sorted(clean)
        trimmed = ordered[:-1]
    else:
        trimmed = clean
    avg_ms = round(sum(trimmed) / len(trimmed), 3)
    entry = {
        "avgMs": avg_ms,
        "lastMs": clean[-1],
        "count": len(clean),
        "recentMs": clean[-_TIMINGS_WINDOW_SIZE:],
        "updatedAt": int(time.time() * 1000),
        "source": "benchmark",
        "modality": str(modality or ""),
    }
    with _TIMINGS_LOCK:
        cache = _load_classifier_timings_unlocked()
        cache[classifier_id] = entry
        _TIMINGS_DIRTY = True
        _flush_classifier_timings_unlocked(force=True)
    return {
        "avgMs": entry["avgMs"],
        "lastMs": entry["lastMs"],
        "count": entry["count"],
        "updatedAt": entry["updatedAt"],
        "source": entry["source"],
        "modality": entry["modality"],
    }


def clear_classifier_timing(classifier_id: str) -> None:
    global _TIMINGS_DIRTY
    if not classifier_id:
        return
    with _TIMINGS_LOCK:
        cache = _load_classifier_timings_unlocked()
        if classifier_id in cache:
            del cache[classifier_id]
            _TIMINGS_DIRTY = True
            _flush_classifier_timings_unlocked(force=True)


def flush_classifier_timings() -> None:
    with _TIMINGS_LOCK:
        _flush_classifier_timings_unlocked(force=True)


import atexit
atexit.register(flush_classifier_timings)


def benchmark_classifier(
    model_id: str,
    modality: Optional[str] = None,
    request_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Benchmark an installed classifier using only BaseClassifier's public interface."""
    if not model_id or not isinstance(model_id, str):
        resp: Dict[str, Any] = {"ok": False, "error": "Invalid modelId"}
        if request_id:
            resp["requestId"] = request_id
        return resp

    registry = get_registry()
    registry.discover_classifiers(force=False)

    details = registry.list_available_details(force_rescan=False)
    target_cid = model_id
    if not any(d.get("id") == target_cid and d.get("weights_ready") for d in details):
        norm_target = model_id.replace("_", "").lower()
        for detail in details:
            cid = detail.get("id", "")
            if cid.replace("_", "").lower() == norm_target and detail.get("weights_ready"):
                target_cid = cid
                break

    classifier = memory_manager.acquire_classifier(target_cid, lazy_load=False)
    if classifier is None:
        resp = {"ok": False, "modelId": model_id, "error": f"Classifier '{model_id}' is not installed or could not be loaded."}
        if request_id:
            resp["requestId"] = request_id
        return resp

    try:
        supported = set(classifier.get_supported_modalities() or [])
    except Exception:
        supported = set()

    target_mod = modality if (modality and modality in supported) else (
        "image" if "image" in supported else ("text" if "text" in supported else None)
    )
    if target_mod not in ("image", "text"):
        resp = {
            "ok": False,
            "modelId": model_id,
            "error": f"Benchmarking is not supported for modalities: {sorted(supported)}",
        }
        if request_id:
            resp["requestId"] = request_id
        return resp

    if target_mod == "image":
        from PIL import Image as PILImage
        sample_input: Any = PILImage.new("RGB", (512, 512), color=(112, 128, 144))
        max_iters = 5
    else:
        sample_input = (
            "This is a sample paragraph used to benchmark local AI text detection throughput accurately across "
            "hardware configurations. It contains natural sentence structure, punctuation, and varied vocabulary "
            "so tokenizer and transformer layers execute realistically."
        )
        max_iters = 10

    try:
        classifier.process_item(sample_input, target_mod)
    except Exception as exc:
        resp = {"ok": False, "modelId": model_id, "error": f"Warmup failed: {exc}"}
        if request_id:
            resp["requestId"] = request_id
        return resp

    samples_ms: List[float] = []
    bench_start = time.perf_counter()
    for idx in range(max_iters):
        t0 = time.perf_counter()
        try:
            score = classifier.process_item(sample_input, target_mod)
        except Exception as exc:
            resp = {"ok": False, "modelId": model_id, "error": f"Benchmark inference failed: {exc}"}
            if request_id:
                resp["requestId"] = request_id
            return resp
        elapsed_ms = max(0.001, (time.perf_counter() - t0) * 1000.0)
        if score >= 0.0:
            samples_ms.append(elapsed_ms)
        if idx >= 1 and (time.perf_counter() - bench_start) > 6.0:
            break

    if not samples_ms:
        resp = {"ok": False, "modelId": model_id, "error": "Benchmark produced no valid classification scores."}
        if request_id:
            resp["requestId"] = request_id
        return resp

    entry = record_classifier_benchmark(target_cid, samples_ms, modality=target_mod)
    if target_cid != model_id:
        record_classifier_benchmark(model_id, samples_ms, modality=target_mod)

    log(f"[Benchmark] '{model_id}' ({target_mod}): avgMs={entry['avgMs']} over {len(samples_ms)} run(s)")
    resp = {
        "ok": True,
        "modelId": model_id,
        "classifierId": target_cid,
        "modality": target_mod,
        "timing": entry,
        "classifierTimings": get_classifier_timings_snapshot(),
    }
    if request_id:
        resp["requestId"] = request_id
    return resp


def _merge_remote_into_catalog(
    local_catalog: Optional[Dict[str, Any]],
    remote_catalog: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    if local_catalog is None and remote_catalog is None:
        return {"catalog_version": 2, "repository": "LuckyCowMoo/Fire-vs-Fire", "models": []}
    if remote_catalog is not None and isinstance(remote_catalog.get("models"), list) and len(remote_catalog["models"]) > 0:
        return copy.deepcopy(remote_catalog)
    if local_catalog is not None:
        return copy.deepcopy(local_catalog)
    return copy.deepcopy(remote_catalog)  # type: ignore[arg-type]


def _load_official_catalog(force_remote: bool = False) -> Dict[str, Any]:
    catalog = _load_local_catalog_raw()
    remote_catalog, _ = _fetch_remote_catalog(force=force_remote, timeout=2.5)

    merged = _merge_remote_into_catalog(catalog, remote_catalog)
    return _sync_catalog_with_local_folder(merged)


def _evaluate_model_disk_status(model: Dict[str, Any]) -> Tuple[bool, Optional[str]]:
    """Return (is_installed, formatted_disk_size) for a catalog model entry."""
    files = model.get("files") or []
    if model.get("status") != "available" or not files:
        return False, None

    has_weight_entry = any(
        Path(f_entry.get("relative_path", "")).suffix.lower() in WEIGHT_EXTENSIONS
        for f_entry in files
    )
    if not has_weight_entry:
        return False, None

    has_fallback_weight = False
    for f_entry in files:
        if f_entry.get("fallback_weight"):
            rel_path = f_entry.get("relative_path", "")
            safe_path = _resolve_safe_repo_path(rel_path)
            if safe_path is not None and safe_path.exists() and safe_path.stat().st_size > 0:
                has_fallback_weight = True
                break

    has_arm64_npu_weight = False
    if BaseClassifier.is_native_windows_arm64():
        for f_entry in files:
            if f_entry.get("arm64_npu"):
                rel_path = f_entry.get("relative_path", "")
                safe_path = _resolve_safe_repo_path(rel_path)
                if safe_path is not None and safe_path.exists() and safe_path.stat().st_size > 0:
                    has_arm64_npu_weight = True
                    break

    for f_entry in files:
        if not f_entry.get("required", True):
            continue
        rel_path = f_entry.get("relative_path", "")
        is_weight = Path(rel_path).suffix.lower() in WEIGHT_EXTENSIONS
        safe_path = _resolve_safe_repo_path(rel_path)
        exists = safe_path is not None and safe_path.exists() and safe_path.stat().st_size > 0
        if not exists:
            if is_weight and (has_fallback_weight or has_arm64_npu_weight) and str(f_entry.get("type") or "").startswith("weights_onnx"):
                continue
            return False, None

    total_weight_bytes = 0
    for f_entry in files:
        rel_path = f_entry.get("relative_path", "")
        if not rel_path or Path(rel_path).suffix.lower() not in WEIGHT_EXTENSIONS:
            continue
        safe_path = _resolve_safe_repo_path(rel_path)
        if safe_path is not None and safe_path.is_file() and safe_path.stat().st_size > 0:
            total_weight_bytes += safe_path.stat().st_size

    disk_size = f"{round(total_weight_bytes / (1024 * 1024))} MB" if total_weight_bytes > 0 else None
    return True, disk_size


def _sync_catalog_with_local_folder(catalog: Dict[str, Any]) -> Dict[str, Any]:
    registry = get_registry()
    details = registry.list_available_details(force_rescan=True)
    models = catalog.setdefault("models", [])
    models_by_id = {m.get("id"): m for m in models if isinstance(m, dict) and m.get("id")}
    repo_root = Path(__file__).resolve().parent.parent

    for detail in details:
        cid = detail["id"]
        weights_ready = bool(detail.get("weights_ready", False))

        matched_id = cid if cid in models_by_id else None
        if not matched_id:
            for mid in models_by_id:
                if mid == cid or mid.replace("_", "") == cid.replace("_", ""):
                    matched_id = mid
                    break
                if cid in ("fvf_mimir", "mimir") and "mimir" in mid:
                    matched_id = mid
                    break

        if matched_id:
            m = models_by_id[matched_id]
            m["installed"] = weights_ready
            if detail.get("is_bellows"):
                m["is_bellows"] = True
            if detail.get("suggested_threshold") is not None:
                m["suggested_threshold"] = detail["suggested_threshold"]
                m["default_threshold"] = detail["suggested_threshold"]
        elif weights_ready and detail.get("weight_path"):
            modality = (detail.get("modalities") or ["image"])[0]
            label = detail.get("label", "AI generated")
            is_ai = label.lower() not in ("spider", "object", "custom")
            name = detail.get("name") or cid
            is_recommended = ("04" in cid) or ("heimdall" in cid.lower() and "04" in cid)

            files_list = []
            if detail.get("py_file"):
                files_list.append({
                    "type": "classifier_py",
                    "relative_path": detail["py_file"],
                    "required": True,
                })
            try:
                rel_w = str(Path(detail["weight_path"]).resolve().relative_to(repo_root)).replace('\\', '/')
            except Exception:
                rel_w = str(detail["weight_path"]).replace('\\', '/')
            files_list.append({
                "type": "weights_pt" if rel_w.endswith(".pt") else "weights_onnx",
                "relative_path": rel_w,
                "required": True,
            })

            new_model = {
                "id": cid,
                "name": name,
                "version": detail.get("version", "1.0.0-local"),
                "modality": modality,
                "status": "available",
                "recommended": is_recommended,
                "is_ai_detector": is_ai,
                "category_name": name,
                "label": label,
                "default_threshold": detail["suggested_threshold"] if detail.get("suggested_threshold") is not None else 0.75,
                "suggested_threshold": detail.get("suggested_threshold"),
                "is_bellows": bool(detail.get("is_bellows", False)),
                "default_color": "#FF1744" if "04" in cid else ("#FF2E00" if "03" in cid else "#FF5722"),
                "size_mb": detail.get("size_mb", 0.0),
                "download_size": detail.get("download_size", "Local"),
                "ram_size": "1.5 GB VRAM / RAM",
                "architecture": name,
                "tagline": detail.get("doc", "").split("\n")[0] if detail.get("doc") else "Local folder auto-discovered classifier",
                "description": detail.get("doc") or f"Locally discovered classifier: {name}. Automatically loaded from native/classifiers/.",
                "files": files_list,
                "installed": True,
            }

            if is_recommended:
                models.insert(0, new_model)
            else:
                models.append(new_model)
            models_by_id[cid] = new_model

    installed_ids = []
    for m in models:
        all_present, disk_size = _evaluate_model_disk_status(m)
        m["installed"] = all_present
        if all_present:
            if disk_size:
                m["disk_size"] = disk_size
            installed_ids.append(m.get("id"))
        else:
            m.pop("disk_size", None)

    catalog["installed_models"] = sorted(list(set(installed_ids)))
    return catalog


def _resolve_release_asset_for_file(f_entry: Dict[str, Any], release: Optional[Dict[str, Any]]) -> Tuple[Optional[Dict[str, Any]], str]:
    """Return matching GitHub release asset metadata and asset filename for a catalog file entry."""
    rel_path = str(f_entry.get("relative_path") or "")
    primary_url = str(f_entry.get("url") or "")
    parsed_name = Path(urllib.parse.urlparse(primary_url).path).name if primary_url else ""
    asset_name = parsed_name or Path(rel_path).name
    assets = (release or {}).get("assets_by_name") or {}
    return assets.get(asset_name), asset_name


def get_official_catalog_response(request_id: Optional[str] = None, force_remote: bool = False) -> Dict[str, Any]:
    catalog = _load_official_catalog(force_remote=force_remote)
    try:
        status = _compute_update_status(force_remote=False, timeout=2.5)
        release_outdated_ids = {
            item.get("installedId")
            for item in (status.get("classifiers") or {}).get("outdated") or []
            if item.get("reason") == "release_updated" and item.get("installedId")
        }
        for m in catalog.get("models") or []:
            if isinstance(m, dict) and m.get("installed") and m.get("id") in release_outdated_ids:
                m["update_available"] = True
                m["update_reason"] = "release_updated"
    except Exception as exc:
        log(f"[Catalog] Skipped annotating classifier updates in getOfficialCatalog: {exc}")

    registry = get_registry()
    classifiers = [c for c in registry.list_available_details(force_rescan=False) if c.get("weights_ready")]
    resp = {
        "ok": True,
        "type": "officialCatalog",
        "catalog": catalog,
        "installedModels": catalog.get("installed_models", []),
        "classifiers": classifiers,
        "classifierTimings": get_classifier_timings_snapshot(),
        "timestamp": int(time.time() * 1000),
    }
    if request_id:
        resp["requestId"] = request_id
    return resp


_cuda_torch_cached: Optional[bool] = None


def _has_cuda_torch() -> bool:
    """Return True if this host's Python environment can execute PyTorch on an NVIDIA CUDA GPU."""
    global _cuda_torch_cached
    if _cuda_torch_cached is not None:
        return _cuda_torch_cached
    try:
        import torch

        _cuda_torch_cached = bool(torch.cuda.is_available())
    except Exception:
        _cuda_torch_cached = False
    return _cuda_torch_cached


def download_official_model(model_id: str, request_id: Optional[str] = None, force_download: bool = False) -> Dict[str, Any]:
    if not model_id or not isinstance(model_id, str):
        resp = {"ok": False, "error": "Invalid modelId"}
        if request_id:
            resp["requestId"] = request_id
        return resp

    catalog = _load_official_catalog()
    target_model = next((m for m in catalog.get("models", []) if m.get("id") == model_id), None)
    if target_model is None:
        resp = {"ok": False, "error": f"Model '{model_id}' is not in the official Fire vs Fire catalog."}
        if request_id:
            resp["requestId"] = request_id
        return resp

    if target_model.get("status") != "available":
        resp = {"ok": False, "error": f"Model '{model_id}' is not yet released ({target_model.get('status')})."}
        if request_id:
            resp["requestId"] = request_id
        return resp

    files = target_model.get("files") or []
    if not files:
        resp = {"ok": False, "error": f"Model '{model_id}' has no downloadable files configured."}
        if request_id:
            resp["requestId"] = request_id
        return resp

    is_arm64_npu_host = BaseClassifier.is_native_windows_arm64()
    arm64_npu_entries = [fe for fe in files if fe.get("arm64_npu")] if is_arm64_npu_host else []
    has_arm64_npu_entry = bool(arm64_npu_entries)

    # The total download size is already known and displayed on the model tile
    prefer_cuda_pt = (not is_arm64_npu_host) and _has_cuda_torch() and any(
        str(fe.get("type") or "") == "weights_pt" for fe in files
    )
    if prefer_cuda_pt:
        # On NVIDIA CUDA GPUs, prefer native FP16 PyTorch weights ahead of CPU/NPU ONNX weights
        files = (
            [fe for fe in files if str(fe.get("type") or "") == "weights_pt"]
            + [fe for fe in files if str(fe.get("type") or "") != "weights_pt"]
        )
    elif has_arm64_npu_entry:
        files = arm64_npu_entries + [fe for fe in files if not fe.get("arm64_npu")]
    catalog_mb = float(target_model.get("size_mb") or 0.0)
    known_total_bytes = int(catalog_mb * 1024 * 1024) if catalog_mb > 0 else 0

    browser_headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        "Accept": "*/*",
        "Accept-Encoding": "identity",
    }

    ssl_contexts = _get_ssl_contexts()
    total_files = len(files)
    downloaded_files = []

    cumulative_bytes = 0
    effective_total_bytes = known_total_bytes

    def _emit_progress(
        done_bytes: int,
        total_bytes: int,
        pct_override: Optional[int] = None,
        status_override: Optional[str] = None,
        phase: Optional[str] = None,
    ) -> None:
        tot = max(done_bytes, total_bytes)
        if pct_override is not None:
            pct = pct_override
        elif tot > 0:
            pct = int((done_bytes / tot) * 100)
        else:
            pct = 0
        pct = max(0, min(100, pct))
        mb_done = done_bytes / (1024 * 1024)
        mb_tot = tot / (1024 * 1024)
        payload: Dict[str, Any] = {
            "version": 2,
            "type": "downloadProgress",
            "requestId": request_id,
            "modelId": model_id,
            "bytesDownloaded": done_bytes,
            "totalBytes": tot,
            "percent": pct,
            "status": status_override or f"{mb_done:.1f} / {mb_tot:.1f} MB",
        }
        if phase:
            payload["phase"] = phase
        try:
            send_message(payload)
        except Exception:
            pass

    latest_release, _ = _fetch_latest_github_release(force=False, timeout=3.0)

    # Immediately emit 0% with known total size on tile
    _emit_progress(0, effective_total_bytes, pct_override=0)
    primary_weight_ok = False

    def _is_skipped_weight_entry(fe: Dict[str, Any]) -> bool:
        ft = str(fe.get("type") or "")
        if not is_arm64_npu_host and fe.get("arm64_npu"):
            return True
        if has_arm64_npu_entry:
            if fe.get("fallback_weight"):
                return True
            if not fe.get("arm64_npu") and ft.startswith("weights_onnx") and primary_weight_ok:
                return True
            return False
        if prefer_cuda_pt:
            return ft.startswith("weights_onnx") and primary_weight_ok
        return bool(fe.get("fallback_weight")) and primary_weight_ok

    for file_idx, f_entry in enumerate(files):
        rel_path = f_entry.get("relative_path", "")
        ftype = str(f_entry.get("type") or "")
        if _is_skipped_weight_entry(f_entry):
            continue
        is_selected_weight = (
            bool(f_entry.get("arm64_npu"))
            if has_arm64_npu_entry
            else ((ftype == "weights_pt") if prefer_cuda_pt else ftype.startswith("weights_onnx"))
        )
        primary_url = f_entry.get("url", "")
        fallback_url = f_entry.get("fallback_url", "")
        release_asset, _ = _resolve_release_asset_for_file(f_entry, latest_release)
        expected_sha256 = (release_asset or {}).get("digest")

        if release_asset and release_asset.get("browser_download_url"):
            rel_dl_url = str(release_asset["browser_download_url"])
            if _is_allowed_official_url(rel_dl_url):
                if primary_url and primary_url != rel_dl_url and not fallback_url:
                    fallback_url = primary_url
                primary_url = rel_dl_url

        dest_path = _resolve_safe_repo_path(rel_path)
        if dest_path is None:
            resp = {"ok": False, "error": f"Unsafe target path rejected: {rel_path}"}
            if request_id:
                resp["requestId"] = request_id
            return resp

        if not _is_allowed_official_url(primary_url):
            resp = {"ok": False, "error": f"Untrusted download URL rejected: {primary_url}"}
            if request_id:
                resp["requestId"] = request_id
            return resp

        dest_path.parent.mkdir(parents=True, exist_ok=True)

        local_matches_release = True
        if dest_path.exists() and dest_path.stat().st_size > 0 and expected_sha256:
            local_digest = _get_local_file_sha256(dest_path, normalize_eol=False)
            local_matches_release = (local_digest == expected_sha256)

        if not force_download and dest_path.exists() and dest_path.stat().st_size > 0 and local_matches_release:
            file_size = dest_path.stat().st_size
            cumulative_bytes += file_size
            if cumulative_bytes > effective_total_bytes:
                effective_total_bytes = cumulative_bytes
            if is_selected_weight:
                primary_weight_ok = True
            is_last = (file_idx == total_files - 1) or all(
                _is_skipped_weight_entry(ff) for ff in files[file_idx + 1:]
            )
            _emit_progress(cumulative_bytes, effective_total_bytes, pct_override=100 if is_last else None)
            downloaded_files.append(rel_path)
            continue

        urls_to_try = [primary_url]
        if fallback_url and _is_allowed_official_url(fallback_url) and fallback_url != primary_url:
            urls_to_try.append(fallback_url)

        last_err = None
        success = False
        tmp_path = dest_path.with_suffix(dest_path.suffix + ".part")

        for candidate_url in urls_to_try:
            if success:
                break
            for ctx_idx, ctx in enumerate(ssl_contexts):
                file_bytes_so_far = 0
                try:
                    log(f"[Downloader] Fetching {model_id} file {rel_path} from {candidate_url} (ssl_attempt={ctx_idx+1})")
                    req = Request(candidate_url, headers=browser_headers)
                    with urlopen(req, context=ctx, timeout=300) as response:
                        last_emit = time.time()
                        with open(tmp_path, "wb") as out_f:
                            while True:
                                chunk = response.read(65536)
                                if not chunk:
                                    break
                                out_f.write(chunk)
                                chunk_len = len(chunk)
                                file_bytes_so_far += chunk_len
                                cumulative_bytes += chunk_len
                                if cumulative_bytes > effective_total_bytes:
                                    effective_total_bytes = cumulative_bytes
                                now = time.time()
                                if now - last_emit >= 0.15:
                                    last_emit = now
                                    raw_pct = int((cumulative_bytes / effective_total_bytes) * 100) if effective_total_bytes > 0 else 0
                                    _emit_progress(cumulative_bytes, effective_total_bytes, pct_override=min(99, max(0, raw_pct)))

                    if tmp_path.exists() and tmp_path.stat().st_size > 0:
                        os.replace(tmp_path, dest_path)
                        success = True
                        downloaded_files.append(rel_path)
                        if is_selected_weight:
                            primary_weight_ok = True
                        actual_size = dest_path.stat().st_size
                        drift = actual_size - file_bytes_so_far
                        if drift != 0:
                            cumulative_bytes += drift
                            if cumulative_bytes > effective_total_bytes:
                                effective_total_bytes = cumulative_bytes
                        log(f"[Downloader] Successfully downloaded {dest_path.name} ({actual_size} bytes)")
                        is_last = (file_idx == total_files - 1) or (
                            primary_weight_ok and all(_is_skipped_weight_entry(ff) for ff in files[file_idx + 1:])
                        )
                        raw_pct = int((cumulative_bytes / effective_total_bytes) * 100) if effective_total_bytes > 0 else (100 if is_last else 0)
                        _emit_progress(cumulative_bytes, effective_total_bytes, pct_override=100 if is_last else min(99, raw_pct))
                        break
                except Exception as exc:
                    last_err = f"{type(exc).__name__}: {exc}"
                    log(f"[Downloader] Error downloading {candidate_url} with ssl context #{ctx_idx+1}: {last_err}")
                    cumulative_bytes -= file_bytes_so_far
                    try:
                        if tmp_path.exists():
                            tmp_path.unlink()
                    except Exception:
                        pass
                    if "SSL" not in last_err and "CERTIFICATE" not in last_err:
                        break

        if not success:
            if dest_path.exists() and dest_path.stat().st_size > 0:
                actual_size = dest_path.stat().st_size
                cumulative_bytes += actual_size
                if cumulative_bytes > effective_total_bytes:
                    effective_total_bytes = cumulative_bytes
                downloaded_files.append(rel_path)
                continue
            if not f_entry.get("required", True):
                log(f"[Downloader] Optional file {rel_path} skipped: {last_err}")
                continue
            resp = {
                "ok": False,
                "modelId": model_id,
                "error": f"Failed to download {dest_path.name}: {last_err}",
            }
            if request_id:
                resp["requestId"] = request_id
            return resp

    final_total = max(cumulative_bytes, effective_total_bytes)

    _record_installed_model_version(model_id, str(target_model.get("version") or ""))
    clear_classifier_timing(model_id)
    _invalidate_update_status_cache()

    registry = get_registry()
    registry.discover_classifiers(force=True)

    # On Native Windows ARM64, pre-compile the one-time QNN HTP context binary during install
    if is_arm64_npu_host and has_arm64_npu_entry and primary_weight_ok:
        try:
            npu_mb = 0.0
            for fe in arm64_npu_entries:
                sp = _resolve_safe_repo_path(str(fe.get("relative_path") or ""))
                if sp is not None and sp.is_file():
                    npu_mb += sp.stat().st_size / (1024 * 1024)
            if npu_mb <= 0.0:
                npu_mb = catalog_mb or 101.3
            core_scale = max(0.85, min(1.8, 12.0 / max(1, os.cpu_count() or 12)))
            est_secs = max(15.0, round(npu_mb * 1.60 * core_scale))

            def _fmt_mmss(sec: float) -> str:
                total_s = max(0, int(round(sec)))
                return f"{total_s // 60}:{total_s % 60:02d}"

            est_str = _fmt_mmss(est_secs)
            _emit_progress(
                final_total,
                final_total,
                pct_override=0,
                status_override=f"Optimizing for Hexagon NPU (0:00 / ~{est_str})",
                phase="optimizing",
            )

            memory_manager.unload_classifier(model_id)
            registry.unload_classifier(model_id)
            clf = registry.get_classifier(model_id, lazy_load=False)
            if clf is not None:
                compile_done = threading.Event()
                compile_res: Dict[str, Any] = {"ok": False, "err": None}

                def _compile_worker() -> None:
                    try:
                        ok_warm, warm_err = clf.load_model()
                        compile_res["ok"] = ok_warm
                        compile_res["err"] = warm_err
                    except Exception as exc:
                        compile_res["err"] = str(exc)
                    finally:
                        try:
                            clf.unload_model()
                        except Exception:
                            pass
                        compile_done.set()

                t_compile = threading.Thread(target=_compile_worker, daemon=True)
                start_ts = time.monotonic()
                t_compile.start()
                while not compile_done.wait(timeout=1.0):
                    elapsed = time.monotonic() - start_ts
                    if elapsed <= est_secs:
                        pct_opt = min(90, max(1, int((elapsed / est_secs) * 90.0)))
                    else:
                        over_frac = 1.0 - math.exp(-(elapsed - est_secs) / max(30.0, est_secs * 0.45))
                        pct_opt = min(98, 90 + int(over_frac * 8.0))
                    _emit_progress(
                        final_total,
                        final_total,
                        pct_override=pct_opt,
                        status_override=f"Optimizing for Hexagon NPU ({_fmt_mmss(elapsed)} / ~{est_str})",
                        phase="optimizing",
                    )
                log(
                    f"[Downloader] ARM64 QNN precompile for '{model_id}': "
                    f"ok={compile_res['ok']}, err={compile_res['err']} ({time.monotonic() - start_ts:.1f}s)"
                )
        except Exception as qnn_exc:
            log(f"[Downloader] ARM64 QNN precompile skipped/fallback for '{model_id}': {qnn_exc}")

    _emit_progress(final_total, final_total, pct_override=100)
    available = registry.list_available_details()

    resp = {
        "ok": True,
        "type": "downloadComplete",
        "modelId": model_id,
        "files": downloaded_files,
        "classifiers": available,
        "timestamp": int(time.time() * 1000),
    }
    if request_id:
        resp["requestId"] = request_id
    return resp


def uninstall_official_model(model_id: str, request_id: Optional[str] = None) -> Dict[str, Any]:
    """Uninstall a downloaded model by unloading it from memory and removing its local weight files."""
    if not model_id or not isinstance(model_id, str):
        resp = {"ok": False, "error": "Invalid modelId"}
        if request_id:
            resp["requestId"] = request_id
        return resp

    log(f"[Uninstaller] Request to uninstall model '{model_id}'")
    catalog = _load_official_catalog()
    models = catalog.get("models", [])
    target_model = next((m for m in models if m.get("id") == model_id), None)
    if target_model is None:
        for m in models:
            mid = m.get("id")
            if mid and (mid == model_id or mid.replace("_", "") == model_id.replace("_", "")):
                target_model = m
                break

    canonical_id = target_model.get("id") if target_model else model_id

    # Step 1: Unload from memory_manager and registry BEFORE unlinking files so Windows file locks are released
    registry = get_registry()
    try:
        memory_manager.unload_classifier(model_id)
        if canonical_id and canonical_id != model_id:
            memory_manager.unload_classifier(canonical_id)
        registry.unload_classifier(model_id)
        if canonical_id and canonical_id != model_id:
            registry.unload_classifier(canonical_id)
        if target_model and target_model.get("category_name"):
            memory_manager.unload_classifier(target_model["category_name"])
            registry.unload_classifier(target_model["category_name"])
        content_cache.clear_classifier(model_id)
        if canonical_id and canonical_id != model_id:
            content_cache.clear_classifier(canonical_id)
        clear_classifier_timing(model_id)
        if canonical_id and canonical_id != model_id:
            clear_classifier_timing(canonical_id)
        gc.collect()
    except Exception as exc:
        log(f"[Uninstaller] Note on unloading classifier: {exc}")

    # Step 2: Collect all candidate weight files to remove (from catalog definition and local registry weight_path)
    repo_root = Path(__file__).resolve().parent.parent
    weight_exts = WEIGHT_EXTENSIONS + (".part",)
    candidate_paths: Dict[str, Path] = {}
    is_bellows_uninstall = bool((target_model and target_model.get("is_bellows")) or (canonical_id or "").startswith("bellows_") or (model_id or "").startswith("bellows_"))
    bellows_dirs_to_remove: List[Path] = []
    if is_bellows_uninstall:
        slug_id = canonical_id or model_id
        clf_dir = repo_root / "native" / "classifiers"
        for suffix in (".py", "_classifier.py", "_meta.json", "_int8.onnx", "_int8.onnx.data", "_best.onnx", "_best.pt"):
            cand = clf_dir / f"{slug_id}{suffix}"
            if cand.is_file():
                try:
                    rel_c = str(cand.resolve().relative_to(repo_root)).replace("\\", "/").lower()
                except Exception:
                    rel_c = str(cand).replace("\\", "/").lower()
                candidate_paths[rel_c] = cand
        tok_cand = clf_dir / f"{slug_id}_tokenizer"
        if tok_cand.is_dir():
            bellows_dirs_to_remove.append(tok_cand)

    if target_model and target_model.get("files"):
        for f_entry in target_model["files"]:
            rel_path = f_entry.get("relative_path", "")
            if not rel_path or Path(rel_path).suffix.lower() not in weight_exts:
                continue
            dest_path = _resolve_safe_repo_path(rel_path)
            if dest_path is not None:
                candidate_paths[rel_path.replace("\\", "/").lower()] = dest_path

    norm_target = model_id.replace("_", "")
    for detail in registry.list_available_details(force_rescan=False):
        cid = detail.get("id", "")
        if cid == model_id or cid == canonical_id or cid.replace("_", "") == norm_target:
            wpath = detail.get("weight_path")
            if wpath:
                wp = Path(wpath).resolve()
                if wp.suffix.lower() in weight_exts:
                    try:
                        rel_w = str(wp.relative_to(repo_root)).replace("\\", "/").lower()
                    except Exception:
                        rel_w = str(wp).replace("\\", "/").lower()
                    candidate_paths[rel_w] = wp

    # Preserve files shared with another currently installed model
    other_installed_files = set()
    for m in models:
        mid = m.get("id")
        if mid not in (model_id, canonical_id) and m.get("installed") is True:
            for f in m.get("files", []):
                rp = f.get("relative_path")
                if rp:
                    other_installed_files.add(rp.replace("\\", "/").lower())

    removed_files = []
    failed_files = []
    for norm_rp, dest_path in candidate_paths.items():
        if norm_rp in other_installed_files:
            log(f"[Uninstaller] Preserving {norm_rp} because it is shared with another installed model.")
            continue
        if not dest_path.exists():
            continue
        for attempt in range(2):
            try:
                dest_path.unlink()
                removed_files.append(norm_rp)
                log(f"[Uninstaller] Deleted weight file {dest_path}")
                if dest_path.suffix.lower() == ".onnx":
                    qcache_dir = dest_path.parent / ".qnn_cache"
                    if qcache_dir.is_dir():
                        for qf in qcache_dir.glob(f"{dest_path.stem}_*_qnn_ctx.onnx"):
                            qf.unlink(missing_ok=True)
                break
            except PermissionError as exc:
                if attempt == 0:
                    gc.collect()
                    time.sleep(0.15)
                else:
                    failed_files.append(f"{norm_rp}: {exc}")
                    log(f"[Uninstaller] PermissionError deleting {dest_path}: {exc}")
            except Exception as exc:
                failed_files.append(f"{norm_rp}: {exc}")
                log(f"[Uninstaller] Error deleting {dest_path}: {exc}")
                break

    for d_path in bellows_dirs_to_remove:
        try:
            shutil.rmtree(d_path, ignore_errors=True)
            removed_files.append(str(d_path.relative_to(repo_root)).replace("\\", "/"))
        except Exception as exc:
            log(f"[Uninstaller] Note removing Bellows tokenizer dir {d_path}: {exc}")

    # Step 3: Force rediscovery and sync catalog from actual disk state
    if canonical_id:
        _remove_installed_model_version(canonical_id)
    if model_id and model_id != canonical_id:
        _remove_installed_model_version(model_id)
    _invalidate_update_status_cache()

    registry.discover_classifiers(force=True)
    available = [c for c in registry.list_available_details(force_rescan=True) if c.get("weights_ready")]

    if is_bellows_uninstall:
        catalog["models"] = [
            m for m in catalog.get("models", [])
            if m.get("id") not in (model_id, canonical_id)
        ]

    updated_catalog = _sync_catalog_with_local_folder(catalog)
    installed_ids = updated_catalog.get("installed_models", [])

    resp = {
        "ok": len(failed_files) == 0,
        "type": "uninstallComplete",
        "modelId": model_id,
        "removedFiles": removed_files,
        "installedModels": installed_ids,
        "classifiers": available,
        "timestamp": int(time.time() * 1000),
    }
    if failed_files:
        resp["error"] = f"Failed to delete locked file(s): {'; '.join(failed_files)}"
    if request_id:
        resp["requestId"] = request_id
    log(f"[Uninstaller] Uninstall '{model_id}' finished (removed {len(removed_files)} file(s), failed {len(failed_files)})")
    return resp


def _is_local_file_newer_than_release(
    local_path: Optional[Path],
    release: Optional[Dict[str, Any]],
    zip_asset: Optional[Dict[str, Any]] = None,
) -> bool:
    """Return True if local_path exists and was modified more than 60s after the GitHub release asset."""
    if local_path is None or not local_path.is_file():
        return False
    asset = zip_asset if zip_asset is not None else (_find_native_host_zip_asset(release) if release else None)
    iso_str = (asset or {}).get("updated_at") or (release or {}).get("published_at") or ""
    if not iso_str:
        return False
    try:
        rel_ts = datetime.fromisoformat(str(iso_str).replace("Z", "+00:00")).timestamp()
        return local_path.stat().st_mtime > (rel_ts + 60.0)
    except Exception:
        return False


def _compare_host_with_release(
    release: Optional[Dict[str, Any]],
    zip_manifest: Optional[Dict[str, Any]],
) -> Tuple[bool, List[str]]:
    """Return (update_available, changed_rel_paths) by comparing local host files to GitHub release archive."""
    if not release or not zip_manifest:
        return False, []
    manifest_files = zip_manifest.get("files")
    if not isinstance(manifest_files, dict) or not manifest_files:
        return False, []

    zip_asset = _find_native_host_zip_asset(release)
    changed: List[str] = []
    for rel_path, remote_hash in manifest_files.items():
        if _is_machine_local_host_path(rel_path):
            continue
        local_path = _resolve_safe_repo_path(rel_path)
        if local_path is None:
            continue
        if _is_local_file_newer_than_release(local_path, release, zip_asset):
            continue
        local_hash = _get_local_file_sha256(local_path, normalize_eol=_is_text_rel_path(rel_path))
        if local_hash != remote_hash:
            changed.append(rel_path)
    return len(changed) > 0, sorted(changed)


def _compare_classifiers_with_release(
    synced_catalog: Dict[str, Any],
    release: Optional[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Detect outdated installed classifiers via release asset SHA-256 digests and newer family models."""
    models = [m for m in (synced_catalog.get("models") or []) if isinstance(m, dict) and m.get("id")]
    installed_ids = set(synced_catalog.get("installed_models") or [])
    assets_by_name = (release or {}).get("assets_by_name") or {}
    release_tag = str((release or {}).get("tag_name") or "")

    available_models = [m for m in models if m.get("status") == "available"]
    outdated: List[Dict[str, Any]] = []
    flagged_installed_ids: Set[str] = set()

    # Case A: Check every installed classifier's release asset files against current GitHub release hashes/sizes
    for m in available_models:
        mid = str(m.get("id"))
        if mid not in installed_ids:
            continue
        files_list = m.get("files") or []
        is_arm64_npu_host = BaseClassifier.is_native_windows_arm64()
        has_arm64_npu_entry = is_arm64_npu_host and any(bool(fe.get("arm64_npu")) for fe in files_list)
        has_fallback_weight = any(
            fe.get("fallback_weight")
            and (_resolve_safe_repo_path(str(fe.get("relative_path") or "")) or Path("")).is_file()
            for fe in files_list
        )
        changed_files: List[str] = []
        for f_entry in files_list:
            if not is_arm64_npu_host and f_entry.get("arm64_npu"):
                continue
            if has_arm64_npu_entry and (f_entry.get("fallback_weight") or (not f_entry.get("arm64_npu") and str(f_entry.get("type") or "").startswith("weights_onnx"))):
                continue
            rel_path = str(f_entry.get("relative_path") or "")
            if not rel_path:
                continue
            asset, asset_name = _resolve_release_asset_for_file(f_entry, release)
            if not asset:
                continue
            local_path = _resolve_safe_repo_path(rel_path)
            if local_path is None or not local_path.is_file():
                if not f_entry.get("required", True):
                    continue
                if has_fallback_weight and str(f_entry.get("type") or "").startswith("weights_onnx"):
                    continue
                changed_files.append(asset_name)
                continue
            expected_digest = asset.get("digest")
            if expected_digest:
                local_digest = _get_local_file_sha256(local_path, normalize_eol=False)
                if local_digest != expected_digest:
                    changed_files.append(asset_name)
            elif asset.get("size") and local_path.stat().st_size != int(asset["size"]):
                changed_files.append(asset_name)

        if changed_files:
            fam, _ = _parse_model_family_and_rank(m)
            outdated.append({
                "family": fam or mid,
                "modality": m.get("modality") or "image",
                "reason": "release_updated",
                "installedId": mid,
                "installedName": m.get("name") or mid,
                "installedVersion": str(m.get("version") or ""),
                "latestId": mid,
                "latestName": m.get("name") or mid,
                "latestVersion": release_tag or str(m.get("version") or ""),
                "releaseTag": release_tag,
                "downloadSize": str(m.get("download_size") or ""),
                "changedFiles": changed_files,
            })
            flagged_installed_ids.add(mid)

    # Case B: Newer generation exists in an installed model family (e.g. Heimdall 3 -> Heimdall 4.1)
    family_groups: Dict[str, List[Tuple[int, Dict[str, Any]]]] = {}
    for m in available_models:
        fam, rank = _parse_model_family_and_rank(m)
        if fam is not None and rank >= 0:
            family_groups.setdefault(fam, []).append((rank, m))

    for fam, ranked_models in family_groups.items():
        ranked_models.sort(key=lambda pair: pair[0], reverse=True)
        best_remote_rank, best_remote = ranked_models[0]
        installed_in_fam = [(rank, m) for rank, m in ranked_models if m.get("id") in installed_ids]
        if not installed_in_fam:
            continue
        best_installed_rank, best_installed = installed_in_fam[0]
        best_inst_id = str(best_installed.get("id"))
        if best_remote.get("id") != best_inst_id and best_remote_rank > best_installed_rank:
            outdated.append({
                "family": fam,
                "modality": best_remote.get("modality") or best_installed.get("modality") or "image",
                "reason": "newer_generation",
                "installedId": best_inst_id,
                "installedName": best_installed.get("name") or best_inst_id,
                "installedVersion": str(best_installed.get("version") or ""),
                "latestId": best_remote.get("id"),
                "latestName": best_remote.get("name") or best_remote.get("id"),
                "latestVersion": str(best_remote.get("version") or release_tag or ""),
                "releaseTag": release_tag,
                "downloadSize": str(best_remote.get("download_size") or ""),
            })

    return outdated


_last_update_status_cache: Optional[Dict[str, Any]] = None
_last_update_status_time: float = 0.0
_UPDATE_STATUS_CACHE_TTL = 60.0
_update_check_lock = threading.Lock()
_update_check_in_progress = False


def _schedule_background_update_check() -> None:
    """Refresh update status cache on a daemon thread without blocking the IPC loop."""
    global _update_check_in_progress
    with _update_check_lock:
        if _update_check_in_progress:
            return
        _update_check_in_progress = True

    def _bg_check() -> None:
        global _update_check_in_progress
        try:
            _compute_update_status(force_remote=False, timeout=2.5)
        except Exception as exc:
            log(f"[Updater] Background update check failed: {exc}")
        finally:
            with _update_check_lock:
                _update_check_in_progress = False

    threading.Thread(target=_bg_check, name="FvF-UpdateCheck", daemon=True).start()


def _invalidate_update_status_cache() -> None:
    global _last_update_status_cache, _last_update_status_time
    _last_update_status_cache = None
    _last_update_status_time = 0.0


def _compute_update_status(force_remote: bool = False, timeout: float = 4.0) -> Dict[str, Any]:
    """Compare local native host and installed classifiers against the current GitHub release."""
    global _last_update_status_cache, _last_update_status_time
    now = time.time()
    if (
        not force_remote
        and _last_update_status_cache is not None
        and (now - _last_update_status_time) < _UPDATE_STATUS_CACHE_TTL
    ):
        return copy.deepcopy(_last_update_status_cache)

    local_catalog = _load_local_catalog_raw()
    remote_catalog, _ = _fetch_remote_catalog(force=force_remote, timeout=timeout)
    release, rel_fetched = _fetch_latest_github_release(force=force_remote, timeout=timeout)
    now_ms = int(time.time() * 1000)

    zip_asset = _find_native_host_zip_asset(release)
    zip_manifest = _get_release_zip_manifest(release, timeout=max(timeout, 8.0)) if (release and zip_asset) else None
    default_dl_url = "https://github.com/LuckyCowMoo/Fire-vs-Fire/releases/latest/download/FireVsFire-NativeHost.zip"
    download_url = str((zip_asset or {}).get("browser_download_url") or (release or {}).get("html_url") or default_dl_url)
    release_tag = str((release or {}).get("tag_name") or "")
    release_name = str((release or {}).get("name") or release_tag or "Latest Release")

    effective_catalog = _merge_remote_into_catalog(local_catalog, remote_catalog) if remote_catalog else copy.deepcopy(local_catalog or {"models": []})
    synced = _sync_catalog_with_local_folder(effective_catalog)

    host_update_available, diff_files = _compare_host_with_release(release, zip_manifest)
    outdated = _compare_classifiers_with_release(synced, release) if release else []

    release_notes = str(
        (remote_catalog or {}).get("release_notes")
        or (local_catalog or {}).get("release_notes")
        or (release or {}).get("body")
        or "Includes updates from the latest GitHub release."
    )
    checked = bool(release is not None and (zip_manifest is not None or len(outdated) > 0 or rel_fetched))

    host_info = {
        "currentVersion": HOST_VERSION,
        "latestVersion": release_tag or HOST_VERSION,
        "releaseTag": release_tag,
        "releaseName": release_name,
        "assetDigest": str((zip_asset or {}).get("digest") or ""),
        "assetUpdatedAt": str((zip_asset or {}).get("updated_at") or ""),
        "diffCount": len(diff_files),
        "diffFiles": diff_files[:25],
        "updateAvailable": host_update_available,
        "releaseNotes": release_notes,
        "downloadUrl": download_url,
    }
    classifiers_info = {
        "updateAvailable": len(outdated) > 0,
        "outdated": outdated,
    }
    status_result = {
        "checked": checked,
        "checkedAt": now_ms,
        "host": host_info,
        "classifiers": classifiers_info,
        "anyUpdateAvailable": bool(host_update_available or outdated),
    }
    _last_update_status_cache = copy.deepcopy(status_result)
    _last_update_status_time = time.time()
    return status_result


def check_for_host_updates(request_id: Optional[str] = None, force: bool = True) -> Dict[str, Any]:
    status = _compute_update_status(force_remote=force, timeout=5.0)
    host_info = status.get("host") or {}
    resp = {
        "ok": True,
        "type": "checkUpdateResponse",
        "checked": bool(status.get("checked", False)),
        "currentVersion": host_info.get("currentVersion", HOST_VERSION),
        "latestVersion": host_info.get("latestVersion", ""),
        "releaseTag": host_info.get("releaseTag", ""),
        "releaseName": host_info.get("releaseName", ""),
        "diffCount": int(host_info.get("diffCount", 0)),
        "diffFiles": host_info.get("diffFiles", []),
        "updateAvailable": bool(host_info.get("updateAvailable", False)),
        "releaseNotes": host_info.get("releaseNotes", ""),
        "downloadUrl": host_info.get(
            "downloadUrl",
            "https://github.com/LuckyCowMoo/Fire-vs-Fire/releases/latest/download/FireVsFire-NativeHost.zip",
        ),
        "classifierUpdates": status.get("classifiers") or {"updateAvailable": False, "outdated": []},
        "updates": status,
        "timestamp": int(time.time() * 1000),
    }
    if request_id:
        resp["requestId"] = request_id
    return resp


def apply_host_updates(request_id: Optional[str] = None) -> Dict[str, Any]:
    global _catalog_remote_cache, _catalog_remote_cache_time, _release_remote_cache, _release_remote_cache_time, _local_hash_mem_cache
    release, _ = _fetch_latest_github_release(force=True, timeout=6.0)
    zip_asset = _find_native_host_zip_asset(release)
    if not release or not zip_asset or not zip_asset.get("browser_download_url"):
        resp = {
            "ok": False,
            "type": "applyUpdateResponse",
            "updatedFiles": [],
            "errors": ["Could not locate FireVsFire-NativeHost.zip on the latest GitHub release."],
            "timestamp": int(time.time() * 1000),
        }
        if request_id:
            resp["requestId"] = request_id
        return resp

    dl_url = str(zip_asset["browser_download_url"])
    if not _is_allowed_official_url(dl_url):
        resp = {
            "ok": False,
            "type": "applyUpdateResponse",
            "updatedFiles": [],
            "errors": [f"Rejected untrusted release URL: {dl_url}"],
            "timestamp": int(time.time() * 1000),
        }
        if request_id:
            resp["requestId"] = request_id
        return resp

    updated_files: List[str] = []
    errors: List[str] = []
    already_up_to_date = False

    try:
        req = Request(
            dl_url,
            headers={"User-Agent": f"FireVsFire-Updater/{HOST_VERSION}", "Cache-Control": "no-cache"},
        )
        raw_bytes = _urlopen_with_ssl_fallback(req, timeout=30.0)
        expected_digest = zip_asset.get("digest")
        if expected_digest:
            actual_digest = hashlib.sha256(raw_bytes).hexdigest().lower()
            if actual_digest != expected_digest:
                raise RuntimeError(f"Release zip SHA-256 verification failed ({actual_digest[:12]} != {expected_digest[:12]})")

        manifest = _manifest_from_zip_bytes(raw_bytes, zip_asset, release)
        manifest_files = manifest.get("files") or {}

        with zipfile.ZipFile(BytesIO(raw_bytes)) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                rel_path = _normalize_repo_rel_path(info.filename)
                if _is_machine_local_host_path(rel_path):
                    continue
                target_path = _resolve_safe_repo_path(rel_path)
                if target_path is None:
                    errors.append(f"Rejected unsafe path: {rel_path}")
                    continue

                entry_bytes = zf.read(info.filename)
                if _is_local_file_newer_than_release(target_path, release, zip_asset):
                    log(f"[Updater] Preserving newer local file {rel_path}")
                    continue
                remote_hash = manifest_files.get(rel_path)
                local_hash = _get_local_file_sha256(target_path, normalize_eol=_is_text_rel_path(rel_path))
                if remote_hash and local_hash == remote_hash:
                    continue

                tmp_path = target_path.with_suffix(target_path.suffix + ".tmp")
                try:
                    target_path.parent.mkdir(parents=True, exist_ok=True)
                    tmp_path.write_bytes(entry_bytes)
                    os.replace(tmp_path, target_path)
                    if sys.platform != "win32" and rel_path.lower().endswith((".sh", ".command")):
                        os.chmod(target_path, 0o755)
                    updated_files.append(rel_path)
                    log(f"[Updater] Updated {rel_path} from release {release.get('tag_name')}")
                except Exception as file_exc:
                    errors.append(f"{rel_path}: {file_exc}")
                    log(f"[Updater] Failed updating {rel_path}: {file_exc}")
                    try:
                        if tmp_path.exists():
                            tmp_path.unlink()
                    except Exception:
                        pass

        disk_cache = _read_json_file_safe(_release_cache_path())
        disk_cache["release"] = release
        disk_cache["zip_manifest"] = manifest
        _write_json_file_safe(_release_cache_path(), disk_cache)

        if not updated_files and not errors:
            already_up_to_date = True
    except Exception as exc:
        log(f"[Updater] Failed applying release update: {exc}")
        errors.append(str(exc))

    _catalog_remote_cache = None
    _catalog_remote_cache_time = 0.0
    _release_remote_cache = None
    _release_remote_cache_time = 0.0
    _local_hash_mem_cache = None
    _invalidate_update_status_cache()

    release_tag = str(release.get("tag_name") or "latest")
    catalog = _load_official_catalog(force_remote=False)
    new_version = catalog.get("host_version", HOST_VERSION)

    if already_up_to_date:
        msg = f"Native Host already matches GitHub release {release_tag}."
    else:
        msg = f"Updated {len(updated_files)} native host file(s) from GitHub release {release_tag}."

    if sys.platform == "win32" and not _has_cuda_torch() and shutil.which("nvidia-smi"):
        msg += " Run install WINDOWS FireVsFire-NativeHost.bat to finish installing NVIDIA CUDA packages into .venv."

    resp = {
        "ok": len(errors) == 0 and (len(updated_files) > 0 or already_up_to_date),
        "type": "applyUpdateResponse",
        "updatedFiles": updated_files,
        "alreadyUpToDate": already_up_to_date,
        "releaseTag": release_tag,
        "assetDigest": str(zip_asset.get("digest") or ""),
        "version": new_version,
        "restartRecommended": len(updated_files) > 0,
        "message": msg,
        "timestamp": int(time.time() * 1000),
    }
    if errors:
        resp["errors"] = errors
    if request_id:
        resp["requestId"] = request_id
    return resp


_RESOURCE_PRESSURE_LOCK = threading.Lock()
_RESOURCE_PRESSURE_CACHE: Dict[str, Any] = {
    "vram_pressure": False,
    "pressure_reason": "",
    "memory_load_percent": None,
    "external_vram_mb": 0.0,
    "timestamp": 0.0,
}


def get_system_resource_pressure() -> Dict[str, Any]:
    """Detect whether external intensive processes (games/3D/ML) need VRAM or unified memory."""
    now = time.time()
    with _RESOURCE_PRESSURE_LOCK:
        if now - _RESOURCE_PRESSURE_CACHE["timestamp"] < 4.0:
            return dict(_RESOURCE_PRESSURE_CACHE)

    vram_pressure = False
    reason = ""
    mem_load_pct: Optional[int] = None
    external_vram_mb = 0.0
    own_pid_prefix = f"pid_{os.getpid()}_"

    try:
        # 1. Dedicated NVIDIA VRAM probe (Windows / Linux)
        nvsmi = shutil.which("nvidia-smi")
        if nvsmi:
            import subprocess
            try:
                out = subprocess.check_output(
                    [nvsmi, "--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"],
                    text=True,
                    timeout=1.5,
                )
                for line in out.strip().splitlines():
                    parts = [p.strip() for p in line.split(",")]
                    if len(parts) >= 2:
                        used_mb = float(parts[0])
                        total_mb = float(parts[1])
                        if total_mb > 0 and (used_mb / total_mb) >= 0.85:
                            # Confirm external GPU processes exist if our own host has models loaded
                            proc_out = subprocess.check_output(
                                [nvsmi, "--query-compute-apps=pid,used_memory", "--format=csv,noheader,nounits"],
                                text=True,
                                timeout=1.5,
                            )
                            ext_mb = 0.0
                            for pline in proc_out.strip().splitlines():
                                pparts = [x.strip() for x in pline.split(",")]
                                if len(pparts) >= 2 and pparts[0].isdigit() and int(pparts[0]) != os.getpid():
                                    ext_mb += float(pparts[1])
                            external_vram_mb = max(external_vram_mb, ext_mb)
                            if ext_mb >= 512.0 or not memory_manager.get_loaded_models():
                                vram_pressure = True
                                reason = "High external VRAM usage"
                                break
            except Exception:
                pass

        # 2. Cross-GPU Windows PDH external GPU Process Memory + RAM load
        if sys.platform == "win32":
            import ctypes
            from ctypes import wintypes

            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", wintypes.DWORD),
                    ("dwMemoryLoad", wintypes.DWORD),
                    ("ullTotalPhys", ctypes.c_uint64),
                    ("ullAvailPhys", ctypes.c_uint64),
                    ("ullTotalPageFile", ctypes.c_uint64),
                    ("ullAvailPageFile", ctypes.c_uint64),
                    ("ullTotalVirtual", ctypes.c_uint64),
                    ("ullAvailVirtual", ctypes.c_uint64),
                    ("ullAvailExtendedVirtual", ctypes.c_uint64),
                ]

            ms = MEMORYSTATUSEX(dwLength=ctypes.sizeof(MEMORYSTATUSEX))
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(ms)):
                mem_load_pct = int(ms.dwMemoryLoad)
                avail_mb = float(ms.ullAvailPhys) / (1024.0 * 1024.0)
                if mem_load_pct >= 92 and avail_mb < 1536.0:
                    vram_pressure = True
                    reason = reason or "Critical system / unified memory pressure"

            if not vram_pressure:
                try:
                    pdh = ctypes.windll.pdh
                    query = ctypes.c_void_p()
                    counter = ctypes.c_void_p()
                    if pdh.PdhOpenQueryW(None, None, ctypes.byref(query)) == 0:
                        try:
                            if pdh.PdhAddEnglishCounterW(query, r"\GPU Process Memory(*)\Local Usage", None, ctypes.byref(counter)) == 0:
                                if pdh.PdhCollectQueryData(query) == 0:
                                    buf_size = wintypes.DWORD(0)
                                    item_count = wintypes.DWORD(0)

                                    class PDH_FMT_COUNTERVALUE_ITEM_W(ctypes.Structure):
                                        _fields_ = [
                                            ("szName", ctypes.c_wchar_p),
                                            ("CStatus", wintypes.DWORD),
                                            ("padding", wintypes.DWORD),
                                            ("largeValue", ctypes.c_int64),
                                        ]

                                    pdh.PdhGetFormattedCounterArrayW(counter, 0x00000400, ctypes.byref(buf_size), ctypes.byref(item_count), None)
                                    if buf_size.value > 0 and item_count.value > 0:
                                        buf = (ctypes.c_byte * buf_size.value)()
                                        if pdh.PdhGetFormattedCounterArrayW(counter, 0x00000400, ctypes.byref(buf_size), ctypes.byref(item_count), buf) == 0:
                                            items = ctypes.cast(buf, ctypes.POINTER(PDH_FMT_COUNTERVALUE_ITEM_W))
                                            max_proc_mb = 0.0
                                            sum_ext_mb = 0.0
                                            for idx in range(item_count.value):
                                                name = items[idx].szName or ""
                                                if own_pid_prefix in name:
                                                    continue
                                                mb = float(items[idx].largeValue) / (1024.0 * 1024.0)
                                                if mb > max_proc_mb:
                                                    max_proc_mb = mb
                                                if mb >= 128.0:
                                                    sum_ext_mb += mb
                                            external_vram_mb = max(external_vram_mb, round(sum_ext_mb, 1))
                                            if max_proc_mb >= 900.0 or sum_ext_mb >= 2048.0:
                                                vram_pressure = True
                                                reason = "Intensive external GPU process detected"
                        finally:
                            pdh.PdhCloseQuery(query)
                except Exception:
                    pass

        # 3. Linux unified/system memory fallback
        elif sys.platform.startswith("linux") and not vram_pressure:
            meminfo = Path("/proc/meminfo")
            if meminfo.is_file():
                vals: Dict[str, int] = {}
                for line in meminfo.read_text(encoding="utf-8", errors="ignore").splitlines():
                    if ":" in line:
                        k, v = line.split(":", 1)
                        nums = re.findall(r"\d+", v)
                        if nums:
                            vals[k.strip()] = int(nums[0])
                total_kb = vals.get("MemTotal", 0)
                avail_kb = vals.get("MemAvailable", vals.get("MemFree", 0))
                if total_kb > 0:
                    mem_load_pct = int(round((1.0 - (avail_kb / total_kb)) * 100.0))
                    if (avail_kb / total_kb) < 0.08:
                        vram_pressure = True
                        reason = "Critical system / unified memory pressure"

        # 4. macOS unified memory pressure fallback
        elif sys.platform == "darwin" and not vram_pressure:
            import subprocess
            try:
                out = subprocess.check_output(["memory_pressure", "-Q"], text=True, timeout=1.5)
                if "critical" in out.lower() or "warning" in out.lower():
                    vram_pressure = True
                    reason = "macOS memory pressure detected"
            except Exception:
                pass
    except Exception as exc:
        log(f"[ResourcePressure] Probe error: {exc}")

    result = {
        "vram_pressure": bool(vram_pressure),
        "pressure_reason": reason,
        "memory_load_percent": mem_load_pct,
        "external_vram_mb": round(external_vram_mb, 1),
        "timestamp": now,
    }
    with _RESOURCE_PRESSURE_LOCK:
        _RESOURCE_PRESSURE_CACHE.update(result)
    return result


def get_system_power_status(request_id: Optional[str] = None, check_vram: bool = True) -> Dict[str, Any]:
    """Detect whether host is plugged in, battery percentage, charging status, and VRAM/memory pressure."""
    is_plugged = True
    has_battery = False
    pct: Optional[int] = 100
    charging = False
    source = 'unknown'

    try:
        if sys.platform == 'win32':
            import ctypes
            class SYSTEM_POWER_STATUS(ctypes.Structure):
                _fields_ = [
                    ('ACLineStatus', ctypes.c_byte),
                    ('BatteryFlag', ctypes.c_byte),
                    ('BatteryLifePercent', ctypes.c_byte),
                    ('SystemStatusFlag', ctypes.c_byte),
                    ('BatteryLifeTime', ctypes.c_ulong),
                    ('BatteryFullLifeTime', ctypes.c_ulong),
                ]
            s = SYSTEM_POWER_STATUS()
            if ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(s)):
                is_plugged = (s.ACLineStatus == 1)
                has_battery = not bool(s.BatteryFlag & 128)
                pct = int(s.BatteryLifePercent) if s.BatteryLifePercent <= 100 else None
                charging = bool(s.BatteryFlag & 8)
                source = 'win32_api'
        elif sys.platform.startswith('linux'):
            power_dir = Path('/sys/class/power_supply')
            if power_dir.is_dir():
                for supply in power_dir.iterdir():
                    type_file = supply / 'type'
                    if type_file.is_file():
                        stype = type_file.read_text(encoding='utf-8').strip().lower()
                        if stype == 'mains':
                            online_file = supply / 'online'
                            if online_file.is_file():
                                is_plugged = (online_file.read_text(encoding='utf-8').strip() == '1')
                                source = 'linux_sysfs'
                        elif stype == 'battery':
                            has_battery = True
                            cap_file = supply / 'capacity'
                            if cap_file.is_file():
                                try:
                                    pct = int(cap_file.read_text(encoding='utf-8').strip())
                                except ValueError:
                                    pass
                            status_file = supply / 'status'
                            if status_file.is_file():
                                charging = (status_file.read_text(encoding='utf-8').strip().lower() == 'charging')
                            source = 'linux_sysfs'
        elif sys.platform == 'darwin':
            import subprocess
            out = subprocess.check_output(['pmset', '-g', 'batt'], text=True, timeout=2.0)
            is_plugged = ('AC Power' in out)
            m = re.search(r'(\d+)%', out)
            if m:
                has_battery = True
                pct = int(m.group(1))
                charging = ('charging;' in out.lower() and 'discharging' not in out.lower())
            source = 'macos_pmset'
    except Exception as e:
        log(f"Error querying power status: {e}")

    pressure = get_system_resource_pressure() if check_vram else {}

    resp: Dict[str, Any] = {
        'ok': True,
        'type': 'powerStatus',
        'is_plugged_in': is_plugged,
        'has_battery': has_battery,
        'battery_percent': pct,
        'charging': charging,
        'source': source,
        'vram_pressure': bool(pressure.get('vram_pressure', False)),
        'pressure_reason': pressure.get('pressure_reason', ''),
        'memory_load_percent': pressure.get('memory_load_percent'),
        'external_vram_mb': pressure.get('external_vram_mb', 0.0),
    }
    if request_id:
        resp['requestId'] = request_id
    return resp


# ============================================================================
# Global Singletons & Main I/O Loop
# ============================================================================

content_cache = ContentCache(max_entries=MAX_CACHE_SIZE)
memory_manager = ModelMemoryManager(inactivity_timeout_minutes=15.0)
packet_assembler = PacketAssembler()
priority_engine = PriorityClassificationEngine(cache=content_cache, memory_manager=memory_manager)


def _lower_process_priority() -> bool:
    """Lower Native Host scheduling priority so browser UI and scrolling stay responsive."""
    try:
        if sys.platform == 'win32':
            import ctypes
            from ctypes import wintypes

            BELOW_NORMAL_PRIORITY_CLASS = 0x00004000
            kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
            kernel32.GetCurrentProcess.restype = wintypes.HANDLE
            kernel32.SetPriorityClass.argtypes = [wintypes.HANDLE, wintypes.DWORD]
            kernel32.SetPriorityClass.restype = wintypes.BOOL
            handle = kernel32.GetCurrentProcess()
            return bool(kernel32.SetPriorityClass(handle, BELOW_NORMAL_PRIORITY_CLASS))
        else:
            os.nice(10)
            return True
    except Exception:
        return False


def _is_snapdragon_host() -> bool:
    try:
        from classifiers.base_classifier import BaseClassifier
        return BaseClassifier.is_snapdragon_system()
    except Exception:
        return False


def main() -> None:
    """Main non-blocking I/O message loop for native messaging protocol."""
    if _is_snapdragon_host() and _lower_process_priority():
        log("[Main] Set process priority to Below Normal for Snapdragon UI responsiveness")
    log("[Main] Entering non-blocking I/O loop (V2.2 Dynamic Prioritisation)")

    while True:
        try:
            msg = read_message()
            if msg is None:
                log("[Main] read_message returned None, exiting")
                break

            mtype = msg.get('type')

            if mtype == 'ping' or mtype == 'PING':
                req_id = msg.get('requestId')
                resp = {
                    'ok': True,
                    'type': 'pong',
                    'version': HOST_VERSION,
                    'time': int(time.time() * 1000),
                }
                if req_id:
                    resp['requestId'] = req_id
                send_message(resp)
                continue

            # ------------------------------------------------------------------
            # Real-Time Single-Item Streaming & Context Priority Control Messages
            # ------------------------------------------------------------------
            elif mtype in ('submitItem', 'submitItemPacket'):
                assembled = packet_assembler.add_packet(msg)
                if assembled is not None:
                    priority_engine.enqueue_ingest(assembled)
                continue

            elif mtype == 'updateTabContext':
                priority_engine.update_tab_context(msg)
                continue

            elif mtype == 'boostItems':
                priority_engine.boost_items(msg)
                continue

            elif mtype == 'hoverItem':
                priority_engine.set_hover_item(msg)
                continue

            elif mtype == 'dropContext':
                packet_assembler.drop_context(
                    source_id=msg.get('sourceId'),
                    tab_id=msg.get('tabId'),
                    page_id=msg.get('pageId'),
                )
                priority_engine.drop_context(msg)
                continue

            elif mtype == 'cancelItems':
                raw_ids = msg.get('itemIds') or []
                item_ids = {str(x) for x in raw_ids if x}
                if item_ids:
                    packet_assembler.drop_items(
                        item_ids,
                        source_id=msg.get('sourceId'),
                        tab_id=msg.get('tabId'),
                        page_id=msg.get('pageId'),
                    )
                    priority_engine.cancel_items(msg)
                continue

            elif mtype == 'getQueueStatus':
                priority_engine.emit_queue_status()
                continue

            # ------------------------------------------------------------------
            # Updater, Catalog, and Model Management Messages
            # ------------------------------------------------------------------
            elif mtype == 'checkUpdate' or mtype == 'checkNativeHostUpdate':
                req_id = msg.get('requestId')
                force_chk = bool(msg.get('force', True))
                def _run_check_update(rid=req_id, fchk=force_chk):
                    try:
                        send_message(check_for_host_updates(rid, force=fchk))
                    except Exception as exc:
                        log(f"[Updater] Unhandled checkUpdate error: {exc}")
                        err_resp = {'ok': False, 'error': str(exc)}
                        if rid:
                            err_resp['requestId'] = rid
                        send_message(err_resp)
                threading.Thread(target=_run_check_update, daemon=True).start()
                continue

            elif mtype == 'applyUpdate' or mtype == 'applyNativeHostUpdate':
                req_id = msg.get('requestId')
                send_message(apply_host_updates(req_id))
                continue

            elif mtype == 'listModels':
                req_id = msg.get('requestId')
                chk_upd = bool(msg.get('checkUpdates', False))
                force_upd = bool(msg.get('forceUpdateCheck', False))
                if force_upd:
                    def _run_list_models(rid=req_id, cupd=chk_upd):
                        try:
                            send_message(list_models(rid, check_updates=cupd, force_update_check=True))
                        except Exception as exc:
                            log(f"[Models] Unhandled listModels error: {exc}")
                            err_resp = {'ok': False, 'error': str(exc)}
                            if rid:
                                err_resp['requestId'] = rid
                            send_message(err_resp)
                    threading.Thread(target=_run_list_models, daemon=True).start()
                else:
                    send_message(list_models(
                        req_id,
                        check_updates=chk_upd,
                        force_update_check=False,
                    ))
                continue

            elif mtype == 'getOfficialCatalog':
                send_message(get_official_catalog_response(
                    msg.get('requestId'),
                    force_remote=bool(msg.get('force', False)),
                ))
                continue

            elif mtype == 'getPowerStatus':
                req_id = msg.get('requestId')
                chk_vram = bool(msg.get('checkVram', True))
                def _run_power_status(rid=req_id, cvram=chk_vram):
                    try:
                        send_message(get_system_power_status(rid, check_vram=cvram))
                    except Exception as exc:
                        log(f"[Power] Unhandled getPowerStatus error: {exc}")
                        err_resp = {'ok': False, 'error': str(exc)}
                        if rid:
                            err_resp['requestId'] = rid
                        send_message(err_resp)
                threading.Thread(target=_run_power_status, daemon=True).start()
                continue

            elif mtype == 'downloadOfficialModel':
                model_id = msg.get('modelId')
                force_dl = bool(msg.get('forceDownload', False))
                req_id = msg.get('requestId')
                def _run_download(mid=model_id, rid=req_id, fdl=force_dl):
                    try:
                        send_message(download_official_model(mid, rid, fdl))
                    except Exception as exc:
                        log(f"[Downloader] Unhandled error for {mid}: {type(exc).__name__}: {exc}")
                        err_resp = {"ok": False, "modelId": mid, "error": f"{type(exc).__name__}: {exc}"}
                        if rid:
                            err_resp["requestId"] = rid
                        try:
                            send_message(err_resp)
                        except Exception:
                            pass
                # Run download in a separate thread so we don't block the I/O loop
                threading.Thread(target=_run_download, daemon=True).start()
                continue

            elif mtype == 'uninstallOfficialModel':
                model_id = msg.get('modelId')
                req_id = msg.get('requestId')
                def _run_uninstall(mid=model_id, rid=req_id):
                    try:
                        send_message(uninstall_official_model(mid, rid))
                    except Exception as exc:
                        log(f"[Uninstaller] Unhandled error for {mid}: {type(exc).__name__}: {exc}")
                        err_resp = {"ok": False, "modelId": mid, "error": f"{type(exc).__name__}: {exc}"}
                        if rid:
                            err_resp["requestId"] = rid
                        try:
                            send_message(err_resp)
                        except Exception:
                            pass
                threading.Thread(target=_run_uninstall, daemon=True).start()
                continue

            elif mtype == 'getClassifierTimings':
                req_id = msg.get('requestId')
                send_message({
                    "ok": True,
                    "classifierTimings": get_classifier_timings_snapshot(),
                    **({"requestId": req_id} if req_id else {}),
                })
                continue

            elif mtype == 'benchmarkClassifier':
                model_id = msg.get('modelId')
                modality = msg.get('modality')
                req_id = msg.get('requestId')
                def _run_benchmark(mid=model_id, mod=modality, rid=req_id):
                    try:
                        send_message(benchmark_classifier(mid, mod, rid))
                    except Exception as exc:
                        log(f"[Benchmark] Unhandled error for {mid}: {type(exc).__name__}: {exc}")
                        err_resp = {"ok": False, "modelId": mid, "error": f"{type(exc).__name__}: {exc}"}
                        if rid:
                            err_resp["requestId"] = rid
                        try:
                            send_message(err_resp)
                        except Exception:
                            pass
                threading.Thread(target=_run_benchmark, daemon=True).start()
                continue

            # ------------------------------------------------------------------
            # Replacement Image Libraries & On-Device Storage Telemetry
            # ------------------------------------------------------------------
            elif mtype == 'listImageLibraries':
                req_id = msg.get('requestId')
                res = list_image_libraries()
                if req_id:
                    res['requestId'] = req_id
                send_message(res)
                continue

            elif mtype == 'installImageLibrary':
                lib_id = str(msg.get('libraryId') or '').strip()
                req_id = msg.get('requestId')
                def _run_lib_install(lid=lib_id, rid=req_id):
                    def _emit_lib_progress(pct: int, status_text: str) -> None:
                        try:
                            send_message({
                                "version": 2,
                                "type": "imageLibraryProgress",
                                "requestId": rid,
                                "libraryId": lid,
                                "percent": pct,
                                "status": status_text,
                            })
                        except Exception:
                            pass
                    try:
                        res = install_image_library(lid, progress_cb=_emit_lib_progress)
                    except Exception as exc:
                        res = {"ok": False, "libraryId": lid, "error": f"{type(exc).__name__}: {exc}"}
                    if rid:
                        res["requestId"] = rid
                    try:
                        send_message(res)
                    except Exception:
                        pass
                threading.Thread(target=_run_lib_install, daemon=True).start()
                continue

            elif mtype == 'uninstallImageLibrary':
                lib_id = str(msg.get('libraryId') or '').strip()
                req_id = msg.get('requestId')
                res = uninstall_image_library(lib_id)
                if req_id:
                    res['requestId'] = req_id
                send_message(res)
                continue

            elif mtype == 'pickImageLibraryFolder':
                req_id = msg.get('requestId')
                def _run_pick_folder(rid=req_id):
                    try:
                        res = pick_local_folder()
                    except Exception as exc:
                        res = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
                    if rid:
                        res["requestId"] = rid
                    try:
                        send_message(res)
                    except Exception:
                        pass
                threading.Thread(target=_run_pick_folder, daemon=True).start()
                continue

            elif mtype == 'addCustomImageLibrary':
                req_id = msg.get('requestId')
                res = add_custom_image_library(msg.get('path') or '', msg.get('name'))
                if req_id:
                    res['requestId'] = req_id
                send_message(res)
                continue

            elif mtype == 'getReplacementImage':
                req_id = msg.get('requestId')
                lib_id = str(msg.get('libraryId') or '').strip()
                aspect_ratio = msg.get('aspectRatio', 1.0)
                seed = msg.get('seed')
                exclude_keys = msg.get('excludeKeys') if isinstance(msg.get('excludeKeys'), list) else None
                page_session_id = msg.get('pageSessionId')
                def _run_get_rep(lid=lib_id, asp=aspect_ratio, sd=seed, ex=exclude_keys, ps=page_session_id, rid=req_id):
                    try:
                        res = get_replacement_image(lid, asp, sd, ex, page_session_id=ps)
                    except Exception as exc:
                        res = {"ok": False, "libraryId": lid, "error": f"{type(exc).__name__}: {exc}"}
                    if rid:
                        res["requestId"] = rid
                    try:
                        send_message(res)
                    except Exception:
                        pass
                threading.Thread(target=_run_get_rep, daemon=True).start()
                continue

            elif mtype == 'getReplacementImagesBatch':
                req_id = msg.get('requestId')
                lib_id = str(msg.get('libraryId') or '').strip()
                count = int(msg.get('count') or 12)
                exclude_keys = msg.get('excludeKeys') if isinstance(msg.get('excludeKeys'), list) else None
                target_aspect = msg.get('targetAspect')
                def _run_get_rep_batch(lid=lib_id, cnt=count, ex=exclude_keys, asp=target_aspect, rid=req_id):
                    try:
                        res = get_replacement_images_batch(lid, cnt, exclude_keys=ex, target_aspect=asp)
                    except Exception as exc:
                        res = {"ok": False, "libraryId": lid, "images": [], "error": f"{type(exc).__name__}: {exc}"}
                    if rid:
                        res["requestId"] = rid
                    try:
                        send_message(res)
                    except Exception:
                        pass
                threading.Thread(target=_run_get_rep_batch, daemon=True).start()
                continue

            elif mtype == 'getImageLibraryItems':
                req_id = msg.get('requestId')
                lib_id = str(msg.get('libraryId') or '').strip()
                offset = int(msg.get('offset') or 0)
                limit = int(msg.get('limit') or 24)
                filter_mode = str(msg.get('filter') or 'all').strip()
                query = str(msg.get('query') or '').strip()
                def _run_get_lib_items(lid=lib_id, off=offset, lim=limit, flt=filter_mode, q=query, rid=req_id):
                    try:
                        res = get_image_library_items(lid, off, lim, flt, q)
                    except Exception as exc:
                        res = {"ok": False, "libraryId": lid, "items": [], "error": f"{type(exc).__name__}: {exc}"}
                    if rid:
                        res["requestId"] = rid
                    try:
                        send_message(res)
                    except Exception:
                        pass
                threading.Thread(target=_run_get_lib_items, daemon=True).start()
                continue

            elif mtype == 'getImageLibraryItemFull':
                req_id = msg.get('requestId')
                lib_id = str(msg.get('libraryId') or '').strip()
                image_key = str(msg.get('imageKey') or '').strip()
                def _run_get_lib_item_full(lid=lib_id, key=image_key, rid=req_id):
                    try:
                        res = get_image_library_item_full(lid, key)
                    except Exception as exc:
                        res = {"ok": False, "libraryId": lid, "imageKey": key, "error": f"{type(exc).__name__}: {exc}"}
                    if rid:
                        res["requestId"] = rid
                    try:
                        send_message(res)
                    except Exception:
                        pass
                threading.Thread(target=_run_get_lib_item_full, daemon=True).start()
                continue

            elif mtype == 'getDisabledImageLibraryItems':
                req_id = msg.get('requestId')
                lib_id = str(msg.get('libraryId') or '').strip()
                res = get_disabled_image_library_items(lib_id)
                if req_id:
                    res['requestId'] = req_id
                send_message(res)
                continue

            elif mtype == 'setImageLibraryItemDisabled':
                req_id = msg.get('requestId')
                res = set_image_library_item_disabled(
                    str(msg.get('libraryId') or ''),
                    str(msg.get('imageKey') or ''),
                    bool(msg.get('disabled')),
                )
                if req_id:
                    res['requestId'] = req_id
                send_message(res)
                continue

            elif mtype == 'getSystemStorageInfo':
                req_id = msg.get('requestId')
                def _run_storage_info(rid=req_id):
                    try:
                        res = get_system_storage_info(HOST_VERSION)
                    except Exception as exc:
                        res = {"ok": False, "hostVersion": HOST_VERSION, "error": f"{type(exc).__name__}: {exc}"}
                    try:
                        catalog = _load_official_catalog(force_remote=False)
                        res["latestExtensionVersion"] = str(catalog.get("extension_version") or "")
                        res["latestHostVersion"] = str(catalog.get("host_version") or "")
                        upd_status = _compute_update_status(force_remote=False, timeout=2.5)
                        host_upd = upd_status.get("host") or {}
                        res["hostOutdated"] = bool(host_upd.get("updateAvailable"))
                        diff_files = [str(f).lower() for f in (host_upd.get("diffFiles") or [])]
                        res["bellowsOutdated"] = bool(
                            res.get("bellowsInstalled") and any("bellows" in f for f in diff_files)
                        )
                    except Exception as upd_exc:
                        log(f"[Storage] Version status check skipped: {upd_exc}")
                    if rid:
                        res["requestId"] = rid
                    try:
                        send_message(res)
                    except Exception:
                        pass
                threading.Thread(target=_run_storage_info, daemon=True).start()
                continue

            # ------------------------------------------------------------------
            # FvF Bellows (Local Bespoke Classifier Forge)
            # ------------------------------------------------------------------
            elif mtype == 'bellowsPreflight':
                req_id = msg.get('requestId')
                def _run_bellows_preflight(rid=req_id):
                    try:
                        send_message(bellows_preflight(BaseClassifier.get_system_memory_info(), rid))
                    except Exception as exc:
                        log(f"[Bellows] Preflight error: {exc}")
                        err_resp = {'ok': False, 'error': str(exc)}
                        if rid:
                            err_resp['requestId'] = rid
                        send_message(err_resp)
                threading.Thread(target=_run_bellows_preflight, daemon=True).start()
                continue

            elif mtype == 'bellowsCheckEthics':
                req_id = msg.get('requestId')
                threading.Thread(
                    target=lambda m=msg, r=req_id: send_message(bellows_check_ethics(m, send_message, r)),
                    daemon=True,
                ).start()
                continue

            elif mtype == 'bellowsPrepareSession':
                req_id = msg.get('requestId')
                threading.Thread(
                    target=lambda m=msg, r=req_id: send_message(bellows_prepare_session(m, send_message, r)),
                    daemon=True,
                ).start()
                continue

            elif mtype == 'bellowsAddSamples':
                req_id = msg.get('requestId')
                send_message(bellows_add_samples(msg, req_id))
                continue

            elif mtype == 'bellowsRemoveSample':
                req_id = msg.get('requestId')
                send_message(bellows_remove_sample(msg, req_id))
                continue

            elif mtype == 'bellowsStartTraining':
                req_id = msg.get('requestId')
                def _pause_and_unload():
                    priority_engine.cancel_all()
                    memory_manager.unload_all()
                send_message(bellows_start_training(msg, _pause_and_unload, req_id))
                continue

            elif mtype == 'bellowsGetStatus':
                req_id = msg.get('requestId')
                def _on_finished():
                    get_registry().discover_classifiers(force=True)
                send_message(bellows_get_status(msg, _on_finished, req_id))
                continue

            elif mtype == 'bellowsStopTraining':
                req_id = msg.get('requestId')
                send_message(bellows_stop_training(msg, req_id))
                continue

            elif mtype == 'bellowsCleanupStorage':
                req_id = msg.get('requestId')
                send_message(bellows_cleanup_storage(msg, req_id))
                continue

            elif mtype == 'cancelJob':
                job_key = msg.get('jobId') or msg.get('requestId')
                if job_key == 'ALL':
                    priority_engine.cancel_all()
                if bool(msg.get('unloadModels', False)):
                    memory_manager.unload_all()
                send_message({
                    'ok': True,
                    'type': 'jobCancelled',
                    'jobId': job_key or 'ALL',
                    'timestamp': int(time.time() * 1000),
                })
                continue

            elif mtype == 'cacheReportedClassifications':
                req_id = msg.get('requestId')
                raw_items = msg.get('items') or []
                cached_count = 0
                if isinstance(raw_items, list):
                    for entry in raw_items:
                        if not isinstance(entry, dict):
                            continue
                        mod = 'text' if entry.get('modality') == 'text' else 'image'
                        raw_item_ids = entry.get('itemIds') if isinstance(entry.get('itemIds'), list) else []
                        primary_id = str(entry.get('itemId') or '').strip()
                        if primary_id and primary_id not in raw_item_ids:
                            raw_item_ids = [primary_id] + list(raw_item_ids)
                        item_ids = [str(x).strip() for x in raw_item_ids if x]
                        fallback_id = item_ids[0] if item_ids else ''
                        raw_specs = entry.get('classifierSpecs') if isinstance(entry.get('classifierSpecs'), list) else []
                        cache_cids: List[str] = []
                        for spec in raw_specs:
                            if not isinstance(spec, dict):
                                continue
                            cid = str(spec.get('id') or '').strip()
                            if not cid:
                                continue
                            c_args = spec.get('args') if isinstance(spec.get('args'), dict) else None
                            formatted = make_classifier_cache_id(cid, c_args)
                            if formatted not in cache_cids:
                                cache_cids.append(formatted)
                            if cid not in cache_cids:
                                cache_cids.append(cid)
                        for extra_cid in (entry.get('classifierIds') or []):
                            ec = str(extra_cid or '').strip()
                            if ec and ec not in cache_cids:
                                cache_cids.append(ec)
                        if not cache_cids:
                            continue

                        reported_lbl = 1 if int(entry.get('reportedLabel') or 0) == 1 else 0
                        score_val = 1.0 if reported_lbl == 1 else 0.0
                        disp_label = str(entry.get('displayLabel') or ('AI generated' if reported_lbl == 1 else 'Human')).strip()
                        mod_name = str(entry.get('modelName') or disp_label).strip()

                        content_hash = ''
                        if mod == 'text':
                            txt = entry.get('text')
                            if isinstance(txt, str) and txt.strip():
                                content_hash = ContentCache.compute_content_hash('text', txt, fallback_id=fallback_id)
                        else:
                            img_data = entry.get('sanitizedDataUrl')
                            if isinstance(img_data, str) and img_data.startswith('data:'):
                                _, raw_bytes, _ = decode_image_payload(img_data)
                                content_hash = ContentCache.compute_content_hash('image', raw_bytes if raw_bytes else img_data, fallback_id=fallback_id)
                        if not content_hash:
                            content_hash = ContentCache.compute_content_hash(mod, '', fallback_id=fallback_id)

                        written = content_cache.set_reported_classification(
                            content_hash=content_hash,
                            classifier_ids=cache_cids,
                            score=score_val,
                            label=disp_label,
                            model_name=mod_name,
                            item_ids=item_ids,
                        )
                        if written > 0:
                            cached_count += 1
                send_message({
                    'ok': True,
                    'type': 'reportedClassificationsCached',
                    'requestId': req_id,
                    'cached': cached_count,
                    'size': content_cache.size(),
                    'timestamp': int(time.time() * 1000),
                })
                continue

            elif mtype == 'clearCache':
                content_cache.clear()
                send_message({
                    'ok': True,
                    'type': 'cacheCleared',
                    'timestamp': int(time.time() * 1000),
                })
                continue

            elif mtype == 'getCacheStats':
                send_message({
                    'ok': True,
                    'type': 'cacheStats',
                    'size': content_cache.size(),
                    'maxSize': MAX_CACHE_SIZE,
                    'loadedModels': memory_manager.get_loaded_models(),
                    'systemMemory': BaseClassifier.get_system_memory_info(),
                    'timestamp': int(time.time() * 1000),
                })
                continue

            elif mtype == 'openClassifiersFolder':
                req_id = msg.get('requestId')
                try:
                    import subprocess
                    classifiers_dir = (Path(__file__).resolve().parent / 'classifiers').resolve()
                    classifiers_dir.mkdir(parents=True, exist_ok=True)
                    if sys.platform == 'win32':
                        os.startfile(str(classifiers_dir))
                    elif sys.platform == 'darwin':
                        subprocess.Popen(['open', str(classifiers_dir)])
                    else:
                        subprocess.Popen(['xdg-open', str(classifiers_dir)])
                    resp = {
                        'ok': True,
                        'type': 'openClassifiersFolderResult',
                        'path': str(classifiers_dir),
                    }
                except Exception as exc:
                    resp = {
                        'ok': False,
                        'type': 'openClassifiersFolderResult',
                        'error': str(exc),
                    }
                if req_id:
                    resp['requestId'] = req_id
                send_message(resp)
                continue

            else:
                log(f"[Main] Unknown message type: {mtype}")
                send_message({'ok': False, 'error': f'Unknown type: {mtype}'})

        except Exception as e:
            log(f"[Main] Exception in main loop: {e}")
            import traceback
            log(traceback.format_exc())


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        log(f"[Error] Uncaught exception: {e}")
        import traceback
        log(traceback.format_exc())
