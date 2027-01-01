"""GitHub Release auto-updater for PrintLab Creality & SolidCraft Edition.

Strict security & integrity guarantees:
  - Queries ONLY https://api.github.com/repos/LampKeeper2026/PrintLabFork-for-Creality/releases/latest
  - Accepts installer downloads ONLY from https://github.com/LampKeeper2026/PrintLabFork-for-Creality/releases/download/
  - Verifies SHA-256 against SHA256SUMS.txt asset (or GitHub API asset digest) before executing
  - Never silently replaces files mid-print; user explicitly triggers install
  - Installer preserves Project/, Runtime/config.json, Library/, Context/
"""
from __future__ import annotations

import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from typing import Any
from urllib.parse import urlparse

import httpx

from . import __version__

GITHUB_REPO = "LampKeeper2026/PrintLabFork-for-Creality"
LATEST_API_URL = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
ALLOWED_DOWNLOAD_PREFIX = f"https://github.com/{GITHUB_REPO}/releases/download/"
INSTALLER_PATTERN = re.compile(r"^PrintLab-.*Setup.*\.exe$", re.I)


def parse_semver(tag: str) -> tuple[int, ...]:
    nums = [int(x) for x in re.findall(r"\d+", str(tag or "").lstrip("vV").split("-")[0])]
    while len(nums) < 3:
        nums.append(0)
    return tuple(nums[:3])


def _is_safe_download_url(url: str) -> bool:
    if not isinstance(url, str):
        return False
    parsed = urlparse(url)
    return (
        parsed.scheme == "https"
        and parsed.netloc.lower() == "github.com"
        and url.startswith(ALLOWED_DOWNLOAD_PREFIX)
    )


def _fetch_expected_sha256(sums_url: str, asset_name: str, timeout: float = 10.0) -> str | None:
    if not _is_safe_download_url(sums_url):
        return None
    r = httpx.get(sums_url, timeout=timeout, follow_redirects=True)
    if r.status_code != 200:
        return None
    for line in r.text.splitlines():
        parts = line.strip().split()
        if len(parts) >= 2:
            digest, name = parts[0].lower(), parts[1].lstrip("*").strip()
            if name == asset_name and re.fullmatch(r"[0-9a-f]{64}", digest):
                return digest
    return None


def check_for_updates(timeout: float = 8.0) -> dict[str, Any]:
    """Read-only check against GitHub Releases latest endpoint."""
    current = __version__
    try:
        r = httpx.get(
            LATEST_API_URL,
            headers={"Accept": "application/vnd.github+json", "User-Agent": f"PrintLab/{current}"},
            timeout=timeout,
            follow_redirects=False,
        )
        if r.status_code == 404:
            return {
                "ok": True,
                "current_version": current,
                "latest_version": current,
                "update_available": False,
                "note": "No published releases yet.",
            }
        if r.status_code != 200:
            return {
                "ok": False,
                "current_version": current,
                "update_available": False,
                "error": f"GitHub API HTTP {r.status_code}",
            }
        rel = r.json()
    except (httpx.HTTPError, ValueError) as exc:
        return {
            "ok": False,
            "current_version": current,
            "update_available": False,
            "error": type(exc).__name__,
        }

    tag = str(rel.get("tag_name") or "").strip()
    latest = tag.lstrip("vV")
    update_available = bool(tag) and parse_semver(latest) > parse_semver(current)

    assets = rel.get("assets") or []
    installer_asset = None
    sums_asset = None
    for a in assets:
        if not isinstance(a, dict):
            continue
        name = str(a.get("name") or "")
        url = str(a.get("browser_download_url") or "")
        if not _is_safe_download_url(url):
            continue
        if INSTALLER_PATTERN.match(name) and installer_asset is None:
            installer_asset = {
                "name": name,
                "url": url,
                "size": int(a.get("size") or 0),
                "digest": a.get("digest"),
            }
        elif name.upper() == "SHA256SUMS.TXT":
            sums_asset = {"name": name, "url": url}

    return {
        "ok": True,
        "current_version": current,
        "latest_version": latest or current,
        "tag_name": tag,
        "update_available": update_available and installer_asset is not None,
        "has_newer_tag": update_available,
        "release_url": str(rel.get("html_url") or f"https://github.com/{GITHUB_REPO}/releases/latest"),
        "release_notes": str(rel.get("body") or "")[:4000],
        "published_at": rel.get("published_at"),
        "installer": installer_asset,
        "sha256_url": sums_asset["url"] if sums_asset else None,
    }


def download_and_launch_installer(info: dict[str, Any] | None = None, *, silent: bool = False) -> dict[str, Any]:
    """Download latest verified Windows installer and launch it (never skips SHA-256 verification)."""
    if sys.platform != "win32":
        raise RuntimeError("Auto-installer update is supported on Windows only.")
    check = info or check_for_updates()
    if not check.get("ok"):
        raise RuntimeError(check.get("error") or "Update check failed")
    if not check.get("update_available") or not check.get("installer"):
        raise RuntimeError("No newer Windows installer release is available.")

    inst = check["installer"]
    url = str(inst["url"])
    name = Path(str(inst["name"])).name
    if not _is_safe_download_url(url) or not INSTALLER_PATTERN.match(name):
        raise RuntimeError("Refusing to download installer from unexpected URL or filename.")

    # Resolve expected SHA-256 (SHA256SUMS.txt or GitHub API digest field)
    expected_sha = None
    if check.get("sha256_url"):
        expected_sha = _fetch_expected_sha256(check["sha256_url"], name)
    if not expected_sha and isinstance(inst.get("digest"), str) and inst["digest"].startswith("sha256:"):
        cand = inst["digest"].split(":", 1)[1].strip().lower()
        if re.fullmatch(r"[0-9a-f]{64}", cand):
            expected_sha = cand
    if not expected_sha:
        raise RuntimeError("Refusing to execute update without verified SHA-256 checksum (missing SHA256SUMS.txt).")

    dl_dir = Path(tempfile.gettempdir()) / "PrintLabUpdate"
    dl_dir.mkdir(parents=True, exist_ok=True)
    target = dl_dir / name

    h = hashlib.sha256()
    with httpx.stream("GET", url, timeout=180.0, follow_redirects=True) as resp:
        if resp.status_code != 200:
            raise RuntimeError(f"Installer download failed (HTTP {resp.status_code})")
        with target.open("wb") as fh:
            for chunk in resp.iter_bytes(chunk_size=1 << 16):
                fh.write(chunk)
                h.update(chunk)

    actual_sha = h.hexdigest().lower()
    if actual_sha != expected_sha:
        try:
            target.unlink(missing_ok=True)
        except OSError:
            pass
        raise RuntimeError(f"SHA-256 verification failed! Expected {expected_sha[:12]}…, got {actual_sha[:12]}…")

    args = [str(target)]
    if silent:
        args.extend(["/SILENT", "/CLOSEAPPLICATIONS", "/RESTARTAPPLICATIONS", "/NORESTART"])
    else:
        args.extend(["/CLOSEAPPLICATIONS", "/RESTARTAPPLICATIONS", "/NORESTART"])
    subprocess.Popen(args, close_fds=True)

    return {
        "launched": True,
        "version": check.get("latest_version"),
        "installer_path": str(target),
        "sha256": actual_sha,
    }
