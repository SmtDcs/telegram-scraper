"""Background Job Manager (pause/resume/cancel + WebSocket progress) and Cron Scheduler."""

from __future__ import annotations

import asyncio
import json
import logging
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Callable, Coroutine

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger

from .accounts import AccountSafetyError, FloodWaitExceededError
from .ai_engine import AIEngine
from .db import Database, utcnow_iso
from .public_scraper import PublicChannelScraper
from .scraper import TelegramScraper
from .security import mask_proxy_url

logger = logging.getLogger("tgscrape.jobs")

# Job types whose runners honour pause_event/cancel_event cooperatively.
PAUSABLE_JOB_TYPES = frozenset({"scrape_messages", "scrape_members", "download_media", "scrape_public"})

BroadcastCB = Callable[[dict[str, Any]], Coroutine[Any, Any, None]]

VALID_JOB_TYPES = frozenset(
    {
        "scrape_public",
        "scrape_messages",
        "scrape_members",
        "download_media",
        "discover_channels",
        "scrape_stories",
        "ai_classify",
        "ai_digest",
        "ai_ocr",
        "ai_transcribe",
        "ai_translate",
        "ai_embed",
    }
)
MTPROTO_JOB_TYPES = frozenset(
    {"scrape_messages", "scrape_members", "download_media", "discover_channels", "scrape_stories"}
)
MAX_ACCOUNT_FAILOVERS = 2


@dataclass
class RunningJob:
    job_id: int
    task: asyncio.Task[Any]
    cancel_event: asyncio.Event = field(default_factory=asyncio.Event)
    pause_event: asyncio.Event = field(default_factory=asyncio.Event)


class JobManager:
    """Orchestrates long-running scraping/AI jobs and scheduled cron tasks."""

    def __init__(
        self,
        db: Database,
        scraper: TelegramScraper,
        public_scraper: PublicChannelScraper,
        ai_engine: AIEngine,
        broadcast: BroadcastCB | None = None,
    ):
        self.db = db
        self.scraper = scraper
        self.public_scraper = public_scraper
        self.ai_engine = ai_engine
        self.broadcast = broadcast
        self.running: dict[int, RunningJob] = {}
        self._account_semaphores: dict[int, asyncio.Semaphore] = {}
        self.scheduler = AsyncIOScheduler()
        self._scheduler_started = False

    def _get_account_semaphore(self, account_id: int) -> asyncio.Semaphore:
        sem = self._account_semaphores.get(account_id)
        if sem is None:
            sem = asyncio.Semaphore(1)
            self._account_semaphores[account_id] = sem
        return sem

    @asynccontextmanager
    async def _account_slot(
        self,
        account_id: int | None,
        job_id: int,
        cancel_ev: asyncio.Event,
    ) -> AsyncIterator[bool]:
        """Serialize concurrent MTProto jobs per account_id, with cancel-aware waiting."""
        if account_id is None:
            yield not cancel_ev.is_set()
            return

        sem = self._get_account_semaphore(account_id)
        if sem.locked():
            await self.db.update_job(
                job_id,
                message=f"Waiting for account #{account_id} slot...",
            )
            await self._broadcast_job(job_id)

        acquire_task = asyncio.create_task(sem.acquire())
        cancel_task = asyncio.create_task(cancel_ev.wait())
        acquired = False
        try:
            done, pending = await asyncio.wait(
                {acquire_task, cancel_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for p in pending:
                p.cancel()
            await asyncio.gather(*pending, return_exceptions=True)

            if acquire_task in done and not acquire_task.cancelled() and acquire_task.exception() is None:
                if cancel_ev.is_set():
                    sem.release()
                    acquired = False
                else:
                    acquired = True
            else:
                # Guard against acquire_task completing concurrently with cancel
                if acquire_task.done() and not acquire_task.cancelled() and acquire_task.exception() is None:
                    sem.release()
                acquired = False
        except asyncio.CancelledError:
            acquire_task.cancel()
            cancel_task.cancel()
            await asyncio.gather(acquire_task, cancel_task, return_exceptions=True)
            if acquire_task.done() and not acquire_task.cancelled() and acquire_task.exception() is None:
                sem.release()
            raise

        if not acquired:
            yield False
            return

        try:
            yield True
        finally:
            sem.release()

    async def _emit(self, payload: dict[str, Any]) -> None:
        if self.broadcast:
            try:
                await self.broadcast(payload)
            except Exception:
                pass

    @staticmethod
    def validate_schedule(
        job_type: str,
        cron_expr: str,
        chat_id: int | None,
        params: dict[str, Any] | None = None,
    ) -> None:
        """Validate cron expression syntax and required target parameters for scheduled jobs."""
        jtype = (job_type or "").strip()
        if jtype not in VALID_JOB_TYPES:
            raise ValueError(f"Unsupported scheduled job_type: {job_type}")

        if not cron_expr or not isinstance(cron_expr, str):
            raise ValueError("cron_expr must be a valid 5-field crontab expression")
        try:
            CronTrigger.from_crontab(cron_expr.strip())
        except Exception as exc:
            raise ValueError(f"Invalid cron expression '{cron_expr}': {exc}") from exc

        p = params or {}
        if jtype in ("scrape_messages", "scrape_members") and chat_id is None:
            raise ValueError(f"chat_id is required for scheduled job_type '{jtype}'")
        if jtype == "scrape_public" and not str(p.get("target") or "").strip():
            raise ValueError("params.target is required for scheduled job_type 'scrape_public'")

    async def start_scheduler(self) -> None:
        await self.db.mark_stale_jobs_failed()
        if not self._scheduler_started:
            self.scheduler.start()
            self._scheduler_started = True
        await self.reload_schedules()

    async def shutdown(self) -> None:
        tasks = []
        for rj in list(self.running.values()):
            rj.cancel_event.set()
            rj.task.cancel()
            tasks.append(rj.task)
        if tasks:
            # Let runners record their final status before the DB/clients are closed.
            await asyncio.wait(tasks, timeout=10.0)
        if self._scheduler_started:
            self.scheduler.shutdown(wait=False)
            self._scheduler_started = False

    async def reload_schedules(self) -> None:
        if not self._scheduler_started:
            return
        self.scheduler.remove_all_jobs()
        schedules = await self.db.list_schedules()
        for sch in schedules:
            if not sch.get("enabled"):
                continue
            sid = int(sch["id"])
            try:
                raw_params = sch.get("params_json") or "{}"
                parsed_params = json.loads(raw_params) if isinstance(raw_params, str) else (raw_params or {})
                if not isinstance(parsed_params, dict):
                    parsed_params = {}
                self.validate_schedule(
                    job_type=str(sch.get("job_type") or ""),
                    cron_expr=str(sch.get("cron_expr") or ""),
                    chat_id=sch.get("chat_id"),
                    params=parsed_params,
                )
                trigger = CronTrigger.from_crontab(str(sch["cron_expr"]).strip())
                job = self.scheduler.add_job(
                    self._run_scheduled_job,
                    trigger=trigger,
                    args=[sch],
                    id=f"schedule_{sid}",
                    replace_existing=True,
                )
                next_run = job.next_run_time.isoformat() if job.next_run_time else None
                await self.db.update_schedule(sid, next_run_at=next_run)
            except Exception as exc:
                logger.warning("Invalid cron schedule %s (%s): %s", sid, sch.get("cron_expr"), exc)

    async def _run_scheduled_job(self, sch: dict[str, Any]) -> None:
        raw_params = sch.get("params_json") or "{}"
        try:
            params = json.loads(raw_params) if isinstance(raw_params, str) else (raw_params or {})
            if not isinstance(params, dict):
                params = {}
        except json.JSONDecodeError:
            params = {}

        jtype = str(sch["job_type"])
        cid = sch.get("chat_id")
        acc_id = params.get("account_id")
        if acc_id is not None:
            try:
                acc_id = int(acc_id)
            except (TypeError, ValueError):
                acc_id = None

        if jtype == "scrape_public" and not str(params.get("target") or "").strip():
            if cid is not None:
                c = await self.db.get_chat(int(cid))
                if c and c.get("username"):
                    params = {**params, "target": c["username"]}

        sid = int(sch["id"])
        next_run: str | None = None
        if self._scheduler_started:
            ap_job = self.scheduler.get_job(f"schedule_{sid}")
            if ap_job and ap_job.next_run_time:
                next_run = ap_job.next_run_time.isoformat()
        await self.db.update_schedule(sid, last_run_at=utcnow_iso(), next_run_at=next_run)
        await self.submit_job(job_type=jtype, account_id=acc_id, chat_id=cid, params=params)

    async def _select_initial_account(
        self,
        explicit_account_id: int | None,
        tried: set[int],
    ) -> int | None:
        if explicit_account_id is not None:
            return explicit_account_id
        healthy_id = await self.scraper.accounts.get_healthy_account_id(exclude=tried)
        if healthy_id is not None:
            return healthy_id
        default_acc = await self.db.get_default_account()
        return int(default_acc["id"]) if default_acc else None

    async def submit_job(
        self,
        job_type: str,
        account_id: int | None = None,
        chat_id: int | None = None,
        params: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        params = dict(params or {})
        chat_title = params.get("target") or ""
        if chat_id is not None:
            c = await self.db.get_chat(chat_id)
            if c:
                chat_title = c["title"]

        stored_params = dict(params)
        if stored_params.get("proxy_url"):
            # Job rows are returned by /api/jobs and broadcast over /ws: never persist proxy credentials.
            stored_params["proxy_url"] = mask_proxy_url(str(stored_params["proxy_url"]))
        job_row = await self.db.create_job(
            job_type=job_type,
            account_id=account_id,
            chat_id=chat_id,
            chat_title=str(chat_title),
            params=stored_params,
        )
        jid = int(job_row["id"])
        cancel_ev = asyncio.Event()
        pause_ev = asyncio.Event()

        async def _runner() -> None:
            await self.db.update_job(jid, status="running", started_at=utcnow_iso(), message="Starting...")
            await self._broadcast_job(jid)

            async def on_progress(cur: int, total: int, msg: str) -> None:
                await self.db.update_job(
                    jid,
                    progress_current=cur,
                    progress_total=total,
                    items_saved=cur,
                    message=msg,
                )
                await self._broadcast_job(jid)

            active_account_id: int | None = account_id
            quarantined_emitted: set[int | None] = set()

            async def _run_mtproto_attempt(acc_id: int | None) -> dict[str, Any]:
                if job_type == "scrape_messages":
                    if chat_id is None:
                        raise ValueError("chat_id is required for this job type")
                    res = await self.scraper.scrape_messages(
                        chat_id=chat_id,
                        account_id=acc_id,
                        limit=int(params.get("limit") or 500),
                        incremental=bool(params.get("incremental", False)),
                        resume_backfill=bool(params.get("resume_backfill", False)),
                        date_from=params.get("date_from") or None,
                        date_to=params.get("date_to") or None,
                        topic_id=params.get("topic_id"),
                        include_comments=bool(params.get("include_comments", False)),
                        download_media=bool(params.get("download_media", False)),
                        media_types=params.get("media_types") or None,
                        max_media_mb=params.get("max_media_mb"),
                        harvest_senders=bool(params.get("harvest_senders", True)),
                        on_progress=on_progress,
                        cancel_event=cancel_ev,
                        pause_event=pause_ev,
                    )
                    await self.db.update_job(
                        jid,
                        items_saved=res.get("messages_saved", 0),
                        media_downloaded=res.get("media_downloaded", 0),
                        errors_count=res.get("errors", 0),
                    )
                    return res

                if job_type == "scrape_members":
                    if chat_id is None:
                        raise ValueError("chat_id is required for this job type")
                    res = await self.scraper.scrape_members(
                        chat_id=chat_id,
                        account_id=acc_id,
                        limit=int(params.get("limit") or 5000),
                        aggressive=bool(params.get("aggressive", False)),
                        fetch_bio=bool(params.get("fetch_bio", False)),
                        download_avatars=bool(params.get("download_avatars", False)),
                        confirm_danger=bool(params.get("confirm_danger", False)),
                        on_progress=on_progress,
                        cancel_event=cancel_ev,
                        pause_event=pause_ev,
                    )
                    await self.db.update_job(jid, items_saved=res.get("members_saved", 0))
                    return res

                if job_type == "download_media":
                    res = await self.scraper.download_missing_media(
                        chat_id=chat_id,
                        account_id=acc_id,
                        limit=int(params.get("limit") or 200),
                        media_types=params.get("media_types") or None,
                        max_media_mb=params.get("max_media_mb"),
                        on_progress=on_progress,
                        cancel_event=cancel_ev,
                        pause_event=pause_ev,
                    )
                    downloaded = int(res.get("media_downloaded", res.get("downloaded", 0)) or 0)
                    await self.db.update_job(
                        jid,
                        items_saved=downloaded,
                        media_downloaded=downloaded,
                        errors_count=int(res.get("errors", 0) or 0),
                    )
                    return res

                if job_type == "discover_channels":
                    target_val = params.get("target") or chat_id
                    if target_val is None:
                        raise ValueError("target or chat_id is required for discover_channels")
                    res = await self.scraper.discover_similar_channels(
                        target=target_val,
                        account_id=acc_id,
                        depth=int(params.get("depth") or 1),
                        max_channels=int(params.get("max_channels") or 40),
                        include_forwards=bool(params.get("include_forwards", True)),
                        on_progress=on_progress,
                    )
                    await self.db.update_job(jid, items_saved=len(res.get("recommendations", [])))
                    return res

                if job_type == "scrape_stories":
                    if chat_id is None:
                        raise ValueError("chat_id is required for scrape_stories")
                    res = await self.scraper.scrape_stories(
                        chat_id=chat_id,
                        account_id=acc_id,
                        download_media=bool(params.get("download_media", True)),
                        on_progress=on_progress,
                    )
                    await self.db.update_job(
                        jid,
                        items_saved=res.get("stories_saved", 0),
                        media_downloaded=res.get("media_downloaded", 0),
                    )
                    return res

                raise ValueError(f"Unknown MTProto job_type: {job_type}")

            try:
                result: dict[str, Any] = {}
                if job_type == "scrape_public":
                    target = str(params.get("target") or "").strip()
                    if not target:
                        raise ValueError("target is required for scrape_public")
                    result = await self.public_scraper.scrape(
                        target=target,
                        limit=int(params.get("limit") or 200),
                        download_media=bool(params.get("download_media", False)),
                        resume_backfill=bool(params.get("resume_backfill", False)),
                        proxy_url=str(params.get("proxy_url") or ""),
                        on_progress=on_progress,
                        cancel_event=cancel_ev,
                        pause_event=pause_ev,
                    )
                    await self.db.update_job(
                        jid,
                        chat_id=result.get("chat_id"),
                        chat_title=result.get("title") or target,
                        items_saved=result.get("messages_saved", 0),
                        media_downloaded=result.get("media_downloaded", 0),
                    )
                elif job_type in MTPROTO_JOB_TYPES:
                    if job_type in ("scrape_messages", "scrape_members") and chat_id is None:
                        raise ValueError("chat_id is required for this job type")

                    tried: set[int] = set()
                    failovers = 0
                    active_account_id = await self._select_initial_account(account_id, tried)

                    while True:
                        if active_account_id is not None:
                            tried.add(active_account_id)
                            await self.db.update_job(jid, account_id=active_account_id)

                        try:
                            async with self._account_slot(active_account_id, jid, cancel_ev) as acquired:
                                if not acquired or cancel_ev.is_set():
                                    break
                                result = await _run_mtproto_attempt(active_account_id)
                            break
                        except (FloodWaitExceededError, AccountSafetyError) as exc:
                            if isinstance(exc, AccountSafetyError) and active_account_id not in quarantined_emitted:
                                quarantined_emitted.add(active_account_id)
                                await self._emit(
                                    {
                                        "type": "account_quarantined",
                                        "account_id": active_account_id,
                                        "job_id": jid,
                                        "reason": str(exc),
                                    }
                                )

                            if account_id is None and failovers < MAX_ACCOUNT_FAILOVERS and not cancel_ev.is_set():
                                next_acc_id = await self.scraper.accounts.get_healthy_account_id(exclude=tried)
                                if next_acc_id is not None:
                                    failovers += 1
                                    logger.warning(
                                        "Job %s failover #%s: account %s -> %s (%s)",
                                        jid,
                                        failovers,
                                        active_account_id,
                                        next_acc_id,
                                        exc,
                                    )
                                    active_account_id = next_acc_id
                                    await self.db.update_job(
                                        jid,
                                        account_id=next_acc_id,
                                        message=f"Failover #{failovers}: switching to account #{next_acc_id} ({str(exc)[:140]})",
                                    )
                                    await self._broadcast_job(jid)
                                    continue
                            raise
                elif job_type == "ai_classify":
                    result = await self.ai_engine.classify_messages(
                        chat_id=chat_id,
                        limit=int(params.get("limit") or 50),
                        only_unclassified=bool(params.get("only_unclassified", True)),
                        custom_categories=str(params.get("custom_categories") or ""),
                        provider=params.get("provider"),
                        model=params.get("model"),
                    )
                    await self.db.update_job(jid, items_saved=result.get("classified", 0))
                elif job_type == "ai_digest":
                    result = await self.ai_engine.generate_digest(
                        chat_id=chat_id,
                        date_from=str(params.get("date_from") or ""),
                        date_to=str(params.get("date_to") or ""),
                        limit=int(params.get("limit") or 150),
                        language=str(params.get("language") or "Turkish"),
                        custom_focus=str(params.get("custom_focus") or ""),
                        provider=params.get("provider"),
                        model=params.get("model"),
                    )
                elif job_type == "ai_ocr":
                    result = await self.ai_engine.ocr_media(
                        chat_id=chat_id,
                        limit=int(params.get("limit") or 25),
                        only_missing=bool(params.get("only_missing", True)),
                        provider=params.get("provider"),
                    )
                    await self.db.update_job(jid, items_saved=result.get("extracted", 0))
                elif job_type == "ai_transcribe":
                    result = await self.ai_engine.transcribe_media(
                        chat_id=chat_id,
                        limit=int(params.get("limit") or 20),
                        only_missing=bool(params.get("only_missing", True)),
                    )
                    await self.db.update_job(jid, items_saved=result.get("transcribed", 0))
                elif job_type == "ai_translate":
                    result = await self.ai_engine.translate_messages(
                        chat_id=chat_id,
                        target_lang=str(params.get("target_lang") or "Turkish"),
                        limit=int(params.get("limit") or 40),
                        only_untranslated=bool(params.get("only_untranslated", True)),
                        provider=params.get("provider"),
                        model=params.get("model"),
                    )
                    await self.db.update_job(jid, items_saved=result.get("translated", 0))
                elif job_type == "ai_embed":
                    result = await self.ai_engine.index_embeddings(
                        chat_id=chat_id,
                        limit=int(params.get("limit") or 200),
                    )
                    await self.db.update_job(jid, items_saved=result.get("indexed", 0))
                else:
                    raise ValueError(f"Unknown job_type: {job_type}")

                final_status = "cancelled" if cancel_ev.is_set() else "completed"
                await self.db.update_job(
                    jid,
                    status=final_status,
                    message="Cancelled by user" if final_status == "cancelled" else "Completed successfully",
                    result=result,
                    finished_at=utcnow_iso(),
                )
            except asyncio.CancelledError:
                await self.db.update_job(jid, status="cancelled", message="Cancelled", finished_at=utcnow_iso())
            except FloodWaitExceededError as exc:
                logger.warning("Job %s paused due to FloodWait: %s", jid, exc)
                wait_s = getattr(exc, "seconds", None)
                wait_msg = str(exc).strip() or (
                    f"Paused due to Telegram FloodWait ({wait_s}s)" if wait_s else "Paused due to Telegram FloodWait"
                )
                # The runner exits here, so the job cannot be resumed in-place: mark it failed
                # (re-run later; scrapes resume from their checkpoint).
                await self.db.update_job(
                    jid,
                    status="failed",
                    message=wait_msg[:400],
                    errors_count=1,
                    finished_at=utcnow_iso(),
                )
            except AccountSafetyError as exc:
                logger.error("Job %s failed due to account quarantine/safety error: %s", jid, exc)
                if active_account_id not in quarantined_emitted:
                    quarantined_emitted.add(active_account_id)
                    await self._emit(
                        {
                            "type": "account_quarantined",
                            "account_id": active_account_id,
                            "job_id": jid,
                            "reason": str(exc),
                        }
                    )
                await self.db.update_job(
                    jid,
                    status="failed",
                    message=f"Account safety quarantine: {exc}"[:400],
                    errors_count=1,
                    finished_at=utcnow_iso(),
                )
            except Exception as exc:
                logger.exception("Job %s failed: %s", jid, exc)
                await self.db.update_job(
                    jid,
                    status="failed",
                    message=str(exc)[:400],
                    errors_count=1,
                    finished_at=utcnow_iso(),
                )
            finally:
                self.running.pop(jid, None)
                await self._broadcast_job(jid)

        task = asyncio.create_task(_runner())
        self.running[jid] = RunningJob(job_id=jid, task=task, cancel_event=cancel_ev, pause_event=pause_ev)
        return job_row

    async def _broadcast_job(self, job_id: int) -> None:
        job = await self.db.get_job(job_id)
        if job:
            await self._emit({"type": "job_update", "job": job})

    async def pause_job(self, job_id: int) -> dict[str, Any] | None:
        rj = self.running.get(job_id)
        if rj and not rj.task.done():
            job = await self.db.get_job(job_id)
            if job and job.get("job_type") not in PAUSABLE_JOB_TYPES:
                raise ValueError(f"Job type '{job.get('job_type')}' does not support pause; cancel it instead.")
            rj.pause_event.set()
            await self.db.update_job(job_id, status="paused", message="Paused by user")
            await self._broadcast_job(job_id)
        return await self.db.get_job(job_id)

    async def resume_job(self, job_id: int) -> dict[str, Any] | None:
        rj = self.running.get(job_id)
        if rj:
            rj.pause_event.clear()
            await self.db.update_job(job_id, status="running", message="Resumed")
            await self._broadcast_job(job_id)
        return await self.db.get_job(job_id)

    async def cancel_job(self, job_id: int) -> dict[str, Any] | None:
        rj = self.running.get(job_id)
        if rj:
            rj.cancel_event.set()
            rj.pause_event.clear()
            job = await self.db.get_job(job_id)
            if job and job.get("job_type") not in PAUSABLE_JOB_TYPES:
                # AI/discovery jobs don't poll cancel_event; interrupt the task directly.
                rj.task.cancel()
            await self.db.update_job(job_id, status="cancelled", message="Cancelling...")
            await self._broadcast_job(job_id)
        return await self.db.get_job(job_id)
