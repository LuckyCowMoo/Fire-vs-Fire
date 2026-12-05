"""Native Messaging binary framing, logging, chunked packet reassembly, and payload decoding."""

from __future__ import annotations

import base64
import json
import os
import struct
import sys
import tempfile
import threading
import time
import urllib.parse
from io import BytesIO
from pathlib import Path
from typing import Any, Dict, Optional, Tuple
from PIL import Image

LOG_FILE_LOCAL = Path(__file__).resolve().parent / "native_host.log"
LOG_FILE_ROOT = Path(__file__).resolve().parent.parent / "native_host_v2.log"
LOG_FILE_TEMP = Path(tempfile.gettempdir()) / "native_host_v2.log"

_log_lock = threading.Lock()


def log(msg: str) -> None:
    """Append a timestamped diagnostic message to the native host log files."""
    formatted = f"[{time.strftime('%H:%M:%S')}] {msg}\n"
    with _log_lock:
        for p in (LOG_FILE_LOCAL, LOG_FILE_ROOT, LOG_FILE_TEMP):
            try:
                with open(p, "a", encoding="utf-8") as f:
                    f.write(formatted)
                    f.flush()
            except Exception:
                pass


# Preserve raw OS fd 1 exclusively for binary Native Messaging frames, and redirect
# stdout to stderr so third-party C++ libs/subprocesses cannot corrupt protocol framing.
try:
    _native_stdout_fd = os.dup(1)
    os.dup2(2, 1)
    _raw_stdout = os.fdopen(_native_stdout_fd, "wb", closefd=False)
except OSError:
    _raw_stdout = sys.stdout.buffer
sys.stdout = sys.stderr

_stdout_lock = threading.Lock()
_packet_seq = 0
MAX_SINGLE_FRAME_BYTES = 650 * 1024
MAX_HOST_PACKET_CHUNK_CHARS = 450 * 1024


def read_message() -> Optional[Dict[str, Any]]:
    """Read a length-prefixed JSON frame from stdin."""
    raw_length = sys.stdin.buffer.read(4)
    if not raw_length or len(raw_length) < 4:
        return None
    message_length = struct.unpack("<I", raw_length)[0]

    chunks = []
    bytes_read = 0
    while bytes_read < message_length:
        to_read = min(message_length - bytes_read, 65536)
        chunk = sys.stdin.buffer.read(to_read)
        if not chunk:
            break
        chunks.append(chunk)
        bytes_read += len(chunk)

    if bytes_read < message_length:
        log(f"[Native] Incomplete message read: expected {message_length}, got {bytes_read}")
        return None

    raw_message = b"".join(chunks).decode("utf-8")
    return json.loads(raw_message)


def send_message(message: Dict[str, Any]) -> None:
    """Write a length-prefixed JSON frame, chunking oversized payloads under the 1 MB Native Messaging limit."""
    global _packet_seq
    raw_str = json.dumps(message, separators=(",", ":"))
    encoded = raw_str.encode("utf-8")
    if len(encoded) < MAX_SINGLE_FRAME_BYTES:
        with _stdout_lock:
            _raw_stdout.write(struct.pack("<I", len(encoded)))
            _raw_stdout.write(encoded)
            _raw_stdout.flush()
        return

    total_packets = max(1, (len(raw_str) + MAX_HOST_PACKET_CHUNK_CHARS - 1) // MAX_HOST_PACKET_CHUNK_CHARS)
    req_id = message.get("requestId") if isinstance(message, dict) else None
    with _stdout_lock:
        _packet_seq += 1
        packet_group_id = f"resp-{int(time.time() * 1000)}-{_packet_seq}"
        for pkt_idx in range(total_packets):
            start = pkt_idx * MAX_HOST_PACKET_CHUNK_CHARS
            chunk = raw_str[start:start + MAX_HOST_PACKET_CHUNK_CHARS]
            pkt_bytes = json.dumps(
                {
                    "type": "nativeResponsePacket",
                    "packetGroupId": packet_group_id,
                    "packetIndex": pkt_idx,
                    "totalPackets": total_packets,
                    "requestId": req_id,
                    "dataChunk": chunk,
                },
                separators=(",", ":"),
            ).encode("utf-8")
            _raw_stdout.write(struct.pack("<I", len(pkt_bytes)))
            _raw_stdout.write(pkt_bytes)
        _raw_stdout.flush()


class PacketAssembler:
    """Reassembles single items split across multiple packets (`submitItemPacket`)."""

    def __init__(self, ttl_seconds: int = 120, max_item_bytes: int = 50 * 1024 * 1024):
        self.ttl_seconds = ttl_seconds
        self.max_item_bytes = max_item_bytes
        self._lock = threading.Lock()
        self._assemblies: Dict[str, Dict[str, Any]] = {}

    def _cleanup_unlocked(self) -> None:
        now = time.time()
        expired = [k for k, v in self._assemblies.items() if now - v["created_at"] > self.ttl_seconds]
        for k in expired:
            self._assemblies.pop(k, None)

    def add_packet(self, msg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Add a packet from a `submitItemPacket` message; return full item dict when complete."""
        packet_id = (
            msg.get("packetGroupId")
            or f"{msg.get('sourceId', 'local')}:{msg.get('pageId', '')}:{msg.get('itemId', '')}"
        )
        packet_index = int(msg.get("packetIndex", 0))
        total_packets = int(msg.get("totalPackets", 1))
        data_chunk = msg.get("dataChunk") or ""

        if total_packets <= 1:
            assembled = dict(msg)
            assembled["data"] = data_chunk or msg.get("data") or msg.get("url") or msg.get("text") or ""
            return assembled

        with self._lock:
            self._cleanup_unlocked()
            entry = self._assemblies.get(packet_id)
            if entry is None:
                entry = {
                    "created_at": time.time(),
                    "total_packets": total_packets,
                    "chunks": {},
                    "bytes": 0,
                    "meta": None,
                }
                self._assemblies[packet_id] = entry

            if total_packets > 0:
                entry["total_packets"] = total_packets

            if packet_index not in entry["chunks"]:
                chunk_len = len(data_chunk)
                if entry["bytes"] + chunk_len > self.max_item_bytes:
                    log(f"[PacketAssembler] Item {packet_id} exceeded max size ({self.max_item_bytes} bytes); dropping")
                    self._assemblies.pop(packet_id, None)
                    return None
                entry["chunks"][packet_index] = data_chunk
                entry["bytes"] += chunk_len

            if entry["meta"] is None and (msg.get("itemId") or msg.get("modality") or msg.get("model")):
                meta = dict(msg)
                meta.pop("dataChunk", None)
                entry["meta"] = meta
            elif entry["meta"] is not None:
                if msg.get("model") and not entry["meta"].get("model"):
                    entry["meta"]["model"] = msg.get("model")
                if msg.get("aspectRatio") is not None and entry["meta"].get("aspectRatio") is None:
                    entry["meta"]["aspectRatio"] = msg.get("aspectRatio")

            if len(entry["chunks"]) >= entry["total_packets"]:
                full_data = "".join(entry["chunks"].get(i, "") for i in range(entry["total_packets"]))
                result = dict(entry["meta"] or msg)
                result["data"] = full_data
                self._assemblies.pop(packet_id, None)
                return result

        return None

    @staticmethod
    def _matches_context_unlocked(
        meta: Dict[str, Any],
        source_id: Optional[str] = None,
        tab_id: Optional[Any] = None,
        page_id: Optional[str] = None,
    ) -> bool:
        if page_id:
            return meta.get("pageId") == page_id
        if tab_id is not None and meta.get("tabId") == tab_id:
            return not source_id or meta.get("sourceId") == source_id
        return False

    def drop_context(
        self, source_id: Optional[str] = None, tab_id: Optional[Any] = None, page_id: Optional[str] = None
    ) -> int:
        dropped = 0
        with self._lock:
            to_remove = [
                k for k, v in self._assemblies.items()
                if self._matches_context_unlocked(v.get("meta") or {}, source_id, tab_id, page_id)
            ]
            for k in to_remove:
                self._assemblies.pop(k, None)
                dropped += 1
        return dropped

    def drop_items(
        self,
        item_ids: Set[str],
        source_id: Optional[str] = None,
        tab_id: Optional[Any] = None,
        page_id: Optional[str] = None,
    ) -> int:
        if not item_ids:
            return 0
        dropped = 0
        with self._lock:
            to_remove = []
            for k, v in self._assemblies.items():
                meta = v.get("meta") or {}
                iid = meta.get("itemId") or meta.get("id")
                if iid in item_ids and self._matches_context_unlocked(meta, source_id, tab_id, page_id):
                    to_remove.append(k)
            for k in to_remove:
                self._assemblies.pop(k, None)
                dropped += 1
        return dropped


def decode_image_payload(data_or_url: str) -> Tuple[Optional[Image.Image], Optional[bytes], Optional[str]]:
    """Decode an image strictly from a `data:` URI or raw base64 string (no network access)."""
    if not data_or_url or not isinstance(data_or_url, str):
        return None, None, "empty_image_payload"
    try:
        if data_or_url.startswith(("http://", "https://")):
            return None, None, "remote_url_fetching_disabled_in_native_host"
        if data_or_url.startswith("data:"):
            header, data_part = data_or_url.split(",", 1)
            if ";base64" in header:
                raw = base64.b64decode(data_part)
            else:
                raw = urllib.parse.unquote_to_bytes(data_part)
        else:
            raw = base64.b64decode(data_or_url)
        img = Image.open(BytesIO(raw)).convert("RGB")
        return img, raw, None
    except Exception as exc:
        return None, None, f"decode_failed: {str(exc)[:60]}"
