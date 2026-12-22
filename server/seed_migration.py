#!/usr/bin/env python3
"""
系统底座 Skill 与多风格示范 Skill 基因卡带初始化（seed_migration.py）
- 零私密录音泄露：绝不将畅总原仓库的私密会议录音暴露在公共库；
- 预置 4 项「我们原本的基础写稿 Skill」（3秒明牌短钩、五层去AI味、日更三件套控场、事件型商单）；
- 预置 6 枚不同口吻与视听风格的示范「Skill 基因卡带」（实战老板算真账、睡前邪修唠嗑、带脾气硬核专家、电影感光影独白与三幕悬念、商业纪录片冷峻拆解、高转化实测种草）；
- 每个全新浏览器打开工作区时，自动放入 1 场干净脱敏的实战示范录音与 3 张示范选题卡，打开第一秒就能体验「选选题 → 切换不同口吻/电影感基因植入 → 融合生成对比」！
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .db import (
    get_conn,
    get_system_setting,
    init_db,
    now_str,
    sanitize_workspace_id,
    set_system_setting,
)

LEGACY_KOUBO = Path.home() / ".gemini/antigravity/scratch/koubo-studio"

DEFAULT_BASE_SKILLS: list[dict[str, Any]] = [
    {
        "slug": "douyin-3s-hook-law",
        "name": "抖音 3 秒明牌与短狠钩子铁律",
        "category": "locked",
        "sort_order": 10,
        "description": "原本基础底座：开口第一句主题前置、由头后置，12-25 字一拳打停手指，禁慢热铺垫与说明书长句。",
        "content_md": """1. **主题前置、由头后置（3 秒明牌）**：开口第一句话直接让陌生人秒懂这期聊什么，绝不绕弯子。
2. **短狠钩子硬标准（12–25 字）**：第一句只负责一拳打停手指（下狠判断 / 甩反差真数字 / 甩具象动作画面），解释留到第二句往后说。
3. **严禁烂开头**：禁用“大家好/今天咱们来拆解/先说答案/掰开了揉碎了”；禁用“前两天跟朋友吃饭…”倒装铺垫；禁用“为了…把那些…顺手…免得你…”推文导语腔。""",
    },
    {
        "slug": "humanizer-5-layer-de-ai",
        "name": "Humanizer 五层去 AI 味规范",
        "category": "locked",
        "sort_order": 20,
        "description": "原本基础底座：清剿排比对仗、不是A而是B、破折号、黑话大词与小说旁白，彻底拔除大模型塑料腔。",
        "content_md": """1. **零容忍句式与标点红线**：正文严禁出现破折号（`——`）和分号（`；`）；严禁 `不是A而是B`、`你以为A其实B`、`不仅…更…`、`既…又…`、`一边…一边…`、`与其…不如…`、`首先/其次`。
2. **清剿空洞互联网黑话与假文艺塑料比喻**：禁用 `底层逻辑、核心命题、赋能、闭环、抓手、颗粒度、顶层设计、认知跃迁、复利效应、破局点、最优解`；严禁跨物种/跨气象假深刻比喻（如“季风与肌肉”“信息洪流灯塔”）。
3. **清剿小说神态旁白与结尾上下联对仗**：禁用 `一脸苦笑、对视了一眼、嘴角上扬`；严禁结尾硬凑上下联对称升华排比句，说完真话干脆收住。""",
    },
    {
        "slug": "daily-trio-pacing",
        "name": "日更三件套（流量 / 人设 / 变现）篇幅控场",
        "category": "default_on",
        "sort_order": 30,
        "description": "默认启用：按流量破圈（180-380字）、人设立信（120-320字）、变现算账（250-500字）精准控篇幅。",
        "content_md": """1. **单稿单目标**：绝不把涨粉、立人设、卖产品塞进同一篇千字裹脚布。
2. **职能字数控场**：流量款 180–380 字零硬广；人设款 120–320 字重现场真事；变现款 250–500 字把成本回本账算透。
3. **对号入座 + 拿走一招**：观点后必须紧跟真实细节与具体数字托底。""",
    },
    {
        "slug": "event-driven-brand-deal",
        "name": "事件型商单与种草软植入（2:8 铁律）",
        "category": "optional",
        "sort_order": 40,
        "description": "按需选配：产品是道具，好玩的新鲜实测事件才是主角（20% 身份背书 + 80% 具体事件）。",
        "content_md": """1. 拒绝功能清单说明书！必须围绕“我拿它干了一件什么反常识/有意思的真事”展开。
2. 20% 自然带过身份场景，80% 讲实测冲突与前后结果反差。""",
    },
]

PRESET_SKILL_GENES: list[dict[str, Any]] = [
    {
        "name": "实战老板 · 真账本口吻",
        "category": "persona",
        "badge_color": "#D9642A",
        "tagline": "一线操盘手交实底语气：上来甩真数字算成本回本账，用实体生意打比方，短促狠辣。",
        "tone_keywords": "我跟你讲啊、说白了、跟你们交个实底、你听我说、能理解我意思吗、照着做就行",
        "taboo_words": "家人们、宝子们、绝绝子、允许自己慢下来",
        "content_md": """### 口吻与叙事基因指令
1. **开口姿态**：像刚开完业务复盘会坐在车里跟老板朋友交实底，第一句直接抛真数字或行业暴论，不寒暄不客套。
2. **句法气口**：用 5–14 字短碎句和原生糙动词，自然穿插“我跟你讲啊”“说白了”“跟你们交个实底”。
3. **商业大白话比喻**：只拿真实生意打比方（如“在尸体上雕花没意义”“别把 AI 当许愿池”“发动机同一套，外壳换保时捷或大众”“像服装厂握死版型面料，把缝纫外包给夫妻档”）。
4. **收尾习惯**：把账算清楚直接停，不搞温情鸡汤升华。""",
    },
    {
        "name": "睡前唠嗑 · 邪修野路子语感",
        "category": "persona",
        "badge_color": "#7C3F9E",
        "tagline": "模仿头部故事唠嗑博主语感：半夜坐床边聊行业猛料，极短碎句、顺嘴重复、口语倒装补刀。",
        "tone_keywords": "我跟你们说、你们敢信吗、我当时人都傻了、邪修野路子、真的太逗了",
        "taboo_words": "综上所述、不仅如此、显而易见",
        "content_md": """### 口吻与叙事基因指令
1. **开口姿态**：像半夜跟铁哥们坐床边聊刚听到的离谱真事，松弛、神秘、抓耳。
2. **标志性句法机关（重点！）**：
   - 打碎所有完整长句，一截一截往外蹦（5–11 字一断）；
   - 允许真人顺嘴重复主语（例如：“他都等着别人来教他，他都等着看别人传授心得”）；
   - 多用**画面前置 + 短判断倒装补刀**（例如：“有种邪修野路子的打法，他压根没想过。”“这个账，很多人算了一辈子没算明白。”）。
3. **用词准则**：全换小学生都听得懂的糙动词（发上去、下掉、跟着屁股后头走、卡了个漏洞），绝不用书面词。""",
    },
    {
        "name": "电影感 · 光影独白与三幕悬念",
        "category": "cinematic",
        "badge_color": "#4A46C9",
        "tagline": "王家卫/商业剧情片人物独白质感：具象物理画面特写切入、克制冷峻留白、三幕式命运反转。",
        "tone_keywords": "特写画面开场、时间刻度锚点、克制冷峻独白、呼吸感留白、三幕悬念反转",
        "taboo_words": "老铁们、赶紧点赞、手把手教你、干货分享",
        "content_md": """### 电影感视听与独白基因指令
1. **第一幕（冷峻特写开场）**：不要喊口号，第一句直接用一个**带精确时间刻度或真实物理细节的反差画面**抓人（例如凌晨两点办公室屏幕上的后台账单、会议室桌上没喝完的半杯冷咖啡与被划掉的报价单）。
2. **第二幕（暗流与悬念推进）**：采用电影人物内心独白口吻，语气克制、冷静、有呼吸停顿感。句子简短有力，用具体动作与数字的变化推动张力，不惊乍、不咆哮，越平静越有压迫感。
3. **第三幕（定格与余韵收束）**：在真相揭晓或账本算清的最高点骤然收住，留一句冷峻清醒的判断定格，像电影黑场字幕亮起前的最后一句台词。
4. **真画面铁律**：所有画面感必须来自**真实存在的时间、空间、物件与动作**，严禁使用虚假酸腐的散文比喻！""",
    },
    {
        "name": "商业纪录片 · 冷峻抽丝剥茧",
        "category": "cinematic",
        "badge_color": "#1E3A5F",
        "tagline": "深度商业调查纪录片旁白风：冰冷数据切口 + 利益链条逐层剥离 + 上帝视角清醒审视。",
        "tone_keywords": "冰冷反差数据、利益链条解剖、镜头推进感、冷静客观旁白",
        "taboo_words": "哈哈哈哈、太绝了、家人们冲",
        "content_md": """### 商业纪录片叙事基因指令
1. **数据切片起手**：第一句直接摆出一组极具冲击力的真实业务反差数字（如“月花九千块，真实使用率只有百分之九”）。
2. **解剖刀式推进**：像 BBC / 商业调查纪录片解说词一样，不带个人撒娇情绪，按“表象热闹 → 账本漏洞 → 底层利益错位 → 破局实招”一层层剥开。
3. **语言质感**：克制、精准、信息密度极高，每句话都踩在事实钉子上。""",
    },
    {
        "name": "硬核专家 · 带脾气傲气口吻",
        "category": "persona",
        "badge_color": "#B4485E",
        "tagline": "开头立铁血专业度，聊嗨了带点真性情小脾气吐槽蠢做法，让观众觉得你是真懂行的自己人。",
        "tone_keywords": "别干那种蠢事、真懂行的人、听我一句、这账都算不明白、气笑了",
        "taboo_words": "亲爱的朋友、希望能帮到你、仅供参考",
        "content_md": """### 口吻与叙事基因指令
1. **专业傲气立威**：开口第一句不讨好任何人，直接亮出资深行家的铁血标准或当场毙掉一个外行蠢方案。
2. **带脾气的真人温度**：讲到行业里常见的浪费或自嗨操作时，允许带一点真实的嫌弃与吐槽（“我今天查完账真是气笑了”“你说这图啥呢”），拉近跟同频实干派的距离。
3. **落点极硬**：吐槽完立刻甩出自己验证过的高效解法，展现绝对的专业统治力。""",
    },
    {
        "name": "实测种草 · 放大两倍看细节口吻",
        "category": "scene",
        "badge_color": "#0E7FA8",
        "tagline": "官方号/带货高转化实测口吻：直戳冤枉钱痛点、不拽技术参数、贴脸看成片真细节。",
        "tone_keywords": "直接看实测细节、放大两倍看、别花那冤枉钱、一步不用多点、省下的全是纯利",
        "taboo_words": "底层架构、赋能生态、行业第一",
        "content_md": """### 实测种草口吻基因指令
1. **痛点账单开场**：第一句直戳商家或买家平时花大钱还受罪的具体痛点（如寄样衣棚拍贵、普通软件边缘糊成一团）。
2. **眼见为实**：把所有复杂技术词全部翻译成肉眼可见的细节（“你看长头发搭在西装翻领上这根发丝，放大两倍都不穿帮”）。
3. **行动召唤轻巧自然**：结尾给一个零压力的领取同款实测或互动出口。""",
    },
]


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
                ON CONFLICT(slug) DO NOTHING
                """,
                (sk["slug"], sk["name"], sk["category"], sk["description"], sk["content_md"], sk["sort_order"], now_str()),
            )

        preset_cnt = conn.execute("SELECT COUNT(*) AS c FROM skill_genes WHERE is_preset = 1").fetchone()["c"]
        if preset_cnt == 0:
            for g in PRESET_SKILL_GENES:
                conn.execute(
                    """
                    INSERT INTO skill_genes(
                        workspace_id, is_preset, is_shared, name, category, badge_color,
                        tagline, tone_keywords, taboo_words, content_md, samples_json,
                        source_filename, created_at, updated_at
                    ) VALUES('__global__', 1, 1, ?, ?, ?, ?, ?, ?, ?, '[]', 'preset.skill.md', ?, ?)
                    """,
                    (
                        g["name"],
                        g["category"],
                        g["badge_color"],
                        g["tagline"],
                        g["tone_keywords"],
                        g["taboo_words"],
                        g["content_md"],
                        now_str(),
                        now_str(),
                    ),
                )

    apply_env_overrides()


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
    """部署时用环境变量注入模型网关与管理员口令（优先级高于数据库里的设置，方便运维轮换密钥）。"""
    import os

    cfg = get_system_setting("model_settings") or {}
    changed = False
    for env_key, cfg_key in ENV_MAP.items():
        val = (os.environ.get(env_key) or "").strip()
        if val and cfg.get(cfg_key) != val:
            cfg[cfg_key] = val
            changed = True
    if changed:
        set_system_setting("model_settings", cfg)


def ensure_workspace_starter_demo(workspace_id: str) -> None:
    """当某个全新浏览器工作区首次打开且没有任何数据时，放入 1 条干净脱敏的实战体验语料与 3 张示范选题卡，方便一秒体验不同基因切换生成。"""
    ws = sanitize_workspace_id(workspace_id)
    marker_key = f"seeded_ws_{ws}"
    if get_system_setting(marker_key):
        return

    with get_conn() as conn:
        cnt = conn.execute("SELECT COUNT(*) AS c FROM recordings WHERE workspace_id = ?", (ws,)).fetchone()["c"]
        if cnt > 0:
            set_system_setting(marker_key, True)
            return

        date_str = "2026-12-18"
        demo_tr = (
            "[00:15] 【主讲人】今天查公司软件账单真是气笑了，以前下面各个组谁说要开外部 AI 会员公司就批，一个月光订阅费干掉九千多块。月底我进后台拉消耗记录一看，好几个嘴上说天天离不开 AI 的岗位，实际额度只用了百分之九，剩下百分之九十一全扔水里了。\n"
            "[01:40] 【对话方】那后面这批账号怎么处理？还有女装换装实测那批视频怎么拍？\n"
            "[02:05] 【主讲人】全部摸清清单合并共用，自家工作台能干的绝不再花冤枉钱外采！另外内容拍摄立刻停掉大冷天五个人花五百块去外景摆拍的老套路，固定机位一次换五件衣服录口播，后台一次性囤够六十条长发遮衣领放大两倍零穿帮的实操录屏素材，效率直接翻五倍。"
        )
        speakers = [
            {"label": "主讲人", "role": "业务复盘与拍板", "ratio": "78%"},
            {"label": "对话方", "role": "执行确认", "ratio": "22%"},
        ]
        bullets = [
            "AI 账号订阅费大审计：查出每月花 9000+ 元单开外部 AI 会员，后台真实利用率仅 9%（91% 浪费），拍板合并共用并砍掉冗余外采。",
            "短视频拍摄去重工化：叫停大冷天 5 人花 500 元外景老式摆拍，改走「固定机位换 5 件衣服连录 + 一次囤 60 条后台零穿帮实测录屏」。",
        ]
        cur_r = conn.execute(
            """
            INSERT INTO recordings(
                workspace_id, date, title, source_type, duration_label, raw_transcript,
                attributed_transcript, speakers_json, summary, events_json,
                key_facts, char_count, asr_engine_used, created_at
            ) VALUES(?, ?, '今日示例录音｜AI账号成本审计与短视频轻量化生产会（可随时上传你的新录音）', 'recording', '03:20', ?, ?, ?, ?, ?, ?, ?, 'demo_starter', ?)
            """,
            (
                ws,
                date_str,
                demo_tr,
                demo_tr,
                json.dumps(speakers, ensure_ascii=False),
                "复盘公司每月 9000 多元外部 AI 会员仅用 9% 的成本黑洞，并叫停 5 人外景摆拍，切换为固定机位换 5 套衣服连录 + 囤 60 条后台实测录屏。",
                json.dumps(bullets, ensure_ascii=False),
                "月花9000+开AI会员实际仅用9%（91%浪费）；停掉5人花500元外景摆拍；固定机位换5套衣服连录+囤60条长发遮领零穿帮录屏。",
                len(demo_tr),
                now_str(),
            ),
        )
        rid = int(cur_r.lastrowid)
        events = [
            {
                "recordingId": rid,
                "badge": "🎙️ 示例录音（03:20）",
                "title": "AI账号成本审计与短视频轻量化生产会",
                "summary": "揪出 9% AI 会员利用率黑洞 + 拍板固定机位轻量化高产口播流。",
                "bullets": bullets,
                "speakers": speakers,
                "charCount": len(demo_tr),
                "asrEngine": "示例预置",
            }
        ]
        conn.execute(
            "INSERT INTO daily_digests(workspace_id, date, day_summary, events_json, updated_at) VALUES(?, ?, ?, ?, ?)",
            (
                ws,
                date_str,
                "示例复盘（方便直接点选下方选题测试不同口吻/电影感 Skill 基因植入效果）：① 揪出月烧九千 AI 会员仅用 9% 浪费黑洞；② 叫停 5 人外景重工摆拍，切换固定机位换 5 件衣服 + 60 条后台录屏高产流水线。",
                json.dumps(events, ensure_ascii=False),
                now_str(),
            ),
        )

        demo_topics = [
            (
                "#001",
                "流量",
                "S",
                "账单拆穿 · 反差暴论",
                "公司每月花九千多给员工报销AI会员，月底一查后台真实消耗只用了9%",
                "公司每月花九千开AI会员，月底一查只用了9%。",
                "正在给团队批量报销各种AI工具会员、却从没查过后台真实消耗记录的老板与主管",
                "讲清楚月底查后台揪出91%额度白白浪费的真事，给出摸清清单合并共用、砍掉冗余外采工具的止损招数",
                "[00:15–01:20]",
                "各种AI会员一个月花掉九千多块，月底进后台一查实际只用了百分之九，剩下九十一全扔水里了。",
            ),
            (
                "#002",
                "人设",
                "S",
                "片场纠偏 · 降本提效",
                "当场叫停大冷天5个人花500块出去摆拍，固定机位换5件衣服加60条录屏效率翻五倍",
                "大冷天5个人花500块出去摆拍，被我当场叫停了。",
                "还在按传统MCN重工外拍方式做口播、拍一条折腾一整天的内容团队与创业老板",
                "砍掉无意义的传统外景重工摆拍，改成妆发不动换5件衣服连录口播+一次性囤够60条后台操作录屏混剪",
                "[02:05–03:10]",
                "停掉大冷天五个人花五百块外景摆拍，固定机位一次换五件衣服录口播，后台一次囤够六十条实操录屏。",
            ),
            (
                "#003",
                "变现",
                "A",
                "细节实测 · 商家算账",
                "女装换装AI最怕长发糊在西装领口穿帮，把发丝和衣领分层锁死放大两倍看真细节",
                "女装AI换装最怕长发糊衣领，放大两倍给你看细节。",
                "每月花几万寄样衣棚拍、又被普通AI换装边缘糊成一团劝退的服装档口与电商老板",
                "直击女装长发遮衣领的穿帮死穴，用放大两倍零穿帮的实测录屏算清省下寄样衣与棚拍费的真账本",
                "[02:35–03:20]",
                "长发遮衣领分层锁死，放大两倍都不穿帮，省下寄样衣和租影棚的冤枉钱。",
            ),
        ]
        for code, duty, prio, formula, title, hook, who, take, anchor, qt in demo_topics:
            conn.execute(
                """
                INSERT INTO topics(
                    workspace_id, recording_id, date, code, duty, priority, formula,
                    title, hook_3s, who_resonates, takeaway, quotes_json,
                    source_anchor, format_rec, desensitize_note, status, created_at
                ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '45-60秒口播', '隐去内部具体人名', 'candidate', ?)
                """,
                (
                    ws,
                    rid,
                    date_str,
                    code,
                    duty,
                    prio,
                    formula,
                    title,
                    hook,
                    who,
                    take,
                    json.dumps([{"file": "示例录音", "range": anchor, "text": qt}], ensure_ascii=False),
                    anchor,
                    now_str(),
                ),
            )

    set_system_setting(marker_key, True)


def ensure_workbench_starter_recording(workspace_id: str) -> None:
    """
    为全新工作区预置 1 条带「原文件名 -> AI自动重命名标题 + 客观唯一总结要点 + 不同语气Skill生成的2版逐字稿」的示范录音，
    让同事一打开就能直观看到左侧日期归档栏与「同一段录音总结不变、选不同语气 Skill 生成不同稿子」的工作台机制。
    """
    ws = sanitize_workspace_id(workspace_id)
    marker_key = f"seeded_wb_v3_{ws}"
    if get_system_setting(marker_key):
        return

    with get_conn() as conn:
        cnt = conn.execute("SELECT COUNT(*) AS c FROM recordings WHERE workspace_id = ?", (ws,)).fetchone()["c"]
        if cnt > 0:
            set_system_setting(marker_key, True)
            return

        date_str = "2026-12-18"
        demo_tr = (
            "[00:12] 今天把公司各组开的外部 AI 软件订阅账单全拉出来核对了一遍，以前谁说要用就单独批会员，一个月光订阅费花了九千二百多块。月底我进后台拉真实消耗记录一看，好几个号称天天离不开 AI 的岗位，实际额度只用了百分之九，剩下百分之九十一全白交了。后面一律摸清清单合并共用，自家工作台能解决的绝不重复采买。\n"
            "[01:40] 另外短视频拍摄这块也彻底叫停以前大冷天五个人花五百块去外景折腾一天只拍两条的老套路。现在直接在工位固定机位，一次换五件衣服连着把口播录完，后台一次性囤够六十条长发遮衣领放大两倍零穿帮的实操录屏素材，单日成片效率直接翻五倍。"
        )
        summary = "核查公司每月 9200 多元外部 AI 订阅账单，发现后台真实利用率仅 9%（91% 额度闲置浪费），拍板合并共用并砍掉重复外采；同时叫停 5 人外景重工摆拍，切换为工位固定机位换 5 套衣服连录 + 囤 60 条后台实测录屏。"
        keypoints = [
            {
                "id": "kp_1",
                "title": "月花 9200 元开 AI 会员实际仅用 9%，合并账号止住 91% 闲置浪费",
                "detail": "各组单独报销外部 AI 会员月耗九千二百多元，后台拉消耗记录实际只用了 9%，拍板合并共用、自家工作台能干的不再外采。",
            },
            {
                "id": "kp_2",
                "title": "叫停 5 人花 500 元外景摆拍，工位固定机位换 5 套衣服连录效率翻五倍",
                "detail": "停掉大冷天 5 人外景折腾一天只拍两条的重工模式，固定机位一次换 5 件衣服连录口播 + 一次囤 60 条实操录屏。",
            },
            {
                "id": "kp_3",
                "title": "女装换装实测锁死长发遮衣领细节，放大两倍零穿帮",
                "detail": "针对服装商家最怕的长发糊领口痛点，直接囤 60 条放大两倍看发丝与衣领分层的后台实测录屏。",
            },
        ]
        cur_r = conn.execute(
            """
            INSERT INTO recordings(
                workspace_id, date, title, orig_filename, source_type, duration_label,
                raw_transcript, attributed_transcript, speakers_json, summary,
                events_json, key_facts, char_count, asr_engine_used, created_at
            ) VALUES(?, ?, ?, ?, 'workflow', '03:20', ?, '', '[]', ?, ?, '', ?, 'demo_starter', ?)
            """,
            (
                ws,
                date_str,
                "AI订阅账单核查与工位轻量化拍摄复盘",
                "新录音_08.m4a",
                demo_tr,
                summary,
                json.dumps(keypoints, ensure_ascii=False),
                len(demo_tr),
                now_str(),
            ),
        )
        rid = int(cur_r.lastrowid)

        draft_a = (
            "公司一个月花九千二百多块给团队开AI会员，月底进后台一查，只用了百分之九。\n\n"
            "我跟你讲啊，今天拉完账单我真是气笑了。以前下面谁说要用AI，公司二话不说就批预算单开账号。结果真实消耗记录拉出来一看，百分之九十一的额度全扔水里了，好几个天天把AI挂嘴边的岗位，后台几乎没动过。\n\n"
            "说白了，很多公司不是缺AI工具，是把买会员当成了干活。我当场拍板，所有外部账号摸清清单合并共用，自家工作台能干的活儿，一分冤枉钱都不准再往外花。\n\n"
            "回去赶紧查查你们后台的真实消耗记录，别当那个月月交保护费的冤大头。"
        )
        draft_b = (
            "凌晨拉出后台账单的那一刻，九千二百块订阅费后面，跟着一个刺眼的数字，百分之九。\n\n"
            "办公室里几乎每个人桌上都开着最新的AI窗口，每个月报销单签得毫不犹豫。可真正翻开底层消耗记录，百分之九十一的算力安静地躺在那里，从来没有人碰过。\n\n"
            "热闹是做给别人看的，账本不会撒谎。把冗余的账号全部砍掉合并，把大冷天五个人跑外景的虚荣停掉，退回工位固定机位连录五套衣服。当工具不再拿来装点门面，效率才真正开始翻倍。"
        )
        for ver, glabel, body in (
            (1, "实战老板 · 真账本口吻", draft_a),
            (2, "电影感 · 光影独白与三幕悬念", draft_b),
        ):
            conn.execute(
                """
                INSERT INTO drafts(
                    workspace_id, recording_id, topic_id, date, duty, title, version,
                    gene_label, gene_ids_json, alt_hooks_json, body_text,
                    char_count, est_seconds, lint_hard_json, lint_warn_json,
                    auto_refined, refine_log, broll_pack_md, user_note,
                    revise_instruction, model_used, elapsed_ms, created_at
                ) VALUES(?, ?, NULL, ?, '逐字稿', ?, ?, ?, '[]', '[]', ?, ?, ?, '[]', '[]', 0, '', '', '', '', 'demo', 0, ?)
                """,
                (
                    ws,
                    rid,
                    date_str,
                    "AI订阅账单核查与工位轻量化拍摄复盘",
                    ver,
                    glabel,
                    body,
                    len(body.replace("\n", "")),
                    round(len(body.replace("\n", "")) / 4.2),
                    now_str(),
                ),
            )

    set_system_setting(marker_key, True)
