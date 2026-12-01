"""Zero-auth public Telegram channel scraper using https://t.me/s/{username}."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import mimetypes
import os
import random
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Coroutine

import httpx
from bs4 import BeautifulSoup, Tag

from .config import Settings
from .db import Database
from .security import extract_text_entities, sanitize_filename, sha256_file

logger = logging.getLogger("tgscrape.public_scraper")


class _UserCancelled(Exception):
    """User-requested cancel (cancel_event). Distinct from asyncio.CancelledError so real task cancellation propagates."""


BG_URL_RE = re.compile(r"url\(['\"]?(https?://[^'\")]+)['\"]?\)")
VIEWS_RE = re.compile(r"([\d.,]+)\s*([KMB])?", re.IGNORECASE)
COMMA_THOUSANDS_RE = re.compile(r"^\d{1,3}(?:,\d{3})+$")
DOT_THOUSANDS_RE = re.compile(r"^\d{1,3}(?:\.\d{3}){2,}$")

RETRYABLE_STATUS_CODES = {429, 502, 503, 504}
MAX_PAGE_RETRIES = 4

# Limit concurrent public t.me/s/ scrapes from a single IP to avoid HTTP 429/IP blocks.
_PUBLIC_SCRAPE_SEMAPHORE = asyncio.Semaphore(2)


def parse_compact_number(raw: str | None) -> int:
    """Parse compact or comma-separated Telegram counts (e.g. '1,234', '1.2K', '42,5K', '1.2M')."""
    if not raw:
        return 0
    s = raw.strip().upper().replace("\xa0", "").replace("\u202f", "").replace(" ", "")
    m = VIEWS_RE.search(s)
    if not m:
        return 0

    num_str = m.group(1)
    suffix = (m.group(2) or "").upper()

    if "," in num_str and "." in num_str:
        # Determine which separator is the decimal point by rightmost occurrence.
        if num_str.rfind(",") < num_str.rfind("."):
            num_str = num_str.replace(",", "")
        else:
            num_str = num_str.replace(".", "").replace(",", ".")
    elif "," in num_str:
        if COMMA_THOUSANDS_RE.match(num_str):
            # e.g. "1,234" or "1,234,567" -> thousands separator
            num_str = num_str.replace(",", "")
        else:
            # e.g. "42,5K" or "1,2M" -> decimal comma
            num_str = num_str.replace(",", ".")
    elif DOT_THOUSANDS_RE.match(num_str):
        num_str = num_str.replace(".", "")

    try:
        val = float(num_str)
    except ValueError:
        return 0

    mult = {"K": 1_000, "M": 1_000_000, "B": 1_000_000_000}.get(suffix, 1)
    return int(round(val * mult))


def deterministic_public_chat_id(username: str) -> int:
    """Stable negative ID for public channels scraped without MTProto."""
    clean = username.lstrip("@").lower()
    digest = hashlib.sha256(f"t.me/s/{clean}".encode("utf-8")).digest()
    val = int.from_bytes(digest[:6], "big") % 900_000_000_000
    return -(2_000_000_000_000 + val)


def _guess_mime(file_name: str) -> str:
    """t.me/s pages give no MIME type; derive it from the file extension we chose."""
    mime = mimetypes.guess_type(file_name)[0] or ""
    return "" if mime == "application/octet-stream" else mime


def _default_media_ext(media_type: str, content_type: str = "") -> str:
    ct = (content_type or "").lower()
    if "jpeg" in ct or "jpg" in ct:
        return ".jpg"
    if "png" in ct:
        return ".png"
    if "webp" in ct:
        return ".webp"
    if "video" in ct or "mp4" in ct:
        return ".mp4"
    if "audio" in ct or "ogg" in ct:
        return ".ogg"
    return {
        "photo": ".jpg",
        "video": ".mp4",
        "voice": ".ogg",
        "sticker": ".webp",
    }.get(media_type, ".bin")


def _not_inside_reply(el: Tag) -> bool:
    return el.find_parent(class_="tgme_widget_message_reply") is None


@dataclass
class ParsedPublicPage:
    username: str
    title: str
    description: str
    subscribers: int | None
    avatar_url: str
    messages: list[dict[str, Any]] = field(default_factory=list)
    prev_before_id: int | None = None
    has_channel_info: bool = True


def parse_public_html(html: str, username: str) -> ParsedPublicPage:
    """Pure parser for https://t.me/s/{username} HTML."""
    clean_user = username.lstrip("@").strip()
    soup = BeautifulSoup(html, "lxml")

    has_channel_info = bool(
        soup.select_one(".tgme_channel_info_header_title") or soup.select_one(".tgme_channel_info")
    )

    title_el = soup.select_one(".tgme_channel_info_header_title span") or soup.select_one(
        ".tgme_channel_info_header_title"
    )
    title = title_el.get_text(" ", strip=True) if title_el else clean_user

    desc_el = soup.select_one(".tgme_channel_info_description")
    description = desc_el.get_text("\n", strip=True) if desc_el else ""

    subscribers: int | None = None
    for counter in soup.select(".tgme_channel_info_counter"):
        val_el = counter.select_one(".counter_value")
        type_el = counter.select_one(".counter_type")
        if val_el and type_el and "subscriber" in type_el.get_text(strip=True).lower():
            subscribers = parse_compact_number(val_el.get_text(strip=True))
            break

    avatar_url = ""
    avatar_img = soup.select_one(".tgme_page_photo_image img")
    if avatar_img and avatar_img.get("src"):
        avatar_url = str(avatar_img["src"])

    prev_before_id: int | None = None
    more_link = soup.select_one("a.tme_messages_more[href*='before=']") or soup.select_one("link[rel='prev']")
    if more_link and more_link.get("href"):
        m = re.search(r"before=(\d+)", str(more_link["href"]))
        if m:
            prev_before_id = int(m.group(1))

    messages: list[dict[str, Any]] = []
    for wrap in soup.select(".tgme_widget_message"):
        data_post = wrap.get("data-post") or ""
        if "/" not in data_post:
            continue
        post_user, msg_id_str = data_post.rsplit("/", 1)
        if not msg_id_str.isdigit():
            continue
        msg_id = int(msg_id_str)

        # Ignore nested .tgme_widget_message_reply .tgme_widget_message_text so quoted replies
        # never overwrite the actual message content.
        text_el: Tag | None = None
        for candidate in wrap.select(".tgme_widget_message_text"):
            if _not_inside_reply(candidate):
                text_el = candidate
                break

        if text_el is not None:
            for br in text_el.find_all("br"):
                br.replace_with("\n")
            text = text_el.get_text("", strip=False).strip()
        else:
            text = ""

        # Extract embedded hrefs inside message text (for masked links)
        extra_links: list[str] = []
        if text_el is not None:
            for a in text_el.select("a[href]"):
                href = str(a.get("href") or "")
                if href.startswith("http"):
                    extra_links.append(href)

        time_el = wrap.select_one("time[datetime]")
        date_iso = (
            str(time_el["datetime"])
            if time_el and time_el.get("datetime")
            else datetime.now(timezone.utc).isoformat()
        )

        views_el = wrap.select_one(".tgme_widget_message_views")
        views = parse_compact_number(views_el.get_text(strip=True)) if views_el else 0

        author_el = wrap.select_one(".tgme_widget_message_from_author")
        post_author = author_el.get_text(" ", strip=True) if author_el else ""

        fwd_el = wrap.select_one(".tgme_widget_message_forwarded_from_name")
        fwd_from_name = fwd_el.get_text(" ", strip=True) if fwd_el else ""

        reply_to_msg_id: int | None = None
        reply_el = wrap.select_one("a.tgme_widget_message_reply[href]")
        if reply_el:
            rm = re.search(r"/(\d+)$", str(reply_el["href"]))
            if rm:
                reply_to_msg_id = int(rm.group(1))

        # Media detection (ignoring thumbnails nested inside quoted replies)
        media_type = ""
        media_url = ""
        media_urls: list[str] = []

        video_el = next((el for el in wrap.select("video.tgme_widget_message_video") if _not_inside_reply(el)), None)
        photo_els = [el for el in wrap.select("a.tgme_widget_message_photo_wrap") if _not_inside_reply(el)]
        voice_el = next((el for el in wrap.select("audio.tgme_widget_message_voice") if _not_inside_reply(el)), None)
        doc_el = next((el for el in wrap.select(".tgme_widget_message_document_title") if _not_inside_reply(el)), None)
        sticker_el = next((el for el in wrap.select(".tgme_widget_message_sticker") if _not_inside_reply(el)), None)

        photo_urls: list[str] = []
        for pel in photo_els:
            style = str(pel.get("style") or "")
            pm = BG_URL_RE.search(style)
            if pm:
                purl = pm.group(1)
                if purl not in photo_urls:
                    photo_urls.append(purl)

        if video_el and video_el.get("src"):
            media_type = "video"
            media_url = str(video_el["src"])
            media_urls = [media_url]
        elif photo_els:
            media_type = "photo"
            media_urls = photo_urls
            media_url = photo_urls[0] if photo_urls else ""
        elif voice_el and voice_el.get("src"):
            media_type = "voice"
            media_url = str(voice_el["src"])
            media_urls = [media_url]
        elif doc_el:
            media_type = "document"
        elif sticker_el:
            media_type = "sticker"

        # Reactions visible on public preview
        reactions: list[dict[str, Any]] = []
        for react in wrap.select(".tgme_reaction"):
            emoji_el = react.select_one("i.emoji b") or react.select_one("i.emoji")
            emoji = emoji_el.get_text(strip=True) if emoji_el else ""
            full_txt = react.get_text(" ", strip=True)
            cnt = parse_compact_number(full_txt.replace(emoji, "").strip())
            if emoji or cnt:
                reactions.append({"emoji": emoji or "👍", "count": cnt})

        # Replies / comments count
        replies_count = 0
        replies_el = wrap.select_one(".tgme_widget_message_replies")
        if replies_el:
            replies_count = parse_compact_number(replies_el.get_text(" ", strip=True))

        is_service = bool(wrap.select_one(".tgme_widget_message_service_date"))
        entities_list = extract_text_entities(text)
        for lnk in extra_links:
            entities_list.extend(extract_text_entities(lnk))
        dedup_entities = list(dict.fromkeys(entities_list))

        messages.append(
            {
                "msg_id": msg_id,
                "date": date_iso,
                "sender_name": title,
                "sender_username": post_user,
                "post_author": post_author,
                "text": text,
                "raw_text": text,
                "views": views,
                "replies_count": replies_count,
                "reply_to_msg_id": reply_to_msg_id,
                "fwd_from_name": fwd_from_name,
                "reactions_json": json.dumps(reactions, ensure_ascii=False),
                "has_media": 1 if media_type else 0,
                "media_type": media_type,
                "media_remote_url": media_url,
                "media_urls": media_urls,
                "is_service": 1 if is_service else 0,
                "permalink": f"https://t.me/{post_user}/{msg_id}",
                "extracted_entities": dedup_entities,
            }
        )

    return ParsedPublicPage(
        username=clean_user,
        title=title,
        description=description,
        subscribers=subscribers,
        avatar_url=avatar_url,
        messages=messages,
        prev_before_id=prev_before_id,
        has_channel_info=has_channel_info,
    )


def parse_tme_profile_html(html: str, username: str) -> dict[str, Any]:
    """Parse fallback https://t.me/{username} HTML to diagnose groups, no-preview channels, users, or missing targets."""
    clean_user = username.lstrip("@").strip()
    soup = BeautifulSoup(html, "lxml")

    title_el = soup.select_one(".tgme_page_title")
    og_title = soup.select_one('meta[property="og:title"]')
    title = (
        title_el.get_text(" ", strip=True)
        if title_el
        else (str(og_title.get("content") or "").strip() if og_title else "")
    )
    if title.lower().startswith("telegram: contact @"):
        title = ""

    desc_el = soup.select_one(".tgme_page_description")
    description = desc_el.get_text("\n", strip=True) if desc_el else ""
    extra_el = soup.select_one(".tgme_page_extra")
    extra = extra_el.get_text(" ", strip=True) if extra_el else ""
    extra_lower = extra.lower()

    members_count: int | None = None
    online_count: int | None = None
    m_mem = re.search(r"(\d[\d\s.,]*[KMB]?)\s*(?:members?|subscribers?)", extra, re.IGNORECASE)
    if m_mem:
        members_count = parse_compact_number(m_mem.group(1).replace(" ", ""))
    m_on = re.search(r"(\d[\d\s.,]*[KMB]?)\s*online", extra, re.IGNORECASE)
    if m_on:
        online_count = parse_compact_number(m_on.group(1).replace(" ", ""))

    if not title and ("if you have telegram, you can contact" in description.lower() or not extra):
        kind = "not_found"
        explanation = (
            f"@{clean_user} was not found or has no public web preview (t.me/s). "
            "Use MTProto login if this is a private channel or invite link."
        )
    elif "member" in extra_lower:
        kind = "public_group"
        explanation = (
            f"'{title}' (@{clean_user}) is a public Telegram GROUP ({extra}). "
            "Telegram never serves group chat history on t.me/s/ web previews — only public broadcast channels support accountless scraping. "
            "Connect an MTProto account (Accounts -> QR/Phone login) to scrape public groups and private channels."
        )
    elif "subscriber" in extra_lower:
        kind = "channel_no_preview"
        explanation = (
            f"'{title}' (@{clean_user}) is a Telegram channel ({extra}) with web preview (t.me/s) disabled or restricted. "
            "Connect an MTProto account to scrape its history."
        )
    else:
        kind = "user_or_bot"
        explanation = (
            f"'{title or clean_user}' (@{clean_user}) appears to be a Telegram user or bot ({extra or 'no channel preview'}), not a public broadcast channel. "
            "Use MTProto login to scrape direct chats."
        )

    return {
        "username": clean_user,
        "title": title or clean_user,
        "description": description,
        "extra": extra,
        "kind": kind,
        "members_count": members_count,
        "online_count": online_count,
        "web_preview_available": False,
        "requires_mtproto": kind != "not_found",
        "explanation": explanation,
    }


class PublicChannelScraper:
    """Zero-auth public Telegram channel scraper via t.me/s/{username}."""

    def __init__(self, db: Database, settings: Settings):
        self.db = db
        self.settings = settings

    @staticmethod
    def normalize_username(target: str) -> str:
        t = target.strip()
        t = re.sub(r"^https?://(www\.)?(t\.me|telegram\.me)/(s/)?", "", t, flags=re.IGNORECASE)
        t = t.split("?")[0].split("/")[0].lstrip("@")
        if not t:
            raise ValueError(f"Could not extract public channel username from: {target}")
        return t

    @staticmethod
    async def _wait_if_paused(
        pause_event: asyncio.Event | None,
        cancel_event: asyncio.Event | None,
    ) -> bool:
        """Pause while pause_event is set. Returns True if cancelled."""
        while pause_event and pause_event.is_set():
            if cancel_event and cancel_event.is_set():
                return True
            await asyncio.sleep(0.5)
        return bool(cancel_event and cancel_event.is_set())

    async def _fetch_page_with_retry(
        self,
        client: httpx.AsyncClient,
        url: str,
        cancel_event: asyncio.Event | None = None,
    ) -> httpx.Response:
        last_status: int | None = None
        last_exc: Exception | None = None

        for attempt in range(MAX_PAGE_RETRIES + 1):
            if cancel_event and cancel_event.is_set():
                raise _UserCancelled()
            try:
                resp = await client.get(url)
                if resp.status_code == 200:
                    return resp
                last_status = resp.status_code
                if resp.status_code not in RETRYABLE_STATUS_CODES or attempt >= MAX_PAGE_RETRIES:
                    raise RuntimeError(f"Failed to fetch {url}: HTTP {resp.status_code}")

                retry_after_raw = resp.headers.get("Retry-After", "").strip()
                delay = (2**attempt) * 1.5 + random.uniform(0.3, 1.2)
                if retry_after_raw:
                    try:
                        delay = max(delay, min(float(retry_after_raw), 120.0))
                    except ValueError:
                        pass
                logger.warning(
                    "Public scrape HTTP %s for %s (attempt %d/%d) — retrying in %.1fs",
                    resp.status_code,
                    url,
                    attempt + 1,
                    MAX_PAGE_RETRIES + 1,
                    delay,
                )
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                last_exc = exc
                if attempt >= MAX_PAGE_RETRIES:
                    raise RuntimeError(f"Failed to fetch {url}: {exc}") from exc
                delay = (2**attempt) * 1.5 + random.uniform(0.3, 1.2)
                logger.warning(
                    "Public scrape network error for %s (attempt %d/%d): %s — retrying in %.1fs",
                    url,
                    attempt + 1,
                    MAX_PAGE_RETRIES + 1,
                    exc,
                    delay,
                )

            # Cancellable backoff sleep
            end_at = asyncio.get_running_loop().time() + delay
            while True:
                if cancel_event and cancel_event.is_set():
                    raise _UserCancelled()
                rem = end_at - asyncio.get_running_loop().time()
                if rem <= 0:
                    break
                await asyncio.sleep(min(0.5, rem))

        if last_exc:
            raise RuntimeError(f"Failed to fetch {url}: {last_exc}") from last_exc
        raise RuntimeError(f"Failed to fetch {url}: HTTP {last_status}")

    async def inspect(self, target: str, proxy_url: str = "") -> dict[str, Any]:
        """Zero-auth inspection of any t.me/@username link to detect channel vs group vs private before scraping."""
        username = self.normalize_username(target)
        headers = {
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36",
            "Accept-Language": "en-US,en;q=0.9,tr;q=0.8",
        }
        client_kwargs: dict[str, Any] = {"headers": headers, "timeout": 20.0, "follow_redirects": True}
        if proxy_url and proxy_url.strip():
            client_kwargs["proxy"] = proxy_url.strip()

        async with httpx.AsyncClient(**client_kwargs) as client:
            resp = await self._fetch_page_with_retry(client, f"https://t.me/s/{username}")
            page = parse_public_html(resp.text, username)
            if page.has_channel_info or page.messages:
                return {
                    "username": page.username,
                    "title": page.title,
                    "description": page.description,
                    "extra": f"{page.subscribers} subscribers" if page.subscribers is not None else "",
                    "kind": "public_channel",
                    "members_count": page.subscribers,
                    "online_count": None,
                    "web_preview_available": True,
                    "requires_mtproto": False,
                    "sample_posts_visible": len(page.messages),
                    "explanation": (
                        f"'{page.title}' (@{page.username}) is a public Telegram broadcast channel with web preview enabled. "
                        "Accountless scraping (t.me/s) works immediately with zero account ban risk."
                    ),
                }
            return parse_tme_profile_html(resp.text, username)

    async def scrape(
        self,
        target: str,
        limit: int = 200,
        download_media: bool = False,
        resume_backfill: bool = False,
        proxy_url: str = "",
        on_progress: Callable[[int, int, str], Coroutine[Any, Any, None]] | None = None,
        cancel_event: asyncio.Event | None = None,
        pause_event: asyncio.Event | None = None,
    ) -> dict[str, Any]:
        username = self.normalize_username(target)
        existing_chat = await self.db.get_chat_by_username(username)
        chat_id = int(existing_chat["id"]) if existing_chat else deterministic_public_chat_id(username)
        is_existing_mtproto = bool(existing_chat and existing_chat.get("chat_type") != "public_web")

        headers = {
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36",
            "Accept-Language": "en-US,en;q=0.9,tr;q=0.8",
        }

        saved = 0
        media_dl = 0
        before_id: int | None = None
        if resume_backfill and existing_chat:
            existing_min = int(existing_chat.get("min_scraped_msg_id") or 0)
            if existing_min > 1:
                before_id = existing_min

        seen_ids: set[int] = set()
        pages_fetched = 0
        chat_meta: dict[str, Any] | None = None
        min_msg_id = 0
        max_msg_id = 0

        client_kwargs: dict[str, Any] = {
            "headers": headers,
            "timeout": 25.0,
            "follow_redirects": True,
        }
        if proxy_url and proxy_url.strip():
            client_kwargs["proxy"] = proxy_url.strip()

        try:
            async with _PUBLIC_SCRAPE_SEMAPHORE:
                async with httpx.AsyncClient(**client_kwargs) as client:
                    while saved < limit:
                        if await self._wait_if_paused(pause_event, cancel_event):
                            break

                        url = f"https://t.me/s/{username}"
                        if before_id is not None:
                            url += f"?before={before_id}"

                        try:
                            resp = await self._fetch_page_with_retry(client, url, cancel_event=cancel_event)
                        except _UserCancelled:
                            break

                        page = parse_public_html(resp.text, username)
                        pages_fetched += 1

                        # Detect groups, no-preview channels, or non-existent targets before creating any DB row.
                        if chat_meta is None:
                            if not page.messages and not page.has_channel_info:
                                diag = parse_tme_profile_html(resp.text, username)
                                raise RuntimeError(diag["explanation"])

                            chat_update: dict[str, Any] = {
                                "id": chat_id,
                                "username": page.username,
                                "title": page.title,
                                "chat_type": "public_web" if not existing_chat else existing_chat["chat_type"],
                                "description": page.description,
                                "participants_count": page.subscribers,
                            }
                            # Never overwrite MTProto extra_json on an existing MTProto chat.
                            if not is_existing_mtproto:
                                chat_update["extra_json"] = json.dumps(
                                    {"source": "t.me/s", "avatar_url": page.avatar_url},
                                    ensure_ascii=False,
                                )
                            chat_meta = await self.db.upsert_chat(chat_update)

                        if not page.messages:
                            break

                        # Process newest-first
                        batch = sorted(page.messages, key=lambda x: x["msg_id"], reverse=True)
                        new_in_page = 0
                        staged_rows: list[tuple[dict[str, Any], list[dict[str, Any]]]] = []

                        for m in batch:
                            if saved >= limit or await self._wait_if_paused(pause_event, cancel_event):
                                break
                            mid = m["msg_id"]
                            if mid in seen_ids:
                                continue
                            seen_ids.add(mid)
                            new_in_page += 1

                            media_entries: list[dict[str, Any]] = []
                            if m["media_type"]:
                                urls_to_process: list[str] = list(m.get("media_urls") or [])
                                if not urls_to_process and m.get("media_remote_url"):
                                    urls_to_process = [m["media_remote_url"]]
                                if not urls_to_process:
                                    urls_to_process = [""]

                                for idx, remote_url in enumerate(urls_to_process, start=1):
                                    if idx > 1 and await self._wait_if_paused(pause_event, cancel_event):
                                        break
                                    suffix = "" if idx == 1 else f"_{idx}"
                                    default_ext = _default_media_ext(m["media_type"])
                                    default_fname = sanitize_filename(f"{mid}_{m['media_type']}{suffix}{default_ext}")

                                    local_path = ""
                                    sha = ""
                                    fsize = 0
                                    downloaded = 0
                                    file_name = default_fname

                                    if download_media and remote_url:
                                        dl_res = await self._download_remote_media(
                                            client,
                                            chat_id,
                                            mid,
                                            m["media_type"],
                                            remote_url,
                                            file_suffix=suffix,
                                        )
                                        if dl_res:
                                            local_path, sha, fsize, file_name, newly_downloaded = dl_res
                                            downloaded = 1
                                            if newly_downloaded:
                                                media_dl += 1
                                                await asyncio.sleep(random.uniform(0.2, 0.5))

                                    media_entries.append(
                                        {
                                            "sha256": sha,
                                            "chat_id": chat_id,
                                            "msg_id": mid,
                                            "media_type": m["media_type"],
                                            "file_name": file_name,
                                            "mime_type": _guess_mime(file_name),
                                            "file_size": fsize,
                                            "local_path": local_path,
                                            "remote_url": remote_url,
                                            "downloaded": downloaded,
                                            "downloaded_at": datetime.now(timezone.utc).isoformat() if downloaded else None,
                                        }
                                    )

                            staged_rows.append((m, media_entries))
                            saved += 1

                        if staged_rows:
                            async with self.db.write_tx():
                                for m, media_entries in staged_rows:
                                    primary_media_id: int | None = None
                                    for idx, ment in enumerate(media_entries):
                                        mid_row = await self.db.upsert_media(ment, commit=False)
                                        if idx == 0:
                                            primary_media_id = mid_row

                                    await self.db.upsert_message(
                                        {
                                            "chat_id": chat_id,
                                            "msg_id": m["msg_id"],
                                            "date": m["date"],
                                            "sender_name": m["sender_name"],
                                            "sender_username": m["sender_username"],
                                            "post_author": m["post_author"],
                                            "text": m["text"],
                                            "raw_text": m["raw_text"],
                                            "views": m["views"],
                                            "replies_count": m["replies_count"],
                                            "reply_to_msg_id": m["reply_to_msg_id"],
                                            "fwd_from_name": m["fwd_from_name"],
                                            "reactions_json": m["reactions_json"],
                                            "has_media": m["has_media"],
                                            "media_type": m["media_type"],
                                            "media_id": primary_media_id,
                                            "is_service": m["is_service"],
                                            "permalink": m["permalink"],
                                        },
                                        extracted_entities=m["extracted_entities"],
                                        commit=False,
                                    )
                            # Checkpoint only advances over rows whose transaction committed.
                            for m, _entries in staged_rows:
                                mid = m["msg_id"]
                                max_msg_id = max(max_msg_id, mid)
                                min_msg_id = mid if min_msg_id == 0 else min(min_msg_id, mid)

                        if on_progress:
                            await on_progress(
                                saved,
                                limit,
                                f"Scraped {saved} posts from @{username} (page {pages_fetched})",
                            )

                        if new_in_page == 0 or (cancel_event and cancel_event.is_set()):
                            break
                        next_before = page.prev_before_id or min(m["msg_id"] for m in page.messages)
                        if next_before is None or next_before == before_id or next_before <= 1:
                            break
                        before_id = next_before
                        await asyncio.sleep(
                            random.uniform(self.settings.default_min_delay, self.settings.default_max_delay)
                        )
        finally:
            # Save the progress checkpoint for pages already written, even on error/cancel.
            if chat_meta:
                prev_max = int(chat_meta.get("last_scraped_msg_id") or 0)
                prev_min = int(chat_meta.get("min_scraped_msg_id") or 0)
                final_min = min(min_msg_id, prev_min) if (min_msg_id > 0 and prev_min > 0) else (min_msg_id or prev_min)
                await self.db.upsert_chat(
                    {
                        "id": chat_id,
                        "last_scraped_msg_id": max(max_msg_id, prev_max),
                        "min_scraped_msg_id": final_min,
                        "last_scraped_at": datetime.now(timezone.utc).isoformat(),
                    }
                )

        return {
            "chat_id": chat_id,
            "username": username,
            "title": (chat_meta or {}).get("title", username),
            "messages_saved": saved,
            "media_downloaded": media_dl,
            "pages_fetched": pages_fetched,
        }

    async def _download_remote_media(
        self,
        client: httpx.AsyncClient,
        chat_id: int,
        msg_id: int,
        media_type: str,
        url: str,
        file_suffix: str = "",
    ) -> tuple[str, str, int, str, bool] | None:
        """Stream remote media to a .part file, atomically replace, and deduplicate by SHA-256.

        Returns (local_path, sha256, file_size, file_name, newly_downloaded) or None.
        """
        default_ext = _default_media_ext(media_type)
        expected_fname = sanitize_filename(f"{msg_id}_{media_type}{file_suffix}{default_ext}")

        # Skip download if DB already has downloaded=1 and the file still exists on disk.
        try:
            async with self.db.conn.execute(
                """
                SELECT local_path, sha256, file_size, file_name
                FROM media_files
                WHERE chat_id = ? AND msg_id = ? AND media_type = ?
                  AND (file_name = ? OR (remote_url != '' AND remote_url = ?))
                  AND downloaded = 1
                LIMIT 1
                """,
                (chat_id, msg_id, media_type, expected_fname, url),
            ) as cur:
                existing = await cur.fetchone()
            if existing and existing["local_path"] and Path(existing["local_path"]).exists():
                epath = Path(existing["local_path"])
                return (
                    str(epath),
                    str(existing["sha256"] or ""),
                    int(existing["file_size"] or epath.stat().st_size),
                    str(existing["file_name"] or expected_fname),
                    False,
                )
        except Exception:
            pass

        max_bytes = self.settings.max_media_size_mb * 1024 * 1024
        part_path: Path | None = None
        try:
            async with client.stream("GET", url) as resp:
                if resp.status_code != 200:
                    return None

                cl_raw = resp.headers.get("content-length", "").strip()
                if cl_raw.isdigit() and int(cl_raw) > max_bytes:
                    return None

                ct = resp.headers.get("content-type", "")
                ext = _default_media_ext(media_type, ct)
                fname = sanitize_filename(f"{msg_id}_{media_type}{file_suffix}{ext}")

                target_dir = self.settings.media_dir / str(chat_id) / media_type
                target_dir.mkdir(parents=True, exist_ok=True)
                final_path = target_dir / fname
                part_path = target_dir / f"{fname}.part"

                total_bytes = 0
                write_buf = bytearray()
                with part_path.open("wb") as fh:
                    async for chunk in resp.aiter_bytes(chunk_size=65536):
                        if not chunk:
                            continue
                        total_bytes += len(chunk)
                        if total_bytes > max_bytes:
                            fh.close()
                            part_path.unlink(missing_ok=True)
                            return None
                        write_buf += chunk
                        if len(write_buf) >= 1 << 20:
                            # Blocking disk writes (up to max media size) must not run on the event loop.
                            await asyncio.to_thread(fh.write, bytes(write_buf))
                            write_buf.clear()
                    if write_buf:
                        await asyncio.to_thread(fh.write, bytes(write_buf))
                        write_buf.clear()

                if total_bytes == 0:
                    part_path.unlink(missing_ok=True)
                    return None

                sha = await asyncio.to_thread(sha256_file, part_path)
                dup = await self.db.find_media_by_sha256(sha)
                if dup and dup.get("local_path") and Path(dup["local_path"]).exists():
                    dup_resolved = Path(dup["local_path"]).resolve()
                    if dup_resolved != part_path.resolve():
                        part_path.unlink(missing_ok=True)
                    return str(dup["local_path"]), sha, total_bytes, fname, True

                os.replace(part_path, final_path)
                part_path = None
                return str(final_path), sha, total_bytes, fname, True
        except Exception as exc:
            if part_path is not None:
                part_path.unlink(missing_ok=True)
            logger.debug("Remote media download failed for %s/%s: %s", chat_id, msg_id, exc)
            return None
