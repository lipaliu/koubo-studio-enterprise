#!/usr/bin/env python3
"""
双层融合写稿引擎：我们原本的基础写稿 Skill + 可插拔口吻/风格 Skill 基因库（skill_engine.py）
- 支持本地批量上传多个 `.md` / `SKILL.md` / `.txt` / `.json` 文件自动解析为可植入基因卡带；
- 支持贴任意博主逐字稿或输入风格描述（如“电影感三幕独白”“带脾气硬核专家口吻”）一键炼成新基因；
- 支持每次生成前自由选择 1 枚或多枚基因（如「人物口吻基因 + 电影感叙事基因」）植入当前选题，与系统原本的基础写稿 Skill 融合出稿，并自动过 `ai_lint` 二次回炉清零 AI 硬伤。
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from .ai_linter import lint_script
from .db import get_conn, get_model_settings, now_str, sanitize_workspace_id
from .llm_client import call_llm, extract_json_block

GENE_COLORS = {
    "persona": "#D9642A",
    "cinematic": "#4A46C9",
    "scene": "#0E7FA8",
    "uploaded": "#176C6B",
}


def get_all_base_skills() -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM base_skills ORDER BY sort_order ASC, id ASC").fetchall()
        return [dict(r) for r in rows]


def resolve_active_base_skills(enabled_slugs: list[str] | None = None) -> list[dict[str, Any]]:
    all_bs = get_all_base_skills()
    if enabled_slugs is None:
        return [b for b in all_bs if b.get("is_enabled") and b["category"] in ("locked", "default_on")]
    slug_set = set(enabled_slugs)
    return [b for b in all_bs if b.get("is_enabled") and (b["category"] == "locked" or b["slug"] in slug_set)]


def list_available_genes(workspace_id: str) -> list[dict[str, Any]]:
    ws = sanitize_workspace_id(workspace_id)
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM skill_genes
            WHERE workspace_id = ?
            ORDER BY is_preset DESC, id DESC
            """,
            (ws,),
        ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        try:
            d["samples"] = json.loads(d.get("samples_json") or "[]")
        except Exception:
            d["samples"] = []
        d["isMine"] = True
        out.append(d)
    return out


def get_genes_by_ids(workspace_id: str, gene_ids: list[int]) -> list[dict[str, Any]]:
    if not gene_ids:
        return []
    ws = sanitize_workspace_id(workspace_id)
    clean_ids = [int(x) for x in gene_ids if str(x).isdigit() or isinstance(x, int)]
    if not clean_ids:
        return []
    placeholders = ",".join("?" for _ in clean_ids)
    with get_conn() as conn:
        rows = conn.execute(
            f"""
            SELECT * FROM skill_genes
            WHERE id IN ({placeholders})
              AND workspace_id = ?
            """,
            tuple(clean_ids) + (ws,),
        ).fetchall()
    by_id = {int(r["id"]): dict(r) for r in rows}
    ordered = []
    for gid in clean_ids:
        if gid in by_id:
            g = by_id[gid]
            try:
                g["samples"] = json.loads(g.get("samples_json") or "[]")
            except Exception:
                g["samples"] = []
            ordered.append(g)
    return ordered


def infer_gene_category(name: str, body: str) -> str:
    hay = f"{name} {body[:600]}"
    if re.search(r"电影|光影|镜头|三幕|独白|纪录片|蒙太奇|悬念|叙事感|视听", hay):
        return "cinematic"
    if re.search(r"商单|种草|带货|官方号|测评|卖点|挂车", hay):
        return "scene"
    return "persona"


def extract_taboo_keywords(text: str) -> list[str]:
    if not text:
        return []
    quoted = re.findall(r"[「“\"']([^」”\"'\n]{2,8})[」”\"']", text)
    explicit: list[str] = []
    for m in re.finditer(r"(?:禁用词|禁用|忌用)[：:]\s*([^\n。]+)", text):
        for tok in re.split(r"[、，,/|\s]+", m.group(1)):
            if 2 <= len(tok.strip()) <= 8:
                explicit.append(tok.strip())
    return list(dict.fromkeys(explicit + quoted))[:18]


def parse_uploaded_skill_gene(filename: str, raw_content: str) -> dict[str, Any]:
    """
    智能解析用户从本地上传的 Skill 基因文件（兼容 Claude/Antigravity 标准 `SKILL.md`、`.md`、`.txt`、`.json`）。
    """
    text = (raw_content or "").strip()
    if not text:
        raise ValueError(f"文件 {filename} 内容为空")

    stem = Path(filename).stem
    if stem.upper() == "SKILL":
        stem = "本地上传 Skill 基因"

    # Case 1: JSON gene export
    if filename.lower().endswith(".json"):
        try:
            obj = json.loads(text)
            if isinstance(obj, dict) and (obj.get("content_md") or obj.get("rules")):
                cat = obj.get("category") or infer_gene_category(obj.get("name", stem), str(obj))
                return {
                    "name": (obj.get("name") or stem).strip()[:48],
                    "category": cat,
                    "tagline": (obj.get("tagline") or obj.get("description") or "本地 JSON 导入基因").strip()[:120],
                    "tone_keywords": (obj.get("tone_keywords") or "").strip()[:160],
                    "taboo_words": (obj.get("taboo_words") or "").strip()[:200],
                    "content_md": (obj.get("content_md") or obj.get("rules") or "").strip(),
                    "samples": obj.get("samples") if isinstance(obj.get("samples"), list) else [],
                    "source_filename": filename,
                }
        except Exception:
            pass

    # Case 2: Markdown / SKILL.md with optional YAML frontmatter
    front_name = ""
    front_desc = ""
    front_cat = ""
    front_tone = ""
    front_taboo = ""
    body_md = text

    fm = re.match(r"^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$", text)
    if fm:
        yaml_blk, body_md = fm.group(1), fm.group(2).strip()
        m_n = re.search(r"^name:\s*(.+)$", yaml_blk, re.M)
        m_d = re.search(r"^description:\s*(?:>-\s*\n)?([\s\S]+?)(?=\n[a-zA-Z_]+:|\Z)", yaml_blk, re.M)
        m_c = re.search(r"^category:\s*(.+)$", yaml_blk, re.M)
        m_t = re.search(r"^tone_keywords:\s*(.+)$", yaml_blk, re.M)
        m_tb = re.search(r"^taboo_words:\s*(.+)$", yaml_blk, re.M)
        if m_n:
            front_name = m_n.group(1).strip().strip("\"'")
        if m_d:
            front_desc = re.sub(r"\s+", " ", m_d.group(1)).strip().strip("\"'")
        if m_c:
            front_cat = m_c.group(1).strip().strip("\"'")
        if m_t:
            front_tone = m_t.group(1).strip().strip("\"'")
        if m_tb:
            front_taboo = m_tb.group(1).strip().strip("\"'")

    # Try first `# Heading` if front_name absent
    h1 = re.search(r"^#\s+(.+)$", body_md, re.M)
    gene_name = front_name or (h1.group(1).strip() if h1 else stem)
    gene_name = re.sub(r"[#*`]+", "", gene_name).strip()[:48] or stem

    if not front_desc:
        first_lines = [
            ln.strip().lstrip(">*- ")
            for ln in body_md.splitlines()
            if ln.strip() and not ln.strip().startswith("#")
        ]
        front_desc = (first_lines[0] if first_lines else "从本地文件上传的专属语感与风格 Skill 基因")[:120]

    cat = front_cat if front_cat in ("persona", "cinematic", "scene", "uploaded") else infer_gene_category(gene_name, body_md)
    if not front_taboo:
        kws = extract_taboo_keywords(body_md)
        front_taboo = "、".join(kws[:8])

    return {
        "name": gene_name,
        "category": cat,
        "tagline": front_desc,
        "tone_keywords": front_tone,
        "taboo_words": front_taboo,
        "content_md": body_md.strip(),
        "samples": [],
        "source_filename": filename,
    }


def export_gene_as_markdown(gene: dict[str, Any]) -> str:
    """将任意 Skill 基因导出为标准可移植 `.skill.md` 文件（带 YAML Frontmatter，可随时再拖回或用于其他 Agent）。"""
    samples = gene.get("samples") or []
    sample_sec = ""
    if samples:
        chunks = ["\n\n---\n\n## 附带标杆语感样本（Few-shot）"]
        for i, s in enumerate(samples[-3:], start=1):
            chunks.append(f"\n### 样本 {i}：{s.get('title', '')}\n{(s.get('body') or '').strip()}")
        sample_sec = "\n".join(chunks)

    return (
        f"---\n"
        f"name: {gene.get('name', '自定义Skill基因')}\n"
        f"category: {gene.get('category', 'persona')}\n"
        f"description: {gene.get('tagline', '')}\n"
        f"tone_keywords: {gene.get('tone_keywords', '')}\n"
        f"taboo_words: {gene.get('taboo_words', '')}\n"
        f"---\n\n"
        f"{(gene.get('content_md') or '').strip()}"
        f"{sample_sec}\n"
    )


def distill_new_skill_gene(
    samples_or_brief: str,
    desired_name: str = "",
    category_hint: str = "persona",
    cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    炼基因神器：
    - 既可以贴入某位想模仿的博主的 1-3 篇逐字稿，自动克隆其口吻与句法机关；
    - 也可以直接输入一句风格描述（如“王家卫电影独白与冷峻悬念感”“像带脾气的十年老买手吐槽”），一键生成完整可植入 Skill 基因！
    """
    cfg = cfg or get_model_settings()
    cleaned = (samples_or_brief or "").strip()
    if len(cleaned) < 15:
        raise ValueError("请输入至少 15 字以上的风格要求，或贴入 1–3 篇你想模仿的样稿逐字稿。")

    system_prompt = """你是顶尖短视频口播语感解构师与视听风格 Skill 架构师。
用户会给你提供【一段想模仿的博主样稿逐字稿】或者【一段想要的语气/电影感/口吻描述】。
请你把它提炼成一枚高辨识度、可随时插拔植入写稿引擎的「Skill 基因卡带」。

注意：这枚基因将来会与公司底层的「3秒抓人 + 去AI书面黑话底座」叠加运行，所以你的基因规则必须具体到**怎么开口、句式长短呼吸、标志性口头禅/转折词、画面或镜头切入感、怎么收尾**，绝不要写空洞套话！

请严格输出单个 JSON 对象（不要输出额外文字）：
{
  "name": "简短响亮的基因名称（如：睡前邪修唠嗑口吻 / 电影感冷峻独白叙事，6-16字）",
  "category": "只能填 persona（人物口吻/博主模仿）、cinematic（电影感/视听叙事风格）或 scene（业务/带货场景）之一",
  "tagline": "一句话说清这枚基因出来的稿子是什么味儿（20-55字）",
  "tone_keywords": "4-8个核心语气词、口头禅或镜头质感标签（顿号分隔）",
  "taboo_words": "与这种风格犯冲、必须禁掉的腔调或词汇（顿号分隔）",
  "content_md": "结构清晰的 Markdown 基因指令正文（包含：1. 开口姿态与切入镜头；2. 句式呼吸与口头禅机关；3. 叙事推进与画面感要求；4. 收尾方式；约 220-380 字）"
}"""

    user_prompt = f"""【期望基因名称（若为空请自动命名）】{desired_name or '自动命名'}
【期望类型偏向】{category_hint}

【样稿文本或风格描述输入】
{cleaned[:12000]}"""

    raw_resp, model_used, elapsed_ms = call_llm(
        cfg, system_prompt=system_prompt, user_prompt=user_prompt, temperature=0.45
    )
    data = extract_json_block(raw_resp)
    if not isinstance(data, dict):
        raise RuntimeError("未能解析生成的 Skill 基因 JSON")
    if desired_name.strip():
        data["name"] = desired_name.strip()[:48]
    data["_modelUsed"] = model_used
    data["_elapsedMs"] = elapsed_ms
    return data


DUTY_SPECS = {
    "流量": "【冰川蓝 · 流量款】目标字数 180–380 字（约 40–90 秒）。单点破圈、反常识认知或时代切口，全文零生硬广告词！",
    "人设": "【梅子紫 · 人设款】目标字数 120–320 字（约 25–75 秒）。真实一线现场、踩坑真事或真性情观察，立住鲜活活人信任！",
    "变现": "【琥珀金 · 变现款】目标字数 250–500 字（约 50–120 秒）。把痛点、成本效率真账本与解决方案讲透，筛出高意向客户！",
}


def compile_implanted_genes_prompt(genes: list[dict[str, Any]]) -> tuple[str, list[str], str]:
    """
    将本次选定植入的 1 枚或多枚 Skill 基因合成为高优先级口吻/风格指令块。
    返回 (prompt_block, extra_taboo_keywords, gene_label_summary)。
    """
    if not genes:
        return (
            "## 【第二层：本次植入的口吻 / 风格 Skill 基因】\n（本次未额外指定特殊口吻基因，请直接按自然、干脆的一线实战大白话口吻撰写。）",
            [],
            "仅原本基础 Skill",
        )

    gene_names = [g["name"] for g in genes]
    label_summary = " + ".join(gene_names)
    extra_taboos: list[str] = []

    blocks = [
        f"## 【第二层：本次植入的口吻与风格 Skill 基因（共 {len(genes)} 枚：{label_summary} —— 决定本篇的说话口吻、语气灵魂与叙事质感！）】",
        "重要融合原则：下方的【原本基础写稿 Skill】负责兜住“前3秒抓人”和“零AI八股黑话”底线；而**本篇稿子用谁的嘴吻说话、什么情绪温度、什么镜头叙事节奏，100% 听命于下方植入的 Skill 基因**！如果同时植入了「人物口吻基因」+「电影感/叙事风格基因」，请将该人物的说话口癖自然融入该电影感/叙事框架中：",
    ]

    for idx, g in enumerate(genes, start=1):
        cat_label = {
            "persona": "🗣️ 人物口吻/语感基因",
            "cinematic": "🎬 电影感/视听叙事基因",
            "scene": "📦 业务场景基因",
            "uploaded": "📁 本地上传基因",
        }.get(g.get("category", "persona"), "🧬 Skill 基因")

        sub = [f"\n### 植入基因 {idx}（{cat_label}）：{g['name']}"]
        if (g.get("tagline") or "").strip():
            sub.append(f"- **核心气质**：{g['tagline'].strip()}")
        if (g.get("tone_keywords") or "").strip():
            sub.append(f"- **标志性口癖 / 质感锚点**：{g['tone_keywords'].strip()}")
        if (g.get("taboo_words") or "").strip():
            sub.append(f"- **该基因专属禁忌**：{g['taboo_words'].strip()}")
            for tok in re.split(r"[、，,/|\s]+", g["taboo_words"]):
                t = tok.strip().strip("「」“”\"'")
                if 2 <= len(t) <= 8:
                    extra_taboos.append(t)
        sub.append(f"\n{(g.get('content_md') or '').strip()}")

        samples = g.get("samples") or []
        if samples:
            s_lines = ["\n#### 该基因附带标杆语感样本（学习其句长呼吸与说话腔调，不抄无关事实）："]
            for s_idx, smp in enumerate(samples[-2:], start=1):
                s_body = (smp.get("body") or "").strip()[:650]
                if s_body:
                    s_lines.append(f"【样本 {s_idx}】\n{s_body}")
            sub.append("\n".join(s_lines))

        blocks.append("\n".join(sub))

    return "\n".join(blocks), list(dict.fromkeys(extra_taboos))[:20], label_summary


def build_fusion_writing_prompts(
    active_base_skills: list[dict[str, Any]],
    implanted_genes: list[dict[str, Any]],
    topic: dict[str, Any],
    recording_context: str = "",
    user_note: str = "",
    revise_prev: str = "",
    revise_inst: str = "",
) -> tuple[str, str, list[str], str]:
    base_blocks = ["## 【第一层：我们原本内置的基础写稿 Skill（底层算法与去 AI 味铁律）】"]
    for idx, sk in enumerate(active_base_skills, start=1):
        base_blocks.append(f"### 原本基础模块 {idx}：{sk['name']}\n{sk['content_md'].strip()}")

    gene_block, extra_taboos, gene_label = compile_implanted_genes_prompt(implanted_genes)
    duty = (topic.get("duty") or "流量").strip()
    duty_spec = DUTY_SPECS.get(duty, DUTY_SPECS["流量"])

    has_cinematic = any(g.get("category") == "cinematic" for g in implanted_genes)
    cinematic_note = (
        "（注：本次植入了【电影感/视听叙事基因】，允许使用极具画面张力的真实物理细节特写与克制留白营造电影氛围，但依然严禁使用“季风与肌肉/信息洪流灯塔”这类虚假AI塑料比喻，也严禁使用破折号和排比句！）"
        if has_cinematic
        else ""
    )

    system_prompt = f"""你是企业级 AI 写稿中心的【双基因融合撰稿引擎】。
每次写稿时，你必须把【第一层：我们原本内置的基础写稿 Skill】与用户本次选定植入的【第二层：口吻/风格 Skill 基因】深度融合，把当日录音里的真实事件与原话转化为可直接开录的终稿。

{chr(10).join(base_blocks)}

---

{gene_block}

---

## 【本篇篇幅与输出格式契约】
1. 职能篇幅：{duty_spec} {cinematic_note}
2. 零 AI 腔硬红线：正文严禁出现 `——`（破折号）、`；`（分号）、`不是A而是B`、`你以为A其实B`、`不仅…更…`、`既…又…`、`首先/其次`、`底层逻辑/赋能/闭环/抓手/颗粒度`、以及结尾上下联工整对称升华金句！
3. 请严格按以下三段标记输出（口播正文只写嘴里念出来的台词，不要夹杂星号加粗或括号镜头说明）：

[备选开头1]
符合本次植入基因口吻的 12-25 字 3 秒狠开头版本一
[备选开头2]
符合本次植入基因口吻的 12-25 字 3 秒狠开头版本二
[口播正文]
第一段口播台词（第一句直接进钩子，随后严格用本次植入基因的口吻、句长节奏推进录音里的真事与真数字……）

第二段口播台词（按自然说话换气分段，干脆收尾）"""

    quotes_list = []
    raw_q = topic.get("quotes_json") or topic.get("quotes") or "[]"
    if isinstance(raw_q, str):
        try:
            quotes_list = json.loads(raw_q)
        except Exception:
            quotes_list = []
    elif isinstance(raw_q, list):
        quotes_list = raw_q

    quotes_str = "\n".join(
        f"- {(q.get('text') if isinstance(q, dict) else str(q))}" for q in quotes_list if q
    )

    if revise_prev.strip() and revise_inst.strip():
        user_prompt = f"""请保持【{gene_label}】口吻基因与【原本基础去 AI 味规范】，按我的修改意见重写下面这篇稿子（保持 `[备选开头1]`、`[备选开头2]`、`[口播正文]` 格式）：

【选题标题】{topic.get('title', '')}（{duty}款）
【核心真事】{topic.get('takeaway', '')}
【上一版正文】
{revise_prev.strip()}

【本次修改指令（最高优先级）】
{revise_inst.strip()}"""
    else:
        user_prompt = f"""请按本次植入的【{gene_label}】Skill 基因 + 【我们原本的基础写稿 Skill】，为下方选定的录音选题写出终稿：

【选定选题】
- 题号：{topic.get('code', '')} ｜ 职能：{duty}款 ｜ 建议时长：{topic.get('format_rec', '45-60秒')}
- 选题标题：{topic.get('title', '')}
- 参考 3 秒钩子：{topic.get('hook_3s', '')}
- 谁会对号入座：{topic.get('who_resonates', '')}
- 核心真事与拿走一招：{topic.get('takeaway', '')}
- 脱敏提醒：{topic.get('desensitize_note', '隐去内部敏感真名')}

【当日录音真实原话与事实血肉（严禁编造假数据）】
{quotes_str or '（见下方录音背景）'}
{('【录音摘要上下文】' + chr(10) + recording_context[:1800]) if recording_context else ''}

【本次额外叮嘱】
{user_note.strip() if user_note.strip() else f'请让整篇稿子的语气、用词和呼吸感鲜明体现出「{gene_label}」的特征，同时做到零 AI 味硬伤！'}"""

    return system_prompt, user_prompt, extra_taboos, gene_label


def parse_generated_draft_output(raw_text: str) -> tuple[list[str], str]:
    txt = (raw_text or "").strip()
    txt = re.sub(r"^```[a-zA-Z]*\n", "", txt)
    txt = re.sub(r"\n```$", "", txt).strip()

    hooks: list[str] = []
    m1 = re.search(r"\[备选开头1\]\s*(.+?)(?=\[备选开头2\]|\[口播正文\]|\Z)", txt, re.S)
    m2 = re.search(r"\[备选开头2\]\s*(.+?)(?=\[口播正文\]|\Z)", txt, re.S)
    mb = re.search(r"\[口播正文\]\s*([\s\S]+)", txt)

    if m1:
        h1 = re.sub(r"\s+", " ", m1.group(1)).strip().strip("“”\"'")
        if h1:
            hooks.append(h1)
    if m2:
        h2 = re.sub(r"\s+", " ", m2.group(1)).strip().strip("“”\"'")
        if h2:
            hooks.append(h2)

    body = mb.group(1).strip() if mb else txt
    cleaned_paras: list[str] = []
    for block in re.split(r"\n\s*\n+", body):
        lines = [re.sub(r"^\s*#+\s*", "", ln).strip() for ln in block.splitlines() if ln.strip()]
        joined = " ".join(lines)
        joined = re.sub(r"\*\*(.+?)\*\*", r"\1", joined)
        if joined:
            cleaned_paras.append(joined)
    return hooks, "\n\n".join(cleaned_paras).strip()


def mechanical_punct_cleanup(body: str) -> str:
    s = re.sub(r"\s*(?:——|--)\s*", "，", body)
    s = s.replace("；", "。")
    s = re.sub(r"，{2,}", "，", s)
    s = re.sub(r"。{2,}", "。", s)
    return s.strip()


def surgical_de_ai_refine(
    body_text: str,
    hard_hits: list[dict[str, str]],
    gene_label: str,
    cfg: dict[str, Any],
) -> tuple[str, str]:
    hit_desc = "\n".join(f"- 【{h['rule']}】命中 `{h['match']}`（上下文：{h['snippet']}）" for h in hard_hits)
    sys_p = f"""你是口播稿「去 AI 味手术刀精修官」。
下面这篇采用【{gene_label}】风格撰写的口播初稿，被检出了明确的【AI 腔硬伤】。
请你在**完全保留【{gene_label}】原有说话语气、镜头感与全部真实事实数字**的前提下，只对命中的病句做自然口语重写，彻底消灭 `不是…而是…`、`你以为…其实…`、`不仅…更…`、`既…又…`、破折号、分号、空洞黑话和小说神态旁白。
只输出精修后的完整口播正文，不要任何额外说明。"""

    usr_p = f"""【需清零的 AI 硬伤】
{hit_desc}

【待精修口播正文】
{body_text}"""

    refined_raw, _, _ = call_llm(cfg, system_prompt=sys_p, user_prompt=usr_p, temperature=0.45, timeout=90)
    _, cleaned = parse_generated_draft_output(refined_raw)
    cleaned = mechanical_punct_cleanup(cleaned)
    rules_str = "、".join(list(dict.fromkeys(h["rule"] for h in hard_hits)))
    return cleaned, f"自动手术刀回炉清除了 {len(hard_hits)} 处 AI 硬伤（{rules_str}）"


def generate_broll_pack(
    draft: dict[str, Any],
    topic: dict[str, Any] | None,
    cfg: dict[str, Any] | None = None,
) -> str:
    cfg = cfg or get_model_settings()
    gene_label = draft.get("gene_label") or "原本基础 Skill"
    sys_p = f"""你是短视频制片与分镜导演（Gate 3 后期交付引擎）。
请根据下方采用【{gene_label}】风格定稿的口播逐字稿，输出《5 档 B-roll 分镜提示词、5 套封面与四平台发布外壳》（紧凑 Markdown 格式）：
1. **逐段 5 档 B-roll 分镜与画面提示词表**（表格列：段落 | 台词首尾句 | 画面档位[本人出镜/实证录屏/实拍空镜/动态数字卡/AI生图生视频提示词] | 具体画面描述或可直接复制的提示词 | 花字与音效切点；若本篇含电影感基因，请匹配对应的光影景别与镜头调度！）
2. **5 套差异化封面构图与主副大字**（每套主字不超 12 字）
3. **抖音 / 小红书 / 视频号 / B 站 一鱼四吃发布标题与配文**"""

    usr_p = f"""【稿件标题】{draft.get('title', '')}（风格基因：{gene_label} ｜ {draft.get('char_count', 0)}字 ≈ {draft.get('est_seconds', 0)}秒）
{('【目标受众】' + topic.get('who_resonates', '')) if topic else ''}

【已定稿口播正文】
{draft.get('body_text', '')}"""

    md_text, _, _ = call_llm(cfg, system_prompt=sys_p, user_prompt=usr_p, temperature=0.55, timeout=130)
    return md_text.strip()


LENGTH_MODE_SPECS: dict[str, dict[str, Any]] = {
    "short_300_500": {
        "label": "300-500字",
        "transcript_limit": 6500,
        "rule": (
            "**单题打透与短口播篇幅（严格控制在 300–500 字，黄金区间 340–480 字，约 60–95 秒）**："
            "只围绕当前选定的这一个口播选题一拳砸穿（绝不把整场会议无关的五六件事全塞进来！），"
            "按真人说话换气分成 3–5 个短段落，绝不拖泥带水写成千字长文，说完大实话干脆收尾。"
        ),
    },
    "long_1000_plus": {
        "label": "1000字以上",
        "transcript_limit": 14500,
        "rule": (
            "**深度长口播篇幅（严格写足 1000 字以上，黄金区间 1080–1550 字，约 3.5–5 分钟深度长视频逐字稿）**："
            "围绕当前选定选题层层剥洋葱往深里拆透——前 3 秒依然短狠钩子直入（绝不因长稿就慢热寒暄！），"
            "中段充分调动原始录音里的多层真实案例、正反成本回本账本、踩坑前后细节对比、现场拍板冲突与可落地的实操打法（至少展开 3 层扎实递进的干货血肉）；"
            "全程死守 5–15 字真人口语短碎句呼吸感（严禁因为写 1000 字以上就退化成书面报告或车轱辘注水套话！），"
            "按自然说话换气分成 8–14 个段落，干脆有力收口。"
        ),
    },
}


def normalize_length_mode(mode: str | None) -> str:
    m = (mode or "").strip()
    return "long_1000_plus" if m == "long_1000_plus" else "short_300_500"


def get_length_mode_label(mode: str | None) -> str:
    norm = normalize_length_mode(mode)
    return str(LENGTH_MODE_SPECS[norm]["label"])


def build_workflow_verbatim_prompts(
    active_base_skills: list[dict[str, Any]],
    implanted_genes: list[dict[str, Any]],
    inline_skill_text: str = "",
    title: str = "",
    summary: str = "",
    selected_points: list[Any] | None = None,
    selected_topic: dict[str, Any] | None = None,
    selected_topics: list[dict[str, Any]] | None = None,
    raw_transcript: str = "",
    length_mode: str = "short_300_500",
    user_note: str = "",
    revise_prev: str = "",
    revise_inst: str = "",
) -> tuple[str, str, list[str], str]:
    """
    基于「选定的自媒体口播选题（标题 · 3秒钩子 · 金句 · 切口） + 会议要点与原始录音事实 + 用户个人语气 Skill（叠加底层自媒体传播与去 AI 味规范）」，
    直接输出干净、无冗余标签、已脱敏内部人名的成片口播逐字稿。
    """
    base_blocks = ["## 【底层基础写稿规范（静默护航：自媒体抓人开头 + 彻底去 AI 味）】"]
    for idx, sk in enumerate(active_base_skills, start=1):
        if sk.get("category") in ("locked", "default_on"):
            base_blocks.append(f"### 基础规范 {idx}：{sk['name']}\n{sk['content_md'].strip()}")

    gene_block, extra_taboos, gene_label = compile_implanted_genes_prompt(implanted_genes)
    if inline_skill_text.strip():
        gene_label = "自定义内置 Skill" if not implanted_genes else f"{gene_label} + 补充规则"
        gene_block += f"\n\n### 用户额外内置的个人 Skill 规则（高优先级遵循）：\n{inline_skill_text.strip()}"

    norm_len = normalize_length_mode(length_mode)
    len_spec = LENGTH_MODE_SPECS[norm_len]
    len_label = str(len_spec["label"])
    len_rule = str(len_spec["rule"])
    tr_limit = int(len_spec["transcript_limit"])

    system_prompt = f"""你是专业的自媒体口播逐字稿撰稿引擎。
你的任务是：围绕用户选定的【自媒体口播选题（标题、3 秒钩子、核心金句、展开切口）】，结合原始录音里的真实案例与数字细节，严格按照用户内置的【个人语气 Skill】口吻与句长节奏，写成一篇**直接可以对外开录发布的成片口播逐字稿（目标篇幅档位：{len_label}）**。

{chr(10).join(base_blocks)}

---

{gene_block}

---

## 【成片逐字稿输出铁律】
1. **只输出纯逐字稿正文**：不要输出标题、不要输出 `[备选开头]` 标签、不要加 `**星号加粗**`、不要写 `(镜头推近)` 括号舞台提示，每一句都必须是嘴里直接念出来的自然台词！
2. **开口前 3 秒直接进钩子**：第一句以选定选题的【3 秒钩子】为锚点，用符合该个人语气 Skill 的大白话短狠出击（12–25 字），绝不寒暄“大家好/今天我们来聊聊”。
3. **自然融入核心金句与录音真血肉**：把选题提炼的【核心金句】和录音里的真实数字、真账本、鲜活比方自然融进正文，同时**自动隐去内部同事私人真名**（用行业角色自然指代），严禁编造虚假数据。
4. **零 AI 腔硬红线**：正文严禁出现 `——`（破折号）、`；`（分号）、`不是A而是B`、`你以为A其实B`、`不仅…更…`、`既…又…`、`首先/其次`、`底层逻辑/赋能/闭环/抓手/颗粒度` 以及结尾工整对仗升华金句。
5. {len_rule}"""

    points_lines: list[str] = []
    for idx, p in enumerate(selected_points or [], start=1):
        if isinstance(p, dict):
            pt = (p.get("title") or "").strip()
            pd = (p.get("detail") or "").strip()
            if pt:
                points_lines.append(f"{idx}. {pt}" + (f"（细节：{pd}）" if pd else ""))
        elif isinstance(p, str) and p.strip():
            points_lines.append(f"{idx}. {p.strip()}")

    points_str = "\n".join(points_lines) if points_lines else "（见下方录音背景）"
    transcript_excerpt = (raw_transcript or "").strip()[:tr_limit]

    topics_list = [t for t in (selected_topics or []) if isinstance(t, dict) and (t.get("title") or "").strip()]
    if not topics_list and selected_topic and (selected_topic.get("title") or "").strip():
        topics_list = [selected_topic]

    if revise_prev.strip() and revise_inst.strip():
        user_prompt = f"""请保持【{gene_label}】的个人语气 Skill、目标篇幅档位【{len_label}】与零 AI 味要求，按我的修改意见调整下面这篇逐字稿（只输出修改后的纯逐字稿正文）：

【当前逐字稿】
{revise_prev.strip()}

【修改要求（最高优先级）】
{revise_inst.strip()}"""
    elif len(topics_list) > 1:
        tp_blocks: list[str] = []
        for idx, tp in enumerate(topics_list, start=1):
            c_str = tp.get("code") or f"选题{idx}"
            d_str = tp.get("duty") or "口播"
            h_str = (tp.get("hook_3s") or "").strip()
            q_str = (tp.get("golden_quote") or "").strip()
            a_str = (tp.get("angle") or tp.get("takeaway") or "").strip()
            tp_blocks.append(
                f"{idx}. 【{c_str} · {d_str}】{(tp.get('title') or '').strip()}\n"
                f"   - 钩子参考：{h_str}\n"
                f"   - 核心金句：{q_str}\n"
                f"   - 展开切口：{a_str}"
            )
        joined_tps = "\n".join(tp_blocks)
        tr_sec = f"\n\n【原始录音事实与原话素材库（提取相关的真数字与真细节，隐去内部私名）】\n{transcript_excerpt}" if transcript_excerpt else ""
        note_sec = f"\n\n【本次补充要求】\n{user_note.strip()}" if user_note.strip() else ""
        user_prompt = f"""请严格按照我的个人语气 Skill【{gene_label}】，按【{len_label}】篇幅规格，把下面我同时勾选的 {len(topics_list)} 个关联【自媒体口播选题】有机串联融合成一篇主线清晰、层层推进的口播逐字稿（不要生硬拼贴，用自然的说话过渡把这几个切口讲成一个完整通透的判断）：

【目标字数规格】{len_label}（务必严格满足字数档位要求！）
【本次合并撰写的 {len(topics_list)} 个已选口播选题】
{joined_tps}

【所属会议总结背景】
{summary or '（见原始录音）'}{tr_sec}{note_sec}"""
    elif len(topics_list) == 1:
        only_tp = topics_list[0]
        t_code = only_tp.get("code") or ""
        t_duty = only_tp.get("duty") or "口播"
        t_title = (only_tp.get("title") or "").strip()
        t_hook = (only_tp.get("hook_3s") or "").strip()
        t_quote = (only_tp.get("golden_quote") or "").strip()
        t_angle = (only_tp.get("angle") or only_tp.get("takeaway") or "").strip()
        tr_sec = f"\n\n【原始录音事实与原话素材库（只取与本选题相关的真数字与真细节，隐去内部私名）】\n{transcript_excerpt}" if transcript_excerpt else ""
        note_sec = f"\n\n【本次补充要求】\n{user_note.strip()}" if user_note.strip() else ""
        user_prompt = f"""请严格按照我的个人语气 Skill【{gene_label}】，按【{len_label}】篇幅规格，把下面选定的这一个【自媒体口播选题】写成一篇可直接开拍的口播逐字稿：

【目标字数规格】{len_label}（务必严格满足字数档位要求！）
【选定自媒体口播选题】（{t_code} · {t_duty}向）
- 口播标题：{t_title}
- 3 秒开头钩子参考：{t_hook}
- 必融核心金句：{t_quote}
- 展开切口与主线：{t_angle}

【所属会议总结背景】
{summary or '（见原始录音）'}{tr_sec}{note_sec}"""
    else:
        tr_sec = f"\n\n【原始录音转写文字参考（提取里面的真实细节、数字与鲜活原话，不要照搬口水废话）】\n{transcript_excerpt}" if transcript_excerpt else ""
        note_sec = f"\n\n【本次补充要求】\n{user_note.strip()}" if user_note.strip() else ""
        user_prompt = f"""请严格按照我的个人 Skill【{gene_label}】，按【{len_label}】篇幅规格，把下面提炼出的录音要点写成一篇可直接开录的口播逐字稿：

【目标字数规格】{len_label}
【主题】{title or '录音要点成稿'}
【录音整体总结】
{summary or '（见下方要点与原稿）'}

【本次选定要写的提炼要点（重点围绕这些要点展开）】
{points_str}{tr_sec}{note_sec}"""

    return system_prompt, user_prompt, extra_taboos, gene_label
