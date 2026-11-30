"""Real-time Telegram live event monitor, alert rule engine, and webhook/forward dispatcher."""

from __future__ import annotations

import asyncio
from collections import OrderedDict, deque
import json
import logging
import time
from typing import Any, Callable, Coroutine

import httpx
import regex
from telethon import events
from telethon.errors import (
    AuthKeyDuplicatedError,
    AuthKeyUnregisteredError,
    FloodWaitError,
    FrozenMethodInvalidError,
    PeerFloodError,
    RPCError,
    SessionRevokedError,
    UserDeactivatedBanError,
)
from telethon.tl.types import User

from .accounts import AccountManager, AccountSafetyError
from .config import Settings
from .db import Database
from .scraper import _user_to_dict, extract_mtproto_message
from .security import sign_webhook_payload, validate_outbound_url

logger = logging.getLogger("tgscrape.listener")

BroadcastCB = Callable[[dict[str, Any]], Coroutine[Any, Any, None]]

MAX_REGEX_TEXT_LEN = 10_000
AUTO_FORWARD_MAX_PER_WINDOW = 10
AUTO_FORWARD_WINDOW_SECONDS = 60.0
REGEX_EVAL_TIMEOUT_SECONDS = 1.0
DEDUP_TTL_SECONDS = 600.0
DEDUP_MAX_ENTRIES = 5000

AUTO_FORWARD_SAFETY_ERRORS = (
    PeerFloodError,
    FloodWaitError,
    FrozenMethodInvalidError,
    AuthKeyDuplicatedError,
    AuthKeyUnregisteredError,
    UserDeactivatedBanError,
    SessionRevokedError,
)


class RuleEngine:
    """Stateless, pure rule evaluator for incoming messages."""

    @staticmethod
    def validate_regex(pattern: str) -> None:
        """Validate regex pattern syntax, raising ValueError if invalid."""
        cleaned = (pattern or "").strip()
        if not cleaned:
            return
        try:
            regex.compile(cleaned)
        except regex.error as exc:
            raise ValueError(f"Invalid regex pattern: {exc}") from exc

    @staticmethod
    def evaluate(rule: dict[str, Any], message: dict[str, Any]) -> str | None:
        """Return matched term/reason if the message triggers this rule, else None."""
        if not rule.get("enabled"):
            return None

        # Chat scope filter
        chat_ids = json.loads(rule.get("chat_ids_json") or "[]")
        if chat_ids and int(message["chat_id"]) not in [int(c) for c in chat_ids]:
            return None

        # Media-only filter
        if rule.get("media_only") and not message.get("has_media"):
            return None

        # Minimum views filter
        min_views = int(rule.get("min_views") or 0)
        if min_views > 0 and int(message.get("views") or 0) < min_views:
            return None

        # Sender filter
        sender_filter = (rule.get("sender_filter") or "").strip().lower()
        if sender_filter:
            s_user = (message.get("sender_username") or "").lower()
            s_name = (message.get("sender_name") or "").lower()
            s_id = str(message.get("sender_id") or "")
            clean_f = sender_filter.lstrip("@")
            if clean_f not in s_user and clean_f not in s_name and clean_f != s_id:
                return None

        text = message.get("text") or ""
        text_lower = text.lower()

        keywords: list[str] = json.loads(rule.get("keywords_json") or "[]")
        regex_pattern = (rule.get("regex_pattern") or "").strip()

        # If neither keyword nor regex is specified, the structural filters above suffice
        if not keywords and not regex_pattern:
            return "rule:match"

        for kw in keywords:
            k = str(kw).strip()
            if k and k.lower() in text_lower:
                return f"keyword:{k}"

        if regex_pattern:
            try:
                bounded_text = text[:MAX_REGEX_TEXT_LEN]
                # `regex` enforces a real timeout and releases the GIL, so catastrophic
                # backtracking (ReDoS, e.g. (a+)+$) can't freeze the event loop like stdlib `re`.
                m = regex.search(
                    regex_pattern,
                    bounded_text,
                    regex.IGNORECASE | regex.MULTILINE,
                    concurrent=True,
                    timeout=REGEX_EVAL_TIMEOUT_SECONDS,
                )
                if m:
                    return f"regex:{m.group(0)[:80]}"
            except TimeoutError:
                logger.warning(
                    "Alert rule '%s' (id=%s) regex timed out after %.1fs; treating as no match.",
                    rule.get("name"),
                    rule.get("id"),
                    REGEX_EVAL_TIMEOUT_SECONDS,
                )
            except regex.error:
                pass

        return None

    @staticmethod
    async def evaluate_async(rule: dict[str, Any], message: dict[str, Any]) -> str | None:
        """Like evaluate(), but runs user-supplied regexes off the event loop with a hard timeout.

        A timed-out regex (e.g. catastrophic backtracking) is treated as no-match.
        """
        if not (rule.get("regex_pattern") or "").strip():
            return RuleEngine.evaluate(rule, message)
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(RuleEngine.evaluate, rule, message),
                timeout=REGEX_EVAL_TIMEOUT_SECONDS,
            )
        except asyncio.TimeoutError:
            logger.warning(
                "Alert rule '%s' (id=%s) regex timed out after %.1fs; treating as no match.",
                rule.get("name"),
                rule.get("id"),
                REGEX_EVAL_TIMEOUT_SECONDS,
            )
            return None


class WebhookDispatcher:
    """Dispatches alert payloads to Generic, Discord, or Slack webhooks with HMAC signing."""

    def __init__(self, secret: str = "", allow_private_webhooks: bool = False):
        self.secret = secret
        self.allow_private_webhooks = allow_private_webhooks

    def build_payload(self, fmt: str, alert_data: dict[str, Any]) -> dict[str, Any]:
        fmt = (fmt or "generic").lower()
        title = f"TeleHarvest Alert · {alert_data['rule_name']}"
        excerpt = (alert_data.get("excerpt") or "")[:1500]
        chat_title = alert_data.get("chat_title") or str(alert_data.get("chat_id"))
        matched = alert_data.get("matched_term") or ""
        link = alert_data.get("permalink") or ""

        if fmt == "discord":
            return {
                "username": "TeleHarvest",
                "embeds": [
                    {
                        "title": title,
                        "description": excerpt or "(no text)",
                        "url": link or None,
                        "color": 0x38BDF8,
                        "fields": [
                            {"name": "Chat", "value": chat_title, "inline": True},
                            {"name": "Matched", "value": f"`{matched}`", "inline": True},
                            {"name": "Msg ID", "value": str(alert_data.get("msg_id")), "inline": True},
                        ],
                    }
                ],
            }
        if fmt == "slack":
            text_line = f"*{title}*\n*Chat:* {chat_title} | *Match:* `{matched}`\n>{excerpt}"
            if link:
                text_line += f"\n<{link}|Open in Telegram>"
            return {"text": text_line}

        return {
            "event": "telegram.alert",
            "rule_name": alert_data["rule_name"],
            "chat_id": alert_data["chat_id"],
            "chat_title": chat_title,
            "msg_id": alert_data["msg_id"],
            "matched_term": matched,
            "excerpt": excerpt,
            "permalink": link,
        }

    async def send(self, url: str, fmt: str, alert_data: dict[str, Any]) -> str:
        if not url or not url.strip():
            return ""
        clean_url = url.strip()
        try:
            validated_url = validate_outbound_url(
                clean_url,
                allow_private=self.allow_private_webhooks,
                require_https=not self.allow_private_webhooks,
            )
        except ValueError as exc:
            return f"FAILED: {exc}"

        payload = self.build_payload(fmt, alert_data)
        raw_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers = {"Content-Type": "application/json", "User-Agent": "TeleHarvest/1.0"}
        if self.secret:
            headers["X-TGScrape-Signature"] = sign_webhook_payload(raw_bytes, self.secret)

        last_err = "delivery error"
        async with httpx.AsyncClient(timeout=12.0, follow_redirects=False) as client:
            for attempt in range(2):
                try:
                    resp = await client.post(validated_url, content=raw_bytes, headers=headers)
                    if 200 <= resp.status_code < 300:
                        return f"HTTP {resp.status_code}"
                    if 300 <= resp.status_code < 400:
                        last_err = f"HTTP {resp.status_code} (redirects blocked)"
                    else:
                        last_err = f"HTTP {resp.status_code}"
                except httpx.TimeoutException:
                    last_err = "request timeout"
                except httpx.RequestError:
                    last_err = "connection error"
                except Exception:
                    last_err = "delivery error"
                if attempt == 0:
                    await asyncio.sleep(1.0)
        return f"FAILED: {last_err}"


class LiveMonitor:
    """Subscribes connected Telethon accounts to real-time new/edit/delete events."""

    def __init__(
        self,
        db: Database,
        accounts: AccountManager,
        settings: Settings,
        broadcast: BroadcastCB | None = None,
    ):
        self.db = db
        self.accounts = accounts
        self.settings = settings
        self.broadcast = broadcast
        self.dispatcher = WebhookDispatcher(
            secret=settings.webhook_secret,
            allow_private_webhooks=settings.allow_private_webhooks,
        )
        self.active = False
        self.listen_all_chats = False
        self._attached_accounts: set[int] = set()
        self._handlers: dict[int, list[Any]] = {}
        self._forward_buckets: dict[int, deque[float]] = {}
        # (chat_id, msg_id, account_scope, edit_ts) -> monotonic time; dedups events seen by several accounts.
        self._seen_messages: OrderedDict[tuple[int, int, int, float], float] = OrderedDict()
        self.accounts.register_disconnect_hook(self.detach_account)

    async def _emit(self, payload: dict[str, Any]) -> None:
        if self.broadcast:
            try:
                await self.broadcast(payload)
            except Exception:
                pass

    def detach_account(self, account_id: int) -> None:
        """Detach event handlers and clear monitor tracking when an account disconnects."""
        aid = int(account_id)
        hlist = self._handlers.pop(aid, [])
        client = self.accounts.clients.get(aid)
        if client and hlist:
            for fn, ev in hlist:
                try:
                    client.remove_event_handler(fn, ev)
                except Exception:
                    pass
        self._attached_accounts.discard(aid)
        self._forward_buckets.pop(aid, None)
        if self.active and not self._attached_accounts:
            self.active = False

    def _claim_message(self, key: tuple[int, int, int, float]) -> bool:
        """Return True if this (chat, msg, edit) event is new; False if another account already handled it."""
        now = time.monotonic()
        seen = self._seen_messages
        while seen:
            oldest_key, ts = next(iter(seen.items()))
            if now - ts > DEDUP_TTL_SECONDS or len(seen) >= DEDUP_MAX_ENTRIES:
                seen.pop(oldest_key)
            else:
                break
        if key in seen:
            return False
        seen[key] = now
        return True

    def _consume_forward_token(self, account_id: int) -> bool:
        """Per-account sliding-window rate limiter (max 10 auto-forwards per 60s)."""
        now = time.monotonic()
        bucket = self._forward_buckets.setdefault(account_id, deque())
        cutoff = now - AUTO_FORWARD_WINDOW_SECONDS
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= AUTO_FORWARD_MAX_PER_WINDOW:
            return False
        bucket.append(now)
        return True

    async def start(self, listen_all_chats: bool = False) -> dict[str, Any]:
        self.listen_all_chats = listen_all_chats
        attached = 0

        for acc in await self.db.list_accounts():
            aid = int(acc["id"])
            if aid in self._attached_accounts:
                attached += 1
                continue
            try:
                client, _ = await self.accounts.get_client(aid, require_authorized=True)
                self._attach_handlers(client, aid)
                self._attached_accounts.add(aid)
                attached += 1
            except Exception as exc:
                logger.warning("LiveMonitor could not attach account %s: %s", acc["name"], exc)

        self.active = attached > 0
        await self._emit({"type": "live_status", "active": self.active, "attached_accounts": attached})
        result: dict[str, Any] = {
            "active": self.active,
            "attached_accounts": attached,
            "listen_all_chats": self.listen_all_chats,
        }
        if not self.active:
            result["note"] = "No authorized connected Telegram accounts available to attach. Connect an account first."
        return result

    async def stop(self) -> dict[str, Any]:
        self.active = False
        for aid in list(self._handlers.keys()):
            self.detach_account(aid)
        self._handlers.clear()
        self._attached_accounts.clear()
        await self._emit({"type": "live_status", "active": False, "attached_accounts": 0})
        return {
            "active": False,
            "attached_accounts": 0,
            "listen_all_chats": self.listen_all_chats,
        }

    def status(self) -> dict[str, Any]:
        return {
            "active": self.active,
            "attached_accounts": len(self._attached_accounts),
            "account_ids": sorted(self._attached_accounts),
            "listen_all_chats": self.listen_all_chats,
        }

    def _attach_handlers(self, client: Any, account_id: int) -> None:
        async def on_new_message(event: events.NewMessage.Event) -> None:
            if not self.active:
                return
            await self._handle_incoming(client, account_id, event.message, is_edit=False)

        async def on_edited_message(event: events.MessageEdited.Event) -> None:
            if not self.active:
                return
            await self._handle_incoming(client, account_id, event.message, is_edit=True)

        async def on_deleted_message(event: events.MessageDeleted.Event) -> None:
            if not self.active:
                return
            chat_id = event.chat_id
            deleted_ids = list(event.deleted_ids or [])
            if not deleted_ids:
                return
            updated = await self.db.mark_messages_deleted(chat_id, deleted_ids)
            if updated > 0:
                await self._emit(
                    {
                        "type": "message_deleted",
                        "chat_id": chat_id,
                        "msg_ids": deleted_ids,
                        "updated": updated,
                    }
                )

        pairs = [
            (on_new_message, events.NewMessage()),
            (on_edited_message, events.MessageEdited()),
            (on_deleted_message, events.MessageDeleted()),
        ]
        for fn, ev in pairs:
            client.add_event_handler(fn, ev)
        self._handlers[account_id] = pairs

    async def _handle_incoming(self, client: Any, account_id: int, msg: Any, is_edit: bool) -> None:
        dedup_key: tuple[int, int, int, float] | None = None
        try:
            chat_id = msg.chat_id
            if chat_id is None:
                return
            # Several attached accounts in the same chat all receive the same event: process it once.
            # Claimed synchronously (before any await) so concurrent handlers can't both pass.
            edit_dt = getattr(msg, "edit_date", None)
            edit_ts = edit_dt.timestamp() if edit_dt else 0.0
            # Message ids are shared across accounts only in channels/supergroups (-100...);
            # in DMs and basic groups they are per-account, so scope the key by account there.
            shared_ids = str(int(chat_id)).startswith("-100")
            dedup_key = (int(chat_id), int(msg.id), 0 if shared_ids else int(account_id), edit_ts)
            if not self._claim_message(dedup_key):
                return
            chat = await self.db.get_chat(int(chat_id))
            if not self.listen_all_chats:
                if not chat or not chat.get("monitor_live"):
                    return
            elif not chat:
                # Auto-register chat when listen_all_chats is enabled
                entity = await msg.get_chat()
                title = getattr(entity, "title", None) or getattr(entity, "first_name", None) or str(chat_id)
                username = getattr(entity, "username", "") or ""
                chat = await self.db.upsert_chat(
                    {
                        "id": int(chat_id),
                        "title": title,
                        "username": username,
                        "chat_type": "channel" if getattr(entity, "broadcast", False) else "supergroup",
                        "account_id": account_id,
                        "monitor_live": 1,
                    }
                )

            chat_username = chat.get("username") or ""
            row, extracted = extract_mtproto_message(msg, int(chat_id), chat_username)
            sender = await msg.get_sender()

            async with self.db.write_tx():
                await self.db.upsert_message(row, extracted_entities=extracted, track_edit=True, commit=False)
                if isinstance(sender, User):
                    await self.db.upsert_user(_user_to_dict(sender), commit=False)
                    await self.db.upsert_chat_member(int(chat_id), sender.id, role="sender", commit=False)

            event_type = "message_edited" if is_edit else "new_message"
            await self._emit(
                {
                    "type": event_type,
                    "chat_title": chat["title"],
                    "message": row,
                }
            )

            # Evaluate alert rules on new messages (and edited messages, skipping auto-forward on edits)
            await self.evaluate_rules_for_message(
                row,
                chat["title"],
                client=client,
                account_id=account_id,
                is_edit=is_edit,
            )
        except Exception as exc:
            if dedup_key is not None:
                # Let another account retry this event.
                self._seen_messages.pop(dedup_key, None)
            logger.exception("LiveMonitor error handling message: %s", exc)

    async def evaluate_rules_for_message(
        self,
        message: dict[str, Any],
        chat_title: str,
        client: Any = None,
        account_id: int | None = None,
        is_edit: bool = False,
    ) -> list[dict[str, Any]]:
        """Evaluate all enabled alert rules against a message, persist alerts, fire webhooks/forwards."""
        rules = await self.db.list_alert_rules()
        triggered: list[dict[str, Any]] = []

        # Refresh webhook settings from runtime settings if configured
        rt = await self.db.get_all_settings()
        self.dispatcher.secret = rt.get("webhook_secret") or self.settings.webhook_secret
        self.dispatcher.allow_private_webhooks = self.settings.allow_private_webhooks

        for rule in rules:
            matched = await RuleEngine.evaluate_async(rule, message)
            if not matched:
                continue

            alert_payload = {
                "rule_id": rule["id"],
                "rule_name": rule["name"],
                "chat_id": message["chat_id"],
                "chat_title": chat_title,
                "msg_id": message["msg_id"],
                "matched_term": matched,
                "excerpt": (message.get("text") or "")[:400],
                "permalink": message.get("permalink") or "",
            }

            webhook_status = ""
            if rule.get("webhook_url"):
                webhook_status = await self.dispatcher.send(
                    rule["webhook_url"], rule.get("webhook_format") or "generic", alert_payload
                )

            # Optional Telegram auto-forward (skipped on edits by default; token-bucket rate limited)
            fwd_target = (rule.get("forward_to_chat") or "").strip()
            if fwd_target and client is not None and not is_edit:
                bucket_key = account_id if account_id is not None else 0
                if not self._consume_forward_token(bucket_key):
                    logger.warning(
                        "Auto-forward rate limit (%d/%ds) reached for account %s; skipping rule '%s'",
                        AUTO_FORWARD_MAX_PER_WINDOW,
                        int(AUTO_FORWARD_WINDOW_SECONDS),
                        bucket_key,
                        rule["name"],
                    )
                else:
                    try:
                        dest = (
                            "me"
                            if fwd_target.lower() in ("me", "saved")
                            else (int(fwd_target) if fwd_target.lstrip("-").isdigit() else fwd_target)
                        )
                        await client.forward_messages(dest, int(message["msg_id"]), int(message["chat_id"]))
                    except AUTO_FORWARD_SAFETY_ERRORS as exc:
                        logger.error(
                            "Auto-forward safety error (%s) on rule '%s' (id=%s); disabling rule!",
                            type(exc).__name__,
                            rule["name"],
                            rule["id"],
                        )
                        await self.db.update_alert_rule(int(rule["id"]), {"enabled": False})
                        await self._emit(
                            {
                                "type": "rule_disabled",
                                "rule_id": rule["id"],
                                "rule_name": rule["name"],
                                "account_id": account_id,
                                "reason": f"Auto-forward hit {type(exc).__name__}; rule automatically disabled for account safety.",
                            }
                        )
                        if account_id is not None:
                            if isinstance(exc, FloodWaitError):
                                await self.accounts.record_flood_wait(account_id, exc.seconds)
                            else:
                                try:
                                    await self.accounts.handle_telethon_error(account_id, exc)
                                except AccountSafetyError as safety_exc:
                                    await self._emit(
                                        {
                                            "type": "account_quarantined",
                                            "account_id": account_id,
                                            "code": safety_exc.code,
                                            "message": str(safety_exc),
                                        }
                                    )
                    except RPCError as exc:
                        if "FROZEN_" in str(exc).upper():
                            await self.db.update_alert_rule(int(rule["id"]), {"enabled": False})
                            await self._emit(
                                {
                                    "type": "rule_disabled",
                                    "rule_id": rule["id"],
                                    "rule_name": rule["name"],
                                    "account_id": account_id,
                                    "reason": "Auto-forward hit FROZEN account error; rule automatically disabled.",
                                }
                            )
                            if account_id is not None:
                                try:
                                    await self.accounts.handle_telethon_error(account_id, exc)
                                except AccountSafetyError as safety_exc:
                                    await self._emit(
                                        {
                                            "type": "account_quarantined",
                                            "account_id": account_id,
                                            "code": safety_exc.code,
                                            "message": str(safety_exc),
                                        }
                                    )
                        else:
                            logger.warning("Auto-forward failed for rule %s: %s", rule["name"], exc)
                    except Exception as exc:
                        logger.warning("Auto-forward failed for rule %s: %s", rule["name"], exc)

            alert_payload["webhook_status"] = webhook_status
            saved_alert = await self.db.create_alert(alert_payload)
            triggered.append(saved_alert)
            if rule.get("notify_ui"):
                await self._emit({"type": "alert_triggered", "alert": saved_alert})

        return triggered
