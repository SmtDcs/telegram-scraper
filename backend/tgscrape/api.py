"""FastAPI REST + WebSocket backend + static Web Dashboard server for TeleHarvest."""

from __future__ import annotations

import asyncio
import hmac
import json
import logging
import shutil
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Body, FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .accounts import AccountManager
from .ai_engine import RETIRED_GEMINI_MODELS, AIEngine
from .config import SAFETY_PRESETS, Settings, settings as default_settings
from . import local_ai
from .credentials import (
    CredentialError,
    CredentialUnreachable,
    parse_ai_key,
    parse_gemini_key,
    parse_telegram_app,
    verify_ai_key,
    verify_gemini_key,
    verify_telegram_app,
)
from .db import Database
from .exporter import Exporter
from .jobs import JobManager
from .listener import LiveMonitor, RuleEngine, WebhookDispatcher
from .public_scraper import PublicChannelScraper
from .scraper import TelegramScraper
from .security import (
    mask_proxy_url,
    mask_secret,
    safe_file_within,
    sanitize_filename,
    validate_outbound_url,
)

logger = logging.getLogger("tgscrape.api")

DANGEROUS_MEDIA_EXTS = frozenset({".html", ".htm", ".svg", ".xml", ".xhtml", ".js", ".mjs"})
DANGEROUS_MIME_SUBSTRINGS = ("html", "svg", "javascript", "xml")


class ConnectionHub:
    """Broadcasts live WebSocket events to all connected dashboard clients."""

    def __init__(self) -> None:
        self.clients: set[WebSocket] = set()

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self.clients.add(ws)

    def disconnect(self, ws: WebSocket) -> None:
        self.clients.discard(ws)

    async def broadcast(self, payload: dict[str, Any]) -> None:
        dead: list[WebSocket] = []
        raw = json.dumps(payload, ensure_ascii=False, default=str)
        clients = list(self.clients)

        async def _send(ws: WebSocket) -> None:
            try:
                # A stalled tab must not block job progress or the live feed.
                await asyncio.wait_for(ws.send_text(raw), timeout=2.0)
            except Exception:
                dead.append(ws)

        if clients:
            await asyncio.gather(*(_send(ws) for ws in clients))
        for ws in dead:
            # A cancelled send may leave a half-written frame: close so the browser reconnects.
            try:
                await asyncio.wait_for(ws.close(code=1011), timeout=1.0)
            except Exception:
                pass
        for ws in dead:
            self.clients.discard(ws)


_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1", "testserver"}

# Settings rows that hold each provider's credentials (removed together on "remove key").
_AI_KEY_SETTINGS: dict[str, tuple[str, ...]] = {
    "gemini": ("gemini_api_key",),
    "groq": ("groq_api_key",),
    "openrouter": ("openrouter_api_key",),
    "cloudflare": ("cloudflare_account_id", "cloudflare_api_token"),
    "openai": ("openai_api_key",),
}
_RETIRED_DEFAULT_MODELS = RETIRED_GEMINI_MODELS
_SECRET_SETTINGS = ("gemini_api_key", "openai_api_key", "groq_api_key", "openrouter_api_key", "cloudflare_api_token", "webhook_secret")


def _hostname_of(host_header: str | None) -> str:
    """Return the lowercase hostname from a Host/Origin value (no scheme, port or brackets)."""
    raw = (host_header or "").strip().lower()
    if "://" in raw:
        raw = raw.split("://", 1)[1]
    raw = raw.split("/", 1)[0]
    if raw.startswith("["):
        return raw[1:].split("]", 1)[0]
    return raw.rsplit(":", 1)[0] if raw.count(":") == 1 else raw


def _allowed_hostnames(cfg: Settings) -> set[str]:
    allowed = set(_LOOPBACK_HOSTS)
    if cfg.host and cfg.host not in ("0.0.0.0", "::"):
        allowed.add(cfg.host.lower())
    for origin in cfg.parsed_cors_origins():
        name = _hostname_of(origin)
        if name:
            allowed.add(name)
    return allowed


def _is_allowed_host(host_header: str | None, allowed: set[str]) -> bool:
    name = _hostname_of(host_header)
    return name in allowed or name.endswith(".localhost")


def _extract_bearer_token(auth_header: str | None) -> str:
    if not auth_header:
        return ""
    raw = auth_header.strip()
    if raw.lower().startswith("bearer "):
        return raw[7:].strip()
    return ""


def _is_token_valid(expected: str, provided: str) -> bool:
    if not expected:
        return True
    if not provided:
        return False
    return hmac.compare_digest(provided, expected)


def _parse_bool_flag(val: Any) -> bool:
    if isinstance(val, bool):
        return val
    return str(val).strip().lower() in ("1", "true", "yes", "on")


# ----------------------------------------------------------------------
# Request Schemas
# ----------------------------------------------------------------------
class AccountCreateReq(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    # Optional: falls back to the saved Telegram app (Settings / .env TG_API_ID, TG_API_HASH)
    api_id: int | None = None
    api_hash: str | None = None
    phone: str = ""
    proxy_url: str = ""
    is_default: bool = False


class AccountPatchReq(BaseModel):
    proxy_url: str | None = None
    is_default: bool | None = None
    clear_quarantine: bool = False


class ProxyTestReq(BaseModel):
    proxy_url: str = Field(min_length=1)


class ImportStringSessionReq(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    api_id: int | None = None
    api_hash: str | None = None
    session_string: str = Field(min_length=10)
    proxy_url: str = ""
    is_default: bool = False


class PhoneStartReq(BaseModel):
    phone: str = Field(min_length=5)


class PhoneVerifyReq(BaseModel):
    code: str = ""
    password: str = ""


class Qr2FAReq(BaseModel):
    password: str = Field(min_length=1)


class ResolveTargetReq(BaseModel):
    target: str = Field(min_length=1)
    account_id: int | None = None
    download_avatar: bool = True


class PublicScrapeReq(BaseModel):
    target: str = Field(min_length=1)
    limit: int = Field(default=200, ge=1, le=50000)
    download_media: bool = False
    resume_backfill: bool = False
    proxy_url: str = ""


class ChatPatchReq(BaseModel):
    monitor_live: bool


class ScrapeMessagesReq(BaseModel):
    account_id: int | None = None
    limit: int = Field(default=500, ge=1, le=200000)
    incremental: bool = False
    resume_backfill: bool = False
    date_from: str | None = None
    date_to: str | None = None
    topic_id: int | None = None
    include_comments: bool = False
    download_media: bool = False
    media_types: list[str] | None = None
    max_media_mb: int | None = None
    harvest_senders: bool = True


class ScrapeMembersReq(BaseModel):
    account_id: int | None = None
    limit: int = Field(default=5000, ge=1, le=100000)
    aggressive: bool = False
    confirm_danger: bool = False
    fetch_bio: bool = False
    download_avatars: bool = False


class DownloadMediaReq(BaseModel):
    account_id: int | None = None
    limit: int = Field(default=200, ge=1, le=5000)
    media_types: list[str] | None = None
    max_media_mb: int | None = Field(default=None, ge=1, le=2000)


class LiveStartReq(BaseModel):
    listen_all_chats: bool = False


class AlertRuleReq(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    enabled: bool = True
    chat_ids: list[int] = Field(default_factory=list)
    keywords: list[str] = Field(default_factory=list)
    regex_pattern: str = ""
    sender_filter: str = ""
    media_only: bool = False
    min_views: int = Field(default=0, ge=0)
    webhook_url: str = ""
    webhook_format: str = "generic"
    forward_to_chat: str = ""
    notify_ui: bool = True


class AlertRulePatchReq(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    enabled: bool | None = None
    chat_ids: list[int] | None = None
    keywords: list[str] | None = None
    regex_pattern: str | None = None
    sender_filter: str | None = None
    media_only: bool | None = None
    min_views: int | None = Field(default=None, ge=0)
    webhook_url: str | None = None
    webhook_format: str | None = None
    forward_to_chat: str | None = None
    notify_ui: bool | None = None


class WebhookTestReq(BaseModel):
    webhook_url: str = Field(min_length=5)
    webhook_format: str = "generic"


class AiDigestReq(BaseModel):
    chat_id: int | None = None
    date_from: str = ""
    date_to: str = ""
    limit: int = Field(default=150, ge=5, le=2000)
    language: str = "Turkish"
    custom_focus: str = ""
    provider: str | None = None
    model: str | None = None


class AiClassifyReq(BaseModel):
    chat_id: int | None = None
    limit: int = Field(default=50, ge=1, le=1000)
    only_unclassified: bool = True
    custom_categories: str = ""
    provider: str | None = None
    model: str | None = None


class AiAskReq(BaseModel):
    question: str = Field(min_length=2)
    chat_id: int | None = None
    limit: int = Field(default=80, ge=5, le=500)
    language: str = "Turkish"
    provider: str | None = None
    model: str | None = None


class DiscoverSimilarReq(BaseModel):
    target: str = Field(min_length=1)
    account_id: int | None = None
    depth: int = Field(default=1, ge=1, le=2)
    max_channels: int = Field(default=30, ge=5, le=60)
    include_forwards: bool = True


class GlobalSearchReq(BaseModel):
    query: str = Field(min_length=1)
    search_type: str = "channels"
    limit: int = Field(default=25, ge=1, le=50)
    account_id: int | None = None


class ScrapeStoriesReq(BaseModel):
    account_id: int | None = None
    download_media: bool = True


class AiOcrReq(BaseModel):
    chat_id: int | None = None
    limit: int = Field(default=25, ge=1, le=100)
    only_missing: bool = True
    provider: str | None = None


class AiTranscribeReq(BaseModel):
    chat_id: int | None = None
    limit: int = Field(default=20, ge=1, le=60)
    only_missing: bool = True


class AiTranslateReq(BaseModel):
    chat_id: int | None = None
    target_lang: str = "Turkish"
    limit: int = Field(default=40, ge=1, le=200)
    only_untranslated: bool = True
    provider: str | None = None
    model: str | None = None


class AiEmbedReq(BaseModel):
    chat_id: int | None = None
    limit: int = Field(default=200, ge=1, le=500)


class SemanticSearchReq(BaseModel):
    query: str = Field(min_length=1)
    chat_id: int | None = None
    limit: int = Field(default=25, ge=1, le=100)


class ExportReq(BaseModel):
    format: str = "json"
    chat_id: int | None = None
    q: str = ""
    date_from: str = ""
    date_to: str = ""
    limit: int = Field(default=50000, ge=1, le=500000)
    include_members: bool = True


class ScheduleCreateReq(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    enabled: bool = True
    job_type: str = "scrape_messages"
    chat_id: int | None = None
    cron_expr: str = "0 */6 * * *"
    params: dict[str, Any] = Field(default_factory=dict)


class SchedulePatchReq(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    enabled: bool | None = None
    job_type: str | None = None
    chat_id: int | None = None
    cron_expr: str | None = None
    params: dict[str, Any] | None = None


class SettingsUpdateReq(BaseModel):
    updates: dict[str, Any]


class PastedCredentialReq(BaseModel):
    text: str = Field(min_length=1, max_length=20000)
    verify: bool = True


# ----------------------------------------------------------------------
# App Factory
# ----------------------------------------------------------------------
def create_app(custom_settings: Settings | None = None, auto_connect: bool = True) -> FastAPI:
    cfg = custom_settings or default_settings
    hub = ConnectionHub()
    db = Database(cfg.db_path)
    accounts = AccountManager(db, cfg)
    public_scraper = PublicChannelScraper(db, cfg)
    scraper = TelegramScraper(db, accounts, cfg)
    ai_engine = AIEngine(db, cfg)
    exporter = Exporter(db, cfg)
    live_monitor = LiveMonitor(db, accounts, cfg, broadcast=hub.broadcast)
    jobs = JobManager(db, scraper, public_scraper, ai_engine, broadcast=hub.broadcast)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        await db.connect()
        rt_boot = await db.get_all_settings()
        # Older builds saved their built-in default model; drop it so the current default applies.
        if rt_boot.get("gemini_model") in _RETIRED_DEFAULT_MODELS:
            await db.delete_setting("gemini_model")
        if cfg.gemini_model in _RETIRED_DEFAULT_MODELS:  # e.g. still set in an old .env
            cfg.gemini_model = Settings.model_fields["gemini_model"].default
        cfg.apply_runtime_settings(await db.get_all_settings())
        await jobs.start_scheduler()
        _app.state.connect_task = None
        if auto_connect:
            _app.state.connect_task = asyncio.create_task(accounts.connect_all_authorized())
        yield
        connect_task = getattr(_app.state, "connect_task", None)
        if connect_task is not None and not connect_task.done():
            connect_task.cancel()
            try:
                await connect_task
            except asyncio.CancelledError:
                pass
        await live_monitor.stop()
        await jobs.shutdown()
        await accounts.disconnect_all()
        await db.close()

    app = FastAPI(title="TeleHarvest API", version="1.1.0", lifespan=lifespan)
    app.state.db = db
    app.state.accounts = accounts
    app.state.scraper = scraper
    app.state.public_scraper = public_scraper
    app.state.live_monitor = live_monitor
    app.state.ai_engine = ai_engine
    app.state.exporter = exporter
    app.state.jobs = jobs
    app.state.hub = hub
    app.state.settings = cfg
    app.state.connect_task = None

    allowed_hostnames = _allowed_hostnames(cfg)

    @app.middleware("http")
    async def api_token_auth_middleware(request: Request, call_next):
        if request.method != "OPTIONS":
            path = request.url.path
            expected_token = (cfg.api_token or "").strip()
            if not expected_token and not _is_allowed_host(request.headers.get("host"), allowed_hostnames):
                # Without API_TOKEN the API is unauthenticated: only serve loopback/configured host
                # names so a malicious site can't reach it via DNS rebinding.
                return JSONResponse(
                    status_code=421,
                    content={"detail": "Host not allowed. Set API_TOKEN to serve non-local host names."},
                )
            if expected_token and path.startswith("/api/") and path != "/api/health":
                provided = _extract_bearer_token(request.headers.get("authorization")) or (
                    request.query_params.get("token") or ""
                ).strip()
                if not _is_token_valid(expected_token, provided):
                    return JSONResponse(
                        status_code=401,
                        content={"detail": "Unauthorized. Provide a valid Bearer token."},
                        headers={"WWW-Authenticate": "Bearer"},
                    )
        return await call_next(request)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.parsed_cors_origins(),
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

    # ------------------------------------------------------------------
    # Health, Overview & WebSocket
    # ------------------------------------------------------------------
    @app.get("/api/health")
    async def health():
        return {
            "status": "ok",
            "version": "2.0.0",
            "db": str(cfg.db_path),
            "auth_required": bool((cfg.api_token or "").strip()),
        }

    async def _resolve_telegram_app(api_id: int | None, api_hash: str | None) -> tuple[int, str]:
        """Use explicit values if given (and remember them as the default); else the saved pair."""
        if api_id and (api_hash or "").strip():
            if len(api_hash.strip()) < 8:
                raise HTTPException(status_code=400, detail="api_hash looks too short. Copy it again from my.telegram.org/apps.")
            if cfg.telegram_app() is None:
                await db.set_settings({"tg_api_id": int(api_id), "tg_api_hash": api_hash.strip()})
                cfg.tg_api_id, cfg.tg_api_hash = int(api_id), api_hash.strip()
            return int(api_id), api_hash.strip()
        saved = cfg.telegram_app()
        if saved is None:
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "telegram_app_missing",
                    "message": "Add your Telegram app first: paste the api_id and api_hash from my.telegram.org/apps.",
                },
            )
        return saved

    @app.post("/api/setup/telegram-app")
    async def setup_telegram_app(req: PastedCredentialReq):
        """One paste box: extract api_id/api_hash, check them with Telegram, save as the default."""
        try:
            parsed = parse_telegram_app(req.text)
        except CredentialError as exc:
            raise HTTPException(status_code=400, detail={"code": exc.code, "message": str(exc)}) from exc
        verified = False
        warning = ""
        if req.verify:
            try:
                await verify_telegram_app(parsed)
                verified = True
            except CredentialError as exc:
                raise HTTPException(status_code=400, detail={"code": exc.code, "message": str(exc)}) from exc
            except CredentialUnreachable as exc:
                warning = str(exc)  # save anyway; login will surface a real problem
        await db.set_settings({"tg_api_id": parsed.api_id, "tg_api_hash": parsed.api_hash})
        cfg.tg_api_id, cfg.tg_api_hash = parsed.api_id, parsed.api_hash
        return {
            "ok": True,
            "api_id": parsed.api_id,
            "api_hash_masked": mask_secret(parsed.api_hash),
            "verified": verified,
            "warning": warning,
        }

    @app.delete("/api/setup/telegram-app")
    async def clear_telegram_app():
        await db.delete_setting("tg_api_id")
        await db.delete_setting("tg_api_hash")
        cfg.tg_api_id, cfg.tg_api_hash = default_settings.tg_api_id, default_settings.tg_api_hash
        return {"ok": True, "configured": cfg.telegram_app() is not None}

    async def _ai_status() -> dict[str, Any]:
        rt = await db.get_all_settings()
        ai_cfg = await ai_engine._effective_config()
        ready = set(AIEngine.configured_providers(ai_cfg))
        return {
            "mode": rt.get("ai_provider") or cfg.ai_provider,
            "providers": {p: p in ready for p in AIEngine.AUTO_ORDER},
            "local": local_ai.status(),
            "prefer_local": bool(ai_cfg.get("prefer_local_ai")),
        }

    async def _store_ai_key(item, verify: bool) -> dict[str, Any]:
        verified = False
        warning = ""
        if verify:
            try:
                await verify_ai_key(item)
                verified = True
            except CredentialError as exc:
                raise HTTPException(status_code=400, detail={"code": exc.code, "message": str(exc)}) from exc
            except CredentialUnreachable as exc:
                warning = str(exc)
        updates: dict[str, Any] = {}
        if item.provider == "cloudflare":
            updates = {"cloudflare_account_id": item.account_id, "cloudflare_api_token": item.key}
        else:
            updates = {_AI_KEY_SETTINGS[item.provider][0]: item.key}
            if item.provider == "openai":
                # A pasted sk- key is an OpenAI key: point the OpenAI slot back at OpenAI itself.
                updates["openai_base_url"] = default_settings.openai_base_url
        await db.set_settings(updates)
        cfg.apply_runtime_settings(await db.get_all_settings())
        return {
            "ok": True,
            "provider": item.provider,
            "masked": mask_secret(item.key),
            "verified": verified,
            "warning": warning,
            "ai": await _ai_status(),
        }

    @app.post("/api/setup/ai-key")
    async def setup_ai_key(req: PastedCredentialReq):
        """One paste box for any supported AI key: detect the service, test the key, save it."""
        try:
            item = parse_ai_key(req.text)
        except CredentialError as exc:
            raise HTTPException(status_code=400, detail={"code": exc.code, "message": str(exc)}) from exc
        return await _store_ai_key(item, req.verify)

    @app.delete("/api/setup/ai-key/{provider}")
    async def clear_ai_key(provider: str):
        keys = _AI_KEY_SETTINGS.get(provider)
        if not keys:
            raise HTTPException(status_code=404, detail=f"Unknown provider '{provider}'")
        for key in keys:
            await db.delete_setting(key)
            setattr(cfg, key, getattr(default_settings, key))
        return {"ok": True, "ai": await _ai_status()}

    @app.get("/api/setup/ai")
    async def setup_ai():
        return await _ai_status()

    @app.post("/api/setup/gemini-key")
    async def setup_gemini_key(req: PastedCredentialReq):
        """Kept for older clients: same as /api/setup/ai-key but only accepts a Gemini key."""
        try:
            key = parse_gemini_key(req.text)
        except CredentialError as exc:
            raise HTTPException(status_code=400, detail={"code": exc.code, "message": str(exc)}) from exc
        verified = False
        warning = ""
        if req.verify:
            try:
                await verify_gemini_key(key)
                verified = True
            except CredentialError as exc:
                raise HTTPException(status_code=400, detail={"code": exc.code, "message": str(exc)}) from exc
            except CredentialUnreachable as exc:
                warning = str(exc)
        await db.set_settings({"gemini_api_key": key})
        cfg.apply_runtime_settings(await db.get_all_settings())
        return {"ok": True, "masked": mask_secret(key), "verified": verified, "warning": warning}

    @app.get("/api/setup/info")
    async def setup_info():
        project_root = str(Path(__file__).resolve().parents[2])
        stats = await db.get_overview_stats()
        rt = await db.get_all_settings()
        ai_status = await _ai_status()
        has_ai_key = any(ai_status["providers"].values())
        tg_app = cfg.telegram_app()
        return {
            "project_root": project_root,
            "telegram_app": {
                "configured": tg_app is not None,
                "api_id": tg_app[0] if tg_app else None,
                "source": ("saved" if rt.get("tg_api_id") else "env") if tg_app else None,
            },
            "gemini_key_set": bool(rt.get("gemini_api_key") or cfg.gemini_api_key),
            "ai": ai_status,
            "checklist": {
                "has_chats": int(stats.get("chats_count") or 0) > 0,
                "has_messages": int(stats.get("messages_count") or 0) > 0,
                "has_accounts": int(stats.get("connected_accounts") or 0) > 0,
                "has_ai_key": has_ai_key,
            },
            "mcp_configs": {
                "claude_code_cli": f"claude mcp add teleharvest -- uv --directory {project_root} run tgscrape mcp",
                "mcp_json": {
                    "mcpServers": {
                        "teleharvest": {
                            "command": "uv",
                            "args": ["--directory", project_root, "run", "tgscrape", "mcp"],
                        }
                    }
                },
                "uvx_zero_clone": {
                    "mcpServers": {
                        "teleharvest": {
                            "command": "uvx",
                            "args": ["--from", "git+https://github.com/SmtDcs/telegram-scraper", "tgscrape", "mcp"],
                        }
                    }
                },
            },
        }

    @app.get("/api/overview")
    async def overview():
        stats = await db.get_overview_stats()
        recent_alerts = await db.list_alerts(limit=8)
        recent_jobs = await db.list_jobs(limit=8)
        analytics = await db.get_analytics(days=14)
        return {
            "stats": stats,
            "live": live_monitor.status(),
            "recent_alerts": recent_alerts,
            "recent_jobs": recent_jobs,
            "volume_by_day": analytics["volume_by_day"],
            "top_chats": analytics["top_chats"][:8],
            "top_hashtags": analytics["top_hashtags"][:10],
            "top_domains": analytics["top_domains"][:10],
        }

    @app.websocket("/ws")
    async def ws_endpoint(ws: WebSocket):
        expected_token = (cfg.api_token or "").strip()
        origin = ws.headers.get("origin")
        # Browsers don't apply CORS to WebSockets: reject cross-site pages explicitly.
        host_header = (ws.headers.get("host") or "").lower()
        # Same-origin (dashboard served by this server, e.g. http://nas.lan:8765) is always fine.
        same_origin = bool(origin) and origin.rstrip("/").split("://", 1)[-1].lower() == host_header
        if (
            origin
            and not same_origin
            and origin.rstrip("/") not in cfg.parsed_cors_origins()
            and not _is_allowed_host(origin, _LOOPBACK_HOSTS)
        ):
            await ws.close(code=4403)
            return
        if not expected_token and not _is_allowed_host(ws.headers.get("host"), allowed_hostnames):
            await ws.close(code=4403)
            return
        if expected_token:
            provided = (ws.query_params.get("token") or "").strip() or _extract_bearer_token(
                ws.headers.get("authorization")
            )
            if not _is_token_valid(expected_token, provided):
                await ws.close(code=4401)
                return

        await hub.connect(ws)
        try:
            await ws.send_text(json.dumps({"type": "hello", "live": live_monitor.status()}))
            while True:
                msg = await ws.receive_text()
                if msg == "ping":
                    await ws.send_text(json.dumps({"type": "pong"}))
        except WebSocketDisconnect:
            hub.disconnect(ws)
        except Exception:
            hub.disconnect(ws)

    # ------------------------------------------------------------------
    # Accounts & Authentication
    # ------------------------------------------------------------------
    def _sanitize_account(acc: dict[str, Any]) -> dict[str, Any]:
        out = dict(acc)
        out["api_hash_masked"] = mask_secret(out.pop("api_hash", ""))
        out["proxy_url"] = mask_proxy_url(out.get("proxy_url"))
        return out

    @app.get("/api/accounts")
    async def list_accounts():
        return [_sanitize_account(a) for a in await db.list_accounts()]

    @app.post("/api/accounts")
    async def create_account(req: AccountCreateReq):
        api_id, api_hash = await _resolve_telegram_app(req.api_id, req.api_hash)
        try:
            acc = await accounts.create_account(
                name=req.name,
                api_id=api_id,
                api_hash=api_hash,
                phone=req.phone,
                proxy_url=req.proxy_url,
                is_default=req.is_default,
            )
            return _sanitize_account(acc)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/accounts/test-proxy")
    async def test_proxy(req: ProxyTestReq):
        return await accounts.test_proxy(req.proxy_url)

    @app.post("/api/accounts/import-string")
    async def import_string_session(req: ImportStringSessionReq):
        api_id, api_hash = await _resolve_telegram_app(req.api_id, req.api_hash)
        try:
            acc = await accounts.import_string_session(
                name=req.name,
                api_id=api_id,
                api_hash=api_hash,
                session_string=req.session_string,
                proxy_url=req.proxy_url,
                is_default=req.is_default,
            )
            return _sanitize_account(acc)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.patch("/api/accounts/{account_id}")
    async def patch_account(account_id: int, req: AccountPatchReq):
        try:
            acc = await accounts.update_account_settings(
                account_id=account_id,
                proxy_url=req.proxy_url,
                is_default=req.is_default,
                clear_quarantine=req.clear_quarantine,
            )
            return _sanitize_account(acc)
        except ValueError as exc:
            msg = str(exc)
            status_code = 404 if "not found" in msg.lower() else 400
            raise HTTPException(status_code=status_code, detail=msg)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/accounts/{account_id}/string-session")
    async def export_string_session(account_id: int):
        try:
            session_string = await accounts.export_string_session(account_id)
            return {"session_string": session_string}
        except ValueError as exc:
            msg = str(exc)
            status_code = 404 if "not found" in msg.lower() else 400
            raise HTTPException(status_code=status_code, detail=msg)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.delete("/api/accounts/{account_id}")
    async def delete_account(account_id: int):
        await accounts.delete_account(account_id)
        return {"ok": True}

    @app.post("/api/accounts/{account_id}/connect")
    async def connect_account(account_id: int):
        try:
            _, acc = await accounts.get_client(account_id, require_authorized=True)
            return _sanitize_account(acc)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/accounts/{account_id}/disconnect")
    async def disconnect_account(account_id: int):
        await accounts.disconnect_account(account_id)
        return {"ok": True}

    @app.post("/api/accounts/{account_id}/auth/phone/start")
    async def auth_phone_start(account_id: int, req: PhoneStartReq):
        try:
            return await accounts.start_phone_login(account_id, req.phone)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/accounts/{account_id}/auth/phone/verify")
    async def auth_phone_verify(account_id: int, req: PhoneVerifyReq):
        try:
            return await accounts.complete_phone_login(account_id, code=req.code, password=req.password)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/accounts/{account_id}/auth/qr/start")
    async def auth_qr_start(account_id: int):
        try:
            return await accounts.start_qr_login(account_id)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/accounts/{account_id}/auth/qr/status")
    async def auth_qr_status(account_id: int):
        return await accounts.get_qr_status(account_id)

    @app.post("/api/accounts/{account_id}/auth/qr/2fa")
    async def auth_qr_2fa(account_id: int, req: Qr2FAReq):
        try:
            return await accounts.complete_qr_2fa(account_id, req.password)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/accounts/{account_id}/dialogs")
    async def list_dialogs(account_id: int, limit: int = Query(default=200, ge=1, le=500)):
        try:
            return await accounts.list_dialogs(account_id=account_id, limit=limit)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    # ------------------------------------------------------------------
    # Targets / Chats & Scraping Triggers
    # ------------------------------------------------------------------
    @app.get("/api/chats")
    async def list_chats():
        return await db.list_chats()

    @app.post("/api/chats/resolve")
    async def resolve_chat(req: ResolveTargetReq):
        try:
            return await scraper.resolve_target(
                target=req.target,
                account_id=req.account_id,
                download_avatar=req.download_avatar,
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/chats/inspect")
    async def inspect_chat(req: PublicScrapeReq):
        try:
            return await public_scraper.inspect(target=req.target, proxy_url=req.proxy_url)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/chats/public-scrape")
    async def public_scrape(req: PublicScrapeReq):
        try:
            return await jobs.submit_job(
                job_type="scrape_public",
                params={
                    "target": req.target,
                    "limit": req.limit,
                    "download_media": req.download_media,
                    "resume_backfill": req.resume_backfill,
                    "proxy_url": req.proxy_url,
                },
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.patch("/api/chats/{chat_id}")
    async def patch_chat(chat_id: int, req: ChatPatchReq):
        c = await db.get_chat(chat_id)
        if not c:
            raise HTTPException(status_code=404, detail="Chat not found")
        return await db.upsert_chat({"id": chat_id, "monitor_live": 1 if req.monitor_live else 0})

    @app.delete("/api/chats/{chat_id}")
    async def delete_chat(chat_id: int):
        await db.delete_chat(chat_id)
        media_root = cfg.media_dir.resolve()
        chat_media_dir = (media_root / str(chat_id)).resolve()
        if (
            chat_media_dir.is_relative_to(media_root)
            and chat_media_dir != media_root
            and chat_media_dir.is_dir()
        ):
            await asyncio.to_thread(shutil.rmtree, chat_media_dir, ignore_errors=True)
        await jobs.reload_schedules()
        return {"ok": True}

    @app.get("/api/chats/{chat_id}/topics")
    async def list_chat_topics(chat_id: int):
        return await db.list_forum_topics(chat_id)

    @app.post("/api/chats/{chat_id}/scrape-messages")
    async def trigger_scrape_messages(chat_id: int, req: ScrapeMessagesReq):
        c = await db.get_chat(chat_id)
        if not c:
            raise HTTPException(status_code=404, detail="Chat not found")
        return await jobs.submit_job(
            job_type="scrape_messages",
            account_id=req.account_id or c.get("account_id"),
            chat_id=chat_id,
            params=req.model_dump(exclude={"account_id"}),
        )

    @app.post("/api/chats/{chat_id}/scrape-members")
    async def trigger_scrape_members(chat_id: int, req: ScrapeMembersReq):
        c = await db.get_chat(chat_id)
        if not c:
            raise HTTPException(status_code=404, detail="Chat not found")
        if req.aggressive and not req.confirm_danger:
            raise HTTPException(
                status_code=400,
                detail=(
                    "Aggressive a-z/0-9 member scraping carries high Telegram account freeze/ban risk. "
                    "Set confirm_danger=true to explicitly confirm."
                ),
            )
        return await jobs.submit_job(
            job_type="scrape_members",
            account_id=req.account_id or c.get("account_id"),
            chat_id=chat_id,
            params=req.model_dump(exclude={"account_id"}),
        )

    @app.post("/api/chats/{chat_id}/download-media")
    async def trigger_download_media(
        chat_id: int,
        req: DownloadMediaReq = Body(default_factory=DownloadMediaReq),
    ):
        c = await db.get_chat(chat_id)
        if not c:
            raise HTTPException(status_code=404, detail="Chat not found")
        return await jobs.submit_job(
            job_type="download_media",
            account_id=req.account_id or c.get("account_id"),
            chat_id=chat_id,
            params=req.model_dump(exclude={"account_id"}),
        )

    # ------------------------------------------------------------------
    # Messages, Threads & Edit History
    # ------------------------------------------------------------------
    @app.get("/api/messages")
    async def search_messages(
        q: str = "",
        chat_id: int | None = None,
        sender_id: int | None = None,
        media_type: str = "",
        has_media: bool | None = None,
        entity_value: str = "",
        date_from: str = "",
        date_to: str = "",
        min_views: int | None = None,
        only_deleted: bool = False,
        only_edited: bool = False,
        ai_category: str = "",
        topic_id: int | None = None,
        reply_to_msg_id: int | None = None,
        reply_to_top_id: int | None = None,
        sort_by: str = "date_desc",
        limit: int = Query(default=50, ge=1, le=500),
        offset: int = Query(default=0, ge=0),
    ):
        items, total = await db.search_messages(
            q=q,
            chat_id=chat_id,
            sender_id=sender_id,
            media_type=media_type,
            has_media=has_media,
            entity_value=entity_value,
            date_from=date_from,
            date_to=date_to,
            min_views=min_views,
            only_deleted=only_deleted,
            only_edited=only_edited,
            ai_category=ai_category,
            topic_id=topic_id,
            reply_to_msg_id=reply_to_msg_id,
            reply_to_top_id=reply_to_top_id,
            sort_by=sort_by,
            limit=limit,
            offset=offset,
        )
        return {"items": items, "total": total, "limit": limit, "offset": offset}

    @app.get("/api/messages/{chat_id}/{msg_id}/edits")
    async def get_message_edits(chat_id: int, msg_id: int):
        return await db.get_message_edits(chat_id, msg_id)

    @app.get("/api/messages/{chat_id}/{msg_id}/thread")
    async def get_message_thread(
        chat_id: int,
        msg_id: int,
        limit: int = Query(default=200, ge=1, le=1000),
    ):
        return await db.get_thread_messages(chat_id, msg_id, limit=limit)

    # ------------------------------------------------------------------
    # Media Gallery & Safe File Serving
    # ------------------------------------------------------------------
    @app.get("/api/media")
    async def list_media(
        chat_id: int | None = None,
        media_type: str = "",
        downloaded_only: bool = True,
        limit: int = Query(default=60, ge=1, le=200),
        offset: int = Query(default=0, ge=0),
    ):
        items, total = await db.list_media(
            chat_id=chat_id,
            media_type=media_type,
            downloaded_only=downloaded_only,
            limit=limit,
            offset=offset,
        )
        return {"items": items, "total": total}

    @app.get("/api/media/{media_id}/file")
    async def serve_media_file(media_id: int):
        mf = await db.get_media(media_id)
        if not mf or not mf.get("local_path"):
            raise HTTPException(status_code=404, detail="Media file not downloaded")
        target = Path(mf["local_path"])
        if not safe_file_within(target, cfg.media_dir):
            raise HTTPException(status_code=404, detail="Media file not found")

        resolved = target.resolve()
        raw_name = mf.get("file_name") or resolved.name
        safe_fname = sanitize_filename(raw_name, fallback=resolved.name)
        mime_lower = (mf.get("mime_type") or "").strip().lower()
        ext_target = resolved.suffix.lower()
        ext_name = Path(raw_name).suffix.lower()

        is_dangerous = (
            ext_target in DANGEROUS_MEDIA_EXTS
            or ext_name in DANGEROUS_MEDIA_EXTS
            or any(tok in mime_lower for tok in DANGEROUS_MIME_SUBSTRINGS)
        )
        headers = {"X-Content-Type-Options": "nosniff"}
        if is_dangerous:
            return FileResponse(
                resolved,
                media_type="application/octet-stream",
                filename=safe_fname,
                content_disposition_type="attachment",
                headers=headers,
            )
        return FileResponse(
            resolved,
            media_type=mf.get("mime_type") or None,
            filename=safe_fname,
            content_disposition_type="inline",
            headers=headers,
        )

    # ------------------------------------------------------------------
    # Users & Members
    # ------------------------------------------------------------------
    @app.get("/api/users")
    async def list_users(
        chat_id: int | None = None,
        q: str = "",
        role: str = "",
        only_bots: bool | None = None,
        only_premium: bool | None = None,
        multi_chat_only: bool = False,
        limit: int = Query(default=100, ge=1, le=500),
        offset: int = Query(default=0, ge=0),
    ):
        items, total = await db.list_users(
            chat_id=chat_id,
            q=q,
            role=role,
            only_bots=only_bots,
            only_premium=only_premium,
            multi_chat_only=multi_chat_only,
            limit=limit,
            offset=offset,
        )
        return {"items": items, "total": total}

    # ------------------------------------------------------------------
    # Live Monitor, Alert Rules & Alerts
    # ------------------------------------------------------------------
    @app.get("/api/live/status")
    async def live_status():
        return live_monitor.status()

    @app.post("/api/live/start")
    async def live_start(req: LiveStartReq):
        return await live_monitor.start(listen_all_chats=req.listen_all_chats)

    @app.post("/api/live/stop")
    async def live_stop():
        return await live_monitor.stop()

    def _validate_rule_fields(regex_pattern: str | None, webhook_url: str | None) -> None:
        if regex_pattern is not None and regex_pattern.strip():
            try:
                RuleEngine.validate_regex(regex_pattern)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc))
        if webhook_url is not None and webhook_url.strip():
            try:
                validate_outbound_url(
                    webhook_url,
                    allow_private=True,
                    require_https=False,
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=f"Invalid webhook_url: {exc}")

    @app.get("/api/rules")
    async def list_rules():
        return await db.list_alert_rules()

    @app.post("/api/rules")
    async def create_rule(req: AlertRuleReq):
        _validate_rule_fields(req.regex_pattern, req.webhook_url)
        return await db.create_alert_rule(req.model_dump())

    @app.patch("/api/rules/{rule_id}")
    async def update_rule(rule_id: int, req: AlertRulePatchReq):
        data = req.model_dump(exclude_unset=True)
        _validate_rule_fields(data.get("regex_pattern"), data.get("webhook_url"))
        if not data:
            existing = next((r for r in await db.list_alert_rules() if int(r["id"]) == rule_id), None)
            if not existing:
                raise HTTPException(status_code=404, detail="Rule not found")
            return existing
        updated = await db.update_alert_rule(rule_id, data)
        if not updated:
            raise HTTPException(status_code=404, detail="Rule not found")
        return updated

    @app.delete("/api/rules/{rule_id}")
    async def delete_rule(rule_id: int):
        await db.delete_alert_rule(rule_id)
        return {"ok": True}

    @app.post("/api/rules/test-webhook")
    async def test_webhook(req: WebhookTestReq):
        try:
            validate_outbound_url(
                req.webhook_url,
                allow_private=cfg.allow_private_webhooks,
                require_https=not cfg.allow_private_webhooks,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        rt = await db.get_all_settings()
        dispatcher = WebhookDispatcher(
            secret=rt.get("webhook_secret") or cfg.webhook_secret,
            allow_private_webhooks=cfg.allow_private_webhooks,
        )
        status = await dispatcher.send(
            req.webhook_url,
            req.webhook_format,
            {
                "rule_name": "Webhook Test",
                "chat_id": 0,
                "chat_title": "TeleHarvest System",
                "msg_id": 1,
                "matched_term": "test_ping",
                "excerpt": "TeleHarvest webhook connection test succeeded.",
                "permalink": "",
            },
        )
        return {"status": status}

    @app.get("/api/alerts")
    async def list_alerts(limit: int = Query(default=100, ge=1, le=500), unread_only: bool = False):
        return await db.list_alerts(limit=limit, unread_only=unread_only)

    @app.post("/api/alerts/mark-read")
    async def mark_alerts_read(alert_id: int | None = None):
        await db.mark_alerts_read(alert_id)
        return {"ok": True}

    # ------------------------------------------------------------------
    # AI Intelligence
    # ------------------------------------------------------------------
    @app.post("/api/ai/digest")
    async def ai_digest(req: AiDigestReq):
        try:
            return await ai_engine.generate_digest(**req.model_dump())
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/ai/classify")
    async def ai_classify(req: AiClassifyReq):
        try:
            return await ai_engine.classify_messages(**req.model_dump())
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/ai/ask")
    async def ai_ask(req: AiAskReq):
        try:
            return await ai_engine.ask_question(**req.model_dump())
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/ai/reports")
    async def ai_reports(limit: int = Query(default=50, ge=1, le=200)):
        return await db.list_ai_reports(limit=limit)

    @app.post("/api/ai/ocr")
    async def ai_ocr(req: AiOcrReq):
        try:
            return await ai_engine.ocr_media(**req.model_dump())
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/ai/transcribe")
    async def ai_transcribe(req: AiTranscribeReq):
        try:
            return await ai_engine.transcribe_media(**req.model_dump())
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/ai/translate")
    async def ai_translate(req: AiTranslateReq):
        try:
            return await ai_engine.translate_messages(**req.model_dump())
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/ai/embed")
    async def ai_embed(req: AiEmbedReq):
        try:
            return await ai_engine.index_embeddings(**req.model_dump())
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/ai/semantic-search")
    async def ai_semantic_search(req: SemanticSearchReq):
        try:
            return await ai_engine.semantic_search(**req.model_dump())
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    # ------------------------------------------------------------------
    # Discovery, Stories & BI Analytics
    # ------------------------------------------------------------------
    @app.post("/api/discover/similar")
    async def discover_similar(req: DiscoverSimilarReq):
        try:
            return await scraper.discover_similar_channels(
                target=req.target,
                account_id=req.account_id,
                depth=req.depth,
                max_channels=req.max_channels,
                include_forwards=req.include_forwards,
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/discover/edges")
    async def discover_edges(
        source_chat_id: int | None = None,
        edge_type: str | None = None,
        limit: int = Query(default=300, ge=1, le=2000),
    ):
        edges = await db.list_channel_edges(source_chat_id=source_chat_id, edge_type=edge_type, limit=limit)
        return {"edges": edges, "count": len(edges)}

    @app.post("/api/discover/global-search")
    async def discover_global_search(req: GlobalSearchReq):
        try:
            return await scraper.global_search(
                query=req.query,
                account_id=req.account_id,
                search_type=req.search_type,
                limit=req.limit,
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/stories")
    async def list_stories(
        chat_id: int | None = None,
        limit: int = Query(default=60, ge=1, le=300),
        offset: int = Query(default=0, ge=0),
    ):
        items, total = await db.list_stories(chat_id=chat_id, limit=limit, offset=offset)
        return {"items": items, "total": total}

    @app.post("/api/chats/{chat_id}/scrape-stories")
    async def scrape_chat_stories(chat_id: int, req: ScrapeStoriesReq):
        try:
            return await scraper.scrape_stories(
                chat_id=chat_id,
                account_id=req.account_id,
                download_media=req.download_media,
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/stories/media/{chat_id}/{story_id}")
    async def serve_story_media(chat_id: int, story_id: int):
        st = await db.get_story(chat_id, story_id)
        if not st or not st.get("local_path"):
            raise HTTPException(status_code=404, detail="Story media not found")
        target = Path(st["local_path"])
        if not safe_file_within(target, cfg.media_dir):
            raise HTTPException(status_code=404, detail="Story media not found")
        return FileResponse(target.resolve(), headers={"X-Content-Type-Options": "nosniff"})

    @app.get("/api/chats/{chat_id}/bi-stats")
    async def chat_bi_stats(chat_id: int, account_id: int | None = None):
        return await scraper.get_broadcast_stats(chat_id=chat_id, account_id=account_id)

    @app.get("/api/analytics/bi")
    async def all_bi_metrics(chat_id: int | None = None, days: int = Query(default=30, ge=1, le=365)):
        return {"items": await db.get_channel_bi_metrics(chat_id=chat_id, days=days)}

    # ------------------------------------------------------------------
    # Analytics
    # ------------------------------------------------------------------
    @app.get("/api/analytics")
    async def get_analytics(chat_id: int | None = None, days: int = Query(default=30, ge=1, le=365)):
        return await db.get_analytics(chat_id=chat_id, days=days)

    # ------------------------------------------------------------------
    # Jobs, Schedules & Exports
    # ------------------------------------------------------------------
    @app.get("/api/jobs")
    async def list_jobs(limit: int = Query(default=80, ge=1, le=300)):
        return await db.list_jobs(limit=limit)

    @app.post("/api/jobs/{job_id}/pause")
    async def pause_job(job_id: int):
        try:
            return await jobs.pause_job(job_id)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    @app.post("/api/jobs/{job_id}/resume")
    async def resume_job(job_id: int):
        return await jobs.resume_job(job_id)

    @app.post("/api/jobs/{job_id}/cancel")
    async def cancel_job(job_id: int):
        return await jobs.cancel_job(job_id)

    @app.get("/api/schedules")
    async def list_schedules():
        return await db.list_schedules()

    @app.post("/api/schedules")
    async def create_schedule(req: ScheduleCreateReq):
        try:
            jobs.validate_schedule(
                job_type=req.job_type,
                cron_expr=req.cron_expr,
                chat_id=req.chat_id,
                params=req.params,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        created = await db.create_schedule(req.model_dump())
        await jobs.reload_schedules()
        return created

    @app.patch("/api/schedules/{schedule_id}")
    async def patch_schedule(schedule_id: int, req: SchedulePatchReq):
        existing = next((s for s in await db.list_schedules() if int(s["id"]) == schedule_id), None)
        if not existing:
            raise HTTPException(status_code=404, detail="Schedule not found")

        patch_data = req.model_dump(exclude_unset=True)
        raw_params = existing.get("params_json") or "{}"
        try:
            existing_params = json.loads(raw_params) if isinstance(raw_params, str) else (raw_params or {})
            if not isinstance(existing_params, dict):
                existing_params = {}
        except json.JSONDecodeError:
            existing_params = {}

        merged_job_type = patch_data.get("job_type", existing.get("job_type") or "")
        merged_cron = patch_data.get("cron_expr", existing.get("cron_expr") or "")
        merged_chat_id = patch_data["chat_id"] if "chat_id" in patch_data else existing.get("chat_id")
        merged_params = patch_data["params"] if "params" in patch_data else existing_params

        try:
            jobs.validate_schedule(
                job_type=str(merged_job_type),
                cron_expr=str(merged_cron),
                chat_id=merged_chat_id,
                params=merged_params,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

        db_updates: dict[str, Any] = {}
        for k in ("name", "cron_expr", "job_type", "chat_id"):
            if k in patch_data:
                db_updates[k] = patch_data[k]
        if "enabled" in patch_data:
            db_updates["enabled"] = 1 if patch_data["enabled"] else 0
        if "params" in patch_data:
            db_updates["params_json"] = json.dumps(patch_data["params"] or {}, ensure_ascii=False)

        if db_updates:
            await db.update_schedule(schedule_id, **db_updates)
            await jobs.reload_schedules()

        updated = next((s for s in await db.list_schedules() if int(s["id"]) == schedule_id), existing)
        return {**updated, "ok": True}

    @app.delete("/api/schedules/{schedule_id}")
    async def delete_schedule(schedule_id: int):
        await db.delete_schedule(schedule_id)
        await jobs.reload_schedules()
        return {"ok": True}

    @app.get("/api/exports")
    async def list_exports():
        return exporter.list_exports()

    @app.post("/api/exports")
    async def create_export(req: ExportReq):
        try:
            return await exporter.export(
                fmt=req.format,
                chat_id=req.chat_id,
                q=req.q,
                date_from=req.date_from,
                date_to=req.date_to,
                limit=req.limit,
                include_members=req.include_members,
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/exports/{file_name}")
    async def download_export(file_name: str):
        safe = sanitize_filename(file_name)
        target = cfg.exports_dir / safe
        if not safe_file_within(target, cfg.exports_dir):
            raise HTTPException(status_code=404, detail="Export file not found")
        return FileResponse(
            target.resolve(),
            filename=safe,
            headers={"X-Content-Type-Options": "nosniff"},
        )

    # ------------------------------------------------------------------
    # Settings
    # ------------------------------------------------------------------
    @app.get("/api/settings")
    async def get_settings():
        rt = await db.get_all_settings()
        eff_gemini_key = rt.get("gemini_api_key") or cfg.gemini_api_key
        eff_openai_key = rt.get("openai_api_key") or cfg.openai_api_key
        eff_webhook_secret = rt.get("webhook_secret") or cfg.webhook_secret

        def _rt_float(key: str, fallback: float) -> float:
            raw = rt.get(key)
            if raw is not None and str(raw).strip() != "":
                try:
                    return float(raw)
                except (ValueError, TypeError):
                    pass
            return fallback

        def _rt_int(key: str, fallback: int) -> int:
            raw = rt.get(key)
            if raw is not None and str(raw).strip() != "":
                try:
                    return int(float(raw))
                except (ValueError, TypeError):
                    pass
            return fallback

        return {
            "ai_provider": rt.get("ai_provider") or cfg.ai_provider,
            "gemini_model": rt.get("gemini_model") or cfg.gemini_model,
            "gemini_api_key_set": bool(eff_gemini_key),
            "gemini_api_key_masked": mask_secret(eff_gemini_key),
            "openai_base_url": rt.get("openai_base_url") or cfg.openai_base_url,
            "openai_model": rt.get("openai_model") or cfg.openai_model,
            "openai_api_key_set": bool(eff_openai_key),
            "openai_api_key_masked": mask_secret(eff_openai_key),
            "ollama_base_url": rt.get("ollama_base_url") or cfg.ollama_base_url,
            "ollama_model": rt.get("ollama_model") or cfg.ollama_model,
            "groq_model": rt.get("groq_model") or cfg.groq_model,
            "groq_api_key_set": bool(rt.get("groq_api_key") or cfg.groq_api_key),
            "openrouter_model": rt.get("openrouter_model") or cfg.openrouter_model,
            "openrouter_api_key_set": bool(rt.get("openrouter_api_key") or cfg.openrouter_api_key),
            "cloudflare_model": rt.get("cloudflare_model") or cfg.cloudflare_model,
            "cloudflare_api_token_set": bool(rt.get("cloudflare_api_token") or cfg.cloudflare_api_token),
            "prefer_local_ai": cfg.prefer_local_ai,
            "local_whisper_model": rt.get("local_whisper_model") or cfg.local_whisper_model,
            "local_ai": local_ai.status(),
            "safety_preset": rt.get("safety_preset") or cfg.safety_preset,
            "default_min_delay": _rt_float("default_min_delay", cfg.default_min_delay),
            "default_max_delay": _rt_float("default_max_delay", cfg.default_max_delay),
            "max_media_size_mb": _rt_int("max_media_size_mb", cfg.max_media_size_mb),
            "flood_wait_max_sleep": _rt_int("flood_wait_max_sleep", cfg.flood_wait_max_sleep),
            "webhook_secret_set": bool(eff_webhook_secret),
            "allow_private_webhooks": cfg.allow_private_webhooks,
            "auth_required": bool((cfg.api_token or "").strip()),
            "db_path": str(cfg.db_path),
            "db_size_bytes": cfg.db_path.stat().st_size if cfg.db_path.exists() else 0,
        }

    @app.put("/api/settings")
    async def put_settings(req: SettingsUpdateReq):
        raw_updates = req.updates or {}
        rt_before = await db.get_all_settings()

        allowed_keys = {
            "ai_provider",
            "gemini_api_key",
            "gemini_model",
            "openai_api_key",
            "openai_base_url",
            "openai_model",
            "ollama_base_url",
            "ollama_model",
            "groq_api_key",
            "groq_model",
            "openrouter_api_key",
            "openrouter_model",
            "cloudflare_account_id",
            "cloudflare_api_token",
            "cloudflare_model",
            "prefer_local_ai",
            "local_whisper_model",
            "safety_preset",
            "default_min_delay",
            "default_max_delay",
            "max_media_size_mb",
            "flood_wait_max_sleep",
            "webhook_secret",
            "allow_private_webhooks",
        }
        clean = {k: v for k, v in raw_updates.items() if k in allowed_keys and v is not None}

        # Avoid overwriting secrets with empty strings unless explicitly cleared via clear_* flags
        for sk in _SECRET_SETTINGS:
            if sk in clean and str(clean[sk]).strip() == "":
                clean.pop(sk, None)

        # Validate safety_preset
        if "safety_preset" in clean:
            preset = str(clean["safety_preset"]).strip().lower()
            if preset not in SAFETY_PRESETS:
                raise HTTPException(
                    status_code=400,
                    detail=f"Invalid safety_preset '{preset}'. Must be one of: {', '.join(SAFETY_PRESETS.keys())}",
                )
            clean["safety_preset"] = preset
            if "default_min_delay" not in clean and "default_max_delay" not in clean:
                pmin, pmax = SAFETY_PRESETS[preset]
                clean["default_min_delay"] = pmin
                clean["default_max_delay"] = pmax

        # Validate numeric ranges before saving
        cur_min = (
            float(rt_before["default_min_delay"])
            if rt_before.get("default_min_delay") not in (None, "")
            else cfg.default_min_delay
        )
        cur_max = (
            float(rt_before["default_max_delay"])
            if rt_before.get("default_max_delay") not in (None, "")
            else cfg.default_max_delay
        )

        if "default_min_delay" in clean:
            try:
                new_min = float(clean["default_min_delay"])
            except (ValueError, TypeError):
                raise HTTPException(status_code=400, detail="default_min_delay must be a number")
            if new_min < 0:
                raise HTTPException(status_code=400, detail="default_min_delay must be >= 0")
            clean["default_min_delay"] = new_min
        else:
            new_min = cur_min

        if "default_max_delay" in clean:
            try:
                new_max = float(clean["default_max_delay"])
            except (ValueError, TypeError):
                raise HTTPException(status_code=400, detail="default_max_delay must be a number")
            if new_max < new_min:
                raise HTTPException(
                    status_code=400,
                    detail="default_max_delay must be >= default_min_delay",
                )
            clean["default_max_delay"] = new_max
        elif "default_min_delay" in clean and cur_max < new_min:
            raise HTTPException(
                status_code=400,
                detail="default_max_delay must be >= default_min_delay",
            )

        if "max_media_size_mb" in clean:
            try:
                mm = int(float(clean["max_media_size_mb"]))
            except (ValueError, TypeError):
                raise HTTPException(status_code=400, detail="max_media_size_mb must be an integer")
            if mm < 1 or mm > 2000:
                raise HTTPException(status_code=400, detail="max_media_size_mb must be between 1 and 2000")
            clean["max_media_size_mb"] = mm

        if "flood_wait_max_sleep" in clean:
            try:
                fw = int(float(clean["flood_wait_max_sleep"]))
            except (ValueError, TypeError):
                raise HTTPException(status_code=400, detail="flood_wait_max_sleep must be an integer")
            if fw < 10 or fw > 86400:
                raise HTTPException(
                    status_code=400,
                    detail="flood_wait_max_sleep must be between 10 and 86400 seconds",
                )
            clean["flood_wait_max_sleep"] = fw

        if "allow_private_webhooks" in clean:
            apw = _parse_bool_flag(clean["allow_private_webhooks"])
            clean["allow_private_webhooks"] = "true" if apw else "false"
        if "prefer_local_ai" in clean:
            clean["prefer_local_ai"] = "true" if _parse_bool_flag(clean["prefer_local_ai"]) else "false"
        if "ai_provider" in clean:
            prov = str(clean["ai_provider"]).strip().lower()
            if prov not in ("auto", *AIEngine.AUTO_ORDER):
                raise HTTPException(status_code=400, detail=f"Invalid ai_provider '{prov}'")
            clean["ai_provider"] = prov

        # Validate URL syntax for base URLs if provided
        for url_key in ("openai_base_url", "ollama_base_url"):
            if url_key in clean and str(clean[url_key]).strip():
                try:
                    clean[url_key] = validate_outbound_url(
                        str(clean[url_key]),
                        allow_private=True,
                        require_https=False,
                    )
                except ValueError as exc:
                    raise HTTPException(status_code=400, detail=f"Invalid {url_key}: {exc}")

        # Handle explicit secret clear flags
        if _parse_bool_flag(raw_updates.get("clear_gemini_api_key")):
            await db.delete_setting("gemini_api_key")
            cfg.gemini_api_key = ""
            clean.pop("gemini_api_key", None)

        if _parse_bool_flag(raw_updates.get("clear_openai_api_key")):
            await db.delete_setting("openai_api_key")
            cfg.openai_api_key = ""
            clean.pop("openai_api_key", None)

        if _parse_bool_flag(raw_updates.get("clear_webhook_secret")):
            await db.delete_setting("webhook_secret")
            cfg.webhook_secret = ""
            clean.pop("webhook_secret", None)

        # Security fix: if openai_base_url is changed without supplying a new openai_api_key,
        # wipe the stored openai_api_key to prevent accidental exfiltration to a new host.
        if "openai_base_url" in clean:
            old_base = (rt_before.get("openai_base_url") or cfg.openai_base_url or "").strip().rstrip("/")
            new_base = str(clean["openai_base_url"]).strip().rstrip("/")
            if new_base and new_base != old_base and "openai_api_key" not in clean:
                await db.delete_setting("openai_api_key")
                cfg.openai_api_key = ""

        if clean:
            await db.set_settings(clean)

        cfg.apply_runtime_settings(await db.get_all_settings())
        return await get_settings()

    # ------------------------------------------------------------------
    # Static Frontend Bundle (SPA)
    # ------------------------------------------------------------------
    static_dir = Path(__file__).parent / "static"
    if (static_dir / "assets").exists():
        app.mount("/assets", StaticFiles(directory=str(static_dir / "assets")), name="assets")

    @app.get("/{full_path:path}")
    async def spa_fallback(full_path: str):
        if full_path.startswith("api/") or full_path == "ws":
            return JSONResponse(status_code=404, content={"detail": "Not found"})
        index_html = static_dir / "index.html"
        if index_html.exists():
            return FileResponse(index_html)
        return JSONResponse(
            content={
                "name": "TeleHarvest API",
                "docs": "/docs",
                "note": "Frontend bundle not built yet. Run `npm run build` in frontend/.",
            }
        )

    return app


app = create_app()
