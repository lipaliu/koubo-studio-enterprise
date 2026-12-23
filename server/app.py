#!/usr/bin/env python3
"""
Koubo Studio Enterprise v2 · 免登录直进 + 多口吻/风格 Skill 基因插拔融合服务端（app.py）
- 打开网址直接进工具，基于前端 `X-Workspace-Id` 自动隔离每个人上传的录音、拆出的选题与本地私有 Skill 基因库；
- 支持批量上传多个本地 `.md` / `SKILL.md` / `.txt` / `.json` 基因文件、贴样稿/描述一键炼制新基因、一键导出 `.skill.md`；
- 生成时动态将「我们原本的基础写稿 Skill」+「本次选定植入的 1~N 枚口吻/电影感 Skill 基因」融合流式出稿，并自动二次回炉清零 AI 腔硬伤。
"""

from __future__ import annotations

import argparse
import email.parser
import email.policy
import json
import mimetypes
import re
import sys
import traceback
import urllib.parse
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from server.ai_linter import lint_script
from server.asr_engine import (
    auto_rename_recording_title,
    format_dated_recording_title,
    ingest_recording_pipeline,
    mine_self_media_topics_for_recording,
    rebuild_daily_digest,
    summarize_and_extract_keypoints,
    transcribe_audio_smart,
)
from server.db import (
    PROJECT_ROOT,
    admin_create_team_user,
    admin_delete_team_user,
    admin_update_team_user,
    change_own_password,
    get_conn,
    get_model_settings,
    get_public_generation_engines,
    get_session_by_token,
    list_team_users_with_stats,
    login_or_register_user,
    mask_secret,
    now_str,
    resolve_engine_llm_config,
    revoke_session_by_token,
    sanitize_workspace_id,
    save_generation_engines,
    set_system_setting,
    user_to_workspace_id,
    workspace_private_dir,
)
from server.llm_client import list_remote_models, normalize_base_url, stream_llm
from server.seed_migration import (
    ensure_user_account_initialized,
    ensure_workbench_starter_recording,
    ensure_workspace_starter_demo,
    seed_all_if_needed,
)
from server.skill_engine import (
    GENE_COLORS,
    build_fusion_writing_prompts,
    build_workflow_verbatim_prompts,
    distill_new_skill_gene,
    export_gene_as_markdown,
    generate_broll_pack,
    get_all_base_skills,
    get_genes_by_ids,
    get_length_mode_label,
    list_available_genes,
    mechanical_punct_cleanup,
    normalize_length_mode,
    parse_generated_draft_output,
    parse_uploaded_skill_gene,
    resolve_active_base_skills,
    surgical_de_ai_refine,
)

WEB_DIR = PROJECT_ROOT / "web"
MAX_UPLOAD_BYTES = 250 * 1024 * 1024


def parse_multipart_multi(content_type: str, raw_body: bytes) -> tuple[dict[str, str], list[dict[str, Any]]]:
    """解析 multipart/form-data，支持同时上传多个文件（如批量拖入 10 个本地 SKILL.md）。"""
    header_bytes = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("utf-8")
    msg = email.parser.BytesParser(policy=email.policy.default).parsebytes(header_bytes + raw_body)
    fields: dict[str, str] = {}
    files: list[dict[str, Any]] = []
    for part in msg.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if not name:
            continue
        filename = part.get_filename()
        payload = part.get_payload(decode=True) or b""
        if filename:
            files.append(
                {
                    "field": name,
                    "filename": filename,
                    "content_type": part.get_content_type(),
                    "bytes": payload,
                }
            )
        else:
            fields[name] = payload.decode("utf-8", errors="replace")
    return fields, files


def serialize_draft_row(row: Any) -> dict[str, Any]:
    d = dict(row)
    for jf, target in (
        ("gene_ids_json", "gene_ids"),
        ("alt_hooks_json", "alt_hooks"),
        ("lint_hard_json", "lint_hard"),
        ("lint_warn_json", "lint_warn"),
    ):
        try:
            d[target] = json.loads(d.get(jf) or "[]")
        except Exception:
            d[target] = []
    d["length_mode"] = normalize_length_mode(d.get("length_mode"))
    d["length_label"] = get_length_mode_label(d["length_mode"])
    d["engine_label"] = (d.get("engine_label") or "").strip()
    return d


def serialize_topic_row(row: Any) -> dict[str, Any]:
    d = dict(row)
    try:
        d["quotes"] = json.loads(d.get("quotes_json") or "[]")
    except Exception:
        d["quotes"] = []
    first_q = d["quotes"][0] if d["quotes"] else ""
    d["golden_quote"] = first_q.get("text", "") if isinstance(first_q, dict) else str(first_q or "")
    d["angle"] = d.get("takeaway") or ""
    return d


def serialize_workbench_recording(row: Any) -> dict[str, Any]:
    d = dict(row)
    try:
        ev = json.loads(d.get("events_json") or "[]")
    except Exception:
        ev = []
    keypoints: list[dict[str, str]] = []
    for idx, item in enumerate(ev, start=1):
        if isinstance(item, dict) and item.get("title"):
            keypoints.append(
                {
                    "id": item.get("id") or f"kp_{idx}",
                    "title": item["title"],
                    "detail": item.get("detail") or "",
                }
            )
        elif isinstance(item, str) and item.strip():
            keypoints.append({"id": f"kp_{idx}", "title": item.strip(), "detail": ""})
    d["keypoints"] = keypoints
    rel = (d.get("audio_rel_path") or "").strip()
    d["has_audio"] = bool(rel and (PROJECT_ROOT / rel).is_file())
    return d


class StudioRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: Any) -> None:
        sys.stderr.write(f"[{datetime.now().strftime('%H:%M:%S')}] {self.address_string()} - {fmt % args}\n")

    def _extract_token(self, qs: dict[str, list[str]] | None = None) -> str:
        auth = self.headers.get("Authorization") or ""
        if auth.lower().startswith("bearer "):
            return auth[7:].strip()
        if qs and qs.get("token"):
            return (qs["token"][0] or "").strip()
        return ""

    def _session(self, qs: dict[str, list[str]] | None = None) -> dict[str, Any] | None:
        return get_session_by_token(self._extract_token(qs))

    def _user_name(self, qs: dict[str, list[str]] | None = None) -> str:
        sess = self._session(qs)
        return (sess["username"] if sess else "").strip()

    def _ws_id(self, qs: dict[str, list[str]] | None = None) -> str:
        sess = self._session(qs)
        if sess:
            ws = sess["workspace_id"]
            ensure_user_account_initialized(ws, sess["username"])
            return ws
        return "guest_empty"

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _read_body_bytes(self, max_bytes: int = MAX_UPLOAD_BYTES) -> bytes:
        length = int(self.headers.get("Content-Length") or "0")
        if length < 0 or length > max_bytes:
            raise ValueError("请求数据体积超出限制")
        return self.rfile.read(length) if length > 0 else b""

    def _read_json(self) -> dict[str, Any]:
        raw = self._read_body_bytes(max_bytes=15 * 1024 * 1024)
        return json.loads(raw.decode("utf-8")) if raw else {}

    def _check_admin_passcode(self, body: dict[str, Any]) -> bool:
        sess = self._session()
        if sess and sess.get("role") == "admin":
            return True
        cfg = get_model_settings()
        expected = (cfg.get("adminPasscode") or "matisse888").strip()
        supplied = (body.get("adminPasscode") or self.headers.get("X-Admin-Passcode") or "").strip()
        return supplied == expected

    def _require_admin_session(self, qs: dict[str, list[str]] | None = None) -> dict[str, Any] | None:
        sess = self._session(qs)
        if not sess:
            self._send_json(HTTPStatus.UNAUTHORIZED, {"ok": False, "error": "请先登录账号"})
            return None
        if sess.get("role") != "admin":
            self._send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "仅管理员可访问团队用户管理后台"})
            return None
        return sess

    def _serve_static(self, rel_path: str) -> None:
        clean = rel_path.lstrip("/") or "index.html"
        if ".." in clean:
            self._send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "非法路径"})
            return
        target = (WEB_DIR / clean).resolve()
        if target.is_dir() and (target / "index.html").is_file():
            if not rel_path.endswith("/"):
                self.send_response(HTTPStatus.MOVED_PERMANENTLY)
                self.send_header("Location", rel_path + "/")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            target = target / "index.html"
        if not str(target).startswith(str(WEB_DIR.resolve())) or not target.is_file():
            target = WEB_DIR / "index.html"
        data = target.read_bytes()
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    # ---------------- GET ----------------

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if not path.startswith("/api/"):
            self._serve_static(path)
            return

        try:
            uname = self._user_name(qs)
            ws = self._ws_id(qs)

            if path == "/api/workbench/init":
                sess = self._session(qs)
                is_admin = bool(sess and sess.get("role") == "admin")
                cfg = get_model_settings()
                base_skills = get_all_base_skills()
                genes = list_available_genes(ws) if uname else []
                recs = []
                if uname:
                    with get_conn() as conn:
                        rec_rows = conn.execute(
                            """
                            SELECT r.id, r.date, r.title, r.orig_filename, r.audio_rel_path,
                                   r.duration_label, r.summary, r.char_count, r.asr_engine_used, r.created_at,
                                   (SELECT COUNT(*) FROM topics tp WHERE tp.workspace_id = r.workspace_id AND tp.recording_id = r.id) AS topic_count,
                                   (SELECT COUNT(*) FROM drafts dr WHERE dr.workspace_id = r.workspace_id AND dr.recording_id = r.id) AS draft_count
                            FROM recordings r
                            WHERE r.workspace_id = ?
                            ORDER BY r.date DESC, r.id DESC
                            LIMIT 1000
                            """,
                            (ws,),
                        ).fetchall()
                        for r in rec_rows:
                            item = dict(r)
                            rel = (item.get("audio_rel_path") or "").strip()
                            item["has_audio"] = bool(rel and (PROJECT_ROOT / rel).is_file())
                            recs.append(item)

                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "loggedIn": bool(uname),
                        "userId": int(sess["user_id"]) if sess else None,
                        "loginUsername": sess.get("login_username", "") if sess else "",
                        "userName": uname,
                        "userRole": sess.get("role", "member") if sess else "member",
                        "isAdmin": is_admin,
                        "workspaceId": ws,
                        "engineStatus": {
                            "hasApiKey": bool((cfg.get("apiKey") or "").strip()),
                            "apiKeyMasked": mask_secret(cfg.get("apiKey", "")) if is_admin else "",
                            "provider": cfg.get("provider", "openai_compat"),
                            "baseUrl": cfg.get("baseUrl", "") if is_admin else "",
                            "model": cfg.get("model", "") if is_admin else "",
                            "asrMode": cfg.get("asrMode", "auto"),
                            "asrBaseUrl": cfg.get("asrBaseUrl", "") if is_admin else "",
                            "asrModel": cfg.get("asrModel", "whisper-1"),
                        },
                        "generationEngines": get_public_generation_engines(),
                        "propagationBaseSkills": base_skills,
                        "toneSkills": genes,
                        "recordings": recs,
                    },
                )
                return

            if path == "/api/admin/users":
                if not self._require_admin_session(qs):
                    return
                self._send_json(HTTPStatus.OK, {"ok": True, "users": list_team_users_with_stats()})
                return

            if path == "/api/workbench/search":
                q = (qs.get("q") or [""])[0].strip()
                if not q:
                    self._send_json(HTTPStatus.OK, {"ok": True, "matchedIds": [], "reasons": {}})
                    return
                like_pat = f"%{q}%"
                reasons: dict[str, str] = {}
                with get_conn() as conn:
                    # 1. Match recording title / summary / raw_transcript
                    r_hits = conn.execute(
                        """
                        SELECT id,
                               CASE
                                 WHEN title LIKE ? THEN '标题'
                                 WHEN summary LIKE ? THEN '纪要'
                                 ELSE '原文'
                               END AS hit_src
                        FROM recordings
                        WHERE workspace_id = ?
                          AND (title LIKE ? OR summary LIKE ? OR orig_filename LIKE ? OR date LIKE ? OR raw_transcript LIKE ?)
                        """,
                        (like_pat, like_pat, ws, like_pat, like_pat, like_pat, like_pat, like_pat),
                    ).fetchall()
                    for rh in r_hits:
                        reasons[str(rh["id"])] = f"命中{rh['hit_src']}"

                    # 2. Match self-media topics (title / 3s hook / golden quote / angle)
                    t_hits = conn.execute(
                        """
                        SELECT DISTINCT recording_id
                        FROM topics
                        WHERE workspace_id = ? AND recording_id IS NOT NULL
                          AND (title LIKE ? OR hook_3s LIKE ? OR takeaway LIKE ? OR quotes_json LIKE ?)
                        """,
                        (ws, like_pat, like_pat, like_pat, like_pat),
                    ).fetchall()
                    for th in t_hits:
                        rid_s = str(th["recording_id"])
                        reasons[rid_s] = f"{reasons[rid_s]}+选题" if rid_s in reasons else "命中选题"

                matched_ids = [int(k) for k in reasons.keys()]
                self._send_json(HTTPStatus.OK, {"ok": True, "matchedIds": matched_ids, "reasons": reasons})
                return

            m_wb_rec = re.match(r"^/api/workbench/recordings/(\d+)$", path)
            if m_wb_rec:
                rid = int(m_wb_rec.group(1))
                with get_conn() as conn:
                    rrow = conn.execute(
                        "SELECT * FROM recordings WHERE id = ? AND workspace_id = ?",
                        (rid, ws),
                    ).fetchone()
                    if not rrow:
                        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未找到该条录音"})
                        return
                    rec_obj = serialize_workbench_recording(rrow)
                    rec_obj["draft_count"] = 0
                    drows = conn.execute(
                        "SELECT * FROM drafts WHERE workspace_id = ? AND recording_id = ? ORDER BY id DESC",
                        (ws, rid),
                    ).fetchall()
                    drafts_list = [serialize_draft_row(dr) for dr in drows]
                    trows = conn.execute(
                        "SELECT * FROM topics WHERE workspace_id = ? AND recording_id = ? ORDER BY id ASC",
                        (ws, rid),
                    ).fetchall()
                    topics_list = [serialize_topic_row(tr) for tr in trows]
                    rec_obj["draft_count"] = len(drafts_list)
                self._send_json(
                    HTTPStatus.OK,
                    {"ok": True, "recording": rec_obj, "topics": topics_list, "drafts": drafts_list},
                )
                return

            m_wb_aud = re.match(r"^/api/workbench/recordings/(\d+)/audio$", path)
            if m_wb_aud:
                rid = int(m_wb_aud.group(1))
                with get_conn() as conn:
                    rrow = conn.execute(
                        "SELECT audio_rel_path FROM recordings WHERE id = ? AND workspace_id = ?",
                        (rid, ws),
                    ).fetchone()
                if not rrow or not (rrow["audio_rel_path"] or "").strip():
                    self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "该记录无原始音频文件"})
                    return
                aud_path = (PROJECT_ROOT / rrow["audio_rel_path"]).resolve()
                if not str(aud_path).startswith(str(PROJECT_ROOT.resolve())) or not aud_path.is_file():
                    self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "音频文件不存在"})
                    return
                raw_aud = aud_path.read_bytes()
                total = len(raw_aud)
                ctype = mimetypes.guess_type(aud_path.name)[0] or "audio/mpeg"
                range_hdr = self.headers.get("Range") or ""
                m_rng = re.match(r"bytes=(\d*)-(\d*)", range_hdr)
                if m_rng:
                    start = int(m_rng.group(1)) if m_rng.group(1) else 0
                    end = int(m_rng.group(2)) if m_rng.group(2) else total - 1
                    end = min(end, total - 1)
                    if start <= end < total:
                        chunk = raw_aud[start : end + 1]
                        self.send_response(HTTPStatus.PARTIAL_CONTENT)
                        self.send_header("Content-Type", ctype)
                        self.send_header("Accept-Ranges", "bytes")
                        self.send_header("Content-Range", f"bytes {start}-{end}/{total}")
                        self.send_header("Content-Length", str(len(chunk)))
                        self.end_headers()
                        self.wfile.write(chunk)
                        return
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", ctype)
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Length", str(total))
                self.end_headers()
                self.wfile.write(raw_aud)
                return

            if path == "/api/workflow/history":
                with get_conn() as conn:
                    rec_rows = conn.execute(
                        """
                        SELECT id, date, title, duration_label, raw_transcript, summary,
                               events_json, char_count, asr_engine_used, created_at
                        FROM recordings
                        WHERE workspace_id = ?
                        ORDER BY id DESC LIMIT 30
                        """,
                        (ws,),
                    ).fetchall()
                    recs = []
                    for r in rec_rows:
                        d = dict(r)
                        try:
                            ev = json.loads(d.get("events_json") or "[]")
                        except Exception:
                            ev = []
                        keypoints = []
                        for idx, item in enumerate(ev, start=1):
                            if isinstance(item, dict) and item.get("title"):
                                keypoints.append(
                                    {
                                        "id": item.get("id") or f"kp_{idx}",
                                        "title": item["title"],
                                        "detail": item.get("detail") or "",
                                    }
                                )
                            elif isinstance(item, str) and item.strip():
                                keypoints.append({"id": f"kp_{idx}", "title": item.strip(), "detail": ""})
                        d["keypoints"] = keypoints
                        recs.append(d)

                    drafts = [
                        serialize_draft_row(r)
                        for r in conn.execute(
                            "SELECT * FROM drafts WHERE workspace_id = ? ORDER BY id DESC LIMIT 40",
                            (ws,),
                        ).fetchall()
                    ]
                self._send_json(HTTPStatus.OK, {"ok": True, "recordings": recs, "drafts": drafts})
                return

            if path == "/api/bootstrap":
                sess = self._session(qs)
                is_admin = bool(sess and sess.get("role") == "admin")
                cfg = get_model_settings()
                base_skills = get_all_base_skills()
                genes = list_available_genes(ws) if uname else []
                with get_conn() as conn:
                    days = [
                        dict(r)
                        for r in conn.execute(
                            """
                            SELECT d.date, d.day_summary,
                                   (SELECT COUNT(*) FROM recordings r WHERE r.workspace_id = d.workspace_id AND r.date = d.date) AS recording_count,
                                   (SELECT COUNT(*) FROM topics t WHERE t.workspace_id = d.workspace_id AND t.date = d.date) AS topic_count
                            FROM daily_digests d
                            WHERE d.workspace_id = ?
                            ORDER BY d.date DESC
                            """,
                            (ws,),
                        ).fetchall()
                    ]
                    drafts = [
                        serialize_draft_row(r)
                        for r in conn.execute(
                            "SELECT * FROM drafts WHERE workspace_id = ? ORDER BY id DESC LIMIT 60",
                            (ws,),
                        ).fetchall()
                    ]

                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "workspaceId": ws,
                        "engineStatus": {
                            "hasApiKey": bool((cfg.get("apiKey") or "").strip()),
                            "apiKeyMasked": mask_secret(cfg.get("apiKey", "")) if is_admin else "",
                            "provider": cfg.get("provider", "openai_compat"),
                            "baseUrl": cfg.get("baseUrl", "") if is_admin else "",
                            "model": cfg.get("model", "") if is_admin else "",
                            "asrMode": cfg.get("asrMode", "auto"),
                            "asrBaseUrl": cfg.get("asrBaseUrl", "") if is_admin else "",
                            "asrModel": cfg.get("asrModel", "whisper-1"),
                        },
                        "baseSkills": base_skills,
                        "genes": genes,
                        "days": days,
                        "drafts": drafts,
                    },
                )
                return

            if path == "/api/day":
                date_str = (qs.get("date") or [""])[0].strip()
                with get_conn() as conn:
                    if not date_str:
                        latest = conn.execute(
                            "SELECT date FROM daily_digests WHERE workspace_id = ? ORDER BY date DESC LIMIT 1",
                            (ws,),
                        ).fetchone()
                        date_str = latest["date"] if latest else datetime.now().strftime("%Y-%m-%d")

                    dig_row = conn.execute(
                        "SELECT * FROM daily_digests WHERE workspace_id = ? AND date = ?",
                        (ws, date_str),
                    ).fetchone()
                    digest = {"date": date_str, "day_summary": "", "events": []}
                    if dig_row:
                        try:
                            evs = json.loads(dig_row["events_json"] or "[]")
                        except Exception:
                            evs = []
                        digest = {"date": date_str, "day_summary": dig_row["day_summary"], "events": evs}

                    topic_rows = conn.execute(
                        "SELECT * FROM topics WHERE workspace_id = ? AND date = ? ORDER BY id ASC",
                        (ws, date_str),
                    ).fetchall()
                    topics = [serialize_topic_row(t) for t in topic_rows]

                self._send_json(HTTPStatus.OK, {"ok": True, "date": date_str, "digest": digest, "topics": topics})
                return

            m_rec = re.match(r"^/api/recordings/(\d+)$", path)
            if m_rec:
                rid = int(m_rec.group(1))
                with get_conn() as conn:
                    row = conn.execute(
                        "SELECT * FROM recordings WHERE id = ? AND workspace_id = ?",
                        (rid, ws),
                    ).fetchone()
                if not row:
                    self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未找到该录音"})
                    return
                rd = dict(row)
                try:
                    rd["speakers"] = json.loads(rd.get("speakers_json") or "[]")
                except Exception:
                    rd["speakers"] = []
                self._send_json(HTTPStatus.OK, {"ok": True, "recording": rd})
                return

            m_gene_exp = re.match(r"^/api/genes/(\d+)/export$", path)
            if m_gene_exp:
                gid = int(m_gene_exp.group(1))
                genes = get_genes_by_ids(ws, [gid])
                if not genes:
                    self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未找到该 Skill 基因"})
                    return
                g = genes[0]
                md_str = export_gene_as_markdown(g)
                safe_fname = urllib.parse.quote(f"{g['name']}.skill.md")
                raw = md_str.encode("utf-8")
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/markdown; charset=utf-8")
                self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{safe_fname}")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": f"未知接口：{path}"})
        except Exception as e:
            traceback.print_exc()
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(e)})

    # ---------------- POST ----------------

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        ws = self._ws_id()

        try:
            if path == "/api/auth/login":
                body = self._read_json()
                uname = (body.get("username") or body.get("userName") or "").strip()
                pw = body.get("password") or ""
                mode = (body.get("mode") or "login").strip()
                auth_res = login_or_register_user(uname, pw, mode=mode)
                ensure_user_account_initialized(auth_res["workspaceId"], auth_res["userName"])
                self._send_json(HTTPStatus.OK, {"ok": True, **auth_res})
                return

            if path == "/api/auth/logout":
                revoke_session_by_token(self._extract_token())
                self._send_json(HTTPStatus.OK, {"ok": True})
                return

            if path == "/api/auth/change-password":
                sess = self._session()
                if not sess:
                    self._send_json(HTTPStatus.UNAUTHORIZED, {"ok": False, "error": "请先登录账号"})
                    return
                body = self._read_json()
                change_own_password(
                    user_id=int(sess["user_id"]),
                    old_password=body.get("oldPassword") or "",
                    new_password=body.get("newPassword") or "",
                )
                self._send_json(HTTPStatus.OK, {"ok": True})
                return

            # 管理员专属：团队用户管理后台 API（发放账号 / 批量发号 / 编辑权限 / 重置密码 / 停用启用 / 删除）
            if path == "/api/admin/users/create":
                admin_sess = self._require_admin_session()
                if not admin_sess:
                    return
                body = self._read_json()
                created_u = admin_create_team_user(
                    username=body.get("username") or "",
                    password=body.get("password") or "",
                    display_name=body.get("displayName") or "",
                    department=body.get("department") or "",
                    role=body.get("role") or "member",
                )
                self._send_json(
                    HTTPStatus.OK,
                    {"ok": True, "createdUser": created_u, "users": list_team_users_with_stats()},
                )
                return

            if path == "/api/admin/users/batch-create":
                admin_sess = self._require_admin_session()
                if not admin_sess:
                    return
                body = self._read_json()
                items = body.get("items") if isinstance(body.get("items"), list) else []
                if not items:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "请填写至少 1 条待发放账号信息"})
                    return
                created_list: list[dict[str, Any]] = []
                skipped_list: list[dict[str, str]] = []
                for it in items:
                    if not isinstance(it, dict):
                        continue
                    u_str = (it.get("username") or "").strip()
                    p_str = (it.get("password") or "").strip()
                    if not u_str or not p_str:
                        continue
                    try:
                        cu = admin_create_team_user(
                            username=u_str,
                            password=p_str,
                            display_name=it.get("displayName") or u_str,
                            department=it.get("department") or "",
                            role=it.get("role") or "member",
                        )
                        created_list.append(
                            {
                                "id": cu["id"],
                                "username": cu["username"],
                                "displayName": cu["display_name"],
                                "department": cu["department"],
                                "role": cu["role"],
                                "password": p_str,
                            }
                        )
                    except Exception as ex_err:
                        skipped_list.append({"username": u_str, "reason": str(ex_err)})
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "created": created_list,
                        "skipped": skipped_list,
                        "users": list_team_users_with_stats(),
                    },
                )
                return

            m_adm_upd = re.match(r"^/api/admin/users/(\d+)/update$", path)
            if m_adm_upd:
                admin_sess = self._require_admin_session()
                if not admin_sess:
                    return
                target_uid = int(m_adm_upd.group(1))
                body = self._read_json()
                upd_u = admin_update_team_user(
                    actor_user_id=int(admin_sess["user_id"]),
                    target_user_id=target_uid,
                    display_name=body.get("displayName") if "displayName" in body else None,
                    department=body.get("department") if "department" in body else None,
                    role=body.get("role") if "role" in body else None,
                    status=body.get("status") if "status" in body else None,
                    new_password=body.get("newPassword") if "newPassword" in body else None,
                )
                self._send_json(
                    HTTPStatus.OK,
                    {"ok": True, "updatedUser": upd_u, "users": list_team_users_with_stats()},
                )
                return

            m_adm_del = re.match(r"^/api/admin/users/(\d+)/delete$", path)
            if m_adm_del:
                admin_sess = self._require_admin_session()
                if not admin_sess:
                    return
                target_uid = int(m_adm_del.group(1))
                body = self._read_json()
                admin_delete_team_user(
                    actor_user_id=int(admin_sess["user_id"]),
                    target_user_id=target_uid,
                    wipe_workspace=bool(body.get("wipeWorkspace", True)),
                )
                self._send_json(HTTPStatus.OK, {"ok": True, "users": list_team_users_with_stats()})
                return

            if ws == "guest_empty" and not path.startswith("/api/settings/"):
                self._send_json(HTTPStatus.UNAUTHORIZED, {"ok": False, "error": "请先登录账号"})
                return

            # 0A. Date-Sorted Recording Workbench Endpoints
            if path == "/api/workbench/recordings/transcribe":
                ctype = self.headers.get("Content-Type") or ""
                raw_bytes = self._read_body_bytes(max_bytes=MAX_UPLOAD_BYTES)
                fields, files = parse_multipart_multi(ctype, raw_bytes)
                if not files:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "请选择至少一个录音或文本文件"})
                    return

                date_str = (fields.get("date") or datetime.now().strftime("%Y-%m-%d")).strip()
                audio_dir = workspace_private_dir(ws) / "audio"
                created_recs: list[dict[str, Any]] = []

                for idx, up in enumerate(files, start=1):
                    orig_name = Path(up["filename"]).name
                    safe_name = re.sub(r"[^\w.\-\u4e00-\u9fa5]+", "_", orig_name)
                    saved_path = audio_dir / f"{date_str}_{int(datetime.now().timestamp())}_{idx}_{safe_name}"
                    saved_path.write_bytes(up["bytes"])
                    rel_path = str(saved_path.relative_to(PROJECT_ROOT))

                    try:
                        txt, dur_label, engine_used = transcribe_audio_smart(saved_path)
                    except Exception:
                        try:
                            saved_path.unlink(missing_ok=True)
                        except Exception:
                            pass
                        raise
                    char_cnt = len(re.sub(r"\s+", "", txt))
                    temp_title = format_dated_recording_title(Path(orig_name).stem or "录音", date_str)

                    with get_conn() as conn:
                        cur = conn.execute(
                            """
                            INSERT INTO recordings(
                                workspace_id, date, title, orig_filename, source_type,
                                audio_rel_path, duration_label, speaker_hint, raw_transcript,
                                attributed_transcript, speakers_json, summary, events_json,
                                key_facts, char_count, asr_engine_used, created_at
                            ) VALUES(?, ?, ?, ?, 'workflow', ?, ?, '', ?, '', '[]', '', '[]', '', ?, ?, ?)
                            """,
                            (
                                ws,
                                date_str,
                                temp_title,
                                orig_name,
                                rel_path,
                                dur_label,
                                txt.strip(),
                                char_cnt,
                                engine_used,
                                now_str(),
                            ),
                        )
                        rrow = conn.execute("SELECT * FROM recordings WHERE id = ?", (cur.lastrowid,)).fetchone()
                        rec_d = serialize_workbench_recording(rrow)
                        rec_d["draft_count"] = 0
                        created_recs.append(rec_d)

                self._send_json(HTTPStatus.OK, {"ok": True, "created": created_recs})
                return

            if path == "/api/workbench/recordings/create-text":
                body = self._read_json()
                raw_txt = (body.get("transcript") or "").strip()
                if len(re.sub(r"\s+", "", raw_txt)) < 15:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "请输入至少 15 字的录音文字或记录"})
                    return
                date_str = (body.get("date") or datetime.now().strftime("%Y-%m-%d")).strip()
                orig_name = (body.get("origFilename") or "文字录入").strip()
                char_cnt = len(re.sub(r"\s+", "", raw_txt))
                with get_conn() as conn:
                    cur = conn.execute(
                        """
                        INSERT INTO recordings(
                            workspace_id, date, title, orig_filename, source_type,
                            audio_rel_path, duration_label, speaker_hint, raw_transcript,
                            attributed_transcript, speakers_json, summary, events_json,
                            key_facts, char_count, asr_engine_used, created_at
                        ) VALUES(?, ?, ?, ?, 'workflow', '', '', '', ?, '', '[]', '', '[]', '', ?, 'text_paste', ?)
                        """,
                        (ws, date_str, "正在自动命名…", orig_name, raw_txt, char_cnt, now_str()),
                    )
                    rrow = conn.execute("SELECT * FROM recordings WHERE id = ?", (cur.lastrowid,)).fetchone()
                    rec_d = serialize_workbench_recording(rrow)
                    rec_d["draft_count"] = 0
                self._send_json(HTTPStatus.OK, {"ok": True, "recording": rec_d})
                return

            if path == "/api/workbench/recordings/create-manuscript":
                body = self._read_json()
                raw_title = re.sub(r"\s+", " ", (body.get("title") or "").strip())
                raw_content = (body.get("content") or "").strip()
                if not raw_title and not raw_content:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "请输入稿件选题标题或想法/参考素材"})
                    return

                date_str = (body.get("date") or datetime.now().strftime("%Y-%m-%d")).strip()
                duty_in = (body.get("duty") or "流量").strip()
                duty_val = duty_in if duty_in in ("流量", "人设", "变现") else "流量"
                save_as_draft = bool(body.get("saveAsDraft"))

                if raw_title:
                    clean_topic_title = re.sub(r"^\d{8}\s*[-—·]\s*", "", raw_title).strip()[:64] or raw_title[:64]
                else:
                    first_ln = next((ln.strip() for ln in raw_content.splitlines() if ln.strip()), "新建稿件")
                    first_clause = re.split(r"[。！？!?；;\n]", first_ln)[0].strip()
                    clean_topic_title = (first_clause[:36] if len(first_clause) >= 4 else first_ln[:36]) or "新建稿件"

                dated_title = format_dated_recording_title(clean_topic_title, date_str)
                effective_text = raw_content if raw_content else clean_topic_title
                char_cnt = len(re.sub(r"\s+", "", effective_text))
                summary_str = (
                    raw_content[:220] + ("…" if len(raw_content) > 220 else "")
                    if raw_content
                    else f"直接命题建稿：{clean_topic_title}"
                )
                kp_events = [
                    {
                        "id": "kp_1",
                        "title": clean_topic_title,
                        "detail": raw_content[:260] if raw_content else "围绕该选题结合个人语气 Skill 直接生成逐字稿",
                    }
                ]

                with get_conn() as conn:
                    cur = conn.execute(
                        """
                        INSERT INTO recordings(
                            workspace_id, date, title, orig_filename, source_type,
                            audio_rel_path, duration_label, speaker_hint, raw_transcript,
                            attributed_transcript, speakers_json, summary, events_json,
                            key_facts, char_count, asr_engine_used, created_at
                        ) VALUES(?, ?, ?, '直接建稿', 'manuscript', '', '', '', ?, '', '[]', ?, ?, '', ?, 'direct_draft', ?)
                        """,
                        (
                            ws,
                            date_str,
                            dated_title,
                            effective_text,
                            summary_str,
                            json.dumps(kp_events, ensure_ascii=False),
                            char_cnt,
                            now_str(),
                        ),
                    )
                    rid = int(cur.lastrowid)

                    tcur = conn.execute(
                        """
                        INSERT INTO topics(
                            workspace_id, recording_id, date, code, duty, priority, formula,
                            title, hook_3s, who_resonates, takeaway, quotes_json,
                            source_anchor, format_rec, status, created_at
                        ) VALUES(?, ?, ?, '选题 01', ?, 'S', '直接建稿', ?, '', '', ?, '[]', '手动新建稿件', '45-60秒口播', ?, ?)
                        """,
                        (
                            ws,
                            rid,
                            date_str,
                            duty_val,
                            clean_topic_title,
                            raw_content[:280] if raw_content else clean_topic_title,
                            "drafted" if save_as_draft else "candidate",
                            now_str(),
                        ),
                    )
                    tid = int(tcur.lastrowid)

                    draft_cnt = 0
                    if save_as_draft:
                        lint_res = lint_script(effective_text)
                        conn.execute(
                            """
                            INSERT INTO drafts(
                                workspace_id, recording_id, topic_id, date, duty, title, version,
                                gene_label, gene_ids_json, alt_hooks_json, body_text,
                                char_count, est_seconds, lint_hard_json, lint_warn_json,
                                auto_refined, refine_log, broll_pack_md, user_note,
                                revise_instruction, model_used, length_mode, engine_label, elapsed_ms, created_at
                            ) VALUES(?, ?, ?, ?, ?, ?, 1, '手动建稿', '[]', '[]', ?, ?, ?, ?, ?, 0, '', '', '', '', 'manual', 'short_300_500', '手动建稿', 0, ?)
                            """,
                            (
                                ws,
                                rid,
                                tid,
                                date_str,
                                duty_val,
                                clean_topic_title,
                                effective_text,
                                lint_res["charCount"],
                                lint_res["estSeconds"],
                                json.dumps(lint_res["hard"], ensure_ascii=False),
                                json.dumps(lint_res["warn"], ensure_ascii=False),
                                now_str(),
                            ),
                        )
                        draft_cnt = 1

                    rrow = conn.execute("SELECT * FROM recordings WHERE id = ?", (rid,)).fetchone()
                    rec_d = serialize_workbench_recording(rrow)
                    rec_d["draft_count"] = draft_cnt
                    rec_d["topic_count"] = 1

                self._send_json(HTTPStatus.OK, {"ok": True, "recording": rec_d})
                return

            m_rec_mdraft = re.match(r"^/api/workbench/recordings/(\d+)/manual-draft$", path)
            if m_rec_mdraft:
                rid = int(m_rec_mdraft.group(1))
                body = self._read_json()
                body_txt = (body.get("bodyText") or "").strip() or "（在此直接输入或粘贴你的口播逐字稿…）"
                with get_conn() as conn:
                    rrow = conn.execute(
                        "SELECT * FROM recordings WHERE id = ? AND workspace_id = ?",
                        (rid, ws),
                    ).fetchone()
                    if not rrow:
                        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未找到该条目"})
                        return
                    vrow = conn.execute(
                        "SELECT COALESCE(MAX(version), 0) AS mv FROM drafts WHERE workspace_id = ? AND recording_id = ?",
                        (ws, rid),
                    ).fetchone()
                    ver = int(vrow["mv"] or 0) + 1
                    lint_res = lint_script(body_txt)
                    d_title = (body.get("title") or rrow["title"] or "口播逐字稿").strip()
                    cur = conn.execute(
                        """
                        INSERT INTO drafts(
                            workspace_id, recording_id, topic_id, date, duty, title, version,
                            gene_label, gene_ids_json, alt_hooks_json, body_text,
                            char_count, est_seconds, lint_hard_json, lint_warn_json,
                            auto_refined, refine_log, broll_pack_md, user_note,
                            revise_instruction, model_used, length_mode, engine_label, elapsed_ms, created_at
                        ) VALUES(?, ?, NULL, ?, '逐字稿', ?, ?, '手动撰写', '[]', '[]', ?, ?, ?, ?, ?, 0, '', '', '', '', 'manual', 'short_300_500', '手动撰写', 0, ?)
                        """,
                        (
                            ws,
                            rid,
                            rrow["date"] or datetime.now().strftime("%Y-%m-%d"),
                            d_title,
                            ver,
                            body_txt,
                            lint_res["charCount"],
                            lint_res["estSeconds"],
                            json.dumps(lint_res["hard"], ensure_ascii=False),
                            json.dumps(lint_res["warn"], ensure_ascii=False),
                            now_str(),
                        ),
                    )
                    saved = conn.execute("SELECT * FROM drafts WHERE id = ?", (cur.lastrowid,)).fetchone()
                self._send_json(HTTPStatus.OK, {"ok": True, "draft": serialize_draft_row(saved)})
                return

            m_rec_sum = re.match(r"^/api/workbench/recordings/(\d+)/summarize$", path)
            if m_rec_sum:
                rid = int(m_rec_sum.group(1))
                body = self._read_json()
                with get_conn() as conn:
                    ex = conn.execute(
                        "SELECT * FROM recordings WHERE id = ? AND workspace_id = ?",
                        (rid, ws),
                    ).fetchone()
                if not ex:
                    self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未找到该条录音"})
                    return
                raw_txt = (body.get("transcript") if "transcript" in body else ex["raw_transcript"]) or ""
                date_str = (body.get("date") or ex["date"] or datetime.now().strftime("%Y-%m-%d")).strip()
                keep_title = bool(body.get("keepManualTitle"))
                summarize_and_extract_keypoints(
                    workspace_id=ws,
                    raw_transcript=raw_txt,
                    title=ex["title"],
                    orig_filename=ex["orig_filename"],
                    date_str=date_str,
                    recording_id=rid,
                    keep_manual_title=keep_title,
                    audio_rel_path=ex["audio_rel_path"],
                    duration_label=ex["duration_label"],
                    asr_engine_used=ex["asr_engine_used"] or "auto",
                )
                auto_mine = bool(body.get("autoMineTopics", True))
                topics_list: list[dict[str, Any]] = []
                if auto_mine:
                    try:
                        mine_self_media_topics_for_recording(ws, rid, replace_existing=True)
                    except Exception:
                        traceback.print_exc()
                with get_conn() as conn:
                    upd = conn.execute("SELECT * FROM recordings WHERE id = ?", (rid,)).fetchone()
                    cnt = conn.execute(
                        "SELECT COUNT(*) AS c FROM drafts WHERE workspace_id = ? AND recording_id = ?",
                        (ws, rid),
                    ).fetchone()["c"]
                    trows = conn.execute(
                        "SELECT * FROM topics WHERE workspace_id = ? AND recording_id = ? ORDER BY id ASC",
                        (ws, rid),
                    ).fetchall()
                    topics_list = [serialize_topic_row(t) for t in trows]
                rec_d = serialize_workbench_recording(upd)
                rec_d["draft_count"] = cnt
                self._send_json(HTTPStatus.OK, {"ok": True, "recording": rec_d, "topics": topics_list})
                return

            m_rec_mine = re.match(r"^/api/workbench/recordings/(\d+)/mine-topics$", path)
            if m_rec_mine:
                rid = int(m_rec_mine.group(1))
                body = self._read_json()
                focus_kps = body.get("focusKeypoints") if isinstance(body.get("focusKeypoints"), list) else None
                replace_ex = bool(body.get("replaceExisting", True))
                mine_self_media_topics_for_recording(
                    workspace_id=ws,
                    recording_id=rid,
                    focus_keypoints=focus_kps,
                    replace_existing=replace_ex,
                )
                with get_conn() as conn:
                    trows = conn.execute(
                        "SELECT * FROM topics WHERE workspace_id = ? AND recording_id = ? ORDER BY id ASC",
                        (ws, rid),
                    ).fetchall()
                self._send_json(HTTPStatus.OK, {"ok": True, "topics": [serialize_topic_row(t) for t in trows]})
                return

            m_rec_ctop = re.match(r"^/api/workbench/recordings/(\d+)/custom-topic$", path)
            if m_rec_ctop:
                rid = int(m_rec_ctop.group(1))
                body = self._read_json()
                t_title = (body.get("title") or "").strip()
                if not t_title:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "请输入选题标题"})
                    return
                with get_conn() as conn:
                    ex = conn.execute(
                        "SELECT date FROM recordings WHERE id = ? AND workspace_id = ?",
                        (rid, ws),
                    ).fetchone()
                    if not ex:
                        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未找到该录音"})
                        return
                    cnt = conn.execute(
                        "SELECT COUNT(*) AS c FROM topics WHERE workspace_id = ? AND recording_id = ?",
                        (ws, rid),
                    ).fetchone()["c"]
                    code = f"选题 {int(cnt) + 1:02d}"
                    gq = (body.get("golden_quote") or "").strip()
                    duty_in = (body.get("duty") or "流量").strip()
                    duty_val = duty_in if duty_in in ("流量", "人设", "变现") else "流量"
                    conn.execute(
                        """
                        INSERT INTO topics(
                            workspace_id, recording_id, date, code, duty, priority, formula,
                            title, hook_3s, who_resonates, takeaway, identity_anchor,
                            quotes_json, source_anchor, format_rec, desensitize_note, status, created_at
                        ) VALUES(?, ?, ?, ?, ?, 'S', '', ?, ?, '', ?, '', ?, '', '45-60秒', '', 'candidate', ?)
                        """,
                        (
                            ws,
                            rid,
                            ex["date"],
                            code,
                            duty_val,
                            t_title[:90],
                            (body.get("hook_3s") or "").strip()[:90],
                            (body.get("angle") or "").strip(),
                            json.dumps([gq] if gq else [], ensure_ascii=False),
                            now_str(),
                        ),
                    )
                    trows = conn.execute(
                        "SELECT * FROM topics WHERE workspace_id = ? AND recording_id = ? ORDER BY id ASC",
                        (ws, rid),
                    ).fetchall()
                self._send_json(HTTPStatus.OK, {"ok": True, "topics": [serialize_topic_row(t) for t in trows]})
                return

            m_top_del = re.match(r"^/api/workbench/topics/(\d+)/delete$", path)
            if m_top_del:
                tid = int(m_top_del.group(1))
                with get_conn() as conn:
                    conn.execute("DELETE FROM topics WHERE id = ? AND workspace_id = ?", (tid, ws))
                self._send_json(HTTPStatus.OK, {"ok": True, "deletedId": tid})
                return

            m_rec_ren = re.match(r"^/api/workbench/recordings/(\d+)/auto-rename$", path)
            if m_rec_ren:
                rid = int(m_rec_ren.group(1))
                with get_conn() as conn:
                    ex = conn.execute(
                        "SELECT * FROM recordings WHERE id = ? AND workspace_id = ?",
                        (rid, ws),
                    ).fetchone()
                if not ex:
                    self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未找到该条录音"})
                    return
                core_title = auto_rename_recording_title(ex["raw_transcript"], ex["summary"])
                new_title = format_dated_recording_title(core_title, ex["date"])
                with get_conn() as conn:
                    conn.execute(
                        "UPDATE recordings SET title = ? WHERE id = ? AND workspace_id = ?",
                        (new_title, rid, ws),
                    )
                    upd = conn.execute("SELECT * FROM recordings WHERE id = ?", (rid,)).fetchone()
                self._send_json(HTTPStatus.OK, {"ok": True, "title": new_title, "recording": serialize_workbench_recording(upd)})
                return

            m_rec_upd = re.match(r"^/api/workbench/recordings/(\d+)/update$", path)
            if m_rec_upd:
                rid = int(m_rec_upd.group(1))
                body = self._read_json()
                with get_conn() as conn:
                    ex = conn.execute(
                        "SELECT * FROM recordings WHERE id = ? AND workspace_id = ?",
                        (rid, ws),
                    ).fetchone()
                    if not ex:
                        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未找到该条录音"})
                        return
                    new_date = (body.get("date") if "date" in body else ex["date"]).strip() or ex["date"]
                    raw_title = (body.get("title") if "title" in body else ex["title"]).strip() or ex["title"]
                    new_title = format_dated_recording_title(raw_title, new_date)
                    new_tr = (body.get("raw_transcript") if "raw_transcript" in body else ex["raw_transcript"]).strip()
                    new_sum = (body.get("summary") if "summary" in body else ex["summary"]).strip()
                    if "keypoints" in body and isinstance(body["keypoints"], list):
                        new_ev = json.dumps(body["keypoints"], ensure_ascii=False)
                    else:
                        new_ev = ex["events_json"]
                    char_cnt = len(re.sub(r"\s+", "", new_tr))
                    conn.execute(
                        """
                        UPDATE recordings
                        SET title = ?, date = ?, raw_transcript = ?, summary = ?, events_json = ?, char_count = ?
                        WHERE id = ? AND workspace_id = ?
                        """,
                        (new_title[:80], new_date, new_tr, new_sum, new_ev, char_cnt, rid, ws),
                    )
                    upd = conn.execute("SELECT * FROM recordings WHERE id = ?", (rid,)).fetchone()
                self._send_json(HTTPStatus.OK, {"ok": True, "recording": serialize_workbench_recording(upd)})
                return

            if path == "/api/workbench/recordings/batch":
                body = self._read_json()
                act = (body.get("action") or "").strip()
                raw_ids = body.get("recordingIds") if isinstance(body.get("recordingIds"), list) else []
                rids = [int(x) for x in raw_ids if str(x).isdigit()]
                if not rids:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "请先勾选至少 1 条录音"})
                    return
                placeholders = ",".join("?" for _ in rids)
                if act == "delete":
                    with get_conn() as conn:
                        conn.execute(
                            f"DELETE FROM drafts WHERE workspace_id = ? AND recording_id IN ({placeholders})",
                            [ws, *rids],
                        )
                        conn.execute(
                            f"DELETE FROM topics WHERE workspace_id = ? AND recording_id IN ({placeholders})",
                            [ws, *rids],
                        )
                        conn.execute(
                            f"DELETE FROM recordings WHERE workspace_id = ? AND id IN ({placeholders})",
                            [ws, *rids],
                        )
                    self._send_json(HTTPStatus.OK, {"ok": True, "deletedIds": rids})
                    return
                if act == "move_date":
                    target_date = (body.get("targetDate") or "").strip()
                    if not re.match(r"^\d{4}-\d{2}-\d{2}$", target_date):
                        self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "请选择有效的目标日期"})
                        return
                    updated_items = []
                    with get_conn() as conn:
                        rows = conn.execute(
                            f"SELECT id, title FROM recordings WHERE workspace_id = ? AND id IN ({placeholders})",
                            [ws, *rids],
                        ).fetchall()
                        for r in rows:
                            nt = format_dated_recording_title(r["title"], target_date)
                            conn.execute(
                                "UPDATE recordings SET date = ?, title = ? WHERE id = ? AND workspace_id = ?",
                                (target_date, nt, r["id"], ws),
                            )
                            conn.execute(
                                "UPDATE topics SET date = ? WHERE recording_id = ? AND workspace_id = ?",
                                (target_date, r["id"], ws),
                            )
                            updated_items.append({"id": int(r["id"]), "date": target_date, "title": nt})
                    self._send_json(HTTPStatus.OK, {"ok": True, "updated": updated_items})
                    return
                self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": f"不支持的批量操作：{act}"})
                return

            m_rec_del = re.match(r"^/api/workbench/recordings/(\d+)/delete$", path)
            if m_rec_del:
                rid = int(m_rec_del.group(1))
                with get_conn() as conn:
                    conn.execute("DELETE FROM drafts WHERE recording_id = ? AND workspace_id = ?", (rid, ws))
                    conn.execute("DELETE FROM topics WHERE recording_id = ? AND workspace_id = ?", (rid, ws))
                    conn.execute("DELETE FROM recordings WHERE id = ? AND workspace_id = ?", (rid, ws))
                self._send_json(HTTPStatus.OK, {"ok": True, "deletedId": rid})
                return

            m_dr_del = re.match(r"^/api/drafts/(\d+)/delete$", path)
            if m_dr_del:
                did = int(m_dr_del.group(1))
                with get_conn() as conn:
                    conn.execute("DELETE FROM drafts WHERE id = ? AND workspace_id = ?", (did, ws))
                self._send_json(HTTPStatus.OK, {"ok": True, "deletedId": did})
                return

            # 0B. Clean Box-to-Box Workflow Endpoints
            if path == "/api/workflow/transcribe":
                ctype = self.headers.get("Content-Type") or ""
                raw_bytes = self._read_body_bytes(max_bytes=MAX_UPLOAD_BYTES)
                _, files = parse_multipart_multi(ctype, raw_bytes)
                if not files:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "请上传至少一个录音或文本文件"})
                    return

                date_str = datetime.now().strftime("%Y-%m-%d")
                audio_dir = workspace_private_dir(ws) / "audio"
                segments_out: list[str] = []
                file_infos: list[dict[str, Any]] = []
                last_rel_path = ""
                engines_used: list[str] = []
                durations: list[str] = []

                for idx, up in enumerate(files, start=1):
                    orig_name = Path(up["filename"]).name
                    safe_name = re.sub(r"[^\w.\-\u4e00-\u9fa5]+", "_", orig_name)
                    saved_path = audio_dir / f"{date_str}_{int(datetime.now().timestamp())}_{idx}_{safe_name}"
                    saved_path.write_bytes(up["bytes"])
                    last_rel_path = str(saved_path.relative_to(PROJECT_ROOT))

                    txt, dur_label, engine_used = transcribe_audio_smart(saved_path)
                    if dur_label:
                        durations.append(dur_label)
                    if engine_used and engine_used not in engines_used:
                        engines_used.append(engine_used)
                    file_infos.append(
                        {
                            "name": orig_name,
                            "duration": dur_label,
                            "engine": engine_used,
                            "chars": len(re.sub(r"\s+", "", txt)),
                        }
                    )
                    if len(files) > 1:
                        segments_out.append(f"【录音 {idx}：{orig_name}】\n{txt.strip()}")
                    else:
                        segments_out.append(txt.strip())

                combined_txt = "\n\n".join(s for s in segments_out if s).strip()
                title_guess = (
                    Path(files[0]["filename"]).stem
                    if len(files) == 1
                    else f"{Path(files[0]['filename']).stem} 等 {len(files)} 段录音"
                )
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "title": title_guess,
                        "transcript": combined_txt,
                        "charCount": len(re.sub(r"\s+", "", combined_txt)),
                        "durationLabel": " + ".join(durations),
                        "asrEngine": ",".join(engines_used) or "auto",
                        "audioRelPath": last_rel_path,
                        "files": file_infos,
                    },
                )
                return

            if path == "/api/workflow/summarize":
                body = self._read_json()
                res = summarize_and_extract_keypoints(
                    workspace_id=ws,
                    raw_transcript=body.get("transcript") or "",
                    title=body.get("title") or "",
                    audio_rel_path=body.get("audioRelPath") or "",
                    duration_label=body.get("durationLabel") or "",
                    asr_engine_used=body.get("asrEngine") or "text_paste",
                )
                self._send_json(HTTPStatus.OK, {"ok": True, "result": res})
                return

            if path == "/api/workflow/generate-stream":
                body = self._read_json()
                self._handle_stream_workflow_draft(ws, body)
                return

            # 1. Recording & Text Ingestion
            if path == "/api/ingest/text":
                body = self._read_json()
                date_str = (body.get("date") or datetime.now().strftime("%Y-%m-%d")).strip()
                title = (body.get("title") or f"{date_str} 录音复盘").strip()
                res = ingest_recording_pipeline(
                    workspace_id=ws,
                    date_str=date_str,
                    title=title,
                    raw_transcript=body.get("rawText") or "",
                    source_type=(body.get("sourceType") or "recording").strip(),
                    speaker_hint=(body.get("speakerHint") or "").strip(),
                    asr_engine_used="text_paste",
                )
                self._send_json(HTTPStatus.OK, {"ok": True, "result": res})
                return

            if path == "/api/ingest/upload":
                ctype = self.headers.get("Content-Type") or ""
                raw_bytes = self._read_body_bytes(max_bytes=MAX_UPLOAD_BYTES)
                fields, files = parse_multipart_multi(ctype, raw_bytes)
                if not files:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "未收到音频或文本文件"})
                    return
                up = files[0]
                orig_name = Path(up["filename"]).name
                safe_name = re.sub(r"[^\w.\-\u4e00-\u9fa5]+", "_", orig_name)
                date_str = (fields.get("date") or datetime.now().strftime("%Y-%m-%d")).strip()
                title = (fields.get("title") or Path(orig_name).stem).strip()
                speaker_hint = (fields.get("speakerHint") or "").strip()

                audio_dir = workspace_private_dir(ws) / "audio"
                saved_path = audio_dir / f"{date_str}_{int(datetime.now().timestamp())}_{safe_name}"
                saved_path.write_bytes(up["bytes"])

                transcript_txt, dur_label, engine_used = transcribe_audio_smart(saved_path)
                res = ingest_recording_pipeline(
                    workspace_id=ws,
                    date_str=date_str,
                    title=title,
                    raw_transcript=transcript_txt,
                    source_type="recording",
                    audio_rel_path=str(saved_path.relative_to(PROJECT_ROOT)),
                    duration_label=dur_label,
                    speaker_hint=speaker_hint,
                    asr_engine_used=engine_used,
                )
                self._send_json(HTTPStatus.OK, {"ok": True, "result": res})
                return

            if path == "/api/topics/custom":
                body = self._read_json()
                title = (body.get("title") or "").strip()
                if not title:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "请填写选题标题"})
                    return
                date_str = (body.get("date") or datetime.now().strftime("%Y-%m-%d")).strip()
                duty = body.get("duty") if body.get("duty") in ("流量", "人设", "变现") else "流量"
                with get_conn() as conn:
                    cnt = conn.execute("SELECT COUNT(*) AS c FROM topics WHERE workspace_id = ?", (ws,)).fetchone()["c"]
                    code = f"#{int(cnt) + 1:03d}"
                    cur = conn.execute(
                        """
                        INSERT INTO topics(
                            workspace_id, recording_id, date, code, duty, priority, formula,
                            title, hook_3s, who_resonates, takeaway, quotes_json,
                            source_anchor, format_rec, status, created_at
                        ) VALUES(?, NULL, ?, ?, ?, 'S', '💬 手动命题', ?, ?, ?, ?, '[]', '手动创建', '45-60秒口播', 'candidate', ?)
                        """,
                        (
                            ws,
                            date_str,
                            code,
                            duty,
                            title,
                            (body.get("hook_3s") or "").strip(),
                            (body.get("who_resonates") or "").strip(),
                            (body.get("takeaway") or "").strip(),
                            now_str(),
                        ),
                    )
                    row = conn.execute("SELECT * FROM topics WHERE id = ?", (cur.lastrowid,)).fetchone()
                self._send_json(HTTPStatus.OK, {"ok": True, "topic": serialize_topic_row(row)})
                return

            # 2. Skill Gene Upload (Batch files!), Distill, Create/Edit & Delete (100% isolated per user workspace)
            if path == "/api/genes/upload":
                if not self._session():
                    self._send_json(HTTPStatus.UNAUTHORIZED, {"ok": False, "error": "请先登录账号"})
                    return
                ctype = self.headers.get("Content-Type") or ""
                raw_bytes = self._read_body_bytes(max_bytes=30 * 1024 * 1024)
                fields, files = parse_multipart_multi(ctype, raw_bytes)
                if not files:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "请选择至少 1 个本地 Skill 文件（.md / .txt / .json）"})
                    return

                mode = (fields.get("uploadMode") or "direct").strip()  # "direct" | "distill"
                created_genes: list[dict[str, Any]] = []

                with get_conn() as conn:
                    for f in files:
                        raw_txt = f["bytes"].decode("utf-8", errors="replace").strip()
                        if not raw_txt:
                            continue
                        if mode == "distill":
                            dist = distill_new_skill_gene(
                                samples_or_brief=raw_txt,
                                desired_name=Path(f["filename"]).stem,
                            )
                            parsed_g = {
                                "name": dist.get("name") or Path(f["filename"]).stem,
                                "category": dist.get("category") or "persona",
                                "tagline": dist.get("tagline") or "",
                                "tone_keywords": dist.get("tone_keywords") or "",
                                "taboo_words": dist.get("taboo_words") or "",
                                "content_md": dist.get("content_md") or raw_txt,
                                "samples": [{"title": f["filename"], "body": raw_txt[:800]}],
                                "source_filename": f["filename"],
                            }
                        else:
                            parsed_g = parse_uploaded_skill_gene(f["filename"], raw_txt)

                        color = GENE_COLORS.get(parsed_g["category"], "#176C6B")
                        cur = conn.execute(
                            """
                            INSERT INTO skill_genes(
                                workspace_id, is_preset, is_shared, name, category, badge_color,
                                tagline, tone_keywords, taboo_words, content_md, samples_json,
                                source_filename, created_at, updated_at
                            ) VALUES(?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                ws,
                                parsed_g["name"],
                                parsed_g["category"],
                                color,
                                parsed_g["tagline"],
                                parsed_g["tone_keywords"],
                                parsed_g["taboo_words"],
                                parsed_g["content_md"],
                                json.dumps(parsed_g.get("samples") or [], ensure_ascii=False),
                                parsed_g["source_filename"],
                                now_str(),
                                now_str(),
                            ),
                        )
                        row = conn.execute("SELECT * FROM skill_genes WHERE id = ?", (cur.lastrowid,)).fetchone()
                        created_genes.append(dict(row))

                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "created": created_genes,
                        "genes": list_available_genes(ws),
                    },
                )
                return

            if path == "/api/genes/distill":
                if not self._session():
                    self._send_json(HTTPStatus.UNAUTHORIZED, {"ok": False, "error": "请先登录账号"})
                    return
                body = self._read_json()
                dist = distill_new_skill_gene(
                    samples_or_brief=body.get("samplesOrBrief") or "",
                    desired_name=body.get("name") or "",
                    category_hint=body.get("category") or "persona",
                )
                cat = dist.get("category") if dist.get("category") in ("persona", "cinematic", "scene") else "persona"
                color = GENE_COLORS.get(cat, "#D9642A")
                with get_conn() as conn:
                    cur = conn.execute(
                        """
                        INSERT INTO skill_genes(
                            workspace_id, is_preset, is_shared, name, category, badge_color,
                            tagline, tone_keywords, taboo_words, content_md, samples_json,
                            source_filename, created_at, updated_at
                        ) VALUES(?, 0, 0, ?, ?, ?, ?, ?, ?, ?, '[]', 'ai_distilled.skill.md', ?, ?)
                        """,
                        (
                            ws,
                            (dist.get("name") or "新炼制口吻基因")[:48],
                            cat,
                            color,
                            (dist.get("tagline") or "")[:140],
                            (dist.get("tone_keywords") or "")[:180],
                            (dist.get("taboo_words") or "")[:180],
                            (dist.get("content_md") or "").strip(),
                            now_str(),
                            now_str(),
                        ),
                    )
                    new_id = int(cur.lastrowid)
                self._send_json(
                    HTTPStatus.OK,
                    {"ok": True, "newGeneId": new_id, "genes": list_available_genes(ws)},
                )
                return

            if path == "/api/genes/save":
                if not self._session():
                    self._send_json(HTTPStatus.UNAUTHORIZED, {"ok": False, "error": "请先登录账号"})
                    return
                body = self._read_json()
                gid = body.get("id")
                name = (body.get("name") or "").strip()
                content_md = (body.get("content_md") or "").strip()
                if not name or not content_md:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "基因名称与规则内容不能为空"})
                    return
                cat = body.get("category") if body.get("category") in ("persona", "cinematic", "scene", "uploaded") else "persona"
                color = GENE_COLORS.get(cat, "#D9642A")

                with get_conn() as conn:
                    if gid:
                        existing = conn.execute(
                            "SELECT * FROM skill_genes WHERE id = ? AND workspace_id = ?",
                            (int(gid), ws),
                        ).fetchone()
                        if not existing:
                            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未找到你的该项 Skill"})
                            return
                        conn.execute(
                            """
                            UPDATE skill_genes
                            SET name = ?, category = ?, badge_color = ?, tagline = ?,
                                tone_keywords = ?, taboo_words = ?, content_md = ?, is_shared = 0, updated_at = ?
                            WHERE id = ? AND workspace_id = ?
                            """,
                            (
                                name[:48],
                                cat,
                                color,
                                (body.get("tagline") or "").strip(),
                                (body.get("tone_keywords") or "").strip(),
                                (body.get("taboo_words") or "").strip(),
                                content_md,
                                now_str(),
                                int(gid),
                                ws,
                            ),
                        )
                        saved_id = int(gid)
                    else:
                        cur = conn.execute(
                            """
                            INSERT INTO skill_genes(
                                workspace_id, is_preset, is_shared, name, category, badge_color,
                                tagline, tone_keywords, taboo_words, content_md, samples_json,
                                source_filename, created_at, updated_at
                            ) VALUES(?, 0, 0, ?, ?, ?, ?, ?, ?, ?, '[]', 'custom.skill.md', ?, ?)
                            """,
                            (
                                ws,
                                name[:48],
                                cat,
                                color,
                                (body.get("tagline") or "").strip(),
                                (body.get("tone_keywords") or "").strip(),
                                (body.get("taboo_words") or "").strip(),
                                content_md,
                                now_str(),
                                now_str(),
                            ),
                        )
                        saved_id = int(cur.lastrowid)
                self._send_json(HTTPStatus.OK, {"ok": True, "savedGeneId": saved_id, "genes": list_available_genes(ws)})
                return

            m_gene_del = re.match(r"^/api/genes/(\d+)/delete$", path)
            if m_gene_del:
                gid = int(m_gene_del.group(1))
                with get_conn() as conn:
                    conn.execute("DELETE FROM skill_genes WHERE id = ? AND workspace_id = ?", (gid, ws))
                self._send_json(HTTPStatus.OK, {"ok": True, "genes": list_available_genes(ws)})
                return

            # 3. Live Lint, Dual-Skill Fusion Streaming Generation & Gate 3 B-roll
            if path == "/api/lint":
                body = self._read_json()
                gene_ids = body.get("geneIds") or []
                genes = get_genes_by_ids(ws, gene_ids)
                extra_taboos: list[str] = []
                for g in genes:
                    for tok in re.split(r"[、，,/|\s]+", g.get("taboo_words") or ""):
                        t = tok.strip().strip("「」“”\"'")
                        if 2 <= len(t) <= 8:
                            extra_taboos.append(t)
                res = lint_script(body.get("text") or "", extra_taboos=extra_taboos)
                self._send_json(HTTPStatus.OK, {"ok": True, "lint": res})
                return

            if path == "/api/drafts/stream":
                body = self._read_json()
                self._handle_stream_fusion_draft(ws, body)
                return

            m_dr_save = re.match(r"^/api/drafts/(\d+)/save$", path)
            if m_dr_save:
                did = int(m_dr_save.group(1))
                body = self._read_json()
                new_text = (body.get("bodyText") or "").strip()
                new_title = (body.get("title") or "").strip()
                lint_res = lint_script(new_text)
                with get_conn() as conn:
                    ex = conn.execute("SELECT * FROM drafts WHERE id = ? AND workspace_id = ?", (did, ws)).fetchone()
                    if not ex:
                        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "稿件不存在"})
                        return
                    conn.execute(
                        """
                        UPDATE drafts SET title = ?, body_text = ?, char_count = ?, est_seconds = ?,
                        lint_hard_json = ?, lint_warn_json = ? WHERE id = ? AND workspace_id = ?
                        """,
                        (
                            new_title or ex["title"],
                            new_text,
                            lint_res["charCount"],
                            lint_res["estSeconds"],
                            json.dumps(lint_res["hard"], ensure_ascii=False),
                            json.dumps(lint_res["warn"], ensure_ascii=False),
                            did,
                            ws,
                        ),
                    )
                    upd = conn.execute("SELECT * FROM drafts WHERE id = ?", (did,)).fetchone()
                self._send_json(HTTPStatus.OK, {"ok": True, "draft": serialize_draft_row(upd), "lint": lint_res})
                return

            m_dr_absorb = re.match(r"^/api/drafts/(\d+)/absorb-to-gene$", path)
            if m_dr_absorb:
                did = int(m_dr_absorb.group(1))
                body = self._read_json()
                target_gid = int(body.get("geneId") or 0)
                with get_conn() as conn:
                    dr = conn.execute("SELECT * FROM drafts WHERE id = ? AND workspace_id = ?", (did, ws)).fetchone()
                    gene = conn.execute(
                        "SELECT * FROM skill_genes WHERE id = ? AND workspace_id = ?",
                        (target_gid, ws),
                    ).fetchone()
                    if not dr or not gene:
                        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未找到目标稿件或你的个人 Skill"})
                        return
                    try:
                        samples = json.loads(gene["samples_json"] or "[]")
                    except Exception:
                        samples = []
                    samples = [s for s in samples if s.get("title") != dr["title"]]
                    samples.append({"title": dr["title"], "body": dr["body_text"][:1400]})
                    samples = samples[-6:]

                    conn.execute(
                        "UPDATE skill_genes SET samples_json = ?, updated_at = ? WHERE id = ? AND workspace_id = ?",
                        (json.dumps(samples, ensure_ascii=False), now_str(), target_gid, ws),
                    )
                    final_gid = target_gid
                self._send_json(HTTPStatus.OK, {"ok": True, "geneId": final_gid, "genes": list_available_genes(ws)})
                return

            m_dr_broll = re.match(r"^/api/drafts/(\d+)/broll$", path)
            if m_dr_broll:
                did = int(m_dr_broll.group(1))
                with get_conn() as conn:
                    dr = conn.execute("SELECT * FROM drafts WHERE id = ? AND workspace_id = ?", (did, ws)).fetchone()
                    if not dr:
                        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未找到该稿件"})
                        return
                    tp = None
                    if dr["topic_id"]:
                        trow = conn.execute("SELECT * FROM topics WHERE id = ?", (dr["topic_id"],)).fetchone()
                        tp = dict(trow) if trow else None
                md = generate_broll_pack(draft=dict(dr), topic=tp)
                with get_conn() as conn:
                    conn.execute("UPDATE drafts SET broll_pack_md = ? WHERE id = ?", (md, did))
                    upd = conn.execute("SELECT * FROM drafts WHERE id = ?", (did,)).fetchone()
                self._send_json(HTTPStatus.OK, {"ok": True, "draft": serialize_draft_row(upd)})
                return

            # 4. Base Skill & Global Gateway Settings (Protected by Admin Passcode)
            if path == "/api/settings/model":
                body = self._read_json()
                if not self._check_admin_passcode(body):
                    self._send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "管理员口令错误（默认口令 matisse888）"})
                    return
                cfg = get_model_settings()
                for k in ("provider", "model", "asrMode", "asrModel"):
                    if k in body and isinstance(body[k], str):
                        cfg[k] = body[k].strip()
                if "baseUrl" in body and isinstance(body["baseUrl"], str):
                    cfg["baseUrl"] = normalize_base_url(body["baseUrl"])
                if "asrBaseUrl" in body and isinstance(body["asrBaseUrl"], str):
                    cfg["asrBaseUrl"] = normalize_base_url(body["asrBaseUrl"])
                if isinstance(body.get("apiKey"), str) and body["apiKey"].strip():
                    cfg["apiKey"] = body["apiKey"].strip()
                if isinstance(body.get("newAdminPasscode"), str) and len(body["newAdminPasscode"].strip()) >= 4:
                    cfg["adminPasscode"] = body["newAdminPasscode"].strip()
                set_system_setting("model_settings", cfg)
                if isinstance(body.get("generationEngines"), list):
                    save_generation_engines(body["generationEngines"])
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "hasApiKey": bool(cfg.get("apiKey")),
                        "apiKeyMasked": mask_secret(cfg.get("apiKey", "")),
                        "generationEngines": get_public_generation_engines(),
                    },
                )
                return

            if path == "/api/settings/probe-models":
                body = self._read_json()
                cfg = get_model_settings()
                base = normalize_base_url(body.get("baseUrl") or cfg.get("baseUrl") or "")
                key = (body.get("apiKey") or "").strip() or cfg.get("apiKey", "")
                models = list_remote_models(base, key)
                self._send_json(HTTPStatus.OK, {"ok": True, "models": models})
                return

            if path == "/api/settings/base-skills":
                body = self._read_json()
                if not self._check_admin_passcode(body):
                    self._send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "修改原本基础 Skill 需输入管理员口令"})
                    return
                sk_id = body.get("id")
                name = (body.get("name") or "").strip()
                content_md = (body.get("content_md") or "").strip()
                cat = body.get("category") if body.get("category") in ("locked", "default_on", "optional") else "default_on"
                desc = (body.get("description") or "").strip()
                if not name or not content_md:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "基础 Skill 名称与内容不能为空"})
                    return
                with get_conn() as conn:
                    if sk_id:
                        conn.execute(
                            "UPDATE base_skills SET name=?, category=?, description=?, content_md=?, updated_at=? WHERE id=?",
                            (name, cat, desc, content_md, now_str(), int(sk_id)),
                        )
                    else:
                        slug = f"base-{int(datetime.now().timestamp())}"
                        conn.execute(
                            "INSERT INTO base_skills(slug, name, category, description, content_md, sort_order, is_enabled, updated_at) VALUES(?,?,?, ?,?,50,1,?)",
                            (slug, name, cat, desc, content_md, now_str()),
                        )
                self._send_json(HTTPStatus.OK, {"ok": True, "baseSkills": get_all_base_skills()})
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": f"未知接口：{path}"})
        except Exception as e:
            traceback.print_exc()
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(e)})

    # ---------------- SSE Dual-Skill Fusion Generator ----------------

    def _handle_stream_fusion_draft(self, ws: str, body: dict[str, Any]) -> None:
        topic_id = body.get("topicId")
        gene_ids = body.get("geneIds") or []
        enabled_base_slugs = body.get("enabledBaseSlugs")
        user_note = (body.get("userNote") or "").strip()
        revise_prev = (body.get("revisePreviousText") or "").strip()
        revise_inst = (body.get("reviseInstruction") or "").strip()
        auto_refine_flag = bool(body.get("autoRefine", True))

        topic: dict[str, Any] = {}
        recording_context = ""
        with get_conn() as conn:
            if topic_id:
                trow = conn.execute(
                    "SELECT * FROM topics WHERE id = ? AND workspace_id = ?", (int(topic_id), ws)
                ).fetchone()
                if not trow:
                    self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未找到选中的选题"})
                    return
                topic = dict(trow)
                if topic.get("recording_id"):
                    rrow = conn.execute(
                        "SELECT summary, key_facts, attributed_transcript FROM recordings WHERE id = ? AND workspace_id = ?",
                        (topic["recording_id"], ws),
                    ).fetchone()
                    if rrow:
                        recording_context = (
                            f"录音摘要：{rrow['summary']}\n关键事实：{rrow['key_facts']}\n"
                            f"{(rrow['attributed_transcript'] or '')[:1200]}"
                        )
            else:
                topic = {
                    "id": None,
                    "code": "自由命题",
                    "date": (body.get("date") or datetime.now().strftime("%Y-%m-%d")).strip(),
                    "duty": body.get("duty") or "流量",
                    "title": (body.get("title") or "未命名口播稿").strip(),
                    "hook_3s": (body.get("hook_3s") or "").strip(),
                    "who_resonates": "",
                    "takeaway": (body.get("takeaway") or "").strip(),
                }

        cfg = get_model_settings()
        active_base = resolve_active_base_skills(enabled_base_slugs)
        implanted_genes = get_genes_by_ids(ws, gene_ids)

        sys_p, usr_p, extra_taboos, gene_label = build_fusion_writing_prompts(
            active_base_skills=active_base,
            implanted_genes=implanted_genes,
            topic=topic,
            recording_context=recording_context,
            user_note=user_note,
            revise_prev=revise_prev,
            revise_inst=revise_inst,
        )

        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        def emit_sse(ev: str, obj: dict[str, Any]) -> None:
            self.wfile.write(f"event: {ev}\ndata: {json.dumps(obj, ensure_ascii=False)}\n\n".encode("utf-8"))
            self.wfile.flush()

        try:
            emit_sse(
                "stage",
                {
                    "stage": "fusing",
                    "message": f"正在融合【原本基础 Skill ×{len(active_base)}】+【植入基因：{gene_label}】流式生成…",
                },
            )
            gen = stream_llm(cfg, system_prompt=sys_p, user_prompt=usr_p)
            chunks: list[str] = []
            model_used = cfg.get("model", "")
            elapsed_ms = 0
            while True:
                try:
                    delta = next(gen)
                    chunks.append(delta)
                    emit_sse("delta", {"text": delta})
                except StopIteration as stop:
                    if stop.value:
                        _, model_used, elapsed_ms = stop.value
                    break

            hooks, body_clean = parse_generated_draft_output("".join(chunks))
            body_clean = mechanical_punct_cleanup(body_clean)
            lint_res = lint_script(body_clean, extra_taboos=extra_taboos)

            auto_refined = 0
            refine_log = ""
            if auto_refine_flag and lint_res["hardCount"] > 0:
                emit_sse(
                    "stage",
                    {
                        "stage": "refining",
                        "message": f"检出 {lint_res['hardCount']} 处 AI 腔硬伤，正在保持【{gene_label}】口吻自动二次回炉清零…",
                    },
                )
                refined_body, rlog = surgical_de_ai_refine(
                    body_text=body_clean,
                    hard_hits=lint_res["hard"],
                    gene_label=gene_label,
                    cfg=cfg,
                )
                new_lint = lint_script(refined_body, extra_taboos=extra_taboos)
                if new_lint["hardCount"] <= lint_res["hardCount"]:
                    body_clean = refined_body
                    lint_res = new_lint
                    auto_refined = 1
                    refine_log = rlog

            with get_conn() as conn:
                tid_val = int(topic["id"]) if topic.get("id") else None
                if tid_val:
                    vrow = conn.execute(
                        "SELECT COALESCE(MAX(version), 0) AS mv FROM drafts WHERE workspace_id = ? AND topic_id = ?",
                        (ws, tid_val),
                    ).fetchone()
                    version = int(vrow["mv"] or 0) + 1
                    conn.execute("UPDATE topics SET status = 'drafted' WHERE id = ? AND workspace_id = ?", (tid_val, ws))
                else:
                    vrow = conn.execute(
                        "SELECT COALESCE(MAX(version), 0) AS mv FROM drafts WHERE workspace_id = ? AND title = ?",
                        (ws, topic["title"]),
                    ).fetchone()
                    version = int(vrow["mv"] or 0) + 1

                cur = conn.execute(
                    """
                    INSERT INTO drafts(
                        workspace_id, topic_id, date, duty, title, version,
                        gene_label, gene_ids_json, alt_hooks_json, body_text,
                        char_count, est_seconds, lint_hard_json, lint_warn_json,
                        auto_refined, refine_log, broll_pack_md, user_note,
                        revise_instruction, model_used, elapsed_ms, created_at
                    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)
                    """,
                    (
                        ws,
                        tid_val,
                        topic.get("date") or datetime.now().strftime("%Y-%m-%d"),
                        topic.get("duty") or "流量",
                        topic.get("title") or "口播成稿",
                        version,
                        gene_label,
                        json.dumps([g["id"] for g in implanted_genes], ensure_ascii=False),
                        json.dumps(hooks, ensure_ascii=False),
                        body_clean,
                        lint_res["charCount"],
                        lint_res["estSeconds"],
                        json.dumps(lint_res["hard"], ensure_ascii=False),
                        json.dumps(lint_res["warn"], ensure_ascii=False),
                        auto_refined,
                        refine_log,
                        user_note,
                        revise_inst,
                        model_used,
                        elapsed_ms,
                        now_str(),
                    ),
                )
                saved = conn.execute("SELECT * FROM drafts WHERE id = ?", (cur.lastrowid,)).fetchone()

            emit_sse("done", {"draft": serialize_draft_row(saved), "lint": lint_res})
        except Exception as e:
            traceback.print_exc()
            emit_sse("error", {"error": str(e)})

    def _handle_stream_workflow_draft(self, ws: str, body: dict[str, Any]) -> None:
        recording_id_raw = body.get("recordingId")
        recording_id = int(recording_id_raw) if str(recording_id_raw or "").isdigit() else None
        topic_id_raw = body.get("topicId")
        topic_id = int(topic_id_raw) if str(topic_id_raw or "").isdigit() else None
        raw_topic_ids = body.get("topicIds") if isinstance(body.get("topicIds"), list) else []
        topic_ids = [int(x) for x in raw_topic_ids if str(x).isdigit()]
        if not topic_ids and topic_id:
            topic_ids = [topic_id]
        target_draft_id_raw = body.get("targetDraftId")
        target_draft_id = int(target_draft_id_raw) if str(target_draft_id_raw or "").isdigit() else None

        selected_topics: list[dict[str, Any]] = []
        selected_topic: dict[str, Any] | None = None
        if topic_ids:
            placeholders = ",".join("?" for _ in topic_ids)
            with get_conn() as conn:
                trows = conn.execute(
                    f"SELECT * FROM topics WHERE workspace_id = ? AND id IN ({placeholders}) ORDER BY id ASC",
                    [ws, *topic_ids],
                ).fetchall()
                by_id = {int(r["id"]): serialize_topic_row(r) for r in trows}
                selected_topics = [by_id[tid] for tid in topic_ids if tid in by_id]
                if selected_topics:
                    selected_topic = selected_topics[0]
                    topic_id = int(selected_topic["id"])

        gene_ids = body.get("geneIds") or []
        inline_skill_text = (body.get("inlineSkillText") or "").strip()
        if len(selected_topics) > 1:
            codes_str = "+".join((t.get("code") or "选题") for t in selected_topics[:3])
            title = f"{codes_str} 合并稿 · {selected_topics[0]['title']}"[:80]
        else:
            title = (selected_topic["title"] if selected_topic else (body.get("title") or "口播逐字稿")).strip()
        summary = (body.get("summary") or "").strip()
        selected_points = body.get("selectedPoints") if isinstance(body.get("selectedPoints"), list) else []
        raw_transcript = (body.get("transcript") or "").strip()
        user_note = (body.get("userNote") or "").strip()
        revise_prev = (body.get("revisePreviousText") or "").strip()
        revise_inst = (body.get("reviseInstruction") or "").strip()
        length_mode = normalize_length_mode(body.get("lengthMode"))
        length_label = get_length_mode_label(length_mode)
        engine_id = (body.get("engineId") or "").strip()

        base_cfg = get_model_settings()
        engine_cfg, engine_label = resolve_engine_llm_config(engine_id, base_cfg)
        active_base = resolve_active_base_skills(None)
        implanted_genes = get_genes_by_ids(ws, gene_ids)

        sys_p, usr_p, extra_taboos, gene_label = build_workflow_verbatim_prompts(
            active_base_skills=active_base,
            implanted_genes=implanted_genes,
            inline_skill_text=inline_skill_text,
            title=title,
            summary=summary,
            selected_points=selected_points,
            selected_topic=selected_topic,
            selected_topics=selected_topics,
            raw_transcript=raw_transcript,
            length_mode=length_mode,
            user_note=user_note,
            revise_prev=revise_prev,
            revise_inst=revise_inst,
        )

        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        def emit_sse(ev: str, obj: dict[str, Any]) -> None:
            self.wfile.write(f"event: {ev}\ndata: {json.dumps(obj, ensure_ascii=False)}\n\n".encode("utf-8"))
            self.wfile.flush()

        try:
            emit_sse(
                "stage",
                {
                    "stage": "generating",
                    "message": f"正在使用【{engine_label}】按【{gene_label} · {length_label}】生成逐字稿…",
                },
            )
            gen = stream_llm(engine_cfg, system_prompt=sys_p, user_prompt=usr_p, timeout=180)
            chunks: list[str] = []
            model_used = engine_cfg.get("model", "")
            elapsed_ms = 0
            while True:
                try:
                    delta = next(gen)
                    chunks.append(delta)
                    emit_sse("delta", {"text": delta})
                except StopIteration as stop:
                    if stop.value:
                        _, model_used, elapsed_ms = stop.value
                    break

            _, body_clean = parse_generated_draft_output("".join(chunks))
            body_clean = mechanical_punct_cleanup(body_clean)
            lint_res = lint_script(body_clean, extra_taboos=extra_taboos)

            auto_refined = 0
            refine_log = ""
            if lint_res["hardCount"] > 0:
                emit_sse("stage", {"stage": "polishing", "message": f"【{engine_label}】正在做自然口语顺滑润色…"})
                refined_body, rlog = surgical_de_ai_refine(
                    body_text=body_clean,
                    hard_hits=lint_res["hard"],
                    gene_label=gene_label,
                    cfg=engine_cfg,
                )
                new_lint = lint_script(refined_body, extra_taboos=extra_taboos)
                if new_lint["hardCount"] <= lint_res["hardCount"]:
                    body_clean = refined_body
                    lint_res = new_lint
                    auto_refined = 1
                    refine_log = rlog

            date_str = datetime.now().strftime("%Y-%m-%d")
            with get_conn() as conn:
                if target_draft_id and revise_inst:
                    ex_dr = conn.execute(
                        "SELECT * FROM drafts WHERE id = ? AND workspace_id = ?",
                        (target_draft_id, ws),
                    ).fetchone()
                    if ex_dr:
                        conn.execute(
                            """
                            UPDATE drafts
                            SET body_text = ?, char_count = ?, est_seconds = ?,
                                lint_hard_json = ?, lint_warn_json = ?, auto_refined = ?,
                                refine_log = ?, revise_instruction = ?, model_used = ?,
                                length_mode = ?, engine_label = ?, elapsed_ms = ?
                            WHERE id = ? AND workspace_id = ?
                            """,
                            (
                                body_clean,
                                lint_res["charCount"],
                                lint_res["estSeconds"],
                                json.dumps(lint_res["hard"], ensure_ascii=False),
                                json.dumps(lint_res["warn"], ensure_ascii=False),
                                auto_refined,
                                refine_log,
                                revise_inst,
                                model_used,
                                length_mode,
                                engine_label,
                                elapsed_ms,
                                target_draft_id,
                                ws,
                            ),
                        )
                        saved = conn.execute("SELECT * FROM drafts WHERE id = ?", (target_draft_id,)).fetchone()
                        emit_sse("done", {"draft": serialize_draft_row(saved)})
                        return

                if recording_id:
                    vrow = conn.execute(
                        "SELECT COALESCE(MAX(version), 0) AS mv FROM drafts WHERE workspace_id = ? AND recording_id = ?",
                        (ws, recording_id),
                    ).fetchone()
                else:
                    vrow = conn.execute(
                        "SELECT COALESCE(MAX(version), 0) AS mv FROM drafts WHERE workspace_id = ? AND title = ?",
                        (ws, title),
                    ).fetchone()
                version = int(vrow["mv"] or 0) + 1
                cur = conn.execute(
                    """
                    INSERT INTO drafts(
                        workspace_id, recording_id, topic_id, date, duty, title, version,
                        gene_label, gene_ids_json, alt_hooks_json, body_text,
                        char_count, est_seconds, lint_hard_json, lint_warn_json,
                        auto_refined, refine_log, broll_pack_md, user_note,
                        revise_instruction, model_used, length_mode, engine_label, elapsed_ms, created_at
                    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        ws,
                        recording_id,
                        topic_id,
                        date_str,
                        (selected_topic.get("duty") if selected_topic else "逐字稿") or "逐字稿",
                        title,
                        version,
                        gene_label,
                        json.dumps([g["id"] for g in implanted_genes], ensure_ascii=False),
                        body_clean,
                        lint_res["charCount"],
                        lint_res["estSeconds"],
                        json.dumps(lint_res["hard"], ensure_ascii=False),
                        json.dumps(lint_res["warn"], ensure_ascii=False),
                        auto_refined,
                        refine_log,
                        user_note,
                        revise_inst,
                        model_used,
                        length_mode,
                        engine_label,
                        elapsed_ms,
                        now_str(),
                    ),
                )
                saved = conn.execute("SELECT * FROM drafts WHERE id = ?", (cur.lastrowid,)).fetchone()

            emit_sse("done", {"draft": serialize_draft_row(saved)})
        except Exception as e:
            traceback.print_exc()
            emit_sse("error", {"error": str(e)})


def run_server(host: str = "0.0.0.0", port: int = 18790) -> None:
    seed_all_if_needed()
    httpd = ThreadingHTTPServer((host, port), StudioRequestHandler)
    print(f"\n🚀 Koubo Studio v2（双层 Skill 基因插拔融合写稿中心）已启动！")
    print(f"   打开即用: http://127.0.0.1:{port}")
    print(f"   公司共享: http://{host}:{port}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已关闭。")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Koubo Studio v2 Server")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=18790)
    args = parser.parse_args()
    run_server(host=args.host, port=args.port)
