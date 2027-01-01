"""Git & GitHub project version control backend for PrintLab Studio and CLI.

Tracks PrintLab 3D design projects in a dedicated Git repository (``Project/.git``
by default, backed by a private GitHub repository) so user projects stay isolated
from the public PrintLab application repository while remaining cleanly versioned
and synced with GitHub.
"""
from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from . import core
from .prepared_api import _session

router = APIRouter(prefix="/api/versioning", tags=["versioning"])

MAX_FILE_BYTES = 95 * 1024 * 1024  # Stay safely below GitHub's 100 MB hard limit
BLOCKED_UPSTREAM_SLUGS = {"afangteam/printlab"}
BLOCKED_PUBLIC_PROJECT_SLUGS = {
    "lampkeeper2026/printlab",
    "lampkeeper2026/printlabfork-for-creality",
}
FORBIDDEN_PATH_RE = re.compile(
    r"(^|/)(Runtime|node_modules|\.env(\.|$)|private/|.*\.(pem|key|p12|pfx|log)$|bambuddy\.json$|workbench-sessions\.json$|printer-discovery\.json$)",
    re.IGNORECASE,
)
PROJECT_ID_RE = re.compile(r"^(P[0-9]{3,})(?:[-/].*)?$")
TAG_PROJECT_RE = re.compile(r"^(P[0-9]{3,})[-/](v[0-9]{3,}.*)$")
SAFE_TAG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$")


class VersioningError(core.WorkflowError):
    """Raised when a Git/GitHub versioning operation cannot be completed safely."""


def _git_env() -> dict[str, str]:
    env = dict(os.environ)
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["LC_ALL"] = "C"
    return env


def _run_git(repo: Path, args: list[str], *, timeout: int = 30, check: bool = False) -> subprocess.CompletedProcess[str]:
    cmd = ["git", "-c", "core.quotepath=false", *args]
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(repo),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=_git_env(),
            timeout=timeout,
        )
    except FileNotFoundError as exc:
        raise VersioningError("git コマンドが見つかりません。Git をインストールしてください。") from exc
    except subprocess.TimeoutExpired as exc:
        raise VersioningError(f"git {' '.join(args[:2])} がタイムアウトしました ({timeout}s)。") from exc
    if check and proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or f"git exit {proc.returncode}").strip()
        raise VersioningError(detail)
    return proc


def resolve_repo() -> tuple[Path, str]:
    """Return ``(repo_root, scope)`` where scope is ``'projects'`` or ``'workspace'``.

    Prefers the dedicated ``Project/.git`` repository so personal 3D projects are
    versioned independently (and privately) from the PrintLab application repo.
    """
    cfg = core.config()
    configured = cfg.get("versioning_repo")
    project_dir = (core.ROOT / "Project").resolve()

    if isinstance(configured, str) and configured.strip():
        val = configured.strip()
        if val == "project":
            return project_dir, "projects"
        if val == "workspace":
            return core.ROOT.resolve(), "workspace"
        custom = Path(val).expanduser().resolve()
        if custom.is_dir():
            scope = "projects" if custom == project_dir else "workspace"
            return custom, scope

    if (project_dir / ".git").exists():
        return project_dir, "projects"
    return core.ROOT.resolve(), "workspace"


def _remote_to_web_url(url: str | None) -> tuple[str | None, str | None, bool]:
    """Convert an HTTPS or SSH GitHub remote URL into ``(web_url, owner/repo, is_github)``."""
    if not url:
        return None, None, False
    cleaned = url.strip()
    m = re.match(r"^https?://github\.com/([^/]+/[^/]+?)(?:\.git)?/?$", cleaned, re.IGNORECASE)
    if not m:
        m = re.match(r"^git@github\.com:([^/]+/[^/]+?)(?:\.git)?$", cleaned, re.IGNORECASE)
    if not m:
        m = re.match(r"^ssh://git@github\.com/([^/]+/[^/]+?)(?:\.git)?/?$", cleaned, re.IGNORECASE)
    if m:
        slug = m.group(1)
        return f"https://github.com/{slug}", slug, True
    if cleaned.startswith(("http://", "https://")):
        return re.sub(r"\.git$", "", cleaned), None, False
    return None, None, False


def _extract_project_id(rel_path: str, scope: str) -> str | None:
    norm = rel_path.replace("\\", "/").lstrip("./")
    if scope == "workspace":
        if not norm.startswith("Project/"):
            return None
        norm = norm[len("Project/"):]
    first = norm.split("/", 1)[0]
    m = PROJECT_ID_RE.match(first)
    return m.group(1) if m else None


def _project_folder_rel(project_id: str, repo: Path, scope: str) -> tuple[str, dict[str, Any]]:
    folder = core.project_path(project_id)
    meta = core.read_json(folder / "project.json", {})
    try:
        rel = folder.resolve().relative_to(repo.resolve()).as_posix()
    except ValueError as exc:
        raise VersioningError(f"プロジェクト {project_id} はリポジトリ配下にありません。") from exc
    return rel, meta


def _parse_porcelain_z(raw: str, scope: str) -> list[dict[str, Any]]:
    """Parse ``git status --porcelain=v1 -z -uall`` output safely."""
    items: list[dict[str, Any]] = []
    if not raw:
        return items
    tokens = raw.split("\0")
    i = 0
    while i < len(tokens):
        entry = tokens[i]
        i += 1
        if not entry or len(entry) < 3:
            continue
        x = entry[0]
        y = entry[1]
        path = entry[3:]
        orig_path = None
        if x in {"R", "C"} or y in {"R", "C"}:
            if i < len(tokens):
                orig_path = tokens[i]
                i += 1
        untracked = x == "?" and y == "?"
        staged = (not untracked) and x not in {" ", "!"}
        unstaged = (not untracked) and y not in {" ", "!"}
        code = "??" if untracked else (x + y).strip() or "M"
        items.append({
            "path": path,
            "orig_path": orig_path,
            "status": code,
            "staged": staged,
            "unstaged": unstaged,
            "untracked": untracked,
            "project_id": _extract_project_id(path, scope),
        })
    return items


def _parse_log(repo: Path, scope: str, *, limit: int = 20, pathspec: str | None = None) -> list[dict[str, Any]]:
    fmt = "%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1f%D%x1e"
    args = ["log", f"-n{limit}", f"--format={fmt}"]
    if pathspec:
        args.extend(["--", pathspec])
    proc = _run_git(repo, args)
    if proc.returncode != 0 or not proc.stdout.strip():
        return []
    commits: list[dict[str, Any]] = []
    for rec in proc.stdout.split("\x1e"):
        rec = rec.strip()
        if not rec:
            continue
        parts = rec.split("\x1f")
        if len(parts) < 6:
            continue
        full_hash, short_hash, subject, author, date_iso, refs_raw = parts[:6]
        refs = [r.strip() for r in refs_raw.split(",") if r.strip()]
        tags = []
        for ref in refs:
            if ref.startswith("tag: "):
                tags.append(ref[5:].strip())
        # Detect project IDs mentioned in commit subject
        mentioned = sorted(set(re.findall(r"\bP[0-9]{3,}\b", subject)))
        commits.append({
            "hash": full_hash,
            "short_hash": short_hash,
            "subject": subject,
            "author": author,
            "date": date_iso,
            "refs": refs,
            "tags": tags,
            "projects": mentioned,
        })
    return commits


def _list_tags(repo: Path) -> list[dict[str, Any]]:
    fmt = "%(refname:short)%09%(objectname:short)%09%(creatordate:iso-strict)%09%(subject)"
    proc = _run_git(repo, ["tag", "--sort=-creatordate", f"--format={fmt}"])
    if proc.returncode != 0 or not proc.stdout.strip():
        return []
    rows: list[dict[str, Any]] = []
    for line in proc.stdout.splitlines():
        if not line.strip():
            continue
        parts = line.split("\t", 3)
        name = parts[0].strip()
        short_hash = parts[1].strip() if len(parts) > 1 else ""
        date_iso = parts[2].strip() if len(parts) > 2 else ""
        message = parts[3].strip() if len(parts) > 3 else ""
        m = TAG_PROJECT_RE.match(name)
        rows.append({
            "name": name,
            "project_id": m.group(1) if m else None,
            "revision": m.group(2) if m else None,
            "hash": short_hash,
            "date": date_iso,
            "message": message,
        })
    return rows


def _remote_info(repo: Path, remote_name: str = "origin", *, scope: str = "projects") -> dict[str, Any]:
    fetch_proc = _run_git(repo, ["remote", "get-url", remote_name])
    push_proc = _run_git(repo, ["remote", "get-url", "--push", remote_name])
    fetch_url = fetch_proc.stdout.strip() if fetch_proc.returncode == 0 else None
    push_url = push_proc.stdout.strip() if push_proc.returncode == 0 else fetch_url
    web_url, slug, is_github = _remote_to_web_url(fetch_url)
    slug_l = slug.lower() if slug else ""
    blocked_upstream = bool(slug_l and slug_l in BLOCKED_UPSTREAM_SLUGS)
    blocked_public_fork = bool(scope == "projects" and slug_l and slug_l in BLOCKED_PUBLIC_PROJECT_SLUGS)
    return {
        "name": remote_name if fetch_url else None,
        "configured": bool(fetch_url),
        "fetch_url": fetch_url,
        "push_url": push_url,
        "web_url": web_url,
        "repo_slug": slug,
        "is_github": is_github,
        "push_blocked_upstream": blocked_upstream or blocked_public_fork,
        "push_blocked_public_fork": blocked_public_fork,
    }


def _ahead_behind(repo: Path, branch: str) -> tuple[int, int, bool, str | None]:
    upstream_proc = _run_git(repo, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
    if upstream_proc.returncode != 0:
        return 0, 0, False, None
    upstream = upstream_proc.stdout.strip()
    counts = _run_git(repo, ["rev-list", "--left-right", "--count", f"{upstream}...HEAD"])
    if counts.returncode != 0:
        return 0, 0, True, upstream
    parts = counts.stdout.strip().split()
    if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
        return int(parts[1]), int(parts[0]), True, upstream
    return 0, 0, True, upstream


def _list_workspace_projects() -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    project_root = core.ROOT / "Project"
    if not project_root.is_dir():
        return rows
    for pjson in sorted(project_root.glob("P*-*/project.json")):
        if pjson.is_symlink() or pjson.parent.is_symlink():
            continue
        meta = core.read_json(pjson, {})
        pid = meta.get("id")
        if not pid:
            continue
        rows.append({
            "id": pid,
            "name": meta.get("name") or pjson.parent.name,
            "folder": pjson.parent.name,
            "current_revision": meta.get("current_revision"),
            "status": meta.get("status"),
            "updated_at": meta.get("updated_at"),
        })
    return rows


def get_status(project_id: str | None = None) -> dict[str, Any]:
    """Return full Git/GitHub versioning status for PrintLab projects."""
    repo, scope = resolve_repo()
    initialized = (repo / ".git").exists()
    projects = _list_workspace_projects()

    if not initialized:
        return {
            "initialized": False,
            "repo_scope": scope,
            "repo_path": str(repo),
            "branch": None,
            "head": None,
            "remote": _remote_info(repo, scope=scope),
            "ahead": 0,
            "behind": 0,
            "has_upstream": False,
            "upstream": None,
            "clean": True,
            "dirty_count": 0,
            "staged_count": 0,
            "unstaged_count": 0,
            "untracked_count": 0,
            "changed_files": [],
            "by_project": {},
            "projects": projects,
            "tags": [],
            "recent_commits": [],
        }

    branch_proc = _run_git(repo, ["symbolic-ref", "--short", "HEAD"])
    if branch_proc.returncode == 0 and branch_proc.stdout.strip():
        branch = branch_proc.stdout.strip()
    else:
        branch_proc = _run_git(repo, ["rev-parse", "--short", "HEAD"])
        branch = branch_proc.stdout.strip() if branch_proc.returncode == 0 else "main"

    status_proc = _run_git(repo, ["status", "--porcelain=v1", "-z", "-uall"])
    changed_files = _parse_porcelain_z(status_proc.stdout, scope)
    if project_id:
        changed_files = [f for f in changed_files if f.get("project_id") == project_id]

    remote = _remote_info(repo, scope=scope)
    ahead, behind, has_upstream, upstream = _ahead_behind(repo, branch)
    tags = _list_tags(repo)
    pathspec = None
    if project_id:
        pathspec, _ = _project_folder_rel(project_id, repo, scope)
    recent_commits = _parse_log(repo, scope, limit=20, pathspec=pathspec)
    head = recent_commits[0] if (recent_commits and not project_id) else (_parse_log(repo, scope, limit=1) or [None])[0]

    # Group changes & tags per project
    tags_by_project: dict[str, list[dict[str, Any]]] = {}
    for tg in tags:
        if tg.get("project_id"):
            tags_by_project.setdefault(tg["project_id"], []).append(tg)

    by_project: dict[str, dict[str, Any]] = {}
    for proj in projects:
        pid = proj["id"]
        p_files = [f for f in changed_files if f.get("project_id") == pid]
        p_tags = tags_by_project.get(pid, [])
        by_project[pid] = {
            "project_id": pid,
            "name": proj["name"],
            "folder": proj["folder"],
            "current_revision": proj.get("current_revision"),
            "changed_count": len(p_files),
            "files": p_files,
            "tags": p_tags,
            "latest_tag": p_tags[0]["name"] if p_tags else None,
        }
        proj["changed_count"] = len(p_files)
        proj["latest_tag"] = p_tags[0]["name"] if p_tags else None

    staged_count = sum(1 for f in changed_files if f["staged"])
    unstaged_count = sum(1 for f in changed_files if f["unstaged"])
    untracked_count = sum(1 for f in changed_files if f["untracked"])

    return {
        "initialized": True,
        "repo_scope": scope,
        "repo_path": str(repo),
        "branch": branch,
        "head": head,
        "remote": remote,
        "ahead": ahead,
        "behind": behind,
        "has_upstream": has_upstream,
        "upstream": upstream,
        "clean": len(changed_files) == 0,
        "dirty_count": len(changed_files),
        "staged_count": staged_count,
        "unstaged_count": unstaged_count,
        "untracked_count": untracked_count,
        "changed_files": changed_files,
        "by_project": by_project,
        "projects": projects,
        "tags": tags,
        "recent_commits": recent_commits,
    }


def _guard_staged_files(repo: Path) -> list[str]:
    """Ensure no forbidden secret files or >95 MB files are staged before committing."""
    proc = _run_git(repo, ["diff", "--cached", "--name-only", "-z"], check=True)
    staged = [p for p in proc.stdout.split("\0") if p]
    blocked_secrets: list[str] = []
    oversized: list[str] = []
    for rel in staged:
        norm = rel.replace("\\", "/")
        if FORBIDDEN_PATH_RE.search(norm):
            blocked_secrets.append(norm)
            continue
        full = repo / rel
        if full.is_file():
            size = full.stat().st_size
            if size > MAX_FILE_BYTES:
                oversized.append(f"{norm} ({size / (1024 * 1024):.1f} MB)")
    if blocked_secrets or oversized:
        _run_git(repo, ["reset", "HEAD", "--"])
        reasons = []
        if blocked_secrets:
            reasons.append("機密/除外対象ファイルが検出されました: " + ", ".join(blocked_secrets[:5]))
        if oversized:
            reasons.append("GitHub 100MB 制限を超えるファイルがあります: " + ", ".join(oversized[:5]))
        raise VersioningError(" / ".join(reasons))
    return staged


def commit_changes(
    *,
    project_id: str | None = None,
    message: str = "",
    tag: str | None = None,
    auto_tag: bool = False,
) -> dict[str, Any]:
    """Stage selected project (or all Project/ changes), commit, and optionally tag."""
    repo, scope = resolve_repo()
    if not (repo / ".git").exists():
        raise VersioningError("Git リポジトリが初期化されていません。")

    clean_note = message.strip()
    meta: dict[str, Any] = {}
    stage_target: str | None = None

    if project_id:
        pid = project_id.strip()
        if not re.fullmatch(r"P[0-9]{3,}", pid):
            raise VersioningError(f"無効なプロジェクトIDです: {pid}")
        stage_target, meta = _project_folder_rel(pid, repo, scope)
    else:
        pid = None

    clean_tag = tag.strip() if isinstance(tag, str) and tag.strip() else None
    if clean_tag and not SAFE_TAG_RE.match(clean_tag):
        raise VersioningError("タグ名に使用できない文字が含まれています (英数字と . _ / - のみ使用可能)。")

    with core.lock("git-versioning"):
        if stage_target:
            _run_git(repo, ["add", "-A", "--", stage_target], check=True)
        elif scope == "workspace":
            _run_git(repo, ["add", "-A", "--", "Project"], check=True)
        else:
            _run_git(repo, ["add", "-A"], check=True)

        staged = _guard_staged_files(repo)
        if not staged:
            raise VersioningError(
                f"コミット対象の変更がありません ({pid or '全プロジェクト'})。"
            )

        rev = meta.get("current_revision") or "v001"
        if pid:
            if clean_note and re.match(r"^(project|feat|fix|chore|docs)\(", clean_note):
                commit_msg = clean_note
            elif clean_note:
                commit_msg = f"project({pid}): snapshot {rev} — {clean_note}"
            else:
                commit_msg = f"project({pid}): snapshot {rev}"
        else:
            affected = sorted({p for p in (_extract_project_id(f, scope) for f in staged) if p})
            if clean_note and re.match(r"^(projects?|feat|fix|chore|docs)[:(]", clean_note):
                commit_msg = clean_note
            elif clean_note:
                prefix = f"project({affected[0]})" if len(affected) == 1 else "projects"
                commit_msg = f"{prefix}: snapshot — {clean_note}"
            else:
                scope_label = affected[0] if len(affected) == 1 else f"{len(affected)} projects"
                commit_msg = f"projects: snapshot ({scope_label})"

        if not clean_tag and auto_tag and pid:
            candidate = f"{pid}/{rev}"
            existing = _run_git(repo, ["tag", "-l", candidate]).stdout.strip()
            if not existing:
                clean_tag = candidate

        if clean_tag:
            existing = _run_git(repo, ["tag", "-l", clean_tag]).stdout.strip()
            if existing:
                _run_git(repo, ["reset", "HEAD", "--"])
                raise VersioningError(f"タグ '{clean_tag}' は既に存在します。別のタグ名を指定してください。")

        _run_git(repo, ["commit", "-m", commit_msg], check=True)
        head_proc = _run_git(repo, ["rev-parse", "HEAD"], check=True)
        commit_hash = head_proc.stdout.strip()
        short_hash = commit_hash[:7]

        created_tag = None
        if clean_tag:
            _run_git(repo, ["tag", "-a", clean_tag, "-m", commit_msg], check=True)
            created_tag = clean_tag

        return {
            "ok": True,
            "commit_hash": commit_hash,
            "short_hash": short_hash,
            "message": commit_msg,
            "tag": created_tag,
            "project_id": pid,
            "staged_count": len(staged),
            "files": staged[:100],
            "summary": f"{short_hash} ({len(staged)} ファイル)" + (f" · tag {created_tag}" if created_tag else ""),
        }


def push_remote(*, remote: str = "origin", include_tags: bool = True) -> dict[str, Any]:
    """Push current branch (and optionally tags) to the configured GitHub remote."""
    repo, _scope = resolve_repo()
    if not (repo / ".git").exists():
        raise VersioningError("Git リポジトリが初期化されていません。")
    if not re.fullmatch(r"[A-Za-z0-9._-]+", remote):
        raise VersioningError("無効なリモート名です。")

    info = _remote_info(repo, remote, scope=_scope)
    if not info["configured"]:
        raise VersioningError(f"リモート '{remote}' が設定されていません。")
    if info.get("push_blocked_public_fork"):
        raise VersioningError(
            f"個人プロジェクトの公開フォーク ({info['repo_slug']}) への直接 Push はブロックされています。プライベートリポジトリを使用してください。"
        )
    if info["push_blocked_upstream"]:
        raise VersioningError("上流リポジトリ (AFangTeam/PrintLab) への直接 Push はブロックされています。")

    branch_proc = _run_git(repo, ["symbolic-ref", "--short", "HEAD"])
    branch = branch_proc.stdout.strip() if branch_proc.returncode == 0 else "main"

    with core.lock("git-versioning"):
        proc = _run_git(repo, ["push", "-u", remote, branch], timeout=120)
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout or "").strip()
            if "non-fast-forward" in err or "fetch first" in err or "rejected" in err:
                raise VersioningError("リモートに新しい変更があります。先に「Pull (同期)」を実行してください。\n" + err)
            if "Authentication failed" in err or "could not read Username" in err or "Permission" in err:
                raise VersioningError("GitHub 認証が必要です (`gh auth login` を確認してください)。\n" + err)
            if "Could not resolve host" in err or "unable to access" in err:
                raise VersioningError("GitHub へ接続できません (オフラインまたはネットワーク障害)。\n" + err)
            raise VersioningError(err or "git push に失敗しました。")

        tag_output = ""
        if include_tags:
            tproc = _run_git(repo, ["push", remote, "--tags"], timeout=120)
            if tproc.returncode != 0:
                err = (tproc.stderr or tproc.stdout or "").strip()
                raise VersioningError(f"ブランチは Push されましたがタグの Push に失敗しました: {err}")
            tag_output = (tproc.stderr or tproc.stdout or "").strip()

        out = "\n".join(x for x in [(proc.stderr or proc.stdout or "").strip(), tag_output] if x)
        return {
            "ok": True,
            "remote": remote,
            "branch": branch,
            "web_url": info["web_url"],
            "repo_slug": info["repo_slug"],
            "pushed_tags": include_tags,
            "output": out or "Everything up-to-date",
        }


def pull_remote(*, remote: str = "origin") -> dict[str, Any]:
    """Safely fast-forward pull from the configured GitHub remote (``git pull --ff-only``)."""
    repo, _scope = resolve_repo()
    if not (repo / ".git").exists():
        raise VersioningError("Git リポジトリが初期化されていません。")
    if not re.fullmatch(r"[A-Za-z0-9._-]+", remote):
        raise VersioningError("無効なリモート名です。")

    info = _remote_info(repo, remote)
    if not info["configured"]:
        raise VersioningError(f"リモート '{remote}' が設定されていません。")

    branch_proc = _run_git(repo, ["symbolic-ref", "--short", "HEAD"])
    branch = branch_proc.stdout.strip() if branch_proc.returncode == 0 else "main"

    with core.lock("git-versioning"):
        proc = _run_git(repo, ["pull", "--ff-only", remote, branch], timeout=120)
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout or "").strip()
            if "Not possible to fast-forward" in err or "diverging" in err:
                raise VersioningError("ローカルとリモートが分岐しているため安全に自動マージできません。手動で確認してください。\n" + err)
            if "overwritten by merge" in err or "uncommitted changes" in err:
                raise VersioningError("未コミットの変更と競合するため Pull を中止しました。先にコミットしてください。\n" + err)
            if "Could not resolve host" in err or "unable to access" in err:
                raise VersioningError("GitHub へ接続できません (オフラインまたはネットワーク障害)。\n" + err)
            raise VersioningError(err or "git pull --ff-only に失敗しました。")

        output = (proc.stdout or proc.stderr or "").strip()
        head = (_parse_log(repo, _scope, limit=1) or [None])[0]
        return {
            "ok": True,
            "remote": remote,
            "branch": branch,
            "already_up_to_date": "Already up to date" in output or "Already up-to-date" in output,
            "head": head,
            "output": output or "Already up to date.",
        }


def get_history(*, project_id: str | None = None, limit: int = 30) -> dict[str, Any]:
    """Return commit history filtered to a specific project or the whole repository."""
    repo, scope = resolve_repo()
    clamped = max(1, min(int(limit), 100))
    if not (repo / ".git").exists():
        return {"initialized": False, "repo_scope": scope, "project_id": project_id, "count": 0, "commits": []}

    pathspec = None
    pid = project_id.strip() if isinstance(project_id, str) and project_id.strip() else None
    if pid:
        if not re.fullmatch(r"P[0-9]{3,}", pid):
            raise VersioningError(f"無効なプロジェクトIDです: {pid}")
        pathspec, _ = _project_folder_rel(pid, repo, scope)

    commits = _parse_log(repo, scope, limit=clamped, pathspec=pathspec)
    return {
        "initialized": True,
        "repo_scope": scope,
        "project_id": pid,
        "count": len(commits),
        "commits": commits,
    }


# ---------------------------------------------------------------------------
# FastAPI Routes
# ---------------------------------------------------------------------------


class CommitRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: str | None = Field(default=None, pattern=r"^P[0-9]{3,}$")
    message: str = Field(default="", max_length=300)
    tag: str | None = Field(default=None, max_length=80)
    auto_tag: bool = False


class PushRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    remote: str = Field(default="origin", pattern=r"^[A-Za-z0-9._-]+$")
    include_tags: bool = True


class PullRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    remote: str = Field(default="origin", pattern=r"^[A-Za-z0-9._-]+$")


@router.get("/status")
def api_status(project_id: str | None = Query(default=None, pattern=r"^P[0-9]{3,}$")):
    try:
        return get_status(project_id=project_id)
    except VersioningError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/commit")
def api_commit(body: CommitRequest, request: Request):
    _session(request, write=True)
    try:
        return commit_changes(
            project_id=body.project_id,
            message=body.message,
            tag=body.tag,
            auto_tag=body.auto_tag,
        )
    except VersioningError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/push")
def api_push(request: Request, body: PushRequest = PushRequest()):
    _session(request, write=True)
    try:
        return push_remote(remote=body.remote, include_tags=body.include_tags)
    except VersioningError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/pull")
def api_pull(request: Request, body: PullRequest = PullRequest()):
    _session(request, write=True)
    try:
        return pull_remote(remote=body.remote)
    except VersioningError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/history")
def api_history(
    project_id: str | None = Query(default=None, pattern=r"^P[0-9]{3,}$"),
    limit: int = Query(default=30, ge=1, le=100),
):
    try:
        return get_history(project_id=project_id, limit=limit)
    except VersioningError as exc:
        raise HTTPException(409, str(exc)) from exc
