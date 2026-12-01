"""Full MTProto Telegram scraping engine (messages, comments, topics, media, members, metadata)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import random
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Coroutine

from telethon import TelegramClient
from telethon.errors import (
    AuthKeyDuplicatedError,
    AuthKeyUnregisteredError,
    ChannelPrivateError,
    ChatAdminRequiredError,
    FloodWaitError,
    FrozenMethodInvalidError,
    MsgIdInvalidError,
    PeerFloodError,
    RPCError,
    SessionRevokedError,
    UserDeactivatedBanError,
)
from telethon.tl.functions.channels import GetChannelRecommendationsRequest, GetFullChannelRequest
from telethon.tl.functions.contacts import SearchRequest as ContactsSearchRequest
from telethon.tl.functions.messages import (
    CheckChatInviteRequest,
    GetForumTopicsRequest,
    GetFullChatRequest,
    SearchGlobalRequest,
    TranscribeAudioRequest,
)
from telethon.tl.functions.stories import GetPeerStoriesRequest
from telethon.tl.functions.users import GetFullUserRequest
from telethon.utils import get_input_channel
from telethon.tl.types import (
    Channel,
    ChannelParticipantAdmin,
    ChannelParticipantCreator,
    ChannelParticipantsAdmins,
    Chat,
    ChatInvite,
    ChatInviteAlready,
    ChatParticipantAdmin,
    ChatParticipantCreator,
    DocumentAttributeAnimated,
    DocumentAttributeAudio,
    DocumentAttributeFilename,
    DocumentAttributeSticker,
    DocumentAttributeVideo,
    InputChannel,
    InputMessagesFilterEmpty,
    InputPeerChannel,
    InputPeerChat,
    InputPeerEmpty,
    InputPeerUser,
    Message,
    MessageEntityTextUrl,
    MessageMediaContact,
    MessageMediaDocument,
    MessageMediaGeo,
    MessageMediaGeoLive,
    MessageMediaPhoto,
    MessageMediaPoll,
    MessageMediaVenue,
    ReactionCustomEmoji,
    ReactionEmoji,
    ReactionPaid,
    User,
    UserStatusLastMonth,
    UserStatusLastWeek,
    UserStatusOffline,
    UserStatusOnline,
    UserStatusRecently,
)

from .accounts import AccountManager, AccountSafetyError, FloodWaitExceededError
from .config import Settings
from .db import Database
from .security import extract_text_entities, sanitize_filename, sha256_file

logger = logging.getLogger("tgscrape.scraper")

INVITE_RE = re.compile(r"(?:t\.me|telegram\.me)/(?:\+|joinchat/)([A-Za-z0-9_-]+)", re.IGNORECASE)
ProgressCB = Callable[[int, int, str], Coroutine[Any, Any, None]]

FATAL_TELETHON_ERRORS = (
    FrozenMethodInvalidError,
    PeerFloodError,
    AuthKeyDuplicatedError,
    AuthKeyUnregisteredError,
    UserDeactivatedBanError,
    SessionRevokedError,
)

class _BatchFlushError(Exception):
    """A staged message batch failed to commit (DB error); the batch is kept staged for retry."""


MAX_BIO_FETCHES_PER_RUN = 40
MAX_MEMBER_QUERY_FLOOD_RETRIES = 3
FLOOD_WAIT_CIRCUIT_BREAKER_LIMIT = 2
PUBLIC_WEB_SYNTHETIC_ID_THRESHOLD = -1_999_999_999_999


def _is_fatal_safety_error(exc: Exception) -> bool:
    if isinstance(exc, (AccountSafetyError, *FATAL_TELETHON_ERRORS)):
        return True
    if isinstance(exc, RPCError) and "FROZEN_" in str(exc).upper():
        return True
    return False


def _iso(dt: datetime | None) -> str:
    if dt is None:
        return ""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _parse_date_bound(raw: str | None, *, end_of_day: bool = False) -> datetime | None:
    """Parse ISO date/datetime bound; expand date-only YYYY-MM-DD end bounds to 23:59:59.999999+00:00."""
    if not raw or not raw.strip():
        return None
    s = raw.strip()
    is_date_only = len(s) == 10 and "T" not in s and " " not in s
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    if is_date_only and end_of_day:
        dt = dt.replace(hour=23, minute=59, second=59, microsecond=999999)
    return dt


def _parse_user_status(status: Any) -> tuple[str, str]:
    if isinstance(status, UserStatusOnline):
        return "online", _iso(status.expires)
    if isinstance(status, UserStatusOffline):
        return "offline", _iso(status.was_online)
    if isinstance(status, UserStatusRecently):
        return "recently", ""
    if isinstance(status, UserStatusLastWeek):
        return "last_week", ""
    if isinstance(status, UserStatusLastMonth):
        return "last_month", ""
    return "unknown", ""


def _user_to_dict(user: User, bio: str = "", avatar_path: str = "") -> dict[str, Any]:
    status_type, last_seen = _parse_user_status(getattr(user, "status", None))
    collectibles = [u.username for u in (getattr(user, "usernames", None) or []) if getattr(u, "username", None)]
    return {
        "id": user.id,
        "username": user.username or "",
        "usernames_json": json.dumps(collectibles, ensure_ascii=False),
        "first_name": user.first_name or "",
        "last_name": user.last_name or "",
        "phone": user.phone or "",
        "bio": bio,
        "is_bot": bool(user.bot),
        "is_verified": bool(user.verified),
        "is_scam": bool(user.scam),
        "is_fake": bool(user.fake),
        "is_premium": bool(getattr(user, "premium", False)),
        "status_type": status_type,
        "last_seen": last_seen,
        "avatar_path": avatar_path,
    }


def _classify_media(msg: Message) -> tuple[str, dict[str, Any]]:
    media = msg.media
    if media is None:
        return "", {}
    if isinstance(media, MessageMediaPhoto):
        return "photo", {"file_name": f"{msg.id}_photo.jpg", "mime_type": "image/jpeg"}
    if isinstance(media, MessageMediaDocument) and media.document:
        doc = media.document
        mime = doc.mime_type or ""
        size = int(doc.size or 0)
        fname = ""
        mtype = "document"
        width = None
        height = None
        duration = None
        for attr in doc.attributes or []:
            if isinstance(attr, DocumentAttributeFilename):
                fname = attr.file_name
            elif isinstance(attr, DocumentAttributeSticker):
                mtype = "sticker"
            elif isinstance(attr, DocumentAttributeAnimated):
                mtype = "animation"
            elif isinstance(attr, DocumentAttributeVideo):
                mtype = "video_note" if getattr(attr, "round_message", False) else "video"
                width = attr.w
                height = attr.h
                duration = float(attr.duration or 0)
            elif isinstance(attr, DocumentAttributeAudio):
                mtype = "voice" if getattr(attr, "voice", False) else "audio"
                duration = float(attr.duration or 0)
        if not fname:
            ext = mime.split("/")[-1].split(";")[0] if "/" in mime else "bin"
            fname = f"{msg.id}_{mtype}.{ext}"
        return mtype, {
            "file_name": fname,
            "mime_type": mime,
            "file_size": size,
            "width": width,
            "height": height,
            "duration": duration,
        }
    if isinstance(media, MessageMediaPoll):
        return "poll", {}
    if isinstance(media, (MessageMediaGeo, MessageMediaGeoLive, MessageMediaVenue)):
        return "geo", {}
    if isinstance(media, MessageMediaContact):
        return "contact", {}
    return "", {}


def extract_mtproto_message(msg: Message, chat_id: int, chat_username: str = "") -> tuple[dict[str, Any], list[tuple[str, str]]]:
    """Convert a Telethon Message into a DB-ready dict + extracted entities."""
    text = msg.message or ""
    raw_text = msg.raw_text or text

    entities_out: list[dict[str, Any]] = []
    extra_urls: list[str] = []
    for ent in msg.entities or []:
        ed: dict[str, Any] = {
            "type": type(ent).__name__.replace("MessageEntity", ""),
            "offset": ent.offset,
            "length": ent.length,
        }
        if isinstance(ent, MessageEntityTextUrl) and ent.url:
            ed["url"] = ent.url
            extra_urls.append(ent.url)
        entities_out.append(ed)

    # Sender metadata
    sender = getattr(msg, "sender", None)
    sender_id = msg.sender_id
    sender_username = ""
    sender_name = ""
    if isinstance(sender, User):
        sender_username = sender.username or ""
        sender_name = " ".join(p for p in [sender.first_name, sender.last_name] if p).strip()
    elif isinstance(sender, (Channel, Chat)):
        sender_username = getattr(sender, "username", "") or ""
        sender_name = getattr(sender, "title", "") or ""

    # Reactions
    reactions_out: list[dict[str, Any]] = []
    if msg.reactions and getattr(msg.reactions, "results", None):
        for r in msg.reactions.results:
            robj = r.reaction
            if isinstance(robj, ReactionEmoji):
                emoji = robj.emoticon
            elif isinstance(robj, ReactionCustomEmoji):
                emoji = f"custom:{robj.document_id}"
            elif isinstance(robj, ReactionPaid):
                emoji = "⭐"
            else:
                emoji = str(robj)
            reactions_out.append({"emoji": emoji, "count": int(r.count)})

    # Poll
    poll_json = ""
    if isinstance(msg.media, MessageMediaPoll) and msg.media.poll:
        poll = msg.media.poll
        q_text = poll.question.text if hasattr(poll.question, "text") else str(poll.question)
        results_map: dict[bytes, int] = {}
        total_voters = 0
        if msg.media.results:
            total_voters = int(msg.media.results.total_voters or 0)
            for res in msg.media.results.results or []:
                results_map[res.option] = int(res.voters)
        options = []
        for ans in poll.answers:
            atext = ans.text.text if hasattr(ans.text, "text") else str(ans.text)
            options.append({"text": atext, "votes": results_map.get(ans.option, 0)})
        poll_json = json.dumps(
            {
                "question": q_text,
                "options": options,
                "total_voters": total_voters,
                "closed": bool(poll.closed),
                "quiz": bool(poll.quiz),
            },
            ensure_ascii=False,
        )

    # Geo / Venue
    geo_json = ""
    if isinstance(msg.media, (MessageMediaGeo, MessageMediaGeoLive)) and msg.media.geo:
        g = msg.media.geo
        if hasattr(g, "lat") and hasattr(g, "long"):
            geo_json = json.dumps({"lat": g.lat, "long": g.long})
    elif isinstance(msg.media, MessageMediaVenue) and msg.media.geo:
        g = msg.media.geo
        geo_json = json.dumps(
            {
                "lat": getattr(g, "lat", None),
                "long": getattr(g, "long", None),
                "title": msg.media.title,
                "address": msg.media.address,
            },
            ensure_ascii=False,
        )

    # Contact
    contact_json = ""
    if isinstance(msg.media, MessageMediaContact):
        contact_json = json.dumps(
            {
                "phone": msg.media.phone_number,
                "first_name": msg.media.first_name,
                "last_name": msg.media.last_name,
                "user_id": msg.media.user_id,
            },
            ensure_ascii=False,
        )

    # Forward info
    fwd_from_id = None
    fwd_from_name = ""
    fwd_from_post_id = None
    fwd_date = None
    if msg.fwd_from:
        fwd_from_name = msg.fwd_from.from_name or ""
        fwd_from_post_id = msg.fwd_from.channel_post
        fwd_date = _iso(msg.fwd_from.date) if msg.fwd_from.date else None
        if msg.fwd_from.from_id:
            fid = msg.fwd_from.from_id
            fwd_from_id = getattr(fid, "channel_id", None) or getattr(fid, "user_id", None) or getattr(fid, "chat_id", None)
            if not fwd_from_name and fwd_from_id:
                fwd_from_name = f"id:{fwd_from_id}"

    # Replies & Forum Topic
    reply_to_msg_id = None
    reply_to_top_id = None
    topic_id = None
    if msg.reply_to:
        reply_to_msg_id = getattr(msg.reply_to, "reply_to_msg_id", None)
        reply_to_top_id = getattr(msg.reply_to, "reply_to_top_id", None)
        if getattr(msg.reply_to, "forum_topic", False):
            topic_id = reply_to_top_id or reply_to_msg_id

    replies_count = 0
    if msg.replies:
        replies_count = int(getattr(msg.replies, "replies", 0) or 0)

    media_type, _ = _classify_media(msg)
    is_service = bool(msg.action)
    service_action = type(msg.action).__name__ if msg.action else ""

    if chat_username:
        permalink = f"https://t.me/{chat_username}/{msg.id}"
    elif str(chat_id).startswith("-100"):
        permalink = f"https://t.me/c/{str(chat_id)[4:]}/{msg.id}"
    else:
        permalink = ""

    extracted = extract_text_entities(text)
    for u in extra_urls:
        extracted.extend(extract_text_entities(u))
    extracted = list(dict.fromkeys(extracted))

    row = {
        "chat_id": chat_id,
        "msg_id": msg.id,
        "date": _iso(msg.date),
        "edit_date": _iso(msg.edit_date) if msg.edit_date else None,
        "sender_id": sender_id,
        "sender_username": sender_username,
        "sender_name": sender_name,
        "post_author": msg.post_author or "",
        "text": text,
        "raw_text": raw_text,
        "entities_json": json.dumps(entities_out, ensure_ascii=False),
        "views": int(msg.views or 0),
        "forwards": int(msg.forwards or 0),
        "replies_count": replies_count,
        "reply_to_msg_id": reply_to_msg_id,
        "reply_to_top_id": reply_to_top_id,
        "topic_id": topic_id,
        "grouped_id": msg.grouped_id,
        "reactions_json": json.dumps(reactions_out, ensure_ascii=False),
        "poll_json": poll_json,
        "geo_json": geo_json,
        "contact_json": contact_json,
        "via_bot": str(msg.via_bot_id or ""),
        "fwd_from_id": fwd_from_id,
        "fwd_from_name": fwd_from_name,
        "fwd_from_post_id": fwd_from_post_id,
        "fwd_date": fwd_date,
        "has_media": 1 if media_type else 0,
        "media_type": media_type,
        "is_pinned": 1 if getattr(msg, "pinned", False) else 0,
        "is_service": 1 if is_service else 0,
        "service_action": service_action,
        "permalink": permalink,
    }
    return row, extracted


class TelegramScraper:
    """Full-capability MTProto scraper powered by Telethon."""

    def __init__(self, db: Database, accounts: AccountManager, settings: Settings):
        self.db = db
        self.accounts = accounts
        self.settings = settings

    @staticmethod
    async def _wait_if_paused(
        pause_event: asyncio.Event | None,
        cancel_event: asyncio.Event | None,
    ) -> bool:
        """Pause while pause_event is set, then re-check cancel_event. Returns True if cancelled."""
        while pause_event and pause_event.is_set():
            if cancel_event and cancel_event.is_set():
                return True
            await asyncio.sleep(0.5)
        return bool(cancel_event and cancel_event.is_set())

    async def _sleep_safe(
        self,
        account_id: int,
        seconds: int,
        on_progress: ProgressCB | None = None,
        *,
        progress_current: int = 0,
        progress_total: int = 0,
        flood_wait_count: int = 1,
        cancel_event: asyncio.Event | None = None,
    ) -> None:
        """Handle Telegram FloodWait safely without ever truncating cooldowns.

        - If flood_wait_count >= 2 in a single job, trips the circuit-breaker and raises FloodWaitExceededError.
        - If seconds > flood_wait_max_sleep, records cooldown and raises FloodWaitExceededError so the job pauses safely.
        - Otherwise sleeps the full (seconds + 2) duration while preserving job progress counters.
        """
        until_iso = (datetime.now(timezone.utc) + timedelta(seconds=max(seconds, 1))).isoformat()

        if flood_wait_count >= FLOOD_WAIT_CIRCUIT_BREAKER_LIMIT:
            record_sec = max(seconds, 60)
            until_cb = (datetime.now(timezone.utc) + timedelta(seconds=record_sec)).isoformat()
            await self.accounts.record_flood_wait(account_id, record_sec)
            raise FloodWaitExceededError(record_sec, account_id, until_cb)

        if seconds > self.settings.flood_wait_max_sleep:
            await self.accounts.record_flood_wait(account_id, seconds)
            raise FloodWaitExceededError(seconds, account_id, until_iso)

        wait_sec = seconds + 2
        await self.accounts.record_flood_wait(account_id, wait_sec)
        if on_progress:
            await on_progress(
                progress_current,
                progress_total,
                f"FloodWait triggered by Telegram — waiting {wait_sec}s safely...",
            )

        end_at = asyncio.get_running_loop().time() + wait_sec
        while True:
            if cancel_event and cancel_event.is_set():
                # Keep flood_wait_until recorded in DB if cancelled early!
                return
            rem = end_at - asyncio.get_running_loop().time()
            if rem <= 0:
                break
            await asyncio.sleep(min(1.0, rem))

        await self.accounts.clear_flood_wait(account_id)

    async def _resolve_input_peer(
        self,
        client: TelegramClient,
        chat_id: int,
        chat_row: dict[str, Any] | None = None,
    ) -> Any:
        """Resolve an InputPeer reliably even when the Telethon session entity cache is cold."""
        if chat_row and chat_row.get("chat_type") == "public_web":
            uname = (chat_row.get("username") or "").strip().lstrip("@")
            if uname:
                return await client.get_input_entity(uname)
            raise RuntimeError(
                f"Chat {chat_id} is a public_web chat without a username and cannot be resolved via MTProto."
            )

        if chat_row and chat_row.get("access_hash") is not None:
            access_hash = int(chat_row["access_hash"])
            cid_str = str(chat_id)
            if cid_str.startswith("-100") and cid_str[4:].isdigit():
                return InputPeerChannel(int(cid_str[4:]), access_hash)
            if chat_id > 0 and chat_row.get("chat_type") in ("user", "bot"):
                return InputPeerUser(int(chat_id), access_hash)

        try:
            return await client.get_input_entity(chat_id)
        except ValueError:
            uname = (chat_row or {}).get("username") or ""
            uname = uname.strip().lstrip("@")
            if uname:
                return await client.get_input_entity(uname)
            try:
                return await client.get_entity(chat_id)
            except Exception as exc:
                raise RuntimeError(
                    f"Could not resolve peer {chat_id} from cold session cache. "
                    "Resolve the target or list dialogs first to populate access_hash."
                ) from exc

    async def resolve_target(
        self,
        target: str | int,
        account_id: int | None = None,
        download_avatar: bool = True,
    ) -> dict[str, Any]:
        """Resolve any Telegram target (@username, link, invite link, or ID) and save rich metadata."""
        client, acc = await self.accounts.get_client(account_id, require_authorized=True)
        aid = int(acc["id"])

        entity: Any = None
        invite_link = ""

        try:
            if isinstance(target, int) or (isinstance(target, str) and target.lstrip("-").isdigit()):
                entity = await client.get_entity(int(target))
            else:
                t_str = str(target).strip()
                inv = INVITE_RE.search(t_str)
                if inv:
                    invite_link = t_str
                    invite_hash = inv.group(1)
                    info = await client(CheckChatInviteRequest(invite_hash))
                    if isinstance(info, ChatInviteAlready):
                        entity = info.chat
                    elif isinstance(info, ChatInvite):
                        raise RuntimeError(
                            f"You are not a member of private chat '{info.title}'. Join it in Telegram first to scrape its history."
                        )
                else:
                    cleaned = re.sub(r"^https?://(www\.)?(t\.me|telegram\.me)/(s/)?", "", t_str, flags=re.IGNORECASE)
                    cleaned = cleaned.split("?")[0].split("/")[0].lstrip("@")
                    entity = await client.get_entity(cleaned)
        except (FloodWaitError, FloodWaitExceededError, AccountSafetyError):
            raise
        except Exception as exc:
            await self.accounts.handle_telethon_error(aid, exc)
            raise

        peer_id = await client.get_peer_id(entity)
        chat_type = "user"
        title = ""
        username = getattr(entity, "username", "") or ""
        description = ""
        participants_count = getattr(entity, "participants_count", None)
        online_count = None
        linked_chat_id = None
        is_forum = bool(getattr(entity, "forum", False))
        slowmode_seconds = 0
        pinned_msg_id = None
        extra: dict[str, Any] = {}

        if isinstance(entity, Channel):
            chat_type = "supergroup" if entity.megagroup else "channel"
            title = entity.title or username or str(peer_id)
            try:
                full = await client(GetFullChannelRequest(entity))
                fc = full.full_chat
                description = fc.about or ""
                participants_count = getattr(fc, "participants_count", participants_count)
                online_count = getattr(fc, "online_count", None)
                linked_chat_id = getattr(fc, "linked_chat_id", None)
                slowmode_seconds = getattr(fc, "slowmode_seconds", 0) or 0
                pinned_msg_id = getattr(fc, "pinned_msg_id", None)
                if getattr(fc, "exported_invite", None):
                    invite_link = getattr(fc.exported_invite, "link", invite_link) or invite_link
                extra["can_view_participants"] = bool(getattr(fc, "can_view_participants", False))
                extra["pts"] = getattr(fc, "pts", None)
            except (FloodWaitError, FloodWaitExceededError, AccountSafetyError):
                raise
            except Exception as exc:
                await self.accounts.handle_telethon_error(aid, exc)
                logger.debug("GetFullChannelRequest failed for %s: %s", peer_id, exc)
        elif isinstance(entity, Chat):
            chat_type = "group"
            title = entity.title or str(peer_id)
            try:
                full = await client(GetFullChatRequest(entity.id))
                fc = full.full_chat
                description = fc.about or ""
                pinned_msg_id = getattr(fc, "pinned_msg_id", None)
            except (FloodWaitError, FloodWaitExceededError, AccountSafetyError):
                raise
            except Exception as exc:
                await self.accounts.handle_telethon_error(aid, exc)
                logger.debug("GetFullChatRequest failed for %s: %s", peer_id, exc)
        elif isinstance(entity, User):
            chat_type = "bot" if entity.bot else "user"
            title = " ".join(p for p in [entity.first_name, entity.last_name] if p).strip() or username or str(peer_id)

        avatar_path = ""
        if download_avatar:
            try:
                av_dir = self.settings.media_dir / str(peer_id) / "avatar"
                av_dir.mkdir(parents=True, exist_ok=True)
                saved_av = await client.download_profile_photo(entity, file=str(av_dir / "avatar.jpg"))
                if saved_av:
                    avatar_path = str(saved_av)
            except (FloodWaitError, FloodWaitExceededError, AccountSafetyError):
                raise
            except Exception as exc:
                await self.accounts.handle_telethon_error(aid, exc)

        # Check if a synthetic public_web chat exists for this username before upserting MTProto chat.
        existing_public_id: int | None = None
        if username:
            existing_by_user = await self.db.get_chat_by_username(username)
            if existing_by_user:
                old_id = int(existing_by_user["id"])
                if old_id != peer_id and old_id < PUBLIC_WEB_SYNTHETIC_ID_THRESHOLD:
                    existing_public_id = old_id

        chat_row = await self.db.upsert_chat(
            {
                "id": peer_id,
                "access_hash": getattr(entity, "access_hash", None),
                "username": username,
                "title": title,
                "chat_type": chat_type,
                "description": description,
                "participants_count": participants_count,
                "online_count": online_count,
                "linked_chat_id": int(f"-100{linked_chat_id}") if linked_chat_id else None,
                "is_forum": is_forum,
                "is_verified": bool(getattr(entity, "verified", False)),
                "is_scam": bool(getattr(entity, "scam", False)),
                "is_fake": bool(getattr(entity, "fake", False)),
                "is_restricted": bool(getattr(entity, "restricted", False)),
                "slowmode_seconds": slowmode_seconds,
                "pinned_msg_id": pinned_msg_id,
                "invite_link": invite_link,
                "avatar_path": avatar_path,
                "account_id": aid,
                "extra_json": json.dumps(extra, ensure_ascii=False),
            }
        )

        # Merge previously scraped public_web chat history into the real MTProto chat ID.
        if existing_public_id is not None:
            await self.db.merge_public_chat_into_mtproto(existing_public_id, peer_id)
            chat_row = await self.db.get_chat(peer_id) or chat_row

        # Fetch forum topics if this supergroup has Topics enabled
        if is_forum and isinstance(entity, Channel):
            await self._fetch_forum_topics(client, entity, peer_id, account_id=aid)

        return chat_row

    async def _fetch_forum_topics(
        self,
        client: TelegramClient,
        entity: Channel,
        chat_id: int,
        account_id: int | None = None,
    ) -> list[dict[str, Any]]:
        topics_out: list[dict[str, Any]] = []
        try:
            res = await client(
                GetForumTopicsRequest(
                    peer=entity,
                    offset_date=None,
                    offset_id=0,
                    offset_topic=0,
                    limit=100,
                )
            )
            for t in getattr(res, "topics", []) or []:
                tid = getattr(t, "id", None)
                if tid is None:
                    continue
                await self.db.upsert_forum_topic(
                    chat_id=chat_id,
                    topic_id=tid,
                    title=getattr(t, "title", "") or f"Topic #{tid}",
                    top_message=getattr(t, "top_message", 0) or 0,
                    is_closed=bool(getattr(t, "closed", False)),
                    is_pinned=bool(getattr(t, "pinned", False)),
                )
                topics_out.append({"topic_id": tid, "title": getattr(t, "title", "")})
        except (FloodWaitError, FloodWaitExceededError, AccountSafetyError):
            raise
        except Exception as exc:
            if account_id is not None:
                await self.accounts.handle_telethon_error(account_id, exc)
            logger.debug("GetForumTopicsRequest failed for %s: %s", chat_id, exc)
        return topics_out

    async def _prepare_msg_media(
        self,
        client: TelegramClient,
        msg: Message,
        chat_id: int,
        allowed_types: set[str] | None,
        max_size_mb: int,
        *,
        account_id: int | None = None,
    ) -> tuple[int | None, dict[str, Any] | None, bool]:
        """Download media outside a write transaction if needed, returning (existing_id, media_row, newly_downloaded)."""
        media_type, meta = _classify_media(msg)
        if not media_type or media_type in ("poll", "geo", "contact"):
            return None, None, False

        file_name = sanitize_filename(meta.get("file_name") or f"{msg.id}_{media_type}")
        file_size = int(meta.get("file_size") or 0)
        max_bytes = max_size_mb * 1024 * 1024

        # Skip downloading if DB already has downloaded=1 and the file still exists on disk.
        try:
            async with self.db.conn.execute(
                """
                SELECT id, local_path
                FROM media_files
                WHERE chat_id = ? AND msg_id = ? AND media_type = ? AND downloaded = 1
                LIMIT 1
                """,
                (chat_id, msg.id, media_type),
            ) as cur:
                existing_media = await cur.fetchone()
            if existing_media and existing_media["local_path"] and Path(existing_media["local_path"]).exists():
                return int(existing_media["id"]), None, False
        except Exception:
            pass

        should_download = True
        if allowed_types is not None and media_type not in allowed_types:
            should_download = False
        if file_size > 0 and file_size > max_bytes:
            should_download = False

        local_path = ""
        sha = ""
        downloaded = 0

        if should_download:
            target_dir = self.settings.media_dir / str(chat_id) / media_type
            target_dir.mkdir(parents=True, exist_ok=True)
            dest = target_dir / f"{msg.id}_{file_name}"
            part_path = target_dir / f"{msg.id}_{file_name}.part"
            try:
                saved = await client.download_media(msg, file=str(part_path))
                if saved:
                    saved_path = Path(saved)
                    if saved_path.exists():
                        actual_size = saved_path.stat().st_size
                        if actual_size > max_bytes:
                            saved_path.unlink(missing_ok=True)
                        else:
                            file_size = actual_size
                            sha = await asyncio.to_thread(sha256_file, saved_path)
                            dup = await self.db.find_media_by_sha256(sha)
                            if dup and dup.get("local_path") and Path(dup["local_path"]).exists():
                                if Path(dup["local_path"]).resolve() != saved_path.resolve():
                                    saved_path.unlink(missing_ok=True)
                                local_path = str(dup["local_path"])
                            else:
                                os.replace(saved_path, dest)
                                local_path = str(dest)
                            downloaded = 1
            except (FloodWaitError, FloodWaitExceededError, AccountSafetyError):
                part_path.unlink(missing_ok=True)
                raise
            except Exception as exc:
                part_path.unlink(missing_ok=True)
                if account_id is not None:
                    await self.accounts.handle_telethon_error(account_id, exc)
                elif _is_fatal_safety_error(exc):
                    raise
                logger.warning("Media download failed for %s/%s: %s", chat_id, msg.id, exc)

        media_row = {
            "sha256": sha,
            "chat_id": chat_id,
            "msg_id": msg.id,
            "media_type": media_type,
            "file_name": file_name,
            "mime_type": meta.get("mime_type") or "",
            "file_size": file_size,
            "width": meta.get("width"),
            "height": meta.get("height"),
            "duration": meta.get("duration"),
            "local_path": local_path,
            "downloaded": downloaded,
            "downloaded_at": datetime.now(timezone.utc).isoformat() if downloaded else None,
        }
        return None, media_row, bool(downloaded)

    async def _download_msg_media(
        self,
        client: TelegramClient,
        msg: Message,
        chat_id: int,
        allowed_types: set[str] | None,
        max_size_mb: int,
        *,
        account_id: int | None = None,
    ) -> tuple[int | None, bool]:
        """Download and persist a single message's media safely."""
        existing_id, media_row, did_dl = await self._prepare_msg_media(
            client,
            msg,
            chat_id,
            allowed_types,
            max_size_mb,
            account_id=account_id,
        )
        if existing_id is not None:
            return existing_id, False
        if media_row is None:
            return None, False
        async with self.db.write_tx():
            media_id = await self.db.upsert_media(media_row, commit=False)
        return media_id, did_dl

    async def scrape_messages(
        self,
        chat_id: int,
        account_id: int | None = None,
        limit: int = 500,
        incremental: bool = False,
        resume_backfill: bool = False,
        date_from: str | None = None,
        date_to: str | None = None,
        topic_id: int | None = None,
        include_comments: bool = False,
        download_media: bool = False,
        media_types: list[str] | None = None,
        max_media_mb: int | None = None,
        harvest_senders: bool = True,
        on_progress: ProgressCB | None = None,
        cancel_event: asyncio.Event | None = None,
        pause_event: asyncio.Event | None = None,
    ) -> dict[str, Any]:
        """Full message scraper with checkpoint/resume, comments, topics, media dedup, and FloodWait backoff."""
        chat = await self.db.get_chat(chat_id)
        if not chat:
            chat = await self.resolve_target(chat_id, account_id=account_id)

        aid = account_id or chat.get("account_id")
        client, acc = await self.accounts.get_client(aid, require_authorized=True)
        aid = int(acc["id"])

        try:
            peer = await self._resolve_input_peer(client, chat_id, chat)
        except (FloodWaitError, FloodWaitExceededError, AccountSafetyError):
            raise
        except Exception as exc:
            await self.accounts.handle_telethon_error(aid, exc)
            raise

        chat_username = chat.get("username") or getattr(peer, "username", "") or ""
        allowed_media = set(media_types) if media_types else None
        max_mb = max_media_mb or self.settings.max_media_size_mb

        dt_from = _parse_date_bound(date_from, end_of_day=False)
        dt_to = _parse_date_bound(date_to, end_of_day=True)

        last_scraped = int(chat.get("last_scraped_msg_id") or 0)
        min_scraped = int(chat.get("min_scraped_msg_id") or 0)

        # Incremental sync moves strictly oldest->newest (reverse=True) so there are zero gaps.
        # Backfill resume starts backward pagination from max_id=min_scraped_msg_id.
        reverse_mode = bool(incremental and last_scraped > 0)
        cursor_min_id = last_scraped if reverse_mode else 0
        cursor_max_id = min_scraped if (not reverse_mode and resume_backfill and min_scraped > 1) else 0

        saved = 0
        comments_saved = 0
        media_dl = 0
        errors = 0
        # Checkpoint only advances over messages whose batch actually committed.
        committed_max_id = last_scraped
        committed_min_id = min_scraped
        flood_wait_state = {"count": 0}

        # Staged entries: (msg_row, extracted_entities, existing_media_id, media_row, sender_user)
        pending_batch: list[tuple[dict[str, Any], list[tuple[str, str]], int | None, dict[str, Any] | None, User | None]] = []

        async def _flush_batch() -> None:
            nonlocal committed_max_id, committed_min_id
            if not pending_batch:
                return
            items = list(pending_batch)
            try:
                async with self.db.write_tx():
                    for row, extracted, existing_mid, media_row, sender_user in items:
                        if existing_mid is not None:
                            row["media_id"] = existing_mid
                        elif media_row is not None:
                            row["media_id"] = await self.db.upsert_media(media_row, commit=False)
                        await self.db.upsert_message(row, extracted_entities=extracted, commit=False)
                        if sender_user is not None:
                            await self.db.upsert_user(_user_to_dict(sender_user), commit=False)
                            await self.db.upsert_chat_member(chat_id, sender_user.id, role="sender", commit=False)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                # Tx rolled back: keep the items staged so they are retried / never silently skipped.
                raise _BatchFlushError(str(exc)) from exc
            # Commit succeeded: only now drop them from the staging list and advance the checkpoint.
            del pending_batch[: len(items)]
            for row, *_rest in items:
                mid = int(row["msg_id"])
                committed_max_id = max(committed_max_id, mid)
                committed_min_id = mid if committed_min_id == 0 else min(committed_min_id, mid)

        loop_finished = False
        final_flush_error: _BatchFlushError | None = None
        try:
            while True:
                if await self._wait_if_paused(pause_event, cancel_event):
                    break

                remaining = (limit - saved) if (limit and limit > 0) else None
                if remaining is not None and remaining <= 0:
                    break

                iter_kwargs: dict[str, Any] = {}
                if remaining is not None:
                    iter_kwargs["limit"] = remaining
                if topic_id:
                    iter_kwargs["reply_to"] = topic_id

                if reverse_mode:
                    iter_kwargs["reverse"] = True
                    iter_kwargs["min_id"] = cursor_min_id
                    if dt_from and cursor_min_id == 0:
                        iter_kwargs["offset_date"] = dt_from
                else:
                    if cursor_max_id > 0:
                        iter_kwargs["max_id"] = cursor_max_id
                    elif dt_to:
                        iter_kwargs["offset_date"] = dt_to

                done_iterating = False
                yielded_any = False

                try:
                    async for msg in client.iter_messages(peer, **iter_kwargs):
                        yielded_any = True
                        if await self._wait_if_paused(pause_event, cancel_event):
                            done_iterating = True
                            break

                        msg_dt = msg.date
                        if msg_dt and msg_dt.tzinfo is None:
                            msg_dt = msg_dt.replace(tzinfo=timezone.utc)

                        if reverse_mode:
                            if dt_to and msg_dt and msg_dt > dt_to:
                                done_iterating = True
                                break
                            if dt_from and msg_dt and msg_dt < dt_from:
                                cursor_min_id = max(cursor_min_id, msg.id)
                                continue
                        else:
                            if dt_from and msg_dt and msg_dt < dt_from:
                                done_iterating = True
                                break

                        try:
                            row, extracted = extract_mtproto_message(msg, chat_id, chat_username)
                            if topic_id and not row.get("topic_id"):
                                row["topic_id"] = topic_id

                            existing_mid: int | None = None
                            media_row: dict[str, Any] | None = None
                            if download_media and msg.media:
                                existing_mid, media_row, did_dl = await self._prepare_msg_media(
                                    client, msg, chat_id, allowed_media, max_mb, account_id=aid
                                )
                                if did_dl:
                                    media_dl += 1
                            elif msg.media:
                                # Record media metadata without downloading
                                existing_mid, media_row, _ = await self._prepare_msg_media(
                                    client, msg, chat_id, {"__none__"}, max_mb, account_id=aid
                                )

                            sender_user = (
                                msg.sender
                                if (harvest_senders and isinstance(getattr(msg, "sender", None), User))
                                else None
                            )
                            pending_batch.append((row, extracted, existing_mid, media_row, sender_user))

                            saved += 1
                            if reverse_mode:
                                cursor_min_id = max(cursor_min_id, msg.id)
                            else:
                                cursor_max_id = msg.id

                            # Optionally scrape discussion comments on channel posts
                            if include_comments and row["replies_count"] > 0 and chat.get("chat_type") == "channel":
                                await _flush_batch()
                                c_count = await self._scrape_post_comments(
                                    client,
                                    peer,
                                    chat_id,
                                    chat_username,
                                    msg.id,
                                    aid,
                                    on_progress=on_progress,
                                    cancel_event=cancel_event,
                                    pause_event=pause_event,
                                    chat_row=chat,
                                    progress_current=saved,
                                    progress_total=limit or saved,
                                    flood_wait_state=flood_wait_state,
                                )
                                comments_saved += c_count

                            if len(pending_batch) >= 25:
                                await _flush_batch()
                                if on_progress:
                                    await on_progress(
                                        saved,
                                        limit or saved,
                                        f"Scraped {saved} msgs ({comments_saved} comments, {media_dl} media) from {chat['title']}",
                                    )
                                await asyncio.sleep(
                                    random.uniform(self.settings.default_min_delay, self.settings.default_max_delay)
                                )

                        except (FloodWaitError, FloodWaitExceededError, AccountSafetyError, _BatchFlushError):
                            raise
                        except Exception as exc:
                            await self.accounts.handle_telethon_error(aid, exc)
                            errors += 1
                            logger.warning("Error processing msg %s in %s: %s", msg.id, chat_id, exc)
                            # Advance cursor past a non-fatal malformed message so resume won't loop forever.
                            if reverse_mode:
                                cursor_min_id = max(cursor_min_id, msg.id)
                            else:
                                cursor_max_id = msg.id

                    else:
                        done_iterating = True

                except FloodWaitError as fw:
                    await _flush_batch()
                    flood_wait_state["count"] += 1
                    await self._sleep_safe(
                        aid,
                        fw.seconds,
                        on_progress,
                        progress_current=saved,
                        progress_total=limit or saved,
                        flood_wait_count=flood_wait_state["count"],
                        cancel_event=cancel_event,
                    )
                    if cancel_event and cancel_event.is_set():
                        break
                    # Continue while loop and resume from cursor_min_id / cursor_max_id!
                    continue
                except (FloodWaitExceededError, AccountSafetyError):
                    await _flush_batch()
                    raise
                except Exception as exc:
                    await _flush_batch()
                    await self.accounts.handle_telethon_error(aid, exc)
                    raise

                if done_iterating or not yielded_any:
                    break
            loop_finished = True
        finally:
            try:
                await _flush_batch()
            except _BatchFlushError as flush_exc:
                final_flush_error = flush_exc
                logger.error("Final batch flush failed in %s; %d staged msgs not saved: %s", chat_id, len(pending_batch), flush_exc)
            await self.db.upsert_chat(
                {
                    "id": chat_id,
                    "last_scraped_msg_id": committed_max_id,
                    "min_scraped_msg_id": committed_min_id,
                    "last_scraped_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            if loop_finished and final_flush_error is not None:
                # Normal completion but the last batch never committed: don't report a clean success.
                raise final_flush_error

        if on_progress:
            await on_progress(
                saved,
                limit or saved,
                f"Completed: {saved} msgs, {comments_saved} comments, {media_dl} media.",
            )

        return {
            "chat_id": chat_id,
            "chat_title": chat["title"],
            "messages_saved": saved,
            "comments_saved": comments_saved,
            "media_downloaded": media_dl,
            "errors": errors,
        }

    async def _scrape_post_comments(
        self,
        client: TelegramClient,
        entity: Any,
        chat_id: int,
        chat_username: str,
        post_id: int,
        account_id: int,
        on_progress: ProgressCB | None = None,
        max_comments: int = 200,
        cancel_event: asyncio.Event | None = None,
        pause_event: asyncio.Event | None = None,
        chat_row: dict[str, Any] | None = None,
        progress_current: int = 0,
        progress_total: int = 0,
        flood_wait_state: dict[str, int] | None = None,
    ) -> int:
        if await self._wait_if_paused(pause_event, cancel_event):
            return 0

        # Randomized pacing between GetReplies calls so discussion scraping never bursts.
        await asyncio.sleep(random.uniform(1.2, 2.5))
        if await self._wait_if_paused(pause_event, cancel_event):
            return 0

        if chat_row is None:
            chat_row = await self.db.get_chat(chat_id)
        linked_cid = (chat_row or {}).get("linked_chat_id")
        ensured_cids: set[int] = {chat_id}

        staged_comments: list[tuple[dict[str, Any], list[tuple[str, str]], User | None]] = []
        count = 0

        async def _flush_comments() -> None:
            if not staged_comments:
                return
            items = list(staged_comments)
            staged_comments.clear()
            async with self.db.write_tx():
                for row, extracted, sender_user in items:
                    await self.db.upsert_message(row, extracted_entities=extracted, commit=False)
                    if sender_user is not None:
                        await self.db.upsert_user(_user_to_dict(sender_user), commit=False)
                        await self.db.upsert_chat_member(row["chat_id"], sender_user.id, role="sender", commit=False)

        fw_attempts = 0
        while True:
            try:
                async for reply in client.iter_messages(entity, reply_to=post_id, limit=max_comments):
                    if await self._wait_if_paused(pause_event, cancel_event):
                        break

                    reply_cid = getattr(reply, "chat_id", None)
                    target_cid = int(reply_cid) if reply_cid is not None else int(linked_cid or chat_id)

                    if target_cid not in ensured_cids:
                        if not await self.db.get_chat(target_cid):
                            await self.db.upsert_chat(
                                {
                                    "id": target_cid,
                                    "title": f"{(chat_row or {}).get('title', str(chat_id))} (Comments)",
                                    "chat_type": "supergroup",
                                    "account_id": account_id,
                                }
                            )
                        ensured_cids.add(target_cid)

                    row, extracted = extract_mtproto_message(reply, target_cid, "")
                    row["chat_id"] = target_cid
                    row["reply_to_top_id"] = post_id
                    if not row.get("reply_to_msg_id"):
                        row["reply_to_msg_id"] = post_id

                    # Preserve accurate original channel post + comment link.
                    if chat_username:
                        row["permalink"] = f"https://t.me/{chat_username}/{post_id}?comment={reply.id}"
                    elif str(chat_id).startswith("-100"):
                        row["permalink"] = f"https://t.me/c/{str(chat_id)[4:]}/{post_id}?comment={reply.id}"

                    sender_user = reply.sender if isinstance(getattr(reply, "sender", None), User) else None
                    staged_comments.append((row, extracted, sender_user))
                    count += 1

                    if len(staged_comments) >= 25:
                        await _flush_comments()

                await _flush_comments()
            except (MsgIdInvalidError, ChannelPrivateError):
                await _flush_comments()
            except FloodWaitError as fw:
                await _flush_comments()
                fw_cnt = 1
                if flood_wait_state is not None:
                    flood_wait_state["count"] += 1
                    fw_cnt = flood_wait_state["count"]
                await self._sleep_safe(
                    account_id,
                    fw.seconds,
                    on_progress,
                    progress_current=progress_current,
                    progress_total=progress_total,
                    flood_wait_count=fw_cnt,
                    cancel_event=cancel_event,
                )
                fw_attempts += 1
                if fw_attempts < 2 and not (cancel_event and cancel_event.is_set()):
                    # Retry once after the cooldown (comment upserts are idempotent; recount from scratch).
                    count = 0
                    continue
            except (FloodWaitExceededError, AccountSafetyError):
                await _flush_comments()
                raise
            except Exception as exc:
                await _flush_comments()
                await self.accounts.handle_telethon_error(account_id, exc)
                logger.debug("Could not scrape comments for post %s: %s", post_id, exc)
            break

        return count

    async def scrape_members(
        self,
        chat_id: int,
        account_id: int | None = None,
        limit: int = 5000,
        aggressive: bool = False,
        confirm_danger: bool = False,
        fetch_bio: bool = False,
        download_avatars: bool = False,
        on_progress: ProgressCB | None = None,
        cancel_event: asyncio.Event | None = None,
        pause_event: asyncio.Event | None = None,
    ) -> dict[str, Any]:
        """Scrape group members & admins with safety gates and FloodWait/ban protection."""
        if aggressive and not confirm_danger:
            raise ValueError(
                "Aggressive a-z/0-9 member scraping carries high Telegram account freeze/ban risk. "
                "Pass confirm_danger=True to explicitly opt in."
            )

        chat = await self.db.get_chat(chat_id)
        if not chat:
            chat = await self.resolve_target(chat_id, account_id=account_id)

        aid = account_id or chat.get("account_id")
        client, acc = await self.accounts.get_client(aid, require_authorized=True)
        aid = int(acc["id"])

        try:
            entity = await self._resolve_input_peer(client, chat_id, chat)
        except (FloodWaitError, FloodWaitExceededError, AccountSafetyError):
            raise
        except Exception as exc:
            await self.accounts.handle_telethon_error(aid, exc)
            raise

        saved_ids: set[int] = set()
        admins_count = 0
        fallback_used = False
        bio_fetches = 0
        flood_waits_in_job = 0
        partial = False
        # Basic groups (telethon Chat): participants are ChatParticipant*, and the admin filter is ignored.
        is_basic_group = isinstance(entity, InputPeerChat) or (chat_id < 0 and not str(chat_id).startswith("-100"))
        pending_users: list[tuple[dict[str, Any], int, str, str, str]] = []

        async def _flush_users() -> None:
            if not pending_users:
                return
            items = list(pending_users)
            pending_users.clear()
            async with self.db.write_tx():
                for udict, uid, role, admin_title, joined_at in items:
                    await self.db.upsert_user(udict, commit=False)
                    await self.db.upsert_chat_member(
                        chat_id, uid, role=role, admin_title=admin_title, joined_at=joined_at, commit=False
                    )

        async def _user_has_bio(uid: int) -> bool:
            async with self.db.conn.execute("SELECT bio FROM users WHERE id = ?", (uid,)) as cur:
                row = await cur.fetchone()
            return bool(row and (row["bio"] or "").strip())

        async def _store_user(u: User, role: str = "member", admin_title: str = "", joined_at: str = "") -> None:
            nonlocal bio_fetches
            bio = ""
            avatar_path = ""
            if fetch_bio and bio_fetches < MAX_BIO_FETCHES_PER_RUN:
                if not await _user_has_bio(u.id):
                    try:
                        full_u = await client(GetFullUserRequest(u))
                        bio = getattr(full_u.full_user, "about", "") or ""
                        bio_fetches += 1
                        await asyncio.sleep(random.uniform(3.0, 6.0))
                    except (FloodWaitError, FloodWaitExceededError, AccountSafetyError):
                        raise
                    except Exception as exc:
                        await self.accounts.handle_telethon_error(aid, exc)
                        logger.debug("GetFullUserRequest failed for user %s: %s", u.id, exc)
            if download_avatars:
                av_dir = self.settings.media_dir / "avatars"
                av_dir.mkdir(parents=True, exist_ok=True)
                av_file = av_dir / f"{u.id}.jpg"
                if av_file.exists():
                    avatar_path = str(av_file)
                else:
                    try:
                        p = await client.download_profile_photo(u, file=str(av_file))
                        if p:
                            avatar_path = str(p)
                        await asyncio.sleep(random.uniform(1.0, 2.0))
                    except (FloodWaitError, FloodWaitExceededError, AccountSafetyError):
                        raise
                    except Exception as exc:
                        await self.accounts.handle_telethon_error(aid, exc)
                        logger.debug("Avatar download failed for user %s: %s", u.id, exc)

            pending_users.append((_user_to_dict(u, bio=bio, avatar_path=avatar_path), u.id, role, admin_title, joined_at))

        try:
            # 1. Admins & Creator first (basic groups ignore the admin filter and would return every member as admin;
            #    their roles are derived from ChatParticipant* in step 2 instead)
            if not is_basic_group:
                try:
                    async for u in client.iter_participants(entity, filter=ChannelParticipantsAdmins):
                        if len(saved_ids) >= limit or await self._wait_if_paused(pause_event, cancel_event):
                            break
                        part = getattr(u, "participant", None)
                        role = "creator" if isinstance(part, ChannelParticipantCreator) else "admin"
                        title = getattr(part, "rank", "") or ""
                        joined = _iso(getattr(part, "date", None))
                        await _store_user(u, role=role, admin_title=title, joined_at=joined)
                        saved_ids.add(u.id)
                        admins_count += 1
                    await _flush_users()
                except FloodWaitError as fw:
                    await _flush_users()
                    flood_waits_in_job += 1
                    await self._sleep_safe(
                        aid,
                        fw.seconds,
                        on_progress,
                        progress_current=len(saved_ids),
                        progress_total=limit,
                        flood_wait_count=flood_waits_in_job,
                        cancel_event=cancel_event,
                    )
                except (FloodWaitExceededError, AccountSafetyError):
                    await _flush_users()
                    raise
                except Exception as exc:
                    await _flush_users()
                    await self.accounts.handle_telethon_error(aid, exc)
                    logger.debug("Admin scrape skipped for %s: %s", chat_id, exc)

            # 2. Full member list (standard or aggressive a-z / 0-9 queries)
            queries = [""]
            if aggressive:
                queries.extend(list("abcdefghijklmnopqrstuvwxyz0123456789"))

            try:
                for q in queries:
                    if len(saved_ids) >= limit or await self._wait_if_paused(pause_event, cancel_event):
                        break
                    query_attempts = 0
                    gave_up = False
                    while True:
                        try:
                            async for u in client.iter_participants(
                                entity, search=q, limit=max(1, limit - len(saved_ids))
                            ):
                                if await self._wait_if_paused(pause_event, cancel_event):
                                    break
                                if u.id in saved_ids:
                                    continue
                                part = getattr(u, "participant", None)
                                role = "member"
                                title = ""
                                if isinstance(part, (ChannelParticipantCreator, ChatParticipantCreator)):
                                    role = "creator"
                                    title = getattr(part, "rank", "") or ""
                                elif isinstance(part, (ChannelParticipantAdmin, ChatParticipantAdmin)):
                                    role = "admin"
                                    title = getattr(part, "rank", "") or ""
                                joined = _iso(getattr(part, "date", None))
                                await _store_user(u, role=role, admin_title=title, joined_at=joined)
                                saved_ids.add(u.id)
                                if is_basic_group and role in ("creator", "admin"):
                                    admins_count += 1
                                if len(pending_users) >= 50:
                                    await _flush_users()
                                    if on_progress:
                                        await on_progress(
                                            len(saved_ids),
                                            limit,
                                            f"Harvested {len(saved_ids)} members from {chat['title']} (prefix='{q}')",
                                        )
                            break
                        except FloodWaitError as fw:
                            await _flush_users()
                            flood_waits_in_job += 1
                            query_attempts += 1
                            await self._sleep_safe(
                                aid,
                                fw.seconds,
                                on_progress,
                                progress_current=len(saved_ids),
                                progress_total=limit,
                                flood_wait_count=flood_waits_in_job,
                                cancel_event=cancel_event,
                            )
                            if cancel_event and cancel_event.is_set():
                                break
                            if query_attempts > MAX_MEMBER_QUERY_FLOOD_RETRIES:
                                gave_up = True
                                break
                            # Retry the same query; already-saved ids are skipped via saved_ids.
                        except (FloodWaitExceededError, AccountSafetyError):
                            await _flush_users()
                            raise
                    if gave_up:
                        partial = True
                        logger.warning("Member scrape for %s gave up after repeated FloodWaits; result is partial.", chat_id)
                        break
                    if q:
                        await asyncio.sleep(
                            random.uniform(self.settings.default_min_delay, self.settings.default_max_delay)
                        )
            except ChatAdminRequiredError:
                fallback_used = True
                logger.info("Member list hidden for %s; harvesting senders from recent messages instead.", chat_id)
                if on_progress:
                    await on_progress(len(saved_ids), limit, "Member list hidden — harvesting unique message senders...")
                try:
                    async for msg in client.iter_messages(entity, limit=min(limit, 2000)):
                        if await self._wait_if_paused(pause_event, cancel_event):
                            break
                        sender = getattr(msg, "sender", None)
                        if isinstance(sender, User) and sender.id not in saved_ids:
                            await _store_user(sender, role="sender")
                            saved_ids.add(sender.id)
                            if len(pending_users) >= 40:
                                await _flush_users()
                except FloodWaitError as fw:
                    await _flush_users()
                    flood_waits_in_job += 1
                    await self._sleep_safe(
                        aid,
                        fw.seconds,
                        on_progress,
                        progress_current=len(saved_ids),
                        progress_total=limit,
                        flood_wait_count=flood_waits_in_job,
                        cancel_event=cancel_event,
                    )
                except (FloodWaitExceededError, AccountSafetyError):
                    await _flush_users()
                    raise
                except Exception as exc:
                    await _flush_users()
                    await self.accounts.handle_telethon_error(aid, exc)
                    raise
            except (FloodWaitExceededError, AccountSafetyError):
                await _flush_users()
                raise
            except Exception as exc:
                await _flush_users()
                await self.accounts.handle_telethon_error(aid, exc)
                raise
        finally:
            await _flush_users()

        if on_progress:
            suffix = " (partial: FloodWait retries exhausted)" if partial else ""
            await on_progress(len(saved_ids), limit, f"Done: {len(saved_ids)} members ({admins_count} admins).{suffix}")

        result: dict[str, Any] = {
            "chat_id": chat_id,
            "chat_title": chat["title"],
            "members_saved": len(saved_ids),
            "admins_count": admins_count,
            "fallback_from_messages": fallback_used,
        }
        if partial:
            result["partial"] = True
        return result

    async def download_missing_media(
        self,
        chat_id: int | None = None,
        account_id: int | None = None,
        media_types: list[str] | None = None,
        max_media_mb: int | None = None,
        limit: int = 200,
        on_progress: ProgressCB | None = None,
        cancel_event: asyncio.Event | None = None,
        pause_event: asyncio.Event | None = None,
    ) -> dict[str, Any]:
        """Batch-download previously un-downloaded media files from Telegram via MTProto."""
        rows = await self.db.list_undownloaded_media(chat_id=chat_id, media_types=media_types, limit=limit)
        if not rows:
            if on_progress:
                await on_progress(0, 0, "No undownloaded media files found.")
            return {"downloaded": 0, "skipped": 0, "failed": 0}

        client, acc = await self.accounts.get_client(account_id, require_authorized=True)
        aid = int(acc["id"])
        allowed_media = set(media_types) if media_types else None
        max_mb = max_media_mb or self.settings.max_media_size_mb

        grouped: dict[int, list[dict[str, Any]]] = {}
        for r in rows:
            grouped.setdefault(int(r["chat_id"]), []).append(r)

        downloaded = 0
        skipped = 0
        failed = 0
        processed = 0
        total = len(rows)
        flood_waits_in_job = 0

        for cid, items in grouped.items():
            if await self._wait_if_paused(pause_event, cancel_event):
                break

            chat_row = await self.db.get_chat(cid)
            if chat_row and chat_row.get("chat_type") == "public_web" and not (chat_row.get("username") or "").strip():
                skipped += len(items)
                processed += len(items)
                continue

            try:
                peer = await self._resolve_input_peer(client, cid, chat_row)
            except (FloodWaitError, FloodWaitExceededError, AccountSafetyError):
                raise
            except Exception as exc:
                await self.accounts.handle_telethon_error(aid, exc)
                logger.warning("Could not resolve peer %s for media backfill: %s", cid, exc)
                failed += len(items)
                processed += len(items)
                continue

            msg_ids = list(dict.fromkeys(int(r["msg_id"]) for r in items))
            for i in range(0, len(msg_ids), 50):
                if await self._wait_if_paused(pause_event, cancel_event):
                    break
                chunk_ids = msg_ids[i : i + 50]

                fetched_msgs: list[Any] | None = None
                while fetched_msgs is None:
                    try:
                        res = await client.get_messages(peer, ids=chunk_ids)
                        fetched_msgs = list(res) if isinstance(res, list) else [res]
                    except FloodWaitError as fw:
                        flood_waits_in_job += 1
                        await self._sleep_safe(
                            aid,
                            fw.seconds,
                            on_progress,
                            progress_current=processed,
                            progress_total=total,
                            flood_wait_count=flood_waits_in_job,
                            cancel_event=cancel_event,
                        )
                        if cancel_event and cancel_event.is_set():
                            fetched_msgs = []
                    except (FloodWaitExceededError, AccountSafetyError):
                        raise
                    except Exception as exc:
                        await self.accounts.handle_telethon_error(aid, exc)
                        logger.warning("get_messages failed for chat %s chunk: %s", cid, exc)
                        failed += len(chunk_ids)
                        processed += len(chunk_ids)
                        fetched_msgs = []

                for msg in fetched_msgs:
                    if await self._wait_if_paused(pause_event, cancel_event):
                        break
                    if msg is None or not getattr(msg, "media", None):
                        skipped += 1
                        processed += 1
                        continue

                    done_msg = False
                    while not done_msg:
                        try:
                            media_id, did_dl = await self._download_msg_media(
                                client,
                                msg,
                                cid,
                                allowed_media,
                                max_mb,
                                account_id=aid,
                            )
                            if media_id is not None:
                                async with self.db.write_tx():
                                    await self.db.conn.execute(
                                        "UPDATE messages SET media_id = ?, has_media = 1 WHERE chat_id = ? AND msg_id = ?",
                                        (media_id, cid, msg.id),
                                    )
                            if did_dl:
                                downloaded += 1
                                await asyncio.sleep(random.uniform(0.3, 0.8))
                            else:
                                skipped += 1
                            done_msg = True
                        except FloodWaitError as fw:
                            flood_waits_in_job += 1
                            await self._sleep_safe(
                                aid,
                                fw.seconds,
                                on_progress,
                                progress_current=processed,
                                progress_total=total,
                                flood_wait_count=flood_waits_in_job,
                                cancel_event=cancel_event,
                            )
                            if cancel_event and cancel_event.is_set():
                                done_msg = True
                        except (FloodWaitExceededError, AccountSafetyError):
                            raise
                        except Exception as exc:
                            await self.accounts.handle_telethon_error(aid, exc)
                            logger.warning("Missing media download failed for %s/%s: %s", cid, msg.id, exc)
                            failed += 1
                            done_msg = True

                    processed += 1
                    if on_progress and (processed % 5 == 0 or processed == total):
                        await on_progress(
                            processed,
                            total,
                            f"Media backfill: {downloaded} downloaded, {skipped} skipped, {failed} failed ({processed}/{total})",
                        )

        if on_progress:
            await on_progress(
                processed,
                total,
                f"Media backfill complete: {downloaded} downloaded, {skipped} skipped, {failed} failed.",
            )

        return {
            "downloaded": downloaded,
            "skipped": skipped,
            "failed": failed,
        }

    # ------------------------------------------------------------------
    # v2.0 Discovery, Stories, Global Search, Broadcast Stats & Native STT
    # ------------------------------------------------------------------
    async def discover_similar_channels(
        self,
        target: str | int,
        account_id: int | None = None,
        depth: int = 1,
        max_channels: int = 40,
        include_forwards: bool = True,
        on_progress: ProgressCB | None = None,
    ) -> dict[str, Any]:
        """Snowball discovery via GetChannelRecommendationsRequest + forwarded-from edges."""
        safe_depth = max(1, min(int(depth), 2))
        safe_max = max(5, min(int(max_channels), 60))

        seed_chat = await self.resolve_target(target, account_id=account_id, download_avatar=False)
        seed_id = int(seed_chat["id"])
        aid = account_id or seed_chat.get("account_id")
        client, acc = await self.accounts.get_client(aid, require_authorized=True)
        aid = int(acc["id"])

        recommendations: list[dict[str, Any]] = []
        seen_usernames: set[str] = set()
        if seed_chat.get("username"):
            seen_usernames.add(seed_chat["username"].lstrip("@").lower())

        edges_saved = 0
        frontier: list[tuple[int, str, Any]] = []

        try:
            seed_peer = await self._resolve_input_peer(client, seed_id, seed_chat)
            seed_input_ch = get_input_channel(seed_peer)
            frontier.append((seed_id, seed_chat["title"], seed_input_ch))
        except Exception:
            frontier = []

        visited_ids: set[int] = set()
        for hop in range(safe_depth):
            next_frontier: list[tuple[int, str, Any]] = []
            for src_id, src_title, input_ch in frontier:
                if src_id in visited_ids or len(recommendations) >= safe_max:
                    continue
                visited_ids.add(src_id)
                try:
                    try:
                        res = await client(GetChannelRecommendationsRequest(channel=input_ch))
                    except FloodWaitError as fw_first:
                        await self._sleep_safe(aid, fw_first.seconds, on_progress)
                        res = await client(GetChannelRecommendationsRequest(channel=input_ch))
                    chats_list = getattr(res, "chats", []) or []
                    async with self.db.write_tx():
                        for ch in chats_list:
                            if len(recommendations) >= safe_max:
                                break
                            ch_title = getattr(ch, "title", "") or ""
                            ch_user = getattr(ch, "username", "") or ""
                            ch_id = await client.get_peer_id(ch)
                            participants = getattr(ch, "participants_count", None)
                            verified = bool(getattr(ch, "verified", False))
                            target_key = (ch_user or str(ch_id)).lower()
                            await self.db.upsert_channel_edge(
                                source_chat_id=src_id,
                                source_name=src_title,
                                target_username=ch_user or str(ch_id),
                                target_title=ch_title,
                                target_chat_id=ch_id,
                                edge_type="recommendation",
                                weight=1,
                                commit=False,
                            )
                            edges_saved += 1
                            if target_key not in seen_usernames:
                                seen_usernames.add(target_key)
                                recommendations.append(
                                    {
                                        "id": ch_id,
                                        "title": ch_title,
                                        "username": ch_user,
                                        "participants_count": participants,
                                        "is_verified": verified,
                                        "source_chat_id": src_id,
                                        "source_title": src_title,
                                        "hop": hop + 1,
                                    }
                                )
                                if hop + 1 < safe_depth and isinstance(ch, Channel) and getattr(ch, "access_hash", None):
                                    next_frontier.append(
                                        (ch_id, ch_title, InputChannel(ch.id, ch.access_hash))
                                    )
                    if on_progress:
                        await on_progress(
                            len(recommendations),
                            safe_max,
                            f"Hop {hop + 1}: discovered {len(recommendations)} recommended channels",
                        )
                    if hop + 1 < safe_depth:
                        await asyncio.sleep(random.uniform(1.5, 3.0))
                except FloodWaitError as fw:
                    await self._sleep_safe(aid, fw.seconds, on_progress)
                except (FloodWaitExceededError, AccountSafetyError):
                    raise
                except Exception as exc:
                    await self.accounts.handle_telethon_error(aid, exc)
                    logger.debug("GetChannelRecommendationsRequest failed for %s: %s", src_id, exc)
            frontier = next_frontier

        # Also extract forward edges from DB if requested
        if include_forwards:
            async with self.db.conn.execute(
                """
                SELECT fwd_from_name, fwd_from_id, COUNT(*) AS cnt
                FROM messages
                WHERE chat_id = ? AND fwd_from_name != ''
                GROUP BY fwd_from_name, fwd_from_id
                ORDER BY cnt DESC
                LIMIT 30
                """,
                (seed_id,),
            ) as cur:
                fwd_rows = await cur.fetchall()
            if fwd_rows:
                async with self.db.write_tx():
                    for r in fwd_rows:
                        fname = r["fwd_from_name"]
                        fid = r["fwd_from_id"]
                        await self.db.upsert_channel_edge(
                            source_chat_id=seed_id,
                            source_name=seed_chat["title"],
                            target_username=fname,
                            target_title=fname,
                            target_chat_id=fid,
                            edge_type="forward",
                            weight=int(r["cnt"]),
                            commit=False,
                        )
                        edges_saved += 1

        return {
            "seed": {"id": seed_id, "title": seed_chat["title"], "username": seed_chat.get("username", "")},
            "recommendations": recommendations,
            "edges_saved": edges_saved,
        }

    async def scrape_stories(
        self,
        chat_id: int,
        account_id: int | None = None,
        download_media: bool = True,
        on_progress: ProgressCB | None = None,
    ) -> dict[str, Any]:
        """Archive active ephemeral Telegram Stories for a channel or user via GetPeerStoriesRequest."""
        chat = await self.db.get_chat(chat_id)
        if not chat:
            chat = await self.resolve_target(chat_id, account_id=account_id, download_avatar=False)

        aid = account_id or chat.get("account_id")
        client, acc = await self.accounts.get_client(aid, require_authorized=True)
        aid = int(acc["id"])
        peer = await self._resolve_input_peer(client, chat_id, chat)

        try:
            res = await client(GetPeerStoriesRequest(peer=peer))
        except FloodWaitError as fw:
            await self._sleep_safe(aid, fw.seconds, on_progress)
            res = await client(GetPeerStoriesRequest(peer=peer))
        except (FloodWaitExceededError, AccountSafetyError):
            raise
        except Exception as exc:
            await self.accounts.handle_telethon_error(aid, exc)
            raise

        peer_stories = getattr(res, "stories", None)
        story_list = getattr(peer_stories, "stories", []) or []
        saved = 0
        media_dl = 0

        story_dir = self.settings.media_dir / str(chat_id) / "stories"
        if download_media and story_list:
            story_dir.mkdir(parents=True, exist_ok=True)

        # Phase 1: network I/O (media downloads) happens OUTSIDE the DB write transaction so a FloodWait
        # neither holds the write lock nor rolls back already-collected stories.
        story_rows: list[dict[str, Any]] = []
        abort_exc: Exception | None = None
        media_blocked = False
        for st in story_list:
            sid = getattr(st, "id", None)
            if sid is None:
                continue
            caption = getattr(st, "caption", "") or ""
            media = getattr(st, "media", None)
            mtype = "photo" if isinstance(media, MessageMediaPhoto) else ("video" if isinstance(media, MessageMediaDocument) else "")
            local_path = ""
            if download_media and media is not None and not media_blocked and abort_exc is None:
                existing = await self.db.get_story(chat_id, int(sid))
                if existing and existing.get("local_path") and Path(existing["local_path"]).exists():
                    local_path = existing["local_path"]
                else:
                    ext = ".jpg" if mtype == "photo" else ".mp4"
                    dest = story_dir / f"{sid}{ext}"
                    part = story_dir / f"{sid}{ext}.part"
                    try:
                        for attempt in (0, 1):
                            try:
                                dl = await client.download_media(media, file=str(part))
                                break
                            except FloodWaitError as fw:
                                if attempt == 1:
                                    raise
                                await self._sleep_safe(aid, fw.seconds, on_progress)
                        if dl and Path(dl).exists():
                            os.replace(dl, dest)
                            local_path = str(dest)
                            media_dl += 1
                            await asyncio.sleep(random.uniform(0.3, 0.8))
                    except FloodWaitError as fw:
                        # Still rate-limited after one retry: keep metadata for everything collected so far.
                        part.unlink(missing_ok=True)
                        media_blocked = True
                        logger.warning("Story media download rate-limited again (%ss); archiving metadata only.", fw.seconds)
                    except (FloodWaitExceededError, AccountSafetyError) as exc:
                        part.unlink(missing_ok=True)
                        abort_exc = exc
                    except Exception as exc:
                        part.unlink(missing_ok=True)
                        await self.accounts.handle_telethon_error(aid, exc)

            views_obj = getattr(st, "views", None)
            views_cnt = int(getattr(views_obj, "views_count", 0) or 0) if views_obj else 0
            fwds_cnt = int(getattr(views_obj, "forwards_count", 0) or 0) if views_obj else 0
            story_rows.append(
                {
                    "chat_id": chat_id,
                    "story_id": int(sid),
                    "date": _iso(getattr(st, "date", None)),
                    "expire_date": _iso(getattr(st, "expire_date", None)),
                    "caption": caption,
                    "media_type": mtype,
                    "local_path": local_path,
                    "views": views_cnt,
                    "forwards": fwds_cnt,
                    "is_pinned": bool(getattr(st, "pinned", False)),
                }
            )

        # Phase 2: one short write transaction for all collected rows.
        if story_rows:
            async with self.db.write_tx():
                for row in story_rows:
                    await self.db.upsert_story(row, commit=False)
                    saved += 1

        if abort_exc is not None:
            raise abort_exc

        if on_progress:
            await on_progress(saved, max(saved, 1), f"Archived {saved} stories ({media_dl} media) from {chat['title']}")

        return {
            "chat_id": chat_id,
            "chat_title": chat["title"],
            "stories_saved": saved,
            "media_downloaded": media_dl,
        }

    async def global_search(
        self,
        query: str,
        account_id: int | None = None,
        search_type: str = "channels",
        limit: int = 30,
    ) -> dict[str, Any]:
        """Search Telegram globally for public channels/groups or messages via MTProto."""
        q = query.strip()
        if not q:
            raise ValueError("Search query cannot be empty")
        safe_limit = max(1, min(int(limit), 50))
        client, acc = await self.accounts.get_client(account_id, require_authorized=True)
        aid = int(acc["id"])

        try:
            if search_type == "messages":
                res = await client(
                    SearchGlobalRequest(
                        q=q,
                        filter=InputMessagesFilterEmpty(),
                        min_date=None,
                        max_date=None,
                        offset_rate=0,
                        offset_peer=InputPeerEmpty(),
                        offset_id=0,
                        limit=safe_limit,
                    )
                )
                chats_by_id: dict[int, Any] = {}
                for c in getattr(res, "chats", []) or []:
                    chats_by_id[int(c.id)] = c
                items = []
                for m in getattr(res, "messages", []) or []:
                    if not isinstance(m, Message):
                        continue
                    peer = getattr(m, "peer_id", None)
                    raw_cid = getattr(peer, "channel_id", None) or getattr(peer, "chat_id", None) or getattr(peer, "user_id", None)
                    cobj = chats_by_id.get(int(raw_cid)) if raw_cid else None
                    cuser = getattr(cobj, "username", "") if cobj else ""
                    ctitle = getattr(cobj, "title", "") if cobj else str(raw_cid or "")
                    items.append(
                        {
                            "msg_id": m.id,
                            "chat_title": ctitle,
                            "chat_username": cuser or "",
                            "date": _iso(m.date),
                            "views": int(m.views or 0),
                            "text": (m.message or "")[:600],
                            "permalink": f"https://t.me/{cuser}/{m.id}" if cuser else "",
                        }
                    )
                return {"query": q, "search_type": "messages", "count": len(items), "results": items}

            res = await client(ContactsSearchRequest(q=q, limit=safe_limit))
            items = []
            for ch in getattr(res, "chats", []) or []:
                ch_user = getattr(ch, "username", "") or ""
                is_channel = isinstance(ch, Channel) and not getattr(ch, "megagroup", False)
                items.append(
                    {
                        "id": await client.get_peer_id(ch),
                        "title": getattr(ch, "title", "") or ch_user,
                        "username": ch_user,
                        "chat_type": "channel" if is_channel else "supergroup",
                        "participants_count": getattr(ch, "participants_count", None),
                        "is_verified": bool(getattr(ch, "verified", False)),
                    }
                )
            return {"query": q, "search_type": "channels", "count": len(items), "results": items}
        except (FloodWaitError, FloodWaitExceededError, AccountSafetyError):
            raise
        except Exception as exc:
            await self.accounts.handle_telethon_error(aid, exc)
            raise

    async def get_broadcast_stats(
        self,
        chat_id: int,
        account_id: int | None = None,
    ) -> dict[str, Any]:
        """Fetch native Telegram GetBroadcastStatsRequest (admin) + always include computed BI metrics."""
        bi_list = await self.db.get_channel_bi_metrics(chat_id=chat_id, days=30)
        bi_metrics = bi_list[0] if bi_list else None

        chat = await self.db.get_chat(chat_id)
        if not chat or chat.get("chat_type") == "public_web":
            return {
                "chat_id": chat_id,
                "native_stats_available": False,
                "reason": "Native Telegram broadcast stats require an MTProto admin account.",
                "bi_metrics": bi_metrics,
            }

        aid = account_id or chat.get("account_id")
        try:
            client, acc = await self.accounts.get_client(aid, require_authorized=True)
            aid = int(acc["id"])
            peer = await self._resolve_input_peer(client, chat_id, chat)
            # client.get_stats transparently follows StatsMigrateError to the stats DC.
            stats = await client.get_stats(peer)
            return {
                "chat_id": chat_id,
                "native_stats_available": True,
                "followers": getattr(getattr(stats, "followers", None), "current", None),
                "views_per_post": getattr(getattr(stats, "views_per_post", None), "current", None),
                "shares_per_post": getattr(getattr(stats, "shares_per_post", None), "current", None),
                "reactions_per_post": getattr(getattr(stats, "reactions_per_post", None), "current", None),
                "enabled_notifications": getattr(getattr(stats, "enabled_notifications", None), "part", None),
                "bi_metrics": bi_metrics,
            }
        except (FloodWaitExceededError, AccountSafetyError):
            raise
        except FloodWaitError as fw:
            return {
                "chat_id": chat_id,
                "native_stats_available": False,
                "reason": f"FLOOD_WAIT_{fw.seconds}",
                "bi_metrics": bi_metrics,
            }
        except Exception as exc:
            return {
                "chat_id": chat_id,
                "native_stats_available": False,
                "reason": str(exc),
                "bi_metrics": bi_metrics,
            }

    async def transcribe_telegram_native(
        self,
        chat_id: int,
        msg_id: int,
        account_id: int | None = None,
    ) -> dict[str, Any]:
        """Transcribe a voice/video_note message using Telegram's native TranscribeAudioRequest."""
        chat = await self.db.get_chat(chat_id)
        if not chat:
            raise ValueError(f"Chat {chat_id} not found")
        aid = account_id or chat.get("account_id")
        client, acc = await self.accounts.get_client(aid, require_authorized=True)
        aid = int(acc["id"])
        peer = await self._resolve_input_peer(client, chat_id, chat)
        try:
            res = await client(TranscribeAudioRequest(peer=peer, msg_id=msg_id))
            # Telegram transcribes asynchronously: while `pending` the text is only a partial result.
            for _ in range(5):
                if not getattr(res, "pending", False):
                    break
                await asyncio.sleep(2.0)
                res = await client(TranscribeAudioRequest(peer=peer, msg_id=msg_id))
            pending = bool(getattr(res, "pending", False))
            text = (getattr(res, "text", "") or "").strip()
            if text and not pending:
                await self.db.update_message_enrichment(chat_id, msg_id, transcript_text=text)
            return {
                "chat_id": chat_id,
                "msg_id": msg_id,
                "pending": pending,
                "transcript_text": text,
            }
        except (FloodWaitExceededError, AccountSafetyError):
            raise
        except Exception as exc:
            await self.accounts.handle_telethon_error(aid, exc)
            raise
