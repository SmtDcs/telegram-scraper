"""Member limit counts admins, and the CLI explains a session held by the running server."""

from __future__ import annotations

from pathlib import Path

import pytest
from telethon.tl.types import User
from typer.testing import CliRunner

import tgscrape.cli as cli_mod
from tgscrape.accounts import AccountManager
from tgscrape.config import Settings
from tgscrape.db import Database
from tgscrape.scraper import TelegramScraper
from tgscrape.security import SessionLock, SessionLockedError


class _FakeClient:
    def __init__(self, admins: int, members: int):
        self.admins = [User(id=1000 + i, first_name=f"admin{i}") for i in range(admins)]
        self.members = [User(id=2000 + i, first_name=f"member{i}") for i in range(members)]

    async def iter_participants(self, entity, filter=None, search="", limit=None):
        users = self.admins if filter is not None else self.members
        for u in users[:limit] if limit else users:
            yield u


@pytest.mark.asyncio
@pytest.mark.parametrize("admins,members,limit,expected", [(17, 50, 10, 10), (3, 50, 10, 10), (2, 4, 10, 6)])
async def test_member_limit_includes_admins(tmp_path: Path, admins: int, members: int, limit: int, expected: int):
    cfg = Settings(DATA_DIR=tmp_path)
    db = Database(cfg.db_path)
    await db.connect()
    try:
        await db.upsert_chat({"id": -1001965427289, "title": "Grup", "chat_type": "supergroup"})
        mgr = AccountManager(db, cfg)
        client = _FakeClient(admins, members)

        async def get_client(aid, require_authorized=True):
            return client, {"id": 1}

        async def resolve(*a, **k):
            return object()

        mgr.get_client = get_client  # type: ignore[method-assign]
        scraper = TelegramScraper(db, mgr, cfg)
        scraper._resolve_input_peer = resolve  # type: ignore[method-assign]
        progress: list[tuple[int, int]] = []

        async def on_progress(cur, total, *_):
            progress.append((cur, total))

        result = await scraper.scrape_members(chat_id=-1001965427289, limit=limit, on_progress=on_progress)
        assert result["members_saved"] == expected
        assert all(cur <= total for cur, total in progress), progress
    finally:
        await db.close()


def test_cli_reports_locked_session_without_traceback(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    session = tmp_path / "acc_1_test.session"
    holder = SessionLock()
    holder.acquire(session)
    try:
        with pytest.raises(SessionLockedError):
            SessionLock().acquire(session)

        async def locked(*a, **k):
            SessionLock().acquire(session)

        async def fake_ctx():
            class _Acc:
                list_dialogs = staticmethod(locked)

                async def disconnect_all(self):
                    pass

            class _Db:
                async def close(self):
                    pass

            return _Db(), _Acc()

        monkeypatch.setattr(cli_mod, "_ctx", fake_ctx)
        result = CliRunner().invoke(cli_mod.app, ["dialogs"])
        assert result.exit_code == 1
        assert "in use by the running TeleHarvest server" in result.output
        assert "Traceback" not in result.output
    finally:
        holder.release_all()


@pytest.mark.asyncio
async def test_public_media_gets_mime_type_and_old_rows_are_backfilled(tmp_path: Path):
    from tgscrape.public_scraper import _guess_mime

    assert (_guess_mime("5_photo.jpg"), _guess_mime("5_video.mp4"), _guess_mime("5_voice.ogg")) == (
        "image/jpeg",
        "video/mp4",
        "audio/ogg",
    )
    assert _guess_mime("5_document.bin") == ""

    cfg = Settings(DATA_DIR=tmp_path)
    db = Database(cfg.db_path)
    await db.connect()
    await db.upsert_chat({"id": -1003, "title": "Kanal"})
    for name in ("1_photo.jpg", "2_video.mp4", "3_document.bin"):
        await db.upsert_media({"chat_id": -1003, "msg_id": int(name[0]), "media_type": "x", "file_name": name, "remote_url": f"https://x/{name}"})
    await db.close()

    db = Database(cfg.db_path)
    await db.connect()
    async with db.conn.execute("SELECT file_name, mime_type FROM media_files ORDER BY file_name") as cur:
        rows = [tuple(r) for r in await cur.fetchall()]
    await db.close()
    assert rows == [("1_photo.jpg", "image/jpeg"), ("2_video.mp4", "video/mp4"), ("3_document.bin", "")]
