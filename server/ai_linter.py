#!/usr/bin/env python3
"""
五层去 AI 味静态质检器（ai_linter.py）
- 完整继承并增强 koubo-studio/scripts/ai_lint.py 的 19+ 类 AI 腔指纹检测：
  排比、层层递进、上下联对仗、关联词搭架子、破折号分号、小说神态旁白、推文导语腔、老套饭局铺垫、空洞黑话大词。
- 输出结构化硬伤（hard）与提醒（warn），供前端实时绿灯条显示及后端自动二次回炉清零调用。
"""

from __future__ import annotations

import re
from typing import Any

PATTERNS: list[tuple[str, str, str]] = [
    ("破折号(——)", r"——|--", "hard"),
    ("分号(；)", r"；", "hard"),
    ("不是A而是B", r"不是[^。！？\n]{1,28}而是", "hard"),
    ("你以为A其实B", r"你以为[^。！？\n]{1,28}(其实|实际上)", "hard"),
    ("不仅…更/还", r"(不仅|不只|不光)[^。！？\n]{1,32}(更|还|而且|甚至)", "hard"),
    ("既…又", r"既[^。！？\n]{1,22}又", "hard"),
    ("一边…一边", r"一边[^。！？\n]{1,22}一边", "hard"),
    ("与其…不如", r"与其[^。！？\n]{1,26}不如", "hard"),
    ("从…到…再到", r"从[^。！？\n]{1,16}到[^。！？\n]{1,16}再到", "hard"),
    ("首先/其次三段论", r"首先|其次|综上所述", "hard"),
    ("推文浓缩导语腔", r"为了[^。！？\n]{2,24}顺手[^。！？\n]{2,24}免得", "hard"),
    ("老套饭局铺垫", r"前两天跟[^。！？\n]{1,20}吃饭[^。！？\n]{0,30}(突然|多半会觉得)", "hard"),
    ("营销号起手连招", r"先说答案|掰开了揉碎了|今天咱们来拆解|值得注意的是|不可否认的是|换句话说|本质上是|一言以蔽之|归根结底", "hard"),
    ("小说神态旁白", r"一脸苦笑|一脸无奈|对视了一眼|差点没忍住笑|嘴角上扬|眼神里透着", "hard"),
    ("书面文绉词", r"紧锣密鼓|汗颜|与此同时|然而|因此|由此可见|悄然", "hard"),
    ("空洞互联网黑话", r"底层逻辑|核心命题|赋能|闭环|抓手|颗粒度|顶层设计|认知跃迁|复利效应|破局点|最优解", "hard"),
    ("不管是…还是", r"不管是[^。！？\n]{1,20}还是", "warn"),
    ("越…越（非越来越）", r"越(?!来越)[^。！？，\n]{1,10}，?越", "warn"),
    ("又…又", r"又[^。！？，\n]{1,12}，?又[^。！？，\n]{1,12}", "warn"),
    ("哪怕…也", r"哪怕[^。！？\n]{1,25}也", "warn"),
    ("先…再…最后", r"先[^。！？\n]{1,20}再[^。！？\n]{1,20}(最后|然后)", "warn"),
    ("三项顿号排比", r"[^、，。！？\s]{1,10}、[^、，。！？\s]{1,10}、[^、，。！？\s]{1,10}", "warn"),
]

ESCALATION_RE = re.compile(
    r"更要命的是|更离谱的是|更逗的是|更狠的是|最狠的是|更关键的是|更重要的是|这还不算|不仅如此|还有更|最绝的是"
)
SUMMARY_RE = re.compile(r"说白了|说到底|所以说|一句话")
MIRROR_HEADS = [("前", "后"), ("上", "下"), ("左", "右"), ("一个", "一个"), ("有的", "有的"), ("一边", "一边")]


def split_sentences(body: str) -> list[str]:
    parts = re.split(r"[。！？\n]+", body)
    return [p.strip() for p in parts if p.strip()]


def find_mirror_pairs(body: str) -> list[str]:
    hits = []
    for sent in split_sentences(body):
        clauses = [c.strip() for c in re.split(r"[，,]", sent) if c.strip()]
        for a, b in zip(clauses, clauses[1:]):
            if len(a) < 6 or len(b) < 6:
                continue
            close = abs(len(a) - len(b)) <= max(2, int(max(len(a), len(b)) * 0.4))
            same_edge = a[:2] == b[:2] or a[-2:] == b[-2:]
            paired = any(
                x in a[:4] and y in b[:4] and a[:4].replace(x, "") == b[:4].replace(y, "")
                for x, y in MIRROR_HEADS
            )
            if (close and same_edge) or paired:
                hits.append(f"{a}，{b}")
    return hits


def find_ordinal_parallel(body: str) -> list[str]:
    found = re.findall(r"(头一[道个条点招]|第[一二三四五][道个条点招层步])", body)
    return found if len(found) >= 2 else []


def find_same_openers(body: str) -> list[str]:
    sents = split_sentences(body)
    hits = []
    for i in range(len(sents) - 2):
        a, b, c = sents[i][:2], sents[i + 1][:2], sents[i + 2][:2]
        if len(a) == 2 and a == b == c:
            hits.append(" / ".join(s[:14] for s in sents[i : i + 3]))
    return hits


def lint_script(body_text: str, extra_taboos: list[str] | None = None) -> dict[str, Any]:
    body = (body_text or "").strip()
    hard: list[dict[str, str]] = []
    warn: list[dict[str, str]] = []

    for name, pat, level in PATTERNS:
        for m in re.finditer(pat, body):
            snippet = body[max(0, m.start() - 8) : min(len(body), m.end() + 8)].replace("\n", " ")
            entry = {"rule": name, "match": m.group(0), "snippet": f"…{snippet}…"}
            if level == "hard":
                hard.append(entry)
            else:
                warn.append(entry)

    # Personal taboo words check
    if extra_taboos:
        for word in extra_taboos:
            w = word.strip()
            if len(w) >= 2 and w in body:
                idx = body.find(w)
                snippet = body[max(0, idx - 6) : min(len(body), idx + len(w) + 6)].replace("\n", " ")
                hard.append({"rule": "个人专属禁用词", "match": w, "snippet": f"…{snippet}…"})

    esc = ESCALATION_RE.findall(body)
    if len(esc) > 1:
        hard.append({
            "rule": "层层递进升级词超标",
            "match": "、".join(esc),
            "snippet": f"全文出现 {len(esc)} 次递进词（最多允许 1 次）",
        })

    summ = SUMMARY_RE.findall(body)
    if len(summ) > 2:
        warn.append({
            "rule": "总结口头禅偏多",
            "match": "、".join(summ),
            "snippet": f"出现 {len(summ)} 次（建议控制在 1-2 次以内）",
        })

    q_count = body.count("？") + body.count("?")
    if q_count > 3:
        warn.append({
            "rule": "连环反问风险",
            "match": f"{q_count} 个问号",
            "snippet": "问号偏多，注意避免老师上课式自问自答",
        })

    for pair in find_mirror_pairs(body):
        warn.append({"rule": "疑似工整对仗句", "match": pair[:24], "snippet": pair})

    for trio in find_same_openers(body):
        warn.append({"rule": "连续三句相同起手", "match": trio[:18], "snippet": trio})

    ords = find_ordinal_parallel(body)
    if ords:
        warn.append({
            "rule": "序数排比结构",
            "match": "、".join(ords),
            "snippet": "能单点打穿尽量别列第一道/第二道",
        })

    chars = len(re.sub(r"\s+", "", body))
    # Normal Douyin spoken cadence ~ 4.3 chars/sec
    est_seconds = max(5, round(chars / 4.3)) if chars else 0
    score = max(0, 100 - len(hard) * 18 - len(warn) * 4)

    return {
        "hard": hard,
        "warn": warn,
        "hardCount": len(hard),
        "warnCount": len(warn),
        "charCount": chars,
        "estSeconds": est_seconds,
        "score": score,
        "passed": len(hard) == 0,
    }
