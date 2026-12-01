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

type NavGroup = "start" | "archive" | "collect" | "watch" | "system";

function getNav(lang: Lang) {
  return [
    { id: "overview", group: "start" as NavGroup, label: t(lang, "Başlangıç", "Start"), icon: LayoutDashboard },
    { id: "messages", group: "archive" as NavGroup, label: t(lang, "Mesajlar", "Messages"), icon: MessageSquare },
    { id: "media", group: "archive" as NavGroup, label: t(lang, "Medya", "Media"), icon: FileImage },
    { id: "users", group: "archive" as NavGroup, label: t(lang, "Kişiler", "People"), icon: Users },
    { id: "targets", group: "collect" as NavGroup, label: t(lang, "Kanallar", "Channels"), icon: Database },
    { id: "discover", group: "collect" as NavGroup, label: t(lang, "Keşfet ve story", "Discover and stories"), icon: Compass },
    { id: "jobs", group: "collect" as NavGroup, label: t(lang, "İşler ve dışa aktarma", "Jobs and exports"), icon: Briefcase },
    { id: "accounts", group: "collect" as NavGroup, label: t(lang, "Telegram hesapları", "Telegram accounts"), icon: KeyRound },
    { id: "live", group: "watch" as NavGroup, label: t(lang, "Canlı izleme", "Live monitor"), icon: Radio },
    { id: "ai", group: "watch" as NavGroup, label: t(lang, "AI araçları", "AI tools"), icon: Sparkles },
    { id: "analytics", group: "watch" as NavGroup, label: t(lang, "Analitik", "Analytics"), icon: BarChart3 },
    { id: "settings", group: "system" as NavGroup, label: t(lang, "Ayarlar", "Settings"), icon: Settings },
  ];
}

function groupLabel(lang: Lang, g: NavGroup): string {
  switch (g) {
    case "archive":
      return t(lang, "Arşiv", "Archive");
    case "collect":
      return t(lang, "Toplama", "Collect");
    case "watch":
      return t(lang, "İzleme ve analiz", "Monitor and analyse");
    default:
      return "";
  }
}

export default function App() {
  const [tab, setTab] = useState("overview");
  const [lang, setLang] = useState<Lang>(() => getStoredLang());
  // The WebSocket handler is set up once; read the current language through a ref.
  const langRef = useRef(lang);
  langRef.current = lang;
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
            const l = langRef.current;
            const reason = data.reason || t(l, "Telegram güvenlik / donma / spam uyarısı", "Telegram security, freeze or spam warning");
            notify(`${t(l, "Hesap karantinaya alındı", "Account quarantined")} ${accLabel}: ${reason}`, "err");
            scheduleRefresh();
          } else if (["new_message", "message_edited", "message_deleted", "alert_triggered"].includes(data.type)) {
            setLiveEvents((prev) => [data, ...prev].slice(0, 150));
            setAlertEventCounter((c) => c + 1);
            scheduleRefresh();
            if (data.type === "alert_triggered" && data.alert) {
              notify(`${t(langRef.current, "Alarm", "Alert")} [${data.alert.rule_name}]: ${data.alert.chat_title}`, "ok");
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
      setTokenError(t(lang, "API token'ı gir.", "Enter the API token."));
      return;
    }
    setTokenChecking(true);
    setTokenError("");
    try {
      const res = await fetch("/api/settings", {
        headers: { Authorization: `Bearer ${candidate}` },
      });
      if (res.status === 401) {
        setTokenError(t(lang, "Token kabul edilmedi. .env dosyasındaki API_TOKEN ile karşılaştır.", "Token rejected. Compare it with API_TOKEN in the .env file."));
        return;
      }
      if (!res.ok) {
        setTokenError(`${t(lang, "Sunucu yanıtı", "Server response")}: HTTP ${res.status}`);
        return;
      }
      setApiToken(candidate);
      setAuthModalOpen(false);
      setTokenVersion((v) => v + 1);
      setRefreshTick((t) => t + 1);
      notify(t(lang, "Giriş yapıldı.", "Signed in."));
    } catch (err: any) {
      setTokenError(err?.message || t(lang, "Bağlantı hatası.", "Connection error."));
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
      <aside className="w-60 shrink-0 border-r border-slate-800 hidden md:flex flex-col sticky top-0 h-screen">
        <div className="px-5 pt-6 pb-5">
          <div className="text-[17px] font-semibold tracking-[-0.01em] text-white">TeleHarvest</div>
          <div className="text-xs text-slate-500 mt-0.5">{t(lang, "Telegram arşivi", "Telegram archive")}</div>
        </div>

        <nav className="px-3 flex-1 overflow-y-auto pb-4" aria-label={t(lang, "Bölümler", "Sections")}>
          {(["start", "archive", "collect", "watch", "system"] as NavGroup[]).map((g) => {
            const items = visibleNav.filter((n) => n.group === g);
            if (items.length === 0) return null;
            const heading = groupLabel(lang, g);
            return (
              <div key={g} className={g === "start" ? "" : "mt-5"}>
                {heading && <div className="px-2 mb-1 text-xs font-medium text-slate-500">{heading}</div>}
                <ul>
                  {items.map((item) => {
                    const Icon = item.icon;
                    const active = tab === item.id;
                    return (
                      <li key={item.id}>
                        <button
                          onClick={() => navigate(item.id)}
                          aria-current={active ? "page" : undefined}
                          className={`w-full flex items-center gap-2.5 px-2 py-[7px] rounded-lg text-[14px] transition cursor-pointer ${
                            active ? "text-white font-medium" : "text-slate-400 hover:text-white hover:bg-slate-900"
                          }`}
                        >
                          <Icon className={`w-[15px] h-[15px] shrink-0 ${active ? "text-slate-200" : "text-slate-500"}`} />
                          <span className={`truncate ${active ? "marker" : ""}`}>{item.label}</span>
                          {item.id === "live" && alertEventCounter > 0 && (
                            <span className="ml-auto text-[11px] font-semibold text-rose-400">{alertEventCounter}</span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </nav>

        <div className="px-5 py-4 border-t border-slate-800 space-y-3 text-[13px]">
          <button
            onClick={() => setMcpOpen(true)}
            className="w-full inline-flex items-center gap-2 text-slate-300 hover:text-white cursor-pointer"
          >
            <Bot className="w-4 h-4 text-slate-500" />
            {t(lang, "AI ajanına bağla (MCP)", "Connect an AI agent (MCP)")}
          </button>

          <div className="flex items-center justify-between">
            <div className="inline-flex rounded-lg border border-slate-700 p-0.5" role="group" aria-label={t(lang, "Arayüz", "Interface")}>
              {(["simple", "pro"] as UiMode[]).map((m) => (
                <button
                  key={m}
                  onClick={() => toggleUiMode(m)}
                  aria-pressed={uiMode === m}
                  className={`px-2.5 py-1 rounded-[4px] cursor-pointer ${uiMode === m ? "bg-slate-800 text-white font-medium" : "text-slate-500 hover:text-white"}`}
                >
                  {m === "simple" ? t(lang, "Sade", "Simple") : t(lang, "Tümü", "Full")}
                </button>
              ))}
            </div>
            <div className="inline-flex rounded-lg border border-slate-700 p-0.5" role="group" aria-label={t(lang, "Dil", "Language")}>
              {(["tr", "en"] as Lang[]).map((l) => (
                <button
                  key={l}
                  onClick={() => toggleLang(l)}
                  aria-pressed={lang === l}
                  className={`px-2 py-1 rounded-[4px] cursor-pointer ${lang === l ? "bg-slate-800 text-white font-medium" : "text-slate-500 hover:text-white"}`}
                >
                  {l === "tr" ? "TR" : "EN"}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <span className={`w-1.5 h-1.5 rounded-full ${wsConnected ? "bg-emerald-500" : "bg-amber-500"}`} />
              {wsConnected ? t(lang, "Sunucuya bağlı", "Connected") : t(lang, "Yeniden bağlanıyor", "Reconnecting")}
            </span>
            <span className="inline-flex items-center gap-3">
              {authRequired && (
                <button
                  onClick={() => {
                    setTokenInput(getApiToken());
                    setTokenError("");
                    setAuthModalOpen(true);
                  }}
                  title="API token"
                  className="text-slate-500 hover:text-white cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5" />
                </button>
              )}
              <a href="/docs" target="_blank" rel="noreferrer" className="hover:text-white underline-offset-4 hover:underline">
                API
              </a>
            </span>
          </div>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <header className="md:hidden sticky top-0 z-30 border-b border-slate-800 bg-slate-950/95 backdrop-blur px-4 h-14 flex items-center justify-between gap-3">
          <span className="font-semibold text-white">TeleHarvest</span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => toggleLang(lang === "tr" ? "en" : "tr")}
              className="text-xs border border-slate-700 text-slate-300 px-2 py-1.5 rounded-lg cursor-pointer"
            >
              {lang === "tr" ? "EN" : "TR"}
            </button>
            {authRequired && (
              <button
                onClick={() => {
                  setTokenInput(getApiToken());
                  setTokenError("");
                  setAuthModalOpen(true);
                }}
                aria-label="API token"
                className="border border-slate-700 text-slate-300 p-1.5 rounded-lg cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
              </button>
            )}
            <label className="sr-only" htmlFor="mobile-nav">
              {t(lang, "Bölüm", "Section")}
            </label>
            <select
              id="mobile-nav"
              value={tab}
              onChange={(e) => navigate(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-sm text-white max-w-[11rem]"
            >
              {visibleNav.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label}
                </option>
              ))}
            </select>
          </div>
        </header>

        {tab !== "overview" && (
          <div className="px-4 sm:px-8 pt-7 max-w-[1500px] w-full mx-auto">
            <h1 className="text-2xl font-semibold tracking-[-0.015em] text-white">{activeNav?.label}</h1>
          </div>
        )}

        <main className="px-4 sm:px-8 py-6 sm:py-8 flex-1 max-w-[1500px] w-full mx-auto">
          {tab === "overview" && (
            <OverviewPage
              onNavigate={navigate}
              notify={notify}
              refreshTick={refreshTick}
              lang={lang}
              onOpenMcp={() => setMcpOpen(true)}
            />
          )}
          {tab === "accounts" && <AccountsPage notify={notify} lang={lang} />}
          {tab === "targets" && <TargetsPage notify={notify} onNavigate={navigate} lang={lang} />}
          {tab === "discover" && <DiscoverPage lang={lang} notify={notify} onNavigate={navigate} />}
          {tab === "messages" && <MessagesPage initialFilters={msgFilters} notify={notify} lang={lang} />}
          {tab === "media" && <MediaPage notify={notify} lang={lang} />}
          {tab === "users" && <UsersPage notify={notify} onNavigate={navigate} lang={lang} />}
          {tab === "live" && (
            <LiveAlertsPage liveEvents={liveEvents} alertEventCounter={alertEventCounter} notify={notify} lang={lang} />
          )}
          {tab === "ai" && <AiPage notify={notify} lang={lang} />}
          {tab === "analytics" && <AnalyticsPage notify={notify} onNavigate={navigate} lang={lang} />}
          {tab === "jobs" && <JobsExportsPage notify={notify} refreshTick={refreshTick} lang={lang} />}
          {tab === "settings" && <SettingsPage notify={notify} lang={lang} />}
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
              <Lock className="w-5 h-5 text-slate-400 shrink-0" />
              <div>
                <h3 className="text-base font-semibold text-white">{t(lang, "Bu sunucu token istiyor", "This server needs a token")}</h3>
                <p className="text-sm text-slate-400">
                  {t(lang, "Sunucunun .env dosyasındaki", "Enter the")} <code className="text-slate-200">API_TOKEN</code>{" "}
                  {t(lang, "değerini gir.", "value from the server's .env file.")}
                </p>
              </div>
            </div>
            <div>
              <label htmlFor="api-token" className="block text-sm text-slate-400 mb-1">API token</label>
              <input
                id="api-token"
                type="password"
                autoFocus
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="API_TOKEN"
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
                  {t(lang, "Kayıtlı token'ı sil", "Forget saved token")}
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
                    {t(lang, "Kapat", "Close")}
                  </button>
                )}
                <button
                  disabled={tokenChecking}
                  className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-5 py-2 rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {tokenChecking ? t(lang, "Kontrol ediliyor", "Checking") : t(lang, "Giriş yap", "Sign in")}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 left-5 sm:left-auto z-50 sm:max-w-md px-4 py-3 rounded-xl border-l-4 border bg-slate-900 text-sm text-white shadow-xl ${
            toast.tone === "err" ? "border-rose-500/40 border-l-rose-500" : "border-slate-700 border-l-sky-500"
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
