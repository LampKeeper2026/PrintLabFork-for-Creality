"""Read the latest local model inventory and link external prints without editing history."""
import hashlib
import re
from collections import defaultdict
from pathlib import Path

from . import core, history, prepared, printed as printed_registry, stars, timeline


def _links():
    path = core.safe_path(core.ROOT, "Library/References/adopted-prints.json", require_file=False)
    data = core.read_json(path, {"schema_version": 1, "items": {}})
    if not isinstance(data, dict) or data.get("schema_version") != 1 or not isinstance(data.get("items"), dict):
        raise core.WorkflowError("Invalid adoption registry")
    return path, data


def _events():
    return (r for r in history.view(read_only=True).get("items", []) if r.get("is_print_event") is True)


def _name(event):
    name = " ".join((event.get("name") or "").split())
    name = re.sub(r"^checked-[0-9a-f-]{36}-", "", name, flags=re.I)
    name = re.sub(r"(?:\.gcode)?\.(?:3mf|stl|gcode)$", "", name, flags=re.I).strip()
    name = re.sub(r"_(?:PLA|PETG|TPU|ABS|ASA|PC|PA|NYLON|PVA|HIPS)_(?:\d+d)?(?:\d+h)?(?:\d+m)?(?:\d+s)?$", "", name, flags=re.I).strip()
    name = re.sub(r"\.(?:stl|step|3mf|obj)$", "", name, flags=re.I).strip()
    return name[:120] if re.search(r"\w", name) else "外部打印模型"


def _owner(event, links, projects):
    native = event.get("project_id")
    linked = links.get(event["id"], {}).get("project_id")
    if native in projects:
        return native, False
    if linked in projects:
        return linked, True
    return native or linked or None, bool(linked and not native)


def _manual_entries(printed_state, projects, revisions_by_key, totals, preferences):
    entries = []
    updated_at = printed_state.get("updated_at")
    for pid in printed_state.get("projects", ()):
        proj = projects.get(pid)
        if not proj:
            continue
        cur_rev = proj.get("current_revision")
        rev_row = revisions_by_key.get(f"{pid}:{cur_rev}") if cur_rev else None
        entries.append({
            "id": f"manual-project-{pid}",
            "key": pid,
            "entity_kind": "manual_project",
            "manual_kind": "project",
            "project_id": pid,
            "project_name": proj.get("name") or pid,
            "name": proj.get("name") or pid,
            "revision": cur_rev,
            "cover_url": proj.get("cover_url") or (rev_row or {}).get("cover_url"),
            "summary": proj.get("summary") or "",
            "started_at": updated_at,
            "updated_at": proj.get("updated_at") or updated_at,
            "manual_updated_at": updated_at,
            "captured_print_count": totals.get(pid, 0),
            "filament": proj.get("filament"),
            "starred": pid in preferences.get("projects", ()),
            "manual_printed": True,
        })
    for rev_key in printed_state.get("revisions", ()):
        if ":" not in rev_key:
            continue
        pid, rev = rev_key.split(":", 1)
        proj = projects.get(pid)
        if not proj:
            continue
        rev_row = revisions_by_key.get(rev_key) or {}
        entries.append({
            "id": f"manual-revision-{pid}-{rev}",
            "key": rev_key,
            "entity_kind": "manual_revision",
            "manual_kind": "revision",
            "project_id": pid,
            "project_name": proj.get("name") or pid,
            "name": f"{rev} · {rev_row.get('color_name') or proj.get('name') or pid}",
            "revision": rev,
            "cover_url": rev_row.get("cover_url") or proj.get("cover_url"),
            "summary": rev_row.get("summary") or "",
            "started_at": updated_at,
            "updated_at": rev_row.get("built_at") or updated_at,
            "manual_updated_at": updated_at,
            "captured_print_count": totals.get(pid, 0),
            "starred": rev_key in preferences.get("revisions", ()),
            "manual_printed": True,
        })
    for plate_key in printed_state.get("plates", ()):
        if ":" not in plate_key:
            continue
        pid, rel = plate_key.split(":", 1)
        proj = projects.get(pid)
        if not proj:
            continue
        plate_name = Path(rel).name
        cover_url = proj.get("cover_url")
        try:
            folder = core.project_path(pid)
            plate_path = core.safe_path(folder, rel, require_file=False)
            for cand in (plate_path.parent / f"{plate_path.stem}.layout.png", plate_path.parent / f"{plate_path.stem}.png"):
                if cand.is_file():
                    rel_cand = cand.relative_to(folder).as_posix()
                    cover_url = core.file_url(pid, rel_cand)
                    break
        except core.WorkflowError:
            pass
        digest = hashlib.sha256(plate_key.encode("utf-8")).hexdigest()[:12]
        entries.append({
            "id": f"manual-plate-{digest}",
            "key": plate_key,
            "entity_kind": "manual_plate",
            "manual_kind": "plate",
            "project_id": pid,
            "project_name": proj.get("name") or pid,
            "name": plate_name,
            "plate_name": plate_name,
            "relative_path": rel,
            "revision": proj.get("current_revision"),
            "cover_url": cover_url,
            "summary": "",
            "started_at": updated_at,
            "updated_at": updated_at,
            "manual_updated_at": updated_at,
            "captured_print_count": totals.get(pid, 0),
            "starred": False,
            "manual_printed": True,
        })
    return entries


def catalogue(*, projects=None):
    preferences = stars.read()
    printed_state = printed_registry.read()
    links = _links()[1]["items"]
    if projects is None:
        projects = core.list_projects(preferences=preferences)
    projects = {p["id"]: p for p in projects}
    totals = dict.fromkeys(projects, 0)
    printed, revisions = [], []
    for event in _events():
        pid, adopted = _owner(event, links, projects)
        name = projects.get(pid, {}).get("name")
        if pid:
            totals[pid] = totals.get(pid, 0) + 1
        preview = event.get("model_preview") or {}
        photo = event.get("archive_photo_url")
        row = {k: event.get(k) for k in ("id", "status", "started_at", "completed_at", "duration_seconds",
                                         "reported_weight_grams", "makerworld_url", "launch_app", "origin",
                                         "failure_reason", "progress", "source", "weight_basis", "printer_name")}
        row.update(star_key=event["id"], entity_kind="printed", name=name or _name(event),
                   job_name=event.get("name"), project_id=pid, project_name=name, adopted=adopted,
                   external=not pid, revision=preview.get("revision") or event.get("revision"),
                   preview_url=preview.get("url") or photo,
                   preview_kind=preview.get("kind") if preview.get("url") else ("archive_photo" if photo else None),
                   starred=event["id"] in preferences["prints"],
                   manual_printed=event["id"] in printed_state["prints"],
                   project_manual_printed=bool(pid and pid in printed_state["projects"]))
        printed.append(row)
    printed.sort(key=lambda r: r["started_at"] or r["completed_at"] or "", reverse=True)

    plates = defaultdict(list)
    for card in prepared.catalogue()["items"]:
        if card.get("state") == "prepared":
            plates[card["project_id"], card["revision"]].append(
                {k: card.get(k) for k in ("job_id", "title", "revision")})
    revisions_by_key = {}
    for project in sorted(projects.values(), key=lambda p: p.get("updated_at") or "", reverse=True):
        pid = project["id"]
        if not project["revision_count"]:
            continue
        rows = timeline.timeline(core.project_path(pid), project, [], catalogue=True)
        for item in sorted(rows, key=lambda r: int(r["revision"][1:]), reverse=True):
            if not (item["model_url"] or item["cover_url"]):
                continue
            rev = item["revision"]
            key = f"{pid}:{rev}"
            row = {k: item[k] for k in ("revision", "is_current", "color_name", "summary", "cover_url",
                                        "model_url", "dimensions_mm", "built_at")}
            row.update(key=key, entity_kind="revision", project_id=pid, project_name=project["name"],
                       project_kind=project.get("kind"), project_status=project.get("status"),
                       ready_plates=plates[pid, rev] if item["is_current"] else [],
                       starred=key in preferences["revisions"],
                       project_manual_printed=pid in printed_state["projects"])
            revisions.append(row)
            revisions_by_key[key] = row
    manual_printed = _manual_entries(printed_state, projects, revisions_by_key, totals, preferences)
    external = sum(r["external"] for r in printed)
    counts = dict(printed=len(printed), printed_linked=len(printed)-external, printed_external=external,
                  revisions=len(revisions), starred_projects=sum(p["starred"] for p in projects.values()),
                  starred_revisions=sum(r["starred"] for r in revisions),
                  starred_prints=sum(r["starred"] for r in printed))
    manual_counts = dict(
        total=len(manual_printed),
        projects=sum(1 for r in manual_printed if r["manual_kind"] == "project"),
        revisions=sum(1 for r in manual_printed if r["manual_kind"] == "revision"),
        plates=sum(1 for r in manual_printed if r["manual_kind"] == "plate"),
    )
    return dict(printed=printed, revisions=revisions, manual_printed=manual_printed,
                print_counts_by_project=totals, counts=counts, manual_counts=manual_counts)


def adopt(print_id, name, kind, summary):
    with core.lock():
        event = next((r for r in _events() if r["id"] == print_id), None)
        if not event:
            raise core.WorkflowError("Print not found")
        path, data = _links()
        projects = {p["id"]: p for p in core.list_projects()}
        pid, _ = _owner(event, data["items"], projects)
        if pid in projects:
            return True, projects[pid]
        brief = "\n".join([summary or "", f"打印记录 ID：{print_id}",
                           f"开始：{event.get('started_at')}  完成：{event.get('completed_at')}",
                           f"耗时（秒）：{event.get('duration_seconds')}",
                           f"用料（克）：{event.get('reported_weight_grams')}",
                           f"MakerWorld：{event.get('makerworld_url') or '未记录'}"])
        project = core._new_project_locked((name or _name(event)).strip(), kind or "functional", brief,
                                           summary or "", request_id=f"adopt:{print_id}")
        stamp = core.now()
        # Keep the previous link if its project has since been removed.
        if print_id in data["items"]:
            data.setdefault("previous_links", {}).setdefault(print_id, []).append(data["items"][print_id])
        data["items"][print_id] = dict(project_id=project["id"], adopted_at=stamp)
        data["updated_at"] = stamp
        core.write_json(path, data)
        return False, core.summary(core.project_path(project["id"]))
