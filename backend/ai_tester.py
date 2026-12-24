"""Real HTTP connectivity, live model discovery, and smoke testing for AI Providers and Models."""
from __future__ import annotations

import time
from typing import Any

import httpx

# Built-in common AI provider presets (strictly official API endpoints; user supplies real API key)
BUILTIN_PROVIDER_PRESETS: list[dict[str, Any]] = [
    {
        "key": "openai",
        "name": "OpenAI",
        "provider_type": "openai_compatible",
        "base_url": "https://api.openai.com/v1",
        "timeout_s": 30,
        "notes": "OpenAI 官方接口（支持自动检测可用模型）",
        "key_hint": "sk-proj-...",
        "example_models": ["gpt-5", "o3", "gpt-4.1"],
    },
    {
        "key": "anthropic",
        "name": "Anthropic (Claude)",
        "provider_type": "anthropic",
        "base_url": "https://api.anthropic.com/v1",
        "timeout_s": 30,
        "notes": "Anthropic 官方 Messages API（支持 /v1/models 检测）",
        "key_hint": "sk-ant-...",
        "example_models": ["claude-sonnet-4-5", "claude-opus-4-1"],
    },
    {
        "key": "gemini",
        "name": "Google Gemini",
        "provider_type": "gemini",
        "base_url": "https://generativelanguage.googleapis.com/v1beta",
        "timeout_s": 30,
        "notes": "Google AI Studio Gemini API（支持自动检测可用模型与上下文上限）",
        "key_hint": "AIza...",
        "example_models": ["gemini-2.5-pro", "gemini-2.5-flash"],
    },
    {
        "key": "deepseek",
        "name": "DeepSeek",
        "provider_type": "openai_compatible",
        "base_url": "https://api.deepseek.com/v1",
        "timeout_s": 30,
        "notes": "DeepSeek 官方 OpenAI 兼容接口（deepseek-chat / deepseek-reasoner）",
        "key_hint": "sk-...",
        "example_models": ["deepseek-chat", "deepseek-reasoner"],
    },
    {
        "key": "moonshot",
        "name": "Moonshot / Kimi",
        "provider_type": "openai_compatible",
        "base_url": "https://api.moonshot.cn/v1",
        "timeout_s": 30,
        "notes": "月之暗面 Kimi 官方 API（支持 kimi-k2 等模型自动检测）",
        "key_hint": "sk-...",
        "example_models": ["kimi-k2-0905-preview", "kimi-k2-thinking"],
    },
    {
        "key": "zhipu",
        "name": "智谱 GLM (BigModel)",
        "provider_type": "openai_compatible",
        "base_url": "https://open.bigmodel.cn/api/paas/v4",
        "timeout_s": 30,
        "notes": "智谱开放平台 OpenAI 兼容接口",
        "key_hint": "...",
        "example_models": ["glm-4.5", "glm-4.5-air"],
    },
    {
        "key": "dashscope",
        "name": "阿里云百炼 (DashScope)",
        "provider_type": "openai_compatible",
        "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "timeout_s": 30,
        "notes": "阿里云百炼 OpenAI 兼容模式（Qwen3 / Qwen-Coder 系列）",
        "key_hint": "sk-...",
        "example_models": ["qwen3-coder-plus", "qwen-max"],
    },
    {
        "key": "volcengine",
        "name": "火山引擎方舟 (Ark)",
        "provider_type": "openai_compatible",
        "base_url": "https://ark.cn-beijing.volces.com/api/v3",
        "timeout_s": 30,
        "notes": "火山方舟 OpenAI 兼容接口（可使用模型名或推理接入点 ep-...）",
        "key_hint": "...",
        "example_models": ["doubao-seed-1-6-250615", "deepseek-r1-250528"],
    },
    {
        "key": "openrouter",
        "name": "OpenRouter",
        "provider_type": "openai_compatible",
        "base_url": "https://openrouter.ai/api/v1",
        "timeout_s": 30,
        "notes": "OpenRouter 聚合路由（自动发现全量可用模型及上下文长度）",
        "key_hint": "sk-or-v1-...",
        "example_models": ["anthropic/claude-sonnet-4", "openai/o3"],
    },
    {
        "key": "siliconflow",
        "name": "硅基流动 (SiliconFlow)",
        "provider_type": "openai_compatible",
        "base_url": "https://api.siliconflow.cn/v1",
        "timeout_s": 30,
        "notes": "硅基流动 OpenAI 兼容托管推理平台",
        "key_hint": "sk-...",
        "example_models": ["deepseek-ai/DeepSeek-V3", "Qwen/Qwen3-Coder-480B-A35B-Instruct"],
    },
    {
        "key": "local_xengine",
        "name": "本地 XEngine / vLLM / Ollama",
        "provider_type": "local_xengine",
        "base_url": "http://127.0.0.1:8000/v1",
        "timeout_s": 30,
        "notes": "内网自建 OpenAI 兼容推理服务（API Key 可留空）",
        "key_hint": "可选留空",
        "example_models": [],
    },
]


def _make_client(proxy_url: str, timeout_s: int) -> httpx.AsyncClient:
    kwargs: dict[str, Any] = {"timeout": float(timeout_s or 20)}
    if proxy_url:
        kwargs["proxy"] = proxy_url
    return httpx.AsyncClient(**kwargs)


def _infer_capabilities(model_id: str) -> list[str]:
    low = (model_id or "").lower()
    caps: list[str] = []
    if any(k in low for k in ("coder", "codex", "claude", "gpt-5", "gpt-4.1", "deepseek", "kimi", "gemini-2.5")):
        caps.append("coding")
    if any(k in low for k in ("reason", "think", "r1", "o1", "o3", "o4", "opus", "pro", "kimi-k2")):
        caps.append("reasoning")
    if any(k in low for k in ("vision", "vl", "4o", "gemini", "claude", "gpt-5")):
        caps.append("analysis")
    return caps or ["general"]


def _anthropic_endpoint(base_url: str, suffix: str) -> str:
    b = base_url.rstrip("/")
    if b.endswith("/v1"):
        return f"{b}/{suffix.lstrip('/')}"
    return f"{b}/v1/{suffix.lstrip('/')}"


async def discover_provider_models(provider: dict[str, Any]) -> tuple[bool, int | None, str, list[dict[str, Any]]]:
    """Live-query the provider's model listing endpoint and return structured discovered models."""
    ptype = provider.get("provider_type", "openai_compatible")
    base_url = (provider.get("base_url") or "").rstrip("/")
    api_key = provider.get("api_key") or ""
    proxy_url = (provider.get("proxy_url") or "").strip()
    timeout_s = int(provider.get("timeout_s") or 20)

    if not base_url:
        return False, None, "Base URL 为空", []

    headers: dict[str, str] = {}
    url = f"{base_url}/models"
    if ptype == "anthropic":
        url = _anthropic_endpoint(base_url, "models")
        if api_key:
            headers["x-api-key"] = api_key
        headers["anthropic-version"] = "2023-06-01"
    elif ptype == "gemini":
        url = f"{base_url}/models?key={api_key}" if api_key else f"{base_url}/models"
    else:
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

    t0 = time.perf_counter()
    try:
        async with _make_client(proxy_url, timeout_s) as client:
            resp = await client.get(url, headers=headers)
        ms = int((time.perf_counter() - t0) * 1000)
        if resp.status_code >= 400:
            return False, ms, f"HTTP {resp.status_code} ({ms}ms): {resp.text[:220]}", []

        items: list[dict[str, Any]] = []
        try:
            data = resp.json()
        except Exception:
            return True, ms, f"连通成功 (HTTP {resp.status_code}, {ms}ms)，但接口未返回标准 JSON 模型列表", []

        if isinstance(data, dict) and isinstance(data.get("data"), list):
            for m in data["data"]:
                if not isinstance(m, dict) or not m.get("id"):
                    continue
                mid = str(m["id"]).strip()
                ctx_len = m.get("context_length") or m.get("max_model_len") or m.get("max_context_length")
                if not ctx_len and isinstance(m.get("top_provider"), dict):
                    ctx_len = m["top_provider"].get("context_length")
                items.append({
                    "model_id": mid,
                    "display_name": str(m.get("display_name") or m.get("name") or mid),
                    "owned_by": str(m.get("owned_by") or ""),
                    "context_length": int(ctx_len) if isinstance(ctx_len, (int, float)) and ctx_len >= 512 else None,
                    "capabilities": _infer_capabilities(mid),
                })
        elif isinstance(data, dict) and isinstance(data.get("models"), list):
            for m in data["models"]:
                if not isinstance(m, dict) or not m.get("name"):
                    continue
                raw_name = str(m["name"]).strip()
                mid = raw_name[7:] if raw_name.startswith("models/") else raw_name
                methods = m.get("supportedGenerationMethods") or []
                if methods and "generateContent" not in methods:
                    continue
                ctx_len = m.get("inputTokenLimit")
                items.append({
                    "model_id": mid,
                    "display_name": str(m.get("displayName") or mid),
                    "owned_by": "google",
                    "context_length": int(ctx_len) if isinstance(ctx_len, (int, float)) and ctx_len >= 512 else None,
                    "capabilities": _infer_capabilities(mid),
                })

        # Deduplicate while preserving order
        seen: set[str] = set()
        deduped: list[dict[str, Any]] = []
        for it in items:
            if it["model_id"] not in seen:
                seen.add(it["model_id"])
                deduped.append(it)

        msg = f"连通成功 (HTTP {resp.status_code}, {ms}ms)" + (f"，检测到 {len(deduped)} 个可用模型" if deduped else "，未返回模型列表")
        return True, ms, msg, deduped
    except Exception as exc:
        return False, None, f"请求失败：{exc}", []


async def test_ai_provider(provider: dict[str, Any]) -> tuple[bool, str, list[str]]:
    ok, _ms, msg, models = await discover_provider_models(provider)
    return ok, msg, [m["model_id"] for m in models[:100]]


async def test_ai_model(provider: dict[str, Any], model: dict[str, Any]) -> tuple[bool, int | None, str]:
    ptype = provider.get("provider_type", "openai_compatible")
    base_url = (provider.get("base_url") or "").rstrip("/")
    api_key = provider.get("api_key") or ""
    proxy_url = (provider.get("proxy_url") or "").strip()
    timeout_s = int(provider.get("timeout_s") or 30)
    model_id = model["model_id"]

    t0 = time.perf_counter()
    try:
        async with _make_client(proxy_url, timeout_s) as client:
            if ptype == "anthropic":
                resp = await client.post(
                    _anthropic_endpoint(base_url, "messages"),
                    headers={
                        "x-api-key": api_key,
                        "anthropic-version": "2023-06-01",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": model_id,
                        "max_tokens": 16,
                        "messages": [{"role": "user", "content": "Reply with OK"}],
                    },
                )
            elif ptype == "gemini":
                url = f"{base_url}/models/{model_id}:generateContent" + (f"?key={api_key}" if api_key else "")
                resp = await client.post(
                    url,
                    headers={"Content-Type": "application/json"},
                    json={"contents": [{"parts": [{"text": "Reply with OK"}]}]},
                )
            else:
                headers = {"Content-Type": "application/json"}
                if api_key:
                    headers["Authorization"] = f"Bearer {api_key}"
                resp = await client.post(
                    f"{base_url}/chat/completions",
                    headers=headers,
                    json={
                        "model": model_id,
                        "messages": [{"role": "user", "content": "Reply with OK"}],
                        "max_tokens": 16,
                        "temperature": 0,
                    },
                )
        ms = int((time.perf_counter() - t0) * 1000)
        if resp.status_code >= 400:
            return False, ms, f"HTTP {resp.status_code}: {resp.text[:220]}"
        excerpt = ""
        try:
            d = resp.json()
            if "choices" in d and d["choices"]:
                excerpt = str(d["choices"][0].get("message", {}).get("content", ""))[:60]
            elif "content" in d and isinstance(d["content"], list) and d["content"]:
                excerpt = str(d["content"][0].get("text", ""))[:60]
            elif "candidates" in d and d["candidates"]:
                excerpt = str(d["candidates"][0]["content"]["parts"][0].get("text", ""))[:60]
        except Exception:
            pass
        return True, ms, f"测通成功 ({ms}ms)" + (f" · 回复：{excerpt.strip()}" if excerpt.strip() else "")
    except Exception as exc:
        return False, None, f"请求失败：{exc}"
