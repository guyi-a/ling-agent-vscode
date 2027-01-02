"""Resolve the configured provider model and stream function."""

from __future__ import annotations

import json
import os
import re
import sys
from dataclasses import replace
from urllib.parse import urlsplit

from ling_agent.web import (
    DEFAULT_WEB_BASE_URL,
    DEFAULT_WEB_TIMEOUT_SECONDS,
    WebClient,
)
from ling_ai.adapters.anthropic_messages import (
    create_anthropic_messages_stream,
)
from ling_ai.adapters.openai_completions import (
    create_openai_completions_stream,
)
from ling_ai.adapters.openai_responses import create_openai_responses_stream
from ling_ai.stream import StreamFunction
from ling_ai.types import Model
from ling_retrieval.embedding import OpenAIEmbedder

OPENAI_COMPLETIONS = "openai-completions"
OPENAI_RESPONSES = "openai-responses"
ANTHROPIC_MESSAGES = "anthropic-messages"
_SUPPORTED_PROTOCOLS = (OPENAI_COMPLETIONS, OPENAI_RESPONSES, ANTHROPIC_MESSAGES)

_OPENAI_DEFAULT_MODEL = "deepseek-flash"
_OPENAI_DEFAULT_BASE_URL = "https://api.deepseek.com/v1"
_ANTHROPIC_DEFAULT_MODEL = "deepseek-flash"
_ANTHROPIC_DEFAULT_BASE_URL = "https://api.deepseek.com/anthropic"

_logged_anthropic = False

MAX_API_HEADERS = 32
MAX_HEADER_NAME_CHARS = 128
MAX_HEADER_VALUE_CHARS = 4096
RESERVED_API_HEADERS = frozenset(
    {
        "authorization",
        "x-api-key",
        "api-key",
        "proxy-authorization",
    }
)
_HEADER_NAME_RE = re.compile(r"^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$")


def resolve_model_spec(
    *,
    provider: str,
    model: str,
    api: str,
    base_url: str,
    api_key: str,
    headers: dict[str, str] | None = None,
    supports_vision: bool | None = None,
) -> tuple[Model, StreamFunction]:
    """Resolve an explicit provider/model spec for session-level switching."""
    protocol = _api_protocol_for(api)
    resolved_model = model.strip()
    resolved_provider = provider.strip()
    resolved_base_url = base_url.strip() or _default_base_url(protocol)
    resolved_key = api_key.strip()
    if not resolved_model:
        raise RuntimeError("model must not be empty")
    if not resolved_provider:
        raise RuntimeError("provider must not be empty")
    if not resolved_key:
        raise RuntimeError(
            f"Missing API key for provider {resolved_provider!r}."
        )
    resolved = Model(
        id=resolved_model,
        provider=resolved_provider,
        api=protocol,
        name=resolved_model,
        base_url=resolved_base_url,
        supports_vision=supports_vision,
    )
    return resolved, _create_stream(
        protocol,
        resolved_key,
        _normalize_headers(headers),
    )


def resolve_model(
    model: Model | None,
    stream_fn: StreamFunction | None,
) -> tuple[Model, StreamFunction]:
    if stream_fn is not None:
        return (
            model
            or Model(
                id="test-model",
                provider="test",
                api=OPENAI_COMPLETIONS,
            ),
            stream_fn,
        )

    protocol = _api_protocol(model)
    api_key = _chat_api_key(protocol)
    if not api_key:
        if protocol == ANTHROPIC_MESSAGES:
            raise RuntimeError(
                "Missing API key. Set LING_API_KEY, ANTHROPIC_API_KEY, "
                "or DEEPSEEK_API_KEY."
            )
        raise RuntimeError(
            "Missing API key. Set LING_API_KEY or DEEPSEEK_API_KEY."
        )

    if model is not None:
        model = replace(model, api=protocol)

    resolved = model or Model(
        id=_env_value(
            "LING_MODEL",
            _default_model(protocol),
        ),
        provider=_env_value("LING_PROVIDER", "deepseek"),
        api=protocol,
        base_url=_env_value(
            "LING_API_BASE_URL",
            _default_base_url(protocol),
        ),
        supports_vision=_env_supports_vision(),
    )

    headers = _env_headers()
    if protocol == ANTHROPIC_MESSAGES:
        _log_anthropic_protocol()
    return resolved, _create_stream(protocol, api_key, headers)


def _env_supports_vision() -> bool | None:
    raw = os.environ.get("LING_SUPPORTS_VISION", "").strip().lower()
    if raw in ("1", "true", "yes", "on"):
        return True
    if raw in ("0", "false", "no", "off"):
        return False
    return None


def _create_stream(
    protocol: str,
    api_key: str,
    headers: dict[str, str] | None,
) -> StreamFunction:
    if protocol == ANTHROPIC_MESSAGES:
        return create_anthropic_messages_stream(
            api_key=api_key,
            headers=headers,
        )
    if protocol == OPENAI_RESPONSES:
        return create_openai_responses_stream(
            api_key=api_key,
            headers=headers,
        )
    return create_openai_completions_stream(
        api_key=api_key,
        headers=headers,
    )


def _env_headers() -> dict[str, str] | None:
    raw = os.environ.get("LING_API_HEADERS", "").strip()
    if not raw:
        return None
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise RuntimeError("LING_API_HEADERS must be valid JSON") from exc
    try:
        return _normalize_headers(parsed)
    except ValueError as exc:
        raise RuntimeError(f"LING_API_HEADERS: {exc}") from exc


def normalize_api_headers(value: object) -> dict[str, str] | None:
    """Validate provider headers; authentication headers are adapter-owned."""
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ValueError("headers must be an object of strings")
    if len(value) > MAX_API_HEADERS:
        raise ValueError(
            f"headers must contain at most {MAX_API_HEADERS} entries"
        )
    headers: dict[str, str] = {}
    for raw_key, raw_value in value.items():
        if not isinstance(raw_key, str) or not isinstance(raw_value, str):
            raise ValueError("header names and values must be strings")
        if any(ord(char) < 0x20 or ord(char) == 0x7F for char in raw_key):
            raise ValueError(f"invalid header name: {raw_key!r}")
        if any(
            (ord(char) < 0x20 and char != "\t") or ord(char) == 0x7F
            for char in raw_value
        ):
            raise ValueError(f"invalid header value for {raw_key.strip()!r}")
        key = raw_key.strip()
        text = raw_value.strip()
        if not key and not text:
            continue
        if not key or not text:
            raise ValueError("header name and value must not be empty")
        if len(key) > MAX_HEADER_NAME_CHARS or not _HEADER_NAME_RE.fullmatch(key):
            raise ValueError(f"invalid header name: {key!r}")
        lowered = key.lower()
        if lowered in RESERVED_API_HEADERS:
            raise ValueError(
                f"header {key!r} is reserved for adapter authentication"
            )
        if len(text) > MAX_HEADER_VALUE_CHARS:
            raise ValueError(f"header {key!r} value is too long")
        headers[key] = text
    return headers or None


def _normalize_headers(value: object) -> dict[str, str] | None:
    return normalize_api_headers(value)


def resolve_embedder() -> OpenAIEmbedder | None:
    """Build an embedder when semantic search is configured."""
    protocol = _api_protocol()
    model = _env_value("LING_EMBEDDING_MODEL", "")
    if not model:
        return None

    chat_base = _env_value("LING_API_BASE_URL", "")
    configured_base = _env_value("LING_EMBEDDING_BASE_URL", "")
    base_url = (
        configured_base
        if protocol == ANTHROPIC_MESSAGES
        else configured_base or chat_base
    )
    if not base_url:
        return None

    api_key = _env_value("LING_EMBEDDING_API_KEY", "")
    if not api_key and protocol != ANTHROPIC_MESSAGES:
        # Reuse the chat key only for the same OpenAI-compatible endpoint;
        # an Anthropic key must never be sent to an embeddings endpoint.
        if _same_endpoint(base_url, chat_base):
            api_key = _chat_api_key(OPENAI_COMPLETIONS)
    if not api_key:
        return None

    return OpenAIEmbedder(
        model=model,
        api_key=api_key,
        base_url=base_url,
    )


def resolve_web_client(
    model: Model,
    api_key: str | None = None,
) -> WebClient | None:
    """Build the web client for the current chat provider contract.

    Without LING_WEB_BASE_URL, the web client follows the current chat
    provider and only exists for DeepSeek endpoints. An explicitly configured
    LING_WEB_BASE_URL is an independent web configuration. An explicit
    LING_WEB_API_KEY takes precedence; otherwise a caller-supplied model key
    is used, and startup callers may fall back to the chat environment key.
    """
    protocol = _api_protocol(model)
    configured_key = _env_value("LING_WEB_API_KEY", "")
    if api_key is None:
        key = configured_key or _chat_api_key(protocol)
    else:
        key = configured_key or api_key.strip()
    if not key:
        return None

    configured = _env_value("LING_WEB_BASE_URL", "")
    base_url = configured or model.base_url or ""
    if not configured:
        if not _is_deepseek_endpoint(base_url):
            return None
        if protocol == ANTHROPIC_MESSAGES:
            base_url = _deepseek_web_root(base_url)

    timeout = _positive_float_env(
        "LING_WEB_TIMEOUT_SECONDS",
        DEFAULT_WEB_TIMEOUT_SECONDS,
    )
    return WebClient(
        api_key=key,
        base_url=base_url or DEFAULT_WEB_BASE_URL,
        timeout_seconds=timeout,
    )


def _api_protocol(model: Model | None = None) -> str:
    value = (
        model.api
        if model is not None and model.api
        else os.environ.get("LING_API_PROTOCOL", "")
    ).strip()
    value = value or OPENAI_COMPLETIONS
    return _api_protocol_for(value)


def _api_protocol_for(value: str) -> str:
    value = value.strip()
    if value not in _SUPPORTED_PROTOCOLS:
        raise RuntimeError(
            f"Unsupported LING_API_PROTOCOL: {value!r}. "
            f"Use {' or '.join(_SUPPORTED_PROTOCOLS)}."
        )
    return value


def _chat_api_key(protocol: str) -> str:
    if protocol == ANTHROPIC_MESSAGES:
        return (
            _env_value("LING_API_KEY", "")
            or _env_value("ANTHROPIC_API_KEY", "")
            or _env_value("DEEPSEEK_API_KEY", "")
        )
    return (
        _env_value("LING_API_KEY", "")
        or _env_value("DEEPSEEK_API_KEY", "")
        or _env_value("OPENAI_API_KEY", "")
    )


def _default_model(protocol: str) -> str:
    if protocol == ANTHROPIC_MESSAGES:
        return _ANTHROPIC_DEFAULT_MODEL
    return _OPENAI_DEFAULT_MODEL


def _default_base_url(protocol: str) -> str:
    if protocol == ANTHROPIC_MESSAGES:
        return _ANTHROPIC_DEFAULT_BASE_URL
    return _OPENAI_DEFAULT_BASE_URL


def _env_value(name: str, default: str) -> str:
    return os.environ.get(name, "").strip() or default


def _log_anthropic_protocol() -> None:
    global _logged_anthropic
    if _logged_anthropic:
        return
    _logged_anthropic = True
    print("Ling API protocol: anthropic-messages", file=sys.stderr)


def _same_endpoint(left: str, right: str) -> bool:
    return bool(left) and bool(right) and (
        left.rstrip("/").lower() == right.rstrip("/").lower()
    )


def _is_deepseek_endpoint(value: str) -> bool:
    try:
        host = (urlsplit(value).hostname or "").lower()
    except ValueError:
        return False
    return host == "deepseek.com" or host.endswith(".deepseek.com")


def _deepseek_web_root(value: str) -> str:
    try:
        parts = urlsplit(value)
    except ValueError:
        return DEFAULT_WEB_BASE_URL
    if not parts.scheme or not parts.netloc:
        return DEFAULT_WEB_BASE_URL
    return f"{parts.scheme}://{parts.netloc}"


def _positive_float_env(name: str, default: float) -> float:
    try:
        value = float(os.environ.get(name, str(default)))
    except ValueError:
        return default
    return value if value > 0 else default


__all__ = [
    "RESERVED_API_HEADERS",
    "normalize_api_headers",
    "resolve_embedder",
    "resolve_model",
    "resolve_model_spec",
    "resolve_web_client",
]
