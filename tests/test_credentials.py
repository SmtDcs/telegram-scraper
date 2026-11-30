"""Paste-box credential setup: parsing, verification wiring and saved-app reuse."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import tgscrape.api as api_mod
from tgscrape.api import create_app
from tgscrape.config import Settings
from tgscrape.credentials import CredentialError, parse_gemini_key, parse_telegram_app

PAGE = """App configuration
App api_id:
21724
App api_hash:
3e0cb5efcd52300aec5994fdfc5bdc16
App title: harvest
Available MTProto servers
Test configuration: 149.154.167.40:443
Production configuration: 149.154.167.50:443
"""
HASH = "3e0cb5efcd52300aec5994fdfc5bdc16"


@pytest.mark.parametrize(
    "text",
    [
        PAGE,
        f"21724 {HASH}",
        f"TG_API_ID=21724\nTG_API_HASH={HASH.upper()}",
        f"api_hash: {HASH}\napi_id: 21724",
    ],
)
def test_parse_telegram_app_variants(text: str):
    app = parse_telegram_app(text)
    assert (app.api_id, app.api_hash) == (21724, HASH)


@pytest.mark.parametrize(
    "text,code",
    [("", "empty"), ("hello", "no_hash"), (HASH, "no_id"), (f"123456 654321 {HASH}", "ambiguous_id")],
)
def test_parse_telegram_app_errors(text: str, code: str):
    with pytest.raises(CredentialError) as exc:
        parse_telegram_app(text)
    assert exc.value.code == code


def test_parse_gemini_key():
    key = "AIzaSyD-abcdefghijklmnopqrstuvwxyz01234"
    assert parse_gemini_key(f"Your key: {key}  (copy)") == key
    with pytest.raises(CredentialError):
        parse_gemini_key("not a key")


def _client(tmp_path: Path) -> TestClient:
    return TestClient(create_app(custom_settings=Settings(DATA_DIR=tmp_path), auto_connect=False))


def test_account_needs_saved_app_then_reuses_it(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    calls = []

    async def fake_verify(app, timeout: float = 20.0):
        calls.append(app)

    monkeypatch.setattr(api_mod, "verify_telegram_app", fake_verify)
    with _client(tmp_path) as client:
        r = client.post("/api/accounts", json={"name": "a"})
        assert r.status_code == 400 and r.json()["detail"]["code"] == "telegram_app_missing"

        r = client.post("/api/setup/telegram-app", json={"text": PAGE})
        assert r.status_code == 200, r.text
        assert r.json()["verified"] is True and r.json()["api_id"] == 21724
        assert calls and calls[0].api_hash == HASH
        assert HASH not in r.text  # never echo the secret back

        info = client.get("/api/setup/info").json()
        assert info["telegram_app"] == {"configured": True, "api_id": 21724, "source": "saved"}

        r = client.post("/api/accounts", json={"name": "a", "phone": ""})
        assert r.status_code == 200, r.text
        assert r.json()["api_id"] == 21724


def test_telegram_app_rejected_is_not_saved(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    async def reject(app, timeout: float = 20.0):
        raise CredentialError("rejected", "tg_rejected")

    monkeypatch.setattr(api_mod, "verify_telegram_app", reject)
    with _client(tmp_path) as client:
        r = client.post("/api/setup/telegram-app", json={"text": PAGE})
        assert r.status_code == 400 and r.json()["detail"]["code"] == "tg_rejected"
        assert client.get("/api/setup/info").json()["telegram_app"]["configured"] is False


def test_first_explicit_app_becomes_default(tmp_path: Path):
    with _client(tmp_path) as client:
        r = client.post("/api/accounts", json={"name": "a", "api_id": 555, "api_hash": HASH})
        assert r.status_code == 200, r.text
        r = client.post("/api/accounts", json={"name": "b"})
        assert r.status_code == 200 and r.json()["api_id"] == 555


def test_gemini_key_paste_saves_and_selects_gemini(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    async def ok(key, timeout: float = 20.0):
        return None

    monkeypatch.setattr(api_mod, "verify_gemini_key", ok)
    key = "AIzaSyD-abcdefghijklmnopqrstuvwxyz01234"
    with _client(tmp_path) as client:
        r = client.post("/api/setup/gemini-key", json={"text": f"key: {key}"})
        assert r.status_code == 200 and r.json()["verified"] is True
        assert key not in r.text
        s = client.get("/api/settings").json()
        assert s["gemini_api_key_set"] is True and s["ai_provider"] in ("auto", "gemini")  # .env may pin a provider
        assert client.get("/api/setup/info").json()["gemini_key_set"] is True
