"""Full-parity Typer + Rich CLI for TeleHarvest (`tgscrape`)."""

from __future__ import annotations

import asyncio
import json
import threading
import time
import webbrowser
from typing import Optional

import qrcode
import typer
import uvicorn
from rich.console import Console
from rich.panel import Panel
from rich.table import Table

from .accounts import AccountManager
from .ai_engine import AIEngine
from .config import settings
from .credentials import CredentialError, parse_telegram_app
from .db import Database
from .exporter import Exporter
from .listener import LiveMonitor
from .public_scraper import PublicChannelScraper
from .scraper import TelegramScraper
from .security import SessionLockedError, mask_proxy_url

app = typer.Typer(
    name="tgscrape",
    help="TeleHarvest — Full-featured Telegram MTProto & Public Scraper Suite (Web UI + CLI).",
    no_args_is_help=True,
)
auth_app = typer.Typer(help="Manage Telegram MTProto accounts & login sessions.")
ai_app = typer.Typer(help="AI summarization, classification & Q&A over scraped data.")
app.add_typer(auth_app, name="auth")
app.add_typer(ai_app, name="ai")

console = Console()


def _run(coro):
    try:
        return asyncio.run(coro)
    except SessionLockedError:
        console.print(
            "[red]This Telegram account is in use by the running TeleHarvest server.[/red]\n"
            f"Use the web UI or the API at http://{settings.host}:{settings.port} for this, "
            "or stop the server and run the command again."
        )
        raise typer.Exit(1) from None


async def _ctx():
    db = Database(settings.db_path)
    await db.connect()
    settings.apply_runtime_settings(await db.get_all_settings())
    accounts = AccountManager(db, settings)
    scraper = TelegramScraper(db, accounts, settings)
    public = PublicChannelScraper(db, settings)
    ai = AIEngine(db, settings)
    exporter = Exporter(db, settings)
    return db, accounts, scraper, public, ai, exporter


def _print_json(data) -> None:
    print(json.dumps(data, ensure_ascii=False, indent=2, default=str))


@app.command()
def mcp() -> None:
    """Run the built-in Model Context Protocol (MCP) server over stdio for AI agents."""
    from .mcp_server import run_mcp_server

    run_mcp_server()


@app.command()
def inspect(
    target: str = typer.Argument(..., help="Telegram @username or t.me/... link to inspect without auth"),
    proxy: str = typer.Option("", "--proxy", help="Optional HTTP/SOCKS proxy URL"),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON for AI agents/scripts"),
) -> None:
    """Inspect a Telegram link without an account (detects public channel vs public group vs private)."""

    async def _do():
        db, _, _, pub, _, _ = await _ctx()
        try:
            res = await pub.inspect(target=target, proxy_url=proxy)
            if as_json:
                _print_json(res)
                return
            color = "green" if res.get("web_preview_available") else "yellow"
            console.print(
                Panel.fit(
                    f"[bold]{res['title']}[/bold] (@{res['username']})\n"
                    f"Kind: [bold]{res['kind']}[/bold]\n"
                    f"Web Preview (accountless): {'YES' if res.get('web_preview_available') else 'NO'}\n"
                    f"Members/Subscribers: {res.get('members_count') or '-'}\n\n"
                    f"{res['explanation']}",
                    title="Telegram Target Inspection",
                    border_style=color,
                )
            )
        finally:
            await db.close()

    _run(_do())


@app.command()
def start(
    host: str = typer.Option(settings.host, "--host", "-h", help="Bind host"),
    port: int = typer.Option(settings.port, "--port", "-p", help="Bind port"),
    no_browser: bool = typer.Option(False, "--no-browser", help="Do not auto-open the web browser"),
) -> None:
    """One-command launcher: starts the TeleHarvest Web Dashboard and opens your browser."""
    url = f"http://{host}:{port}"
    if not no_browser:
        def _open():
            time.sleep(1.2)
            try:
                webbrowser.open(url)
            except Exception:
                pass

        threading.Thread(target=_open, daemon=True).start()
    serve(host=host, port=port, reload=False)


@app.command()
def serve(
    host: str = typer.Option(settings.host, "--host", "-h", help="Bind host"),
    port: int = typer.Option(settings.port, "--port", "-p", help="Bind port"),
    reload: bool = typer.Option(False, "--reload", help="Auto-reload on code changes"),
) -> None:
    """Start the TeleHarvest Web Dashboard + REST/WebSocket API + Scheduler."""
    auth_note = "ENABLED (Bearer token)" if (settings.api_token or "").strip() else "DISABLED (loopback only recommended)"
    console.print(
        Panel.fit(
            f"[bold cyan]TeleHarvest Web Dashboard[/bold cyan]\n"
            f"URL: [bold green]http://{host}:{port}[/bold green]\n"
            f"API Docs: http://{host}:{port}/docs\n"
            f"API Auth: {auth_note}\n"
            f"Data Dir: {settings.resolved_data_dir()}",
            border_style="cyan",
        )
    )
    uvicorn.run("tgscrape.api:app", host=host, port=port, reload=reload, log_level="info")


# ----------------------------------------------------------------------
# Auth Commands
# ----------------------------------------------------------------------
@auth_app.command("add")
def auth_add(
    name: str = typer.Option(..., prompt="Account label (e.g. main)"),
    api_id: Optional[int] = typer.Option(None, help="Telegram api_id (default: the saved app or TG_API_ID)"),
    api_hash: Optional[str] = typer.Option(None, help="Telegram api_hash (default: the saved app or TG_API_HASH)"),
    phone: str = typer.Option("", prompt="Phone with country code (+90...) [blank for QR]"),
    proxy: str = typer.Option("", help="Optional proxy URL (socks5://user:pass@host:port)"),
) -> None:
    """Register and authorize a Telegram MTProto account interactively."""

    async def _do():
        db, accounts, *_ = await _ctx()
        try:
            app_id, app_hash = api_id, api_hash
            if not (app_id and app_hash):
                saved = settings.telegram_app()
                if saved:
                    app_id, app_hash = saved
                    console.print(f"[dim]Using saved Telegram app (api_id {app_id}).[/dim]")
                else:
                    console.print(
                        "Open https://my.telegram.org/apps, sign in, create an app if needed, then copy the page "
                        "(or just the api_id and api_hash) and paste it below. Finish with an empty line."
                    )
                    lines: list[str] = []
                    while True:
                        line = input()
                        if not line.strip():
                            break
                        lines.append(line)
                    try:
                        parsed = parse_telegram_app("\n".join(lines))
                    except CredentialError as exc:
                        console.print(f"[red]{exc}[/red]")
                        raise typer.Exit(code=1) from exc
                    app_id, app_hash = parsed.api_id, parsed.api_hash
                    await db.set_settings({"tg_api_id": app_id, "tg_api_hash": app_hash})
                    console.print(f"[green]Saved Telegram app (api_id {app_id}); later accounts reuse it.[/green]")
            acc = await accounts.create_account(
                name=name, api_id=app_id, api_hash=app_hash, phone=phone, proxy_url=proxy, is_default=True
            )
            aid = int(acc["id"])
            if phone.strip():
                res = await accounts.start_phone_login(aid, phone.strip())
                console.print(f"[cyan]{res['message']}[/cyan]")
                if res["status"] != "authorized":
                    code = typer.prompt("Enter Telegram login code")
                    v = await accounts.complete_phone_login(aid, code=code)
                    if v["status"] == "needs_password":
                        pw = typer.prompt("Enter 2FA cloud password", hide_input=True)
                        v = await accounts.complete_phone_login(aid, password=pw)
                    console.print(f"[bold green]{v['status']}:[/bold green] {v.get('message', '')}")
            else:
                qr = await accounts.start_qr_login(aid)
                if qr.get("status") == "authorized":
                    console.print("[bold green]Account is already authorized![/bold green]")
                    return
                qr_url = qr.get("qr_url", "")
                console.print(
                    "[cyan]Open Telegram > Settings > Devices > Link Desktop Device and scan this QR code:[/cyan]"
                )
                if qr_url:
                    qr_obj = qrcode.QRCode(border=1)
                    qr_obj.add_data(qr_url)
                    qr_obj.make(fit=True)
                    qr_obj.print_ascii(invert=True)
                    console.print(f"[dim]QR URL: {qr_url}[/dim]")
                for _ in range(60):
                    await asyncio.sleep(2)
                    st = await accounts.get_qr_status(aid)
                    if st["status"] == "authorized":
                        console.print("[bold green]QR login authorized![/bold green]")
                        break
                    if st["status"] == "needs_password":
                        pw = typer.prompt("Enter 2FA cloud password", hide_input=True)
                        r2 = await accounts.complete_qr_2fa(aid, pw)
                        console.print(f"[bold green]{r2['status']}:[/bold green] {r2.get('message', '')}")
                        break
                    if st["status"] in ("expired", "error"):
                        console.print(f"[red]{st.get('error') or st['status']}[/red]")
                        break
        finally:
            await accounts.disconnect_all()
            await db.close()

    _run(_do())


@auth_app.command("list")
def auth_list() -> None:
    """List configured Telegram accounts."""

    async def _do():
        db, accounts, *_ = await _ctx()
        try:
            rows = await db.list_accounts()
            table = Table(title="Telegram Accounts")
            for col in ("ID", "Name", "Phone", "Username", "Status", "Proxy", "Default"):
                table.add_column(col)
            for r in rows:
                table.add_row(
                    str(r["id"]),
                    r["name"],
                    r["phone"],
                    r["username"],
                    r["status"],
                    mask_proxy_url(r["proxy_url"]) or "-",
                    "YES" if r["is_default"] else "",
                )
            console.print(table)
        finally:
            await db.close()

    _run(_do())


@auth_app.command("delete")
def auth_delete(
    account_id: int = typer.Argument(..., help="Numeric account ID to delete"),
    keep_session: bool = typer.Option(False, "--keep-session", help="Keep local .session file on disk"),
) -> None:
    """Delete a configured Telegram account and remove its local session file."""

    async def _do():
        db, accounts, *_ = await _ctx()
        try:
            acc = await db.get_account(account_id)
            if not acc:
                console.print(f"[red]Account #{account_id} not found.[/red]")
                raise typer.Exit(code=1)
            await accounts.delete_account(account_id, remove_session=not keep_session)
            console.print(f"[bold green]Deleted account #{account_id} ({acc['name']}).[/bold green]")
        finally:
            await db.close()

    _run(_do())


@auth_app.command("export-string")
def auth_export_string(
    account_id: int = typer.Argument(..., help="Numeric account ID to export"),
) -> None:
    """Export a portable Telethon StringSession for a configured account."""

    async def _do():
        db, accounts, *_ = await _ctx()
        try:
            session_str = await accounts.export_string_session(account_id)
            console.print(
                Panel(
                    session_str,
                    title=f"Telethon StringSession (Account #{account_id})",
                    border_style="yellow",
                )
            )
            console.print("[dim]Keep this StringSession secret — anyone with it can access the account.[/dim]")
        except Exception as exc:
            console.print(f"[red]Export failed:[/red] {exc}")
            raise typer.Exit(code=1)
        finally:
            await db.close()

    _run(_do())


# ----------------------------------------------------------------------
# Scraping & Inspection Commands
# ----------------------------------------------------------------------
@app.command()
def chats(
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON for AI agents/scripts"),
) -> None:
    """List all tracked Telegram chats/channels in the local database."""

    async def _do():
        db, *_ = await _ctx()
        try:
            rows = await db.list_chats()
            if as_json:
                _print_json({"count": len(rows), "chats": rows})
                return
            table = Table(title=f"Tracked Telegram Chats ({len(rows)})")
            for col in ("ID", "Type", "Title", "Username", "Messages", "Members", "Media", "Live"):
                table.add_column(col)
            for c in rows:
                table.add_row(
                    str(c["id"]),
                    str(c.get("chat_type") or "-"),
                    str(c.get("title") or "")[:40],
                    f"@{c['username']}" if c.get("username") else "-",
                    str(c.get("message_count") or 0),
                    str(c.get("scraped_members_count") or 0),
                    str(c.get("media_count") or 0),
                    "ON" if c.get("monitor_live") else "-",
                )
            console.print(table)
        finally:
            await db.close()

    _run(_do())


@app.command()
def jobs(
    limit: int = typer.Option(30, "--limit", "-n", help="Max recent jobs to display"),
) -> None:
    """List recent background scraping and AI jobs."""

    async def _do():
        db, *_ = await _ctx()
        try:
            rows = await db.list_jobs(limit=limit)
            table = Table(title=f"Recent Jobs ({len(rows)})")
            for col in ("ID", "Type", "Status", "Chat", "Saved", "Media", "Errors", "Message"):
                table.add_column(col)
            for j in rows:
                table.add_row(
                    str(j["id"]),
                    str(j.get("job_type") or ""),
                    str(j.get("status") or ""),
                    str(j.get("chat_title") or j.get("chat_id") or "-")[:28],
                    str(j.get("items_saved") or 0),
                    str(j.get("media_downloaded") or 0),
                    str(j.get("errors_count") or 0),
                    str(j.get("message") or "")[:45],
                )
            console.print(table)
        finally:
            await db.close()

    _run(_do())


@app.command()
def dialogs(
    account_id: Optional[int] = typer.Option(None, "--account-id", "-a"),
    limit: int = typer.Option(100, "--limit", "-n"),
) -> None:
    """List all joined channels, supergroups, groups, and chats."""

    async def _do():
        db, accounts, *_ = await _ctx()
        try:
            items = await accounts.list_dialogs(account_id=account_id, limit=limit)
            table = Table(title=f"Joined Telegram Dialogs ({len(items)})")
            for col in ("ID", "Type", "Title", "Username", "Members", "Forum"):
                table.add_column(col)
            for d in items:
                table.add_row(
                    str(d["id"]),
                    d["chat_type"],
                    d["title"][:45],
                    f"@{d['username']}" if d["username"] else "-",
                    str(d["participants_count"] or "-"),
                    "YES" if d["is_forum"] else "",
                )
            console.print(table)
        finally:
            await accounts.disconnect_all()
            await db.close()

    _run(_do())


@app.command()
def public(
    target: str = typer.Argument(..., help="Public channel @username or t.me/channel link (no API keys needed!)"),
    limit: int = typer.Option(200, "--limit", "-n", help="Max posts to scrape"),
    media: bool = typer.Option(False, "--media", "-m", help="Download photos/videos directly"),
    resume_backfill: bool = typer.Option(
        False, "--resume-backfill", help="Resume backward history backfill from oldest scraped post"
    ),
    proxy: str = typer.Option("", "--proxy", help="Optional HTTP/SOCKS proxy URL"),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON for AI agents/scripts"),
) -> None:
    """Zero-auth public Telegram channel scraper via t.me/s/{username}."""

    async def _do():
        db, _, _, pub, _, _ = await _ctx()
        try:
            async def prog(cur, tot, msg):
                if not as_json:
                    console.print(f"[dim]{msg}[/dim]")

            res = await pub.scrape(
                target=target,
                limit=limit,
                download_media=media,
                resume_backfill=resume_backfill,
                proxy_url=proxy,
                on_progress=prog,
            )
            if as_json:
                _print_json(res)
            else:
                console.print(
                    Panel.fit(
                        f"[bold green]Public Scrape Complete[/bold green]\n"
                        f"Channel: {res['title']} (@{res['username']})\n"
                        f"Chat ID: {res['chat_id']}\n"
                        f"Messages Saved: {res['messages_saved']}\n"
                        f"Media Downloaded: {res['media_downloaded']}",
                        border_style="green",
                    )
                )
        finally:
            await db.close()

    _run(_do())


@app.command()
def scrape(
    target: str = typer.Argument(..., help="@username, t.me link, invite link, or numeric chat ID"),
    limit: int = typer.Option(500, "--limit", "-n"),
    incremental: bool = typer.Option(False, "--incremental", "-i", help="Only fetch messages newer than last sync"),
    resume_backfill: bool = typer.Option(
        False, "--resume-backfill", help="Resume backward history backfill from oldest scraped message"
    ),
    comments: bool = typer.Option(False, "--comments", "-c", help="Also scrape channel post comments"),
    media: bool = typer.Option(False, "--media", "-m", help="Download message media with SHA-256 dedup"),
    media_types: Optional[str] = typer.Option(
        None,
        "--media-types",
        help="Comma-separated media types to download (photo,video,video_note,document,audio,voice,animation,sticker)",
    ),
    max_media_mb: Optional[int] = typer.Option(None, "--max-media-mb", help="Max media file size in MB"),
    no_harvest_senders: bool = typer.Option(
        False, "--no-harvest-senders", help="Skip saving message senders into the users table"
    ),
    date_from: Optional[str] = typer.Option(None, "--from", help="ISO start date (YYYY-MM-DD)"),
    date_to: Optional[str] = typer.Option(None, "--to", help="ISO end date (YYYY-MM-DD)"),
    topic_id: Optional[int] = typer.Option(None, "--topic-id", help="Forum topic ID"),
    account_id: Optional[int] = typer.Option(None, "--account-id", "-a"),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON for AI agents/scripts"),
) -> None:
    """Scrape messages, replies, comments, and media from any public or private chat via MTProto."""

    parsed_media_types = [m.strip() for m in media_types.split(",") if m.strip()] if media_types else None

    async def _do():
        db, accounts, scraper, *_ = await _ctx()
        try:
            chat = await scraper.resolve_target(target, account_id=account_id)
            if not as_json:
                console.print(f"[cyan]Resolved target:[/cyan] {chat['title']} (id={chat['id']}, type={chat['chat_type']})")

            async def prog(cur, tot, msg):
                if not as_json:
                    console.print(f"[dim]{msg}[/dim]")

            res = await scraper.scrape_messages(
                chat_id=int(chat["id"]),
                account_id=account_id,
                limit=limit,
                incremental=incremental,
                resume_backfill=resume_backfill,
                date_from=date_from,
                date_to=date_to,
                topic_id=topic_id,
                include_comments=comments,
                download_media=media,
                media_types=parsed_media_types,
                max_media_mb=max_media_mb,
                harvest_senders=not no_harvest_senders,
                on_progress=prog,
            )
            if as_json:
                _print_json(res)
            else:
                console.print(Panel.fit(str(res), title="Scrape Complete", border_style="green"))
        finally:
            await accounts.disconnect_all()
            await db.close()

    _run(_do())


@app.command("media-retry")
def media_retry(
    chat_id: Optional[int] = typer.Option(None, "--chat-id", "-c", help="Optional chat ID to limit backfill"),
    limit: int = typer.Option(200, "--limit", "-n", help="Max undownloaded media items to fetch"),
    account_id: Optional[int] = typer.Option(None, "--account-id", "-a", help="Optional account ID"),
    media_types: Optional[str] = typer.Option(None, "--media-types", help="Comma-separated media types filter"),
    max_media_mb: Optional[int] = typer.Option(None, "--max-media-mb", help="Max media file size in MB"),
) -> None:
    """Batch-download previously un-downloaded media files via MTProto."""

    parsed_media_types = [m.strip() for m in media_types.split(",") if m.strip()] if media_types else None

    async def _do():
        db, accounts, scraper, *_ = await _ctx()
        try:
            async def prog(cur, tot, msg):
                console.print(f"[dim]{msg}[/dim]")

            res = await scraper.download_missing_media(
                chat_id=chat_id,
                account_id=account_id,
                media_types=parsed_media_types,
                max_media_mb=max_media_mb,
                limit=limit,
                on_progress=prog,
            )
            console.print(Panel.fit(str(res), title="Media Retry Complete", border_style="green"))
        finally:
            await accounts.disconnect_all()
            await db.close()

    _run(_do())


@app.command()
def members(
    target: str = typer.Argument(..., help="Group @username, link, or numeric ID"),
    limit: int = typer.Option(5000, "--limit", "-n"),
    aggressive: bool = typer.Option(False, "--aggressive", help="Prefix a-z/0-9 search to bypass 10k cap (HIGH RISK)"),
    confirm_danger: bool = typer.Option(
        False,
        "--confirm-danger",
        help="Explicitly confirm Telegram ban/freeze risk (required with --aggressive)",
    ),
    bio: bool = typer.Option(False, "--bio", help="Also fetch user bios (slower, throttled)"),
    avatars: bool = typer.Option(False, "--avatars", help="Download user profile photos"),
    account_id: Optional[int] = typer.Option(None, "--account-id", "-a"),
) -> None:
    """Harvest group members, admins, and sender profiles."""
    if aggressive and not confirm_danger:
        console.print(
            Panel.fit(
                "[bold red]HIGH TELEGRAM ACCOUNT BAN / FREEZE RISK[/bold red]\n"
                "Aggressive a-z/0-9 member scraping issues repeated GetParticipants prefix queries.\n"
                "Re-run with [bold]--confirm-danger[/bold] to explicitly opt in.",
                border_style="red",
            )
        )
        raise typer.Exit(code=1)

    async def _do():
        db, accounts, scraper, *_ = await _ctx()
        try:
            chat = await scraper.resolve_target(target, account_id=account_id)

            async def prog(cur, tot, msg):
                console.print(f"[dim]{msg}[/dim]")

            res = await scraper.scrape_members(
                chat_id=int(chat["id"]),
                account_id=account_id,
                limit=limit,
                aggressive=aggressive,
                confirm_danger=confirm_danger,
                fetch_bio=bio,
                download_avatars=avatars,
                on_progress=prog,
            )
            console.print(Panel.fit(str(res), title="Member Harvest Complete", border_style="green"))
        finally:
            await accounts.disconnect_all()
            await db.close()

    _run(_do())


@app.command()
def listen(
    all_chats: bool = typer.Option(False, "--all-chats", help="Monitor ALL joined chats instead of only flagged ones"),
) -> None:
    """Run live real-time Telegram listener in foreground (tracks new/edited/deleted + fires alert rules)."""

    async def _do():
        db, accounts, *_ = await _ctx()

        async def printer(ev):
            t = ev.get("type")
            if t in ("new_message", "message_edited"):
                m = ev["message"]
                tag = "[yellow]EDIT[/yellow]" if t == "message_edited" else "[green]NEW[/green]"
                console.print(f"{tag} [bold]{ev['chat_title']}[/bold] #{m['msg_id']}: {(m.get('text') or '')[:140]}")
            elif t == "message_deleted":
                console.print(f"[red]DELETED[/red] chat={ev['chat_id']} ids={ev['msg_ids']}")
            elif t == "alert_triggered":
                a = ev["alert"]
                console.print(
                    f"[bold magenta]ALERT [{a['rule_name']}][/bold magenta] {a['chat_title']} #{a['msg_id']} ({a['matched_term']})"
                )

        mon = LiveMonitor(db, accounts, settings, broadcast=printer)
        try:
            st = await mon.start(listen_all_chats=all_chats)
            console.print(f"[bold cyan]Live Monitor active[/bold cyan]: {st} — Press Ctrl+C to stop.")
            while True:
                await asyncio.sleep(1)
        except KeyboardInterrupt:
            pass
        finally:
            await mon.stop()
            await accounts.disconnect_all()
            await db.close()

    _run(_do())


# ----------------------------------------------------------------------
# Search, Export, Stats & AI Commands
# ----------------------------------------------------------------------
@app.command()
def search(
    query: str = typer.Argument(..., help="Full-text search query (SQLite FTS5)"),
    chat_id: Optional[int] = typer.Option(None, "--chat-id", "-c"),
    limit: int = typer.Option(25, "--limit", "-n"),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON for AI agents/scripts"),
) -> None:
    """Search across all scraped messages using SQLite FTS5."""

    async def _do():
        db, *_ = await _ctx()
        try:
            items, total = await db.search_messages(q=query, chat_id=chat_id, limit=limit)
            if as_json:
                _print_json({"query": query, "total": total, "count": len(items), "messages": items})
                return
            table = Table(title=f"Search '{query}' — showing {len(items)} of {total}")
            for col in ("Chat", "ID", "Date", "Sender", "Views", "Excerpt"):
                table.add_column(col)
            for m in items:
                table.add_row(
                    (m.get("chat_title") or str(m["chat_id"]))[:22],
                    str(m["msg_id"]),
                    (m.get("date") or "")[:16],
                    (m.get("sender_name") or m.get("sender_username") or "-")[:18],
                    str(m.get("views") or 0),
                    (m.get("text") or "").replace("\n", " ")[:75],
                )
            console.print(table)
        finally:
            await db.close()

    _run(_do())


@app.command()
def export(
    fmt: str = typer.Argument(
        "json",
        help="Format: json, jsonl, csv, xlsx, html, markdown, sqlite, members_csv, members_json",
    ),
    chat_id: Optional[int] = typer.Option(None, "--chat-id", "-c"),
    query: str = typer.Option("", "--query", "-q"),
    date_from: str = typer.Option("", "--from"),
    date_to: str = typer.Option("", "--to"),
    limit: int = typer.Option(50000, "--limit", "-n", help="Max records to export"),
    no_members: bool = typer.Option(False, "--no-members", help="Exclude members data from export"),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON for AI agents/scripts"),
) -> None:
    """Export scraped data to JSON, JSONL, CSV, Excel (.xlsx), HTML Archive, Markdown, SQLite, or Members CSV/JSON."""

    async def _do():
        db, _, _, _, _, exporter = await _ctx()
        try:
            meta = await exporter.export(
                fmt=fmt,
                chat_id=chat_id,
                q=query,
                date_from=date_from,
                date_to=date_to,
                limit=limit,
                include_members=not no_members,
            )
            if as_json:
                _print_json(meta)
            else:
                console.print(
                    Panel.fit(
                        f"Saved: [bold green]{meta['file_path']}[/bold green]\n"
                        f"Size: {meta['size_bytes']:,} bytes\n"
                        f"Messages: {meta['messages_exported']} | Members: {meta['members_exported']}",
                        title=f"Export ({fmt.upper()})",
                    )
                )
        finally:
            await db.close()

    _run(_do())


@app.command()
def stats(
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON for AI agents/scripts"),
) -> None:
    """Display database overview statistics."""

    async def _do():
        db, *_ = await _ctx()
        try:
            st = await db.get_overview_stats()
            if as_json:
                _print_json(st)
                return
            table = Table(title="TeleHarvest Database Stats")
            table.add_column("Metric", style="cyan")
            table.add_column("Value", style="bold")
            for k, v in st.items():
                table.add_row(k, f"{v:,}" if isinstance(v, int) else str(v))
            console.print(table)
        finally:
            await db.close()

    _run(_do())


@ai_app.command("digest")
def ai_digest_cmd(
    chat_id: Optional[int] = typer.Option(None, "--chat-id", "-c"),
    date_from: str = typer.Option("", "--from", help="ISO start date (YYYY-MM-DD)"),
    date_to: str = typer.Option("", "--to", help="ISO end date (YYYY-MM-DD)"),
    limit: int = typer.Option(150, "--limit", "-n"),
    language: str = typer.Option("Turkish", "--lang"),
    focus: str = typer.Option("", "--focus"),
    provider: Optional[str] = typer.Option(None, "--provider"),
    model: Optional[str] = typer.Option(None, "--model", help="Override AI model name"),
) -> None:
    """Generate an AI executive digest of scraped messages."""

    async def _do():
        db, _, _, _, ai, _ = await _ctx()
        try:
            rep = await ai.generate_digest(
                chat_id=chat_id,
                date_from=date_from,
                date_to=date_to,
                limit=limit,
                language=language,
                custom_focus=focus,
                provider=provider,
                model=model,
            )
            console.print(
                Panel(rep["content"], title=f"{rep['title']} ({rep['provider']}/{rep['model']})", border_style="magenta")
            )
        finally:
            await db.close()

    _run(_do())


@ai_app.command("classify")
def ai_classify_cmd(
    chat_id: Optional[int] = typer.Option(None, "--chat-id", "-c"),
    limit: int = typer.Option(40, "--limit", "-n"),
    categories: str = typer.Option("", "--categories", help="Comma-separated preferred categories"),
    reclassify: bool = typer.Option(False, "--reclassify", help="Re-classify already classified messages too"),
    provider: Optional[str] = typer.Option(None, "--provider"),
    model: Optional[str] = typer.Option(None, "--model", help="Override AI model name"),
) -> None:
    """Auto-tag and classify scraped messages with AI."""

    async def _do():
        db, _, _, _, ai, _ = await _ctx()
        try:
            res = await ai.classify_messages(
                chat_id=chat_id,
                limit=limit,
                only_unclassified=not reclassify,
                custom_categories=categories,
                provider=provider,
                model=model,
            )
            console.print(res)
        finally:
            await db.close()

    _run(_do())


@ai_app.command("ask")
def ai_ask_cmd(
    question: str = typer.Argument(..., help="Question to answer from scraped Telegram messages"),
    chat_id: Optional[int] = typer.Option(None, "--chat-id", "-c"),
    language: str = typer.Option("Turkish", "--lang"),
    provider: Optional[str] = typer.Option(None, "--provider"),
    model: Optional[str] = typer.Option(None, "--model", help="Override AI model name"),
) -> None:
    """Ask a natural-language question over scraped messages with citations."""

    async def _do():
        db, _, _, _, ai, _ = await _ctx()
        try:
            rep = await ai.ask_question(
                question=question,
                chat_id=chat_id,
                language=language,
                provider=provider,
                model=model,
            )
            console.print(Panel(rep["content"], title=f"Q&A ({rep['provider']}/{rep['model']})", border_style="cyan"))
        finally:
            await db.close()

    _run(_do())


@app.command()
def discover(
    target: str = typer.Argument(..., help="Seed channel @username or t.me link"),
    depth: int = typer.Option(1, "--depth", "-d", help="Recommendation hops (1 or 2)"),
    max_channels: int = typer.Option(30, "--limit", "-n"),
    account_id: Optional[int] = typer.Option(None, "--account-id", "-a"),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON"),
) -> None:
    """Discover similar channels via Telegram recommendations & forward edges (requires MTProto)."""

    async def _do():
        db, accounts, scraper, *_ = await _ctx()
        try:
            res = await scraper.discover_similar_channels(
                target=target,
                account_id=account_id,
                depth=depth,
                max_channels=max_channels,
            )
            if as_json:
                _print_json(res)
                return
            table = Table(title=f"Similar Channels for {res['seed']['title']} ({len(res['recommendations'])})")
            for col in ("Username", "Title", "Members", "Hop", "Verified"):
                table.add_column(col)
            for c in res["recommendations"]:
                table.add_row(
                    f"@{c['username']}" if c.get("username") else str(c["id"]),
                    (c.get("title") or "")[:40],
                    str(c.get("participants_count") or "-"),
                    str(c.get("hop") or 1),
                    "YES" if c.get("is_verified") else "",
                )
            console.print(table)
        finally:
            await accounts.disconnect_all()
            await db.close()

    _run(_do())


@app.command("global-search")
def global_search_cmd(
    query: str = typer.Argument(..., help="Global Telegram search query"),
    search_type: str = typer.Option("channels", "--type", "-t", help="channels or messages"),
    limit: int = typer.Option(25, "--limit", "-n"),
    account_id: Optional[int] = typer.Option(None, "--account-id", "-a"),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON"),
) -> None:
    """Search Telegram globally for public channels or messages (requires MTProto)."""

    async def _do():
        db, accounts, scraper, *_ = await _ctx()
        try:
            res = await scraper.global_search(
                query=query, account_id=account_id, search_type=search_type, limit=limit
            )
            if as_json:
                _print_json(res)
                return
            console.print(Panel.fit(_print_json(res) or "", title=f"Global Search ({search_type})"))
        finally:
            await accounts.disconnect_all()
            await db.close()

    _run(_do())


@app.command()
def stories(
    target: str = typer.Argument(..., help="Target @username, t.me link, or chat ID"),
    no_media: bool = typer.Option(False, "--no-media", help="Skip downloading story photos/videos"),
    account_id: Optional[int] = typer.Option(None, "--account-id", "-a"),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON"),
) -> None:
    """Archive active ephemeral Telegram Stories for a channel or user (requires MTProto)."""

    async def _do():
        db, accounts, scraper, *_ = await _ctx()
        try:
            chat = await scraper.resolve_target(target, account_id=account_id, download_avatar=False)
            res = await scraper.scrape_stories(
                chat_id=int(chat["id"]), account_id=account_id, download_media=not no_media
            )
            if as_json:
                _print_json(res)
            else:
                console.print(Panel.fit(str(res), title="Stories Archived", border_style="green"))
        finally:
            await accounts.disconnect_all()
            await db.close()

    _run(_do())


@app.command("bi-stats")
def bi_stats_cmd(
    chat_id: Optional[int] = typer.Option(None, "--chat-id", "-c"),
    days: int = typer.Option(30, "--days", "-d"),
    as_json: bool = typer.Option(False, "--json", help="Emit machine-readable JSON"),
) -> None:
    """Display computed BI metrics (ER %, ERR %, avg views, posts/day) per channel."""

    async def _do():
        db, *_ = await _ctx()
        try:
            items = await db.get_channel_bi_metrics(chat_id=chat_id, days=days)
            if as_json:
                _print_json({"items": items})
                return
            table = Table(title=f"Channel BI Metrics (Last {days}d)")
            for col in ("Chat", "Posts", "Posts/Day", "Avg Views", "ER %", "ERR %"):
                table.add_column(col)
            for m in items:
                table.add_row(
                    (m.get("title") or str(m["chat_id"]))[:32],
                    str(m["total_posts"]),
                    str(m["posts_per_day"]),
                    str(m["avg_views"]),
                    f"{m['er_percent']}%",
                    f"{m['err_percent']}%" if m["err_percent"] is not None else "-",
                )
            console.print(table)
        finally:
            await db.close()

    _run(_do())


@ai_app.command("ocr")
def ai_ocr_cmd(
    chat_id: Optional[int] = typer.Option(None, "--chat-id", "-c"),
    limit: int = typer.Option(25, "--limit", "-n"),
) -> None:
    """Extract text from downloaded photo media via Gemini Vision OCR and index into FTS5."""

    async def _do():
        db, _, _, _, ai, _ = await _ctx()
        try:
            _print_json(await ai.ocr_media(chat_id=chat_id, limit=limit))
        finally:
            await db.close()

    _run(_do())


@ai_app.command("transcribe")
def ai_transcribe_cmd(
    chat_id: Optional[int] = typer.Option(None, "--chat-id", "-c"),
    limit: int = typer.Option(20, "--limit", "-n"),
) -> None:
    """Transcribe downloaded voice/audio/video_note files via Gemini 3.5 Transcribe into FTS5."""

    async def _do():
        db, _, _, _, ai, _ = await _ctx()
        try:
            _print_json(await ai.transcribe_media(chat_id=chat_id, limit=limit))
        finally:
            await db.close()

    _run(_do())


@ai_app.command("translate")
def ai_translate_cmd(
    chat_id: Optional[int] = typer.Option(None, "--chat-id", "-c"),
    lang: str = typer.Option("Turkish", "--lang"),
    limit: int = typer.Option(40, "--limit", "-n"),
    provider: Optional[str] = typer.Option(None, "--provider"),
) -> None:
    """Auto-detect source language and translate scraped messages."""

    async def _do():
        db, _, _, _, ai, _ = await _ctx()
        try:
            _print_json(await ai.translate_messages(chat_id=chat_id, target_lang=lang, limit=limit, provider=provider))
        finally:
            await db.close()

    _run(_do())


@ai_app.command("embed")
def ai_embed_cmd(
    chat_id: Optional[int] = typer.Option(None, "--chat-id", "-c"),
    limit: int = typer.Option(200, "--limit", "-n"),
) -> None:
    """Build Gemini vector embeddings for hybrid semantic search."""

    async def _do():
        db, _, _, _, ai, _ = await _ctx()
        try:
            _print_json(await ai.index_embeddings(chat_id=chat_id, limit=limit))
        finally:
            await db.close()

    _run(_do())


@ai_app.command("semantic-search")
def ai_semantic_search_cmd(
    query: str = typer.Argument(..., help="Natural language semantic + keyword query"),
    chat_id: Optional[int] = typer.Option(None, "--chat-id", "-c"),
    limit: int = typer.Option(20, "--limit", "-n"),
    as_json: bool = typer.Option(True, "--json/--no-json", help="Output JSON (default; accepted for agent compatibility)"),
) -> None:
    """Hybrid semantic + FTS5 search over scraped messages."""

    async def _do():
        db, _, _, _, ai, _ = await _ctx()
        try:
            _print_json(await ai.semantic_search(query=query, chat_id=chat_id, limit=limit))
        finally:
            await db.close()

    _run(_do())


if __name__ == "__main__":
    app()
