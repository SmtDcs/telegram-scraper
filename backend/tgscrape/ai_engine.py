"""Pluggable AI intelligence layer (Gemini Interactions API, OpenAI-compatible, Ollama)."""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import re
import time
from pathlib import Path
from typing import Any

import httpx
from pydantic import BaseModel, Field

from .config import Settings
from .db import Database
from .security import validate_outbound_url, wrap_untrusted_messages

logger = logging.getLogger("tgscrape.ai")


class ClassifiedItem(BaseModel):
    item_index: int = Field(description="1-based index of the message in the provided batch.")
    msg_id: int | None = Field(default=None, description="Original numeric message ID.")
    category: str = Field(description="Short category label, e.g. news, alpha, trading, tech, discussion, announcement, spam, question.")
    sentiment: str = Field(description="One of: positive, neutral, negative, mixed.")
    importance: int = Field(ge=1, le=5, description="Importance score 1 (low) to 5 (critical).")
    tags: list[str] = Field(default_factory=list, description="Up to 4 concise lowercase tags.")
    summary: str = Field(description="One short sentence summarizing the message.")


class ClassificationBatch(BaseModel):
    items: list[ClassifiedItem]


class TranslatedItem(BaseModel):
    item_index: int = Field(description="1-based index of the message in the provided batch.")
    detected_lang: str = Field(description="Detected ISO/short source language name, e.g. English, Russian, Turkish.")
    translated_text: str = Field(description="Accurate translation in the requested target language.")


class TranslationBatch(BaseModel):
    items: list[TranslatedItem]


class AIEngine:
    """AI summarizer, batch classifier, and FTS5-grounded Q&A over scraped Telegram data."""

    MAX_CONTEXT_CHARS = 120_000

    def __init__(self, db: Database, settings: Settings):
        self.db = db
        self.settings = settings

    async def _effective_config(self, provider: str | None = None, model: str | None = None) -> dict[str, str]:
        rt = await self.db.get_all_settings()
        prov = (provider or rt.get("ai_provider") or self.settings.ai_provider or "gemini").lower()
        cfg = {
            "provider": prov,
            "gemini_api_key": rt.get("gemini_api_key") or self.settings.gemini_api_key,
            "gemini_model": model if prov == "gemini" and model else (rt.get("gemini_model") or self.settings.gemini_model),
            "openai_api_key": rt.get("openai_api_key") or self.settings.openai_api_key,
            "openai_base_url": rt.get("openai_base_url") or self.settings.openai_base_url,
            "openai_model": model if prov == "openai" and model else (rt.get("openai_model") or self.settings.openai_model),
            "ollama_base_url": rt.get("ollama_base_url") or self.settings.ollama_base_url,
            "ollama_model": model if prov == "ollama" and model else (rt.get("ollama_model") or self.settings.ollama_model),
        }
        return cfg

    async def _call_llm(
        self,
        system_instruction: str,
        user_prompt: str,
        provider: str | None = None,
        model: str | None = None,
        json_schema: dict[str, Any] | None = None,
    ) -> tuple[str, str, str]:
        """Returns (output_text, provider_used, model_used)."""
        cfg = await self._effective_config(provider, model)
        prov = cfg["provider"]

        if prov == "gemini":
            api_key = cfg["gemini_api_key"]
            if not api_key:
                raise RuntimeError("GEMINI_API_KEY is not configured. Set it in Settings or .env.")
            mdl = cfg["gemini_model"] or "gemini-4-hydrogen"
            text = await asyncio.wait_for(
                asyncio.to_thread(
                    self._call_gemini_sync, api_key, mdl, system_instruction, user_prompt, json_schema
                ),
                timeout=90.0,
            )
            return text, "gemini", mdl

        if prov == "openai":
            api_key = cfg["openai_api_key"]
            if not api_key:
                raise RuntimeError("OPENAI_API_KEY is not configured. Set it in Settings or .env.")
            mdl = cfg["openai_model"] or "gpt-4o-mini"
            base = cfg["openai_base_url"].rstrip("/")
            allow_private = bool(getattr(self.settings, "allow_private_webhooks", False))
            validate_outbound_url(
                base,
                allow_private=allow_private,
                require_https=not allow_private,
            )
            body: dict[str, Any] = {
                "model": mdl,
                "messages": [
                    {"role": "system", "content": system_instruction},
                    {"role": "user", "content": user_prompt},
                ],
                "temperature": 0.2,
            }
            if json_schema is not None:
                body["response_format"] = {"type": "json_object"}
            async with httpx.AsyncClient(timeout=90.0) as client:
                resp = await client.post(
                    f"{base}/chat/completions",
                    headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                    json=body,
                )
                resp.raise_for_status()
                data = resp.json()
                return data["choices"][0]["message"]["content"], "openai", mdl

        if prov == "ollama":
            mdl = cfg["ollama_model"] or "llama3.2"
            base = cfg["ollama_base_url"].rstrip("/")
            validate_outbound_url(base, allow_private=True, require_https=False)
            body = {
                "model": mdl,
                "stream": False,
                "messages": [
                    {"role": "system", "content": system_instruction},
                    {"role": "user", "content": user_prompt},
                ],
            }
            if json_schema is not None:
                body["format"] = "json"
            async with httpx.AsyncClient(timeout=120.0) as client:
                resp = await client.post(f"{base}/api/chat", json=body)
                resp.raise_for_status()
                data = resp.json()
                return data["message"]["content"], "ollama", mdl

        raise ValueError(f"Unsupported AI provider: {prov}")

    @staticmethod
    def _call_gemini_sync(
        api_key: str,
        model: str,
        system_instruction: str,
        user_prompt: str,
        json_schema: dict[str, Any] | None,
    ) -> str:
        from google import genai  # type: ignore

        client = genai.Client(api_key=api_key)
        kwargs: dict[str, Any] = {
            "model": model,
            "input": user_prompt,
            "system_instruction": system_instruction,
            "store": False,
        }
        if json_schema is not None:
            kwargs["response_format"] = {
                "type": "text",
                "mime_type": "application/json",
                "schema": json_schema,
            }
        interaction = client.interactions.create(**kwargs)
        return interaction.output_text or ""

    @staticmethod
    def _format_msg_line(m: dict[str, Any]) -> str:
        parts = [(m.get("text") or "").strip()]
        if (m.get("ocr_text") or "").strip():
            parts.append(f"[OCR: {m['ocr_text'].strip()}]")
        if (m.get("transcript_text") or "").strip():
            parts.append(f"[Transcript: {m['transcript_text'].strip()}]")
        txt = " ".join(p for p in parts if p).replace("\n", " ").strip()
        if len(txt) > 650:
            txt = txt[:650] + "..."
        sender = m.get("sender_name") or m.get("sender_username") or m.get("chat_title") or "unknown"
        date_s = (m.get("date") or "")[:16]
        views = m.get("views") or 0
        return f"[chat={m.get('chat_title') or m['chat_id']} | msg_id={m['msg_id']} | {date_s} | sender={sender} | views={views}] {txt}"

    @classmethod
    def _build_budgeted_lines(
        cls,
        msgs: list[dict[str, Any]],
        max_chars: int = MAX_CONTEXT_CHARS,
    ) -> list[str]:
        lines: list[str] = []
        total_chars = 0
        for m in msgs:
            line = cls._format_msg_line(m)
            added = len(line) + (1 if lines else 0)
            if lines and total_chars + added > max_chars:
                break
            if not lines and len(line) > max_chars:
                line = line[:max_chars]
                added = len(line)
            lines.append(line)
            total_chars += added
        return lines

    async def generate_digest(
        self,
        chat_id: int | None = None,
        date_from: str = "",
        date_to: str = "",
        limit: int = 150,
        language: str = "Turkish",
        custom_focus: str = "",
        provider: str | None = None,
        model: str | None = None,
    ) -> dict[str, Any]:
        msgs, _ = await self.db.search_messages(
            chat_id=chat_id,
            date_from=date_from,
            date_to=date_to,
            sort_by="date_desc",
            limit=limit,
        )
        msgs = [m for m in msgs if (m.get("text") or "").strip()]
        if not msgs:
            raise RuntimeError("No text messages found for the selected filter.")

        lines = self._build_budgeted_lines(msgs, max_chars=self.MAX_CONTEXT_CHARS)
        included_count = len(lines)
        data_block = wrap_untrusted_messages(lines)

        focus_note = f"\nExtra focus requested by user: {custom_focus}" if custom_focus.strip() else ""
        sys_prompt = (
            f"You are an analytical Telegram intelligence analyst. Write a clear, concise, concrete digest in {language}. "
            "Cite specific message IDs like [#123] whenever referencing claims, signals, or announcements. "
            "Never invent messages or facts not present in the provided data."
        )
        user_prompt = (
            f"Analyze the following {included_count} Telegram messages and produce a well-structured Markdown report with:\n"
            "1. Executive Summary (3-5 bullet points)\n"
            "2. Key Topics & Signals (grouped with [#msg_id] citations)\n"
            "3. Notable Links / Mentions / Tickers (if any)\n"
            "4. Overall Sentiment & Activity Tone\n"
            f"{focus_note}\n\n{data_block}"
        )

        content, prov_used, model_used = await self._call_llm(sys_prompt, user_prompt, provider=provider, model=model)

        chat = await self.db.get_chat(chat_id) if chat_id is not None else None
        title = f"Digest · {chat['title'] if chat else 'All Chats'} ({included_count} msgs)"
        return await self.db.save_ai_report(
            report_type="digest",
            title=title,
            provider=prov_used,
            model=model_used,
            content=content,
            chat_id=chat_id,
            prompt=custom_focus,
            metadata={
                "message_count": included_count,
                "total_matched": len(msgs),
                "date_from": date_from,
                "date_to": date_to,
                "language": language,
            },
        )

    async def classify_messages(
        self,
        chat_id: int | None = None,
        limit: int = 50,
        only_unclassified: bool = True,
        custom_categories: str = "",
        provider: str | None = None,
        model: str | None = None,
    ) -> dict[str, Any]:
        where = ["TRIM(COALESCE(text, '')) != ''"]
        params: list[Any] = []
        if chat_id is not None:
            where.append("chat_id = ?")
            params.append(chat_id)
        if only_unclassified:
            where.append("COALESCE(ai_category, '') = ''")

        sql = f"SELECT * FROM messages WHERE {' AND '.join(where)} ORDER BY date DESC LIMIT ?"
        async with self.db.conn.execute(sql, [*params, limit]) as cur:
            msgs = [dict(r) for r in await cur.fetchall()]

        if not msgs:
            return {"classified": 0, "provider": provider or "", "model": model or "", "message": "No unclassified messages found."}

        cats_hint = (
            f"Preferred categories: {custom_categories}."
            if custom_categories.strip()
            else "Use concise categories like: news, announcement, trading, alpha, tech, tutorial, discussion, question, promotion, spam."
        )
        sys_prompt = (
            "You classify Telegram messages into structured JSON. "
            f"{cats_hint} "
            "Return strictly valid JSON matching the schema with an 'items' array covering every provided item_index (1..N)."
        )

        schema = ClassificationBatch.model_json_schema()
        classified_total = 0
        prov_used = ""
        model_used = ""
        msg_map = {(int(m["chat_id"]), int(m["msg_id"])): m for m in msgs}

        # Process in chunks of 20 messages
        for i in range(0, len(msgs), 20):
            chunk = msgs[i : i + 20]
            index_map: dict[int, tuple[int, int]] = {}
            chunk_keys: set[tuple[int, int]] = set()
            lines: list[str] = []
            for idx, m in enumerate(chunk, start=1):
                cid_m, mid_m = int(m["chat_id"]), int(m["msg_id"])
                index_map[idx] = (cid_m, mid_m)
                chunk_keys.add((cid_m, mid_m))
                lines.append(f"[item_index={idx}] {self._format_msg_line(m)}")

            prompt = (
                "Classify each message below using its exact item_index. Respond ONLY with JSON: "
                '{"items": [{"item_index": 1, "msg_id": 123, "category": "...", "sentiment": "positive|neutral|negative|mixed", '
                '"importance": 1..5, "tags": ["..."], "summary": "..."}]}\n\n'
                + wrap_untrusted_messages(lines)
            )
            raw_out, prov_used, model_used = await self._call_llm(
                sys_prompt, prompt, provider=provider, model=model, json_schema=schema
            )
            parsed = self._parse_json_lenient(raw_out)
            items = parsed.get("items") if isinstance(parsed, dict) else parsed
            if not isinstance(items, list):
                continue

            updated_in_chunk: set[tuple[int, int]] = set()
            async with self.db.write_tx():
                for it in items:
                    if not isinstance(it, dict):
                        continue
                    try:
                        target_key: tuple[int, int] | None = None
                        if it.get("item_index") is not None:
                            target_key = index_map.get(int(it["item_index"]))
                        elif chat_id is not None and it.get("msg_id") is not None:
                            cand = (int(chat_id), int(it["msg_id"]))
                            if cand in chunk_keys:
                                target_key = cand

                        if target_key is None or target_key not in msg_map or target_key in updated_in_chunk:
                            continue

                        cid, mid = target_key
                        await self.db.update_message_ai(
                            chat_id=cid,
                            msg_id=mid,
                            category=str(it.get("category") or "other")[:40],
                            sentiment=str(it.get("sentiment") or "neutral")[:20],
                            summary=str(it.get("summary") or "")[:300],
                            tags=[str(t)[:32] for t in (it.get("tags") or [])[:5]],
                            importance=max(1, min(5, int(it.get("importance") or 3))),
                            commit=False,
                        )
                        updated_in_chunk.add(target_key)
                        classified_total += 1
                    except Exception as exc:
                        logger.debug("Skipping malformed classification item: %s", exc)

        return {
            "classified": classified_total,
            "requested": len(msgs),
            "provider": prov_used,
            "model": model_used,
        }

    async def ask_question(
        self,
        question: str,
        chat_id: int | None = None,
        limit: int = 80,
        language: str = "Turkish",
        provider: str | None = None,
        model: str | None = None,
    ) -> dict[str, Any]:
        # First search via FTS5 using keywords extracted from the question
        tokens = [t for t in re.findall(r"[A-Za-z0-9ğüşöçıİĞÜŞÖÇ$#@]{3,}", question) if t.lower() not in {"neler", "nedir", "nasıl", "hangi", "olan", "what", "which", "about", "with", "from", "that", "this"}]
        msgs: list[dict[str, Any]] = []
        if tokens:
            fts_query = " OR ".join(f'"{t}"*' for t in tokens[:8])
            msgs, _ = await self.db.search_messages(q=fts_query, chat_id=chat_id, limit=limit)

        if len(msgs) < 15:
            recent, _ = await self.db.search_messages(chat_id=chat_id, limit=limit)
            seen = {(m["chat_id"], m["msg_id"]) for m in msgs}
            for r in recent:
                if (r["chat_id"], r["msg_id"]) not in seen and (r.get("text") or "").strip():
                    msgs.append(r)
                if len(msgs) >= limit:
                    break

        if not msgs:
            raise RuntimeError("No messages in database to answer from. Scrape a chat first.")

        lines = self._build_budgeted_lines(msgs, max_chars=self.MAX_CONTEXT_CHARS)
        included_count = len(lines)
        data_block = wrap_untrusted_messages(lines)

        sys_prompt = (
            f"Answer the user's question in {language} using ONLY the scraped Telegram messages provided. "
            "Cite exact message IDs like [#123] for every key point. If the messages do not contain enough evidence, say so explicitly."
        )
        user_prompt = f"User question: {question}\n\n{data_block}"
        content, prov_used, model_used = await self._call_llm(sys_prompt, user_prompt, provider=provider, model=model)

        return await self.db.save_ai_report(
            report_type="qa",
            title=f"Q&A · {question[:80]}",
            provider=prov_used,
            model=model_used,
            content=content,
            chat_id=chat_id,
            prompt=question,
            metadata={"context_messages": included_count},
        )

    @staticmethod
    def _parse_json_lenient(raw: str) -> Any:
        raw = (raw or "").strip()
        if not raw:
            return {}
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            m = re.search(r"\{[\s\S]*\}", raw)
            if m:
                try:
                    return json.loads(m.group(0))
                except json.JSONDecodeError:
                    return {}
            return {}

    # ------------------------------------------------------------------
    # v2.0 Multimodal OCR, Transcription, Translation & Vector Search
    # ------------------------------------------------------------------
    @staticmethod
    def _ocr_gemini_sync(api_key: str, model: str, file_path: Path, mime_type: str) -> str:
        from google import genai  # type: ignore

        client = genai.Client(api_key=api_key)
        raw_bytes = file_path.read_bytes()
        b64 = base64.b64encode(raw_bytes).decode("ascii")
        prompt = (
            "Extract all visible text, numbers, prices, tickers, dates, and table values from this image verbatim. "
            "Output ONLY the extracted text without commentary. If no readable text exists, output empty string."
        )
        interaction = client.interactions.create(
            model=model,
            input=[
                {"type": "image", "data": b64, "mime_type": mime_type or "image/jpeg"},
                {"type": "text", "text": prompt},
            ],
            store=False,
        )
        return (interaction.output_text or "").strip()

    @staticmethod
    def _transcribe_gemini_sync(api_key: str, file_path: Path, mime_type: str) -> str:
        from google import genai  # type: ignore

        client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})
        uploaded = client.files.upload(
            file=str(file_path),
            config={"mime_type": mime_type} if mime_type else None,
        )
        try:
            # Large uploads are processed asynchronously; the URI is only usable once ACTIVE.
            deadline = time.monotonic() + 60.0
            while "PROCESSING" in str(getattr(uploaded, "state", "") or "") and time.monotonic() < deadline:
                time.sleep(1.0)
                uploaded = client.files.get(name=uploaded.name)
            state = str(getattr(uploaded, "state", "") or "")
            if "FAILED" in state or "PROCESSING" in state:
                raise RuntimeError(f"Gemini file upload not ready (state={state})")
            effective_mime = getattr(uploaded, "mime_type", None) or mime_type or "audio/ogg"
            content_type = "video" if effective_mime.startswith("video/") else "audio"
            interaction = client.interactions.create(
                model="gemini-3.5-transcribe",
                input=[
                    {"type": content_type, "uri": uploaded.uri, "mime_type": effective_mime},
                    {"type": "text", "text": "Transcribe this recording verbatim. Output only the transcript."},
                ],
                store=False,
            )
            return (interaction.output_text or "").strip()
        finally:
            try:
                if getattr(uploaded, "name", None):
                    client.files.delete(name=uploaded.name)
            except Exception:
                pass

    @staticmethod
    def _embed_gemini_sync(api_key: str, texts: list[str], dims: int = 768) -> list[list[float]]:
        from google import genai  # type: ignore
        from google.genai import types  # type: ignore

        client = genai.Client(api_key=api_key)
        resp = client.models.embed_content(
            model="gemini-embedding-001",
            contents=texts,
            config=types.EmbedContentConfig(output_dimensionality=dims),
        )
        embeddings = getattr(resp, "embeddings", None) or []
        return [list(getattr(e, "values", []) or []) for e in embeddings]

    async def ocr_media(
        self,
        chat_id: int | None = None,
        limit: int = 25,
        only_missing: bool = True,
        provider: str | None = None,
    ) -> dict[str, Any]:
        """Extract text from downloaded photo media via Gemini Vision OCR and index into FTS5."""
        cfg = await self._effective_config(provider)
        api_key = cfg["gemini_api_key"]
        if not api_key:
            raise RuntimeError("GEMINI_API_KEY is required for Image OCR. Configure it in Settings.")
        model = cfg["gemini_model"] or "gemini-4-hydrogen"

        where = ["mf.downloaded = 1", "mf.media_type = 'photo'", "mf.local_path != ''"]
        params: list[Any] = []
        if chat_id is not None:
            where.append("mf.chat_id = ?")
            params.append(chat_id)
        if only_missing:
            where.append("COALESCE(m.ocr_text, '') = ''")

        sql = f"""
            SELECT mf.chat_id, mf.msg_id, mf.local_path, mf.mime_type
            FROM media_files mf
            JOIN messages m ON m.chat_id = mf.chat_id AND m.msg_id = mf.msg_id
            WHERE {' AND '.join(where)}
            ORDER BY m.date DESC
            LIMIT ?
        """
        async with self.db.conn.execute(sql, [*params, max(1, min(limit, 100))]) as cur:
            rows = [dict(r) for r in await cur.fetchall()]

        if not rows:
            return {"processed": 0, "extracted": 0, "message": "No downloaded photos pending OCR."}

        processed = 0
        extracted = 0
        errors = 0
        for row in rows:
            path = Path(row["local_path"])
            if not path.is_file():
                continue
            try:
                text = await asyncio.wait_for(
                    asyncio.to_thread(
                        self._ocr_gemini_sync,
                        api_key,
                        model,
                        path,
                        row.get("mime_type") or "image/jpeg",
                    ),
                    timeout=60.0,
                )
                await self.db.update_message_enrichment(
                    int(row["chat_id"]),
                    int(row["msg_id"]),
                    ocr_text=text or " ",
                )
                processed += 1
                if text.strip():
                    extracted += 1
            except Exception as exc:
                errors += 1
                logger.warning("OCR failed for %s/%s: %s", row["chat_id"], row["msg_id"], exc)

        return {"processed": processed, "extracted": extracted, "errors": errors, "model": model}

    async def transcribe_media(
        self,
        chat_id: int | None = None,
        limit: int = 20,
        only_missing: bool = True,
    ) -> dict[str, Any]:
        """Transcribe downloaded voice/audio/video_note files via gemini-3.5-transcribe and index into FTS5."""
        cfg = await self._effective_config("gemini")
        api_key = cfg["gemini_api_key"]
        if not api_key:
            raise RuntimeError("GEMINI_API_KEY is required for Audio Transcription. Configure it in Settings.")

        where = [
            "mf.downloaded = 1",
            "mf.media_type IN ('voice', 'audio', 'video_note')",
            "mf.local_path != ''",
        ]
        params: list[Any] = []
        if chat_id is not None:
            where.append("mf.chat_id = ?")
            params.append(chat_id)
        if only_missing:
            where.append("COALESCE(m.transcript_text, '') = ''")

        sql = f"""
            SELECT mf.chat_id, mf.msg_id, mf.local_path, mf.mime_type, mf.media_type
            FROM media_files mf
            JOIN messages m ON m.chat_id = mf.chat_id AND m.msg_id = mf.msg_id
            WHERE {' AND '.join(where)}
            ORDER BY m.date DESC
            LIMIT ?
        """
        async with self.db.conn.execute(sql, [*params, max(1, min(limit, 60))]) as cur:
            rows = [dict(r) for r in await cur.fetchall()]

        if not rows:
            return {"processed": 0, "transcribed": 0, "message": "No downloaded voice/audio files pending transcription."}

        processed = 0
        transcribed = 0
        errors = 0
        for row in rows:
            path = Path(row["local_path"])
            if not path.is_file():
                continue
            mime = row.get("mime_type") or (
                "audio/ogg" if row.get("media_type") == "voice" else "video/mp4" if row.get("media_type") == "video_note" else "audio/mpeg"
            )
            try:
                text = await asyncio.wait_for(
                    asyncio.to_thread(self._transcribe_gemini_sync, api_key, path, mime),
                    timeout=90.0,
                )
                await self.db.update_message_enrichment(
                    int(row["chat_id"]),
                    int(row["msg_id"]),
                    transcript_text=text or " ",
                )
                processed += 1
                if text.strip():
                    transcribed += 1
            except Exception as exc:
                errors += 1
                logger.warning("Transcription failed for %s/%s: %s", row["chat_id"], row["msg_id"], exc)

        return {"processed": processed, "transcribed": transcribed, "errors": errors, "model": "gemini-3.5-transcribe"}

    async def translate_messages(
        self,
        chat_id: int | None = None,
        target_lang: str = "Turkish",
        limit: int = 40,
        only_untranslated: bool = True,
        provider: str | None = None,
        model: str | None = None,
    ) -> dict[str, Any]:
        """Auto-detect language and translate scraped messages into target_lang."""
        where = ["TRIM(COALESCE(text, '')) != ''"]
        params: list[Any] = []
        if chat_id is not None:
            where.append("chat_id = ?")
            params.append(chat_id)
        if only_untranslated:
            where.append("COALESCE(translated_text, '') = ''")

        sql = f"SELECT * FROM messages WHERE {' AND '.join(where)} ORDER BY date DESC LIMIT ?"
        async with self.db.conn.execute(sql, [*params, max(1, min(limit, 200))]) as cur:
            msgs = [dict(r) for r in await cur.fetchall()]

        if not msgs:
            return {"translated": 0, "target_lang": target_lang, "message": "No messages pending translation."}

        schema = TranslationBatch.model_json_schema()
        sys_prompt = (
            f"You translate Telegram messages into {target_lang} and detect each message's source language. "
            "Preserve tickers ($BTC), @mentions, URLs, and numbers accurately. "
            "Return strictly valid JSON matching the schema with an 'items' array covering every item_index."
        )

        translated_count = 0
        prov_used = ""
        model_used = ""
        for i in range(0, len(msgs), 15):
            chunk = msgs[i : i + 15]
            index_map: dict[int, tuple[int, int]] = {}
            lines: list[str] = []
            for idx, m in enumerate(chunk, start=1):
                index_map[idx] = (int(m["chat_id"]), int(m["msg_id"]))
                lines.append(f"[item_index={idx}] {(m.get('text') or '').strip()[:1500]}")

            prompt = (
                f"Translate each message into {target_lang} using its exact item_index. "
                'Respond ONLY with JSON: {"items": [{"item_index": 1, "detected_lang": "English", "translated_text": "..."}]}\n\n'
                + wrap_untrusted_messages(lines)
            )
            raw_out, prov_used, model_used = await self._call_llm(
                sys_prompt, prompt, provider=provider, model=model, json_schema=schema
            )
            parsed = self._parse_json_lenient(raw_out)
            items = parsed.get("items") if isinstance(parsed, dict) else parsed
            if not isinstance(items, list):
                continue

            async with self.db.write_tx():
                for it in items:
                    if not isinstance(it, dict) or it.get("item_index") is None:
                        continue
                    try:
                        target_key = index_map.get(int(it["item_index"]))
                        if not target_key:
                            continue
                        cid, mid = target_key
                        await self.db.update_message_enrichment(
                            cid,
                            mid,
                            translated_text=str(it.get("translated_text") or "")[:4000],
                            translated_lang=target_lang[:32],
                            detected_lang=str(it.get("detected_lang") or "")[:32],
                            commit=False,
                        )
                        translated_count += 1
                    except Exception:
                        continue

        return {
            "translated": translated_count,
            "requested": len(msgs),
            "target_lang": target_lang,
            "provider": prov_used,
            "model": model_used,
        }

    async def index_embeddings(
        self,
        chat_id: int | None = None,
        limit: int = 200,
    ) -> dict[str, Any]:
        """Generate and store 768-dim vector embeddings (gemini-embedding-001) for hybrid semantic search."""
        cfg = await self._effective_config("gemini")
        api_key = cfg["gemini_api_key"]
        if not api_key:
            raise RuntimeError("GEMINI_API_KEY is required for Semantic Search embeddings. Configure it in Settings.")

        where = ["TRIM(COALESCE(m.text, '') || ' ' || COALESCE(m.ocr_text, '') || ' ' || COALESCE(m.transcript_text, '')) != ''"]
        params: list[Any] = []
        if chat_id is not None:
            where.append("m.chat_id = ?")
            params.append(chat_id)
        where.append("NOT EXISTS (SELECT 1 FROM message_embeddings me WHERE me.chat_id = m.chat_id AND me.msg_id = m.msg_id)")

        sql = f"""
            SELECT m.chat_id, m.msg_id, m.text, m.ocr_text, m.transcript_text
            FROM messages m
            WHERE {' AND '.join(where)}
            ORDER BY m.date DESC
            LIMIT ?
        """
        async with self.db.conn.execute(sql, [*params, max(1, min(limit, 500))]) as cur:
            rows = [dict(r) for r in await cur.fetchall()]

        if not rows:
            return {"indexed": 0, "message": "All matching messages already have vector embeddings."}

        indexed = 0
        for i in range(0, len(rows), 40):
            chunk = rows[i : i + 40]
            texts = [
                " ".join(
                    p for p in [
                        (r.get("text") or "").strip(),
                        (r.get("ocr_text") or "").strip(),
                        (r.get("transcript_text") or "").strip(),
                    ] if p
                )[:2000]
                for r in chunk
            ]
            vectors = await asyncio.wait_for(
                asyncio.to_thread(self._embed_gemini_sync, api_key, texts, 768),
                timeout=60.0,
            )
            async with self.db.write_tx():
                for row, vec in zip(chunk, vectors):
                    if vec:
                        await self.db.upsert_embedding(
                            int(row["chat_id"]),
                            int(row["msg_id"]),
                            "gemini-embedding-001",
                            vec,
                            commit=False,
                        )
                        indexed += 1

        return {"indexed": indexed, "model": "gemini-embedding-001", "dims": 768}

    async def semantic_search(
        self,
        query: str,
        chat_id: int | None = None,
        limit: int = 25,
    ) -> dict[str, Any]:
        """Hybrid search combining FTS5 keyword matching and Gemini vector embeddings (with FTS fallback)."""
        cfg = await self._effective_config("gemini")
        api_key = cfg["gemini_api_key"]
        query_vec: list[float] | None = None
        mode = "fts_only"

        if api_key and query.strip():
            try:
                vecs = await asyncio.wait_for(
                    asyncio.to_thread(self._embed_gemini_sync, api_key, [query.strip()], 768),
                    timeout=30.0,
                )
                if vecs and vecs[0]:
                    query_vec = vecs[0]
                    mode = "hybrid"
            except Exception as exc:
                logger.warning("Query embedding failed, falling back to FTS5: %s", exc)

        items = await self.db.hybrid_search(
            query=query,
            query_vector=query_vec,
            chat_id=chat_id,
            limit=max(1, min(limit, 100)),
        )
        return {"query": query, "mode": mode, "count": len(items), "items": items}
