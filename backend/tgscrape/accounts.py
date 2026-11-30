"""Multi-account Telethon MTProto client manager (Phone+OTP+2FA, QR Login, Proxy, Safety, Health)."""

from __future__ import annotations

import asyncio
import base64
import inspect
import io
import json
import logging
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

import qrcode
from telethon import TelegramClient
from telethon.errors import (
    AuthKeyDuplicatedError,
    AuthKeyUnregisteredError,
    FloodWaitError,
    FrozenMethodInvalidError,
    PasswordHashInvalidError,
    PeerFloodError,
    PhoneCodeExpiredError,
    PhoneCodeInvalidError,
    RPCError,
    SessionPasswordNeededError,
    SessionRevokedError,
    UserDeactivatedBanError,
)
from telethon.sessions import SQLiteSession, StringSession
from telethon.tl.types import Channel, Chat, User

from .config import Settings
from .db import Database
from .security import (
    SessionLock,
    build_neutral_client_profile,
    ensure_private_dir,
    ensure_private_file,
    mask_proxy_url,
    parse_proxy_url,
    sanitize_filename,
)

logger = logging.getLogger("tgscrape.accounts")


class AccountSafetyError(RuntimeError):
    """Raised when an account hits a freeze, ban, spam block, or revoked/duplicated session."""

    def __init__(
        self,
        message: str,
        code: str = "ACCOUNT_SAFETY",
        account_id: int = 0,
        quarantined: bool = True,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.account_id = int(account_id)
        self.quarantined = bool(quarantined)


class FloodWaitExceededError(RuntimeError):
    """Raised when an account is in active FloodWait cooldown or hits a FloodWait exceeding safe limits."""

    def __init__(
        self,
        seconds: int,
        account_id: int = 0,
        until_iso: str = "",
        message: str | None = None,
    ) -> None:
        self.seconds = int(seconds)
        self.account_id = int(account_id)
        self.until_iso = until_iso
        msg = message or (
            f"Telegram FloodWait ({self.seconds}s) active for account #{self.account_id}"
            + (f" until {self.until_iso}" if self.until_iso else "")
        )
        super().__init__(msg)


def _parse_iso_utc(raw: str | None) -> datetime | None:
    if not raw or not str(raw).strip():
        return None
    try:
        dt = datetime.fromisoformat(str(raw).strip())
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except ValueError:
        return None


def _parse_client_profile(raw: str | None) -> dict[str, str]:
    if raw:
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict) and parsed.get("device_model") and parsed.get("app_version"):
                return {str(k): str(v) for k, v in parsed.items() if v is not None}
        except Exception:
            pass
    return build_neutral_client_profile()


@dataclass
class PendingAuth:
    account_id: int
    mode: str  # "phone" | "qr"
    phone: str = ""
    phone_code_hash: str = ""
    qr_url: str = ""
    qr_png_b64: str = ""
    needs_password: bool = False
    status: str = "pending"  # pending | needs_password | authorized | expired | error
    error: str = ""
    qr_login_obj: Any = None
    wait_task: asyncio.Task[Any] | None = None
    created_at: datetime = field(default_factory=lambda: datetime.now(timezone.utc))


class AccountManager:
    """Manages multiple Telethon TelegramClient sessions cleanly with safety & lock guards."""

    def __init__(self, db: Database, settings: Settings):
        self.db = db
        self.settings = settings
        self.clients: dict[int, TelegramClient] = {}
        self.pending_auths: dict[int, PendingAuth] = {}
        self.session_lock = SessionLock()
        self._account_locks: dict[int, asyncio.Lock] = {}
        self._me_cache: dict[int, Any] = {}
        self._session_paths: dict[int, Path] = {}
        self._disconnect_hooks: list[Callable[[int], Any]] = []

    def _lock_for(self, account_id: int) -> asyncio.Lock:
        lock = self._account_locks.get(account_id)
        if lock is None:
            lock = asyncio.Lock()
            self._account_locks[account_id] = lock
        return lock

    def register_disconnect_hook(self, cb: Callable[[int], Any]) -> None:
        if cb not in self._disconnect_hooks:
            self._disconnect_hooks.append(cb)

    def _session_path_for(self, name: str, account_id: int | None = None) -> Path:
        ensure_private_dir(self.settings.sessions_dir)
        safe = sanitize_filename(name, fallback="account")
        if account_id is not None:
            return self.settings.sessions_dir / f"acc_{int(account_id)}_{safe}.session"
        return self.settings.sessions_dir / f"acc_{uuid.uuid4().hex[:8]}_{safe}.session"

    def _build_client(self, acc: dict[str, Any]) -> TelegramClient:
        session_file = Path(acc["session_path"])
        session_file.parent.mkdir(parents=True, exist_ok=True)
        # Telethon appends .session if not ending with .session; pass stem path safely.
        session_arg = str(session_file)
        if session_arg.endswith(".session"):
            session_arg = session_arg[:-8]

        proxy_arg, extra_kwargs = parse_proxy_url(acc.get("proxy_url"))
        profile = _parse_client_profile(acc.get("client_profile_json"))
        client = TelegramClient(
            session_arg,
            int(acc["api_id"]),
            str(acc["api_hash"]),
            proxy=proxy_arg,
            device_model=profile.get("device_model", "Linux x86_64 Desktop"),
            system_version=profile.get("system_version", "6.0"),
            app_version=profile.get("app_version", "5.7.2"),
            lang_code=profile.get("lang_code", "en"),
            system_lang_code=profile.get("system_lang_code", "en-US"),
            flood_sleep_threshold=min(60, self.settings.flood_wait_max_sleep),
            **extra_kwargs,
        )
        return client

    async def create_account(
        self,
        name: str,
        api_id: int,
        api_hash: str,
        phone: str = "",
        proxy_url: str = "",
        is_default: bool = False,
    ) -> dict[str, Any]:
        # Validate proxy syntax immediately if provided
        if proxy_url.strip():
            parse_proxy_url(proxy_url)

        existing = await self.db.list_accounts()
        if not existing:
            is_default = True

        profile_json = json.dumps(build_neutral_client_profile(), ensure_ascii=False)
        placeholder_path = str(self.settings.sessions_dir / f"pending_{uuid.uuid4().hex}.session")
        acc = await self.db.create_account(
            name=name.strip(),
            api_id=api_id,
            api_hash=api_hash.strip(),
            session_path=placeholder_path,
            phone=phone.strip(),
            proxy_url=proxy_url.strip(),
            is_default=is_default,
            client_profile_json=profile_json,
        )
        aid = int(acc["id"])
        final_session_path = self._session_path_for(name, account_id=aid)
        updated = await self.db.update_account(aid, session_path=str(final_session_path))
        assert updated is not None
        return updated

    async def handle_telethon_error(self, account_id: int, exc: Exception) -> None:
        """Detect fatal Telegram safety/freeze/revocation errors, quarantine the account, and raise AccountSafetyError."""
        code: str | None = None
        reason = ""

        if isinstance(exc, FrozenMethodInvalidError):
            code = "FROZEN_ACCOUNT"
            reason = "Telegram froze this account (read-only). Appeal via @SpamBot before reusing."
        elif isinstance(exc, RPCError) and (
            "FROZEN_" in str(exc).upper() or "FROZEN_" in str(getattr(exc, "message", "")).upper()
        ):
            code = "FROZEN_ACCOUNT"
            reason = "Telegram reported an account freeze (FROZEN_*). Appeal via @SpamBot before reusing."
        elif isinstance(exc, PeerFloodError):
            code = "PEER_FLOOD"
            reason = "Telegram PeerFloodError detected. Account quarantined to prevent escalation."
        elif isinstance(exc, AuthKeyDuplicatedError):
            code = "AUTH_KEY_DUPLICATED"
            reason = "AuthKeyDuplicatedError: session was used concurrently elsewhere. Re-authenticate with a fresh session."
        elif isinstance(exc, AuthKeyUnregisteredError):
            code = "AUTH_KEY_UNREGISTERED"
            reason = "AuthKeyUnregisteredError: session authorization is no longer valid. Re-authenticate."
        elif isinstance(exc, UserDeactivatedBanError):
            code = "USER_DEACTIVATED_BAN"
            reason = "UserDeactivatedBanError: Telegram banned or deactivated this account."
        elif isinstance(exc, SessionRevokedError):
            code = "SESSION_REVOKED"
            reason = "SessionRevokedError: session was revoked in Telegram settings. Re-authenticate."

        if code is None:
            return

        detail = f"{code}: {reason} ({exc})"
        logger.error("Quarantining account #%s due to %s: %s", account_id, code, exc)
        await self.disconnect_account(account_id, set_status=None)
        await self.db.update_account(account_id, status="quarantined", last_error=detail)
        raise AccountSafetyError(detail, code=code, account_id=account_id, quarantined=True) from exc

    async def get_client(
        self, account_id: int | None = None, require_authorized: bool = True
    ) -> tuple[TelegramClient, dict[str, Any]]:
        acc = (
            await self.db.get_account(account_id)
            if account_id is not None
            else await self.db.get_default_account()
        )
        if not acc:
            raise RuntimeError("No Telegram account configured. Add an account first.")

        aid = int(acc["id"])
        async with self._lock_for(aid):
            # Re-fetch fresh account state under per-account lock
            acc = await self.db.get_account(aid)
            if not acc:
                raise RuntimeError(f"Telegram account #{aid} no longer exists.")

            if require_authorized:
                if acc.get("status") == "quarantined":
                    raise AccountSafetyError(
                        acc.get("last_error")
                        or f"Account '{acc['name']}' is quarantined. Review and clear quarantine before reuse.",
                        code="QUARANTINED",
                        account_id=aid,
                        quarantined=True,
                    )

                fw_until_raw = acc.get("flood_wait_until")
                fw_until = _parse_iso_utc(fw_until_raw)
                if fw_until is not None:
                    now = datetime.now(timezone.utc)
                    if fw_until > now:
                        remaining = max(1, int((fw_until - now).total_seconds()))
                        raise FloodWaitExceededError(remaining, aid, str(fw_until_raw))
                    # Cooldown expired: clear stale flood_wait_until
                    next_status = "connected" if aid in self._me_cache else acc.get("status", "disconnected")
                    if next_status == "flood_wait":
                        next_status = "connected" if aid in self._me_cache else "disconnected"
                    acc = (
                        await self.db.update_account(
                            aid, flood_wait_until=None, status=next_status, last_error=""
                        )
                        or acc
                    )

            # Ensure legacy accounts persist a stable neutral client profile
            raw_profile = acc.get("client_profile_json")
            if not raw_profile or str(raw_profile).strip() in ("", "{}"):
                profile_json = json.dumps(build_neutral_client_profile(), ensure_ascii=False)
                acc = await self.db.update_account(aid, client_profile_json=profile_json) or acc

            session_file = Path(acc["session_path"])
            self.session_lock.acquire(session_file)
            self._session_paths[aid] = session_file

            client = self.clients.get(aid)
            if client is None:
                try:
                    client = self._build_client(acc)
                except Exception:
                    self.session_lock.release(session_file)
                    raise
                self.clients[aid] = client

            if not client.is_connected():
                try:
                    await client.connect()
                except Exception as exc:
                    self.clients.pop(aid, None)
                    self._me_cache.pop(aid, None)
                    self.session_lock.release(session_file)
                    await self.handle_telethon_error(aid, exc)
                    raise

            ensure_private_file(session_file)

            if require_authorized:
                if aid not in self._me_cache:
                    try:
                        authorized = await client.is_user_authorized()
                    except Exception as exc:
                        await self.handle_telethon_error(aid, exc)
                        raise
                    if not authorized:
                        await self.db.update_account(aid, status="auth_required")
                        raise RuntimeError(
                            f"Account '{acc['name']}' is not authorized yet. Complete Phone or QR login first."
                        )
                    try:
                        me = await client.get_me()
                    except Exception as exc:
                        await self.handle_telethon_error(aid, exc)
                        raise
                    if me:
                        self._me_cache[aid] = me
                        acc = await self._sync_me(aid, me) or acc
            return client, acc

    async def _sync_me(self, account_id: int, me: User) -> dict[str, Any] | None:
        self._me_cache[account_id] = me
        return await self.db.update_account(
            account_id,
            status="connected",
            user_id=me.id,
            username=me.username or "",
            first_name=me.first_name or "",
            phone=me.phone or "",
            last_error="",
        )

    async def connect_all_authorized(self) -> None:
        """Reconnect previously authorized non-quarantined accounts on server startup (staggered)."""
        accounts = await self.db.list_accounts()
        attempted = 0
        for acc in accounts:
            aid = int(acc["id"])
            if acc.get("status") == "quarantined":
                logger.info("Skipping quarantined account %s (id=%s) on startup", acc["name"], aid)
                continue
            session_file = Path(acc["session_path"])
            if not session_file.exists():
                continue
            if attempted > 0:
                await asyncio.sleep(0.6)
            attempted += 1
            try:
                await self.get_client(aid, require_authorized=True)
                logger.info("Reconnected Telegram account %s (id=%s)", acc["name"], aid)
            except Exception as exc:
                logger.warning("Could not auto-connect account %s: %s", acc["name"], exc)

    async def disconnect_account(self, account_id: int, set_status: str | None = "disconnected") -> None:
        pending = self.pending_auths.pop(account_id, None)
        if pending and pending.wait_task and not pending.wait_task.done():
            pending.wait_task.cancel()

        self._me_cache.pop(account_id, None)

        for cb in list(self._disconnect_hooks):
            try:
                res = cb(account_id)
                if inspect.isawaitable(res):
                    await res
            except Exception as exc:
                logger.warning("Disconnect hook failed for account #%s: %s", account_id, exc)

        client = self.clients.pop(account_id, None)
        if client is not None:
            try:
                await client.disconnect()
            except Exception:
                pass

        session_path = self._session_paths.pop(account_id, None)
        if session_path is None:
            acc = await self.db.get_account(account_id)
            if acc and acc.get("session_path"):
                session_path = Path(acc["session_path"])
        if session_path is not None:
            self.session_lock.release(session_path)

        if set_status is not None:
            await self.db.update_account(account_id, status=set_status)

    async def delete_account(self, account_id: int, remove_session: bool = True) -> None:
        acc = await self.db.get_account(account_id)
        await self.disconnect_account(account_id)
        await self.db.delete_account(account_id)
        if remove_session and acc:
            sp = Path(acc["session_path"])
            for p in (
                sp,
                Path(f"{sp}-journal"),
                Path(f"{sp}-wal"),
                Path(f"{sp}-shm"),
                Path(f"{sp}.lock"),
            ):
                if p.exists():
                    try:
                        p.unlink()
                    except OSError:
                        pass

    async def disconnect_all(self) -> None:
        for aid in list(self.clients.keys()):
            await self.disconnect_account(aid)
        self.session_lock.release_all()

    async def record_flood_wait(self, account_id: int, seconds: int) -> str:
        until = (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat()
        await self.db.update_account(
            account_id,
            status="flood_wait",
            flood_wait_until=until,
            last_error=f"FloodWaitError: {seconds}s",
        )
        return until

    async def clear_flood_wait(self, account_id: int) -> None:
        await self.db.update_account(
            account_id, status="connected", flood_wait_until=None, last_error=""
        )

    async def get_healthy_account_id(self, exclude: set[int] | None = None) -> int | None:
        """Return the ID of a healthy, non-quarantined, non-cooldown authorized account (preferring connected)."""
        excluded = exclude or set()
        now = datetime.now(timezone.utc)
        accounts = await self.db.list_accounts()

        connected_candidates: list[int] = []
        other_candidates: list[int] = []

        for acc in accounts:
            aid = int(acc["id"])
            if aid in excluded:
                continue
            status = acc.get("status") or ""
            if status in ("quarantined", "auth_required"):
                continue
            session_file = Path(acc.get("session_path") or "")
            if not session_file.exists():
                continue
            fw_until = _parse_iso_utc(acc.get("flood_wait_until"))
            if fw_until is not None and fw_until > now:
                continue
            if status == "connected":
                connected_candidates.append(aid)
            else:
                other_candidates.append(aid)

        if connected_candidates:
            return connected_candidates[0]
        if other_candidates:
            return other_candidates[0]
        return None

    async def update_account_settings(
        self,
        account_id: int,
        proxy_url: str | None = None,
        is_default: bool | None = None,
        clear_quarantine: bool = False,
    ) -> dict[str, Any]:
        """Update proxy, default flag, or quarantine status; cleanly reconnect if proxy changed."""
        acc = await self.db.get_account(account_id)
        if not acc:
            raise ValueError(f"Account #{account_id} not found.")

        updates: dict[str, Any] = {}
        proxy_changed = False

        if proxy_url is not None:
            clean_proxy = proxy_url.strip()
            if clean_proxy:
                parse_proxy_url(clean_proxy)
            if clean_proxy != (acc.get("proxy_url") or ""):
                proxy_changed = True
                updates["proxy_url"] = clean_proxy

        if is_default is not None:
            updates["is_default"] = 1 if is_default else 0

        if clear_quarantine:
            updates["status"] = "disconnected"
            updates["last_error"] = ""
            updates["flood_wait_until"] = None

        was_connected = (
            account_id in self.clients and self.clients[account_id].is_connected()
        )
        if proxy_changed:
            await self.disconnect_account(account_id)

        if updates:
            acc = await self.db.update_account(account_id, **updates) or acc

        if proxy_changed and was_connected and acc.get("status") != "quarantined":
            try:
                _, acc = await self.get_client(account_id, require_authorized=True)
            except Exception as exc:
                logger.warning(
                    "Reconnect after proxy change failed for account #%s: %s", account_id, exc
                )
        return acc

    async def export_string_session(self, account_id: int) -> str:
        """Export an account's Telethon session as a portable StringSession string."""
        acc = await self.db.get_account(account_id)
        if not acc:
            raise ValueError(f"Account #{account_id} not found.")

        client = self.clients.get(account_id)
        if client is not None and client.session is not None:
            exported = StringSession.save(client.session)
            if exported:
                return exported

        session_file = Path(acc["session_path"])
        if not session_file.exists():
            raise RuntimeError("Session file does not exist yet. Complete authentication first.")

        session_arg = str(session_file)
        if session_arg.endswith(".session"):
            session_arg = session_arg[:-8]

        def _load_and_export() -> str:
            sq = SQLiteSession(session_arg)
            try:
                return StringSession.save(sq)
            finally:
                sq.close()

        exported = await asyncio.to_thread(_load_and_export)
        if not exported:
            raise RuntimeError("Session has no authorization key yet. Complete authentication first.")
        return exported

    async def import_string_session(
        self,
        name: str,
        api_id: int,
        api_hash: str,
        session_string: str,
        proxy_url: str = "",
        is_default: bool = False,
    ) -> dict[str, Any]:
        """Create an account from a Telethon StringSession and persist it into an isolated SQLite session file."""
        cleaned = (session_string or "").strip()
        if not cleaned:
            raise ValueError("session_string is required.")
        try:
            str_sess = StringSession(cleaned)
        except Exception as exc:
            raise ValueError(f"Invalid Telethon StringSession: {exc}") from exc

        if not str_sess.auth_key or not str_sess.dc_id or not str_sess.server_address:
            raise ValueError("StringSession is incomplete (missing DC or auth key).")

        acc = await self.create_account(
            name=name,
            api_id=api_id,
            api_hash=api_hash,
            proxy_url=proxy_url,
            is_default=is_default,
        )
        session_file = Path(acc["session_path"])
        session_arg = str(session_file)
        if session_arg.endswith(".session"):
            session_arg = session_arg[:-8]

        def _write_sqlite_session() -> None:
            sq = SQLiteSession(session_arg)
            try:
                sq.set_dc(str_sess.dc_id, str_sess.server_address, str_sess.port)
                sq.auth_key = str_sess.auth_key
                sq.save()
            finally:
                sq.close()

        await asyncio.to_thread(_write_sqlite_session)
        ensure_private_file(session_file)
        updated = await self.db.update_account(int(acc["id"]), status="disconnected")
        return updated or acc

    @staticmethod
    async def test_proxy(proxy_url: str) -> dict[str, Any]:
        """Validate proxy syntax and test TCP/SOCKS/HTTP connectivity with latency measurement."""
        cleaned = (proxy_url or "").strip()
        if not cleaned:
            return {"ok": False, "latency_ms": None, "detail": "Proxy URL is empty."}

        try:
            proxy_arg, _extra = parse_proxy_url(cleaned)
        except ValueError as exc:
            return {"ok": False, "latency_ms": None, "detail": str(exc)}

        parsed = urlparse(cleaned)
        scheme = (parsed.scheme or "").lower()
        host = parsed.hostname or ""
        port = parsed.port or 0
        masked = mask_proxy_url(cleaned)

        t0 = time.perf_counter()
        if scheme in ("mtproto", "mtproxy"):
            try:
                reader, writer = await asyncio.wait_for(
                    asyncio.open_connection(host, port), timeout=5.0
                )
                elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
                writer.close()
                try:
                    await writer.wait_closed()
                except Exception:
                    pass
                return {
                    "ok": True,
                    "latency_ms": elapsed_ms,
                    "detail": f"TCP handshake succeeded to MTProto proxy {host}:{port}",
                }
            except Exception as exc:
                elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
                return {
                    "ok": False,
                    "latency_ms": elapsed_ms,
                    "detail": f"MTProto proxy unreachable ({masked}): {exc}",
                }

        # SOCKS4 / SOCKS5 / HTTP proxy tunnel test via PySocks
        import socks  # type: ignore

        proxy_type = proxy_arg[0]
        rdns = True
        username = parsed.username or None
        password = parsed.password or None

        def _probe_tunnel() -> None:
            s = socks.socksocket()
            s.settimeout(5.0)
            s.set_proxy(proxy_type, host, port, rdns, username, password)
            try:
                # Connect through proxy to Telegram DC2 endpoint (port 443)
                s.connect(("149.154.167.50", 443))
            finally:
                try:
                    s.close()
                except Exception:
                    pass

        try:
            await asyncio.to_thread(_probe_tunnel)
            elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
            return {
                "ok": True,
                "latency_ms": elapsed_ms,
                "detail": f"{scheme.upper()} proxy tunnel verified ({host}:{port})",
            }
        except Exception as exc:
            elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
            return {
                "ok": False,
                "latency_ms": elapsed_ms,
                "detail": f"{scheme.upper()} proxy check failed ({masked}): {exc}",
            }

    # ------------------------------------------------------------------
    # Phone + OTP + 2FA Auth Flow
    # ------------------------------------------------------------------
    async def start_phone_login(self, account_id: int, phone: str) -> dict[str, Any]:
        client, acc = await self.get_client(account_id, require_authorized=False)
        phone_clean = phone.strip()
        if await client.is_user_authorized():
            me = await client.get_me()
            if me:
                await self._sync_me(account_id, me)
            return {"status": "authorized", "message": "Account is already authorized."}

        try:
            sent = await client.send_code_request(phone_clean)
        except FloodWaitError as exc:
            await self.record_flood_wait(account_id, exc.seconds)
            return {"status": "error", "message": f"Flood wait: retry in {exc.seconds}s."}
        except Exception as exc:
            await self.handle_telethon_error(account_id, exc)
            raise

        await self.db.update_account(account_id, phone=phone_clean, status="auth_required")
        pending = PendingAuth(
            account_id=account_id,
            mode="phone",
            phone=phone_clean,
            phone_code_hash=sent.phone_code_hash,
            status="pending",
        )
        self.pending_auths[account_id] = pending
        return {
            "status": "code_sent",
            "phone": phone_clean,
            "message": "Verification code sent to Telegram app / SMS.",
        }

    async def complete_phone_login(
        self,
        account_id: int,
        code: str = "",
        password: str = "",
    ) -> dict[str, Any]:
        client, acc = await self.get_client(account_id, require_authorized=False)
        pending = self.pending_auths.get(account_id)

        try:
            if pending and pending.needs_password:
                if not password:
                    return {"status": "needs_password", "message": "2FA cloud password required."}
                await client.sign_in(password=password)
            else:
                if not pending:
                    raise RuntimeError("No pending phone login found. Request a code first.")
                try:
                    await client.sign_in(
                        phone=pending.phone,
                        code=code.strip(),
                        phone_code_hash=pending.phone_code_hash,
                    )
                except SessionPasswordNeededError:
                    pending.needs_password = True
                    pending.status = "needs_password"
                    if password:
                        await client.sign_in(password=password)
                    else:
                        return {"status": "needs_password", "message": "2FA cloud password required."}

            me = await client.get_me()
            if me:
                await self._sync_me(account_id, me)
            ensure_private_file(Path(acc["session_path"]))
            self.pending_auths.pop(account_id, None)
            return {"status": "authorized", "message": f"Logged in as @{me.username or me.first_name}"}
        except (PhoneCodeInvalidError, PhoneCodeExpiredError) as exc:
            return {"status": "error", "message": str(exc)}
        except PasswordHashInvalidError:
            return {"status": "error", "message": "Invalid 2FA password."}
        except FloodWaitError as exc:
            await self.record_flood_wait(account_id, exc.seconds)
            return {"status": "error", "message": f"Flood wait: retry in {exc.seconds}s."}
        except Exception as exc:
            await self.handle_telethon_error(account_id, exc)
            raise

    # ------------------------------------------------------------------
    # QR Code Auth Flow
    # ------------------------------------------------------------------
    async def start_qr_login(self, account_id: int) -> dict[str, Any]:
        client, acc = await self.get_client(account_id, require_authorized=False)
        if await client.is_user_authorized():
            me = await client.get_me()
            if me:
                await self._sync_me(account_id, me)
            return {"status": "authorized", "message": "Account is already authorized."}

        old = self.pending_auths.pop(account_id, None)
        if old and old.wait_task and not old.wait_task.done():
            old.wait_task.cancel()

        qr_login = await client.qr_login()
        img = qrcode.make(qr_login.url)
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")

        pending = PendingAuth(
            account_id=account_id,
            mode="qr",
            qr_url=qr_login.url,
            qr_png_b64=f"data:image/png;base64,{b64}",
            status="pending",
            qr_login_obj=qr_login,
        )

        async def _wait_qr() -> None:
            try:
                await qr_login.wait(timeout=120)
                me = await client.get_me()
                if me:
                    await self._sync_me(account_id, me)
                ensure_private_file(Path(acc["session_path"]))
                pending.status = "authorized"
            except SessionPasswordNeededError:
                pending.needs_password = True
                pending.status = "needs_password"
            except asyncio.TimeoutError:
                pending.status = "expired"
                pending.error = "QR code expired. Generate a fresh QR code."
            except asyncio.CancelledError:
                pass
            except Exception as exc:
                pending.status = "error"
                pending.error = str(exc)

        pending.wait_task = asyncio.create_task(_wait_qr())
        self.pending_auths[account_id] = pending
        return {
            "status": "pending",
            "qr_url": pending.qr_url,
            "qr_image": pending.qr_png_b64,
        }

    async def get_qr_status(self, account_id: int) -> dict[str, Any]:
        pending = self.pending_auths.get(account_id)
        if not pending:
            acc = await self.db.get_account(account_id)
            if acc and acc["status"] == "connected":
                return {"status": "authorized"}
            return {"status": "none"}
        return {
            "status": pending.status,
            "needs_password": pending.needs_password,
            "error": pending.error,
            "qr_image": pending.qr_png_b64,
        }

    async def complete_qr_2fa(self, account_id: int, password: str) -> dict[str, Any]:
        client, acc = await self.get_client(account_id, require_authorized=False)
        try:
            await client.sign_in(password=password)
            me = await client.get_me()
            if me:
                await self._sync_me(account_id, me)
            ensure_private_file(Path(acc["session_path"]))
            self.pending_auths.pop(account_id, None)
            return {"status": "authorized", "message": "2FA login completed."}
        except PasswordHashInvalidError:
            return {"status": "error", "message": "Invalid 2FA password."}
        except Exception as exc:
            await self.handle_telethon_error(account_id, exc)
            raise

    # ------------------------------------------------------------------
    # Dialog Discovery
    # ------------------------------------------------------------------
    async def list_dialogs(self, account_id: int | None = None, limit: int = 200) -> list[dict[str, Any]]:
        client, acc = await self.get_client(account_id, require_authorized=True)
        aid = int(acc["id"])
        dialogs = []
        try:
            async for d in client.iter_dialogs(limit=limit):
                entity = d.entity
                chat_type = "user"
                username = getattr(entity, "username", "") or ""
                participants_count = getattr(entity, "participants_count", None)
                is_forum = bool(getattr(entity, "forum", False))
                is_verified = bool(getattr(entity, "verified", False))
                if isinstance(entity, Channel):
                    chat_type = "supergroup" if entity.megagroup else "channel"
                elif isinstance(entity, Chat):
                    chat_type = "group"
                elif isinstance(entity, User):
                    chat_type = "bot" if entity.bot else "user"

                dialogs.append(
                    {
                        "id": d.id,
                        "title": d.name or username or str(d.id),
                        "username": username,
                        "chat_type": chat_type,
                        "participants_count": participants_count,
                        "unread_count": d.unread_count,
                        "is_pinned": d.pinned,
                        "is_forum": is_forum,
                        "is_verified": is_verified,
                        "folder_id": d.folder_id,
                        "last_message_date": d.date.isoformat() if d.date else None,
                        "account_id": aid,
                    }
                )
        except Exception as exc:
            await self.handle_telethon_error(aid, exc)
            raise
        return dialogs
