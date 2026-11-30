import React, { useEffect, useState } from "react";
import { CalendarClock, Download, FileSpreadsheet, Pause, Play, Plus, Power, Trash2, XCircle } from "lucide-react";
import { apiFetch, authUrl, ChatItem, ExportFileItem, formatBytes, formatDate, JobItem, ScheduleItem } from "../api";

interface Props {
  notify: (msg: string, tone?: "ok" | "err") => void;
  refreshTick: number;
}

const PAUSABLE_JOB_TYPES = new Set(["scrape_messages", "scrape_public", "scrape_members", "download_media"]);

export default function JobsExportsPage({ notify, refreshTick }: Props) {
  const [jobs, setJobs] = useState<JobItem[]>([]);
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [exportsList, setExportsList] = useState<ExportFileItem[]>([]);
  const [chats, setChats] = useState<ChatItem[]>([]);

  const [expForm, setExpForm] = useState({ format: "xlsx", chat_id: "", q: "", include_members: true });
  const [expBusy, setExpBusy] = useState(false);

  const [schForm, setSchForm] = useState({
    name: "",
    job_type: "scrape_messages",
    chat_id: "",
    target: "",
    cron_expr: "0 */6 * * *",
  });

  const load = async () => {
    try {
      const [j, s, e, c] = await Promise.all([
        apiFetch<JobItem[]>("/api/jobs"),
        apiFetch<ScheduleItem[]>("/api/schedules"),
        apiFetch<ExportFileItem[]>("/api/exports"),
        apiFetch<ChatItem[]>("/api/chats"),
      ]);
      setJobs(j);
      setSchedules(s);
      setExportsList(e);
      setChats(c);
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  const runExport = async () => {
    setExpBusy(true);
    try {
      const res = await apiFetch<any>("/api/exports", {
        method: "POST",
        body: JSON.stringify({
          format: expForm.format,
          chat_id: expForm.chat_id ? Number(expForm.chat_id) : null,
          q: expForm.q,
          include_members: expForm.include_members,
        }),
      });
      notify(`Dışa aktarma hazır: ${res.file_name} (${formatBytes(res.size_bytes)})`);
      load();
    } catch (e: any) {
      notify(e.message, "err");
    } finally {
      setExpBusy(false);
    }
  };

  const addSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    const needsChat = schForm.job_type === "scrape_messages" || schForm.job_type === "download_media";
    const needsTarget = schForm.job_type === "scrape_public";

    if (needsChat && !schForm.chat_id) {
      notify("Bu görev türü için bir hedef sohbet seçmelisin.", "err");
      return;
    }
    if (needsTarget && !schForm.target.trim()) {
      notify("Herkese açık kanal zamanlaması için @kanal veya t.me/kanal hedefi girmelisin.", "err");
      return;
    }

    const params: Record<string, any> =
      schForm.job_type === "scrape_public"
        ? { target: schForm.target.trim(), limit: 200, download_media: false }
        : schForm.job_type === "download_media"
        ? { limit: 200 }
        : schForm.job_type === "ai_digest"
        ? { limit: 150, language: "Turkish" }
        : { incremental: true, limit: 500 };

    try {
      await apiFetch("/api/schedules", {
        method: "POST",
        body: JSON.stringify({
          name: schForm.name,
          job_type: schForm.job_type,
          chat_id: schForm.job_type === "scrape_public" ? null : schForm.chat_id ? Number(schForm.chat_id) : null,
          cron_expr: schForm.cron_expr.trim(),
          params,
        }),
      });
      notify("Zamanlanmış görev eklendi!");
      setSchForm({ name: "", job_type: "scrape_messages", chat_id: "", target: "", cron_expr: "0 */6 * * *" });
      load();
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const toggleScheduleEnabled = async (s: ScheduleItem) => {
    try {
      await apiFetch(`/api/schedules/${s.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !s.enabled }),
      });
      notify(`Zamanlayıcı ${s.enabled ? "duraklatıldı" : "etkinleştirildi"}: ${s.name}`);
      load();
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  return (
    <div className="space-y-6">
      {/* Export Center */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <h3 className="font-semibold text-white flex items-center gap-2">
          <FileSpreadsheet className="w-4 h-4 text-emerald-400" /> 9 Formatlı Dışa Aktarma Merkezi
        </h3>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <select
            value={expForm.format}
            onChange={(e) => setExpForm({ ...expForm, format: e.target.value })}
            className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
          >
            <option value="xlsx">Excel (.xlsx — 4 Sayfa)</option>
            <option value="json">JSON (Tam Metadata)</option>
            <option value="jsonl">JSONL (LLM / Veri Hattı)</option>
            <option value="csv">CSV (UTF-8 BOM)</option>
            <option value="members_csv">Üyeler CSV (.csv)</option>
            <option value="members_json">Üyeler JSON (.json)</option>
            <option value="html">HTML Arşiv (Telegram Tarzı)</option>
            <option value="markdown">Markdown Rapor (Obsidian)</option>
            <option value="sqlite">SQLite Filtrelenmiş Yedek (.db)</option>
            <option value="edgelist_csv">Gephi Ağ CSV (edgelist_csv)</option>
            <option value="graph_json">Kanal Ağı Graph JSON (graph_json)</option>
          </select>
          <select
            value={expForm.chat_id}
            onChange={(e) => setExpForm({ ...expForm, chat_id: e.target.value })}
            className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
          >
            <option value="">Tüm Kanallar</option>
            {chats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          <input
            value={expForm.q}
            onChange={(e) => setExpForm({ ...expForm, q: e.target.value })}
            placeholder="Opsiyonel arama filtresi"
            className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white w-52"
          />
          <label className="flex items-center gap-1.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={expForm.include_members}
              onChange={(e) => setExpForm({ ...expForm, include_members: e.target.checked })}
              className="accent-emerald-500"
            />
            Üyeleri dahil et
          </label>
          <button
            disabled={expBusy}
            onClick={runExport}
            className="inline-flex items-center gap-1.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold px-4 py-2 rounded-xl cursor-pointer disabled:opacity-50"
          >
            <Download className="w-4 h-4" /> {expBusy ? "Üretiliyor..." : "Dışa Aktar"}
          </button>
        </div>

        {exportsList.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2 pt-2">
            {exportsList.slice(0, 9).map((f) => (
              <a
                key={f.file_name}
                href={authUrl(`/api/exports/${encodeURIComponent(f.file_name)}`)}
                download={f.file_name}
                className="flex items-center justify-between p-3 rounded-xl bg-slate-950/70 border border-slate-800 hover:border-emerald-500/40 text-xs transition"
              >
                <div className="min-w-0 pr-2">
                  <div className="font-medium text-white truncate">{f.file_name}</div>
                  <div className="text-slate-500">
                    {formatBytes(f.size_bytes)} · {formatDate(f.modified_at)}
                  </div>
                </div>
                <Download className="w-4 h-4 text-emerald-400 shrink-0" />
              </a>
            ))}
          </div>
        )}
      </div>

      {/* Live Job Queue */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
        <h3 className="font-semibold text-white">İş Kuyruğu & İlerleme ({jobs.length})</h3>
        <div className="space-y-2">
          {jobs.length === 0 ? (
            <p className="text-xs text-slate-500">Henüz çalıştırılmış iş yok.</p>
          ) : (
            jobs.map((j) => {
              const pct = j.progress_total > 0 ? Math.min(100, Math.round((j.progress_current / j.progress_total) * 100)) : 0;
              const canPause = PAUSABLE_JOB_TYPES.has(j.job_type);
              return (
                <div key={j.id} className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-white">
                      #{j.id} · {j.job_type} · <span className="text-sky-400">{j.chat_title || "—"}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded-full font-semibold ${
                          j.status === "completed"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : j.status === "running"
                            ? "bg-sky-500/15 text-sky-300"
                            : j.status === "paused"
                            ? "bg-amber-500/15 text-amber-300"
                            : j.status === "failed"
                            ? "bg-rose-500/15 text-rose-300"
                            : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {j.status}
                      </span>
                      {canPause && j.status === "running" && (
                        <button
                          onClick={() => apiFetch(`/api/jobs/${j.id}/pause`, { method: "POST" }).then(load)}
                          className="text-amber-300 hover:bg-amber-500/10 p-1 rounded cursor-pointer"
                          title="Duraklat"
                        >
                          <Pause className="w-4 h-4" />
                        </button>
                      )}
                      {canPause && j.status === "paused" && (
                        <button
                          onClick={() => apiFetch(`/api/jobs/${j.id}/resume`, { method: "POST" }).then(load)}
                          className="text-emerald-300 hover:bg-emerald-500/10 p-1 rounded cursor-pointer"
                          title="Devam Et"
                        >
                          <Play className="w-4 h-4" />
                        </button>
                      )}
                      {(j.status === "running" || j.status === "paused") && (
                        <button
                          onClick={() => apiFetch(`/api/jobs/${j.id}/cancel`, { method: "POST" }).then(load)}
                          className="text-rose-400 hover:bg-rose-500/10 p-1 rounded cursor-pointer"
                          title="İptal Et"
                        >
                          <XCircle className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                  {(j.status === "running" || j.status === "paused") && j.progress_total > 0 && (
                    <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                      <div className="h-full bg-sky-500 transition-all" style={{ width: `${pct}%` }} />
                    </div>
                  )}
                  <div className="flex justify-between text-slate-400 gap-2">
                    <span className="truncate">{j.message}</span>
                    <span className="shrink-0">
                      {j.items_saved} kayıt · {j.media_downloaded} medya · {formatDate(j.created_at)}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Cron Scheduler */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <h3 className="font-semibold text-white flex items-center gap-2">
          <CalendarClock className="w-4 h-4 text-violet-400" /> Otomatik Zamanlayıcı (Cron)
        </h3>
        <form onSubmit={addSchedule} className="flex flex-wrap gap-2 text-sm">
          <input
            required
            value={schForm.name}
            onChange={(e) => setSchForm({ ...schForm, name: e.target.value })}
            placeholder="Görev adı (ör. 6 Saatlik Artımlı Sync)"
            className="flex-1 min-w-44 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
          />
          <select
            value={schForm.job_type}
            onChange={(e) => setSchForm({ ...schForm, job_type: e.target.value, chat_id: "", target: "" })}
            className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
          >
            <option value="scrape_messages">Artımlı Mesaj Sync (MTProto)</option>
            <option value="scrape_public">Herkese Açık Kanal (t.me/s)</option>
            <option value="download_media">Eksik Medya İndir (MTProto)</option>
            <option value="ai_digest">Otomatik AI Özeti</option>
          </select>

          {schForm.job_type === "scrape_public" ? (
            <input
              required
              value={schForm.target}
              onChange={(e) => setSchForm({ ...schForm, target: e.target.value })}
              placeholder="@kanal veya t.me/kanal *"
              className="w-48 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
          ) : (
            <select
              required={schForm.job_type === "scrape_messages" || schForm.job_type === "download_media"}
              value={schForm.chat_id}
              onChange={(e) => setSchForm({ ...schForm, chat_id: e.target.value })}
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white max-w-52"
            >
              <option value="">
                {schForm.job_type === "ai_digest" ? "Tüm Kanallar (opsiyonel)" : "Hedef Seç *"}
              </option>
              {chats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          )}

          <input
            required
            value={schForm.cron_expr}
            onChange={(e) => setSchForm({ ...schForm, cron_expr: e.target.value })}
            placeholder="0 */6 * * *"
            className="w-36 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white font-mono text-xs"
          />
          <button className="inline-flex items-center gap-1 bg-violet-500 hover:bg-violet-400 text-white font-semibold px-4 py-2 rounded-xl cursor-pointer">
            <Plus className="w-4 h-4" /> Ekle
          </button>
        </form>
        <div className="space-y-2">
          {schedules.length === 0 ? (
            <p className="text-xs text-slate-500">Henüz zamanlanmış görev yok.</p>
          ) : (
            schedules.map((s) => {
              let targetLabel = s.chat_title || "Tüm Kanallar";
              if (s.job_type === "scrape_public") {
                try {
                  const p = JSON.parse(s.params_json || "{}");
                  if (p.target) targetLabel = p.target;
                } catch {}
              }
              const enabled = Boolean(s.enabled);
              return (
                <div
                  key={s.id}
                  className={`flex items-center justify-between p-3 rounded-xl border text-xs transition ${
                    enabled
                      ? "bg-slate-950/70 border-slate-800"
                      : "bg-slate-950/30 border-slate-800/50 opacity-60"
                  }`}
                >
                  <div>
                    <div className="font-semibold text-white flex items-center gap-2">
                      <span>{s.name}</span>
                      <code className="text-violet-300">{s.cron_expr}</code>
                      <span
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                          enabled ? "bg-emerald-500/15 text-emerald-300" : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {enabled ? "Aktif" : "Pasif"}
                      </span>
                    </div>
                    <div className="text-slate-400 mt-0.5">
                      {s.job_type} · {targetLabel} · Sonraki: {enabled ? formatDate(s.next_run_at) : "Duraklatıldı"}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => toggleScheduleEnabled(s)}
                      title={enabled ? "Zamanlayıcıyı Duraklat" : "Zamanlayıcıyı Etkinleştir"}
                      className={`p-1.5 rounded-lg cursor-pointer ${
                        enabled
                          ? "text-emerald-400 hover:bg-emerald-500/10"
                          : "text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                      }`}
                    >
                      <Power className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => apiFetch(`/api/schedules/${s.id}`, { method: "DELETE" }).then(load)}
                      title="Zamanlayıcıyı Sil"
                      className="text-rose-400 hover:bg-rose-500/10 p-1.5 rounded-lg cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
