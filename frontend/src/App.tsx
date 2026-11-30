import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  BarChart3,
  Bot,
  Briefcase,
  Compass,
  Database,
  FileImage,
  KeyRound,
  LayoutDashboard,
  Lock,
  MessageSquare,
  Radio,
  Settings,
  Sparkles,
  Users,
  Wifi,
  WifiOff,
} from "lucide-react";
import {
  AUTH_REQUIRED_EVENT,
  clearApiToken,
  getApiToken,
  setApiToken,
} from "./api";
import {
  getStoredLang,
  getStoredUiMode,
  Lang,
  setStoredLang,
  setStoredUiMode,
  SIMPLE_TABS,
  t,
  UiMode,
} from "./i18n";
import McpModal from "./components/McpModal";
import OverviewPage from "./pages/OverviewPage";
import AccountsPage from "./pages/AccountsPage";
import TargetsPage from "./pages/TargetsPage";
import DiscoverPage from "./pages/DiscoverPage";
import MessagesPage from "./pages/MessagesPage";
import MediaPage from "./pages/MediaPage";
import UsersPage from "./pages/UsersPage";
import LiveAlertsPage from "./pages/LiveAlertsPage";
import AiPage from "./pages/AiPage";
import AnalyticsPage from "./pages/AnalyticsPage";
import JobsExportsPage from "./pages/JobsExportsPage";
import SettingsPage from "./pages/SettingsPage";

function getNav(lang: Lang) {
  return [
    { id: "overview", label: t(lang, "Başlangıç & Hızlı Kazı", "Start & Quick Scrape"), icon: LayoutDashboard },
    { id: "messages", label: t(lang, "Mesajlar & Akıllı Arama", "Messages & Smart Search"), icon: MessageSquare },
    { id: "discover", label: t(lang, "Keşfet & Story", "Discover & Stories"), icon: Compass },
    { id: "ai", label: t(lang, "AI Stüdyo", "AI Studio"), icon: Sparkles },
    { id: "jobs", label: t(lang, "İndir & Dışa Aktar", "Jobs & Exports"), icon: Briefcase },
    { id: "accounts", label: t(lang, "Hesap Bağla (QR / Giriş)", "Connect Account (QR)"), icon: KeyRound },
    { id: "targets", label: t(lang, "Hedefler & Kazı", "Targets & Scrape"), icon: Database },
    { id: "media", label: t(lang, "Medya Galerisi", "Media Gallery"), icon: FileImage },
    { id: "users", label: t(lang, "Üyeler & Profiller", "Users & Profiles"), icon: Users },
    { id: "live", label: t(lang, "Canlı Akış & Alarmlar", "Live Stream & Alerts"), icon: Radio },
    { id: "analytics", label: t(lang, "Analitik & BI", "Analytics & BI"), icon: BarChart3 },
    { id: "settings", label: t(lang, "Ayarlar", "Settings"), icon: Settings },
  ];
}

export default function App() {
  const [tab, setTab] = useState("overview");
  const [lang, setLang] = useState<Lang>(() => getStoredLang());
  const [uiMode, setUiMode] = useState<UiMode>(() => getStoredUiMode());
  const [mcpOpen, setMcpOpen] = useState(false);
  const [msgFilters, setMsgFilters] = useState<{ chatId?: number; senderId?: number; entity?: string } | undefined>();
  const [wsConnected, setWsConnected] = useState(false);
  const [liveEvents, setLiveEvents] = useState<any[]>([]);
  const [alertEventCounter, setAlertEventCounter] = useState(0);
  const [refreshTick, setRefreshTick] = useState(0);
  const [toast, setToast] = useState<{ msg: string; tone: "ok" | "err" } | null>(null);

  // API Token Auth state
  const [authRequired, setAuthRequired] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState(() => getApiToken());
  const [tokenError, setTokenError] = useState("");
  const [tokenChecking, setTokenChecking] = useState(false);
  const [tokenVersion, setTokenVersion] = useState(0);

  const refreshTimerRef = useRef<number | null>(null);
  const scheduleRefresh = useCallback(() => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      setRefreshTick((t) => t + 1);
    }, 1200);
  }, []);

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);

  const notify = useCallback((msg: string, tone: "ok" | "err" = "ok") => {
    setToast({ msg, tone });
    setTimeout(() => setToast((cur) => (cur?.msg === msg ? null : cur)), 4500);
  }, []);

  // Check /api/health for auth_required and listen for 401 responses
  useEffect(() => {
    let active = true;
    fetch("/api/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        const reqAuth = Boolean(data.auth_required);
        setAuthRequired(reqAuth);
        if (reqAuth && !getApiToken()) {
          setAuthModalOpen(true);
        }
      })
      .catch(() => {
        // ignore health check error
      });

    const onAuthReq = () => {
      setAuthRequired(true);
      setAuthModalOpen(true);
    };
    window.addEventListener(AUTH_REQUIRED_EVENT, onAuthReq);
    return () => {
      active = false;
      window.removeEventListener(AUTH_REQUIRED_EVENT, onAuthReq);
    };
  }, []);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let closed = false;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === "https:" ? "wss" : "ws";
      const token = getApiToken();
      const qs = token ? `?token=${encodeURIComponent(token)}` : "";
      ws = new WebSocket(`${proto}://${window.location.host}/ws${qs}`);
      ws.onopen = () => setWsConnected(true);
      ws.onclose = () => {
        setWsConnected(false);
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 3000);
        }
      };
      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data);
          if (data.type === "job_update") {
            scheduleRefresh();
          } else if (data.type === "account_quarantined") {
            const accLabel = data.account_id ? `#${data.account_id}` : "";
            const reason = data.reason || "Telegram güvenlik / donma / spam uyarısı";
            notify(`Hesap karantinaya alındı ${accLabel}: ${reason}`, "err");
            scheduleRefresh();
          } else if (["new_message", "message_edited", "message_deleted", "alert_triggered"].includes(data.type)) {
            setLiveEvents((prev) => [data, ...prev].slice(0, 150));
            setAlertEventCounter((c) => c + 1);
            scheduleRefresh();
            if (data.type === "alert_triggered" && data.alert) {
              notify(`Alarm [${data.alert.rule_name}]: ${data.alert.chat_title}`, "ok");
            }
          }
        } catch {
          // ignore
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [tokenVersion, scheduleRefresh, notify]);

  const submitToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const candidate = tokenInput.trim();
    if (!candidate) {
      setTokenError("Lütfen geçerli bir API Token girin.");
      return;
    }
    setTokenChecking(true);
    setTokenError("");
    try {
      const res = await fetch("/api/settings", {
        headers: { Authorization: `Bearer ${candidate}` },
      });
      if (res.status === 401) {
        setTokenError("Geçersiz API Token (401 Yetkisiz).");
        return;
      }
      if (!res.ok) {
        setTokenError(`Sunucu yanıtı: HTTP ${res.status}`);
        return;
      }
      setApiToken(candidate);
      setAuthModalOpen(false);
      setTokenVersion((v) => v + 1);
      setRefreshTick((t) => t + 1);
      notify("API oturumu doğrulandı.");
    } catch (err: any) {
      setTokenError(err?.message || "Bağlantı hatası.");
    } finally {
      setTokenChecking(false);
    }
  };

  const navigate = (nextTab: string, extra?: Record<string, any>) => {
    if (nextTab === "messages" && extra) {
      setMsgFilters(extra);
    } else if (nextTab !== "messages") {
      setMsgFilters(undefined);
    }
    setTab(nextTab);
  };

  const toggleLang = (next: Lang) => {
    setLang(next);
    setStoredLang(next);
  };

  const toggleUiMode = (next: UiMode) => {
    setUiMode(next);
    setStoredUiMode(next);
    if (next === "simple" && !SIMPLE_TABS.has(tab)) {
      setTab("overview");
    }
  };

  const allNav = getNav(lang);
  const visibleNav = uiMode === "simple" ? allNav.filter((n) => SIMPLE_TABS.has(n.id)) : allNav;
  const activeNav = allNav.find((n) => n.id === tab);

  return (
    <div className="min-h-screen flex bg-slate-950 text-slate-100">
      {/* Sidebar */}
      <aside className="w-64 shrink-0 border-r border-slate-800/80 bg-slate-950/90 hidden md:flex flex-col">
        <div className="p-5 border-b border-slate-800/80 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-sky-400 to-cyan-600 flex items-center justify-center text-slate-950 font-black text-base shadow-lg shadow-sky-500/20">
                TH
              </div>
              <div>
                <div className="font-bold text-white leading-tight">TeleHarvest</div>
                <div className="text-[11px] text-slate-400">v2.0 • Telegram Suite</div>
              </div>
            </div>
            {/* TR/EN Toggle */}
            <div className="inline-flex rounded-lg bg-slate-900 border border-slate-800 p-0.5 text-[10px] font-semibold">
              <button
                onClick={() => toggleLang("tr")}
                className={`px-1.5 py-0.5 rounded cursor-pointer ${lang === "tr" ? "bg-sky-500 text-slate-950" : "text-slate-400 hover:text-white"}`}
              >
                TR
              </button>
              <button
                onClick={() => toggleLang("en")}
                className={`px-1.5 py-0.5 rounded cursor-pointer ${lang === "en" ? "bg-sky-500 text-slate-950" : "text-slate-400 hover:text-white"}`}
              >
                EN
              </button>
            </div>
          </div>

          {/* Simple / Pro Mode Switch */}
          <div className="grid grid-cols-2 rounded-xl bg-slate-900 border border-slate-800 p-1 text-xs font-medium">
            <button
              onClick={() => toggleUiMode("simple")}
              className={`py-1.5 rounded-lg cursor-pointer transition ${
                uiMode === "simple" ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30" : "text-slate-400 hover:text-white"
              }`}
            >
              {t(lang, "Basit Mod", "Simple")}
            </button>
            <button
              onClick={() => toggleUiMode("pro")}
              className={`py-1.5 rounded-lg cursor-pointer transition ${
                uiMode === "pro" ? "bg-sky-500/20 text-sky-300 border border-sky-500/30" : "text-slate-400 hover:text-white"
              }`}
            >
              {t(lang, "Pro Mod", "Pro")}
            </button>
          </div>
        </div>

        <nav className="p-3 space-y-1 flex-1 overflow-y-auto">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => navigate(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition cursor-pointer ${
                  active
                    ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                    : "text-slate-400 hover:text-white hover:bg-slate-900"
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="px-3 pb-2">
          <button
            onClick={() => setMcpOpen(true)}
            className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-xs font-semibold bg-gradient-to-r from-sky-500/20 to-indigo-500/20 border border-sky-500/30 text-sky-200 hover:border-sky-400 cursor-pointer transition"
          >
            <Bot className="w-4 h-4 text-sky-400" />
            {t(lang, "AI Ajanına Bağla (MCP)", "Connect AI Agent (MCP)")}
          </button>
        </div>

        <div className="p-4 border-t border-slate-800/80 flex items-center justify-between text-xs gap-2">
          <span className="inline-flex items-center gap-1.5 text-slate-400">
            {wsConnected ? (
              <>
                <Wifi className="w-3.5 h-3.5 text-emerald-400" /> {t(lang, "Canlı Soket Bağlı", "Live Socket")}
              </>
            ) : (
              <>
                <WifiOff className="w-3.5 h-3.5 text-amber-400" /> {t(lang, "Yeniden Bağlanıyor", "Reconnecting")}
              </>
            )}
          </span>
          <div className="flex items-center gap-2">
            {authRequired && (
              <button
                onClick={() => {
                  setTokenInput(getApiToken());
                  setTokenError("");
                  setAuthModalOpen(true);
                }}
                title="API Token"
                className="text-amber-400 hover:text-amber-300 cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
              </button>
            )}
            <a href="/docs" target="_blank" rel="noreferrer" className="text-sky-400 hover:underline">
              API
            </a>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 h-14 border-b border-slate-800/80 bg-slate-950/85 backdrop-blur px-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <h1 className="font-semibold text-white">{activeNav?.label}</h1>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setMcpOpen(true)}
              className="md:hidden inline-flex items-center gap-1 text-xs bg-sky-500/15 border border-sky-500/30 text-sky-300 px-2.5 py-1.5 rounded-lg cursor-pointer"
            >
              <Bot className="w-3.5 h-3.5" /> MCP
            </button>
            <button
              onClick={() => toggleLang(lang === "tr" ? "en" : "tr")}
              className="md:hidden text-xs bg-slate-900 border border-slate-700 text-slate-200 px-2 py-1 rounded-lg cursor-pointer"
            >
              {lang.toUpperCase()}
            </button>
            {authRequired && (
              <button
                onClick={() => {
                  setTokenInput(getApiToken());
                  setTokenError("");
                  setAuthModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 text-xs bg-slate-900 border border-slate-700 hover:border-amber-500/40 text-amber-300 px-2.5 py-1.5 rounded-lg cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" /> Token
              </button>
            )}
            {/* Mobile Tab Selector */}
            <select
              value={tab}
              onChange={(e) => navigate(e.target.value)}
              className="md:hidden bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-xs text-white"
            >
              {visibleNav.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label}
                </option>
              ))}
            </select>
          </div>
        </header>

        <main className="p-6 flex-1 max-w-[1600px] w-full mx-auto">
          {tab === "overview" && (
            <OverviewPage
              onNavigate={navigate}
              notify={notify}
              refreshTick={refreshTick}
              lang={lang}
              onOpenMcp={() => setMcpOpen(true)}
            />
          )}
          {tab === "accounts" && <AccountsPage notify={notify} />}
          {tab === "targets" && <TargetsPage notify={notify} onNavigate={navigate} />}
          {tab === "discover" && <DiscoverPage lang={lang} notify={notify} onNavigate={navigate} />}
          {tab === "messages" && <MessagesPage initialFilters={msgFilters} notify={notify} lang={lang} />}
          {tab === "media" && <MediaPage notify={notify} />}
          {tab === "users" && <UsersPage notify={notify} onNavigate={navigate} />}
          {tab === "live" && (
            <LiveAlertsPage liveEvents={liveEvents} alertEventCounter={alertEventCounter} notify={notify} />
          )}
          {tab === "ai" && <AiPage notify={notify} lang={lang} />}
          {tab === "analytics" && <AnalyticsPage notify={notify} onNavigate={navigate} lang={lang} />}
          {tab === "jobs" && <JobsExportsPage notify={notify} refreshTick={refreshTick} />}
          {tab === "settings" && <SettingsPage notify={notify} />}
        </main>
      </div>

      <McpModal open={mcpOpen} onClose={() => setMcpOpen(false)} lang={lang} notify={notify} />

      {/* API Token Unlock Modal */}
      {authModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={submitToken}
            className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-400 flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-white">API Erişim Kilidi</h3>
                <p className="text-xs text-slate-400">
                  Bu TeleHarvest sunucusu <code className="text-amber-300">API_TOKEN</code> koruması altında.
                </p>
              </div>
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Bearer API Token</label>
              <input
                type="password"
                autoFocus
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Sunucu .env içindeki API_TOKEN değeri"
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-sky-500"
              />
            </div>
            {tokenError && (
              <div className="text-xs bg-rose-950/60 border border-rose-500/40 text-rose-300 px-3 py-2 rounded-xl">
                {tokenError}
              </div>
            )}
            <div className="flex items-center justify-between pt-1">
              {getApiToken() ? (
                <button
                  type="button"
                  onClick={() => {
                    clearApiToken();
                    setTokenInput("");
                    setTokenVersion((v) => v + 1);
                  }}
                  className="text-xs text-rose-400 hover:underline cursor-pointer"
                >
                  Kayıtlı Token'ı Temizle
                </button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                {getApiToken() && (
                  <button
                    type="button"
                    onClick={() => setAuthModalOpen(false)}
                    className="px-3.5 py-2 text-xs text-slate-400 hover:text-white cursor-pointer"
                  >
                    Kapat
                  </button>
                )}
                <button
                  disabled={tokenChecking}
                  className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-5 py-2 rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {tokenChecking ? "Doğrulanıyor..." : "Kilidi Aç"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-xl border text-sm font-medium shadow-2xl ${
            toast.tone === "err"
              ? "bg-rose-950/95 border-rose-500/40 text-rose-200"
              : "bg-slate-900/95 border-sky-500/40 text-sky-200"
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
