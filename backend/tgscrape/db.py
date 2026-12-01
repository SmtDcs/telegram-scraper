"""Async SQLite + FTS5 database layer for TeleHarvest."""

from __future__ import annotations

import asyncio
import contextvars
import heapq
import json
import math
import re
import sqlite3
import struct
from collections import Counter
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import aiosqlite

from .security import harden_data_dir


def utcnow_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


SCHEMA_SQL = """
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 10000;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    api_id INTEGER NOT NULL,
    api_hash TEXT NOT NULL,
    phone TEXT DEFAULT '',
    username TEXT DEFAULT '',
    user_id INTEGER,
    first_name TEXT DEFAULT '',
    proxy_url TEXT DEFAULT '',
    session_path TEXT NOT NULL,
    client_profile_json TEXT DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'disconnected',
    flood_wait_until TEXT,
    last_error TEXT DEFAULT '',
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chats (
    id INTEGER PRIMARY KEY,
    access_hash INTEGER,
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
    avatar_path TEXT DEFAULT '',
    account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    monitor_live INTEGER NOT NULL DEFAULT 0,
    last_scraped_msg_id INTEGER DEFAULT 0,
    min_scraped_msg_id INTEGER DEFAULT 0,
    last_scraped_at TEXT,
    extra_json TEXT DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chats_username ON chats(username);
CREATE INDEX IF NOT EXISTS idx_chats_monitor_live ON chats(monitor_live);

CREATE TABLE IF NOT EXISTS forum_topics (
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    topic_id INTEGER NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    icon_emoji TEXT DEFAULT '',
    top_message INTEGER DEFAULT 0,
    is_closed INTEGER NOT NULL DEFAULT 0,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, topic_id)
);

CREATE TABLE IF NOT EXISTS users (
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
    avatar_path TEXT DEFAULT '',
    first_seen_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);

CREATE TABLE IF NOT EXISTS chat_members (
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member',
    admin_title TEXT DEFAULT '',
    joined_at TEXT DEFAULT '',
    scraped_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_members_user ON chat_members(user_id);

CREATE TABLE IF NOT EXISTS media_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sha256 TEXT DEFAULT '',
    chat_id INTEGER NOT NULL,
    msg_id INTEGER NOT NULL,
    media_type TEXT NOT NULL DEFAULT 'document',
    file_name TEXT DEFAULT '',
    mime_type TEXT DEFAULT '',
    file_size INTEGER DEFAULT 0,
    width INTEGER,
    height INTEGER,
    duration REAL,
    local_path TEXT DEFAULT '',
    remote_url TEXT DEFAULT '',
    downloaded INTEGER NOT NULL DEFAULT 0,
    downloaded_at TEXT,
    UNIQUE(chat_id, msg_id, media_type, file_name)
);

CREATE INDEX IF NOT EXISTS idx_media_sha256 ON media_files(sha256);
CREATE INDEX IF NOT EXISTS idx_media_chat ON media_files(chat_id, media_type);

CREATE TABLE IF NOT EXISTS messages (
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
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
    media_id INTEGER REFERENCES media_files(id) ON DELETE SET NULL,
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
    scraped_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, msg_id)
);

CREATE INDEX IF NOT EXISTS idx_messages_date ON messages(date DESC);
CREATE INDEX IF NOT EXISTS idx_messages_chat_date ON messages(chat_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages(sender_id);
CREATE INDEX IF NOT EXISTS idx_messages_media_type ON messages(media_type);
CREATE INDEX IF NOT EXISTS idx_messages_views ON messages(views DESC);
CREATE INDEX IF NOT EXISTS idx_messages_topic ON messages(chat_id, topic_id);
CREATE INDEX IF NOT EXISTS idx_messages_reply ON messages(chat_id, reply_to_msg_id);
CREATE INDEX IF NOT EXISTS idx_messages_deleted ON messages(is_deleted);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    text,
    sender_name,
    sender_username,
    chat_id UNINDEXED,
    msg_id UNINDEXED,
    tokenize = 'unicode61'
);

CREATE TRIGGER IF NOT EXISTS trg_messages_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, text, sender_name, sender_username, chat_id, msg_id)
    VALUES (
        new.rowid,
        TRIM(COALESCE(new.text, '') || ' ' || COALESCE(new.ocr_text, '') || ' ' || COALESCE(new.transcript_text, '')),
        COALESCE(new.sender_name, ''),
        COALESCE(new.sender_username, ''),
        new.chat_id,
        new.msg_id
    );
END;

CREATE TRIGGER IF NOT EXISTS trg_messages_ad AFTER DELETE ON messages BEGIN
    DELETE FROM messages_fts WHERE rowid = old.rowid;
END;

CREATE TRIGGER IF NOT EXISTS trg_messages_au AFTER UPDATE OF text, ocr_text, transcript_text, sender_name, sender_username ON messages BEGIN
    DELETE FROM messages_fts WHERE rowid = old.rowid;
    INSERT INTO messages_fts(rowid, text, sender_name, sender_username, chat_id, msg_id)
    VALUES (
        new.rowid,
        TRIM(COALESCE(new.text, '') || ' ' || COALESCE(new.ocr_text, '') || ' ' || COALESCE(new.transcript_text, '')),
        COALESCE(new.sender_name, ''),
        COALESCE(new.sender_username, ''),
        new.chat_id,
        new.msg_id
    );
END;

CREATE TABLE IF NOT EXISTS channel_edges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_chat_id INTEGER,
    source_name TEXT DEFAULT '',
    target_username TEXT NOT NULL DEFAULT '',
    target_title TEXT DEFAULT '',
    target_chat_id INTEGER,
    edge_type TEXT NOT NULL DEFAULT 'recommendation',
    weight INTEGER NOT NULL DEFAULT 1,
    discovered_at TEXT NOT NULL,
    UNIQUE(source_chat_id, target_username, edge_type)
);

CREATE INDEX IF NOT EXISTS idx_channel_edges_source ON channel_edges(source_chat_id);
CREATE INDEX IF NOT EXISTS idx_channel_edges_type ON channel_edges(edge_type);

CREATE TABLE IF NOT EXISTS stories (
    chat_id INTEGER NOT NULL,
    story_id INTEGER NOT NULL,
    date TEXT DEFAULT '',
    expire_date TEXT DEFAULT '',
    caption TEXT DEFAULT '',
    media_type TEXT DEFAULT '',
    local_path TEXT DEFAULT '',
    views INTEGER DEFAULT 0,
    forwards INTEGER DEFAULT 0,
    reactions_json TEXT DEFAULT '[]',
    is_pinned INTEGER NOT NULL DEFAULT 0,
    scraped_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, story_id)
);

CREATE INDEX IF NOT EXISTS idx_stories_date ON stories(date DESC);

CREATE TABLE IF NOT EXISTS message_embeddings (
    chat_id INTEGER NOT NULL,
    msg_id INTEGER NOT NULL,
    model TEXT NOT NULL,
    dims INTEGER NOT NULL,
    vector_blob BLOB NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, msg_id)
);

CREATE TABLE IF NOT EXISTS message_edits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL,
    msg_id INTEGER NOT NULL,
    old_text TEXT DEFAULT '',
    new_text TEXT DEFAULT '',
    edited_at TEXT,
    captured_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_message_edits_target ON message_edits(chat_id, msg_id);

CREATE TABLE IF NOT EXISTS extracted_entities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL,
    msg_id INTEGER NOT NULL,
    entity_type TEXT NOT NULL,
    value TEXT NOT NULL,
    date TEXT NOT NULL,
    UNIQUE(chat_id, msg_id, entity_type, value)
);

CREATE INDEX IF NOT EXISTS idx_entities_type_val ON extracted_entities(entity_type, value);
CREATE INDEX IF NOT EXISTS idx_entities_chat ON extracted_entities(chat_id, entity_type);

CREATE TABLE IF NOT EXISTS alert_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    chat_ids_json TEXT DEFAULT '[]',
    keywords_json TEXT DEFAULT '[]',
    regex_pattern TEXT DEFAULT '',
    sender_filter TEXT DEFAULT '',
    media_only INTEGER NOT NULL DEFAULT 0,
    min_views INTEGER DEFAULT 0,
    webhook_url TEXT DEFAULT '',
    webhook_format TEXT NOT NULL DEFAULT 'generic',
    forward_to_chat TEXT DEFAULT '',
    notify_ui INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_id INTEGER REFERENCES alert_rules(id) ON DELETE SET NULL,
    rule_name TEXT NOT NULL,
    chat_id INTEGER NOT NULL,
    chat_title TEXT DEFAULT '',
    msg_id INTEGER NOT NULL,
    matched_term TEXT DEFAULT '',
    excerpt TEXT DEFAULT '',
    permalink TEXT DEFAULT '',
    webhook_status TEXT DEFAULT '',
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_alerts_created ON alerts(created_at DESC);

CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    account_id INTEGER,
    chat_id INTEGER,
    chat_title TEXT DEFAULT '',
    params_json TEXT DEFAULT '{}',
    progress_current INTEGER NOT NULL DEFAULT 0,
    progress_total INTEGER NOT NULL DEFAULT 0,
    items_saved INTEGER NOT NULL DEFAULT 0,
    media_downloaded INTEGER NOT NULL DEFAULT 0,
    errors_count INTEGER NOT NULL DEFAULT 0,
    message TEXT DEFAULT '',
    result_json TEXT DEFAULT '{}',
    started_at TEXT,
    finished_at TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, created_at DESC);

CREATE TABLE IF NOT EXISTS schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    job_type TEXT NOT NULL DEFAULT 'scrape_messages',
    chat_id INTEGER,
    cron_expr TEXT NOT NULL DEFAULT '0 */6 * * *',
    params_json TEXT DEFAULT '{}',
    last_run_at TEXT,
    next_run_at TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    report_type TEXT NOT NULL,
    chat_id INTEGER,
    title TEXT NOT NULL,
    prompt TEXT DEFAULT '',
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    content TEXT NOT NULL,
    metadata_json TEXT DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_reports_created ON ai_reports(created_at DESC);

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"""


def _row_to_dict(row: aiosqlite.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return dict(row)


def _fts_sanitize(query: str) -> str:
    """Safely format user search text for FTS5 MATCH while keeping phrase/boolean power."""
    q = query.strip()
    if not q:
        return ""
    if any(op in q for op in ('"', " AND ", " OR ", " NOT ", "*")):
        # Unbalanced quotes make FTS5 raise a syntax error: drop them entirely.
        if q.count('"') % 2:
            q = q.replace('"', " ")
        # A `*` is only valid as a prefix marker right after a term/phrase; a leading or
        # standalone `*` ("unknown special query") must go, and `**` collapses to `*`.
        q = re.sub(r'(?<![\w"])\*+', " ", q)
        q = re.sub(r"\*{2,}", "*", q).strip()
        if q and re.search(r"\w", q):
            return q
        q = re.sub(r'["*]', " ", query).strip()
        if not q:
            return ""
    tokens = [t.replace('"', '""') for t in q.split() if t.strip()]
    return " ".join(f'"{t}"*' if len(t) >= 3 else f'"{t}"' for t in tokens)


def _like_escape(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _fallback_terms(query: str) -> list[str]:
    """Plain search terms for the LIKE fallback: FTS operators, quotes and wildcards removed."""
    cleaned = re.sub(r'["*()]', " ", query)
    return [t for t in cleaned.split() if t not in ("AND", "OR", "NOT")]


_KNOWN_MEDIA_EXT = " OR ".join(
    f"lower(file_name) LIKE '%.{ext}'" for ext in ("jpg", "jpeg", "png", "webp", "mp4", "ogg")
)


class Database:
    def __init__(self, db_path: Path):
        self.db_path = db_path
        self._conn: aiosqlite.Connection | None = None
        self._write_lock = asyncio.Lock()
        self._in_write_tx: contextvars.ContextVar[bool] = contextvars.ContextVar(
            f"tgscrape_in_write_tx_{id(self)}", default=False
        )

    async def connect(self) -> None:
        harden_data_dir(self.db_path.parent, self.db_path)
        self._conn = await aiosqlite.connect(self.db_path)
        self._conn.row_factory = aiosqlite.Row
        await self._conn.executescript(SCHEMA_SQL)
        await self._migrate()
        await self._backfill_media_mime()
        await self._conn.commit()
        harden_data_dir(self.db_path.parent, self.db_path)

    async def _migrate(self) -> None:
        async with self.conn.execute("PRAGMA table_info(accounts)") as cur:
            acc_cols = {row["name"] for row in await cur.fetchall()}
        if "client_profile_json" not in acc_cols:
            await self.conn.execute(
                "ALTER TABLE accounts ADD COLUMN client_profile_json TEXT DEFAULT '{}'"
            )

        async with self.conn.execute("PRAGMA table_info(messages)") as cur:
            msg_cols = {row["name"] for row in await cur.fetchall()}
        for col_name, col_def in (
            ("ocr_text", "TEXT DEFAULT ''"),
            ("transcript_text", "TEXT DEFAULT ''"),
            ("translated_text", "TEXT DEFAULT ''"),
            ("translated_lang", "TEXT DEFAULT ''"),
            ("detected_lang", "TEXT DEFAULT ''"),
        ):
            if col_name not in msg_cols:
                await self.conn.execute(f"ALTER TABLE messages ADD COLUMN {col_name} {col_def}")

        # Refresh FTS triggers so existing DBs index ocr_text & transcript_text seamlessly.
        # Skip when already current: several connections (dashboard + parallel MCP calls) open at
        # once, and an unguarded DROP/CREATE pair races into "trigger already exists".
        async with self.conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name IN ('trg_messages_ai', 'trg_messages_au')"
        ) as cur:
            trigger_sql = [str(r["sql"] or "") for r in await cur.fetchall()]
        if len(trigger_sql) == 2 and all("transcript_text" in t for t in trigger_sql):
            return
        await self.conn.executescript(
            """
            BEGIN IMMEDIATE;
            DROP TRIGGER IF EXISTS trg_messages_ai;
            DROP TRIGGER IF EXISTS trg_messages_au;
            CREATE TRIGGER trg_messages_ai AFTER INSERT ON messages BEGIN
                INSERT INTO messages_fts(rowid, text, sender_name, sender_username, chat_id, msg_id)
                VALUES (
                    new.rowid,
                    TRIM(COALESCE(new.text, '') || ' ' || COALESCE(new.ocr_text, '') || ' ' || COALESCE(new.transcript_text, '')),
                    COALESCE(new.sender_name, ''),
                    COALESCE(new.sender_username, ''),
                    new.chat_id,
                    new.msg_id
                );
            END;
            CREATE TRIGGER trg_messages_au AFTER UPDATE OF text, ocr_text, transcript_text, sender_name, sender_username ON messages BEGIN
                DELETE FROM messages_fts WHERE rowid = old.rowid;
                INSERT INTO messages_fts(rowid, text, sender_name, sender_username, chat_id, msg_id)
                VALUES (
                    new.rowid,
                    TRIM(COALESCE(new.text, '') || ' ' || COALESCE(new.ocr_text, '') || ' ' || COALESCE(new.transcript_text, '')),
                    COALESCE(new.sender_name, ''),
                    COALESCE(new.sender_username, ''),
                    new.chat_id,
                    new.msg_id
                );
            END;
            COMMIT;
            """
        )


    async def _backfill_media_mime(self) -> None:
        """Rows saved by the t.me/s scraper before it recorded MIME types (check first: no write lock when clean)."""
        async with self.conn.execute(
            f"SELECT 1 FROM media_files WHERE mime_type = '' AND ({_KNOWN_MEDIA_EXT}) LIMIT 1"
        ) as cur:
            needs_mime = await cur.fetchone() is not None
        if needs_mime:
            await self.conn.execute(
                f"""
                UPDATE media_files SET mime_type = CASE
                    WHEN lower(file_name) LIKE '%.jpg' OR lower(file_name) LIKE '%.jpeg' THEN 'image/jpeg'
                    WHEN lower(file_name) LIKE '%.png' THEN 'image/png'
                    WHEN lower(file_name) LIKE '%.webp' THEN 'image/webp'
                    WHEN lower(file_name) LIKE '%.mp4' THEN 'video/mp4'
                    WHEN lower(file_name) LIKE '%.ogg' THEN 'audio/ogg'
                    ELSE mime_type END
                WHERE mime_type = '' AND ({_KNOWN_MEDIA_EXT})
                """
            )
            await self.conn.commit()

    async def close(self) -> None:
        if self._conn is not None:
            await self._conn.close()
            self._conn = None

    @property
    def conn(self) -> aiosqlite.Connection:
        if self._conn is None:
            raise RuntimeError("Database is not connected. Call connect() first.")
        return self._conn

    @asynccontextmanager
    async def write_tx(self):
        """Serialize multi-statement SQLite write batches with automatic commit/rollback."""
        if self._in_write_tx.get():
            yield
            return
        async with self._write_lock:
            token = self._in_write_tx.set(True)
            try:
                yield
                await self.conn.commit()
            except BaseException:
                try:
                    await self.conn.rollback()
                except Exception:
                    pass
                raise
            finally:
                self._in_write_tx.reset(token)

    @asynccontextmanager
    async def _write_guard(self, commit: bool = True):
        """Acquire write lock safely without deadlocking when nested inside `write_tx()`."""
        if self._in_write_tx.get():
            yield
            return
        async with self._write_lock:
            try:
                yield
                if commit:
                    await self.conn.commit()
            except BaseException:
                if commit:
                    try:
                        await self.conn.rollback()
                    except Exception:
                        pass
                raise

    async def commit(self) -> None:
        """Commit pending changes safely under the write lock (no-op inside `write_tx`)."""
        if self._in_write_tx.get():
            return
        async with self._write_lock:
            await self.conn.commit()

    async def batch_commit(self) -> None:
        """Alias for `commit()` for batch writers."""
        await self.commit()

    # ------------------------------------------------------------------
    # App Settings
    # ------------------------------------------------------------------
    async def get_all_settings(self) -> dict[str, str]:
        async with self.conn.execute("SELECT key, value FROM app_settings") as cur:
            rows = await cur.fetchall()
            return {r["key"]: r["value"] for r in rows}

    async def set_settings(self, updates: dict[str, Any]) -> None:
        now = utcnow_iso()
        async with self._write_guard():
            for k, v in updates.items():
                await self.conn.execute(
                    """
                    INSERT INTO app_settings(key, value, updated_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                    """,
                    (k, "" if v is None else str(v), now),
                )

    async def delete_setting(self, key: str) -> None:
        async with self._write_guard():
            await self.conn.execute("DELETE FROM app_settings WHERE key = ?", (key,))

    # ------------------------------------------------------------------
    # Accounts
    # ------------------------------------------------------------------
    async def list_accounts(self) -> list[dict[str, Any]]:
        async with self.conn.execute("SELECT * FROM accounts ORDER BY is_default DESC, id ASC") as cur:
            return [dict(r) for r in await cur.fetchall()]

    async def get_account(self, account_id: int) -> dict[str, Any] | None:
        async with self.conn.execute("SELECT * FROM accounts WHERE id = ?", (account_id,)) as cur:
            return _row_to_dict(await cur.fetchone())

    async def get_default_account(self) -> dict[str, Any] | None:
        async with self.conn.execute(
            "SELECT * FROM accounts ORDER BY is_default DESC, CASE WHEN status='connected' THEN 0 ELSE 1 END, id ASC LIMIT 1"
        ) as cur:
            return _row_to_dict(await cur.fetchone())

    async def create_account(
        self,
        name: str,
        api_id: int,
        api_hash: str,
        session_path: str,
        phone: str = "",
        proxy_url: str = "",
        is_default: bool = False,
        client_profile_json: str = "{}",
    ) -> dict[str, Any]:
        now = utcnow_iso()
        async with self._write_guard():
            if is_default:
                await self.conn.execute("UPDATE accounts SET is_default = 0")
            async with self.conn.execute(
                """
                INSERT INTO accounts (
                    name, api_id, api_hash, phone, proxy_url, session_path,
                    client_profile_json, status, is_default, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, 'auth_required', ?, ?, ?)
                """,
                (
                    name,
                    api_id,
                    api_hash,
                    phone,
                    proxy_url,
                    session_path,
                    client_profile_json or "{}",
                    1 if is_default else 0,
                    now,
                    now,
                ),
            ) as cur:
                acc_id = int(cur.lastrowid)
        acc = await self.get_account(acc_id)
        assert acc is not None
        return acc

    async def update_account(self, account_id: int, **fields: Any) -> dict[str, Any] | None:
        if not fields:
            return await self.get_account(account_id)
        async with self._write_guard():
            if fields.get("is_default"):
                await self.conn.execute("UPDATE accounts SET is_default = 0")
            fields["updated_at"] = utcnow_iso()
            cols = ", ".join(f"{k} = ?" for k in fields)
            vals = list(fields.values()) + [account_id]
            await self.conn.execute(f"UPDATE accounts SET {cols} WHERE id = ?", vals)
        return await self.get_account(account_id)

    async def delete_account(self, account_id: int) -> None:
        async with self._write_guard():
            await self.conn.execute("DELETE FROM accounts WHERE id = ?", (account_id,))

    # ------------------------------------------------------------------
    # Chats & Forum Topics
    # ------------------------------------------------------------------
    async def upsert_chat(self, data: dict[str, Any]) -> dict[str, Any]:
        now = utcnow_iso()
        chat_id = int(data["id"])

        non_empty_str_cols = ("username", "title", "description", "invite_link", "avatar_path")
        direct_cols = (
            "access_hash",
            "participants_count",
            "online_count",
            "linked_chat_id",
            "is_forum",
            "is_verified",
            "is_scam",
            "is_fake",
            "is_restricted",
            "slowmode_seconds",
            "pinned_msg_id",
            "account_id",
            "monitor_live",
            "last_scraped_msg_id",
            "min_scraped_msg_id",
            "last_scraped_at",
        )

        update_clauses: list[str] = []
        for col in non_empty_str_cols:
            if col in data and data[col] is not None:
                if col == "title" and not data[col]:
                    continue
                update_clauses.append(
                    f"{col} = CASE WHEN excluded.{col} != '' THEN excluded.{col} ELSE chats.{col} END"
                )
        if "chat_type" in data and data["chat_type"] is not None:
            update_clauses.append(
                "chat_type = CASE "
                "WHEN chats.chat_type NOT IN ('', 'public_web') AND excluded.chat_type = 'public_web' THEN chats.chat_type "
                "WHEN excluded.chat_type != '' THEN excluded.chat_type "
                "ELSE chats.chat_type END"
            )
        if "extra_json" in data and data["extra_json"] is not None:
            update_clauses.append(
                "extra_json = CASE WHEN excluded.extra_json NOT IN ('', '{}') THEN excluded.extra_json ELSE chats.extra_json END"
            )
        for col in direct_cols:
            if col in data and data[col] is not None:
                update_clauses.append(f"{col} = excluded.{col}")
        update_clauses.append("updated_at = excluded.updated_at")

        extra_val = data.get("extra_json")
        if extra_val is None or str(extra_val).strip() == "":
            extra_val = "{}"

        sql = f"""
            INSERT INTO chats (
                id, access_hash, username, title, chat_type, description,
                participants_count, online_count, linked_chat_id, is_forum,
                is_verified, is_scam, is_fake, is_restricted, slowmode_seconds,
                pinned_msg_id, invite_link, avatar_path, account_id, monitor_live,
                last_scraped_msg_id, min_scraped_msg_id, last_scraped_at,
                extra_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                {", ".join(update_clauses)}
        """
        params = (
            chat_id,
            data.get("access_hash"),
            data.get("username") or "",
            data.get("title") or data.get("username") or str(chat_id),
            data.get("chat_type") or "channel",
            data.get("description") or "",
            data.get("participants_count"),
            data.get("online_count"),
            data.get("linked_chat_id"),
            int(bool(data.get("is_forum", 0))),
            int(bool(data.get("is_verified", 0))),
            int(bool(data.get("is_scam", 0))),
            int(bool(data.get("is_fake", 0))),
            int(bool(data.get("is_restricted", 0))),
            data.get("slowmode_seconds") or 0,
            data.get("pinned_msg_id"),
            data.get("invite_link") or "",
            data.get("avatar_path") or "",
            data.get("account_id"),
            int(bool(data.get("monitor_live", 0))),
            data.get("last_scraped_msg_id") or 0,
            data.get("min_scraped_msg_id") or 0,
            data.get("last_scraped_at"),
            str(extra_val),
            now,
            now,
        )
        async with self._write_guard():
            await self.conn.execute(sql, params)
        chat = await self.get_chat(chat_id)
        assert chat is not None
        return chat

    async def merge_public_chat_into_mtproto(self, public_chat_id: int, mtproto_chat_id: int) -> None:
        """Migrate messages, media, entities, edits, schedules, and alerts from a synthetic public_web chat into the real MTProto chat."""
        if public_chat_id == mtproto_chat_id:
            return
        async with self.write_tx():
            # Ensure target chat exists
            async with self.conn.execute("SELECT id FROM chats WHERE id = ?", (mtproto_chat_id,)) as cur:
                if await cur.fetchone() is None:
                    raise ValueError(f"Target MTProto chat {mtproto_chat_id} does not exist.")

            # Preserve scraped range bounds onto target chat before removing old stub
            async with self.conn.execute(
                "SELECT last_scraped_msg_id, min_scraped_msg_id, monitor_live FROM chats WHERE id = ?",
                (public_chat_id,),
            ) as cur:
                old_chat = await cur.fetchone()
            if old_chat is None:
                return

            # 1. Media files (migrate non-conflicting first so messages.media_id stays intact)
            await self.conn.execute(
                "UPDATE OR IGNORE media_files SET chat_id = ? WHERE chat_id = ?",
                (mtproto_chat_id, public_chat_id),
            )

            # 2. Messages (INSERT OR IGNORE so FTS5 triggers index with the new chat_id cleanly)
            await self.conn.execute(
                """
                INSERT OR IGNORE INTO messages (
                    chat_id, msg_id, date, edit_date, sender_id, sender_username, sender_name,
                    post_author, text, raw_text, entities_json, views, forwards, replies_count,
                    reply_to_msg_id, reply_to_top_id, topic_id, grouped_id, reactions_json,
                    poll_json, geo_json, contact_json, via_bot, fwd_from_id, fwd_from_name,
                    fwd_from_post_id, fwd_date, has_media, media_type, media_id, is_pinned,
                    is_service, service_action, is_deleted, deleted_at, ai_category, ai_sentiment,
                    ai_summary, ai_tags_json, ai_importance,
                    ocr_text, transcript_text, translated_text, translated_lang, detected_lang,
                    permalink, scraped_at, updated_at
                )
                SELECT
                    ?, msg_id, date, edit_date, sender_id, sender_username, sender_name,
                    post_author, text, raw_text, entities_json, views, forwards, replies_count,
                    reply_to_msg_id, reply_to_top_id, topic_id, grouped_id, reactions_json,
                    poll_json, geo_json, contact_json, via_bot, fwd_from_id, fwd_from_name,
                    fwd_from_post_id, fwd_date, has_media, media_type, media_id, is_pinned,
                    is_service, service_action, is_deleted, deleted_at, ai_category, ai_sentiment,
                    ai_summary, ai_tags_json, ai_importance,
                    ocr_text, transcript_text, translated_text, translated_lang, detected_lang,
                    permalink, scraped_at, updated_at
                FROM messages
                WHERE chat_id = ?
                """,
                (mtproto_chat_id, public_chat_id),
            )

            # 3. Extracted entities
            await self.conn.execute(
                "UPDATE OR IGNORE extracted_entities SET chat_id = ? WHERE chat_id = ?",
                (mtproto_chat_id, public_chat_id),
            )
            await self.conn.execute(
                "DELETE FROM extracted_entities WHERE chat_id = ?",
                (public_chat_id,),
            )

            # 4. Edits, schedules, alerts, jobs, AI reports, members, topics
            await self.conn.execute(
                "UPDATE message_edits SET chat_id = ? WHERE chat_id = ?",
                (mtproto_chat_id, public_chat_id),
            )
            await self.conn.execute(
                "UPDATE schedules SET chat_id = ? WHERE chat_id = ?",
                (mtproto_chat_id, public_chat_id),
            )
            await self.conn.execute(
                "UPDATE alerts SET chat_id = ? WHERE chat_id = ?",
                (mtproto_chat_id, public_chat_id),
            )
            await self.conn.execute(
                "UPDATE jobs SET chat_id = ? WHERE chat_id = ?",
                (mtproto_chat_id, public_chat_id),
            )
            await self.conn.execute(
                "UPDATE ai_reports SET chat_id = ? WHERE chat_id = ?",
                (mtproto_chat_id, public_chat_id),
            )
            await self.conn.execute(
                "UPDATE OR IGNORE chat_members SET chat_id = ? WHERE chat_id = ?",
                (mtproto_chat_id, public_chat_id),
            )
            await self.conn.execute(
                "UPDATE OR IGNORE forum_topics SET chat_id = ? WHERE chat_id = ?",
                (mtproto_chat_id, public_chat_id),
            )
            for table in ("message_embeddings", "stories"):
                await self.conn.execute(
                    f"UPDATE OR IGNORE {table} SET chat_id = ? WHERE chat_id = ?",
                    (mtproto_chat_id, public_chat_id),
                )
                await self.conn.execute(f"DELETE FROM {table} WHERE chat_id = ?", (public_chat_id,))
            await self.conn.execute(
                "UPDATE OR IGNORE channel_edges SET source_chat_id = ? WHERE source_chat_id = ?",
                (mtproto_chat_id, public_chat_id),
            )
            await self.conn.execute("DELETE FROM channel_edges WHERE source_chat_id = ?", (public_chat_id,))
            await self.conn.execute(
                "UPDATE channel_edges SET target_chat_id = ? WHERE target_chat_id = ?",
                (mtproto_chat_id, public_chat_id),
            )

            # 5. Merge scraped message bounds onto MTProto chat row
            old_last = int(old_chat["last_scraped_msg_id"] or 0)
            old_min = int(old_chat["min_scraped_msg_id"] or 0)
            old_live = int(old_chat["monitor_live"] or 0)
            await self.conn.execute(
                """
                UPDATE chats
                SET last_scraped_msg_id = MAX(COALESCE(last_scraped_msg_id, 0), ?),
                    min_scraped_msg_id = CASE
                        WHEN COALESCE(min_scraped_msg_id, 0) = 0 THEN ?
                        WHEN ? = 0 THEN min_scraped_msg_id
                        ELSE MIN(min_scraped_msg_id, ?)
                    END,
                    monitor_live = MAX(COALESCE(monitor_live, 0), ?),
                    updated_at = ?
                WHERE id = ?
                """,
                (old_last, old_min, old_min, old_min, old_live, utcnow_iso(), mtproto_chat_id),
            )

            # 6. Delete old synthetic public chat stub (cascades remaining duplicate messages/members/topics)
            await self.conn.execute("DELETE FROM chats WHERE id = ?", (public_chat_id,))
            await self.conn.execute("DELETE FROM media_files WHERE chat_id = ?", (public_chat_id,))

    async def get_chat(self, chat_id: int) -> dict[str, Any] | None:
        async with self.conn.execute(
            """
            SELECT c.*,
                   (SELECT COUNT(*) FROM messages m WHERE m.chat_id = c.id) AS message_count,
                   (SELECT COUNT(*) FROM chat_members cm WHERE cm.chat_id = c.id) AS scraped_members_count,
                   (SELECT COUNT(*) FROM media_files mf WHERE mf.chat_id = c.id AND mf.downloaded = 1) AS media_count
            FROM chats c WHERE c.id = ?
            """,
            (chat_id,),
        ) as cur:
            return _row_to_dict(await cur.fetchone())

    async def get_chat_by_username(self, username: str) -> dict[str, Any] | None:
        clean = username.lstrip("@").lower()
        async with self.conn.execute(
            "SELECT * FROM chats WHERE LOWER(username) = ? LIMIT 1", (clean,)
        ) as cur:
            return _row_to_dict(await cur.fetchone())

    async def list_chats(self) -> list[dict[str, Any]]:
        async with self.conn.execute(
            """
            SELECT c.*,
                   (SELECT COUNT(*) FROM messages m WHERE m.chat_id = c.id) AS message_count,
                   (SELECT COUNT(*) FROM chat_members cm WHERE cm.chat_id = c.id) AS scraped_members_count,
                   (SELECT COUNT(*) FROM media_files mf WHERE mf.chat_id = c.id AND mf.downloaded = 1) AS media_count
            FROM chats c
            ORDER BY c.monitor_live DESC, c.updated_at DESC
            """
        ) as cur:
            return [dict(r) for r in await cur.fetchall()]

    async def delete_chat(self, chat_id: int) -> None:
        async with self._write_guard():
            await self.conn.execute("DELETE FROM schedules WHERE chat_id = ?", (chat_id,))
            await self.conn.execute("DELETE FROM extracted_entities WHERE chat_id = ?", (chat_id,))
            await self.conn.execute("DELETE FROM message_edits WHERE chat_id = ?", (chat_id,))
            await self.conn.execute("DELETE FROM media_files WHERE chat_id = ?", (chat_id,))
            await self.conn.execute("DELETE FROM message_embeddings WHERE chat_id = ?", (chat_id,))
            await self.conn.execute("DELETE FROM stories WHERE chat_id = ?", (chat_id,))
            await self.conn.execute("DELETE FROM alerts WHERE chat_id = ?", (chat_id,))
            await self.conn.execute("DELETE FROM channel_edges WHERE source_chat_id = ?", (chat_id,))
            await self.conn.execute("DELETE FROM chats WHERE id = ?", (chat_id,))

    async def upsert_forum_topic(self, chat_id: int, topic_id: int, title: str, **extra: Any) -> None:
        async with self._write_guard():
            await self.conn.execute(
                """
                INSERT INTO forum_topics (chat_id, topic_id, title, icon_emoji, top_message, is_closed, is_pinned, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(chat_id, topic_id) DO UPDATE SET
                    title = excluded.title,
                    icon_emoji = excluded.icon_emoji,
                    top_message = excluded.top_message,
                    is_closed = excluded.is_closed,
                    is_pinned = excluded.is_pinned,
                    updated_at = excluded.updated_at
                """,
                (
                    chat_id,
                    topic_id,
                    title,
                    extra.get("icon_emoji") or "",
                    extra.get("top_message") or 0,
                    int(bool(extra.get("is_closed", 0))),
                    int(bool(extra.get("is_pinned", 0))),
                    utcnow_iso(),
                ),
            )

    async def list_forum_topics(self, chat_id: int) -> list[dict[str, Any]]:
        async with self.conn.execute(
            "SELECT * FROM forum_topics WHERE chat_id = ? ORDER BY is_pinned DESC, topic_id DESC",
            (chat_id,),
        ) as cur:
            return [dict(r) for r in await cur.fetchall()]

    # ------------------------------------------------------------------
    # Users & Chat Members
    # ------------------------------------------------------------------
    async def upsert_user(self, data: dict[str, Any], commit: bool = True) -> None:
        now = utcnow_iso()
        async with self._write_guard(commit=commit):
            await self.conn.execute(
                """
                INSERT INTO users (
                    id, username, usernames_json, first_name, last_name, phone, bio,
                    is_bot, is_verified, is_scam, is_fake, is_premium,
                    status_type, last_seen, avatar_path, first_seen_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    username = CASE WHEN excluded.username != '' THEN excluded.username ELSE users.username END,
                    usernames_json = CASE WHEN excluded.usernames_json != '[]' THEN excluded.usernames_json ELSE users.usernames_json END,
                    first_name = CASE WHEN excluded.first_name != '' THEN excluded.first_name ELSE users.first_name END,
                    last_name = CASE WHEN excluded.last_name != '' THEN excluded.last_name ELSE users.last_name END,
                    phone = CASE WHEN excluded.phone != '' THEN excluded.phone ELSE users.phone END,
                    bio = CASE WHEN excluded.bio != '' THEN excluded.bio ELSE users.bio END,
                    is_bot = excluded.is_bot,
                    is_verified = excluded.is_verified,
                    is_scam = excluded.is_scam,
                    is_fake = excluded.is_fake,
                    is_premium = excluded.is_premium,
                    status_type = CASE WHEN excluded.status_type != '' THEN excluded.status_type ELSE users.status_type END,
                    last_seen = CASE WHEN excluded.last_seen != '' THEN excluded.last_seen ELSE users.last_seen END,
                    avatar_path = CASE WHEN excluded.avatar_path != '' THEN excluded.avatar_path ELSE users.avatar_path END,
                    updated_at = excluded.updated_at
                """,
                (
                    int(data["id"]),
                    data.get("username") or "",
                    data.get("usernames_json") or "[]",
                    data.get("first_name") or "",
                    data.get("last_name") or "",
                    data.get("phone") or "",
                    data.get("bio") or "",
                    int(bool(data.get("is_bot", 0))),
                    int(bool(data.get("is_verified", 0))),
                    int(bool(data.get("is_scam", 0))),
                    int(bool(data.get("is_fake", 0))),
                    int(bool(data.get("is_premium", 0))),
                    data.get("status_type") or "",
                    data.get("last_seen") or "",
                    data.get("avatar_path") or "",
                    now,
                    now,
                ),
            )

    async def upsert_chat_member(
        self,
        chat_id: int,
        user_id: int,
        role: str = "member",
        admin_title: str = "",
        joined_at: str = "",
        commit: bool = True,
    ) -> None:
        async with self._write_guard(commit=commit):
            await self.conn.execute(
                """
                INSERT INTO chat_members (chat_id, user_id, role, admin_title, joined_at, scraped_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(chat_id, user_id) DO UPDATE SET
                    role = CASE WHEN excluded.role != 'sender' THEN excluded.role ELSE chat_members.role END,
                    admin_title = CASE WHEN excluded.admin_title != '' THEN excluded.admin_title ELSE chat_members.admin_title END,
                    joined_at = CASE WHEN excluded.joined_at != '' THEN excluded.joined_at ELSE chat_members.joined_at END,
                    scraped_at = excluded.scraped_at
                """,
                (chat_id, user_id, role, admin_title, joined_at, utcnow_iso()),
            )

    async def list_users(
        self,
        chat_id: int | None = None,
        q: str = "",
        role: str = "",
        only_bots: bool | None = None,
        only_premium: bool | None = None,
        multi_chat_only: bool = False,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[list[dict[str, Any]], int]:
        where = ["1=1"]
        params: list[Any] = []

        if chat_id is not None:
            where.append("EXISTS (SELECT 1 FROM chat_members cm2 WHERE cm2.user_id = u.id AND cm2.chat_id = ?)")
            params.append(chat_id)
        if role:
            where.append("EXISTS (SELECT 1 FROM chat_members cm3 WHERE cm3.user_id = u.id AND cm3.role = ?)")
            params.append(role)
        if q.strip():
            like = f"%{q.strip()}%"
            where.append(
                "(u.username LIKE ? OR u.first_name LIKE ? OR u.last_name LIKE ? OR u.phone LIKE ? OR u.bio LIKE ? OR CAST(u.id AS TEXT) LIKE ?)"
            )
            params.extend([like, like, like, like, like, like])
        if only_bots is not None:
            where.append("u.is_bot = ?")
            params.append(1 if only_bots else 0)
        if only_premium is not None:
            where.append("u.is_premium = ?")
            params.append(1 if only_premium else 0)
        if multi_chat_only:
            where.append("(SELECT COUNT(DISTINCT cm4.chat_id) FROM chat_members cm4 WHERE cm4.user_id = u.id) >= 2")

        where_sql = " AND ".join(where)
        async with self.conn.execute(f"SELECT COUNT(*) AS cnt FROM users u WHERE {where_sql}", params) as cur:
            total = int((await cur.fetchone())["cnt"])

        sql = f"""
            SELECT u.*,
                   (SELECT COUNT(DISTINCT cm.chat_id) FROM chat_members cm WHERE cm.user_id = u.id) AS chats_count,
                   (SELECT GROUP_CONCAT(c.title, ', ') FROM chat_members cm JOIN chats c ON c.id = cm.chat_id WHERE cm.user_id = u.id) AS chat_titles,
                   (SELECT GROUP_CONCAT(DISTINCT cm.role) FROM chat_members cm WHERE cm.user_id = u.id) AS roles,
                   (SELECT COUNT(*) FROM messages m WHERE m.sender_id = u.id) AS message_count
            FROM users u
            WHERE {where_sql}
            ORDER BY message_count DESC, chats_count DESC, u.updated_at DESC
            LIMIT ? OFFSET ?
        """
        async with self.conn.execute(sql, params + [limit, offset]) as cur:
            items = [dict(r) for r in await cur.fetchall()]
        return items, total

    # ------------------------------------------------------------------
    # Media Files
    # ------------------------------------------------------------------
    async def find_media_by_sha256(self, sha256: str) -> dict[str, Any] | None:
        if not sha256:
            return None
        async with self.conn.execute(
            "SELECT * FROM media_files WHERE sha256 = ? AND downloaded = 1 AND local_path != '' LIMIT 1",
            (sha256,),
        ) as cur:
            return _row_to_dict(await cur.fetchone())

    async def upsert_media(self, data: dict[str, Any], commit: bool = True) -> int:
        async with self._write_guard(commit=commit):
            await self.conn.execute(
                """
                INSERT INTO media_files (
                    sha256, chat_id, msg_id, media_type, file_name, mime_type,
                    file_size, width, height, duration, local_path, remote_url,
                    downloaded, downloaded_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(chat_id, msg_id, media_type, file_name) DO UPDATE SET
                    sha256 = CASE WHEN excluded.sha256 != '' THEN excluded.sha256 ELSE media_files.sha256 END,
                    mime_type = CASE WHEN excluded.mime_type != '' THEN excluded.mime_type ELSE media_files.mime_type END,
                    file_size = CASE WHEN excluded.file_size > 0 THEN excluded.file_size ELSE media_files.file_size END,
                    local_path = CASE WHEN excluded.local_path != '' THEN excluded.local_path ELSE media_files.local_path END,
                    remote_url = CASE WHEN excluded.remote_url != '' THEN excluded.remote_url ELSE media_files.remote_url END,
                    downloaded = MAX(media_files.downloaded, excluded.downloaded),
                    downloaded_at = COALESCE(excluded.downloaded_at, media_files.downloaded_at)
                """,
                (
                    data.get("sha256") or "",
                    int(data["chat_id"]),
                    int(data["msg_id"]),
                    data.get("media_type") or "document",
                    data.get("file_name") or "",
                    data.get("mime_type") or "",
                    int(data.get("file_size") or 0),
                    data.get("width"),
                    data.get("height"),
                    data.get("duration"),
                    data.get("local_path") or "",
                    data.get("remote_url") or "",
                    int(bool(data.get("downloaded", 0))),
                    data.get("downloaded_at"),
                ),
            )
            async with self.conn.execute(
                "SELECT id FROM media_files WHERE chat_id = ? AND msg_id = ? AND media_type = ? AND file_name = ?",
                (
                    int(data["chat_id"]),
                    int(data["msg_id"]),
                    data.get("media_type") or "document",
                    data.get("file_name") or "",
                ),
            ) as cur:
                row = await cur.fetchone()
                media_id = int(row["id"])
        return media_id

    async def get_media(self, media_id: int) -> dict[str, Any] | None:
        async with self.conn.execute("SELECT * FROM media_files WHERE id = ?", (media_id,)) as cur:
            return _row_to_dict(await cur.fetchone())

    async def list_media(
        self,
        chat_id: int | None = None,
        media_type: str = "",
        downloaded_only: bool = True,
        limit: int = 80,
        offset: int = 0,
    ) -> tuple[list[dict[str, Any]], int]:
        where = ["1=1"]
        params: list[Any] = []
        if chat_id is not None:
            where.append("mf.chat_id = ?")
            params.append(chat_id)
        if media_type:
            where.append("mf.media_type = ?")
            params.append(media_type)
        if downloaded_only:
            where.append("mf.downloaded = 1")

        where_sql = " AND ".join(where)
        async with self.conn.execute(f"SELECT COUNT(*) AS cnt FROM media_files mf WHERE {where_sql}", params) as cur:
            total = int((await cur.fetchone())["cnt"])

        sql = f"""
            SELECT mf.*, c.title AS chat_title, m.date AS msg_date, m.text AS msg_text, m.permalink
            FROM media_files mf
            LEFT JOIN chats c ON c.id = mf.chat_id
            LEFT JOIN messages m ON m.chat_id = mf.chat_id AND m.msg_id = mf.msg_id
            WHERE {where_sql}
            ORDER BY mf.id DESC
            LIMIT ? OFFSET ?
        """
        async with self.conn.execute(sql, params + [limit, offset]) as cur:
            return [dict(r) for r in await cur.fetchall()], total

    async def list_undownloaded_media(
        self,
        chat_id: int | None = None,
        media_types: list[str] | None = None,
        limit: int = 200,
    ) -> list[dict[str, Any]]:
        """List media items recorded in DB whose files have not yet been downloaded."""
        where = ["1=1"]
        params: list[Any] = []
        if chat_id is not None:
            where.append("u.chat_id = ?")
            params.append(chat_id)
        if media_types:
            cleaned = [m.strip() for m in media_types if m and m.strip()]
            if cleaned:
                placeholders = ",".join("?" for _ in cleaned)
                where.append(f"u.media_type IN ({placeholders})")
                params.extend(cleaned)

        where_sql = " AND ".join(where)
        sql = f"""
            SELECT u.id, u.chat_id, u.msg_id, u.media_type, u.file_name,
                   u.mime_type, u.file_size, u.remote_url, u.local_path, u.downloaded
            FROM (
                SELECT mf.id, mf.chat_id, mf.msg_id, mf.media_type, mf.file_name,
                       mf.mime_type, mf.file_size, mf.remote_url, mf.local_path, mf.downloaded
                FROM media_files mf
                WHERE mf.downloaded = 0
                UNION ALL
                SELECT NULL AS id, m.chat_id, m.msg_id, m.media_type, '' AS file_name,
                       '' AS mime_type, 0 AS file_size, '' AS remote_url, '' AS local_path, 0 AS downloaded
                FROM messages m
                WHERE m.has_media = 1
                  AND m.media_id IS NULL
                  AND NOT EXISTS (
                      SELECT 1 FROM media_files mf2
                      WHERE mf2.chat_id = m.chat_id AND mf2.msg_id = m.msg_id
                  )
            ) u
            WHERE {where_sql}
            ORDER BY u.chat_id ASC, u.msg_id DESC
            LIMIT ?
        """
        async with self.conn.execute(sql, [*params, limit]) as cur:
            return [dict(r) for r in await cur.fetchall()]

    # ------------------------------------------------------------------
    # Messages, Edits, Deletes, Entities, Search
    # ------------------------------------------------------------------
    async def upsert_message(
        self,
        data: dict[str, Any],
        extracted_entities: list[tuple[str, str]] | None = None,
        track_edit: bool = True,
        commit: bool = True,
    ) -> bool:
        """Insert or update a message. Returns True if newly inserted."""
        now = utcnow_iso()
        chat_id = int(data["chat_id"])
        msg_id = int(data["msg_id"])
        new_text = data.get("text") or ""

        async with self._write_guard(commit=commit):
            async with self.conn.execute(
                "SELECT text FROM messages WHERE chat_id = ? AND msg_id = ?", (chat_id, msg_id)
            ) as cur:
                existing = await cur.fetchone()

            is_new = existing is None

            if existing and track_edit and existing["text"] and new_text and existing["text"] != new_text:
                await self.conn.execute(
                    """
                    INSERT INTO message_edits (chat_id, msg_id, old_text, new_text, edited_at, captured_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (chat_id, msg_id, existing["text"], new_text, data.get("edit_date") or now, now),
                )

            await self.conn.execute(
                """
                INSERT INTO messages (
                    chat_id, msg_id, date, edit_date, sender_id, sender_username, sender_name,
                    post_author, text, raw_text, entities_json, views, forwards, replies_count,
                    reply_to_msg_id, reply_to_top_id, topic_id, grouped_id, reactions_json,
                    poll_json, geo_json, contact_json, via_bot, fwd_from_id, fwd_from_name,
                    fwd_from_post_id, fwd_date, has_media, media_type, media_id, is_pinned,
                    is_service, service_action, permalink, scraped_at, updated_at
                ) VALUES (
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                )
                ON CONFLICT(chat_id, msg_id) DO UPDATE SET
                    edit_date = COALESCE(excluded.edit_date, messages.edit_date),
                    sender_id = COALESCE(excluded.sender_id, messages.sender_id),
                    sender_username = CASE WHEN excluded.sender_username != '' THEN excluded.sender_username ELSE messages.sender_username END,
                    sender_name = CASE WHEN excluded.sender_name != '' THEN excluded.sender_name ELSE messages.sender_name END,
                    text = CASE WHEN excluded.text != '' THEN excluded.text ELSE messages.text END,
                    raw_text = CASE WHEN excluded.raw_text != '' THEN excluded.raw_text ELSE messages.raw_text END,
                    entities_json = CASE WHEN excluded.entities_json != '[]' THEN excluded.entities_json ELSE messages.entities_json END,
                    views = MAX(COALESCE(messages.views, 0), COALESCE(excluded.views, 0)),
                    forwards = MAX(COALESCE(messages.forwards, 0), COALESCE(excluded.forwards, 0)),
                    replies_count = MAX(COALESCE(messages.replies_count, 0), COALESCE(excluded.replies_count, 0)),
                    reactions_json = CASE WHEN excluded.reactions_json != '[]' THEN excluded.reactions_json ELSE messages.reactions_json END,
                    poll_json = CASE WHEN excluded.poll_json != '' THEN excluded.poll_json ELSE messages.poll_json END,
                    media_id = COALESCE(excluded.media_id, messages.media_id),
                    has_media = MAX(messages.has_media, excluded.has_media),
                    media_type = CASE WHEN excluded.media_type != '' THEN excluded.media_type ELSE messages.media_type END,
                    is_pinned = CASE WHEN ? THEN excluded.is_pinned ELSE messages.is_pinned END,
                    post_author = CASE WHEN excluded.post_author != '' THEN excluded.post_author ELSE messages.post_author END,
                    reply_to_msg_id = COALESCE(excluded.reply_to_msg_id, messages.reply_to_msg_id),
                    reply_to_top_id = COALESCE(excluded.reply_to_top_id, messages.reply_to_top_id),
                    topic_id = COALESCE(excluded.topic_id, messages.topic_id),
                    grouped_id = COALESCE(excluded.grouped_id, messages.grouped_id),
                    geo_json = CASE WHEN excluded.geo_json != '' THEN excluded.geo_json ELSE messages.geo_json END,
                    contact_json = CASE WHEN excluded.contact_json != '' THEN excluded.contact_json ELSE messages.contact_json END,
                    via_bot = CASE WHEN excluded.via_bot != '' THEN excluded.via_bot ELSE messages.via_bot END,
                    fwd_from_id = COALESCE(excluded.fwd_from_id, messages.fwd_from_id),
                    fwd_from_name = CASE WHEN excluded.fwd_from_name != '' THEN excluded.fwd_from_name ELSE messages.fwd_from_name END,
                    fwd_from_post_id = COALESCE(excluded.fwd_from_post_id, messages.fwd_from_post_id),
                    fwd_date = COALESCE(excluded.fwd_date, messages.fwd_date),
                    permalink = CASE WHEN excluded.permalink != '' THEN excluded.permalink ELSE messages.permalink END,
                    updated_at = excluded.updated_at
                """,
                (
                    chat_id,
                    msg_id,
                    data.get("date") or now,
                    data.get("edit_date"),
                    data.get("sender_id"),
                    data.get("sender_username") or "",
                    data.get("sender_name") or "",
                    data.get("post_author") or "",
                    new_text,
                    data.get("raw_text") or new_text,
                    data.get("entities_json") or "[]",
                    int(data.get("views") or 0),
                    int(data.get("forwards") or 0),
                    int(data.get("replies_count") or 0),
                    data.get("reply_to_msg_id"),
                    data.get("reply_to_top_id"),
                    data.get("topic_id"),
                    data.get("grouped_id"),
                    data.get("reactions_json") or "[]",
                    data.get("poll_json") or "",
                    data.get("geo_json") or "",
                    data.get("contact_json") or "",
                    data.get("via_bot") or "",
                    data.get("fwd_from_id"),
                    data.get("fwd_from_name") or "",
                    data.get("fwd_from_post_id"),
                    data.get("fwd_date"),
                    int(bool(data.get("has_media", 0))),
                    data.get("media_type") or "",
                    data.get("media_id"),
                    int(bool(data.get("is_pinned", 0))),
                    int(bool(data.get("is_service", 0))),
                    data.get("service_action") or "",
                    data.get("permalink") or "",
                    now,
                    now,
                    # Only writers that know the pin state (MTProto) update it; t.me/s rows don't carry it.
                    1 if "is_pinned" in data else 0,
                ),
            )

            if extracted_entities:
                msg_date = data.get("date") or now
                for etype, val in extracted_entities:
                    await self.conn.execute(
                        """
                        INSERT OR IGNORE INTO extracted_entities (chat_id, msg_id, entity_type, value, date)
                        VALUES (?, ?, ?, ?, ?)
                        """,
                        (chat_id, msg_id, etype, val, msg_date),
                    )
        return is_new

    async def mark_messages_deleted(self, chat_id: int | None, msg_ids: list[int]) -> int:
        if not msg_ids:
            return 0
        now = utcnow_iso()
        placeholders = ",".join("?" for _ in msg_ids)
        if chat_id is not None:
            sql = (
                f"UPDATE messages SET is_deleted = 1, deleted_at = ?, updated_at = ? "
                f"WHERE chat_id = ? AND msg_id IN ({placeholders})"
            )
            params: list[Any] = [now, now, chat_id, *msg_ids]
        else:
            # Telegram only omits chat_id on deletions in DMs / bots / basic groups (global inbox msg_id space).
            # Never touch channels or supergroups (which have per-channel msg_id sequences).
            sql = (
                f"UPDATE messages SET is_deleted = 1, deleted_at = ?, updated_at = ? "
                f"WHERE msg_id IN ({placeholders}) "
                f"AND chat_id IN (SELECT id FROM chats WHERE chat_type IN ('user', 'bot', 'group'))"
            )
            params = [now, now, *msg_ids]
        async with self._write_guard():
            async with self.conn.execute(sql, params) as cur:
                count = cur.rowcount
        return count

    async def get_message_edits(self, chat_id: int, msg_id: int) -> list[dict[str, Any]]:
        async with self.conn.execute(
            "SELECT * FROM message_edits WHERE chat_id = ? AND msg_id = ? ORDER BY id ASC",
            (chat_id, msg_id),
        ) as cur:
            return [dict(r) for r in await cur.fetchall()]

    async def update_message_ai(
        self,
        chat_id: int,
        msg_id: int,
        category: str = "",
        sentiment: str = "",
        summary: str = "",
        tags: list[str] | None = None,
        importance: int | None = None,
        commit: bool = True,
    ) -> None:
        async with self._write_guard(commit=commit):
            await self.conn.execute(
                """
                UPDATE messages
                SET ai_category = ?, ai_sentiment = ?, ai_summary = ?, ai_tags_json = ?, ai_importance = ?, updated_at = ?
                WHERE chat_id = ? AND msg_id = ?
                """,
                (
                    category,
                    sentiment,
                    summary,
                    json.dumps(tags or [], ensure_ascii=False),
                    importance,
                    utcnow_iso(),
                    chat_id,
                    msg_id,
                ),
            )

    async def search_messages(
        self,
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
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[dict[str, Any]], int]:
        where = ["1=1"]
        params: list[Any] = []
        join_fts = ""

        if q.strip():
            fts_q = _fts_sanitize(q)
            join_fts = "JOIN messages_fts fts ON fts.rowid = m.rowid"
            where.append("messages_fts MATCH ?")
            params.append(fts_q)

        if chat_id is not None:
            where.append("m.chat_id = ?")
            params.append(chat_id)
        if sender_id is not None:
            where.append("m.sender_id = ?")
            params.append(sender_id)
        if media_type:
            where.append("m.media_type = ?")
            params.append(media_type)
        if has_media is not None:
            where.append("m.has_media = ?")
            params.append(1 if has_media else 0)
        if entity_value.strip():
            where.append(
                "EXISTS (SELECT 1 FROM extracted_entities ee WHERE ee.chat_id = m.chat_id AND ee.msg_id = m.msg_id AND LOWER(ee.value) = LOWER(?))"
            )
            params.append(entity_value.strip())
        if date_from:
            where.append("m.date >= ?")
            params.append(date_from.strip())
        if date_to:
            dt_to = date_to.strip()
            if len(dt_to) == 10:
                dt_to = f"{dt_to}T23:59:59.999999+00:00"
            where.append("m.date <= ?")
            params.append(dt_to)
        if min_views is not None and min_views > 0:
            where.append("m.views >= ?")
            params.append(min_views)
        if only_deleted:
            where.append("m.is_deleted = 1")
        if only_edited:
            where.append(
                "(m.edit_date IS NOT NULL OR EXISTS (SELECT 1 FROM message_edits me WHERE me.chat_id = m.chat_id AND me.msg_id = m.msg_id))"
            )
        if ai_category:
            where.append("m.ai_category = ?")
            params.append(ai_category)
        if topic_id is not None:
            where.append("m.topic_id = ?")
            params.append(topic_id)
        if reply_to_msg_id is not None:
            where.append("m.reply_to_msg_id = ?")
            params.append(reply_to_msg_id)
        if reply_to_top_id is not None:
            where.append("m.reply_to_top_id = ?")
            params.append(reply_to_top_id)

        order_map = {
            "date_desc": "m.date DESC, m.msg_id DESC",
            "date_asc": "m.date ASC, m.msg_id ASC",
            "views_desc": "m.views DESC, m.date DESC",
            "forwards_desc": "m.forwards DESC, m.date DESC",
            "replies_desc": "m.replies_count DESC, m.date DESC",
        }
        order_sql = order_map.get(sort_by, order_map["date_desc"])
        fallback_order_sql = order_sql
        if sort_by == "relevance" and join_fts:
            order_sql = "fts.rank, m.date DESC, m.msg_id DESC"
        where_sql = " AND ".join(where)

        try:
            async with self.conn.execute(
                f"SELECT COUNT(*) AS cnt FROM messages m {join_fts} WHERE {where_sql}", params
            ) as cur:
                total = int((await cur.fetchone())["cnt"])

            sql = f"""
                SELECT m.*, c.title AS chat_title, c.username AS chat_username,
                       mf.local_path AS media_local_path, mf.file_name AS media_file_name,
                       mf.mime_type AS media_mime_type, mf.file_size AS media_file_size,
                       mf.remote_url AS media_remote_url,
                       (SELECT COUNT(*) FROM message_edits me WHERE me.chat_id = m.chat_id AND me.msg_id = m.msg_id) AS edits_count
                FROM messages m
                {join_fts}
                LEFT JOIN chats c ON c.id = m.chat_id
                LEFT JOIN media_files mf ON mf.id = m.media_id
                WHERE {where_sql}
                ORDER BY {order_sql}
                LIMIT ? OFFSET ?
            """
            async with self.conn.execute(sql, params + [limit, offset]) as cur:
                rows = [dict(r) for r in await cur.fetchall()]
            return rows, total
        except sqlite3.OperationalError as exc:
            # Only FTS5 query problems degrade to LIKE; real DB errors (locked, I/O) must surface.
            msg = str(exc).lower()
            if not join_fts or not any(
                k in msg for k in ("fts5", "syntax", "no such column", "unterminated", "special query", "malformed match")
            ):
                raise
            # Any FTS5 failure (syntax, special query, unknown column...) degrades to a plain LIKE search.
            terms = _fallback_terms(q)
            if not terms:
                return [], 0
            fallback_where = [w for w in where if w != "messages_fts MATCH ?"]
            fallback_params = params[1:]
            search_cols = (
                "m.text",
                "m.ocr_text",
                "m.transcript_text",
                "m.translated_text",
                "m.sender_name",
                "m.sender_username",
            )
            term_clauses: list[str] = []
            term_params: list[Any] = []
            for term in terms:
                like = f"%{_like_escape(term)}%"
                term_clauses.append("(" + " OR ".join(f"{col} LIKE ? ESCAPE '\\'" for col in search_cols) + ")")
                term_params.extend([like] * len(search_cols))
            fallback_where.insert(0, "(" + " AND ".join(term_clauses) + ")")
            fallback_params = term_params + fallback_params
            wsql = " AND ".join(fallback_where)
            async with self.conn.execute(
                f"SELECT COUNT(*) AS cnt FROM messages m WHERE {wsql}", fallback_params
            ) as cur:
                total = int((await cur.fetchone())["cnt"])
            sql = f"""
                SELECT m.*, c.title AS chat_title, c.username AS chat_username,
                       mf.local_path AS media_local_path, mf.file_name AS media_file_name,
                       mf.mime_type AS media_mime_type, mf.file_size AS media_file_size,
                       mf.remote_url AS media_remote_url,
                       (SELECT COUNT(*) FROM message_edits me WHERE me.chat_id = m.chat_id AND me.msg_id = m.msg_id) AS edits_count
                FROM messages m
                LEFT JOIN chats c ON c.id = m.chat_id
                LEFT JOIN media_files mf ON mf.id = m.media_id
                WHERE {wsql}
                ORDER BY {fallback_order_sql}
                LIMIT ? OFFSET ?
            """
            async with self.conn.execute(sql, fallback_params + [limit, offset]) as cur:
                rows = [dict(r) for r in await cur.fetchall()]
            return rows, total

    async def get_thread_messages(
        self,
        chat_id: int,
        root_msg_id: int,
        limit: int = 200,
    ) -> list[dict[str, Any]]:
        """Return parent post + all replies/comments (including linked discussion group comments), ordered chronologically."""
        chat = await self.get_chat(chat_id)
        linked_chat_id = chat.get("linked_chat_id") if chat else None

        conditions = [
            "(m.chat_id = ? AND m.msg_id = ?)",
            "(m.chat_id = ? AND (m.reply_to_top_id = ? OR m.reply_to_msg_id = ?))",
        ]
        params: list[Any] = [chat_id, root_msg_id, chat_id, root_msg_id, root_msg_id]

        if linked_chat_id:
            linked_id = int(linked_chat_id)
            conditions.append(
                "(m.chat_id = ? AND (m.reply_to_top_id = ? OR m.reply_to_msg_id = ?))"
            )
            params.extend([linked_id, root_msg_id, root_msg_id])

            # Also check for replies to the mirrored channel post inside the linked discussion group
            async with self.conn.execute(
                "SELECT msg_id FROM messages WHERE chat_id = ? AND fwd_from_post_id = ? LIMIT 1",
                (linked_id, root_msg_id),
            ) as cur:
                mirrored = await cur.fetchone()
            if mirrored:
                mirrored_id = int(mirrored["msg_id"])
                conditions.append(
                    "(m.chat_id = ? AND (m.reply_to_top_id = ? OR m.reply_to_msg_id = ?))"
                )
                params.extend([linked_id, mirrored_id, mirrored_id])

        where_sql = " OR ".join(conditions)
        sql = f"""
            SELECT m.*, c.title AS chat_title, c.username AS chat_username,
                   mf.local_path AS media_local_path, mf.file_name AS media_file_name,
                   mf.mime_type AS media_mime_type, mf.file_size AS media_file_size,
                   mf.remote_url AS media_remote_url,
                   (SELECT COUNT(*) FROM message_edits me WHERE me.chat_id = m.chat_id AND me.msg_id = m.msg_id) AS edits_count
            FROM messages m
            LEFT JOIN chats c ON c.id = m.chat_id
            LEFT JOIN media_files mf ON mf.id = m.media_id
            WHERE {where_sql}
            ORDER BY m.date ASC, m.msg_id ASC
            LIMIT ?
        """
        async with self.conn.execute(sql, [*params, limit]) as cur:
            return [dict(r) for r in await cur.fetchall()]

    # ------------------------------------------------------------------
    # Alert Rules & Alerts
    # ------------------------------------------------------------------
    async def list_alert_rules(self) -> list[dict[str, Any]]:
        async with self.conn.execute("SELECT * FROM alert_rules ORDER BY id DESC") as cur:
            return [dict(r) for r in await cur.fetchall()]

    async def create_alert_rule(self, data: dict[str, Any]) -> dict[str, Any]:
        now = utcnow_iso()
        async with self._write_guard():
            async with self.conn.execute(
                """
                INSERT INTO alert_rules (
                    name, enabled, chat_ids_json, keywords_json, regex_pattern,
                    sender_filter, media_only, min_views, webhook_url, webhook_format,
                    forward_to_chat, notify_ui, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    data["name"],
                    int(bool(data.get("enabled", True))),
                    json.dumps(data.get("chat_ids") or []),
                    json.dumps(data.get("keywords") or [], ensure_ascii=False),
                    data.get("regex_pattern") or "",
                    data.get("sender_filter") or "",
                    int(bool(data.get("media_only", False))),
                    int(data.get("min_views") or 0),
                    data.get("webhook_url") or "",
                    data.get("webhook_format") or "generic",
                    data.get("forward_to_chat") or "",
                    int(bool(data.get("notify_ui", True))),
                    now,
                ),
            ) as cur:
                rid = int(cur.lastrowid)
        async with self.conn.execute("SELECT * FROM alert_rules WHERE id = ?", (rid,)) as cur:
            row = await cur.fetchone()
            assert row is not None
            return dict(row)

    async def update_alert_rule(self, rule_id: int, data: dict[str, Any]) -> dict[str, Any] | None:
        sets = []
        vals: list[Any] = []
        mapping = {
            "name": "name",
            "enabled": "enabled",
            "regex_pattern": "regex_pattern",
            "sender_filter": "sender_filter",
            "media_only": "media_only",
            "min_views": "min_views",
            "webhook_url": "webhook_url",
            "webhook_format": "webhook_format",
            "forward_to_chat": "forward_to_chat",
            "notify_ui": "notify_ui",
        }
        for k, col in mapping.items():
            if k in data:
                sets.append(f"{col} = ?")
                v = data[k]
                if k in ("enabled", "media_only", "notify_ui"):
                    v = int(bool(v))
                vals.append(v)
        if "chat_ids" in data:
            sets.append("chat_ids_json = ?")
            vals.append(json.dumps(data["chat_ids"] or []))
        if "keywords" in data:
            sets.append("keywords_json = ?")
            vals.append(json.dumps(data["keywords"] or [], ensure_ascii=False))
        if not sets:
            return None
        vals.append(rule_id)
        async with self._write_guard():
            await self.conn.execute(f"UPDATE alert_rules SET {', '.join(sets)} WHERE id = ?", vals)
        async with self.conn.execute("SELECT * FROM alert_rules WHERE id = ?", (rule_id,)) as cur:
            return _row_to_dict(await cur.fetchone())

    async def delete_alert_rule(self, rule_id: int) -> None:
        async with self._write_guard():
            await self.conn.execute("DELETE FROM alert_rules WHERE id = ?", (rule_id,))

    async def create_alert(self, data: dict[str, Any]) -> dict[str, Any]:
        now = utcnow_iso()
        async with self._write_guard():
            async with self.conn.execute(
                """
                INSERT INTO alerts (
                    rule_id, rule_name, chat_id, chat_title, msg_id,
                    matched_term, excerpt, permalink, webhook_status, is_read, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
                """,
                (
                    data.get("rule_id"),
                    data["rule_name"],
                    int(data["chat_id"]),
                    data.get("chat_title") or "",
                    int(data["msg_id"]),
                    data.get("matched_term") or "",
                    data.get("excerpt") or "",
                    data.get("permalink") or "",
                    data.get("webhook_status") or "",
                    now,
                ),
            ) as cur:
                aid = int(cur.lastrowid)
        async with self.conn.execute("SELECT * FROM alerts WHERE id = ?", (aid,)) as cur:
            row = await cur.fetchone()
            assert row is not None
            return dict(row)

    async def list_alerts(self, limit: int = 100, unread_only: bool = False) -> list[dict[str, Any]]:
        sql = "SELECT * FROM alerts"
        if unread_only:
            sql += " WHERE is_read = 0"
        sql += " ORDER BY id DESC LIMIT ?"
        async with self.conn.execute(sql, (limit,)) as cur:
            return [dict(r) for r in await cur.fetchall()]

    async def mark_alerts_read(self, alert_id: int | None = None) -> None:
        async with self._write_guard():
            if alert_id is None:
                await self.conn.execute("UPDATE alerts SET is_read = 1")
            else:
                await self.conn.execute("UPDATE alerts SET is_read = 1 WHERE id = ?", (alert_id,))

    # ------------------------------------------------------------------
    # Jobs & Schedules
    # ------------------------------------------------------------------
    async def create_job(
        self,
        job_type: str,
        account_id: int | None = None,
        chat_id: int | None = None,
        chat_title: str = "",
        params: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        now = utcnow_iso()
        async with self._write_guard():
            async with self.conn.execute(
                """
                INSERT INTO jobs (job_type, status, account_id, chat_id, chat_title, params_json, created_at)
                VALUES (?, 'queued', ?, ?, ?, ?, ?)
                """,
                (job_type, account_id, chat_id, chat_title, json.dumps(params or {}, ensure_ascii=False), now),
            ) as cur:
                jid = int(cur.lastrowid)
        job = await self.get_job(jid)
        assert job is not None
        return job

    async def get_job(self, job_id: int) -> dict[str, Any] | None:
        async with self.conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)) as cur:
            return _row_to_dict(await cur.fetchone())

    async def update_job(self, job_id: int, **fields: Any) -> dict[str, Any] | None:
        if not fields:
            return await self.get_job(job_id)
        if "result" in fields:
            fields["result_json"] = json.dumps(fields.pop("result"), ensure_ascii=False)
        cols = ", ".join(f"{k} = ?" for k in fields)
        vals = list(fields.values()) + [job_id]
        async with self._write_guard():
            await self.conn.execute(f"UPDATE jobs SET {cols} WHERE id = ?", vals)
        return await self.get_job(job_id)

    async def mark_stale_jobs_failed(self) -> int:
        """Mark leftover running/paused/queued jobs from a previous process as failed."""
        now = utcnow_iso()
        async with self._write_guard():
            async with self.conn.execute(
                """
                UPDATE jobs
                SET status = 'failed',
                    message = 'Interrupted by server restart',
                    finished_at = COALESCE(finished_at, ?)
                WHERE status IN ('running', 'paused', 'queued')
                """,
                (now,),
            ) as cur:
                return int(cur.rowcount)

    async def list_jobs(self, limit: int = 80) -> list[dict[str, Any]]:
        async with self.conn.execute("SELECT * FROM jobs ORDER BY id DESC LIMIT ?", (limit,)) as cur:
            return [dict(r) for r in await cur.fetchall()]

    async def list_schedules(self) -> list[dict[str, Any]]:
        async with self.conn.execute(
            """
            SELECT s.*, c.title AS chat_title
            FROM schedules s LEFT JOIN chats c ON c.id = s.chat_id
            ORDER BY s.id DESC
            """
        ) as cur:
            return [dict(r) for r in await cur.fetchall()]

    async def create_schedule(self, data: dict[str, Any]) -> dict[str, Any]:
        now = utcnow_iso()
        async with self._write_guard():
            async with self.conn.execute(
                """
                INSERT INTO schedules (name, enabled, job_type, chat_id, cron_expr, params_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    data["name"],
                    int(bool(data.get("enabled", True))),
                    data.get("job_type") or "scrape_messages",
                    data.get("chat_id"),
                    data.get("cron_expr") or "0 */6 * * *",
                    json.dumps(data.get("params") or {}, ensure_ascii=False),
                    now,
                ),
            ) as cur:
                sid = int(cur.lastrowid)
        async with self.conn.execute("SELECT * FROM schedules WHERE id = ?", (sid,)) as cur:
            row = await cur.fetchone()
            assert row is not None
            return dict(row)

    async def update_schedule(self, schedule_id: int, **fields: Any) -> None:
        if not fields:
            return
        cols = ", ".join(f"{k} = ?" for k in fields)
        vals = list(fields.values()) + [schedule_id]
        async with self._write_guard():
            await self.conn.execute(f"UPDATE schedules SET {cols} WHERE id = ?", vals)

    async def delete_schedule(self, schedule_id: int) -> None:
        async with self._write_guard():
            await self.conn.execute("DELETE FROM schedules WHERE id = ?", (schedule_id,))

    # ------------------------------------------------------------------
    # AI Reports
    # ------------------------------------------------------------------
    async def save_ai_report(
        self,
        report_type: str,
        title: str,
        provider: str,
        model: str,
        content: str,
        chat_id: int | None = None,
        prompt: str = "",
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        now = utcnow_iso()
        async with self._write_guard():
            async with self.conn.execute(
                """
                INSERT INTO ai_reports (report_type, chat_id, title, prompt, provider, model, content, metadata_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    report_type,
                    chat_id,
                    title,
                    prompt,
                    provider,
                    model,
                    content,
                    json.dumps(metadata or {}, ensure_ascii=False),
                    now,
                ),
            ) as cur:
                rid = int(cur.lastrowid)
        async with self.conn.execute("SELECT * FROM ai_reports WHERE id = ?", (rid,)) as cur:
            row = await cur.fetchone()
            assert row is not None
            return dict(row)

    async def list_ai_reports(self, limit: int = 50) -> list[dict[str, Any]]:
        async with self.conn.execute(
            """
            SELECT r.*, c.title AS chat_title
            FROM ai_reports r LEFT JOIN chats c ON c.id = r.chat_id
            ORDER BY r.id DESC LIMIT ?
            """,
            (limit,),
        ) as cur:
            return [dict(r) for r in await cur.fetchall()]

    # ------------------------------------------------------------------
    # Analytics & Overview Stats
    # ------------------------------------------------------------------
    async def get_overview_stats(self) -> dict[str, Any]:
        async with self.conn.execute(
            """
            SELECT
                (SELECT COUNT(*) FROM accounts) AS accounts_count,
                (SELECT COUNT(*) FROM accounts WHERE status = 'connected') AS connected_accounts,
                (SELECT COUNT(*) FROM chats) AS chats_count,
                (SELECT COUNT(*) FROM chats WHERE monitor_live = 1) AS live_chats_count,
                (SELECT COUNT(*) FROM messages) AS messages_count,
                (SELECT COUNT(*) FROM users) AS users_count,
                (SELECT COUNT(*) FROM media_files WHERE downloaded = 1) AS media_count,
                (SELECT COALESCE(SUM(file_size), 0) FROM media_files WHERE downloaded = 1) AS media_bytes,
                (SELECT COUNT(*) FROM alerts WHERE is_read = 0) AS unread_alerts,
                (SELECT COUNT(*) FROM jobs WHERE status = 'running') AS running_jobs,
                (SELECT COUNT(*) FROM messages WHERE is_deleted = 1) AS deleted_messages,
                (SELECT COUNT(*) FROM message_edits) AS tracked_edits
            """
        ) as cur:
            return dict(await cur.fetchone())

    async def get_analytics(self, chat_id: int | None = None, days: int = 30) -> dict[str, Any]:
        days_expr = f"-{max(1, int(days))} days"
        chat_filter = "AND m.chat_id = ?" if chat_id is not None else ""
        chat_params: list[Any] = [chat_id] if chat_id is not None else []
        ee_filter = "AND chat_id = ?" if chat_id is not None else ""
        base_params: list[Any] = [days_expr, *chat_params]

        # Volume by day
        async with self.conn.execute(
            f"""
            SELECT SUBSTR(m.date, 1, 10) AS day, COUNT(*) AS count, COALESCE(SUM(m.views), 0) AS views
            FROM messages m
            WHERE m.date >= date('now', ?) {chat_filter}
            GROUP BY day
            ORDER BY day ASC
            """,
            base_params,
        ) as cur:
            volume_by_day = [dict(r) for r in await cur.fetchall()]

        # Volume by hour (UTC 00..23)
        async with self.conn.execute(
            f"""
            SELECT SUBSTR(m.date, 12, 2) AS hour, COUNT(*) AS count
            FROM messages m
            WHERE m.date >= date('now', ?) {chat_filter}
            GROUP BY hour
            ORDER BY hour ASC
            """,
            base_params,
        ) as cur:
            volume_by_hour = [dict(r) for r in await cur.fetchall()]

        # Top chats (within days window)
        top_chats_where = "WHERE c.id = ?" if chat_id is not None else ""
        async with self.conn.execute(
            f"""
            SELECT c.id, c.title, c.username, c.chat_type, COUNT(m.msg_id) AS count,
                   COALESCE(SUM(m.views), 0) AS total_views
            FROM chats c
            LEFT JOIN messages m ON m.chat_id = c.id AND m.date >= date('now', ?)
            {top_chats_where}
            GROUP BY c.id
            ORDER BY count DESC
            LIMIT 15
            """,
            base_params,
        ) as cur:
            top_chats = [dict(r) for r in await cur.fetchall()]

        # Top senders
        async with self.conn.execute(
            f"""
            SELECT COALESCE(NULLIF(m.sender_name, ''), NULLIF(m.sender_username, ''), CAST(m.sender_id AS TEXT), 'Channel') AS name,
                   m.sender_id, m.sender_username, COUNT(*) AS count
            FROM messages m
            WHERE m.date >= date('now', ?)
              AND (m.sender_name != '' OR m.sender_username != '' OR m.sender_id IS NOT NULL)
              {chat_filter}
            GROUP BY m.sender_id, m.sender_name
            ORDER BY count DESC
            LIMIT 15
            """,
            base_params,
        ) as cur:
            top_senders = [dict(r) for r in await cur.fetchall()]

        # Top hashtags, cashtags, domains, mentions
        async def top_entity(etype: str, lim: int = 15) -> list[dict[str, Any]]:
            async with self.conn.execute(
                f"""
                SELECT value, COUNT(*) AS count
                FROM extracted_entities
                WHERE entity_type = ? AND date >= date('now', ?) {ee_filter}
                GROUP BY value
                ORDER BY count DESC
                LIMIT ?
                """,
                [etype, days_expr, *chat_params, lim],
            ) as c:
                return [dict(r) for r in await c.fetchall()]

        top_hashtags = await top_entity("hashtag")
        top_cashtags = await top_entity("cashtag")
        top_domains = await top_entity("domain")
        top_mentions = await top_entity("mention")

        # Viral / most forwarded posts
        async with self.conn.execute(
            f"""
            SELECT m.chat_id, c.title AS chat_title, m.msg_id, m.date,
                   SUBSTR(m.text, 1, 220) AS excerpt, m.views, m.forwards, m.replies_count, m.permalink
            FROM messages m
            LEFT JOIN chats c ON c.id = m.chat_id
            WHERE m.date >= date('now', ?) AND (m.views > 0 OR m.forwards > 0) {chat_filter}
            ORDER BY m.forwards DESC, m.views DESC
            LIMIT 12
            """,
            base_params,
        ) as cur:
            viral_posts = [dict(r) for r in await cur.fetchall()]

        # Forward sources network
        async with self.conn.execute(
            f"""
            SELECT m.fwd_from_name AS source_name, m.fwd_from_id AS source_id, COUNT(*) AS count
            FROM messages m
            WHERE m.date >= date('now', ?) AND m.fwd_from_name != '' {chat_filter}
            GROUP BY m.fwd_from_name, m.fwd_from_id
            ORDER BY count DESC
            LIMIT 15
            """,
            base_params,
        ) as cur:
            forward_sources = [dict(r) for r in await cur.fetchall()]

        # Media breakdown
        async with self.conn.execute(
            f"""
            SELECT COALESCE(NULLIF(m.media_type, ''), 'text_only') AS media_type, COUNT(*) AS count
            FROM messages m
            WHERE m.date >= date('now', ?) {chat_filter}
            GROUP BY media_type
            ORDER BY count DESC
            """,
            base_params,
        ) as cur:
            media_breakdown = [dict(r) for r in await cur.fetchall()]

        # Top reactions (aggregated emoji counts from reactions_json)
        reaction_counts: Counter[str] = Counter()
        async with self.conn.execute(
            f"""
            SELECT m.reactions_json
            FROM messages m
            WHERE m.date >= date('now', ?)
              AND m.reactions_json IS NOT NULL
              AND m.reactions_json NOT IN ('', '[]')
              {chat_filter}
            """,
            base_params,
        ) as cur:
            for row in await cur.fetchall():
                raw = row["reactions_json"]
                try:
                    parsed = json.loads(raw)
                except Exception:
                    continue
                if isinstance(parsed, list):
                    for item in parsed:
                        if not isinstance(item, dict):
                            continue
                        emoji = str(item.get("emoji") or item.get("emoticon") or "").strip()
                        if not emoji:
                            continue
                        try:
                            cnt = int(item.get("count") or 0)
                        except (ValueError, TypeError):
                            cnt = 0
                        if cnt > 0:
                            reaction_counts[emoji] += cnt
        top_reactions = [
            {"emoji": emoji, "count": cnt}
            for emoji, cnt in reaction_counts.most_common(15)
        ]

        return {
            "volume_by_day": volume_by_day,
            "volume_by_hour": volume_by_hour,
            "top_chats": top_chats,
            "top_senders": top_senders,
            "top_hashtags": top_hashtags,
            "top_cashtags": top_cashtags,
            "top_domains": top_domains,
            "top_mentions": top_mentions,
            "viral_posts": viral_posts,
            "forward_sources": forward_sources,
            "media_breakdown": media_breakdown,
            "top_reactions": top_reactions,
        }

    # ------------------------------------------------------------------
    # v2.0 Enrichment, Discovery Graph, Stories, Embeddings & BI Metrics
    # ------------------------------------------------------------------
    async def update_message_enrichment(
        self,
        chat_id: int,
        msg_id: int,
        *,
        ocr_text: str | None = None,
        transcript_text: str | None = None,
        translated_text: str | None = None,
        translated_lang: str | None = None,
        detected_lang: str | None = None,
        commit: bool = True,
    ) -> None:
        sets: list[str] = []
        vals: list[Any] = []
        if ocr_text is not None:
            sets.append("ocr_text = ?")
            vals.append(ocr_text)
        if transcript_text is not None:
            sets.append("transcript_text = ?")
            vals.append(transcript_text)
        if translated_text is not None:
            sets.append("translated_text = ?")
            vals.append(translated_text)
        if translated_lang is not None:
            sets.append("translated_lang = ?")
            vals.append(translated_lang)
        if detected_lang is not None:
            sets.append("detected_lang = ?")
            vals.append(detected_lang)
        if not sets:
            return
        sets.append("updated_at = ?")
        vals.append(utcnow_iso())
        vals.extend([chat_id, msg_id])
        async with self._write_guard(commit=commit):
            await self.conn.execute(
                f"UPDATE messages SET {', '.join(sets)} WHERE chat_id = ? AND msg_id = ?",
                vals,
            )

    async def upsert_channel_edge(
        self,
        source_chat_id: int | None,
        source_name: str,
        target_username: str,
        target_title: str = "",
        target_chat_id: int | None = None,
        edge_type: str = "recommendation",
        weight: int = 1,
        commit: bool = True,
    ) -> None:
        now = utcnow_iso()
        clean_user = (target_username or "").lstrip("@").strip().lower()
        if not clean_user:
            clean_user = (target_title or "unknown")[:64]
        async with self._write_guard(commit=commit):
            await self.conn.execute(
                """
                INSERT INTO channel_edges (
                    source_chat_id, source_name, target_username, target_title,
                    target_chat_id, edge_type, weight, discovered_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(source_chat_id, target_username, edge_type) DO UPDATE SET
                    source_name = CASE WHEN excluded.source_name != '' THEN excluded.source_name ELSE channel_edges.source_name END,
                    target_title = CASE WHEN excluded.target_title != '' THEN excluded.target_title ELSE channel_edges.target_title END,
                    target_chat_id = COALESCE(excluded.target_chat_id, channel_edges.target_chat_id),
                    weight = MAX(channel_edges.weight, excluded.weight),
                    discovered_at = excluded.discovered_at
                """,
                (
                    source_chat_id,
                    source_name or "",
                    clean_user,
                    target_title or clean_user,
                    target_chat_id,
                    edge_type,
                    max(1, int(weight)),
                    now,
                ),
            )

    async def list_channel_edges(
        self,
        source_chat_id: int | None = None,
        edge_type: str | None = None,
        limit: int = 500,
    ) -> list[dict[str, Any]]:
        where = ["1=1"]
        params: list[Any] = []
        if source_chat_id is not None:
            where.append("source_chat_id = ?")
            params.append(source_chat_id)
        if edge_type:
            where.append("edge_type = ?")
            params.append(edge_type)
        sql = f"SELECT * FROM channel_edges WHERE {' AND '.join(where)} ORDER BY weight DESC, id DESC LIMIT ?"
        async with self.conn.execute(sql, [*params, limit]) as cur:
            return [dict(r) for r in await cur.fetchall()]

    async def upsert_story(self, data: dict[str, Any], commit: bool = True) -> None:
        now = utcnow_iso()
        async with self._write_guard(commit=commit):
            await self.conn.execute(
                """
                INSERT INTO stories (
                    chat_id, story_id, date, expire_date, caption, media_type,
                    local_path, views, forwards, reactions_json, is_pinned, scraped_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(chat_id, story_id) DO UPDATE SET
                    caption = CASE WHEN excluded.caption != '' THEN excluded.caption ELSE stories.caption END,
                    media_type = CASE WHEN excluded.media_type != '' THEN excluded.media_type ELSE stories.media_type END,
                    local_path = CASE WHEN excluded.local_path != '' THEN excluded.local_path ELSE stories.local_path END,
                    views = MAX(stories.views, excluded.views),
                    forwards = MAX(stories.forwards, excluded.forwards),
                    reactions_json = CASE WHEN excluded.reactions_json != '[]' THEN excluded.reactions_json ELSE stories.reactions_json END,
                    is_pinned = excluded.is_pinned,
                    scraped_at = excluded.scraped_at
                """,
                (
                    int(data["chat_id"]),
                    int(data["story_id"]),
                    data.get("date") or "",
                    data.get("expire_date") or "",
                    data.get("caption") or "",
                    data.get("media_type") or "",
                    data.get("local_path") or "",
                    int(data.get("views") or 0),
                    int(data.get("forwards") or 0),
                    data.get("reactions_json") or "[]",
                    int(bool(data.get("is_pinned", 0))),
                    now,
                ),
            )

    async def list_stories(
        self,
        chat_id: int | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[list[dict[str, Any]], int]:
        where = "WHERE s.chat_id = ?" if chat_id is not None else ""
        params: list[Any] = [chat_id] if chat_id is not None else []
        async with self.conn.execute(f"SELECT COUNT(*) AS cnt FROM stories s {where}", params) as cur:
            total = int((await cur.fetchone())["cnt"])
        sql = f"""
            SELECT s.*, c.title AS chat_title, c.username AS chat_username
            FROM stories s
            LEFT JOIN chats c ON c.id = s.chat_id
            {where}
            ORDER BY s.date DESC, s.story_id DESC
            LIMIT ? OFFSET ?
        """
        async with self.conn.execute(sql, [*params, limit, offset]) as cur:
            return [dict(r) for r in await cur.fetchall()], total

    async def get_story(self, chat_id: int, story_id: int) -> dict[str, Any] | None:
        async with self.conn.execute(
            "SELECT * FROM stories WHERE chat_id = ? AND story_id = ?", (chat_id, story_id)
        ) as cur:
            return _row_to_dict(await cur.fetchone())

    async def upsert_embedding(
        self,
        chat_id: int,
        msg_id: int,
        model: str,
        vector: list[float],
        commit: bool = True,
    ) -> None:
        blob = struct.pack(f"<{len(vector)}f", *(float(x) for x in vector))
        async with self._write_guard(commit=commit):
            await self.conn.execute(
                """
                INSERT INTO message_embeddings (chat_id, msg_id, model, dims, vector_blob, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(chat_id, msg_id) DO UPDATE SET
                    model = excluded.model,
                    dims = excluded.dims,
                    vector_blob = excluded.vector_blob,
                    updated_at = excluded.updated_at
                """,
                (chat_id, msg_id, model, len(vector), blob, utcnow_iso()),
            )

    @staticmethod
    def _score_embeddings(
        query_vector: list[float],
        q_norm: float,
        rows: list[tuple[int, int, bytes]],
        limit: int,
    ) -> list[tuple[float, int, int]]:
        """CPU-bound cosine scoring (run via asyncio.to_thread). Skips malformed / NaN / inf vectors."""
        dims = len(query_vector)
        fmt = f"<{dims}f"
        scored: list[tuple[float, int, int]] = []
        for cid, mid, blob in rows:
            try:
                vec = struct.unpack(fmt, blob)
            except struct.error:
                continue
            v_norm = math.sqrt(sum(v * v for v in vec))
            if not math.isfinite(v_norm) or v_norm <= 1e-12:
                continue
            cos = sum(a * b for a, b in zip(query_vector, vec)) / (q_norm * v_norm)
            if not math.isfinite(cos):
                continue
            scored.append((cos, cid, mid))
        return heapq.nlargest(limit, scored, key=lambda t: t[0])

    async def semantic_search(
        self,
        query_vector: list[float],
        chat_id: int | None = None,
        limit: int = 25,
        model: str | None = None,
    ) -> list[dict[str, Any]]:
        if not query_vector:
            return []
        q_norm = math.sqrt(sum(x * x for x in query_vector))
        if not math.isfinite(q_norm) or q_norm <= 1e-12:
            return []

        where = "WHERE me.dims = ?"
        params: list[Any] = [len(query_vector)]
        if chat_id is not None:
            where += " AND me.chat_id = ?"
            params.append(chat_id)
        if model:
            where += " AND me.model = ?"
            params.append(model)

        # JOIN messages so orphaned embeddings can never consume top-k slots.
        async with self.conn.execute(
            f"""
            SELECT me.chat_id, me.msg_id, me.vector_blob
            FROM message_embeddings me
            JOIN messages m ON m.chat_id = me.chat_id AND m.msg_id = me.msg_id
            {where}
            """,
            params,
        ) as cur:
            rows = [(int(r["chat_id"]), int(r["msg_id"]), r["vector_blob"]) for r in await cur.fetchall()]

        top = await asyncio.to_thread(self._score_embeddings, query_vector, q_norm, rows, limit)
        if not top:
            return []

        out: list[dict[str, Any]] = []
        for score, cid, mid in top:
            async with self.conn.execute(
                """
                SELECT m.*, c.title AS chat_title, c.username AS chat_username,
                       mf.local_path AS media_local_path, mf.file_name AS media_file_name,
                       mf.mime_type AS media_mime_type, mf.file_size AS media_file_size,
                       mf.remote_url AS media_remote_url
                FROM messages m
                LEFT JOIN chats c ON c.id = m.chat_id
                LEFT JOIN media_files mf ON mf.id = m.media_id
                WHERE m.chat_id = ? AND m.msg_id = ?
                """,
                (cid, mid),
            ) as cur:
                row = await cur.fetchone()
                if row:
                    item = dict(row)
                    item["semantic_score"] = round(float(score), 4)
                    out.append(item)
        return out

    async def hybrid_search(
        self,
        query: str,
        query_vector: list[float] | None,
        chat_id: int | None = None,
        limit: int = 30,
        model: str | None = None,
    ) -> list[dict[str, Any]]:
        """Combine FTS5 keyword matches and vector cosine similarity using Reciprocal Rank Fusion."""
        fts_items: list[dict[str, Any]] = []
        if query.strip():
            fts_items, _ = await self.search_messages(
                q=query, chat_id=chat_id, sort_by="relevance", limit=max(limit, 40)
            )

        sem_items: list[dict[str, Any]] = []
        if query_vector:
            sem_items = await self.semantic_search(
                query_vector=query_vector, chat_id=chat_id, limit=max(limit, 40), model=model
            )

        if not sem_items:
            for idx, m in enumerate(fts_items[:limit]):
                m["hybrid_score"] = round(1.0 / (60 + idx + 1), 5)
                m["match_mode"] = "fts"
            return fts_items[:limit]

        scores: dict[tuple[int, int], float] = {}
        items_by_key: dict[tuple[int, int], dict[str, Any]] = {}
        modes: dict[tuple[int, int], set[str]] = {}

        for rank, m in enumerate(fts_items, start=1):
            k = (int(m["chat_id"]), int(m["msg_id"]))
            scores[k] = scores.get(k, 0.0) + 1.0 / (60 + rank)
            items_by_key[k] = m
            modes.setdefault(k, set()).add("fts")

        for rank, m in enumerate(sem_items, start=1):
            k = (int(m["chat_id"]), int(m["msg_id"]))
            scores[k] = scores.get(k, 0.0) + 1.0 / (60 + rank)
            if k not in items_by_key:
                items_by_key[k] = m
            else:
                items_by_key[k]["semantic_score"] = m.get("semantic_score")
            modes.setdefault(k, set()).add("semantic")

        ranked = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)[:limit]
        results: list[dict[str, Any]] = []
        for k, sc in ranked:
            item = items_by_key[k]
            item["hybrid_score"] = round(sc, 5)
            mset = modes.get(k, set())
            item["match_mode"] = "hybrid" if len(mset) == 2 else (next(iter(mset)) if mset else "fts")
            results.append(item)
        return results

    async def get_channel_bi_metrics(
        self,
        chat_id: int | None = None,
        days: int = 30,
    ) -> list[dict[str, Any]]:
        """Compute BI metrics (ER%, ERR%, avg reach, posts/day) per chat."""
        days_int = max(1, int(days))
        days_expr = f"-{days_int} days"
        chat_where = "WHERE c.id = ?" if chat_id is not None else ""
        params: list[Any] = [days_expr] + ([chat_id] if chat_id is not None else [])

        async with self.conn.execute(
            f"""
            SELECT c.id AS chat_id, c.title, c.username, c.chat_type, c.participants_count,
                   COUNT(m.msg_id) AS total_posts,
                   COALESCE(AVG(m.views), 0) AS avg_views,
                   COALESCE(AVG(m.forwards), 0) AS avg_forwards,
                   COALESCE(AVG(m.replies_count), 0) AS avg_replies,
                   COALESCE(SUM(m.views), 0) AS total_views
            FROM chats c
            LEFT JOIN messages m ON m.chat_id = c.id AND m.date >= date('now', ?) AND m.is_service = 0
            {chat_where}
            GROUP BY c.id
            ORDER BY total_posts DESC, total_views DESC
            """,
            params,
        ) as cur:
            chats_rows = [dict(r) for r in await cur.fetchall()]

        # Aggregate reactions per chat within the same window
        react_totals: dict[int, int] = {}
        react_where = "AND m.chat_id = ?" if chat_id is not None else ""
        react_params: list[Any] = [days_expr] + ([chat_id] if chat_id is not None else [])
        async with self.conn.execute(
            f"""
            SELECT m.chat_id, m.reactions_json
            FROM messages m
            WHERE m.date >= date('now', ?)
              AND m.is_service = 0
              AND m.reactions_json IS NOT NULL
              AND m.reactions_json NOT IN ('', '[]')
              {react_where}
            """,
            react_params,
        ) as cur:
            for row in await cur.fetchall():
                cid = int(row["chat_id"])
                try:
                    parsed = json.loads(row["reactions_json"])
                except Exception:
                    continue
                if isinstance(parsed, list):
                    msg_sum = 0
                    for item in parsed:
                        if isinstance(item, dict):
                            try:
                                msg_sum += max(0, int(item.get("count") or 0))
                            except (TypeError, ValueError):
                                pass
                    react_totals[cid] = react_totals.get(cid, 0) + msg_sum

        out: list[dict[str, Any]] = []
        for row in chats_rows:
            cid = int(row["chat_id"])
            posts = int(row["total_posts"] or 0)
            avg_views = float(row["avg_views"] or 0.0)
            avg_forwards = float(row["avg_forwards"] or 0.0)
            avg_replies = float(row["avg_replies"] or 0.0)
            total_reacts = react_totals.get(cid, 0)
            avg_reactions = (total_reacts / posts) if posts > 0 else 0.0
            participants = row.get("participants_count")

            if avg_views > 0:
                er_percent = round(((avg_reactions + avg_forwards + avg_replies) / avg_views) * 100.0, 2)
            else:
                er_percent = 0.0

            if participants and int(participants) > 0 and avg_views > 0:
                err_percent: float | None = round((avg_views / int(participants)) * 100.0, 2)
            else:
                err_percent = None

            out.append(
                {
                    "chat_id": cid,
                    "title": row["title"],
                    "username": row["username"] or "",
                    "chat_type": row["chat_type"],
                    "participants_count": participants,
                    "total_posts": posts,
                    "posts_per_day": round(posts / days_int, 2),
                    "avg_views": round(avg_views, 1),
                    "avg_forwards": round(avg_forwards, 1),
                    "avg_replies": round(avg_replies, 1),
                    "avg_reactions": round(avg_reactions, 1),
                    "er_percent": er_percent,
                    "err_percent": err_percent,
                }
            )
        return out
