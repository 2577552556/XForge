"""Real HTTP connectivity & smoke testing for configured AI Providers and AI Models."""
from __future__ import annotations

import time
from typing import Any

import httpx


def _make_client(proxy_url: str, timeout_s: int) -> httpx.AsyncClient:
    kwargs: dict[str, Any] = {"timeout": float(timeout_s or 20)}
    if proxy_url:
        kwargs["proxy"] = proxy_url
    return httpx.AsyncClient(**kwargs)


async def test_ai_provider(provider: dict[str, Any]) -> tuple[bool, str, list[str]]:
    ptype = provider.get("provider_type", "openai_compatible")
    base_url = (provider.get("base_url") or "").rstrip("/")
    api_key = provider.get("api_key") or ""
    proxy_url = (provider.get("proxy_url") or "").strip()
    timeout_s = int(provider.get("timeout_s") or 20)

    if not base_url:
        return False, "Base URL 为空", []

    headers: dict[str, str] = {}
    url = f"{base_url}/models"
    if ptype == "anthropic":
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
            return False, f"HTTP {resp.status_code} ({ms}ms): {resp.text[:200]}", []
        discovered: list[str] = []
        try:
            data = resp.json()
            if isinstance(data, dict) and isinstance(data.get("data"), list):
                discovered = [str(m.get("id")) for m in data["data"] if isinstance(m, dict) and m.get("id")][:50]
            elif isinstance(data, dict) and isinstance(data.get("models"), list):
                discovered = [str(m.get("name")) for m in data["models"] if isinstance(m, dict) and m.get("name")][:50]
        except Exception:
            pass
        msg = f"连通成功 (HTTP {resp.status_code}, {ms}ms)" + (f"，发现 {len(discovered)} 个模型" if discovered else "")
        return True, msg, discovered
    except Exception as exc:
        return False, f"请求失败：{exc}", []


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
                    f"{base_url}/messages",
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
