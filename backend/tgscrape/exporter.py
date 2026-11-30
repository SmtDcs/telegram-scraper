"""Multi-format exporter: JSON, JSONL, CSV, Excel (.xlsx), HTML Archive, Markdown, SQLite, Members CSV/JSON."""

from __future__ import annotations

import asyncio
import csv
import html
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from .config import Settings
from .db import Database
from .security import neutralize_spreadsheet_cell, sanitize_filename

SUPPORTED_FORMATS = (
    "json",
    "jsonl",
    "csv",
    "xlsx",
    "html",
    "markdown",
    "md",
    "sqlite",
    "members_csv",
    "members_json",
    "edgelist_csv",
    "graph_json",
)
MESSAGE_ONLY_FORMATS = frozenset({"jsonl", "csv", "html", "markdown"})
MEMBER_ONLY_FORMATS = frozenset({"members_csv", "members_json"})
GRAPH_FORMATS = frozenset({"edgelist_csv", "graph_json"})

FILTERED_SQLITE_SCHEMA = """
CREATE TABLE chats (
    id INTEGER PRIMARY KEY,
    username TEXT DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    chat_type TEXT NOT NULL DEFAULT 'channel',
    description TEXT DEFAULT '',
    participants_count INTEGER,
    online_count INTEGER,
    linked_chat_id INTEGER,
    is_forum INTEGER NOT NULL DEFAULT 0,
    is_verified INTEGER NOT NULL DEFAULT 0,
    is_scam INTEGER NOT NULL DEFAULT 0,
    is_fake INTEGER NOT NULL DEFAULT 0,
    is_restricted INTEGER NOT NULL DEFAULT 0,
    slowmode_seconds INTEGER DEFAULT 0,
    pinned_msg_id INTEGER,
    invite_link TEXT DEFAULT '',
    last_scraped_msg_id INTEGER DEFAULT 0,
    min_scraped_msg_id INTEGER DEFAULT 0,
    last_scraped_at TEXT,
    created_at TEXT DEFAULT '',
    updated_at TEXT DEFAULT ''
);

CREATE TABLE forum_topics (
    chat_id INTEGER NOT NULL,
    topic_id INTEGER NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    icon_emoji TEXT DEFAULT '',
    top_message INTEGER DEFAULT 0,
    is_closed INTEGER NOT NULL DEFAULT 0,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT DEFAULT '',
    PRIMARY KEY (chat_id, topic_id)
);

CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT DEFAULT '',
    usernames_json TEXT DEFAULT '[]',
    first_name TEXT DEFAULT '',
    last_name TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    bio TEXT DEFAULT '',
    is_bot INTEGER NOT NULL DEFAULT 0,
    is_verified INTEGER NOT NULL DEFAULT 0,
    is_scam INTEGER NOT NULL DEFAULT 0,
    is_fake INTEGER NOT NULL DEFAULT 0,
    is_premium INTEGER NOT NULL DEFAULT 0,
    status_type TEXT DEFAULT '',
    last_seen TEXT DEFAULT '',
    first_seen_at TEXT DEFAULT '',
    updated_at TEXT DEFAULT ''
);

CREATE TABLE chat_members (
    chat_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    admin_title TEXT DEFAULT '',
    joined_at TEXT DEFAULT '',
    scraped_at TEXT DEFAULT '',
    PRIMARY KEY (chat_id, user_id)
);

CREATE TABLE messages (
    chat_id INTEGER NOT NULL,
    msg_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    edit_date TEXT,
    sender_id INTEGER,
    sender_username TEXT DEFAULT '',
    sender_name TEXT DEFAULT '',
    post_author TEXT DEFAULT '',
    text TEXT DEFAULT '',
    raw_text TEXT DEFAULT '',
    entities_json TEXT DEFAULT '[]',
    views INTEGER DEFAULT 0,
    forwards INTEGER DEFAULT 0,
    replies_count INTEGER DEFAULT 0,
    reply_to_msg_id INTEGER,
    reply_to_top_id INTEGER,
    topic_id INTEGER,
    grouped_id INTEGER,
    reactions_json TEXT DEFAULT '[]',
    poll_json TEXT DEFAULT '',
    geo_json TEXT DEFAULT '',
    contact_json TEXT DEFAULT '',
    via_bot TEXT DEFAULT '',
    fwd_from_id INTEGER,
    fwd_from_name TEXT DEFAULT '',
    fwd_from_post_id INTEGER,
    fwd_date TEXT,
    has_media INTEGER NOT NULL DEFAULT 0,
    media_type TEXT DEFAULT '',
    is_pinned INTEGER NOT NULL DEFAULT 0,
    is_service INTEGER NOT NULL DEFAULT 0,
    service_action TEXT DEFAULT '',
    is_deleted INTEGER NOT NULL DEFAULT 0,
    deleted_at TEXT,
    ai_category TEXT DEFAULT '',
    ai_sentiment TEXT DEFAULT '',
    ai_summary TEXT DEFAULT '',
    ai_tags_json TEXT DEFAULT '[]',
    ai_importance INTEGER,
    ocr_text TEXT DEFAULT '',
    transcript_text TEXT DEFAULT '',
    translated_text TEXT DEFAULT '',
    translated_lang TEXT DEFAULT '',
    detected_lang TEXT DEFAULT '',
    permalink TEXT DEFAULT '',
    scraped_at TEXT DEFAULT '',
    updated_at TEXT DEFAULT '',
    PRIMARY KEY (chat_id, msg_id)
);

CREATE TABLE extracted_entities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL,
    msg_id INTEGER NOT NULL,
    entity_type TEXT NOT NULL,
    value TEXT NOT NULL,
    date TEXT NOT NULL,
    UNIQUE(chat_id, msg_id, entity_type, value)
);

CREATE INDEX idx_messages_date ON messages(date DESC);
CREATE INDEX idx_messages_chat_date ON messages(chat_id, date DESC);
CREATE INDEX idx_chat_members_user ON chat_members(user_id);
CREATE INDEX idx_entities_type_val ON extracted_entities(entity_type, value);
"""


class Exporter:
    """Exports scraped Telegram datasets to 9 rich formats safely without blocking the event loop."""

    def __init__(self, db: Database, settings: Settings):
        self.db = db
        self.settings = settings

    @staticmethod
    def _safe_cell(val: Any) -> Any:
        if isinstance(val, str):
            return neutralize_spreadsheet_cell(val)
        return val

    async def export(
        self,
        fmt: str,
        chat_id: int | None = None,
        q: str = "",
        date_from: str = "",
        date_to: str = "",
        limit: int = 50000,
        include_members: bool = True,
    ) -> dict[str, Any]:
        fmt = fmt.lower().strip()
        if fmt not in SUPPORTED_FORMATS:
            raise ValueError(f"Unsupported export format: {fmt}")
        if fmt == "md":
            fmt = "markdown"

        self.settings.exports_dir.mkdir(parents=True, exist_ok=True)
        ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        chat = await self.db.get_chat(chat_id) if chat_id is not None else None
        slug = sanitize_filename(chat["username"] or chat["title"] if chat else "all_chats")

        # Graph exports (channel recommendations + forwards for Gephi / D3)
        if fmt in GRAPH_FORMATS:
            edges = await self.db.list_channel_edges(source_chat_id=chat_id, limit=limit)
            ext = "csv" if fmt == "edgelist_csv" else "json"
            out_path = self.settings.exports_dir / f"teleharvest_{slug}_graph_{ts}.{ext}"
            if fmt == "edgelist_csv":
                await asyncio.to_thread(self._write_edgelist_csv, out_path, edges)
            else:
                await asyncio.to_thread(self._write_graph_json, out_path, edges)
            return self._meta(out_path, fmt, len(edges), 0)

        # Direct member-only exports
        if fmt in MEMBER_ONLY_FORMATS:
            members, _ = await self.db.list_users(chat_id=chat_id, q=q, limit=limit, offset=0)
            ext = "csv" if fmt == "members_csv" else "json"
            out_path = self.settings.exports_dir / f"teleharvest_{slug}_members_{ts}.{ext}"
            if fmt == "members_csv":
                await asyncio.to_thread(self._write_members_csv, out_path, members)
            else:
                await asyncio.to_thread(self._write_members_json, out_path, chat, members)
            return self._meta(out_path, fmt, 0, len(members))

        messages, total_msgs = await self.db.search_messages(
            q=q,
            chat_id=chat_id,
            date_from=date_from,
            date_to=date_to,
            sort_by="date_asc",
            limit=limit,
            offset=0,
        )

        # Only fetch members for formats that actually include member data
        members: list[dict[str, Any]] = []
        if include_members and fmt not in MESSAGE_ONLY_FORMATS:
            members, _ = await self.db.list_users(chat_id=chat_id, limit=50000, offset=0)

        if fmt == "sqlite":
            out_path = self.settings.exports_dir / f"teleharvest_{slug}_{ts}.db"
            chats_rows, forum_topics, chat_members_rows, extracted_entities, filtered_members = (
                await self._collect_sqlite_rows(
                    chat=chat,
                    chat_id=chat_id,
                    q=q,
                    date_from=date_from,
                    date_to=date_to,
                    messages=messages,
                    members=members,
                    include_members=include_members,
                )
            )
            await asyncio.to_thread(
                self._write_filtered_sqlite,
                out_path,
                chats_rows,
                messages,
                filtered_members,
                chat_members_rows,
                extracted_entities,
                forum_topics,
            )
            return self._meta(out_path, "sqlite", len(messages), len(filtered_members), total=total_msgs)

        ext_map = {
            "json": "json",
            "jsonl": "jsonl",
            "csv": "csv",
            "xlsx": "xlsx",
            "html": "html",
            "markdown": "md",
        }
        out_path = self.settings.exports_dir / f"teleharvest_{slug}_{ts}.{ext_map[fmt]}"

        if fmt == "json":
            await asyncio.to_thread(self._write_json, out_path, chat, messages, members)
        elif fmt == "jsonl":
            await asyncio.to_thread(self._write_jsonl, out_path, messages)
        elif fmt == "csv":
            await asyncio.to_thread(self._write_csv, out_path, messages)
        elif fmt == "xlsx":
            analytics = await self.db.get_analytics(chat_id=chat_id, days=365)
            await asyncio.to_thread(self._write_xlsx, out_path, chat, messages, members, analytics)
        elif fmt == "html":
            await asyncio.to_thread(self._write_html, out_path, chat, messages)
        elif fmt == "markdown":
            await asyncio.to_thread(self._write_markdown, out_path, chat, messages)

        members_exported = 0 if (fmt in MESSAGE_ONLY_FORMATS or not include_members) else len(members)
        return self._meta(out_path, fmt, len(messages), members_exported, total=total_msgs)

    async def _collect_sqlite_rows(
        self,
        chat: dict[str, Any] | None,
        chat_id: int | None,
        q: str,
        date_from: str,
        date_to: str,
        messages: list[dict[str, Any]],
        members: list[dict[str, Any]],
        include_members: bool,
    ) -> tuple[
        list[dict[str, Any]],
        list[dict[str, Any]],
        list[dict[str, Any]],
        list[dict[str, Any]],
        list[dict[str, Any]],
    ]:
        """Collect ONLY filtered public/scraped data for SQLite export (never accounts/settings/rules/jobs)."""
        has_msg_filter = bool(q.strip() or date_from or date_to)
        msg_chat_ids = {int(m["chat_id"]) for m in messages}

        if chat_id is not None:
            chats_rows = [chat] if chat else []
        else:
            all_chats = await self.db.list_chats()
            if has_msg_filter:
                chats_rows = [c for c in all_chats if int(c["id"]) in msg_chat_ids]
            else:
                chats_rows = all_chats

        exported_chat_ids = sorted({int(c["id"]) for c in chats_rows} | msg_chat_ids)

        # Forum topics for exported chats
        forum_topics: list[dict[str, Any]] = []
        for cid in exported_chat_ids:
            forum_topics.extend(await self.db.list_forum_topics(cid))

        # Extracted entities scoped strictly to exported (chat_id, msg_id) pairs
        # (queried in msg_id chunks per chat so a filtered export never loads the whole chat's entities)
        extracted_entities: list[dict[str, Any]] = []
        if messages:
            ids_by_chat: dict[int, list[int]] = {}
            for m in messages:
                ids_by_chat.setdefault(int(m["chat_id"]), []).append(int(m["msg_id"]))
            chunk_size = 500
            for cid, mids in ids_by_chat.items():
                for i in range(0, len(mids), chunk_size):
                    chunk = mids[i : i + chunk_size]
                    placeholders = ",".join("?" for _ in chunk)
                    async with self.db.conn.execute(
                        "SELECT chat_id, msg_id, entity_type, value, date FROM extracted_entities "
                        f"WHERE chat_id = ? AND msg_id IN ({placeholders})",
                        [cid, *chunk],
                    ) as cur:
                        extracted_entities.extend(dict(r) for r in await cur.fetchall())

        # Members & chat_members (only when include_members=True)
        chat_members_rows: list[dict[str, Any]] = []
        filtered_members: list[dict[str, Any]] = []
        if include_members:
            if chat_id is not None:
                async with self.db.conn.execute(
                    "SELECT chat_id, user_id, role, admin_title, joined_at, scraped_at FROM chat_members WHERE chat_id = ?",
                    (chat_id,),
                ) as cur:
                    chat_members_rows = [dict(r) for r in await cur.fetchall()]
                filtered_members = members
            elif exported_chat_ids:
                placeholders = ",".join("?" for _ in exported_chat_ids)
                async with self.db.conn.execute(
                    f"SELECT chat_id, user_id, role, admin_title, joined_at, scraped_at FROM chat_members WHERE chat_id IN ({placeholders})",
                    exported_chat_ids,
                ) as cur:
                    chat_members_rows = [dict(r) for r in await cur.fetchall()]
                if has_msg_filter:
                    allowed_uids = {int(cm["user_id"]) for cm in chat_members_rows} | {
                        int(m["sender_id"]) for m in messages if m.get("sender_id") is not None
                    }
                    filtered_members = [u for u in members if int(u["id"]) in allowed_uids]
                else:
                    filtered_members = members

        return chats_rows, forum_topics, chat_members_rows, extracted_entities, filtered_members

    def _meta(
        self,
        path: Path,
        fmt: str,
        msg_count: int,
        member_count: int,
        total: int | None = None,
    ) -> dict[str, Any]:
        meta = {
            "file_name": path.name,
            "file_path": str(path),
            "format": fmt,
            "size_bytes": path.stat().st_size if path.exists() else 0,
            "messages_exported": msg_count,
            "members_exported": member_count,
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        if total is not None:
            # `total` = messages matching the filters; the export is cut at `limit` (oldest first).
            meta["total"] = total
            meta["truncated"] = total > msg_count
        return meta

    def list_exports(self) -> list[dict[str, Any]]:
        self.settings.exports_dir.mkdir(parents=True, exist_ok=True)
        out = []
        for p in sorted(self.settings.exports_dir.iterdir(), key=lambda x: x.stat().st_mtime, reverse=True):
            if p.is_file():
                st = p.stat()
                out.append(
                    {
                        "file_name": p.name,
                        "size_bytes": st.st_size,
                        "format": p.suffix.lstrip("."),
                        "modified_at": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
                    }
                )
        return out

    @staticmethod
    def _write_filtered_sqlite(
        path: Path,
        chats: list[dict[str, Any]],
        messages: list[dict[str, Any]],
        users: list[dict[str, Any]],
        chat_members: list[dict[str, Any]],
        extracted_entities: list[dict[str, Any]],
        forum_topics: list[dict[str, Any]],
    ) -> None:
        """Create a sanitized, filtered SQLite database containing zero credentials or internal tables."""
        if path.exists():
            path.unlink()
        conn = sqlite3.connect(str(path))
        try:
            conn.executescript(FILTERED_SQLITE_SCHEMA)

            if chats:
                conn.executemany(
                    """
                    INSERT OR REPLACE INTO chats (
                        id, username, title, chat_type, description, participants_count,
                        online_count, linked_chat_id, is_forum, is_verified, is_scam,
                        is_fake, is_restricted, slowmode_seconds, pinned_msg_id, invite_link,
                        last_scraped_msg_id, min_scraped_msg_id, last_scraped_at,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    [
                        (
                            int(c["id"]),
                            c.get("username") or "",
                            c.get("title") or "",
                            c.get("chat_type") or "channel",
                            c.get("description") or "",
                            c.get("participants_count"),
                            c.get("online_count"),
                            c.get("linked_chat_id"),
                            int(bool(c.get("is_forum", 0))),
                            int(bool(c.get("is_verified", 0))),
                            int(bool(c.get("is_scam", 0))),
                            int(bool(c.get("is_fake", 0))),
                            int(bool(c.get("is_restricted", 0))),
                            c.get("slowmode_seconds") or 0,
                            c.get("pinned_msg_id"),
                            c.get("invite_link") or "",
                            c.get("last_scraped_msg_id") or 0,
                            c.get("min_scraped_msg_id") or 0,
                            c.get("last_scraped_at"),
                            c.get("created_at") or "",
                            c.get("updated_at") or "",
                        )
                        for c in chats
                    ],
                )

            if forum_topics:
                conn.executemany(
                    """
                    INSERT OR REPLACE INTO forum_topics (
                        chat_id, topic_id, title, icon_emoji, top_message, is_closed, is_pinned, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    [
                        (
                            int(t["chat_id"]),
                            int(t["topic_id"]),
                            t.get("title") or "",
                            t.get("icon_emoji") or "",
                            int(t.get("top_message") or 0),
                            int(bool(t.get("is_closed", 0))),
                            int(bool(t.get("is_pinned", 0))),
                            t.get("updated_at") or "",
                        )
                        for t in forum_topics
                    ],
                )

            if users:
                conn.executemany(
                    """
                    INSERT OR REPLACE INTO users (
                        id, username, usernames_json, first_name, last_name, phone, bio,
                        is_bot, is_verified, is_scam, is_fake, is_premium,
                        status_type, last_seen, first_seen_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    [
                        (
                            int(u["id"]),
                            u.get("username") or "",
                            u.get("usernames_json") or "[]",
                            u.get("first_name") or "",
                            u.get("last_name") or "",
                            u.get("phone") or "",
                            u.get("bio") or "",
                            int(bool(u.get("is_bot", 0))),
                            int(bool(u.get("is_verified", 0))),
                            int(bool(u.get("is_scam", 0))),
                            int(bool(u.get("is_fake", 0))),
                            int(bool(u.get("is_premium", 0))),
                            u.get("status_type") or "",
                            u.get("last_seen") or "",
                            u.get("first_seen_at") or "",
                            u.get("updated_at") or "",
                        )
                        for u in users
                    ],
                )

            if chat_members:
                conn.executemany(
                    """
                    INSERT OR REPLACE INTO chat_members (
                        chat_id, user_id, role, admin_title, joined_at, scraped_at
                    ) VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    [
                        (
                            int(cm["chat_id"]),
                            int(cm["user_id"]),
                            cm.get("role") or "member",
                            cm.get("admin_title") or "",
                            cm.get("joined_at") or "",
                            cm.get("scraped_at") or "",
                        )
                        for cm in chat_members
                    ],
                )

            if messages:
                conn.executemany(
                    """
                    INSERT OR REPLACE INTO messages (
                        chat_id, msg_id, date, edit_date, sender_id, sender_username, sender_name,
                        post_author, text, raw_text, entities_json, views, forwards, replies_count,
                        reply_to_msg_id, reply_to_top_id, topic_id, grouped_id, reactions_json,
                        poll_json, geo_json, contact_json, via_bot, fwd_from_id, fwd_from_name,
                        fwd_from_post_id, fwd_date, has_media, media_type, is_pinned,
                        is_service, service_action, is_deleted, deleted_at,
                        ai_category, ai_sentiment, ai_summary, ai_tags_json, ai_importance,
                        ocr_text, transcript_text, translated_text, translated_lang, detected_lang,
                        permalink, scraped_at, updated_at
                    ) VALUES (
                        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                    )
                    """,
                    [
                        (
                            int(m["chat_id"]),
                            int(m["msg_id"]),
                            m.get("date") or "",
                            m.get("edit_date"),
                            m.get("sender_id"),
                            m.get("sender_username") or "",
                            m.get("sender_name") or "",
                            m.get("post_author") or "",
                            m.get("text") or "",
                            m.get("raw_text") or "",
                            m.get("entities_json") or "[]",
                            int(m.get("views") or 0),
                            int(m.get("forwards") or 0),
                            int(m.get("replies_count") or 0),
                            m.get("reply_to_msg_id"),
                            m.get("reply_to_top_id"),
                            m.get("topic_id"),
                            m.get("grouped_id"),
                            m.get("reactions_json") or "[]",
                            m.get("poll_json") or "",
                            m.get("geo_json") or "",
                            m.get("contact_json") or "",
                            m.get("via_bot") or "",
                            m.get("fwd_from_id"),
                            m.get("fwd_from_name") or "",
                            m.get("fwd_from_post_id"),
                            m.get("fwd_date"),
                            int(bool(m.get("has_media", 0))),
                            m.get("media_type") or "",
                            int(bool(m.get("is_pinned", 0))),
                            int(bool(m.get("is_service", 0))),
                            m.get("service_action") or "",
                            int(bool(m.get("is_deleted", 0))),
                            m.get("deleted_at"),
                            m.get("ai_category") or "",
                            m.get("ai_sentiment") or "",
                            m.get("ai_summary") or "",
                            m.get("ai_tags_json") or "[]",
                            m.get("ai_importance"),
                            m.get("ocr_text") or "",
                            m.get("transcript_text") or "",
                            m.get("translated_text") or "",
                            m.get("translated_lang") or "",
                            m.get("detected_lang") or "",
                            m.get("permalink") or "",
                            m.get("scraped_at") or "",
                            m.get("updated_at") or "",
                        )
                        for m in messages
                    ],
                )

            if extracted_entities:
                conn.executemany(
                    """
                    INSERT OR IGNORE INTO extracted_entities (chat_id, msg_id, entity_type, value, date)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    [
                        (
                            int(e["chat_id"]),
                            int(e["msg_id"]),
                            e.get("entity_type") or "",
                            e.get("value") or "",
                            e.get("date") or "",
                        )
                        for e in extracted_entities
                    ],
                )

            conn.commit()
        except Exception:
            conn.close()
            if path.exists():
                try:
                    path.unlink()
                except OSError:
                    pass
            raise
        else:
            conn.close()

    @staticmethod
    def _write_json(
        path: Path,
        chat: dict[str, Any] | None,
        messages: list[dict[str, Any]],
        members: list[dict[str, Any]],
    ) -> None:
        payload = {
            "exported_at": datetime.now(timezone.utc).isoformat(),
            "chat": chat,
            "counts": {"messages": len(messages), "members": len(members)},
            "messages": messages,
            "members": members,
        }
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    @staticmethod
    def _write_jsonl(path: Path, messages: list[dict[str, Any]]) -> None:
        with path.open("w", encoding="utf-8") as f:
            for m in messages:
                f.write(json.dumps(m, ensure_ascii=False) + "\n")

    @staticmethod
    def _edge_node_ids(e: dict[str, Any]) -> tuple[str, str]:
        """Stable (source_id, target_id) shared by every graph export: chat ids, else lower-cased username."""
        src = e.get("source_chat_id")
        src_id = str(src) if src is not None else str(e.get("source_name") or "seed")
        tgt = e.get("target_chat_id")
        if tgt is not None:
            tgt_id = str(tgt)
        else:
            tgt_id = str(e.get("target_username") or e.get("target_title") or "target").lstrip("@").lower()
        return src_id, tgt_id

    @classmethod
    def _write_edgelist_csv(cls, path: Path, edges: list[dict[str, Any]]) -> None:
        cols = [
            "Source", "Target", "Type", "EdgeKind", "Weight", "TargetTitle", "DiscoveredAt",
            "SourceLabel", "TargetLabel", "TargetUsername",
        ]
        with path.open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=cols)
            writer.writeheader()
            for e in edges:
                src, tgt = cls._edge_node_ids(e)
                src_label = e.get("source_name") or src
                tgt_label = e.get("target_title") or e.get("target_username") or tgt
                writer.writerow(
                    {
                        # Numeric (possibly negative) chat ids must stay raw: "-100..." is not a formula.
                        "Source": src if src.lstrip("-").isdigit() else cls._safe_cell(src),
                        "Target": tgt if tgt.lstrip("-").isdigit() else cls._safe_cell(tgt),
                        "SourceLabel": cls._safe_cell(src_label),
                        "TargetLabel": cls._safe_cell(tgt_label),
                        "TargetUsername": cls._safe_cell(e.get("target_username") or ""),
                        "Type": "Directed",
                        "EdgeKind": cls._safe_cell(e.get("edge_type") or "recommendation"),
                        "Weight": int(e.get("weight") or 1),
                        "TargetTitle": cls._safe_cell(e.get("target_title") or ""),
                        "DiscoveredAt": e.get("discovered_at") or "",
                    }
                )

    @classmethod
    def _write_graph_json(cls, path: Path, edges: list[dict[str, Any]]) -> None:
        nodes_map: dict[str, dict[str, Any]] = {}
        links: list[dict[str, Any]] = []
        for e in edges:
            src_id, tgt_id = cls._edge_node_ids(e)
            src_label = e.get("source_name") or src_id
            tgt_label = e.get("target_title") or e.get("target_username") or tgt_id
            nodes_map.setdefault(src_id, {"id": src_id, "label": src_label, "kind": "seed"})
            nodes_map[src_id]["kind"] = "seed"
            nodes_map.setdefault(
                tgt_id,
                {"id": tgt_id, "label": tgt_label, "username": e.get("target_username") or "", "kind": "discovered"},
            )
            links.append(
                {
                    "source": src_id,
                    "target": tgt_id,
                    "edge_type": e.get("edge_type") or "recommendation",
                    "weight": int(e.get("weight") or 1),
                }
            )
        payload = {
            "exported_at": datetime.now(timezone.utc).isoformat(),
            "nodes": list(nodes_map.values()),
            "edges": links,
        }
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    @classmethod
    def _write_csv(cls, path: Path, messages: list[dict[str, Any]]) -> None:
        cols = [
            "chat_id", "chat_title", "msg_id", "date", "edit_date",
            "sender_id", "sender_username", "sender_name", "text",
            "ocr_text", "transcript_text", "translated_text",
            "views", "forwards", "replies_count", "reply_to_msg_id",
            "media_type", "fwd_from_name", "reactions_json",
            "is_deleted", "ai_category", "ai_sentiment", "ai_importance",
            "permalink",
        ]
        # UTF-8 BOM for seamless Turkish Excel display
        with path.open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
            writer.writeheader()
            for m in messages:
                safe_row = {col: cls._safe_cell(m.get(col, "")) for col in cols}
                writer.writerow(safe_row)

    @classmethod
    def _write_members_csv(cls, path: Path, members: list[dict[str, Any]]) -> None:
        cols = [
            "id", "username", "first_name", "last_name", "phone", "bio",
            "roles", "chats_count", "chat_titles", "message_count",
            "is_bot", "is_premium", "is_verified", "is_scam", "is_fake",
            "status_type", "last_seen", "first_seen_at",
        ]
        with path.open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
            writer.writeheader()
            for u in members:
                safe_row = {col: cls._safe_cell(u.get(col, "")) for col in cols}
                writer.writerow(safe_row)

    @staticmethod
    def _write_members_json(
        path: Path,
        chat: dict[str, Any] | None,
        members: list[dict[str, Any]],
    ) -> None:
        payload = {
            "exported_at": datetime.now(timezone.utc).isoformat(),
            "chat": chat,
            "counts": {"members": len(members)},
            "members": members,
        }
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    @classmethod
    def _write_xlsx(
        cls,
        path: Path,
        chat: dict[str, Any] | None,
        messages: list[dict[str, Any]],
        members: list[dict[str, Any]],
        analytics: dict[str, Any],
    ) -> None:
        wb = Workbook()
        header_fill = PatternFill(start_color="0F172A", end_color="0F172A", fill_type="solid")
        header_font = Font(color="F8FAFC", bold=True, size=10)

        def style_sheet(ws: Any, headers: list[str]) -> None:
            ws.append(headers)
            ws.freeze_panes = "A2"
            for col_idx in range(1, len(headers) + 1):
                cell = ws.cell(row=1, column=col_idx)
                cell.fill = header_fill
                cell.font = header_font
                cell.alignment = Alignment(vertical="center")

        def append_safe(ws: Any, row: list[Any]) -> None:
            # openpyxl raises IllegalCharacterError on control chars (\x0b, \x1f, ...): strip them first.
            ws.append(
                [
                    cls._safe_cell(ILLEGAL_CHARACTERS_RE.sub("", v) if isinstance(v, str) else v)
                    for v in row
                ]
            )

        # Sheet 1: Messages
        ws_msg = wb.active
        ws_msg.title = "Messages"
        msg_headers = [
            "Chat", "Msg ID", "Date (UTC)", "Sender", "Username", "Text",
            "OCR Text", "Transcript", "Translation",
            "Views", "Forwards", "Replies", "Media", "Forward From",
            "Reactions", "Deleted", "AI Category", "AI Sentiment", "AI Importance", "Permalink",
        ]
        style_sheet(ws_msg, msg_headers)
        for m in messages:
            append_safe(
                ws_msg,
                [
                    m.get("chat_title") or m["chat_id"],
                    m["msg_id"],
                    m.get("date") or "",
                    m.get("sender_name") or "",
                    m.get("sender_username") or "",
                    (m.get("text") or "")[:32000],
                    (m.get("ocr_text") or "")[:16000],
                    (m.get("transcript_text") or "")[:16000],
                    (m.get("translated_text") or "")[:16000],
                    m.get("views") or 0,
                    m.get("forwards") or 0,
                    m.get("replies_count") or 0,
                    m.get("media_type") or "",
                    m.get("fwd_from_name") or "",
                    m.get("reactions_json") or "",
                    "YES" if m.get("is_deleted") else "",
                    m.get("ai_category") or "",
                    m.get("ai_sentiment") or "",
                    m.get("ai_importance") or "",
                    m.get("permalink") or "",
                ],
            )
        widths = [22, 10, 22, 20, 18, 60, 32, 32, 32, 10, 10, 10, 12, 20, 20, 9, 14, 12, 12, 34]
        for idx, w in enumerate(widths, 1):
            ws_msg.column_dimensions[get_column_letter(idx)].width = w

        # Sheet 2: Members
        ws_mem = wb.create_sheet("Members")
        mem_headers = [
            "User ID", "Username", "First Name", "Last Name", "Phone", "Bio",
            "Roles", "Chats Count", "Message Count", "Bot", "Premium", "Verified", "Status",
        ]
        style_sheet(ws_mem, mem_headers)
        for u in members:
            append_safe(
                ws_mem,
                [
                    u["id"],
                    u.get("username") or "",
                    u.get("first_name") or "",
                    u.get("last_name") or "",
                    u.get("phone") or "",
                    (u.get("bio") or "")[:500],
                    u.get("roles") or "",
                    u.get("chats_count") or 0,
                    u.get("message_count") or 0,
                    "YES" if u.get("is_bot") else "",
                    "YES" if u.get("is_premium") else "",
                    "YES" if u.get("is_verified") else "",
                    u.get("status_type") or "",
                ],
            )
        for idx, w in enumerate([14, 20, 18, 18, 16, 40, 16, 12, 14, 8, 10, 10, 14], 1):
            ws_mem.column_dimensions[get_column_letter(idx)].width = w

        # Sheet 3: Top Entities (Links, Hashtags, Cashtags)
        ws_ent = wb.create_sheet("Links & Tags")
        style_sheet(ws_ent, ["Type", "Value", "Occurrences"])
        for etype, key in [("hashtag", "top_hashtags"), ("cashtag", "top_cashtags"), ("domain", "top_domains"), ("mention", "top_mentions")]:
            for row in analytics.get(key, []):
                append_safe(ws_ent, [etype, row["value"], row["count"]])
        for idx, w in enumerate([14, 42, 14], 1):
            ws_ent.column_dimensions[get_column_letter(idx)].width = w

        # Sheet 4: Summary
        ws_sum = wb.create_sheet("Summary")
        style_sheet(ws_sum, ["Metric", "Value"])
        append_safe(ws_sum, ["Exported At (UTC)", datetime.now(timezone.utc).isoformat()])
        append_safe(ws_sum, ["Scope", chat["title"] if chat else "All Scraped Chats"])
        append_safe(ws_sum, ["Messages Exported", len(messages)])
        append_safe(ws_sum, ["Members Exported", len(members)])
        append_safe(ws_sum, ["Total Views", sum(int(m.get("views") or 0) for m in messages)])
        append_safe(ws_sum, ["Total Forwards", sum(int(m.get("forwards") or 0) for m in messages)])
        ws_sum.column_dimensions["A"].width = 24
        ws_sum.column_dimensions["B"].width = 42

        wb.save(str(path))

    @staticmethod
    def _write_markdown(path: Path, chat: dict[str, Any] | None, messages: list[dict[str, Any]]) -> None:
        title = chat["title"] if chat else "Telegram Archive (All Chats)"
        lines = [
            f"# {title}",
            "",
            f"- Exported: `{datetime.now(timezone.utc).isoformat()}`",
            f"- Messages: `{len(messages)}`",
            "",
            "---",
            "",
        ]
        for m in messages:
            sender = m.get("sender_name") or m.get("sender_username") or m.get("chat_title") or "Channel"
            date_s = (m.get("date") or "")[:19].replace("T", " ")
            meta = f"views: {m.get('views') or 0} · fwds: {m.get('forwards') or 0}"
            if m.get("media_type"):
                meta += f" · media: {m['media_type']}"
            if m.get("is_deleted"):
                meta += " · DELETED"
            raw_permalink = str(m.get("permalink") or "").strip()
            safe_permalink = raw_permalink if raw_permalink.startswith(("http://", "https://")) else ""
            lines.append(f"### #{m['msg_id']} · {sender} · `{date_s}`")
            lines.append(f"_{meta}_" + (f" · [Open]({safe_permalink})" if safe_permalink else ""))
            lines.append("")
            if m.get("text"):
                lines.append(m["text"])
                lines.append("")
            if (m.get("ocr_text") or "").strip():
                lines.append(f"> OCR: {m['ocr_text'].strip()}")
                lines.append("")
            if (m.get("transcript_text") or "").strip():
                lines.append(f"> Transcript: {m['transcript_text'].strip()}")
                lines.append("")
            if (m.get("translated_text") or "").strip():
                lines.append(f"> Translation ({m.get('translated_lang') or ''}): {m['translated_text'].strip()}")
                lines.append("")
            if m.get("ai_category"):
                lines.append(f"> AI: `{m['ai_category']}` ({m.get('ai_sentiment') or 'neutral'}) — {m.get('ai_summary') or ''}")
                lines.append("")
            lines.append("---")
            lines.append("")
        path.write_text("\n".join(lines), encoding="utf-8")

    @staticmethod
    def _write_html(path: Path, chat: dict[str, Any] | None, messages: list[dict[str, Any]]) -> None:
        title = html.escape(chat["title"] if chat else "TeleHarvest Archive")
        cards_html = []
        for m in messages:
            raw_sender = str(m.get("sender_name") or m.get("sender_username") or m.get("chat_title") or "Channel")
            raw_text = str(m.get("text") or "")
            sender = html.escape(raw_sender)
            date_s = html.escape((m.get("date") or "")[:19].replace("T", " "))
            text_html = html.escape(raw_text).replace("\n", "<br>")
            badges = []
            if m.get("media_type"):
                badges.append(f'<span class="badge media">{html.escape(str(m["media_type"]))}</span>')
            if m.get("is_deleted"):
                badges.append('<span class="badge del">DELETED</span>')
            if m.get("ai_category"):
                badges.append(f'<span class="badge ai">{html.escape(str(m["ai_category"]))}</span>')
            reactions_html = ""
            try:
                reacts = json.loads(m.get("reactions_json") or "[]")
                if reacts:
                    reactions_html = '<div class="reactions">' + "".join(
                        f'<span class="pill">{html.escape(str(r.get("emoji", "")))} {int(r.get("count", 0))}</span>'
                        for r in reacts
                    ) + "</div>"
            except Exception:
                pass
            raw_permalink = str(m.get("permalink") or "").strip()
            safe_permalink = raw_permalink if raw_permalink.startswith(("http://", "https://")) else ""
            link_html = (
                f'<a href="{html.escape(safe_permalink, quote=True)}" target="_blank" rel="noopener noreferrer">t.me ↗</a>'
                if safe_permalink
                else ""
            )
            search_attr = html.escape(
                " ".join([raw_text, str(m.get("ocr_text") or ""), str(m.get("transcript_text") or ""), raw_sender]).lower(),
                quote=True,
            )
            extra_html = ""
            if (m.get("ocr_text") or "").strip():
                extra_html += f'<div class="extra"><strong>OCR:</strong> {html.escape(m["ocr_text"].strip())}</div>'
            if (m.get("transcript_text") or "").strip():
                extra_html += f'<div class="extra"><strong>Transcript:</strong> {html.escape(m["transcript_text"].strip())}</div>'
            if (m.get("translated_text") or "").strip():
                extra_html += f'<div class="extra"><strong>Translation:</strong> {html.escape(m["translated_text"].strip())}</div>'
            cards_html.append(
                f"""
                <article class="msg" data-search="{search_attr}">
                  <div class="meta">
                    <strong>{sender}</strong>
                    <span class="id">#{m['msg_id']}</span>
                    <span class="date">{date_s}</span>
                    {''.join(badges)}
                    <span class="stats">👁 {int(m.get('views') or 0)} · ↗ {int(m.get('forwards') or 0)} {link_html}</span>
                  </div>
                  <div class="body">{text_html or '<em>(no text)</em>'}</div>
                  {extra_html}
                  {reactions_html}
                </article>
                """
            )

        doc = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} — TeleHarvest HTML Archive</title>
<style>
  :root {{ --bg:#0b1120; --card:#111827; --border:#1f2937; --text:#e5e7eb; --muted:#94a3b8; --accent:#38bdf8; }}
  * {{ box-sizing: border-box; }}
  body {{ margin:0; font-family: system-ui, -apple-system, sans-serif; background:var(--bg); color:var(--text); }}
  header {{ position:sticky; top:0; background:rgba(11,17,32,.92); backdrop-filter:blur(10px); border-bottom:1px solid var(--border); padding:16px 24px; display:flex; gap:16px; align-items:center; justify-content:space-between; flex-wrap:wrap; }}
  h1 {{ margin:0; font-size:18px; }}
  input {{ background:#0f172a; border:1px solid #334155; color:var(--text); padding:9px 14px; border-radius:8px; width:320px; max-width:100%; }}
  main {{ max-width:920px; margin:20px auto; padding:0 16px 60px; display:flex; flex-direction:column; gap:12px; }}
  .msg {{ background:var(--card); border:1px solid var(--border); border-radius:12px; padding:14px 16px; }}
  .meta {{ display:flex; gap:10px; align-items:center; flex-wrap:wrap; font-size:13px; color:var(--muted); margin-bottom:8px; }}
  .meta strong {{ color:#f8fafc; }}
  .stats {{ margin-left:auto; }}
  .stats a {{ color:var(--accent); text-decoration:none; margin-left:8px; }}
  .body {{ line-height:1.55; white-space:normal; word-break:break-word; font-size:14.5px; }}
  .badge {{ font-size:11px; padding:2px 7px; border-radius:999px; font-weight:600; }}
  .badge.media {{ background:#1e3a5f; color:#7dd3fc; }}
  .badge.del {{ background:#450a0a; color:#fca5a5; }}
  .badge.ai {{ background:#2e1065; color:#d8b4fe; }}
  .reactions {{ display:flex; gap:6px; flex-wrap:wrap; margin-top:10px; }}
  .pill {{ background:#1e293b; border:1px solid #334155; padding:2px 8px; border-radius:999px; font-size:12px; }}
</style>
</head>
<body>
<header>
  <div><h1>{title}</h1><div style="color:#94a3b8;font-size:12px;">{len(messages)} messages · Exported by TeleHarvest</div></div>
  <input id="q" type="search" placeholder="Filter messages locally..." oninput="filterMsgs(this.value)">
</header>
<main id="list">{''.join(cards_html)}</main>
<script>
function filterMsgs(v) {{
  const needle = v.trim().toLowerCase();
  for (const el of document.querySelectorAll('.msg')) {{
    el.style.display = (!needle || el.dataset.search.includes(needle)) ? '' : 'none';
  }}
}}
</script>
</body>
</html>"""
        path.write_text(doc, encoding="utf-8")
