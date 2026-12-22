#!/usr/bin/env python3
"""
双通道录音语音转写 + 多人说话人识别 + 当日事件复盘 + 候选选题识别引擎（asr_engine.py）
- 与口吻基因彻底解耦：Step 1 专注把每天的录音转写出来、分清谁说的、总结今天干了哪几件事、识别出高价值候选选题卡；
- 等到 Step 2 生成时，用户再自由选择这次要植入哪张（或哪几张）口吻/电影感 Skill 基因。
"""

from __future__ import annotations

import json
import mimetypes
import os
import re
import shutil
import ssl
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any

from .db import get_conn, get_model_settings, now_str, sanitize_workspace_id
from .llm_client import call_llm, extract_json_block, normalize_base_url

KOUBO_VENV_PYTHON = Path(
    os.environ.get("KOUBO_WHISPER_PYTHON")
    or (Path.home() / ".gemini/antigravity/scratch/koubo-studio/.venv312/bin/python")
)
DEFAULT_MLX_MODEL = "mlx-community/whisper-large-v3-turbo"


def format_mmss(seconds: float) -> str:
    total = max(0, int(round(seconds)))
    m, s = divmod(total, 60)
    h, m = divmod(m, 60)
    return f"{h:02d}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def format_dated_recording_title(title: str, date_str: str = "") -> str:
    """统一前置 `YYYYMMDD - ` 日期前缀（如 `20261222 - 方舟IP直播操盘与音乐厂牌规划`），并自动去重已有日期头。"""
    from datetime import datetime

    core = re.sub(r"^\s*(?:20\d{2}[-/.]?\d{2}[-/.]?\d{2})\s*[-_—·｜|]?\s*", "", (title or "").strip()).strip()
    compact_date = re.sub(r"\D+", "", (date_str or "").strip())[:8]
    if len(compact_date) != 8:
        compact_date = datetime.now().strftime("%Y%m%d")
    core = core or "录音归档"
    return f"{compact_date} - {core}"[:96]


def parse_srt_to_timestamped_text(srt_text: str) -> str:
    blocks = re.split(r"\n\s*\n", srt_text.strip())
    lines_out: list[str] = []
    for blk in blocks:
        b_lines = [x.strip() for x in blk.splitlines() if x.strip()]
        if len(b_lines) < 2:
            continue
        ts_line = b_lines[1] if "-->" in b_lines[1] else (b_lines[0] if "-->" in b_lines[0] else "")
        if not ts_line:
            continue
        m = re.match(r"(\d{2}):(\d{2}):(\d{2})", ts_line)
        ts_tag = ""
        if m:
            hh, mm, ss = int(m.group(1)), int(m.group(2)), int(m.group(3))
            ts_tag = f"[{hh:02d}:{mm:02d}:{ss:02d}] " if hh else f"[{mm:02d}:{ss:02d}] "
        content_idx = 2 if "-->" in b_lines[1] else 1
        body = " ".join(b_lines[content_idx:]).strip()
        if body:
            lines_out.append(f"{ts_tag}{body}")
    return "\n".join(lines_out) if lines_out else srt_text.strip()


def resolve_ffmpeg_binary() -> str | None:
    """自动搜寻本机或虚拟环境内的 ffmpeg（含 .venv312/bin/ffmpeg、Homebrew 及 imageio_ffmpeg）。"""
    found = shutil.which("ffmpeg")
    if found:
        return found
    candidates = [
        KOUBO_VENV_PYTHON.parent / "ffmpeg",
        Path(sys.executable).parent / "ffmpeg",
        Path("/opt/homebrew/bin/ffmpeg"),
        Path("/usr/local/bin/ffmpeg"),
        Path.home() / ".local/bin/ffmpeg",
    ]
    for c in candidates:
        if c.exists() and os.access(str(c), os.X_OK):
            return str(c)
    py_bin = str(KOUBO_VENV_PYTHON) if KOUBO_VENV_PYTHON.exists() else sys.executable
    try:
        pr = subprocess.run(
            [py_bin, "-c", "import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())"],
            capture_output=True,
            text=True,
            timeout=8,
        )
        exe = (pr.stdout or "").strip()
        if pr.returncode == 0 and exe and Path(exe).exists():
            return exe
    except Exception:
        pass
    return None


def convert_audio_to_16k_wav(audio_path: Path, wav_path: Path, ffmpeg_bin: str | None = None) -> None:
    """将 m4a / mp3 / mp4 / wav 等任意音视频转为 16kHz 单声道 16-bit PCM WAV（优先 ffmpeg，macOS 原生 afconvert 兜底）。"""
    ff = ffmpeg_bin or resolve_ffmpeg_binary()
    errors: list[str] = []
    if ff:
        conv = subprocess.run(
            [ff, "-y", "-i", str(audio_path), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(wav_path)],
            capture_output=True,
            text=True,
            timeout=360,
        )
        if conv.returncode == 0 and wav_path.exists() and wav_path.stat().st_size > 200:
            return
        errors.append(f"ffmpeg 转换失败：{(conv.stderr or '')[-200:]}")

    afconvert = shutil.which("afconvert") or ("/usr/bin/afconvert" if Path("/usr/bin/afconvert").exists() else None)
    if afconvert:
        conv2 = subprocess.run(
            [afconvert, "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", str(audio_path), str(wav_path)],
            capture_output=True,
            text=True,
            timeout=360,
        )
        if conv2.returncode == 0 and wav_path.exists() and wav_path.stat().st_size > 200:
            return
        errors.append(f"afconvert 转换失败：{(conv2.stderr or conv2.stdout or '')[-200:]}")

    raise RuntimeError("；".join(errors) if errors else "本机未检测到 ffmpeg 或 afconvert，无法解码该音频文件。")


def probe_audio_duration(audio_path: Path) -> str:
    ffprobe = shutil.which("ffprobe")
    if ffprobe:
        try:
            proc = subprocess.run(
                [
                    ffprobe,
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration",
                    "-of",
                    "default=noprint_wrappers=1:nokey=1",
                    str(audio_path),
                ],
                capture_output=True,
                text=True,
                timeout=15,
            )
            return format_mmss(float((proc.stdout or "").strip()))
        except Exception:
            pass
    afinfo = shutil.which("afinfo") or ("/usr/bin/afinfo" if Path("/usr/bin/afinfo").exists() else None)
    if afinfo:
        try:
            proc = subprocess.run([afinfo, str(audio_path)], capture_output=True, text=True, timeout=10)
            m = re.search(r"estimated duration:\s*([0-9.]+)\s*sec", proc.stdout or "")
            if m:
                return format_mmss(float(m.group(1)))
        except Exception:
            pass
    return ""


def transcribe_via_local_mlx(audio_path: Path) -> tuple[str, str]:
    ffmpeg_bin = resolve_ffmpeg_binary()
    py_bin = str(KOUBO_VENV_PYTHON) if KOUBO_VENV_PYTHON.exists() else sys.executable

    with tempfile.TemporaryDirectory(prefix="koubo_asr_") as tmp_dir:
        wav_path = Path(tmp_dir) / "input_16k.wav"
        out_json = Path(tmp_dir) / "segments.json"
        convert_audio_to_16k_wav(audio_path, wav_path, ffmpeg_bin=ffmpeg_bin)

        # 直接用标准库 wave + numpy 读取 16kHz 16-bit PCM WAV 喂给 mlx_whisper，彻底免疫 PATH 缺 ffmpeg 报错，并用 OpenCC 转简体中文
        runner_code = (
            "import json, sys, wave, numpy as np, mlx_whisper\n"
            "with wave.open(sys.argv[1], 'rb') as wf:\n"
            "    n_frames = wf.getnframes()\n"
            "    rate = wf.getframerate()\n"
            "    raw = wf.readframes(n_frames)\n"
            "audio_np = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0\n"
            "dur_sec = float(n_frames) / float(rate or 16000)\n"
            "res = mlx_whisper.transcribe(audio_np, path_or_hf_repo=sys.argv[2], language='zh')\n"
            "try:\n"
            "    from opencc import OpenCC\n"
            "    cc = OpenCC('t2s')\n"
            "    res['text'] = cc.convert(res.get('text') or '')\n"
            "    for seg in (res.get('segments') or []):\n"
            "        seg['text'] = cc.convert(seg.get('text') or '')\n"
            "except Exception:\n"
            "    pass\n"
            "res['_wav_duration_sec'] = dur_sec\n"
            "open(sys.argv[3], 'w', encoding='utf-8').write(json.dumps(res, ensure_ascii=False))\n"
        )
        sub_env = dict(os.environ)
        extra_dirs = [str(Path(py_bin).parent)]
        if ffmpeg_bin:
            extra_dirs.append(str(Path(ffmpeg_bin).parent))
        sub_env["PATH"] = ":".join(extra_dirs + [sub_env.get("PATH", "")])

        proc = subprocess.run(
            [py_bin, "-c", runner_code, str(wav_path), DEFAULT_MLX_MODEL, str(out_json)],
            capture_output=True,
            text=True,
            env=sub_env,
            timeout=1800,
        )
        if proc.returncode != 0 or not out_json.exists():
            err_tail = (proc.stderr or proc.stdout or "").strip()[-300:]
            raise RuntimeError(f"本地 mlx-whisper 转写未就绪（{err_tail}）")

        data = json.loads(out_json.read_text(encoding="utf-8"))
        segments = data.get("segments") or []
        lines: list[str] = []
        last_end = float(data.get("_wav_duration_sec") or 0.0)
        for seg in segments:
            txt = (seg.get("text") or "").strip()
            if not txt:
                continue
            st = float(seg.get("start") or 0.0)
            last_end = max(last_end, float(seg.get("end") or st))
            lines.append(f"[{format_mmss(st)}] {txt}")
        full_txt = "\n".join(lines).strip() or (data.get("text") or "").strip()
        dur = format_mmss(last_end) if last_end > 0 else probe_audio_duration(audio_path)
        return full_txt, dur


def transcribe_via_cloud_api(audio_path: Path, cfg: dict[str, Any]) -> tuple[str, str]:
    base = normalize_base_url(cfg.get("asrBaseUrl") or cfg.get("baseUrl") or "")
    api_key = (cfg.get("asrApiKey") or cfg.get("apiKey") or "").strip()
    model = (cfg.get("asrModel") or "whisper-1").strip()

    if not base or not api_key:
        raise ValueError("云端语音转写未配置 Base URL 或 API Key，请在右上角设置或直接粘贴文字稿。")

    if base.endswith("/audio/transcriptions"):
        url = base
    elif base.endswith("/v1") or re.search(r"/v\d+$", base):
        url = f"{base}/audio/transcriptions"
    else:
        url = f"{base}/v1/audio/transcriptions"

    boundary = f"----KouboASRBoundary{uuid.uuid4().hex}"
    mime_type = mimetypes.guess_type(audio_path.name)[0] or "application/octet-stream"
    file_bytes = audio_path.read_bytes()

    def build_multipart(resp_fmt: str) -> bytes:
        chunks: list[bytes] = []
        for k, v in (("model", model), ("language", "zh"), ("response_format", resp_fmt)):
            chunks.append(f"--{boundary}\r\n".encode())
            chunks.append(f'Content-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode("utf-8"))
        chunks.append(f"--{boundary}\r\n".encode())
        chunks.append(
            f'Content-Disposition: form-data; name="file"; filename="{audio_path.name}"\r\n'
            f"Content-Type: {mime_type}\r\n\r\n".encode("utf-8")
        )
        chunks.append(file_bytes)
        chunks.append(f"\r\n--{boundary}--\r\n".encode())
        return b"".join(chunks)

    ctx = ssl.create_default_context()
    raw_resp = ""
    for fmt in ("verbose_json", "json"):
        req = urllib.request.Request(
            url,
            data=build_multipart(fmt),
            headers={
                "Content-Type": f"multipart/form-data; boundary={boundary}",
                "Authorization": f"Bearer {api_key}",
                "User-Agent": "KouboStudioEnterprise/2.0",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=600, context=ctx) as resp:
                raw_resp = resp.read().decode("utf-8", errors="replace")
            break
        except urllib.error.HTTPError as e:
            err_txt = ""
            try:
                err_txt = e.read().decode("utf-8", errors="replace")[:300]
            except Exception:
                pass
            if fmt == "verbose_json" and e.code in (400, 422):
                continue
            raise RuntimeError(f"云端语音转写 HTTP {e.code}：{err_txt}") from e

    data = json.loads(raw_resp)
    segments = data.get("segments") or []
    if segments:
        lines = []
        last_end = 0.0
        for seg in segments:
            txt = (seg.get("text") or "").strip()
            if not txt:
                continue
            st = float(seg.get("start") or 0.0)
            last_end = max(last_end, float(seg.get("end") or st))
            lines.append(f"[{format_mmss(st)}] {txt}")
        return "\n".join(lines), (format_mmss(last_end) if last_end > 0 else probe_audio_duration(audio_path))

    text = (data.get("text") or "").strip()
    dur_val = data.get("duration")
    dur = format_mmss(float(dur_val)) if dur_val else probe_audio_duration(audio_path)
    return text, dur


def transcribe_audio_smart(audio_path: Path, cfg: dict[str, Any] | None = None) -> tuple[str, str, str]:
    cfg = cfg or get_model_settings()
    ext = audio_path.suffix.lower()
    if ext in (".txt", ".md"):
        return audio_path.read_text(encoding="utf-8", errors="replace").strip(), "", "text_file"
    if ext == ".srt":
        return parse_srt_to_timestamped_text(audio_path.read_text(encoding="utf-8", errors="replace")), "", "srt_subtitle"

    mode = (cfg.get("asrMode") or "auto").strip()
    errors: list[str] = []

    if mode in ("auto", "local_whisper"):
        try:
            txt, dur = transcribe_via_local_mlx(audio_path)
            if txt.strip():
                return txt, dur, "local_mlx_whisper"
        except Exception as e:
            errors.append(f"本地 GPU Whisper：{e}")
            if mode == "local_whisper":
                raise RuntimeError(f"本地 GPU 转写失败：{e}（请在 Mac 原生终端运行 ./start.sh 或切换云端语音 API）") from e

    if mode in ("auto", "cloud_api"):
        try:
            txt, dur = transcribe_via_cloud_api(audio_path, cfg)
            if txt.strip():
                return txt, dur, "cloud_whisper_api"
        except Exception as e:
            errors.append(f"云端语音 API：{e}")

    raise RuntimeError("音频转写未完成 → " + " ｜ ".join(errors))


def _slice_transcript(raw_text: str, max_chars: int = 22000) -> str:
    t = raw_text.strip()
    if len(t) <= max_chars:
        return t
    part = max_chars // 3
    mid = max(0, (len(t) - part) // 2)
    return t[:part] + "\n\n……【中段采样】……\n\n" + t[mid : mid + part] + "\n\n……【后段采样】……\n\n" + t[-part:]


def analyze_recording_and_mine_topics(
    raw_transcript: str,
    title: str,
    date_str: str,
    source_type: str = "recording",
    speaker_hint: str = "",
    cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    cfg = cfg or get_model_settings()
    sampled = _slice_transcript(raw_transcript, max_chars=22000)
    short_enough = len(raw_transcript) <= 5500

    system_prompt = f"""你是 AI 写稿中心的【每日录音复盘总结官 & 爆款选题识别雷达】。
请对用户丢进来的当日原始录音逐字稿或文字素材，一次性完成三件事并严格输出为单个 JSON 对象：

1. **多人说话人区分与主讲人识别（`speakers` & `attributed_transcript`）**：
   - 自动识别录音里有几个说话人角色（结合用户线索：{speaker_hint or '根据拍板权、核心观点输出自动区分主讲人与对话方'}）；
   - {"在 `attributed_transcript` 中给每段话标上清晰的【主讲人】/【对话方】前缀（保留原时间戳与真话细节）。" if short_enough else "因为录音较长，在 `attributed_transcript` 中按时间顺序列出 6-12 段带【主讲人】/【对话方】标签的关键交锋与金句原话切片。"}

2. **当日录音大白话总结（`summary` & `event_bullets` & `key_facts`）**：
   - `summary`：80–150 字大白话概括这场录音聊了什么、定了什么结论（严禁公文套话）；
   - `event_bullets`：3–5 条大白话事件清单（格式：“事件小标题：具体干了啥/什么真数字”），让人一眼回想起今天干了什么；
   - `key_facts`：本场出现的全部真实数字、成本、价格与硬结论汇总。

3. **自动识别候选口播选题卡（`topics` 数组，识别 4–8 个高价值选题）**：
   - `duty` 精准归入 `"流量"`（破圈内幕/反常识）、`"人设"`（一线真实踩坑/管理/日常现场）或 `"变现"`（算透产品/业务回本真账）；
   - `hook_3s`：12–25 字短狠 3 秒开头（直接下判断/甩反差数字，严禁超过 30 字的说明书长句，严禁“前两天跟朋友吃饭”）；
   - `who_resonates`（谁会对号入座）+ `takeaway`（核心讲哪件真事、看完拿走哪一招），填不出来就淘汰；
   - `quotes`：摘录 1–2 句主讲人最鲜活的原话；`desensitize_note`：提示写稿需隐去的内部人名或敏感词。

严格按以下 JSON 返回：
{{
  "speakers": [
    {{"label": "主讲人", "role": "核心观点与拍板", "ratio": "75%"}},
    {{"label": "对话方", "role": "提问与反馈", "ratio": "25%"}}
  ],
  "attributed_transcript": "带【主讲人】标签的精校文本或关键原话切片...",
  "summary": "大白话总结...",
  "event_bullets": ["事件1：...", "事件2：..."],
  "key_facts": "关键真数字汇总...",
  "topics": [
    {{
      "duty": "变现",
      "priority": "S",
      "formula": "账单拆穿 / 踩坑复盘 等4-6字标签",
      "title": "一眼看懂核心判断的选题标题（18-36字）",
      "hook_3s": "12-25字短狠3秒开头！",
      "who_resonates": "具体什么处境的哪类人会秒停下来",
      "takeaway": "具体讲哪件真事、算哪笔账、观众拿走哪一招",
      "source_anchor": "[MM:SS–MM:SS] 或段落位置",
      "quotes": ["录音原话引用"],
      "format_rec": "45秒直拍 或 75秒配实证画面",
      "desensitize_note": "脱敏提醒"
    }}
  ]
}}"""

    user_prompt = f"""【日期】{date_str} ｜ 【标题】{title} ｜ 【类型】{source_type}
【说话人补充提示】{speaker_hint or '自动识别'}

【录音转写 / 素材全文】
{sampled}"""

    raw_resp, model_used, elapsed_ms = call_llm(
        cfg, system_prompt=system_prompt, user_prompt=user_prompt, temperature=0.42, timeout=180
    )
    parsed = extract_json_block(raw_resp)
    if not isinstance(parsed, dict):
        raise RuntimeError("识别结果不是合法 JSON 对象")
    parsed["_modelUsed"] = model_used
    parsed["_elapsedMs"] = elapsed_ms
    return parsed


def rebuild_daily_digest(workspace_id: str, date_str: str) -> dict[str, Any]:
    ws = sanitize_workspace_id(workspace_id)
    with get_conn() as conn:
        recs = conn.execute(
            "SELECT * FROM recordings WHERE workspace_id = ? AND date = ? ORDER BY id ASC",
            (ws, date_str),
        ).fetchall()
        if not recs:
            conn.execute("DELETE FROM daily_digests WHERE workspace_id = ? AND date = ?", (ws, date_str))
            return {"date": date_str, "day_summary": "", "events": []}

        events: list[dict[str, Any]] = []
        summaries: list[str] = []
        total_chars = 0
        for idx, r in enumerate(recs, start=1):
            total_chars += int(r["char_count"] or 0)
            dur = f"（{r['duration_label']}）" if r["duration_label"] else ""
            badge = f"🎙️ 录音 {idx}{dur}" if r["source_type"] == "recording" else f"📝 语料 {idx}{dur}"
            try:
                bullets = json.loads(r["events_json"] or "[]")
            except Exception:
                bullets = []
            try:
                speakers = json.loads(r["speakers_json"] or "[]")
            except Exception:
                speakers = []

            events.append(
                {
                    "recordingId": r["id"],
                    "badge": badge,
                    "title": r["title"],
                    "summary": r["summary"],
                    "bullets": bullets or ([r["summary"]] if r["summary"] else []),
                    "speakers": speakers,
                    "charCount": r["char_count"],
                    "asrEngine": r["asr_engine_used"],
                }
            )
            if r["summary"]:
                summaries.append(f"【{r['title']}】{r['summary']}")

        day_summary = recs[0]["summary"] if len(recs) == 1 else f"今日共 {len(recs)} 份录音语料（{total_chars:,} 字）：" + " ｜ ".join(summaries)
        conn.execute(
            """
            INSERT INTO daily_digests(workspace_id, date, day_summary, events_json, updated_at)
            VALUES(?, ?, ?, ?, ?)
            ON CONFLICT(workspace_id, date) DO UPDATE SET
                day_summary = excluded.day_summary,
                events_json = excluded.events_json,
                updated_at = excluded.updated_at
            """,
            (ws, date_str, day_summary[:1800], json.dumps(events, ensure_ascii=False), now_str()),
        )
    return {"date": date_str, "day_summary": day_summary[:1800], "events": events}


def ingest_recording_pipeline(
    workspace_id: str,
    date_str: str,
    title: str,
    raw_transcript: str,
    source_type: str = "recording",
    audio_rel_path: str = "",
    duration_label: str = "",
    speaker_hint: str = "",
    asr_engine_used: str = "text_paste",
    cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    ws = sanitize_workspace_id(workspace_id)
    cleaned_raw = (raw_transcript or "").strip()
    if len(cleaned_raw) < 20:
        raise ValueError("录音或文字内容过短（不足 20 字）")

    analysis = analyze_recording_and_mine_topics(
        raw_transcript=cleaned_raw,
        title=title,
        date_str=date_str,
        source_type=source_type,
        speaker_hint=speaker_hint,
        cfg=cfg,
    )

    speakers = analysis.get("speakers") if isinstance(analysis.get("speakers"), list) else []
    attributed = (analysis.get("attributed_transcript") or "").strip()
    summary = (analysis.get("summary") or "").strip()
    bullets = analysis.get("event_bullets") if isinstance(analysis.get("event_bullets"), list) else []
    key_facts = (analysis.get("key_facts") or "").strip()
    mined_topics = analysis.get("topics") if isinstance(analysis.get("topics"), list) else []
    char_count = len(re.sub(r"\s+", "", cleaned_raw))

    inserted_topics: list[dict[str, Any]] = []
    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO recordings(
                workspace_id, date, title, source_type, audio_rel_path, duration_label,
                speaker_hint, raw_transcript, attributed_transcript, speakers_json,
                summary, events_json, key_facts, char_count, asr_engine_used, created_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                ws,
                date_str,
                title,
                source_type,
                audio_rel_path,
                duration_label,
                speaker_hint,
                cleaned_raw,
                attributed,
                json.dumps(speakers, ensure_ascii=False),
                summary,
                json.dumps(bullets, ensure_ascii=False),
                key_facts,
                char_count,
                asr_engine_used,
                now_str(),
            ),
        )
        recording_id = int(cur.lastrowid)
        cnt_row = conn.execute("SELECT COUNT(*) AS c FROM topics WHERE workspace_id = ?", (ws,)).fetchone()
        next_seq = int(cnt_row["c"] if cnt_row else 0) + 1

        for item in mined_topics:
            if not isinstance(item, dict) or not (item.get("title") or "").strip():
                continue
            duty_raw = (item.get("duty") or "流量").strip()
            duty = "变现" if "变现" in duty_raw else ("人设" if "人设" in duty_raw else "流量")
            code = f"#{next_seq:03d}"
            next_seq += 1
            quotes = item.get("quotes") if isinstance(item.get("quotes"), list) else []
            quotes_norm = [
                q if isinstance(q, dict) else {"file": title, "range": item.get("source_anchor", ""), "text": str(q)}
                for q in quotes
                if q
            ]
            t_cur = conn.execute(
                """
                INSERT INTO topics(
                    workspace_id, recording_id, date, code, duty, priority, formula,
                    title, hook_3s, who_resonates, takeaway, identity_anchor,
                    quotes_json, source_anchor, format_rec, desensitize_note, status, created_at
                ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, 'candidate', ?)
                """,
                (
                    ws,
                    recording_id,
                    date_str,
                    code,
                    duty,
                    (item.get("priority") or "A").strip()[:4],
                    (item.get("formula") or "🎙️ 录音识别").strip(),
                    (item.get("title") or "").strip(),
                    (item.get("hook_3s") or "").strip(),
                    (item.get("who_resonates") or "").strip(),
                    (item.get("takeaway") or "").strip(),
                    json.dumps(quotes_norm, ensure_ascii=False),
                    (item.get("source_anchor") or "").strip(),
                    (item.get("format_rec") or "45-60秒口播").strip(),
                    (item.get("desensitize_note") or "").strip(),
                    now_str(),
                ),
            )
            inserted_topics.append({"id": int(t_cur.lastrowid), "code": code, "duty": duty, "title": item["title"]})

    digest = rebuild_daily_digest(ws, date_str)
    return {
        "recordingId": recording_id,
        "date": date_str,
        "title": title,
        "charCount": char_count,
        "topicsCreated": len(inserted_topics),
        "digest": digest,
    }


def summarize_and_extract_keypoints(
    workspace_id: str,
    raw_transcript: str,
    title: str = "",
    orig_filename: str = "",
    date_str: str = "",
    recording_id: int | None = None,
    keep_manual_title: bool = False,
    audio_rel_path: str = "",
    duration_label: str = "",
    asr_engine_used: str = "text_paste",
    cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    录音工作台核心步骤：对转写出的客观文字做「自动重命名标题 + 大白话总结 + 核心要点提炼」（与后续选谁的语气 Skill 解耦）。
    """
    from datetime import datetime

    ws = sanitize_workspace_id(workspace_id)
    cleaned_raw = (raw_transcript or "").strip()
    if len(cleaned_raw) < 15:
        raise ValueError("文字内容过短（请先上传录音转文字，或输入至少 15 字的素材）")

    cfg = cfg or get_model_settings()
    sampled = _slice_transcript(cleaned_raw, max_chars=22000)
    final_date = (date_str or datetime.now().strftime("%Y-%m-%d")).strip()
    clean_orig = (orig_filename or title or "").strip()

    system_prompt = """你是录音工作台的【自动重命名标题 + 客观内容总结 + 要点提炼引擎】。
请阅读录音转化出的原始文字稿，客观准确地完成以下三件事（注意：这一步只做客观事实归纳，不套用任何夸张口播人设），并严格输出单个 JSON 对象：

1. `title`（自动重命名标题，10–22 字）：
   - 根据录音实际聊的核心事件、业务动作或关键结论，自动重命名为一个一眼能从左侧日期列表中认出来的具体标题（例如：“女装AI换装实测与订阅账单合并”、“春季新品定价与直播排期复盘”）；
   - 严禁保留“新录音”“语音备忘录”“录音素材”“会议记录”等无意义原始文件名！
2. `summary`（录音客观总结，80–160 字）：
   - 用干净直白的大白话总结这段录音整体聊了什么、核心背景和拍板结论是什么（保留关键真数字，严禁公文套话）。
3. `keypoints`（提炼核心要点，3–6 条数组）：
   - 每条包含 `title`（一句话核心要点结论，14–32 字）和 `detail`（对应的录音具体事实、真实数字、案例或原话细节，35–100 字，供后续不同语气 Skill 写稿时共用）。

严格按以下 JSON 结构返回：
{
  "title": "自动重命名的具体事件标题",
  "summary": "客观大白话总结...",
  "keypoints": [
    {
      "title": "要点1一句话结论",
      "detail": "录音里的具体数字、真实经过或原话细节"
    }
  ]
}"""

    user_prompt = f"""【原始文件名】{clean_orig or '未命名录音'}

【录音转写文字全文】
{sampled}"""

    raw_resp, model_used, elapsed_ms = call_llm(
        cfg, system_prompt=system_prompt, user_prompt=user_prompt, temperature=0.32, timeout=150
    )
    parsed = extract_json_block(raw_resp)
    if not isinstance(parsed, dict):
        raise RuntimeError("未能解析总结与要点结果，请重试")

    auto_title = (parsed.get("title") or title or clean_orig or "录音归档").strip()[:80]
    raw_chosen = title.strip()[:80] if (keep_manual_title and title.strip()) else auto_title
    final_title = format_dated_recording_title(raw_chosen, final_date)
    summary = (parsed.get("summary") or "").strip()
    raw_kps = parsed.get("keypoints") if isinstance(parsed.get("keypoints"), list) else []
    keypoints: list[dict[str, str]] = []
    for idx, item in enumerate(raw_kps, start=1):
        if isinstance(item, dict) and (item.get("title") or "").strip():
            keypoints.append(
                {
                    "id": f"kp_{idx}",
                    "title": (item.get("title") or "").strip(),
                    "detail": (item.get("detail") or "").strip(),
                }
            )
        elif isinstance(item, str) and item.strip():
            keypoints.append({"id": f"kp_{idx}", "title": item.strip(), "detail": ""})

    if not keypoints and summary:
        keypoints.append({"id": "kp_1", "title": summary[:42], "detail": summary})

    char_count = len(re.sub(r"\s+", "", cleaned_raw))
    with get_conn() as conn:
        if recording_id:
            ex = conn.execute(
                "SELECT * FROM recordings WHERE id = ? AND workspace_id = ?",
                (int(recording_id), ws),
            ).fetchone()
        else:
            ex = None

        if ex:
            conn.execute(
                """
                UPDATE recordings
                SET date = ?, title = ?, raw_transcript = ?, summary = ?,
                    events_json = ?, char_count = ?
                WHERE id = ? AND workspace_id = ?
                """,
                (
                    final_date,
                    final_title,
                    cleaned_raw,
                    summary,
                    json.dumps(keypoints, ensure_ascii=False),
                    char_count,
                    int(recording_id),
                    ws,
                ),
            )
            rid = int(recording_id)
            saved_orig = ex["orig_filename"] or clean_orig
        else:
            cur = conn.execute(
                """
                INSERT INTO recordings(
                    workspace_id, date, title, orig_filename, source_type, audio_rel_path, duration_label,
                    speaker_hint, raw_transcript, attributed_transcript, speakers_json,
                    summary, events_json, key_facts, char_count, asr_engine_used, created_at
                ) VALUES(?, ?, ?, ?, 'workflow', ?, ?, '', ?, '', '[]', ?, ?, '', ?, ?, ?)
                """,
                (
                    ws,
                    final_date,
                    final_title,
                    clean_orig,
                    audio_rel_path,
                    duration_label,
                    cleaned_raw,
                    summary,
                    json.dumps(keypoints, ensure_ascii=False),
                    char_count,
                    asr_engine_used,
                    now_str(),
                ),
            )
            rid = int(cur.lastrowid)
            saved_orig = clean_orig

    return {
        "recordingId": rid,
        "date": final_date,
        "title": final_title,
        "origFilename": saved_orig,
        "summary": summary,
        "keypoints": keypoints,
        "charCount": char_count,
        "modelUsed": model_used,
        "elapsedMs": elapsed_ms,
    }


def auto_rename_recording_title(raw_transcript: str, summary: str = "", cfg: dict[str, Any] | None = None) -> str:
    """一键根据录音文字或总结重新生成 10–22 字清晰事件标题。"""
    cfg = cfg or get_model_settings()
    basis = (summary.strip() + "\n\n" + _slice_transcript(raw_transcript or "", max_chars=5000)).strip()
    if len(basis) < 10:
        raise ValueError("录音文字为空，无法自动命名")
    sys_p = "你是录音归档命名助手。请根据用户提供的录音摘要与文字，起一个 10–20 字、具体清晰的事件标题（直指聊的核心事项与结论，不要引号、不要书名号、不要“会议记录/新录音”字样）。只输出标题本身。"
    resp, _, _ = call_llm(cfg, system_prompt=sys_p, user_prompt=basis, temperature=0.35, timeout=45)
    clean = re.sub(r"[\r\n\"'“”《》【】#]+", "", (resp or "").strip()).strip()
    return clean[:60] or "未命名录音"


def mine_self_media_topics_for_recording(
    workspace_id: str,
    recording_id: int,
    focus_keypoints: list[Any] | None = None,
    replace_existing: bool = True,
    cfg: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """
    从「会议总结与会议要点 + 录音原文」进一步转化为「可拍自媒体口播稿的选题池（标题 · 3秒钩子 · 金句 · 展开切口）」。
    """
    ws = sanitize_workspace_id(workspace_id)
    cfg = cfg or get_model_settings()

    with get_conn() as conn:
        rec = conn.execute(
            "SELECT * FROM recordings WHERE id = ? AND workspace_id = ?",
            (int(recording_id), ws),
        ).fetchone()
    if not rec:
        raise ValueError("未找到该条录音")

    raw_tr = (rec["raw_transcript"] or "").strip()
    summary = (rec["summary"] or "").strip()
    date_str = rec["date"]
    try:
        all_kps = json.loads(rec["events_json"] or "[]")
    except Exception:
        all_kps = []

    use_kps = focus_keypoints if (focus_keypoints and len(focus_keypoints) > 0) else all_kps
    kp_lines: list[str] = []
    for idx, k in enumerate(use_kps, start=1):
        if isinstance(k, dict) and (k.get("title") or "").strip():
            kp_lines.append(f"{idx}. {k['title'].strip()}" + (f" —— {(k.get('detail') or '').strip()}" if k.get("detail") else ""))
        elif isinstance(k, str) and k.strip():
            kp_lines.append(f"{idx}. {k.strip()}")

    sampled_tr = _slice_transcript(raw_tr, max_chars=16000)

    system_prompt = """你是顶尖短视频与自媒体口播选题策划官。
用户已经对一场内部会议或日常录音完成了【会议要点总结】。但会议要点是内部纪要，不能直接照念发自媒体。
你的任务是：把这些内部会议里的真实业务判断、踩坑账本、犀利原话，转化为 **4–6 个可以直接拍成自媒体爆款口播的选题（包含：标题、3秒开头钩子、核心金句、口播展开切口）**！

严格遵守以下策划铁律：
1. **自动对外脱敏（内部纪要 → 公域话题）**：隐去内部具体同事人名、未公开私人代号（转化为“合作操盘手 / 交了十五万定金的项目 / 三个工程师没配编导的技术团队 / 单月两亿流水的头部机构”等陌生观众秒懂的行业真实身份），完整保留真实数字、利益账本和业务冲突！
2. **每个口播选题必须给出 5 个精准字段**：
   - `duty`：只能填 `"流量"`（破圈认知/行业内幕）、`"人设"`（一线操盘真事/当场拍板决断）或 `"变现"`（商业模式算账/专业壁垒拆解）之一；
   - `title`：**自媒体口播标题**（14–26 字，锋利直白、有反差感或真账本悬念，让人一眼想点开）；
   - `hook_3s`：**3 秒黄金开头钩子**（12–25 字！主题前置、一拳打停陌生人手指的口播第一句话！严禁超过 30 字的说明书长句，严禁“大家好/今天聊聊/前两天开会”）；
   - `golden_quote`：**核心金句**（14–36 字，从录音真话里提炼淬火的一句最扎心、最接地气的商业大实话金句，严禁AI排比对仗腔）；
   - `angle`：**口播展开主线**（40–85 字，写清这条视频拿录音里哪件真事/哪笔数字怎么讲透，观众听完拿走什么核心判断）。

请严格输出单个 JSON 对象（不要任何额外文字）：
{
  "topics": [
    {
      "duty": "变现",
      "title": "口播选题标题（14-26字）",
      "hook_3s": "12-25字短狠3秒开口第一句！",
      "golden_quote": "提炼自录音的一句扎心商业真话金句",
      "angle": "拿录音里哪件真事和具体数字展开、讲透什么核心结论"
    }
  ]
}"""

    kp_block = "\n".join(kp_lines) or summary
    user_prompt = f"""【会议整体总结】
{summary}

【重点转化的会议要点】
{kp_block}

【原始录音文字参考（提取里面的真数字、真比喻与原话细节）】
{sampled_tr}"""

    raw_resp, _, _ = call_llm(cfg, system_prompt=system_prompt, user_prompt=user_prompt, temperature=0.45, timeout=150)
    parsed = extract_json_block(raw_resp)
    raw_topics = parsed.get("topics") if isinstance(parsed, dict) and isinstance(parsed.get("topics"), list) else []
    if not raw_topics:
        raise RuntimeError("未能提炼出口播选题，请重试")

    out_topics: list[dict[str, Any]] = []
    with get_conn() as conn:
        if replace_existing:
            conn.execute("DELETE FROM topics WHERE workspace_id = ? AND recording_id = ?", (ws, int(recording_id)))
            next_idx = 1
        else:
            cnt = conn.execute(
                "SELECT COUNT(*) AS c FROM topics WHERE workspace_id = ? AND recording_id = ?",
                (ws, int(recording_id)),
            ).fetchone()["c"]
            next_idx = int(cnt or 0) + 1

        for item in raw_topics:
            if not isinstance(item, dict) or not (item.get("title") or "").strip():
                continue
            duty_raw = (item.get("duty") or "流量").strip()
            duty = "变现" if "变现" in duty_raw else ("人设" if "人设" in duty_raw else "流量")
            code = f"选题 {next_idx:02d}"
            next_idx += 1
            g_quote = (item.get("golden_quote") or "").strip()
            quotes_payload = [g_quote] if g_quote else []

            cur = conn.execute(
                """
                INSERT INTO topics(
                    workspace_id, recording_id, date, code, duty, priority, formula,
                    title, hook_3s, who_resonates, takeaway, identity_anchor,
                    quotes_json, source_anchor, format_rec, desensitize_note, status, created_at
                ) VALUES(?, ?, ?, ?, ?, 'S', '', ?, ?, '', ?, '', ?, '', '45-60秒', '', 'candidate', ?)
                """,
                (
                    ws,
                    int(recording_id),
                    date_str,
                    code,
                    duty,
                    (item.get("title") or "").strip()[:90],
                    (item.get("hook_3s") or "").strip()[:90],
                    (item.get("angle") or item.get("takeaway") or "").strip(),
                    json.dumps(quotes_payload, ensure_ascii=False),
                    now_str(),
                ),
            )
            trow = conn.execute("SELECT * FROM topics WHERE id = ?", (cur.lastrowid,)).fetchone()
            td = dict(trow)
            td["golden_quote"] = g_quote
            td["angle"] = td.get("takeaway") or ""
            out_topics.append(td)

    return out_topics
