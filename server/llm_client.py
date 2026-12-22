#!/usr/bin/env python3
"""
统一大模型网关客户端（llm_client.py）
- 同时兼容 OpenAI 格式中转站（toapis.cn / OpenRouter / NewAPI / DeepSeek 等）与 Google Gemini 官方 API。
- 支持同步调用、SSE 实时流式生成、鲁棒 JSON 结构化解析与模型列表探测。
"""

from __future__ import annotations

import json
import re
import ssl
import time
import urllib.error
import urllib.request
from typing import Any, Generator


def normalize_base_url(base_url: str) -> str:
    b = (base_url or "").strip()
    if "/dashboard" in b:
        b = b.split("/dashboard")[0]
    return b.rstrip("/")


def resolve_provider(provider: str, base_url: str, model: str, api_key: str) -> str:
    b = (base_url or "").lower()
    m = (model or "").lower()
    k = (api_key or "").strip()
    is_google_official = (not b) or ("generativelanguage.googleapis.com" in b)
    if provider == "gemini" and not is_google_official:
        if b.endswith("/v1") or re.search(r"/v\d+$", b) or k.startswith("sk-") or any(
            m.startswith(p) for p in ("claude", "gpt", "deepseek", "doubao", "seed", "ep-", "o1", "o3", "o4", "qwen")
        ):
            return "openai_compat"
    if is_google_official and provider != "gemini" and not k.startswith("sk-"):
        return "gemini"
    return provider or "openai_compat"


def build_openai_chat_url(base_url: str) -> str:
    root = normalize_base_url(base_url) or "https://openrouter.ai/api/v1"
    if root.endswith("/chat/completions"):
        return root
    if root.endswith("/v1") or re.search(r"/v\d+$", root):
        return f"{root}/chat/completions"
    return f"{root}/v1/chat/completions"


def strip_zero_width(text: str) -> str:
    return re.sub(r"[\u200b\u200c\u200d\u2060\ufeff]+", "", text or "")


def call_llm(
    cfg: dict[str, Any],
    system_prompt: str,
    user_prompt: str,
    model_override: str | None = None,
    temperature: float | None = None,
    timeout: int = 130,
) -> tuple[str, str, int]:
    """同步请求大模型，返回 (text, model_label, elapsed_ms)。"""
    api_key = (cfg.get("apiKey") or "").strip()
    model = (model_override or cfg.get("model") or "").strip()
    base_url = normalize_base_url(cfg.get("baseUrl") or "")
    provider = resolve_provider(cfg.get("provider", "openai_compat"), base_url, model, api_key)
    temp = float(cfg.get("temperature", 0.68) if temperature is None else temperature)

    if not api_key:
        raise ValueError("系统尚未配置大模型 API Key，请由管理员在「团队与模型中台」填写。")
    if not model:
        raise ValueError("系统尚未配置模型名称。")

    t0 = time.monotonic()
    ctx = ssl.create_default_context()

    if provider == "gemini":
        g_root = base_url or "https://generativelanguage.googleapis.com"
        url = f"{g_root}/v1beta/models/{model}:generateContent?key={api_key}"
        payload = {
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
            "generationConfig": {"temperature": temp},
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json", "User-Agent": "KouboStudioEnterprise/1.0"},
            method="POST",
        )
    else:
        url = build_openai_chat_url(base_url)
        payload = {
            "model": model,
            "temperature": temp,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {api_key}",
                "User-Agent": "KouboStudioEnterprise/1.0",
            },
            method="POST",
        )

    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            data = json.loads(raw)
    except urllib.error.HTTPError as e:
        err_body = ""
        try:
            err_body = e.read().decode("utf-8", errors="replace")[:400]
        except Exception:
            pass
        hint = ""
        if e.code in (401, 403):
            hint = "（API Key 无效、余额不足或权限受限）"
        elif e.code == 404:
            hint = "（模型名不存在或 Base URL 路径有误）"
        elif e.code == 429:
            hint = "（触发限流或并发上限，请稍后重试）"
        raise RuntimeError(f"模型接口 HTTP {e.code}{hint}：{err_body}") from e
    except urllib.error.URLError as e:
        raise RuntimeError(f"无法连接模型网关（请检查网络或 Base URL）：{e.reason}") from e

    elapsed_ms = int((time.monotonic() - t0) * 1000)

    if provider == "gemini":
        cands = data.get("candidates") or []
        if not cands:
            raise RuntimeError(f"Gemini 未返回候选内容：{json.dumps(data, ensure_ascii=False)[:300]}")
        parts = (cands[0].get("content") or {}).get("parts") or []
        text = "\n".join(p.get("text", "") for p in parts if isinstance(p, dict) and p.get("text")).strip()
    else:
        choices = data.get("choices") or []
        if not choices:
            raise RuntimeError(f"模型接口未返回 choices：{json.dumps(data, ensure_ascii=False)[:300]}")
        msg = choices[0].get("message") or {}
        content = msg.get("content", "")
        if isinstance(content, list):
            text = "\n".join(x.get("text", "") for x in content if isinstance(x, dict)).strip()
        else:
            text = str(content).strip()

    text = strip_zero_width(text).strip()
    if not text:
        raise RuntimeError("模型返回了空内容，请重试。")
    return text, f"{provider}/{model}", elapsed_ms


def stream_llm(
    cfg: dict[str, Any],
    system_prompt: str,
    user_prompt: str,
    model_override: str | None = None,
    temperature: float | None = None,
    timeout: int = 130,
) -> Generator[str, None, tuple[str, str, int]]:
    """流式输出文本增量，最终 return (full_text, model_label, elapsed_ms)。"""
    api_key = (cfg.get("apiKey") or "").strip()
    model = (model_override or cfg.get("model") or "").strip()
    base_url = normalize_base_url(cfg.get("baseUrl") or "")
    provider = resolve_provider(cfg.get("provider", "openai_compat"), base_url, model, api_key)
    temp = float(cfg.get("temperature", 0.68) if temperature is None else temperature)

    if not api_key:
        raise ValueError("系统尚未配置大模型 API Key，请由管理员在「团队与模型中台」填写。")
    if not model:
        raise ValueError("系统尚未配置模型名称。")

    if provider == "gemini":
        text, label, ms = call_llm(cfg, system_prompt, user_prompt, model_override=model, temperature=temp, timeout=timeout)
        yield text
        return text, label, ms

    url = build_openai_chat_url(base_url)
    t0 = time.monotonic()
    ctx = ssl.create_default_context()
    body = {
        "model": model,
        "temperature": temp,
        "stream": True,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }

    req = urllib.request.Request(
        url,
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "KouboStudioEnterprise/1.0",
        },
        method="POST",
    )

    try:
        resp = urllib.request.urlopen(req, timeout=timeout, context=ctx)
    except urllib.error.HTTPError as e:
        err_body = ""
        try:
            err_body = e.read().decode("utf-8", errors="replace")[:400]
        except Exception:
            pass
        if e.code in (401, 403, 404) and ("model_not_found" in err_body or "权限" in err_body or e.code == 404):
            raise RuntimeError(
                f"当前网关未开通模型「{model}」或无访问权限（HTTP {e.code}），请在右上角「设置」中为该引擎配置可用模型 ID 或专属 API Key。"
            ) from e
        raise RuntimeError(f"模型流式接口 HTTP {e.code}：{err_body}") from e
    except urllib.error.URLError as e:
        raise RuntimeError(f"无法连接模型网关：{e.reason}") from e

    parts: list[str] = []
    raw_non_sse_lines: list[str] = []
    with resp:
        for raw in resp:
            line = raw.decode("utf-8", errors="replace").strip()
            if not line:
                continue
            if not line.startswith("data:"):
                raw_non_sse_lines.append(line)
                continue
            payload = line[5:].strip()
            if payload == "[DONE]":
                break
            try:
                obj = json.loads(payload)
                delta = ((obj.get("choices") or [{}])[0].get("delta") or {}).get("content") or ""
                delta = strip_zero_width(delta)
                if delta:
                    parts.append(delta)
                    yield delta
            except Exception:
                continue

    # Fallback if an upstream relay returned non-streaming JSON despite stream=True
    if not parts and raw_non_sse_lines:
        try:
            joined = "\n".join(raw_non_sse_lines)
            obj = json.loads(joined)
            content = ((obj.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
            content = strip_zero_width(str(content)).strip()
            if content:
                parts.append(content)
                yield content
        except Exception:
            pass

    elapsed_ms = int((time.monotonic() - t0) * 1000)
    full_text = "".join(parts).strip()
    if not full_text:
        raise RuntimeError("模型未返回有效文本，请重试。")
    return full_text, f"{provider}/{model}", elapsed_ms


def list_remote_models(base_url: str, api_key: str) -> list[str]:
    base = normalize_base_url(base_url)
    if not base or not api_key:
        return []
    url = base + ("/models" if (base.endswith("/v1") or re.search(r"/v\d+$", base)) else "/v1/models")
    req = urllib.request.Request(
        url,
        headers={"Authorization": f"Bearer {api_key}", "User-Agent": "KouboStudioEnterprise/1.0"},
    )
    with urllib.request.urlopen(req, timeout=10, context=ssl.create_default_context()) as resp:
        data = json.loads(resp.read().decode("utf-8", errors="replace"))
    models = [x.get("id", "") for x in (data.get("data") or []) if isinstance(x, dict) and x.get("id")]
    return sorted(set(models))


def extract_json_block(text: str) -> Any:
    """从大模型返回文本中稳健提取 JSON 对象或数组。"""
    cleaned = strip_zero_width(text).strip()
    fenced = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned, re.I)
    if fenced:
        candidate = fenced.group(1).strip()
        try:
            return json.loads(candidate)
        except Exception:
            cleaned = candidate

    try:
        return json.loads(cleaned)
    except Exception:
        pass

    # Find outermost {...} or [...]
    first_brace = cleaned.find("{")
    first_bracket = cleaned.find("[")
    starts = [i for i in (first_brace, first_bracket) if i != -1]
    if not starts:
        raise ValueError("模型未返回可解析的 JSON 结构")
    start = min(starts)
    end_char = "}" if cleaned[start] == "{" else "]"
    end = cleaned.rfind(end_char)
    if end == -1 or end <= start:
        raise ValueError("JSON 结构不完整")
    snippet = cleaned[start : end + 1]
    # Remove trailing commas before } or ]
    snippet_fixed = re.sub(r",\s*([}\]])", r"\1", snippet)
    return json.loads(snippet_fixed)
