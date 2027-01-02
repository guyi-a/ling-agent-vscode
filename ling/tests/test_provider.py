"""Tests for provider protocol selection and endpoint guards."""

from __future__ import annotations

import os
from contextlib import contextmanager
from typing import Iterator
from unittest.mock import patch

from ling_ai.types import Model
from ling_rpc.provider import (
    ANTHROPIC_MESSAGES,
    OPENAI_COMPLETIONS,
    OPENAI_RESPONSES,
    resolve_embedder,
    normalize_api_headers,
    resolve_model,
    resolve_model_spec,
    resolve_web_client,
)

_ENV_KEYS = (
    "LING_API_KEY",
    "LING_API_HEADERS",
    "DEEPSEEK_API_KEY",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "LING_MODEL",
    "LING_API_BASE_URL",
    "LING_API_PROTOCOL",
    "LING_PROVIDER",
    "LING_SUPPORTS_VISION",
    "LING_EMBEDDING_MODEL",
    "LING_EMBEDDING_BASE_URL",
    "LING_EMBEDDING_API_KEY",
    "LING_WEB_BASE_URL",
    "LING_WEB_API_KEY",
    "LING_WEB_TIMEOUT_SECONDS",
)


@contextmanager
def _environment(**values: str) -> Iterator[None]:
    saved = {key: os.environ.get(key) for key in _ENV_KEYS}
    try:
        for key in _ENV_KEYS:
            os.environ.pop(key, None)
        os.environ.update(values)
        yield
    finally:
        for key, value in saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def _stream_source(stream) -> str:
    return stream.__code__.co_filename.replace("\\", "/")


def test_default_protocol_is_openai() -> None:
    with _environment(LING_API_KEY="key"):
        model, stream = resolve_model(None, None)

    assert model.id == "deepseek-flash"
    assert model.api == OPENAI_COMPLETIONS
    assert model.base_url == "https://api.deepseek.com/v1"
    assert "openai_completions.py" in _stream_source(stream)


def test_anthropic_protocol_defaults() -> None:
    with _environment(
        LING_API_KEY="key",
        LING_API_PROTOCOL=ANTHROPIC_MESSAGES,
    ):
        model, stream = resolve_model(None, None)

    assert model.id == "deepseek-flash"
    assert model.api == ANTHROPIC_MESSAGES
    assert model.base_url == "https://api.deepseek.com/anthropic"
    assert "anthropic_messages.py" in _stream_source(stream)


def test_openai_responses_protocol_defaults() -> None:
    with _environment(
        LING_API_KEY="key",
        LING_API_PROTOCOL=OPENAI_RESPONSES,
        LING_MODEL="gpt-6.1-sol",
        LING_API_BASE_URL="http://192.168.18.80:14000/v1",
    ):
        model, stream = resolve_model(None, None)

    assert model.id == "gpt-6.1-sol"
    assert model.api == OPENAI_RESPONSES
    assert model.base_url == "http://192.168.18.80:14000/v1"
    assert "openai_responses.py" in _stream_source(stream)


def test_explicit_model_and_env_overrides() -> None:
    with _environment(
        LING_API_KEY="key",
        LING_API_PROTOCOL=ANTHROPIC_MESSAGES,
        LING_MODEL="custom-model",
        LING_API_BASE_URL="https://example.test/anthropic",
    ):
        model, _ = resolve_model(None, None)

    assert model.id == "custom-model"
    assert model.base_url == "https://example.test/anthropic"

    explicit = Model(
        id="explicit",
        provider="test",
        api=ANTHROPIC_MESSAGES,
        base_url="https://example.test/explicit",
    )
    with _environment(LING_API_KEY="key"):
        model, stream = resolve_model(explicit, None)

    assert model.id == "explicit"
    assert model.api == ANTHROPIC_MESSAGES
    assert "anthropic_messages.py" in _stream_source(stream)


def test_explicit_model_without_api_uses_env_protocol() -> None:
    explicit = Model(id="explicit", provider="test", api="")
    with _environment(
        LING_API_KEY="key",
        LING_API_PROTOCOL=ANTHROPIC_MESSAGES,
    ):
        model, stream = resolve_model(explicit, None)

    assert model.api == ANTHROPIC_MESSAGES
    assert "anthropic_messages.py" in _stream_source(stream)


def test_invalid_protocol_raises() -> None:
    with _environment(
        LING_API_KEY="key",
        LING_API_PROTOCOL="grpc",
    ):
        try:
            resolve_model(None, None)
        except RuntimeError as exc:
            assert "grpc" in str(exc)
        else:
            raise AssertionError("invalid protocol should raise")


def test_supports_vision_env_and_explicit_spec() -> None:
    with _environment(
        LING_API_KEY="key",
        LING_SUPPORTS_VISION="0",
    ):
        model, _ = resolve_model(None, None)
    assert model.supports_vision is False

    with _environment(
        LING_API_KEY="key",
        LING_SUPPORTS_VISION="1",
    ):
        model, _ = resolve_model(None, None)
    assert model.supports_vision is True

    with _environment(LING_API_KEY="key"):
        model, _ = resolve_model(None, None)
    assert model.supports_vision is None

    resolved, _ = resolve_model_spec(
        provider="sub2api",
        model="gpt-6.3-astra",
        api=OPENAI_RESPONSES,
        base_url="http://192.168.18.80:14000/v1",
        api_key="key",
        supports_vision=False,
    )
    assert resolved.supports_vision is False


def test_anthropic_key_fallback() -> None:
    with _environment(
        ANTHROPIC_API_KEY="anthropic-key",
        LING_API_PROTOCOL=ANTHROPIC_MESSAGES,
    ):
        model, _ = resolve_model(None, None)

    assert model.api == ANTHROPIC_MESSAGES

    with _environment(
        DEEPSEEK_API_KEY="deepseek-key",
        LING_API_PROTOCOL=ANTHROPIC_MESSAGES,
    ):
        model, _ = resolve_model(None, None)

    assert model.api == ANTHROPIC_MESSAGES


def test_missing_anthropic_key_names_the_right_variable() -> None:
    with _environment(LING_API_PROTOCOL=ANTHROPIC_MESSAGES):
        try:
            resolve_model(None, None)
        except RuntimeError as exc:
            assert "ANTHROPIC_API_KEY" in str(exc)
        else:
            raise AssertionError("missing key should raise")


def test_embedding_does_not_reuse_anthropic_chat_credentials() -> None:
    with _environment(
        LING_API_KEY="chat-key",
        LING_API_PROTOCOL=ANTHROPIC_MESSAGES,
        LING_API_BASE_URL="https://api.deepseek.com/anthropic",
        LING_EMBEDDING_MODEL="text-embedding-v4",
    ):
        assert resolve_embedder() is None

    with _environment(
        LING_API_KEY="chat-key",
        LING_API_PROTOCOL=ANTHROPIC_MESSAGES,
        LING_API_BASE_URL="https://api.deepseek.com/anthropic",
        LING_EMBEDDING_MODEL="text-embedding-v4",
        LING_EMBEDDING_BASE_URL="https://dashscope.example/v1",
    ):
        assert resolve_embedder() is None

    with _environment(
        LING_API_KEY="chat-key",
        LING_API_PROTOCOL=ANTHROPIC_MESSAGES,
        LING_EMBEDDING_MODEL="text-embedding-v4",
        LING_EMBEDDING_BASE_URL="https://dashscope.example/v1",
        LING_EMBEDDING_API_KEY="embedding-key",
    ):
        assert resolve_embedder() is not None


def test_embedding_reuses_openai_chat_credentials() -> None:
    with _environment(
        LING_API_KEY="chat-key",
        LING_API_BASE_URL="https://api.deepseek.com/v1",
        LING_EMBEDDING_MODEL="text-embedding-v4",
    ):
        embedder = resolve_embedder()

    assert embedder is not None
    assert embedder.model == "text-embedding-v4"


def test_web_client_normalizes_deepseek_anthropic_base() -> None:
    model = Model(
        id="deepseek-flash",
        provider="deepseek",
        api=ANTHROPIC_MESSAGES,
        base_url="https://api.deepseek.com/anthropic",
    )
    with _environment(LING_API_KEY="key"):
        client = resolve_web_client(model)

    assert client is not None
    assert client.base_url == "https://api.deepseek.com"

    native = Model(
        id="claude",
        provider="anthropic",
        api=ANTHROPIC_MESSAGES,
        base_url="https://api.anthropic.com",
    )
    with _environment(LING_API_KEY="key"):
        assert resolve_web_client(native) is None



def test_explicit_model_spec_and_headers() -> None:
    with patch(
        "ling_rpc.provider.create_openai_responses_stream"
    ) as factory:
        factory.return_value = "responses-stream"
        model, stream = resolve_model_spec(
            provider="sub2api",
            model="gpt-6.3-astra",
            api=OPENAI_RESPONSES,
            base_url="http://192.168.18.80:14000/v1",
            api_key="sk-test",
            headers={"X-Test": " yes "},
        )

    assert stream == "responses-stream"
    assert model.id == "gpt-6.3-astra"
    assert model.provider == "sub2api"
    assert model.api == OPENAI_RESPONSES
    assert model.base_url == "http://192.168.18.80:14000/v1"
    factory.assert_called_once_with(
        api_key="sk-test",
        headers={"X-Test": "yes"},
    )


def test_env_headers_apply_to_resolved_stream() -> None:
    with _environment(
        LING_API_KEY="key",
        LING_API_HEADERS='{"X-Custom": "value"}',
    ):
        with patch(
            "ling_rpc.provider.create_openai_completions_stream"
        ) as factory:
            factory.return_value = "stream"
            _, stream = resolve_model(None, None)

    assert stream == "stream"
    factory.assert_called_once_with(
        api_key="key",
        headers={"X-Custom": "value"},
    )


def test_invalid_env_headers_raise() -> None:
    with _environment(LING_API_KEY="key", LING_API_HEADERS="{broken"):
        try:
            resolve_model(None, None)
        except RuntimeError as exc:
            assert "LING_API_HEADERS" in str(exc)
        else:
            raise AssertionError("invalid headers should raise")


def test_explicit_model_spec_requires_key() -> None:
    try:
        resolve_model_spec(
            provider="sub2api",
            model="gpt-6.3-astra",
            api=OPENAI_RESPONSES,
            base_url="https://example.test/v1",
            api_key=" ",
        )
    except RuntimeError as exc:
        assert "sub2api" in str(exc)
    else:
        raise AssertionError("missing key should raise")


def test_web_client_accepts_explicit_key() -> None:
    model = Model(
        id="gpt",
        provider="sub2api",
        api=OPENAI_RESPONSES,
        base_url="https://api.deepseek.com/v1",
    )
    with _environment():
        client = resolve_web_client(model, api_key="explicit-key")
    assert client is not None
    assert client.api_key == "explicit-key"


def test_web_client_follows_explicit_provider_contract() -> None:
    deepseek = Model(
        id="deepseek-flash",
        provider="deepseek",
        api=OPENAI_COMPLETIONS,
        base_url="https://api.deepseek.com/v1",
    )
    other = Model(
        id="gpt-6.3-astra",
        provider="sub2api",
        api=OPENAI_RESPONSES,
        base_url="http://192.168.18.80:14000/v1",
    )
    with _environment(LING_API_KEY="old-env-key"):
        explicit = resolve_web_client(deepseek, api_key="new-provider-key")
        assert explicit is not None
        assert explicit.api_key == "new-provider-key"
        assert explicit.base_url == "https://api.deepseek.com/v1"
        assert resolve_web_client(other, api_key="sub-key") is None

    with _environment(
        LING_API_KEY="old-env-key",
        LING_WEB_BASE_URL="https://web.example.test/v1",
        LING_WEB_API_KEY="web-key",
    ):
        independent = resolve_web_client(other, api_key="sub-key")
        assert independent is not None
        assert independent.api_key == "web-key"
        assert independent.base_url == "https://web.example.test/v1"

    with _environment(
        LING_API_KEY="old-env-key",
        LING_WEB_BASE_URL="https://web.example.test/v1",
    ):
        fallback = resolve_web_client(other, api_key="sub-key")
        assert fallback is not None
        assert fallback.api_key == "sub-key"


def test_api_headers_validation_rejects_reserved_and_unbounded_values() -> None:
    assert normalize_api_headers({"X-Trace": " yes "}) == {"X-Trace": "yes"}
    for invalid in (
        {"Authorization": "Bearer override"},
        {"authorization": "Bearer override"},
        {"X-Api-Key": "override"},
        {"Bad Header": "value"},
        {"X-Bad\n": "value"},
        {"X-Bad": "line1\nline2"},
        {"X-Bad": 123},
        {f"X-{index}": "value" for index in range(33)},
        {"X-Large": "x" * 4097},
    ):
        try:
            normalize_api_headers(invalid)
        except ValueError:
            continue
        raise AssertionError(f"invalid headers accepted: {invalid!r}")

if __name__ == "__main__":
    test_default_protocol_is_openai()
    test_anthropic_protocol_defaults()
    test_openai_responses_protocol_defaults()
    test_explicit_model_and_env_overrides()
    test_explicit_model_without_api_uses_env_protocol()
    test_invalid_protocol_raises()
    test_anthropic_key_fallback()
    test_missing_anthropic_key_names_the_right_variable()
    test_embedding_does_not_reuse_anthropic_chat_credentials()
    test_embedding_reuses_openai_chat_credentials()
    test_web_client_normalizes_deepseek_anthropic_base()
    test_explicit_model_spec_and_headers()
    test_env_headers_apply_to_resolved_stream()
    test_invalid_env_headers_raise()
    test_explicit_model_spec_requires_key()
    test_web_client_accepts_explicit_key()
    test_web_client_follows_explicit_provider_contract()
    test_api_headers_validation_rejects_reserved_and_unbounded_values()
    print("all tests passed")
