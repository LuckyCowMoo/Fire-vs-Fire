"""Content-addressed RAM cache and weighted ensemble result builder."""

from __future__ import annotations

import hashlib
import json
import threading
import time
from collections import OrderedDict
from typing import Any, Dict, List, Optional, Set, Tuple

classification_cache: Dict[Any, Any] = {}
MAX_CACHE_SIZE = 10000


def make_classifier_cache_id(classifier_id: str, clf_args: Optional[Dict[str, Any]] = None) -> str:
    """Build deterministic cache key for a classifier ID paired with runtime arguments."""
    if not isinstance(clf_args, dict) or not clf_args:
        return classifier_id
    return f"{classifier_id}|{json.dumps(clf_args, sort_keys=True, separators=(',', ':'))}"


class ContentCache:
    """Thread-safe in-memory LRU cache keyed by (content_hash, classifier_id)."""

    def __init__(self, max_entries: int = 10000):
        self.max_entries = max_entries
        self._lock = threading.Lock()
        self._by_hash: "OrderedDict[Tuple[str, str], Dict[str, Any]]" = OrderedDict()
        self._item_to_hash: "OrderedDict[str, str]" = OrderedDict()
        self._item_overrides: "OrderedDict[Tuple[str, str], Dict[str, Any]]" = OrderedDict()

    @staticmethod
    def compute_content_hash(modality: str, raw_bytes_or_text: Any, fallback_id: str = "") -> str:
        h = hashlib.sha256()
        h.update(modality.encode("utf-8", errors="ignore"))
        h.update(b":")
        if isinstance(raw_bytes_or_text, bytes):
            h.update(raw_bytes_or_text)
        elif isinstance(raw_bytes_or_text, str) and raw_bytes_or_text:
            h.update(raw_bytes_or_text.encode("utf-8", errors="ignore"))
        else:
            h.update(fallback_id.encode("utf-8", errors="ignore"))
        return h.hexdigest()

    def register_item_hash(self, item_id: str, content_hash: str) -> None:
        if not item_id or not content_hash:
            return
        with self._lock:
            self._item_to_hash[item_id] = content_hash
            self._item_to_hash.move_to_end(item_id)
            while len(self._item_to_hash) > self.max_entries * 2:
                self._item_to_hash.popitem(last=False)

    def get_classifier_score(
        self, content_hash: str, classifier_id: str, item_id: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        with self._lock:
            if item_id:
                ov_key = (item_id, classifier_id)
                if ov_key in self._item_overrides:
                    self._item_overrides.move_to_end(ov_key)
                    return self._item_overrides[ov_key]
            key = (content_hash, classifier_id)
            if key in self._by_hash:
                self._by_hash.move_to_end(key)
                return self._by_hash[key]
            if item_id and item_id in self._item_to_hash:
                mapped_hash = self._item_to_hash[item_id]
                alt_key = (mapped_hash, classifier_id)
                if alt_key in self._by_hash:
                    self._by_hash.move_to_end(alt_key)
                    return self._by_hash[alt_key]
        return None

    def set_classifier_score(
        self,
        content_hash: str,
        classifier_id: str,
        score: float,
        label: str,
        model_name: str = "",
        item_id: Optional[str] = None,
    ) -> None:
        if score < 0:
            return
        with self._lock:
            entry = {
                "score": round(float(score), 4),
                "label": label or "AI generated",
                "model_name": model_name or classifier_id,
                "timestamp": time.time(),
            }
            key = (content_hash, classifier_id)
            self._by_hash[key] = entry
            self._by_hash.move_to_end(key)
            if item_id:
                self._item_to_hash[item_id] = content_hash
                self._item_to_hash.move_to_end(item_id)
            while len(self._by_hash) > self.max_entries:
                self._by_hash.popitem(last=False)

    def set_reported_classification(
        self,
        content_hash: str,
        classifier_ids: List[str],
        score: float,
        label: str,
        model_name: str = "",
        item_ids: Optional[List[str]] = None,
    ) -> int:
        if score < 0 or not classifier_ids:
            return 0
        written = 0
        clean_item_ids = [str(iid) for iid in (item_ids or []) if iid]
        with self._lock:
            for cid in classifier_ids:
                if not cid:
                    continue
                entry = {
                    "score": round(float(score), 4),
                    "label": label or "AI generated",
                    "model_name": model_name or cid,
                    "timestamp": time.time(),
                    "reported": True,
                }
                key = (content_hash, cid)
                self._by_hash[key] = entry
                self._by_hash.move_to_end(key)
                while len(self._by_hash) > self.max_entries:
                    self._by_hash.popitem(last=False)
                for iid in clean_item_ids:
                    ov_key = (iid, cid)
                    self._item_overrides[ov_key] = entry
                    self._item_overrides.move_to_end(ov_key)
                    while len(self._item_overrides) > self.max_entries:
                        self._item_overrides.popitem(last=False)
                written += 1
            for iid in clean_item_ids:
                self._item_to_hash[iid] = content_hash
                self._item_to_hash.move_to_end(iid)
            while len(self._item_to_hash) > self.max_entries * 2:
                self._item_to_hash.popitem(last=False)
        return written

    def evaluate_ensembles_from_cache(
        self,
        content_hash: str,
        ensembles: List[Dict[str, Any]],
        item_id: Optional[str] = None,
    ) -> Tuple[bool, List[Dict[str, Any]], Set[str]]:
        """Check if all classifiers required across `ensembles` are already in cache."""
        missing: Set[str] = set()
        cached_per_clf: Dict[str, Dict[str, Any]] = {}

        for ens in ensembles:
            clf_ids = ens.get("classifiers") or []
            if isinstance(clf_ids, str):
                clf_ids = [clf_ids]
            ens_args = ens.get("classifierArgs") if isinstance(ens.get("classifierArgs"), dict) else {}
            for cid in clf_ids:
                raw_args = ens_args.get(cid) if isinstance(ens_args.get(cid), dict) else None
                cache_cid = make_classifier_cache_id(cid, raw_args)
                if cache_cid in cached_per_clf:
                    continue
                hit = self.get_classifier_score(content_hash, cache_cid, item_id=item_id)
                if hit is not None:
                    cached_per_clf[cache_cid] = hit
                else:
                    missing.add(cache_cid)

        if missing:
            return False, [], missing

        ensemble_results = build_ensemble_results(ensembles, cached_per_clf, duration_ms=0, cached=True)
        return True, ensemble_results, set()

    def clear_classifier(self, classifier_id: str) -> None:
        if not classifier_id:
            return
        norm_target = classifier_id.replace("_", "")
        prefix = f"{classifier_id}|"
        norm_prefix = f"{norm_target}|"
        with self._lock:
            to_delete = [
                k
                for k in self._by_hash.keys()
                if (
                    k[1] == classifier_id
                    or k[1].startswith(prefix)
                    or k[1].replace("_", "") == norm_target
                    or k[1].replace("_", "").startswith(norm_prefix)
                )
            ]
            for k in to_delete:
                self._by_hash.pop(k, None)
            ov_delete = [
                k
                for k in self._item_overrides.keys()
                if (
                    k[1] == classifier_id
                    or k[1].startswith(prefix)
                    or k[1].replace("_", "") == norm_target
                    or k[1].replace("_", "").startswith(norm_prefix)
                )
            ]
            for k in ov_delete:
                self._item_overrides.pop(k, None)

    def clear(self) -> None:
        with self._lock:
            self._by_hash.clear()
            self._item_to_hash.clear()
            self._item_overrides.clear()
            classification_cache.clear()

    def size(self) -> int:
        with self._lock:
            return len(self._by_hash)


def build_ensemble_results(
    ensembles: List[Dict[str, Any]],
    clf_scores: Dict[str, Dict[str, Any]],
    duration_ms: int = 0,
    cached: bool = False,
) -> List[Dict[str, Any]]:
    """Compute weighted ensemble results from per-classifier score dicts."""
    out: List[Dict[str, Any]] = []
    for ens in ensembles:
        ens_id = ens.get("id") or "default_ensemble"
        clf_ids = ens.get("classifiers") or []
        if isinstance(clf_ids, str):
            clf_ids = [clf_ids]
        raw_weights = ens.get("weights")
        if not raw_weights or not isinstance(raw_weights, list) or len(raw_weights) != len(clf_ids):
            weights = [1.0 / max(1, len(clf_ids))] * len(clf_ids)
        else:
            weights = [float(w) if isinstance(w, (int, float)) and w >= 0 else 1.0 for w in raw_weights]

        valid_scores: List[float] = []
        valid_weights: List[float] = []
        classifier_details: Dict[str, Any] = {}
        classifier_labels: List[str] = []

        ens_args = ens.get("classifierArgs") if isinstance(ens.get("classifierArgs"), dict) else {}
        for cid, w in zip(clf_ids, weights):
            raw_args = ens_args.get(cid) if isinstance(ens_args.get(cid), dict) else None
            cache_cid = make_classifier_cache_id(cid, raw_args)
            info = clf_scores.get(cache_cid) or clf_scores.get(cid)
            if not info:
                continue
            sc = float(info.get("score", -1.0))
            lbl = info.get("label") or "AI generated"
            if sc >= 0.0:
                valid_scores.append(sc)
                valid_weights.append(w)
                classifier_details[cid] = {
                    "score": round(sc, 4),
                    "label": lbl,
                }
                if lbl:
                    classifier_labels.append(lbl)

        if valid_scores:
            w_sum = sum(valid_weights)
            if w_sum > 0:
                avg_score = sum(s * (w / w_sum) for s, w in zip(valid_scores, valid_weights))
            else:
                avg_score = sum(valid_scores) / len(valid_scores)
            label = "ai" if avg_score >= 0.5 else "real"
            display_label = next(
                (name for name in classifier_labels if name and name != "AI generated"),
                (classifier_labels[0] if classifier_labels else "AI generated"),
            )
            out.append({
                "ensembleId": ens_id,
                "score": round(avg_score, 4),
                "label": label,
                "display_label": display_label,
                "classifiers": classifier_details,
                "model": ",".join(clf_ids),
                "durationMs": duration_ms,
                "cached": cached,
            })
        else:
            out.append({
                "ensembleId": ens_id,
                "score": 0.5,
                "label": "uncertain",
                "display_label": "AI generated",
                "classifiers": {},
                "model": ",".join(clf_ids),
                "durationMs": duration_ms,
                "cached": cached,
                "notes": "classifier_unavailable",
            })
    return out
