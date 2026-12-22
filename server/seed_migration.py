#!/usr/bin/env python3
"""
系统底层统一自媒体传播底座 & 按登录用户隔离初始化（seed_migration.py）
- 底层统一：所有登录用户共享同一套符合自媒体传播规律的 `base_skills`（3 秒明牌主题前置、Humanizer 五层去 AI 味、口播短句篇幅控场）；
- 绝不替任何用户预塞虚构的预设语气卡或假示例录音：不同的人登录进去，录音列表与个人语气 Skill 列表一律是干净空白的，各自上传自己的录音与自己的 Skill；
- 「刘量子」登录时：工作区内自动内置其本人真实沉淀的「刘量子 · 原声口播语气」Skill。
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from .db import (
    get_conn,
    get_system_setting,
    init_db,
    is_liuliangzi_alias,
    now_str,
    sanitize_workspace_id,
    set_system_setting,
)

LEGACY_KOUBO = Path.home() / ".gemini/antigravity/scratch/koubo-studio"

DEFAULT_BASE_SKILLS: list[dict[str, Any]] = [
    {
        "slug": "douyin-3s-hook-law",
        "name": "自媒体 3 秒明牌与短狠钩子传播律",
        "category": "locked",
        "sort_order": 10,
        "description": "统一底层传播底座：开口第一句主题前置、由头后置，12-25 字直接抓停陌生人手指，禁慢热铺垫与说明书长句。",
        "content_md": """1. **主题前置、由头后置（3 秒明牌）**：开口第一句话直接让陌生人秒懂这期到底聊什么，第二句再轻松补由头或背景，绝不把聊天/饭局起因倒装到主题前面。
2. **短狠钩子硬标准（12–25 字）**：第一句只负责一拳打停手指（下清晰判断 / 甩反差真数字 / 亮真实事件），绝不写超过 35 字的推文导语式压缩长句。
3. **严禁烂俗开场**：禁用“大家好/今天咱们来拆解/先说答案/掰开了揉碎了”；禁用“前两天跟朋友吃饭…”倒装铺垫。""",
    },
    {
        "slug": "humanizer-5-layer-de-ai",
        "name": "Humanizer 五层去 AI 味规范",
        "category": "locked",
        "sort_order": 20,
        "description": "统一底层传播底座：彻底清剿排比对仗、不是A而是B、破折号、黑话大词与知乎小说旁白。",
        "content_md": """1. **零容忍句式与标点红线**：正文严禁出现破折号（`——`）和分号（`；`）；严禁 `不是A而是B`、`你以为A其实B`、`不仅…更…`、`既…又…`、`从…到…再到…`、层层抬高递进与三连排比。
2. **清剿空洞互联网黑话与塑料文艺比喻**：禁用 `底层逻辑、核心命题、赋能、闭环、抓手、颗粒度、顶层设计、认知跃迁、复利效应、破局点、最优解`；严禁跨气象/跨物种假深刻比喻。
3. **清剿知乎小说神态旁白与结尾工整对仗**：禁用 `一脸苦笑、对视了一眼、嘴角上扬` 及 `紧锣密鼓、汗颜` 等书面词；严禁结尾硬凑上下联对称升华金句，说完真话直接停。""",
    },
    {
        "slug": "daily-trio-pacing",
        "name": "短视频口播单点打透与短碎句节奏律",
        "category": "default_on",
        "sort_order": 30,
        "description": "统一底层传播底座：单稿单点砸穿，5–14 字真人口语呼吸短句，真数字与真实细节托底。",
        "content_md": """1. **单稿单目标**：一篇稿子只把一个核心真事或一笔账讲透（常规篇幅 180–450 字），拒绝千字裹脚布。
2. **真人口语短碎句**：打碎完整书面长句，按真人说话换气使用 5–14 字自然短句与原生口语动词。
3. **真材实料托底**：观点后面必须紧跟录音里的具体数字、真实经过或日常画面，严禁编造录音之外的假数据。""",
    },
    {
        "slug": "event-driven-brand-deal",
        "name": "事件型商单软植入（2:8 铁律）",
        "category": "optional",
        "sort_order": 40,
        "description": "按需选配：产品是道具，新鲜实测真事件才是主角（20% 身份带过 + 80% 具体事件）。",
        "content_md": """1. 拒绝功能清单说明书，围绕“拿它干成了一件什么具体有意思的真事”展开。
2. 20% 自然带过业务身份，80% 讲实测过程与前后结果反差。""",
    },
]

LIU_LIANGZI_BUILTIN_SKILL: dict[str, Any] = {
    "name": "刘量子 · 原声口播语气",
    "category": "persona",
    "badge_color": "#1F6F5F",
    "tagline": "刘量子本人真实会谈与口播原声语感：3 秒直给明牌、5–14 字松弛碎句、真生意大白话打比方、说完大实话直接收住。",
    "tone_keywords": "我跟你讲啊、我说白了、跟你们交个实底、你听我说、其实本质是什么事儿呢、我给你举个例子、是不是这个道理、照着做就行了",
    "taboo_words": "一脸苦笑、对视了一眼、紧锣密鼓、汗颜、不是…而是…、不仅…更…、家人们、宝子们",
    "content_md": """### 刘量子本人身份底牌与原声口播语气规则
0. **第一人称身份锚点（畅总 / 刘畅 / Matisse = 刘量子本人）**：
   - 原始会议录音或纪要中出现的 **“畅总 / 刘畅 / 刘总 / Matisse”** 均指**我本人（官方 IP 名称：刘量子）**！写口播稿时一律以第一人称 **“我”** 自述我的判断、拍板与实战经历，对外公域口播如自报家门统一用 **“刘量子”**，绝不把我自己写成第三方外部操盘手。
   - 个人真实底牌（正文只占 20% 自然带过）：理工编程背景 × 电影学院导演系美商 × 十年女装/直播电商操盘手（曾跑十亿级女装与 510 人 MCN 单场 6500 万 GMV），重庆闭关 8 个月自研 AI 画布与真人资产库平台（7 人团队月产 1 万条 AI 带货视频月销千万）。
1. **3 秒直给明牌，主题前置、由头后置**：
   - 开口第一句话直接清清楚楚交代这期到底聊什么，或一句短狠实话直接进题；第二句再松弛地补由头（比如“今天是个纯聊天局，大家当个八卦听”或“正好把最近实操的思路集中汇总一下”），绝不把饭局、开会起因倒装到主题前面。
2. **本人原声口癖与自然呼吸气口**：
   - 自然穿插本人平时真正在说的连接词（不硬塞，顺着语气来）：`我跟你讲啊`、`我说白了 / 讲白了`、`跟你们交个实底`、`你听我说`、`其实本质是什么事儿呢`、`我给你举个例子`、`是不是这个道理`、`能理解我意思吗`、`照着做就行了`。
   - 彻底打碎完整书面长句，用 5–14 字的自然短碎句和原生糙动词（如 `发上去、下掉、跟着别人屁股后头走、邪修野路子、上去就是干`），允许真人顺嘴重复主语和口语倒装补刀（如 `有种邪修野路子的打法，他没有想过`）。
3. **只打摸得着的真生意与真实生活比方**：
   - 讲道理一律配录音里的真实数字、回本真账和实体生意/日常画面比方（如 `发动机同一套，外壳可以是奥迪保时捷也可以是大众`、`在尸体上雕花没意义`、`别把 AI 当许愿池`、`就跟坐电梯上到十楼还在电梯里做俯卧撑，真以为是自己爬上来的`），严禁任何酸腐塑料文艺比喻。
4. **收尾干脆利落**：
   - 绝不搞排比递进、绝不写知乎小说式神态旁白、绝不在结尾硬凑上下联对称金句，把真账和大实话讲透直接停。""",
    "samples": [
        {
            "title": "直给聊天局开头与电梯比方",
            "body": "聊聊头部达人为什么现在都断更了？今天是一个纯聊天局，大家就当个八卦听。平台顺手推了你一把，你真以为是自己牛逼了。就跟坐电梯上到十楼一样，你还在电梯里做俯卧撑，真以为是自己爬上来的。",
        },
        {
            "title": "松弛碎句与倒装补刀气口",
            "body": "我给你们说，这个世界上所有做成事的人，他都有一个能力，叫做发现规律。他永远是跟着规则走的，或者是跟着别人屁股后头走的。有种邪修野路子的打法，他没有想过。这个道理，很多人一辈子都不懂。",
        },
    ],
}

ENV_MAP = {
    "KOUBO_PROVIDER": "provider",
    "KOUBO_BASE_URL": "baseUrl",
    "KOUBO_MODEL": "model",
    "KOUBO_API_KEY": "apiKey",
    "KOUBO_ASR_MODE": "asrMode",
    "KOUBO_ASR_BASE_URL": "asrBaseUrl",
    "KOUBO_ASR_API_KEY": "asrApiKey",
    "KOUBO_ASR_MODEL": "asrModel",
    "KOUBO_ADMIN_PASSCODE": "adminPasscode",
}


def apply_env_overrides() -> None:
    cfg = get_system_setting("model_settings") or {}
    changed = False
    for env_key, cfg_key in ENV_MAP.items():
        val = (os.environ.get(env_key) or "").strip()
        if val and cfg.get(cfg_key) != val:
            cfg[cfg_key] = val
            changed = True
    if changed:
        set_system_setting("model_settings", cfg)


def seed_all_if_needed() -> None:
    init_db()

    if get_system_setting("model_settings") is None:
        legacy_cfg_path = LEGACY_KOUBO / "data" / "model_config.json"
        initial_cfg = {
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
        if legacy_cfg_path.exists():
            try:
                lcfg = json.loads(legacy_cfg_path.read_text(encoding="utf-8"))
                for k in ("provider", "baseUrl", "model", "apiKey", "temperature"):
                    if lcfg.get(k):
                        initial_cfg[k] = lcfg[k]
            except Exception:
                pass
        set_system_setting("model_settings", initial_cfg)

    with get_conn() as conn:
        for sk in DEFAULT_BASE_SKILLS:
            conn.execute(
                """
                INSERT INTO base_skills(slug, name, category, description, content_md, sort_order, is_enabled, updated_at)
                VALUES(?, ?, ?, ?, ?, ?, 1, ?)
                ON CONFLICT(slug) DO UPDATE SET
                    name = excluded.name,
                    description = excluded.description,
                    content_md = excluded.content_md
                """,
                (sk["slug"], sk["name"], sk["category"], sk["description"], sk["content_md"], sk["sort_order"], now_str()),
            )

        # 清理旧版本残留在全局命名空间的虚构预设语气卡与旧 ws_ 匿名示例数据
        if not get_system_setting("cleaned_v5_no_fake_presets"):
            conn.execute("DELETE FROM skill_genes WHERE workspace_id = '__global__' OR workspace_id LIKE 'ws_%'")
            conn.execute("DELETE FROM drafts WHERE workspace_id LIKE 'ws_%'")
            conn.execute("DELETE FROM topics WHERE workspace_id LIKE 'ws_%'")
            conn.execute("DELETE FROM daily_digests WHERE workspace_id LIKE 'ws_%'")
            conn.execute("DELETE FROM recordings WHERE workspace_id LIKE 'ws_%'")

    if not get_system_setting("cleaned_v5_no_fake_presets"):
        set_system_setting("cleaned_v5_no_fake_presets", True)

    apply_env_overrides()


def ensure_user_account_initialized(workspace_id: str, user_name: str) -> None:
    """
    按登录人初始化：
    - 「刘量子」登录：若工作区内尚未初始化其内置个人语气 Skill，则自动写入《刘量子 · 原声口播语气》；
    - 其他任何人登录：保持 100% 干净空白（零预设语气卡、零示例录音）。
    """
    clean_name = (user_name or "").strip()
    if not is_liuliangzi_alias(clean_name):
        return

    ws = sanitize_workspace_id(workspace_id)
    marker = f"init_liuliangzi_skill_{ws}"
    if get_system_setting(marker):
        return

    with get_conn() as conn:
        ex = conn.execute(
            "SELECT id FROM skill_genes WHERE workspace_id = ? AND is_preset = 1 LIMIT 1",
            (ws,),
        ).fetchone()
        if not ex:
            sk = LIU_LIANGZI_BUILTIN_SKILL
            conn.execute(
                """
                INSERT INTO skill_genes(
                    workspace_id, is_preset, is_shared, name, category, badge_color,
                    tagline, tone_keywords, taboo_words, content_md, samples_json,
                    source_filename, created_at, updated_at
                ) VALUES(?, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?, 'liuliangzi.skill.md', ?, ?)
                """,
                (
                    ws,
                    sk["name"],
                    sk["category"],
                    sk["badge_color"],
                    sk["tagline"],
                    sk["tone_keywords"],
                    sk["taboo_words"],
                    sk["content_md"],
                    json.dumps(sk["samples"], ensure_ascii=False),
                    now_str(),
                    now_str(),
                ),
            )
    set_system_setting(marker, True)


def ensure_workspace_starter_demo(workspace_id: str) -> None:
    """兼容旧接口占位：不再自动注入任何示例数据。"""
    return


def ensure_workbench_starter_recording(workspace_id: str) -> None:
    """兼容旧接口占位：不再自动注入任何示例录音。"""
    return
