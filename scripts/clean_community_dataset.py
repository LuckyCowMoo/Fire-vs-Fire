"""Strip unneeded metadata columns from LuckyCow/fvf-community-reports.

Removes ``domain``, ``note``, ``timestamp_utc``, ``timestamp``, and ``model_name``
from ``metadata.jsonl`` and every ``reports/**/report.json`` in the Hugging Face
dataset while keeping ``model_id`` and all classification/media columns intact.

Usage:
    python scripts/clean_community_dataset.py --dry-run
    HF_TOKEN=hf_... python scripts/clean_community_dataset.py --apply
"""

from __future__ import annotations

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
from pathlib import Path
import sys
from typing import Dict, List, Optional, Tuple
from urllib.error import HTTPError
from urllib.request import Request, urlopen

DEFAULT_DATASET_REPO = "LuckyCow/fvf-community-reports"
FIELDS_TO_REMOVE = ("domain", "note", "timestamp_utc", "timestamp", "model_name")
COMMIT_BATCH_SIZE = 100
USER_AGENT = "FireVsFire-DatasetCleaner/1.0"


def resolve_hf_token(explicit_token: Optional[str]) -> str:
    """Resolve a Hugging Face token from CLI flag, env vars, or local cache."""
    if explicit_token and explicit_token.strip():
        return explicit_token.strip()
    for env_name in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN", "HUGGINGFACE_TOKEN"):
        val = os.environ.get(env_name, "").strip()
        if val:
            return val
    for token_path in (
        Path.home() / ".cache" / "huggingface" / "token",
        Path.home() / ".huggingface" / "token",
    ):
        if token_path.is_file():
            val = token_path.read_text(encoding="utf-8").strip()
            if val:
                return val
    return ""


def http_get_text(url: str, token: str = "", timeout: float = 15.0) -> str:
    """Fetch UTF-8 text from a URL with optional Bearer auth."""
    headers = {"User-Agent": USER_AGENT}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = Request(url, headers=headers)
    with urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8")


def list_dataset_files(repo: str, token: str = "") -> List[str]:
    """List all repository filenames in the target Hugging Face dataset."""
    api_url = f"https://huggingface.co/api/datasets/{repo}"
    data = json.loads(http_get_text(api_url, token=token))
    return [
        str(entry["rfilename"])
        for entry in (data.get("siblings") or [])
        if isinstance(entry, dict) and entry.get("rfilename")
    ]


def strip_fields(record: dict) -> Tuple[dict, bool]:
    """Return a copy of ``record`` without removed keys and whether any changed."""
    cleaned = {k: v for k, v in record.items() if k not in FIELDS_TO_REMOVE}
    return cleaned, (len(cleaned) != len(record))


def clean_jsonl_content(raw_text: str) -> Tuple[str, int, int]:
    """Strip removed fields from every JSON object line in ``metadata.jsonl``."""
    out_lines: List[str] = []
    total_rows = 0
    modified_rows = 0
    for line in raw_text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        total_rows += 1
        obj = json.loads(stripped)
        cleaned, changed = strip_fields(obj)
        if changed:
            modified_rows += 1
        out_lines.append(json.dumps(cleaned, ensure_ascii=False))
    content = ("\n".join(out_lines) + "\n") if out_lines else ""
    return content, total_rows, modified_rows


def clean_report_json(repo: str, rel_path: str, token: str = "") -> Tuple[str, Optional[str], bool]:
    """Download one ``report.json`` and return cleaned content if modified."""
    url = f"https://huggingface.co/datasets/{repo}/resolve/main/{rel_path}"
    raw_text = http_get_text(url, token=token)
    obj = json.loads(raw_text)
    cleaned, changed = strip_fields(obj)
    if not changed:
        return rel_path, None, False
    return rel_path, json.dumps(cleaned, indent=2, ensure_ascii=False) + "\n", True


def commit_updates(
    repo: str,
    token: str,
    updates: List[Tuple[str, str]],
    create_pr: bool = False,
) -> List[str]:
    """Commit updated text files to Hugging Face Hub via NDJSON commit batches."""
    urls: List[str] = []
    qs = "?create_pr=1" if create_pr else ""
    endpoint = f"https://huggingface.co/api/datasets/{repo}/commit/main{qs}"
    total_batches = (len(updates) + COMMIT_BATCH_SIZE - 1) // COMMIT_BATCH_SIZE

    for idx in range(0, len(updates), COMMIT_BATCH_SIZE):
        batch = updates[idx : idx + COMMIT_BATCH_SIZE]
        batch_num = (idx // COMMIT_BATCH_SIZE) + 1
        summary = (
            "Remove domain, note, timestamp, and model_name columns (keep model_id)"
            if total_batches == 1
            else f"Remove domain, note, timestamp, and model_name columns ({batch_num}/{total_batches})"
        )
        ndjson_lines = [
            json.dumps({
                "key": "header",
                "value": {"summary": summary, "description": "Cleaned metadata columns to keep model_id only."},
            })
        ]
        for rel_path, text_content in batch:
            encoded = base64.b64encode(text_content.encode("utf-8")).decode("ascii")
            ndjson_lines.append(
                json.dumps({
                    "key": "file",
                    "value": {"path": rel_path, "content": encoded, "encoding": "base64"},
                })
            )
        payload = "\n".join(ndjson_lines).encode("utf-8")
        req = Request(
            endpoint,
            data=payload,
            method="POST",
            headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/x-ndjson",
                "User-Agent": USER_AGENT,
            },
        )
        try:
            with urlopen(req, timeout=60.0) as resp:
                body = json.loads(resp.read().decode("utf-8"))
        except HTTPError as exc:
            err_body = exc.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"Hugging Face commit failed (HTTP {exc.code}): {err_body}") from exc
        result_url = body.get("pullRequestUrl") or body.get("commitUrl") or f"https://huggingface.co/datasets/{repo}"
        urls.append(str(result_url))
    return urls


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=DEFAULT_DATASET_REPO, help="Target HF dataset repo")
    parser.add_argument("--token", default="", help="Hugging Face write token")
    parser.add_argument("--apply", action="store_true", help="Commit changes to Hugging Face")
    parser.add_argument("--create-pr", action="store_true", help="Open a PR instead of committing to main")
    args = parser.parse_args()

    token = resolve_hf_token(args.token)
    if args.apply and not token:
        print(
            "Error: Hugging Face write token required for --apply. Set HF_TOKEN or pass --token.",
            file=sys.stderr,
        )
        return 1

    files = list_dataset_files(args.repo, token=token)
    report_paths = [f for f in files if f.startswith("reports/") and f.endswith("/report.json")]
    updates: List[Tuple[str, str]] = []

    if "metadata.jsonl" in files:
        meta_raw = http_get_text(
            f"https://huggingface.co/datasets/{args.repo}/resolve/main/metadata.jsonl",
            token=token,
        )
        cleaned_meta, total_rows, modified_rows = clean_jsonl_content(meta_raw)
        print(f"metadata.jsonl: {modified_rows}/{total_rows} rows require cleanup")
        if modified_rows > 0:
            updates.append(("metadata.jsonl", cleaned_meta))
    else:
        print("metadata.jsonl: not found in dataset")

    modified_reports = 0
    with ThreadPoolExecutor(max_workers=12) as pool:
        futures = [pool.submit(clean_report_json, args.repo, rp, token) for rp in report_paths]
        for fut in as_completed(futures):
            rel_path, cleaned_text, changed = fut.result()
            if changed and cleaned_text is not None:
                modified_reports += 1
                updates.append((rel_path, cleaned_text))

    print(f"report.json files: {modified_reports}/{len(report_paths)} require cleanup")

    if not updates:
        print("Dataset is already clean; nothing to update.")
        return 0

    if not args.apply:
        print(f"Dry run complete. {len(updates)} file(s) would be updated. Re-run with --apply and HF_TOKEN set.")
        return 0

    urls = commit_updates(args.repo, token, updates, create_pr=args.create_pr)
    for url in urls:
        print(f"Committed batch: {url}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
