import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Database,
  FileImage,
  MessageSquare,
  QrCode,
  Radio,
  Search,
  Users,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { apiFetch, formatBytes, formatDate, InspectResult, OverviewData, SetupInfo } from "../api";
import { Lang, t } from "../i18n";

interface Props {
  onNavigate: (tab: string, extra?: Record<string, any>) => void;
  notify: (msg: string, tone?: "ok" | "err") => void;
  refreshTick: number;
  lang?: Lang;
  onOpenMcp?: () => void;
}

export default function OverviewPage({ onNavigate, notify, refreshTick, lang = "tr", onOpenMcp }: Props) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [setupInfo, setSetupInfo] = useState<SetupInfo | null>(null);
  const [quickTarget, setQuickTarget] = useState("");
  const [quickLimit, setQuickLimit] = useState(100);
  const [quickMedia, setQuickMedia] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [inspectRes, setInspectRes] = useState<InspectResult | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const [ov, setup] = await Promise.all([
        apiFetch<OverviewData>("/api/overview"),
        apiFetch<SetupInfo>("/api/setup/info").catch(() => null),
      ]);
      setData(ov);
      if (setup) setSetupInfo(setup);
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  const handleInspect = async (e?: React.FormEvent, explicitTarget?: string) => {
    if (e) e.preventDefault();
    const tgt = (explicitTarget ?? quickTarget).trim();
    if (!tgt) return;
    if (explicitTarget) setQuickTarget(explicitTarget);
    setInspecting(true);
    setInspectRes(null);
    try {
      const res = await apiFetch<InspectResult>("/api/chats/inspect", {
        method: "POST",
        body: JSON.stringify({ target: tgt }),
      });
      setInspectRes(res);
    } catch (err: any) {
      notify(err.message, "err");
    } finally {
      setInspecting(false);
    }
  };

  const runPublicScrape = async (limitVal: number, mediaVal: boolean) => {
    const tgt = quickTarget.trim();
    if (!tgt) return;
    setBusy(true);
    try {
      await apiFetch("/api/chats/public-scrape", {
        method: "POST",
        body: JSON.stringify({
          target: tgt,
          limit: limitVal,
          download_media: mediaVal,
        }),
      });
      notify(
        t(
          lang,
          `${tgt} arşivleniyor. İlerleme İşler sayfasında.`,
          `Archiving ${tgt}. Progress is on the Jobs page.`
        )
      );
      load();
    } catch (err: any) {
      notify(err.message, "err");
    } finally {
      setBusy(false);
    }
  };

  const runMtprotoScrape = async () => {
    const tgt = quickTarget.trim();
    if (!tgt) return;
    setBusy(true);
    try {
      const chat = await apiFetch<{ id: number; title?: string }>("/api/chats/resolve", {
        method: "POST",
        body: JSON.stringify({ target: tgt }),
      });
      await apiFetch(`/api/chats/${chat.id}/scrape-messages`, {
        method: "POST",
        body: JSON.stringify({
          limit: quickLimit,
          download_media: quickMedia,
        }),
      });
      notify(
        t(
          lang,
          `${chat.title || tgt} bağlı hesapla arşivleniyor. İlerleme İşler sayfasında.`,
          `Archiving ${chat.title || tgt} with your account. Progress is on the Jobs page.`
        )
      );
      load();
    } catch (err: any) {
      notify(err.message, "err");
    } finally {
      setBusy(false);
    }
  };

  const s = data?.stats;

  const cards = [
    { label: t(lang, "Mesaj", "Messages"), val: s?.messages_count ?? 0, icon: MessageSquare, color: "text-sky-400", tab: "messages" },
    { label: t(lang, "Kanal ve grup", "Channels and groups"), val: s?.chats_count ?? 0, icon: Database, color: "text-emerald-400", tab: "targets" },
    { label: t(lang, "Kişi", "People"), val: s?.users_count ?? 0, icon: Users, color: "text-violet-400", tab: "users" },
    {
      label: t(lang, "Medya dosyası", "Media files"),
      val: s?.media_count ?? 0,
      sub: formatBytes(s?.media_bytes ?? 0),
      icon: FileImage,
      color: "text-amber-400",
      tab: "media",
    },
    {
      label: t(lang, "Canlı izleme", "Live monitor"),
      val: data?.live.active ? t(lang, "Açık", "On") : t(lang, "Kapalı", "Off"),
      sub: t(lang, `${s?.live_chats_count ?? 0} kanal seçili`, `${s?.live_chats_count ?? 0} channels selected`),
      icon: Radio,
      color: data?.live.active ? "text-emerald-400" : "text-slate-400",
      tab: "live",
    },
    {
      label: t(lang, "Okunmamış alarm", "Unread alerts"),
      val: s?.unread_alerts ?? 0,
            icon: Bell,
      color: (s?.unread_alerts ?? 0) > 0 ? "text-rose-400" : "text-slate-400",
      tab: "live",
    },
  ];

  const cl = setupInfo?.checklist;
  const topMax = Math.max(1, ...(data?.top_chats || []).map((c) => c.count));
  const steps = [
    { done: !!cl?.has_messages, label: t(lang, "İlk arşivi çek", "Archive a first channel"), tab: "messages" },
    { done: !!cl?.has_accounts, label: t(lang, "Hesap bağla (gruplar için)", "Connect an account (for groups)"), tab: "accounts" },
    { done: !!cl?.has_ai_key, label: t(lang, "AI anahtarı ekle (özet, çeviri)", "Add an AI key (summaries, translation)"), tab: "ai" },
  ];
  const statusTone: Record<string, string> = {
    completed: "text-emerald-400",
    running: "text-sky-400",
    failed: "text-rose-400",
    cancelled: "text-slate-500",
    paused: "text-amber-400",
  };

  return (
    <div className="space-y-10">
      {/* Paste-a-link: the one thing this screen is for */}
      <section className="max-w-3xl pt-2">
        <h2 className="text-3xl sm:text-[2.6rem] leading-[1.08] font-semibold tracking-[-0.02em] text-white">
          {t(lang, "Bir Telegram linki yapıştır", "Paste a Telegram link")}
        </h2>
        <p className="mt-3 text-[15px] text-slate-400 max-w-xl leading-relaxed">
          {t(
            lang,
            "Açık kanallar hesap olmadan arşivlenir. Gruplar ve gizli kanallar için bağlı bir Telegram hesabı gerekir; link kontrol edilince hangisi olduğu görünür.",
            "Public channels are archived without an account. Groups and private channels need a connected Telegram account; checking the link tells you which it is."
          )}
        </p>

        <form onSubmit={(e) => handleInspect(e)} className="mt-6 flex flex-col sm:flex-row gap-2">
          <label className="sr-only" htmlFor="quick-target">
            {t(lang, "Telegram linki veya kullanıcı adı", "Telegram link or username")}
          </label>
          <input
            id="quick-target"
            value={quickTarget}
            onChange={(e) => setQuickTarget(e.target.value)}
            placeholder={t(lang, "t.me/kanaladi  veya  @kanaladi", "t.me/channelname  or  @channelname")}
            autoComplete="off"
            spellCheck={false}
            className="flex-1 bg-slate-900 border border-slate-700 rounded-xl px-4 py-3.5 text-lg text-white focus:outline-none focus:border-sky-500 focus:ring-4 focus:ring-sky-500/10"
          />
          <button
            type="submit"
            disabled={inspecting || !quickTarget.trim()}
            className="inline-flex items-center justify-center gap-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold px-6 py-3.5 rounded-xl transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Search className="w-4 h-4" />
            {inspecting ? t(lang, "Kontrol ediliyor", "Checking") : t(lang, "Linki kontrol et", "Check link")}
          </button>
        </form>

        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-500">
          <span>{t(lang, "Örnek:", "Try:")}</span>
          {["@durov", "@telegram"].map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => handleInspect(undefined, ex)}
              className="text-sky-400 underline decoration-sky-700 underline-offset-4 hover:decoration-sky-400 cursor-pointer"
            >
              {ex}
            </button>
          ))}
        </div>

        {inspectRes && (
          <div
            className={`mt-5 rounded-2xl border-l-4 border bg-slate-900 p-5 ${
              inspectRes.web_preview_available ? "border-emerald-500/40 border-l-emerald-500" : "border-amber-500/40 border-l-amber-500"
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-lg font-semibold text-white">
                  {inspectRes.title || `@${inspectRes.username}`}
                </div>
                <div className="text-sm text-slate-500 mt-0.5">
                  {inspectRes.username ? `@${inspectRes.username}` : inspectRes.kind}
                  {inspectRes.members_count
                    ? t(lang, `, ${inspectRes.members_count.toLocaleString("tr-TR")} üye`, `, ${inspectRes.members_count.toLocaleString()} members`)
                    : ""}
                </div>
                <p className="text-sm text-slate-300 mt-2 max-w-prose">{inspectRes.explanation}</p>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 text-sm font-medium shrink-0 ${
                  inspectRes.web_preview_available ? "text-emerald-400" : "text-amber-400"
                }`}
              >
                {inspectRes.web_preview_available ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
                {inspectRes.web_preview_available
                  ? t(lang, "Hesap gerekmez", "No account needed")
                  : t(lang, "Hesap gerekir", "Account needed")}
              </span>
            </div>

            {inspectRes.web_preview_available ? (
              <div className="flex flex-wrap items-center gap-2 mt-4">
                <button
                  disabled={busy}
                  onClick={() => runPublicScrape(100, false)}
                  className="inline-flex items-center gap-1.5 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-4 py-2 rounded-lg cursor-pointer disabled:opacity-40"
                >
                  {t(lang, "Son 100 mesajı arşivle", "Archive last 100 messages")}
                </button>
                <button
                  disabled={busy}
                  onClick={() => runPublicScrape(500, true)}
                  className="inline-flex items-center gap-1.5 border border-slate-700 bg-slate-900 hover:bg-slate-800 text-white font-medium text-sm px-4 py-2 rounded-lg cursor-pointer disabled:opacity-40"
                >
                  {t(lang, "Son 500 + medya", "Last 500 with media")}
                </button>
                <div className="flex items-center gap-2 text-sm text-slate-400 sm:ml-2">
                  <input
                    type="number"
                    min={10}
                    max={5000}
                    value={quickLimit}
                    onChange={(e) => setQuickLimit(Number(e.target.value))}
                    aria-label={t(lang, "Mesaj sayısı", "Message count")}
                    className="w-20 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white focus:outline-none focus:border-sky-500"
                  />
                  <label className="flex items-center gap-1.5">
                    <input type="checkbox" checked={quickMedia} onChange={(e) => setQuickMedia(e.target.checked)} className="accent-sky-500" />
                    {t(lang, "medya", "media")}
                  </label>
                  <button
                    disabled={busy}
                    onClick={() => runPublicScrape(quickLimit, quickMedia)}
                    className="text-sky-400 font-medium hover:underline underline-offset-4 cursor-pointer disabled:opacity-40"
                  >
                    {t(lang, "Bu kadarını arşivle", "Archive this many")}
                  </button>
                </div>
              </div>
            ) : (
              inspectRes.kind !== "not_found" && (
                <div className="mt-4">
                  {(s?.connected_accounts ?? 0) > 0 ? (
                    <button
                      disabled={busy}
                      onClick={runMtprotoScrape}
                      className="inline-flex items-center gap-1.5 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-4 py-2 rounded-lg cursor-pointer disabled:opacity-40"
                    >
                      {busy
                        ? t(lang, "Başlatılıyor", "Starting")
                        : t(lang, `Bağlı hesapla arşivle (${quickLimit} mesaj)`, `Archive with connected account (${quickLimit})`)}
                    </button>
                  ) : (
                    <button
                      onClick={() => onNavigate("accounts")}
                      className="inline-flex items-center gap-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-4 py-2 rounded-lg cursor-pointer"
                    >
                      <QrCode className="w-4 h-4" />
                      {t(lang, "QR kodla hesap bağla", "Connect an account with a QR code")}
                    </button>
                  )}
                </div>
              )
            )}
          </div>
        )}

        {/* Setup is a real sequence, so it's numbered */}
        {steps.some((st) => !st.done) && (
          <ol className="mt-7 flex flex-col sm:flex-row sm:flex-wrap gap-x-6 gap-y-2 text-sm">
            {steps.map((st, i) => (
              <li key={st.label}>
                <button
                  onClick={() => onNavigate(st.tab)}
                  className={`inline-flex items-center gap-2 cursor-pointer ${st.done ? "text-slate-500" : "text-slate-300 hover:text-white"}`}
                >
                  <span
                    className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[11px] font-semibold ${
                      st.done ? "bg-emerald-500 text-slate-950" : "border border-slate-600 text-slate-400"
                    }`}
                  >
                    {st.done ? <CheckCircle2 className="w-3.5 h-3.5" /> : i + 1}
                  </span>
                  <span className={st.done ? "line-through decoration-slate-600" : ""}>{st.label}</span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* Archive counters as one ledger strip */}
      <section
        aria-label={t(lang, "Arşiv özeti", "Archive summary")}
        className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-px bg-slate-800 border-y border-slate-800"
      >
        {cards.map((c) => (
          <button
            key={c.label}
            onClick={() => onNavigate(c.tab)}
            className="flex flex-col items-start justify-start text-left bg-slate-950 px-4 py-5 hover:bg-slate-900 transition cursor-pointer"
          >
            <div className="text-[13px] text-slate-500">{c.label}</div>
            <div className="mt-1.5 text-[1.9rem] leading-none font-semibold text-white tracking-tight">
              {c.tab === "live" && data?.live.active ? <span className="marker">{c.val}</span> : typeof c.val === "number" ? c.val.toLocaleString("tr-TR") : c.val}
            </div>
            {c.sub && <div className="text-xs text-slate-500 mt-2 truncate">{c.sub}</div>}
          </button>
        ))}
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-x-10 gap-y-10">
        <section className="xl:col-span-2">
          <div className="flex items-baseline justify-between mb-4">
            <h3 className="text-lg font-semibold text-white">{t(lang, "Son 14 gün, günlük mesaj", "Messages per day, last 14 days")}</h3>
            <button onClick={() => onNavigate("analytics")} className="text-sm text-sky-400 hover:underline underline-offset-4 cursor-pointer">
              {t(lang, "Analitik", "Analytics")}
            </button>
          </div>
          <div className="h-64">
            {data && data.volume_by_day.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={data.volume_by_day} margin={{ top: 6, right: 6, left: -18, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke="#d9e0da" />
                  <XAxis
                    dataKey="day"
                    stroke="#8a948c"
                    fontSize={11}
                    tickLine={false}
                    axisLine={{ stroke: "#c3ccc4" }}
                    tickFormatter={(d: string) => d.slice(5).replace("-", ".")}
                  />
                  <YAxis stroke="#8a948c" fontSize={11} tickLine={false} axisLine={false} allowDecimals={false} />
                  <Tooltip
                    cursor={{ stroke: "#8a948c", strokeDasharray: "3 3" }}
                    contentStyle={{ background: "#f6f8f5", border: "1px solid #c3ccc4", borderRadius: 7, fontSize: 12 }}
                    labelStyle={{ color: "#4b544d" }}
                    formatter={(v: number) => [v.toLocaleString("tr-TR"), t(lang, "mesaj", "messages")]}
                  />
                  <Area type="monotone" dataKey="count" stroke="#0e5e52" strokeWidth={2} fill="#0e5e52" fillOpacity={0.08} />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-slate-500 text-sm border border-dashed border-slate-700 rounded-2xl">
                {t(lang, "Grafik ilk arşivden sonra dolar.", "The chart fills in after your first archive.")}
              </div>
            )}
          </div>
        </section>

        <section>
          <h3 className="text-lg font-semibold text-white mb-4">{t(lang, "En çok mesajı olanlar", "Most messages")}</h3>
          {(data?.top_chats || []).length === 0 ? (
            <p className="text-sm text-slate-500">{t(lang, "Henüz arşivlenmiş kanal yok.", "No archived channels yet.")}</p>
          ) : (
            <ul className="divide-y divide-slate-800 border-t border-slate-800">
              {data!.top_chats.map((c) => (
                <li key={c.id}>
                  <button
                    onClick={() => onNavigate("messages", { chatId: c.id })}
                    className="w-full text-left py-3 group cursor-pointer"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-[15px] font-medium text-white truncate group-hover:underline underline-offset-4">{c.title}</span>
                      <span className="text-sm text-slate-400 shrink-0">{c.count.toLocaleString("tr-TR")}</span>
                    </div>
                    <div className="mt-1.5 h-1 rounded-full bg-slate-800 overflow-hidden">
                      <div className="h-full bg-sky-600" style={{ width: `${(c.count / topMax) * 100}%` }} />
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-x-10 gap-y-10 pb-6">
        <section>
          <div className="flex items-baseline justify-between mb-3">
            <h3 className="text-lg font-semibold text-white">{t(lang, "Son işler", "Recent jobs")}</h3>
            <button onClick={() => onNavigate("jobs")} className="text-sm text-sky-400 hover:underline underline-offset-4 cursor-pointer">
              {t(lang, "Tümü", "All")}
            </button>
          </div>
          {(data?.recent_jobs || []).length === 0 ? (
            <p className="text-sm text-slate-500">{t(lang, "Henüz iş çalışmadı.", "No jobs have run yet.")}</p>
          ) : (
            <ul className="divide-y divide-slate-800 border-t border-slate-800">
              {data!.recent_jobs.slice(0, 5).map((j) => (
                <li key={j.id} className="py-2.5 text-sm">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-slate-200 truncate">{j.chat_title || j.job_type}</span>
                    <span className={`shrink-0 font-medium ${statusTone[j.status] || "text-slate-400"}`}>{j.status}</span>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5 truncate">
                    {j.job_type}: {j.message || `${j.items_saved}`}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <div className="flex items-baseline justify-between mb-3">
            <h3 className="text-lg font-semibold text-white">{t(lang, "Son alarmlar", "Recent alerts")}</h3>
            <button onClick={() => onNavigate("live")} className="text-sm text-sky-400 hover:underline underline-offset-4 cursor-pointer">
              {t(lang, "Kurallar", "Rules")}
            </button>
          </div>
          {(data?.recent_alerts || []).length === 0 ? (
            <p className="text-sm text-slate-500">{t(lang, "Hiçbir kural tetiklenmedi.", "No rule has fired.")}</p>
          ) : (
            <ul className="divide-y divide-slate-800 border-t border-slate-800">
              {data!.recent_alerts.slice(0, 4).map((a) => (
                <li key={a.id} className="py-2.5">
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="font-medium text-rose-400 truncate">{a.rule_name}</span>
                    <span className="text-xs text-slate-500 shrink-0">{formatDate(a.created_at)}</span>
                  </div>
                  <p className="archive-text !text-[14px] mt-1 line-clamp-2">{a.excerpt}</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h3 className="text-lg font-semibold text-white mb-3">{t(lang, "Sık geçen etiketler", "Frequent tags")}</h3>
          {(data?.top_hashtags || []).length === 0 ? (
            <p className="text-sm text-slate-500">{t(lang, "Arşivde henüz hashtag yok.", "No hashtags in the archive yet.")}</p>
          ) : (
            <div className="flex flex-wrap gap-x-3 gap-y-1.5">
              {data!.top_hashtags.map((h) => (
                <button
                  key={h.value}
                  onClick={() => onNavigate("messages", { entity: h.value })}
                  className="text-sm text-sky-400 hover:underline underline-offset-4 cursor-pointer"
                >
                  {h.value}
                  <span className="text-slate-500 ml-1">{h.count}</span>
                </button>
              ))}
            </div>
          )}
          {(data?.top_domains || []).length > 0 && (
            <>
              <h4 className="text-sm font-medium text-slate-400 mt-6 mb-2">{t(lang, "Paylaşılan alan adları", "Shared domains")}</h4>
              <ul className="space-y-1.5">
                {data!.top_domains.slice(0, 5).map((d) => (
                  <li key={d.value} className="flex items-baseline justify-between text-sm">
                    <button
                      onClick={() => onNavigate("messages", { entity: d.value })}
                      className="text-slate-300 hover:text-sky-400 truncate cursor-pointer"
                    >
                      {d.value}
                    </button>
                    <span className="text-slate-500">{d.count}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {((s?.deleted_messages ?? 0) > 0 || (s?.tracked_edits ?? 0) > 0) && (
            <p className="mt-6 text-sm text-slate-500">
              {t(
                lang,
                `${s?.deleted_messages ?? 0} silinmiş, ${s?.tracked_edits ?? 0} düzenlenmiş mesaj kayıtlı.`,
                `${s?.deleted_messages ?? 0} deleted and ${s?.tracked_edits ?? 0} edited messages on record.`
              )}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
