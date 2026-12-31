"""Antigravity CLI (`agy`) local bridge for PrintLab.

Locates the Antigravity CLI dynamically without hardcoding personal user paths
and launches interactive sessions safely via argv lists (never shell strings and
never `--dangerously-skip-permissions`).
"""
from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import sys
from typing import Any

from . import core

DOCS_URL = "https://antigravity.google"
MAX_PROMPT_LENGTH = 1000
CREATE_NEW_CONSOLE = 0x00000010


def find_antigravity(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Locate the `agy` CLI executable dynamically without executing it."""
    cfg = cfg if cfg is not None else core.config()
    candidates: list[Path] = []
    configured = cfg.get("antigravity_cli_path")
    if isinstance(configured, str) and configured.strip():
        candidates.append(Path(configured.strip()))

    for name in ("agy", "agy.exe"):
        hit = shutil.which(name)
        if hit:
            candidates.append(Path(hit))

    if sys.platform == "win32":
        local_appdata = os.environ.get("LOCALAPPDATA", "").strip()
        if local_appdata:
            candidates.append(Path(local_appdata) / "agy" / "bin" / "agy.exe")
    else:
        home = Path.home()
        candidates.extend([
            home / ".local" / "bin" / "agy",
            Path("/usr/local/bin/agy"),
            Path("/opt/homebrew/bin/agy"),
        ])

    cli_path = next((str(p) for p in candidates if p.is_file()), None)
    return {
        "available": bool(cli_path),
        "cli_path": cli_path,
        "docs_url": DOCS_URL,
    }


def _require_cli(cfg: dict[str, Any] | None = None) -> str:
    info = find_antigravity(cfg)
    cli_path = info.get("cli_path")
    if not cli_path:
        raise core.WorkflowError(
            f"Antigravity CLI (agy) was not found. Install it from {DOCS_URL}."
        )
    return cli_path


def get_version(cli_path: str | None) -> tuple[str | None, str | None]:
    """Return `(formatted_label, raw_version)` from `agy --version`."""
    if not cli_path or not Path(cli_path).is_file():
        return None, None
    try:
        run = subprocess.run(
            [cli_path, "--version"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=8,
        )
        if run.returncode == 0:
            line = (run.stdout or "").strip().splitlines()
            if line:
                raw = line[0].strip()[:48]
                if raw:
                    label = raw if raw.lower().startswith("agy") else f"agy {raw}"
                    return label[:64], raw
    except (OSError, subprocess.SubprocessError):
        pass
    return None, None


def doctor(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Check Antigravity CLI availability and version (read-only)."""
    info = find_antigravity(cfg)
    version, raw_version = get_version(info.get("cli_path"))
    return {
        "available": bool(info.get("available")),
        "cli_path": info.get("cli_path"),
        "version": version,
        "raw_version": raw_version,
        "docs_url": DOCS_URL,
    }


def launch_antigravity(
    target_dir: Path | None = None,
    *,
    prompt: str | None = None,
    cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Launch an interactive `agy` console scoped to `target_dir`.

    Safety guarantees:
    - Always invokes `subprocess.Popen` with an argv list (`shell=False`).
    - Never passes `--dangerously-skip-permissions`.
    - Validates `prompt` length (max 1000 chars) and rejects NUL bytes.
    """
    cli_path = _require_cli(cfg)
    version, _ = get_version(cli_path)

    resolved_dir = Path(target_dir).resolve() if target_dir is not None else core.ROOT.resolve()
    if not resolved_dir.is_dir():
        raise core.WorkflowError("Target workspace directory does not exist")

    cleaned_prompt: str | None = None
    if prompt is not None:
        if not isinstance(prompt, str):
            raise core.WorkflowError("prompt must be a string")
        if "\x00" in prompt:
            raise core.WorkflowError("prompt must not contain NUL bytes")
        if len(prompt) > MAX_PROMPT_LENGTH:
            raise core.WorkflowError(f"prompt exceeds maximum length of {MAX_PROMPT_LENGTH} characters")
        stripped = prompt.strip()
        if stripped:
            cleaned_prompt = stripped

    args = [cli_path, "--add-dir", str(resolved_dir)]
    if cleaned_prompt is not None:
        args.extend(["--prompt-interactive", cleaned_prompt])

    popen_kwargs: dict[str, Any] = {"cwd": str(resolved_dir)}
    if sys.platform == "win32":
        popen_kwargs["creationflags"] = CREATE_NEW_CONSOLE
    else:
        popen_kwargs["start_new_session"] = True

    subprocess.Popen(args, **popen_kwargs)
    return {
        "opened": True,
        "cli_path": cli_path,
        "version": version,
        "cwd": str(resolved_dir),
        "has_prompt": cleaned_prompt is not None,
        "note": "Antigravity CLI を起動しました。",
    }
