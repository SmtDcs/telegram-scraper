import React, { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bell,
  Bot,
  CheckCircle2,
  Compass,
  Database,
  Download,
  FileImage,
  KeyRound,
  MessageSquare,
  QrCode,
  Radio,
  Rocket,
  Search,
  Sparkles,
  Trash2,
  Users,
  Zap,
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
          `${tgt} için hesap gerektirmeyen kazıma işi başlatıldı!`,
          `No-login scrape job started for ${tgt}!`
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
          `${chat.title || tgt} için bağlı hesapla kazıma işi başlatıldı!`,
          `MTProto scrape job started for ${chat.title || tgt}!`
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
    { label: t(lang, "Toplam Mesaj", "Total Messages"), val: s?.messages_count ?? 0, icon: MessageSquare, color: "text-sky-400", tab: "messages" },
    { label: t(lang, "Hedef Kanal / Grup", "Channels & Groups"), val: s?.chats_count ?? 0, icon: Database, color: "text-emerald-400", tab: "targets" },
    { label: t(lang, "Kazınan Üyeler", "Scraped Users"), val: s?.users_count ?? 0, icon: Users, color: "text-violet-400", tab: "users" },
    {
      label: t(lang, "İndirilen Medya", "Downloaded Media"),
      val: s?.media_count ?? 0,
      sub: formatBytes(s?.media_bytes ?? 0),
      icon: FileImage,
      color: "text-amber-400",
      tab: "media",
    },
    {
      label: t(lang, "Canlı İzleme", "Live Monitor"),
      val: data?.live.active ? t(lang, "AKTİF", "ACTIVE") : t(lang, "KAPALI", "OFF"),
      sub: t(lang, `${s?.live_chats_count ?? 0} hedef izleniyor`, `${s?.live_chats_count ?? 0} targets active`),
      icon: Radio,
      color: data?.live.active ? "text-emerald-400" : "text-slate-400",
      tab: "live",
    },
    {
      label: t(lang, "Okunmamış Alarm", "Unread Alerts"),
      val: s?.unread_alerts ?? 0,
      sub: `${s?.tracked_edits ?? 0} edit · ${s?.deleted_messages ?? 0} del`,
      icon: Bell,
      color: (s?.unread_alerts ?? 0) > 0 ? "text-rose-400" : "text-slate-400",
      tab: "live",
    },
  ];

  const cl = setupInfo?.checklist;

  return (
    <div className="space-y-6">
      {/* Guided Smart Universal Link Box */}
      <div className="rounded-2xl border border-sky-500/25 bg-gradient-to-br from-slate-900 via-slate-900 to-sky-950/50 p-6 space-y-5 shadow-xl">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2 text-sky-400 text-xs font-semibold uppercase tracking-wider">
              <Zap className="w-4 h-4" />
              {t(lang, "Akıllı Link Tanıyıcı & 1-Tık Kazıma", "Smart Link Inspector & 1-Click Scrape")}
            </div>
            <h2 className="text-xl font-bold text-white">
              {t(
                lang,
                "Hangi Telegram kanalını veya grubunu çekmek istersin?",
                "Which Telegram channel or group do you want to scrape?"
              )}
            </h2>
            <p className="text-sm text-slate-400">
              {t(
                lang,
                "Linki veya @kullanıcı_adını yapıştır. Açık kanalsa hesap gerekmez; grupsa seni tek adımda yönlendiririz.",
                "Paste a link or @username. Public channels work without login; groups guide you in one click."
              )}
            </p>
          </div>
          {onOpenMcp && (
            <button
              onClick={onOpenMcp}
              className="self-start lg:self-auto inline-flex items-center gap-2 bg-slate-950/90 hover:bg-slate-800 border border-sky-500/30 text-sky-300 text-xs font-semibold px-3.5 py-2 rounded-xl cursor-pointer transition shrink-0"
            >
              <Bot className="w-4 h-4 text-sky-400" />
              {t(lang, "AI Ajanına Bağla (MCP)", "Connect AI Agent (MCP)")}
            </button>
          )}
        </div>

        <form onSubmit={(e) => handleInspect(e)} className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              value={quickTarget}
              onChange={(e) => setQuickTarget(e.target.value)}
              placeholder={t(
                lang,
                "@durov, https://t.me/kanal veya https://t.me/grup...",
                "@durov, https://t.me/channel, or https://t.me/group..."
              )}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-10 pr-4 py-3 text-sm text-white focus:outline-none focus:border-sky-500"
            />
          </div>
          <button
            type="submit"
            disabled={inspecting || !quickTarget.trim()}
            className="inline-flex items-center justify-center gap-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-5 py-3 rounded-xl transition cursor-pointer disabled:opacity-50"
          >
            <Search className="w-4 h-4" />
            {inspecting
              ? t(lang, "Kontrol Ediliyor...", "Inspecting...")
              : t(lang, "Kontrol Et & Başlat", "Inspect & Start")}
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
          <span>{t(lang, "Hızlı dene:", "Try examples:")}</span>
          {["@durov", "@telegram"].map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => handleInspect(undefined, ex)}
              className="bg-slate-950/80 hover:bg-slate-800 border border-slate-800 text-sky-300 px-2.5 py-1 rounded-lg cursor-pointer"
            >
              {ex}
            </button>
          ))}
        </div>

        {/* Live Diagnosis Result Card */}
        {inspectRes && (
          <div
            className={`rounded-xl border p-4 space-y-3 ${
              inspectRes.web_preview_available
                ? "bg-emerald-950/25 border-emerald-500/35"
                : "bg-amber-950/25 border-amber-500/35"
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                {inspectRes.web_preview_available ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                ) : (
                  <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
                )}
                <div>
                  <div className="font-semibold text-white text-sm">
                    {inspectRes.title || `@${inspectRes.username}`}{" "}
                    <span className="text-xs font-normal text-slate-400 ml-1">
                      ({inspectRes.kind})
                      {inspectRes.members_count ? ` · ${inspectRes.members_count.toLocaleString()} üye/abone` : ""}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300 mt-0.5">{inspectRes.explanation}</p>
                </div>
              </div>
              <span
                className={`text-[11px] font-semibold px-2.5 py-1 rounded-full self-start ${
                  inspectRes.web_preview_available
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "bg-amber-500/20 text-amber-300"
                }`}
              >
                {inspectRes.web_preview_available
                  ? t(lang, "Giriş Gerekmez", "No Login Needed")
                  : t(lang, "Hesap / MTProto Gerekli", "Account Needed")}
              </span>
            </div>

            {inspectRes.web_preview_available ? (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  disabled={busy}
                  onClick={() => runPublicScrape(100, false)}
                  className="inline-flex items-center gap-1.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs px-3.5 py-2 rounded-lg cursor-pointer disabled:opacity-50"
                >
                  <Rocket className="w-3.5 h-3.5" />
                  {t(lang, "Son 100 Mesaj (Hızlı)", "Last 100 Messages")}
                </button>
                <button
                  disabled={busy}
                  onClick={() => runPublicScrape(500, true)}
                  className="inline-flex items-center gap-1.5 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs px-3.5 py-2 rounded-lg cursor-pointer disabled:opacity-50"
                >
                  <FileImage className="w-3.5 h-3.5" />
                  {t(lang, "Son 500 + Medya", "Last 500 + Media")}
                </button>
                <div className="flex items-center gap-1.5 bg-slate-950/80 border border-slate-800 rounded-lg px-2 py-1">
                  <input
                    type="number"
                    min={10}
                    max={5000}
                    value={quickLimit}
                    onChange={(e) => setQuickLimit(Number(e.target.value))}
                    className="bg-transparent text-xs text-white w-16 focus:outline-none"
                  />
                  <label className="flex items-center gap-1 text-[11px] text-slate-300">
                    <input
                      type="checkbox"
                      checked={quickMedia}
                      onChange={(e) => setQuickMedia(e.target.checked)}
                      className="accent-sky-500"
                    />
                    {t(lang, "Medya", "Media")}
                  </label>
                  <button
                    disabled={busy}
                    onClick={() => runPublicScrape(quickLimit, quickMedia)}
                    className="text-xs bg-slate-800 hover:bg-slate-700 text-white px-2.5 py-1 rounded cursor-pointer"
                  >
                    {t(lang, "Çek", "Scrape")}
                  </button>
                </div>
              </div>
            ) : (
              inspectRes.kind !== "not_found" && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {(s?.connected_accounts ?? 0) > 0 ? (
                    <button
                      disabled={busy}
                      onClick={runMtprotoScrape}
                      className="inline-flex items-center gap-1.5 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs px-4 py-2 rounded-lg cursor-pointer disabled:opacity-50"
                    >
                      <Rocket className="w-3.5 h-3.5" />
                      {busy
                        ? t(lang, "Başlatılıyor...", "Starting...")
                        : t(lang, `Bağlı Hesapla Çek (${quickLimit} mesaj)`, `Scrape via Connected Account (${quickLimit})`)}
                    </button>
                  ) : (
                    <button
                      onClick={() => onNavigate("accounts")}
                      className="inline-flex items-center gap-2 bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold text-xs px-4 py-2 rounded-lg cursor-pointer"
                    >
                      <QrCode className="w-4 h-4" />
                      {t(lang, "60 Saniyede QR ile Hesap Bağla →", "Connect Account via QR (60s) →")}
                    </button>
                  )}
                </div>
              )
            )}
          </div>
        )}

        {/* 3-Step Checklist + Quick Post-Scrape Actions */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-1">
          <div className="rounded-xl bg-slate-950/60 border border-slate-800/80 p-3.5 flex flex-wrap items-center gap-3 text-xs">
            <span className="font-semibold text-slate-300">
              {t(lang, "Kurulum Adımları:", "Setup Checklist:")}
            </span>
            <button
              onClick={() => onNavigate("messages")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border cursor-pointer ${
                cl?.has_messages
                  ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-300"
                  : "bg-slate-900 border-slate-700 text-slate-300"
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              {t(lang, "1. İlk Mesajları Çek", "1. First Scrape")}
            </button>
            <button
              onClick={() => onNavigate("accounts")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border cursor-pointer ${
                cl?.has_accounts
                  ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-300"
                  : "bg-slate-900 border-slate-700 text-slate-400"
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              {t(lang, "2. Hesap Bağla (İsteğe Bağlı)", "2. QR Account (Optional)")}
            </button>
            <button
              onClick={() => onNavigate("settings")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border cursor-pointer ${
                cl?.has_ai_key
                  ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-300"
                  : "bg-slate-900 border-slate-700 text-slate-400"
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              {t(lang, "3. AI Anahtarı (İsteğe Bağlı)", "3. AI Key (Optional)")}
            </button>
          </div>

          <div className="rounded-xl bg-slate-950/60 border border-slate-800/80 p-3.5 flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-slate-300 mr-1">
              {t(lang, "Sonraki Adımlar:", "Next Actions:")}
            </span>
            <button
              onClick={() => onNavigate("messages")}
              className="inline-flex items-center gap-1 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 px-2.5 py-1 rounded-lg cursor-pointer"
            >
              <MessageSquare className="w-3.5 h-3.5 text-sky-400" /> {t(lang, "Mesajları Oku", "Messages")}
            </button>
            <button
              onClick={() => onNavigate("jobs")}
              className="inline-flex items-center gap-1 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 px-2.5 py-1 rounded-lg cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" /> {t(lang, "Excel / CSV İndir", "Export")}
            </button>
            <button
              onClick={() => onNavigate("ai")}
              className="inline-flex items-center gap-1 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 px-2.5 py-1 rounded-lg cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-violet-400" /> {t(lang, "AI Özetle", "AI Summary")}
            </button>
            <button
              onClick={() => onNavigate("discover")}
              className="inline-flex items-center gap-1 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 px-2.5 py-1 rounded-lg cursor-pointer"
            >
              <Compass className="w-3.5 h-3.5 text-amber-400" /> {t(lang, "Benzer Kanallar", "Discover")}
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        {cards.map((c) => {
          const Icon = c.icon;
          return (
            <button
              key={c.label}
              onClick={() => onNavigate(c.tab)}
              className="text-left rounded-2xl border border-slate-800 bg-slate-900/70 hover:border-slate-700 p-4 transition cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-400">{c.label}</span>
                <Icon className={`w-4 h-4 ${c.color}`} />
              </div>
              <div className="text-2xl font-bold text-white mt-2">
                {typeof c.val === "number" ? c.val.toLocaleString("tr-TR") : c.val}
              </div>
              {c.sub && <div className="text-[11px] text-slate-400 mt-1 truncate">{c.sub}</div>}
            </button>
          );
        })}
      </div>

      {/* Chart + Top Chats */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="xl:col-span-2 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-white flex items-center gap-2">
              <Activity className="w-4 h-4 text-sky-400" /> Son 14 Gün Mesaj Hacmi
            </h3>
            <button onClick={() => onNavigate("analytics")} className="text-xs text-sky-400 hover:underline">
              Tüm Analitikler →
            </button>
          </div>
          <div className="h-60">
            {data && data.volume_by_day.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={data.volume_by_day}>
                  <defs>
                    <linearGradient id="volGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#38bdf8" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#38bdf8" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                  <XAxis dataKey="day" stroke="#64748b" fontSize={11} />
                  <YAxis stroke="#64748b" fontSize={11} />
                  <Tooltip
                    contentStyle={{ background: "#0f172a", border: "1px solid #334155", borderRadius: 10 }}
                  />
                  <Area type="monotone" dataKey="count" stroke="#38bdf8" fill="url(#volGrad)" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-slate-500 text-sm">
                Henüz veri yok. Yukarıdan bir kanal kazıyarak başla.
              </div>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <h3 className="font-semibold text-white mb-4">En Aktif Hedefler</h3>
          <div className="space-y-2.5">
            {(data?.top_chats || []).length === 0 ? (
              <p className="text-sm text-slate-500">Henüz hedef eklenmedi.</p>
            ) : (
              data!.top_chats.map((c) => (
                <button
                  key={c.id}
                  onClick={() => onNavigate("messages", { chatId: c.id })}
                  className="w-full flex items-center justify-between p-2.5 rounded-xl bg-slate-950/60 hover:bg-slate-800/70 transition text-left cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-white truncate">{c.title}</div>
                    <div className="text-xs text-slate-400">
                      {c.username ? `@${c.username}` : c.chat_type}
                    </div>
                  </div>
                  <div className="text-right shrink-0 ml-3">
                    <div className="text-sm font-semibold text-sky-400">{c.count.toLocaleString("tr-TR")}</div>
                    <div className="text-[11px] text-slate-500">mesaj</div>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Recent Jobs & Alerts + Trending Hashtags */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-semibold text-white">Son İşler</h3>
            <button onClick={() => onNavigate("jobs")} className="text-xs text-sky-400 hover:underline">
              Tümü →
            </button>
          </div>
          <div className="space-y-2">
            {(data?.recent_jobs || []).length === 0 ? (
              <p className="text-sm text-slate-500">İş geçmişi boş.</p>
            ) : (
              data!.recent_jobs.slice(0, 5).map((j) => (
                <div key={j.id} className="p-2.5 rounded-xl bg-slate-950/60 border border-slate-800/80 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-200 truncate">
                      #{j.id} · {j.job_type} · {j.chat_title || "—"}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full font-semibold ${
                        j.status === "completed"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : j.status === "running"
                          ? "bg-sky-500/15 text-sky-300"
                          : j.status === "failed"
                          ? "bg-rose-500/15 text-rose-300"
                          : "bg-slate-700 text-slate-300"
                      }`}
                    >
                      {j.status}
                    </span>
                  </div>
                  <div className="text-slate-400 mt-1 truncate">{j.message || `${j.items_saved} öğe`}</div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-semibold text-white">Son Alarmlar</h3>
            <button onClick={() => onNavigate("live")} className="text-xs text-sky-400 hover:underline">
              Yönet →
            </button>
          </div>
          <div className="space-y-2">
            {(data?.recent_alerts || []).length === 0 ? (
              <p className="text-sm text-slate-500">Tetiklenen alarm yok.</p>
            ) : (
              data!.recent_alerts.slice(0, 5).map((a) => (
                <div key={a.id} className="p-2.5 rounded-xl bg-slate-950/60 border border-slate-800/80 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-rose-300">{a.rule_name}</span>
                    <span className="text-slate-500">{formatDate(a.created_at)}</span>
                  </div>
                  <div className="text-slate-300 mt-1 line-clamp-2">{a.excerpt}</div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <h3 className="font-semibold text-white mb-3">Öne Çıkan Etiketler & Domainler</h3>
          <div className="flex flex-wrap gap-1.5 mb-4">
            {(data?.top_hashtags || []).map((h) => (
              <button
                key={h.value}
                onClick={() => onNavigate("messages", { entity: h.value })}
                className="text-xs bg-sky-500/10 border border-sky-500/20 text-sky-300 hover:bg-sky-500/20 px-2.5 py-1 rounded-full cursor-pointer"
              >
                {h.value} <span className="text-slate-400">({h.count})</span>
              </button>
            ))}
            {(data?.top_hashtags || []).length === 0 && (
              <span className="text-xs text-slate-500">Henüz hashtag yok.</span>
            )}
          </div>
          <div className="space-y-1.5">
            {(data?.top_domains || []).slice(0, 5).map((d) => (
              <div key={d.value} className="flex items-center justify-between text-xs">
                <button
                  onClick={() => onNavigate("messages", { entity: d.value })}
                  className="text-slate-300 hover:text-sky-400 truncate cursor-pointer"
                >
                  {d.value}
                </button>
                <span className="text-slate-500">{d.count}</span>
              </div>
            ))}
          </div>
          <div className="mt-4 pt-3 border-t border-slate-800 flex items-center gap-2 text-xs text-slate-400">
            <Trash2 className="w-3.5 h-3.5 text-rose-400" />
            Silinen mesaj takibi: <strong className="text-slate-200">{s?.deleted_messages ?? 0}</strong> · Düzenleme geçmişi:{" "}
            <strong className="text-slate-200">{s?.tracked_edits ?? 0}</strong>
          </div>
        </div>
      </div>
    </div>
  );
}
