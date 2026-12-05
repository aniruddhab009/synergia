"""One client for every OpenAI-compatible provider (OpenRouter, xAI, Groq, DeepSeek, Gemini).

Keys come from the environment or a local .env file; they are never written to run records.
"""
from __future__ import annotations

import json
import os
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

from synergia import CONFIG_DIR, REPO_ROOT


def load_dotenv(path: Path = REPO_ROOT / ".env") -> None:
    """Minimal .env reader: KEY=VALUE lines; existing environment variables win."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        if v.strip():
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


@dataclass(frozen=True)
class Provider:
    name: str
    base_url: str
    key_env: str
    model: str
    json_mode: bool = True


def load_provider(name: str | None = None, model: str | None = None) -> Provider:
    cfg = yaml.safe_load((CONFIG_DIR / "llm.yaml").read_text(encoding="utf-8"))
    name = name or cfg["default_dev"]
    if name not in cfg["providers"]:
        raise KeyError(f"unknown provider {name!r}; choose from {sorted(cfg['providers'])}")
    p = cfg["providers"][name]
    return Provider(name, p["base_url"], p["key_env"], model or p.get("model", ""), bool(p.get("json_mode", True)))


class LLMClient:
    def __init__(self, provider: Provider, client: Any = None, timeout: float = 60.0):
        self.provider = provider
        if client is None:
            load_dotenv()
            key = os.environ.get(provider.key_env, "")
            if not key:
                raise RuntimeError(f"set {provider.key_env} in the environment or in .env")
            from openai import OpenAI
            client = OpenAI(base_url=provider.base_url, api_key=key, timeout=timeout, max_retries=2)
        self._client = client

    def list_models(self) -> list[str]:
        return sorted(m.id for m in self._client.models.list())

    def complete_json(self, system: str, user: str) -> tuple[dict | None, dict]:
        """Returns (parsed JSON or None, record). The record is safe to store (no key)."""
        if not self.provider.model:
            raise RuntimeError(f"no model set for provider {self.provider.name}; see configs/llm.yaml")
        messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
        kwargs: dict[str, Any] = {"model": self.provider.model, "messages": messages, "temperature": 0}
        if self.provider.json_mode:
            kwargs["response_format"] = {"type": "json_object"}
        t0 = time.perf_counter()
        try:
            resp = self._client.chat.completions.create(**kwargs)
        except Exception as ex:                      # some free models reject response_format
            if "response_format" not in kwargs or "response_format" not in str(ex).lower():
                raise
            kwargs.pop("response_format")
            resp = self._client.chat.completions.create(**kwargs)
        text = resp.choices[0].message.content or ""
        usage = getattr(resp, "usage", None)
        record = {
            "provider": self.provider.name, "base_url": self.provider.base_url,
            "model": getattr(resp, "model", self.provider.model), "request": kwargs | {"messages": messages},
            "response_text": text, "latency_s": round(time.perf_counter() - t0, 3),
            "usage": usage.model_dump() if hasattr(usage, "model_dump") else None,
        }
        return extract_json(text), record


def extract_json(text: str) -> dict | None:
    """Parse the first JSON object in the text (tolerates ```json fences and chatter)."""
    try:
        obj = json.loads(text)
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        pass
    m = re.search(r"\{.*\}", text, re.DOTALL)
    if not m:
        return None
    try:
        obj = json.loads(m.group(0))
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        return None
