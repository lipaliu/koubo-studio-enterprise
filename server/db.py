#!/usr/bin/env python3
"""
免登录即开即用 + 浏览器工作区静默隔离 + 多口吻/风格 Skill 基因库存储层（db.py）
- 零开屏登录墙：打开即是写稿中心工具；前端自动携带 `X-Workspace-Id` 实现多人各自录音、选题、草稿与私有上传 Skill 基因互不串台。
- 双层 Skill 模型：
  1) `base_skills`：我们原本内置在系统里的基础写稿 Skill（3秒明牌、五层去AI味、三件套篇幅控场等）；
  2) `skill_genes`：每个人可批量上传/新建的多套口吻、语感、电影感叙事等可插拔 Skill 基因（支持每次生成前自由选择单张或多张叠加植入）。
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parent.parent
STORAGE_DIR = PROJECT_ROOT / "storage"
WORKSPACES_DIR = STORAGE_DIR / "workspaces"
DB_PATH = STORAGE_DIR / "studio_v2.db"

_DB_LOCK = threading.RLock()


def now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def sanitize_workspace_id(ws_id: str | None) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_\-]", "", (ws_id or "").strip())
    return cleaned[:64] if len(cleaned) >= 4 else "default_ws"


LIU_LIANGZI_ALIASES = {"刘量子", "matisseliu", "matisse", "刘畅", "畅总"}


def is_liuliangzi_alias(user_name: str | None) -> bool:
    norm = re.sub(r"\s+", " ", (user_name or "").strip()).lower()
    return norm in LIU_LIANGZI_ALIASES


def user_to_workspace_id(user_name: str | None) -> str:
    norm = re.sub(r"\s+", " ", (user_name or "").strip()).lower()
    if not norm:
        return "guest_empty"
    if norm in LIU_LIANGZI_ALIASES:
        norm = "刘量子"
    digest = hashlib.sha256(norm.encode("utf-8")).hexdigest()[:18]
    return f"user_{digest}"


def ensure_storage() -> None:
    STORAGE_DIR.mkdir(parents=True, exist_ok=True)
    WORKSPACES_DIR.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(STORAGE_DIR, 0o700)
    except Exception:
        pass


def workspace_private_dir(ws_id: str) -> Path:
    safe = sanitize_workspace_id(ws_id)
    p = WORKSPACES_DIR / safe
    p.mkdir(parents=True, exist_ok=True)
    (p / "audio").mkdir(exist_ok=True)
    (p / "genes").mkdir(exist_ok=True)
    return p


@contextmanager
def get_conn():
    ensure_storage()
    with _DB_LOCK:
        conn = sqlite3.connect(str(DB_PATH), timeout=30, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()


def init_db() -> None:
    ensure_storage()
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS system_settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS base_skills (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                slug TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT 'locked', -- 'locked' | 'default_on' | 'optional'
                description TEXT NOT NULL DEFAULT '',
                content_md TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 10,
                is_enabled INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS skill_genes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                workspace_id TEXT NOT NULL DEFAULT '__global__', -- '__global__' 表示全公司可见预设/共享基因，其余为个人本地工作区私有
                is_preset INTEGER NOT NULL DEFAULT 0,
                is_shared INTEGER NOT NULL DEFAULT 0,
                name TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT 'persona', -- 'persona'(人物口吻) | 'cinematic'(电影/视听风格) | 'scene'(业务场景) | 'uploaded'(本地上传)
                badge_color TEXT NOT NULL DEFAULT '#D9642A',
                tagline TEXT NOT NULL DEFAULT '',
                tone_keywords TEXT NOT NULL DEFAULT '',
                taboo_words TEXT NOT NULL DEFAULT '',
                content_md TEXT NOT NULL,
                samples_json TEXT NOT NULL DEFAULT '[]',
                source_filename TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_genes_ws ON skill_genes(workspace_id, id DESC);

            CREATE TABLE IF NOT EXISTS daily_digests (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                workspace_id TEXT NOT NULL,
                date TEXT NOT NULL,
                day_summary TEXT NOT NULL DEFAULT '',
                events_json TEXT NOT NULL DEFAULT '[]',
                updated_at TEXT NOT NULL,
                UNIQUE(workspace_id, date)
            );

            CREATE TABLE IF NOT EXISTS recordings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                workspace_id TEXT NOT NULL,
                date TEXT NOT NULL,
                title TEXT NOT NULL,
                source_type TEXT NOT NULL DEFAULT 'recording',
                audio_rel_path TEXT NOT NULL DEFAULT '',
                duration_label TEXT NOT NULL DEFAULT '',
                speaker_hint TEXT NOT NULL DEFAULT '',
                raw_transcript TEXT NOT NULL DEFAULT '',
                attributed_transcript TEXT NOT NULL DEFAULT '',
                speakers_json TEXT NOT NULL DEFAULT '[]',
                summary TEXT NOT NULL DEFAULT '',
                events_json TEXT NOT NULL DEFAULT '[]',
                key_facts TEXT NOT NULL DEFAULT '',
                char_count INTEGER NOT NULL DEFAULT 0,
                asr_engine_used TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_rec_ws_date ON recordings(workspace_id, date DESC);

            CREATE TABLE IF NOT EXISTS topics (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                workspace_id TEXT NOT NULL,
                recording_id INTEGER REFERENCES recordings(id) ON DELETE SET NULL,
                date TEXT NOT NULL,
                code TEXT NOT NULL DEFAULT '',
                duty TEXT NOT NULL DEFAULT '流量',
                priority TEXT NOT NULL DEFAULT 'A',
                formula TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL,
                hook_3s TEXT NOT NULL DEFAULT '',
                who_resonates TEXT NOT NULL DEFAULT '',
                takeaway TEXT NOT NULL DEFAULT '',
                identity_anchor TEXT NOT NULL DEFAULT '',
                quotes_json TEXT NOT NULL DEFAULT '[]',
                source_anchor TEXT NOT NULL DEFAULT '',
                format_rec TEXT NOT NULL DEFAULT '45-60秒口播',
                desensitize_note TEXT NOT NULL DEFAULT '',
                user_note TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'candidate',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_topics_ws_date ON topics(workspace_id, date DESC);

            CREATE TABLE IF NOT EXISTS drafts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                workspace_id TEXT NOT NULL,
                topic_id INTEGER REFERENCES topics(id) ON DELETE SET NULL,
                date TEXT NOT NULL,
                duty TEXT NOT NULL DEFAULT '流量',
                title TEXT NOT NULL,
                version INTEGER NOT NULL DEFAULT 1,
                gene_label TEXT NOT NULL DEFAULT '原本基础 Skill',
                gene_ids_json TEXT NOT NULL DEFAULT '[]',
                alt_hooks_json TEXT NOT NULL DEFAULT '[]',
                body_text TEXT NOT NULL,
                char_count INTEGER NOT NULL DEFAULT 0,
                est_seconds INTEGER NOT NULL DEFAULT 0,
                lint_hard_json TEXT NOT NULL DEFAULT '[]',
                lint_warn_json TEXT NOT NULL DEFAULT '[]',
                auto_refined INTEGER NOT NULL DEFAULT 0,
                refine_log TEXT NOT NULL DEFAULT '',
                broll_pack_md TEXT NOT NULL DEFAULT '',
                user_note TEXT NOT NULL DEFAULT '',
                revise_instruction TEXT NOT NULL DEFAULT '',
                model_used TEXT NOT NULL DEFAULT '',
                elapsed_ms INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_drafts_ws ON drafts(workspace_id, id DESC);

            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                display_name TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                workspace_id TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS auth_sessions (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                username TEXT NOT NULL,
                workspace_id TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            """
        )
        # Backward-compatible column migrations for existing studio_v2.db
        rec_cols = {r["name"] for r in conn.execute("PRAGMA table_info(recordings)").fetchall()}
        if "orig_filename" not in rec_cols:
            conn.execute("ALTER TABLE recordings ADD COLUMN orig_filename TEXT NOT NULL DEFAULT ''")

        draft_cols = {r["name"] for r in conn.execute("PRAGMA table_info(drafts)").fetchall()}
        if "recording_id" not in draft_cols:
            conn.execute("ALTER TABLE drafts ADD COLUMN recording_id INTEGER")
        if "length_mode" not in draft_cols:
            conn.execute("ALTER TABLE drafts ADD COLUMN length_mode TEXT NOT NULL DEFAULT 'short_300_500'")
        if "engine_label" not in draft_cols:
            conn.execute("ALTER TABLE drafts ADD COLUMN engine_label TEXT NOT NULL DEFAULT ''")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_drafts_rec ON drafts(workspace_id, recording_id, id DESC)")

        # Users table migrations for Team User Management (admin-provisioned accounts, no open signup)
        user_cols = {r["name"] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "role" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member'")
        if "department" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN department TEXT NOT NULL DEFAULT ''")
        if "status" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'")
        if "last_login_at" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN last_login_at TEXT NOT NULL DEFAULT ''")

        # Ensure founder accounts (刘量子 / matisseliu) always hold admin role
        founder_ws = user_to_workspace_id("刘量子")
        conn.execute(
            """
            UPDATE users
            SET role = 'admin', status = 'active', display_name = '刘量子', workspace_id = ?
            WHERE LOWER(username) IN ('刘量子', 'matisseliu', 'matisse', '刘畅', '畅总')
            """,
            (founder_ws,),
        )

        # Merge historical duplicate founder alias rows (e.g. @刘量子 + @matisseliu) into 1 single founder account
        founder_rows = conn.execute(
            """
            SELECT id, username FROM users
            WHERE workspace_id = ? OR LOWER(username) IN ('刘量子', 'matisseliu', 'matisse', '刘畅', '畅总')
            ORDER BY CASE WHEN LOWER(username) = 'matisseliu' THEN 0 ELSE 1 END, id DESC
            """,
            (founder_ws,),
        ).fetchall()
        if len(founder_rows) > 1:
            keep_id = int(founder_rows[0]["id"])
            for dup in founder_rows[1:]:
                dup_id = int(dup["id"])
                conn.execute("UPDATE auth_sessions SET user_id = ? WHERE user_id = ?", (keep_id, dup_id))
                conn.execute("DELETE FROM users WHERE id = ?", (dup_id,))

        # Bootstrap default founder admin account if users table is completely empty on fresh deploy
        total_users = conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]
        if int(total_users or 0) == 0:
            init_pw = os.environ.get("KOUBO_INIT_ADMIN_PASSWORD", "123456")
            conn.execute(
                """
                INSERT INTO users(username, display_name, password_hash, workspace_id, role, department, status, last_login_at, created_at)
                VALUES('matisseliu', '刘量子', ?, ?, 'admin', '创始人 / 管理员', 'active', '', ?)
                """,
                (hash_password(init_pw), founder_ws, now_str()),
            )

    try:
        os.chmod(DB_PATH, 0o600)
    except Exception:
        pass


DEFAULT_MODEL_SETTINGS = {
    "provider": "openai_compat",
    "baseUrl": "https://openrouter.ai/api/v1",
    "model": "gemini-2.5-pro",
    "apiKey": "",
    "temperature": 0.68,
    "asrMode": "auto",
    "asrBaseUrl": "",
    "asrApiKey": "",
    "asrModel": "whisper-1",
    "adminPasscode": "matisse888",
}


def get_system_setting(key: str, default: Any = None) -> Any:
    with get_conn() as conn:
        row = conn.execute("SELECT value_json FROM system_settings WHERE key = ?", (key,)).fetchone()
        if not row:
            return default
        try:
            return json.loads(row["value_json"])
        except Exception:
            return default


def set_system_setting(key: str, value: Any) -> None:
    payload = json.dumps(value, ensure_ascii=False)
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO system_settings(key, value_json, updated_at)
            VALUES(?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
            """,
            (key, payload, now_str()),
        )


def get_model_settings() -> dict[str, Any]:
    cfg = dict(DEFAULT_MODEL_SETTINGS)
    saved = get_system_setting("model_settings")
    if isinstance(saved, dict):
        for k in cfg:
            if k in saved and saved[k] is not None:
                cfg[k] = saved[k]
    return cfg


def _build_default_generation_engines(base_cfg: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    cfg = base_cfg or get_model_settings()
    cur_model = (cfg.get("model") or "").strip()
    claude_default_model = cur_model if "claude" in cur_model.lower() else "claude-sonnet-4-6"
    return [
        {
            "id": "claude",
            "label": "Claude",
            "model": claude_default_model,
            "provider": "openai_compat",
            "baseUrl": "",
            "apiKey": "",
            "defaultChecked": True,
        },
        {
            "id": "doubao_seed_2_1",
            "label": "Doubao Seed 2.1",
            "model": "doubao-seed-2.1",
            "provider": "openai_compat",
            "baseUrl": "",
            "apiKey": "",
            "defaultChecked": False,
        },
        {
            "id": "gemini_4",
            "label": "Gemini 4",
            "model": "gemini-4",
            "provider": "openai_compat",
            "baseUrl": "",
            "apiKey": "",
            "defaultChecked": False,
        },
    ]


def get_generation_engines() -> list[dict[str, Any]]:
    base_cfg = get_model_settings()
    defaults = _build_default_generation_engines(base_cfg)
    saved = get_system_setting("generation_engines")
    if not isinstance(saved, list) or not saved:
        return defaults

    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for idx, item in enumerate(saved, start=1):
        if not isinstance(item, dict):
            continue
        eid = re.sub(r"[^a-zA-Z0-9_\-]", "", str(item.get("id") or "")).strip()[:40] or f"engine_{idx}"
        if eid in seen_ids:
            continue
        label = str(item.get("label") or "").strip()[:36]
        model = str(item.get("model") or "").strip()[:80]
        if not label or not model:
            continue
        seen_ids.add(eid)
        out.append(
            {
                "id": eid,
                "label": label,
                "model": model,
                "provider": str(item.get("provider") or "openai_compat").strip() or "openai_compat",
                "baseUrl": str(item.get("baseUrl") or "").strip(),
                "apiKey": str(item.get("apiKey") or "").strip(),
                "defaultChecked": bool(item.get("defaultChecked", idx == 1)),
            }
        )
    return out or defaults


def save_generation_engines(incoming: list[Any]) -> list[dict[str, Any]]:
    existing_map = {e["id"]: e for e in get_generation_engines()}
    cleaned: list[dict[str, Any]] = []
    seen: set[str] = set()
    for idx, raw in enumerate(incoming or [], start=1):
        if not isinstance(raw, dict):
            continue
        label = str(raw.get("label") or "").strip()[:36]
        model = str(raw.get("model") or "").strip()[:80]
        if not label or not model:
            continue
        raw_id = re.sub(r"[^a-zA-Z0-9_\-]", "", str(raw.get("id") or "")).strip()[:40]
        eid = raw_id or f"eng_{idx}_{secrets.token_hex(3)}"
        if eid in seen:
            continue
        seen.add(eid)
        prev = existing_map.get(eid, {})
        new_key = str(raw.get("apiKey") or "").strip()
        clear_key = bool(raw.get("clearApiKey"))
        final_key = "" if clear_key else (new_key if new_key else str(prev.get("apiKey") or ""))
        cleaned.append(
            {
                "id": eid,
                "label": label,
                "model": model,
                "provider": str(raw.get("provider") or prev.get("provider") or "openai_compat").strip(),
                "baseUrl": str(raw.get("baseUrl") or "").strip(),
                "apiKey": final_key,
                "defaultChecked": bool(raw.get("defaultChecked", idx == 1)),
            }
        )
    if not cleaned:
        cleaned = _build_default_generation_engines()
    if not any(e.get("defaultChecked") for e in cleaned):
        cleaned[0]["defaultChecked"] = True
    set_system_setting("generation_engines", cleaned)
    return cleaned


def get_public_generation_engines() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for e in get_generation_engines():
        k = (e.get("apiKey") or "").strip()
        out.append(
            {
                "id": e["id"],
                "label": e["label"],
                "model": e["model"],
                "provider": e.get("provider") or "openai_compat",
                "baseUrl": e.get("baseUrl") or "",
                "hasCustomKey": bool(k),
                "apiKeyMasked": mask_secret(k),
                "defaultChecked": bool(e.get("defaultChecked")),
            }
        )
    return out


def resolve_engine_llm_config(engine_id: str | None, base_cfg: dict[str, Any] | None = None) -> tuple[dict[str, Any], str]:
    """根据所选生成引擎 ID 解析最终调用的 LLM 配置与显示名称（未填独立网关/密钥时自动继承全局默认配置）。"""
    cfg = dict(base_cfg or get_model_settings())
    engines = get_generation_engines()
    target = None
    if engine_id:
        for e in engines:
            if e["id"] == engine_id:
                target = e
                break
    if not target and engines:
        target = engines[0]
    if not target:
        return cfg, (cfg.get("model") or "默认引擎")

    cfg["model"] = (target.get("model") or cfg.get("model") or "").strip()
    if (target.get("baseUrl") or "").strip():
        cfg["baseUrl"] = target["baseUrl"].strip()
    if (target.get("apiKey") or "").strip():
        cfg["apiKey"] = target["apiKey"].strip()
    if (target.get("provider") or "").strip():
        cfg["provider"] = target["provider"].strip()
    return cfg, target["label"]


def mask_secret(s: str) -> str:
    s = (s or "").strip()
    if not s:
        return ""
    if len(s) <= 8:
        return "*" * len(s)
    return f"{s[:4]}••••••{s[-4:]}"


def hash_password(password: str, salt: str | None = None) -> str:
    use_salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), use_salt.encode("utf-8"), 120_000)
    return f"{use_salt}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    if "$" not in (stored or ""):
        return False
    salt, _ = stored.split("$", 1)
    expected = hash_password(password, salt=salt)
    return hmac.compare_digest(expected, stored)


def login_or_register_user(username: str, password: str, mode: str = "login") -> dict[str, Any]:
    """仅允许后台已开通且处于启用状态的账号登录，彻底关闭公开自助注册。"""
    clean_name = re.sub(r"\s+", " ", (username or "").strip())[:48]
    if not clean_name:
        raise ValueError("请输入账号")
    if not password:
        raise ValueError("请输入密码")
    if mode == "register":
        raise ValueError("系统不开放自助注册，请联系管理员在后台发放账号")

    with get_conn() as conn:
        row = conn.execute("SELECT * FROM users WHERE username = ?", (clean_name,)).fetchone()
        if not row and is_liuliangzi_alias(clean_name):
            founder_ws = user_to_workspace_id("刘量子")
            row = conn.execute(
                "SELECT * FROM users WHERE workspace_id = ? ORDER BY id ASC LIMIT 1",
                (founder_ws,),
            ).fetchone()
        if not row:
            raise ValueError("该账号尚未开通，请联系管理员在后台发放账号")

        status = (row["status"] if "status" in row.keys() else "active") or "active"
        if status != "active":
            raise ValueError("该账号已被管理员停用，如需恢复请联系管理员")

        if not verify_password(password, row["password_hash"]):
            raise ValueError("账号或密码不正确")

        uid = int(row["id"])
        role = (row["role"] if "role" in row.keys() else "member") or "member"
        if is_liuliangzi_alias(clean_name):
            role = "admin"
        disp = "刘量子" if is_liuliangzi_alias(clean_name) else (row["display_name"] or clean_name)
        ws = user_to_workspace_id("刘量子") if is_liuliangzi_alias(clean_name) else row["workspace_id"]
        ts = now_str()
        conn.execute(
            "UPDATE users SET display_name=?, workspace_id=?, role=?, last_login_at=? WHERE id=?",
            (disp, ws, role, ts, uid),
        )

        token = secrets.token_urlsafe(32)
        conn.execute(
            """
            INSERT INTO auth_sessions(token, user_id, username, workspace_id, created_at)
            VALUES(?, ?, ?, ?, ?)
            """,
            (token, uid, disp, ws, ts),
        )

    return {
        "token": token,
        "userId": uid,
        "loginUsername": row["username"],
        "userName": disp,
        "role": role,
        "workspaceId": ws,
        "isNewUser": False,
    }


def get_session_by_token(token: str | None) -> dict[str, Any] | None:
    tok = (token or "").strip()
    if len(tok) < 16:
        return None
    with get_conn() as conn:
        row = conn.execute(
            """
            SELECT s.token, s.user_id, s.created_at,
                   u.username AS login_username,
                   u.display_name AS username,
                   u.workspace_id AS workspace_id,
                   u.role AS role,
                   u.department AS department,
                   u.status AS status
            FROM auth_sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token = ?
            """,
            (tok,),
        ).fetchone()
        if not row:
            return None
        if (row["status"] or "active") != "active":
            conn.execute("DELETE FROM auth_sessions WHERE token = ?", (tok,))
            return None
        return dict(row)


def change_own_password(user_id: int, old_password: str, new_password: str) -> None:
    if len(new_password or "") < 4:
        raise ValueError("新密码长度至少 4 位")
    with get_conn() as conn:
        row = conn.execute("SELECT id, password_hash FROM users WHERE id = ?", (int(user_id),)).fetchone()
        if not row:
            raise ValueError("未找到当前账号")
        if not verify_password(old_password or "", row["password_hash"]):
            raise ValueError("原密码输入不正确")
        conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(new_password), int(user_id)))


def list_team_users_with_stats() -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT u.id, u.username, u.display_name, u.workspace_id, u.role, u.department,
                   u.status, u.last_login_at, u.created_at,
                   (SELECT COUNT(*) FROM recordings r WHERE r.workspace_id = u.workspace_id) AS recording_count,
                   (SELECT COUNT(*) FROM topics t WHERE t.workspace_id = u.workspace_id) AS topic_count,
                   (SELECT COUNT(*) FROM drafts d WHERE d.workspace_id = u.workspace_id) AS draft_count,
                   (SELECT COUNT(*) FROM skill_genes g WHERE g.workspace_id = u.workspace_id) AS skill_count,
                   (SELECT COUNT(*) FROM auth_sessions s WHERE s.user_id = u.id) AS active_sessions
            FROM users u
            ORDER BY CASE WHEN u.role = 'admin' THEN 0 ELSE 1 END, u.id DESC
            """
        ).fetchall()
        return [dict(r) for r in rows]


def admin_create_team_user(
    username: str,
    password: str,
    display_name: str = "",
    department: str = "",
    role: str = "member",
) -> dict[str, Any]:
    clean_uname = re.sub(r"\s+", "", (username or "").strip())[:48]
    if not clean_uname or len(clean_uname) < 2:
        raise ValueError("登录账号至少 2 个字符（不含空格）")
    if len(password or "") < 4:
        raise ValueError("初始密码至少 4 位")
    disp = re.sub(r"\s+", " ", (display_name or "").strip())[:48] or clean_uname
    dept = (department or "").strip()[:48]
    use_role = "admin" if role == "admin" or is_liuliangzi_alias(clean_uname) else "member"
    ws = user_to_workspace_id(clean_uname)

    with get_conn() as conn:
        ex = conn.execute("SELECT id FROM users WHERE username = ?", (clean_uname,)).fetchone()
        if ex:
            raise ValueError(f"账号「{clean_uname}」已存在，请勿重复开通")
        if is_liuliangzi_alias(clean_uname):
            ex_founder = conn.execute("SELECT username FROM users WHERE workspace_id = ? LIMIT 1", (ws,)).fetchone()
            if ex_founder:
                raise ValueError(f"该名称与创始人主账号（@{ex_founder['username']}）同属一人，无需重复开通")
        cur = conn.execute(
            """
            INSERT INTO users(username, display_name, password_hash, workspace_id, role, department, status, last_login_at, created_at)
            VALUES(?, ?, ?, ?, ?, ?, 'active', '', ?)
            """,
            (clean_uname, disp, hash_password(password), ws, use_role, dept, now_str()),
        )
        new_row = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
    return dict(new_row)


def admin_update_team_user(
    actor_user_id: int,
    target_user_id: int,
    display_name: str | None = None,
    department: str | None = None,
    role: str | None = None,
    status: str | None = None,
    new_password: str | None = None,
) -> dict[str, Any]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (int(target_user_id),)).fetchone()
        if not row:
            raise ValueError("未找到该用户账号")

        if int(actor_user_id) == int(target_user_id):
            if status == "disabled":
                raise ValueError("不能停用当前正在登录的管理员账号")
            if role and role != "admin":
                raise ValueError("不能取消当前自己账号的管理员权限")

        next_disp = (display_name.strip()[:48] if isinstance(display_name, str) and display_name.strip() else row["display_name"])
        next_dept = (department.strip()[:48] if isinstance(department, str) else (row["department"] or ""))
        next_role = (role if role in ("admin", "member") else (row["role"] or "member"))
        if is_liuliangzi_alias(row["username"]):
            next_role = "admin"
        next_status = (status if status in ("active", "disabled") else (row["status"] or "active"))

        if new_password is not None and new_password != "":
            if len(new_password) < 4:
                raise ValueError("重置密码长度至少 4 位")
            conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(new_password), int(target_user_id)))
            # 重置密码后清理旧会话，确保凭新密码重新登录
            if int(actor_user_id) != int(target_user_id):
                conn.execute("DELETE FROM auth_sessions WHERE user_id = ?", (int(target_user_id),))

        conn.execute(
            "UPDATE users SET display_name = ?, department = ?, role = ?, status = ? WHERE id = ?",
            (next_disp, next_dept, next_role, next_status, int(target_user_id)),
        )
        # 一旦停用账号，立即吊销所有已登录 Token
        if next_status != "active":
            conn.execute("DELETE FROM auth_sessions WHERE user_id = ?", (int(target_user_id),))
        else:
            conn.execute("UPDATE auth_sessions SET username = ? WHERE user_id = ?", (next_disp, int(target_user_id)))

        upd = conn.execute("SELECT * FROM users WHERE id = ?", (int(target_user_id),)).fetchone()
    return dict(upd)


def admin_delete_team_user(actor_user_id: int, target_user_id: int, wipe_workspace: bool = False) -> None:
    if int(actor_user_id) == int(target_user_id):
        raise ValueError("不能删除当前正在登录的管理员自身账号")
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (int(target_user_id),)).fetchone()
        if not row:
            raise ValueError("未找到该用户账号")
        if is_liuliangzi_alias(row["username"]):
            raise ValueError("创始人主账号不可删除")
        ws = row["workspace_id"]
        conn.execute("DELETE FROM auth_sessions WHERE user_id = ?", (int(target_user_id),))
        conn.execute("DELETE FROM users WHERE id = ?", (int(target_user_id),))
        if wipe_workspace and ws and ws != user_to_workspace_id("刘量子"):
            other_same_ws = conn.execute("SELECT COUNT(*) AS c FROM users WHERE workspace_id = ?", (ws,)).fetchone()["c"]
            if int(other_same_ws or 0) == 0:
                conn.execute("DELETE FROM drafts WHERE workspace_id = ?", (ws,))
                conn.execute("DELETE FROM topics WHERE workspace_id = ?", (ws,))
                conn.execute("DELETE FROM recordings WHERE workspace_id = ?", (ws,))
                conn.execute("DELETE FROM skill_genes WHERE workspace_id = ?", (ws,))
                conn.execute("DELETE FROM daily_digests WHERE workspace_id = ?", (ws,))


def revoke_session_by_token(token: str | None) -> None:
    tok = (token or "").strip()
    if not tok:
        return
    with get_conn() as conn:
        conn.execute("DELETE FROM auth_sessions WHERE token = ?", (tok,))
