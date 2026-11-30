import React, { useEffect, useState } from "react";
import { Download, Pause, Play, Plus, Power, Trash2, XCircle } from "lucide-react";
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
      notify("Bu görev türü için bir kanal veya grup seç.", "err");
      return;
    }
    if (needsTarget && !schForm.target.trim()) {
      notify("Açık kanal için @kanaladi veya t.me/kanaladi gir.", "err");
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
      notify("Zamanlanmış görev eklendi.");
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
      notify(`${s.enabled ? "Duraklatıldı" : "Yeniden başlatıldı"}: ${s.name}`);
      load();
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const statusTone = (st: string) =>
    st === "completed"
      ? "text-emerald-400"
      : st === "running"
      ? "text-sky-400"
      : st === "paused"
      ? "text-amber-400"
      : st === "failed"
      ? "text-rose-400"
      : "text-slate-500";

  const fieldCls =
    "bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-sky-500";

  return (
    <div className="space-y-10">
      {/* Export */}
      <section>
        <h3 className="text-lg font-semibold text-white mb-1">Dışa aktar</h3>
        <p className="text-sm text-slate-400 mb-4 max-w-2xl">
          Arşivi dosya olarak indir. Kanal seçmezsen tüm arşiv, arama kutusunu doldurursan yalnız eşleşen mesajlar aktarılır.
        </p>
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 flex flex-wrap items-center gap-3 text-sm">
          <select
            value={expForm.format}
            onChange={(e) => setExpForm({ ...expForm, format: e.target.value })}
            aria-label="Dosya biçimi"
            className={fieldCls}
          >
            <option value="xlsx">Excel (.xlsx, 4 sayfa)</option>
            <option value="json">JSON (tüm üst veri)</option>
            <option value="jsonl">JSONL (yapay zekâ ve veri işleme)</option>
            <option value="csv">CSV (UTF-8 BOM)</option>
            <option value="members_csv">Üyeler, CSV</option>
            <option value="members_json">Üyeler, JSON</option>
            <option value="html">HTML arşiv (Telegram görünümü)</option>
            <option value="markdown">Markdown rapor (Obsidian)</option>
            <option value="sqlite">SQLite yedek, filtrelenmiş (.db)</option>
            <option value="edgelist_csv">Gephi ağ dosyası, CSV</option>
            <option value="graph_json">Kanal ağı, JSON</option>
          </select>
          <select
            value={expForm.chat_id}
            onChange={(e) => setExpForm({ ...expForm, chat_id: e.target.value })}
            aria-label="Kanal"
            className={`${fieldCls} max-w-full`}
          >
            <option value="">Tüm kanallar</option>
            {chats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          <input
            value={expForm.q}
            onChange={(e) => setExpForm({ ...expForm, q: e.target.value })}
            placeholder="Arama filtresi (isteğe bağlı)"
            aria-label="Arama filtresi"
            className={`${fieldCls} w-full sm:w-56`}
          />
          <label className="flex items-center gap-1.5 text-sm text-slate-300">
            <input
              type="checkbox"
              checked={expForm.include_members}
              onChange={(e) => setExpForm({ ...expForm, include_members: e.target.checked })}
              className="accent-sky-500"
            />
            Üyeleri de ekle
          </label>
          <button
            disabled={expBusy}
            onClick={runExport}
            className="inline-flex items-center gap-1.5 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold px-4 py-2 rounded-xl cursor-pointer disabled:opacity-50"
          >
            <Download className="w-4 h-4" /> {expBusy ? "Hazırlanıyor" : "Dışa aktar"}
          </button>
        </div>

        {exportsList.length > 0 && (
          <div className="mt-6">
            <h4 className="text-sm font-medium text-slate-400 mb-1">Son dışa aktarılanlar</h4>
            <ul className="divide-y divide-slate-800 border-t border-slate-800">
              {exportsList.slice(0, 9).map((f) => (
                <li key={f.file_name}>
                  <a
                    href={authUrl(`/api/exports/${encodeURIComponent(f.file_name)}`)}
                    download={f.file_name}
                    className="group flex items-center justify-between gap-3 py-2.5 text-sm"
                  >
                    <span className="min-w-0 truncate font-medium text-white group-hover:underline underline-offset-4">
                      {f.file_name}
                    </span>
                    <span className="flex items-center gap-3 shrink-0 text-xs text-slate-500">
                      <span className="hidden sm:inline">
                        {formatBytes(f.size_bytes)} · {formatDate(f.modified_at)}
                      </span>
                      <span className="sm:hidden">{formatBytes(f.size_bytes)}</span>
                      <Download className="w-4 h-4 text-sky-400" />
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Jobs */}
      <section>
        <h3 className="text-lg font-semibold text-white mb-4">
          İşler <span className="text-slate-500 font-normal">({jobs.length})</span>
        </h3>
        {jobs.length === 0 ? (
          <p className="text-sm text-slate-500">Henüz iş çalışmadı. Bir kanalı arşivlediğinde burada görünür.</p>
        ) : (
          <ul className="divide-y divide-slate-800 border-t border-slate-800">
            {jobs.map((j) => {
              const pct = j.progress_total > 0 ? Math.min(100, Math.round((j.progress_current / j.progress_total) * 100)) : 0;
              const canPause = PAUSABLE_JOB_TYPES.has(j.job_type);
              return (
                <li key={j.id} className="py-3 space-y-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 font-medium text-white">
                      <span className="text-slate-500">#{j.id}</span> {j.job_type}
                      <span className="text-slate-500"> · </span>
                      <span className="text-slate-300">{j.chat_title || "—"}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`font-medium ${statusTone(j.status)}`}>{j.status}</span>
                      {canPause && j.status === "running" && (
                        <button
                          onClick={() => apiFetch(`/api/jobs/${j.id}/pause`, { method: "POST" }).then(load)}
                          className="text-amber-400 hover:bg-amber-500/10 p-1 rounded cursor-pointer"
                          title="Duraklat"
                          aria-label="Duraklat"
                        >
                          <Pause className="w-4 h-4" />
                        </button>
                      )}
                      {canPause && j.status === "paused" && (
                        <button
                          onClick={() => apiFetch(`/api/jobs/${j.id}/resume`, { method: "POST" }).then(load)}
                          className="text-emerald-400 hover:bg-emerald-500/10 p-1 rounded cursor-pointer"
                          title="Devam et"
                          aria-label="Devam et"
                        >
                          <Play className="w-4 h-4" />
                        </button>
                      )}
                      {(j.status === "running" || j.status === "paused") && (
                        <button
                          onClick={() => apiFetch(`/api/jobs/${j.id}/cancel`, { method: "POST" }).then(load)}
                          className="text-rose-400 hover:bg-rose-500/10 p-1 rounded cursor-pointer"
                          title="İptal et"
                          aria-label="İptal et"
                        >
                          <XCircle className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                  {(j.status === "running" || j.status === "paused") && j.progress_total > 0 && (
                    <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                      <div className="h-full bg-sky-600 transition-all" style={{ width: `${pct}%` }} />
                    </div>
                  )}
                  <div className="flex flex-wrap justify-between text-xs text-slate-500 gap-x-3 gap-y-0.5">
                    <span className="truncate min-w-0">{j.message}</span>
                    <span className="shrink-0">
                      {j.items_saved} kayıt · {j.media_downloaded} medya · {formatDate(j.created_at)}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Schedules */}
      <section className="pb-6">
        <h3 className="text-lg font-semibold text-white mb-1">Zamanlanmış görevler</h3>
        <p className="text-sm text-slate-400 mb-4 max-w-2xl">
          Bir işi düzenli aralıklarla kendiliğinden çalıştır. Sıklığı cron biçiminde yaz; varsayılan her 6 saatte bir.
        </p>
        <form
          onSubmit={addSchedule}
          className="rounded-2xl border border-slate-800 bg-slate-900 p-5 flex flex-wrap gap-2 text-sm"
        >
          <input
            required
            value={schForm.name}
            onChange={(e) => setSchForm({ ...schForm, name: e.target.value })}
            placeholder="Görev adı (ör. 6 saatte bir yeni mesajlar)"
            aria-label="Görev adı"
            className={`${fieldCls} flex-1 min-w-44`}
          />
          <select
            value={schForm.job_type}
            onChange={(e) => setSchForm({ ...schForm, job_type: e.target.value, chat_id: "", target: "" })}
            aria-label="Görev türü"
            className={fieldCls}
          >
            <option value="scrape_messages">Yeni mesajları çek (bağlı hesap)</option>
            <option value="scrape_public">Açık kanalı arşivle (t.me/s)</option>
            <option value="download_media">Eksik medyayı indir (bağlı hesap)</option>
            <option value="ai_digest">Yapay zekâ özeti çıkar</option>
          </select>

          {schForm.job_type === "scrape_public" ? (
            <input
              required
              value={schForm.target}
              onChange={(e) => setSchForm({ ...schForm, target: e.target.value })}
              placeholder="@kanaladi veya t.me/kanaladi"
              aria-label="Kanal"
              className={`${fieldCls} w-full sm:w-52`}
            />
          ) : (
            <select
              required={schForm.job_type === "scrape_messages" || schForm.job_type === "download_media"}
              value={schForm.chat_id}
              onChange={(e) => setSchForm({ ...schForm, chat_id: e.target.value })}
              aria-label="Kanal"
              className={`${fieldCls} max-w-full sm:max-w-52`}
            >
              <option value="">{schForm.job_type === "ai_digest" ? "Tüm kanallar (isteğe bağlı)" : "Kanal seç"}</option>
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
            aria-label="Cron ifadesi"
            className={`${fieldCls} w-36 font-mono text-xs`}
          />
          <button className="inline-flex items-center gap-1 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold px-4 py-2 rounded-xl cursor-pointer">
            <Plus className="w-4 h-4" /> Görevi ekle
          </button>
        </form>

        <div className="mt-5">
          {schedules.length === 0 ? (
            <p className="text-sm text-slate-500">Henüz zamanlanmış görev yok. Yukarıdaki formdan bir tane ekleyebilirsin.</p>
          ) : (
            <ul className="divide-y divide-slate-800 border-t border-slate-800">
              {schedules.map((s) => {
                let targetLabel = s.chat_title || "Tüm kanallar";
                if (s.job_type === "scrape_public") {
                  try {
                    const p = JSON.parse(s.params_json || "{}");
                    if (p.target) targetLabel = p.target;
                  } catch {}
                }
                const enabled = Boolean(s.enabled);
                return (
                  <li key={s.id} className={`flex items-center justify-between gap-3 py-3 text-sm ${enabled ? "" : "opacity-60"}`}>
                    <div className="min-w-0">
                      <div className="font-medium text-white flex flex-wrap items-center gap-x-2">
                        <span>{s.name}</span>
                        <code className="text-xs text-slate-400">{s.cron_expr}</code>
                        <span className={`text-xs font-medium ${enabled ? "text-emerald-400" : "text-slate-500"}`}>
                          {enabled ? "Açık" : "Duraklatıldı"}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5 break-words">
                        {s.job_type} · {targetLabel} · Sonraki çalışma: {enabled ? formatDate(s.next_run_at) : "duraklatıldı"}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => toggleScheduleEnabled(s)}
                        title={enabled ? "Duraklat" : "Yeniden başlat"}
                        aria-label={enabled ? "Duraklat" : "Yeniden başlat"}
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
                        title="Sil"
                        aria-label="Sil"
                        className="text-rose-400 hover:bg-rose-500/10 p-1.5 rounded-lg cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
