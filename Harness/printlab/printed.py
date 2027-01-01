"""Manual print-completion checkboxes stored separately from project/CAD metadata."""
from __future__ import annotations

import re
from pathlib import Path

from . import core

GROUPS = ("projects", "plates", "revisions", "prints")


def _path() -> Path:
    return core.safe_path(core.ROOT, "Library/References/printed.json", require_file=False)


def read() -> dict:
    data = core.read_json(_path(), {"schema_version": 1, "updated_at": None})
    if not isinstance(data, dict) or data.get("schema_version") != 1:
        raise core.WorkflowError("Invalid printed registry schema")
    for group in GROUPS:
        values = data.get(group, [])
        if not isinstance(values, list) or not all(isinstance(v, str) for v in values):
            raise core.WorkflowError(f"Invalid printed list: {group}")
        data[group] = sorted(set(values))
    return data


def is_project_printed(data: dict, pid: str) -> bool:
    return pid in data.get("projects", ())


def is_plate_printed(data: dict, pid: str, relative_path: str) -> bool:
    return f"{pid}:{relative_path}" in data.get("plates", ())


def is_revision_printed(data: dict, pid: str, revision: str) -> bool:
    return f"{pid}:{revision}" in data.get("revisions", ())


def validate_key(kind: str, key: str) -> tuple[str | None, str]:
    """Validate checkbox target key and return (project_id_or_None, normalized_key)."""
    if kind == "project":
        if not re.fullmatch(r"P[0-9]{3,}", key):
            raise core.WorkflowError("Invalid project key")
        return key, key
    if kind == "revision":
        if not re.fullmatch(r"P[0-9]{3,}:v[0-9]+", key):
            raise core.WorkflowError("Invalid revision key")
        return key.split(":", 1)[0], key
    if kind == "plate":
        if ":" not in key:
            raise core.WorkflowError("Invalid plate key")
        pid, rel = key.split(":", 1)
        if not re.fullmatch(r"P[0-9]{3,}", pid):
            raise core.WorkflowError("Invalid plate project ID")
        if "\x00" in rel or ".." in Path(rel).parts or not rel.startswith("Print/CrealityHi/") or not rel.lower().endswith(".3mf"):
            raise core.WorkflowError("Invalid plate relative path")
        return pid, f"{pid}:{rel}"
    if kind == "print":
        if not key or len(key) > 128 or not key.isprintable() or re.search(r"\s", key):
            raise core.WorkflowError("Invalid print key")
        return None, key
    raise core.WorkflowError(f"Unsupported printed kind: {kind}")


def update(kind: str, key: str, value: bool) -> dict:
    _, normalized = validate_key(kind, key)
    group = kind + "s"
    if group not in GROUPS:
        raise core.WorkflowError(f"Unsupported printed kind: {kind}")
    with core.lock("printed"):
        data = read()
        keys = set(data[group])
        (keys.add if value else keys.discard)(normalized)
        data[group] = sorted(keys)
        data["updated_at"] = core.now()
        core.write_json(_path(), data)
        return data
