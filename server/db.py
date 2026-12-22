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
import json
import os
import re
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


def user_to_workspace_id(user_name: str | None) -> str:
    norm = re.sub(r"\s+", " ", (user_name or "").strip()).lower()
    if not norm:
        return "guest_empty"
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
            """
        )
        # Backward-compatible column migrations for existing studio_v2.db
        rec_cols = {r["name"] for r in conn.execute("PRAGMA table_info(recordings)").fetchall()}
        if "orig_filename" not in rec_cols:
            conn.execute("ALTER TABLE recordings ADD COLUMN orig_filename TEXT NOT NULL DEFAULT ''")

        draft_cols = {r["name"] for r in conn.execute("PRAGMA table_info(drafts)").fetchall()}
        if "recording_id" not in draft_cols:
            conn.execute("ALTER TABLE drafts ADD COLUMN recording_id INTEGER")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_drafts_rec ON drafts(workspace_id, recording_id, id DESC)")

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


def mask_secret(s: str) -> str:
    s = (s or "").strip()
    if not s:
        return ""
    if len(s) <= 8:
        return "*" * len(s)
    return f"{s[:4]}••••••{s[-4:]}"
