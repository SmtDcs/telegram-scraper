"""Low-friction credential setup: pull Telegram/Gemini keys out of whatever the user pastes, then verify them.

Users copy from my.telegram.org or Google AI Studio in all sorts of shapes (the whole page, a
"key: value" snippet, two bare tokens). These helpers find the values so the UI can offer a single
paste box, and verify them against the real service before they are saved.
"""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass

_HASH_RE = re.compile(r"(?<![0-9a-fA-F])([0-9a-fA-F]{32})(?![0-9a-fA-F])")
_ID_LABELED_RE = re.compile(r"api[\s_-]*id\b\W{0,12}?(\d{4,12})", re.IGNORECASE)
_HASH_LABELED_RE = re.compile(r"api[\s_-]*hash\b\W{0,12}?([0-9a-fA-F]{32})(?![0-9a-fA-F])", re.IGNORECASE)
_BARE_ID_RE = re.compile(r"(?<![\d.+:/-])(\d{4,12})(?![\d.:/-])")
_GEMINI_KEY_RE = re.compile(r"\b(AIza[0-9A-Za-z_\-]{35})\b")


class CredentialError(ValueError):
    """Raised with a user-facing explanation; `code` lets the UI show a localized message."""

    def __init__(self, message: str, code: str) -> None:
        super().__init__(message)
        self.code = code


class CredentialUnreachable(ConnectionError):
    """The service could not be reached, so the values are unverified (not necessarily wrong)."""


@dataclass(frozen=True)
class TelegramApp:
    api_id: int
    api_hash: str


def parse_telegram_app(text: str) -> TelegramApp:
    """Extract api_id and api_hash from a my.telegram.org paste (labelled or bare)."""
    raw = (text or "").strip()
    if not raw:
        raise CredentialError("Paste the App api_id and App api_hash from my.telegram.org/apps.", "empty")

    m_hash = _HASH_LABELED_RE.search(raw) or _HASH_RE.search(raw)
    if not m_hash:
        raise CredentialError("No api_hash found. It is the 32-character code next to 'App api_hash'.", "no_hash")
    api_hash = m_hash.group(1).lower()

    m_id = _ID_LABELED_RE.search(raw)
    if not m_id:
        # Bare numbers: ignore digits that are part of the hash itself.
        without_hash = raw.replace(m_hash.group(1), " ")
        candidates = _BARE_ID_RE.findall(without_hash)
        if len(candidates) != 1:
            if not candidates:
                raise CredentialError("No api_id found. It is the number next to 'App api_id'.", "no_id")
            raise CredentialError(
                "Several numbers found; paste the api_id with its label, e.g. 'api_id: 1234567'.", "ambiguous_id"
            )
        id_str = candidates[0]
    else:
        id_str = m_id.group(1)
    return TelegramApp(api_id=int(id_str), api_hash=api_hash)


def parse_gemini_key(text: str) -> str:
    """Extract a Google AI Studio key (AIza...) from pasted text."""
    raw = (text or "").strip()
    m = _GEMINI_KEY_RE.search(raw)
    if m:
        return m.group(1)
    token = raw.strip("\"' ")
    if token and " " not in token and len(token) >= 30:
        return token  # future key formats: accept a single long token as-is
    raise CredentialError("No Gemini API key found. Keys from aistudio.google.com/apikey start with 'AIza'.", "no_key")


async def verify_telegram_app(app: TelegramApp, timeout: float = 20.0) -> None:
    """Check api_id/api_hash with Telegram without logging in or sending an SMS.

    `auth.exportLoginToken` (the QR-login handshake) validates the app credentials and only
    returns a short-lived token, so it has no side effects on any account.
    """
    from telethon import TelegramClient
    from telethon.errors import ApiIdInvalidError, ApiIdPublishedFloodError
    from telethon.sessions import StringSession
    from telethon.tl.functions.auth import ExportLoginTokenRequest

    client = TelegramClient(StringSession(), app.api_id, app.api_hash, receive_updates=False)
    try:
        await asyncio.wait_for(client.connect(), timeout=timeout)
        await asyncio.wait_for(
            client(ExportLoginTokenRequest(api_id=app.api_id, api_hash=app.api_hash, except_ids=[])),
            timeout=timeout,
        )
    except ApiIdInvalidError as exc:
        raise CredentialError(
            "Telegram rejected this api_id/api_hash pair. Copy both again from my.telegram.org/apps.", "tg_rejected"
        ) from exc
    except ApiIdPublishedFloodError as exc:
        raise CredentialError(
            "This api_id is publicly known and blocked by Telegram. Create your own app on my.telegram.org.", "tg_published"
        ) from exc
    except (asyncio.TimeoutError, OSError, ConnectionError) as exc:
        raise CredentialUnreachable("Could not reach Telegram to check the values. Check your connection or proxy.") from exc
    finally:
        try:
            await client.disconnect()
        except Exception:
            pass


def _verify_gemini_key_sync(key: str) -> None:
    from google import genai  # type: ignore
    from google.genai import errors as genai_errors  # type: ignore

    client = genai.Client(api_key=key)
    try:
        for _model in client.models.list(config={"page_size": 1}):
            break
    except genai_errors.ClientError as exc:
        code = getattr(exc, "code", None)
        if code in (400, 401, 403):
            raise CredentialError(
                "Google rejected this key. Create a new one at aistudio.google.com/apikey and paste it.", "google_rejected"
            ) from exc
        raise


async def verify_gemini_key(key: str, timeout: float = 20.0) -> None:
    """Make one free metadata call (list models) to confirm the key works."""
    try:
        await asyncio.wait_for(asyncio.to_thread(_verify_gemini_key_sync, key), timeout=timeout)
    except CredentialError:
        raise
    except Exception as exc:
        raise CredentialUnreachable(f"Could not reach Google to check the key: {exc}") from exc
