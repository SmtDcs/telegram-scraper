import React, { useEffect, useState } from "react";
import {
  Camera,
  CheckCircle2,
  Compass,
  Download,
  ExternalLink,
  Globe,
  Network,
  Rocket,
  Search,
  Sparkles,
  Users,
} from "lucide-react";
import {
  apiFetch,
  authUrl,
  ChannelEdgeItem,
  ChatItem,
  formatDate,
  SimilarRecommendation,
  StoryItem,
} from "../api";
import { Lang, t } from "../i18n";

interface Props {
  lang?: Lang;
  notify: (msg: string, tone?: "ok" | "err") => void;
  onNavigate: (tab: string, extra?: Record<string, any>) => void;
}

export default function DiscoverPage({ lang = "tr", notify, onNavigate }: Props) {
  const [subTab, setSubTab] = useState<"similar" | "global" | "stories">("similar");

  // Similar channels state
  const [seedTarget, setSeedTarget] = useState("");
  const [depth, setDepth] = useState<1 | 2>(1);
  const [similarBusy, setSimilarBusy] = useState(false);
  const [recommendations, setRecommendations] = useState<SimilarRecommendation[]>([]);
  const [edges, setEdges] = useState<ChannelEdgeItem[]>([]);

  // Global search state
  const [globalQuery, setGlobalQuery] = useState("");
  const [searchType, setSearchType] = useState<"channels" | "messages">("channels");
  const [globalBusy, setGlobalBusy] = useState(false);
  const [globalResults, setGlobalResults] = useState<any[]>([]);

  // Stories state
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [selectedChatId, setSelectedChatId] = useState<number | "">("");
  const [stories, setStories] = useState<StoryItem[]>([]);
  const [storiesBusy, setStoriesBusy] = useState(false);

  const loadEdgesAndChats = async () => {
    try {
      const [edgeRes, chatsRes] = await Promise.all([
        apiFetch<{ edges: ChannelEdgeItem[] }>("/api/discover/edges?limit=300"),
        apiFetch<ChatItem[]>("/api/chats"),
      ]);
      setEdges(edgeRes.edges || []);
      setChats(chatsRes || []);
    } catch {
      // silent initial load
    }
  };

  const loadStories = async (chatIdFilter?: number | "") => {
    try {
      const qs = chatIdFilter ? `?chat_id=${chatIdFilter}&limit=60` : "?limit=60";
      const res = await apiFetch<{ items: StoryItem[] }>(`/api/stories${qs}`);
      setStories(res.items || []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadEdgesAndChats();
    loadStories("");
  }, []);

  const runSimilarDiscovery = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!seedTarget.trim()) return;
    setSimilarBusy(true);
    try {
      const res = await apiFetch<{
        seed: { title?: string };
        recommendations: SimilarRecommendation[];
        edges_saved: number;
      }>("/api/discover/similar", {
        method: "POST",
        body: JSON.stringify({
          target: seedTarget.trim(),
          depth,
          max_channels: 50,
          include_forwards: true,
        }),
      });
      setRecommendations(res.recommendations || []);
      notify(
        t(
          lang,
          `${res.recommendations?.length || 0} benzer kanal bulundu (${res.edges_saved} ağ bağlantısı kaydedildi).`,
          `Found ${res.recommendations?.length || 0} similar channels (${res.edges_saved} graph edges saved).`
        )
      );
      loadEdgesAndChats();
    } catch (err: any) {
      notify(err.message, "err");
    } finally {
      setSimilarBusy(false);
    }
  };

  const downloadGephiCsv = async (fmt: "edgelist_csv" | "graph_json" = "edgelist_csv") => {
    try {
      const res = await apiFetch<{ file_name: string }>("/api/exports", {
        method: "POST",
        body: JSON.stringify({ format: fmt }),
      });
      const url = authUrl(`/api/exports/${encodeURIComponent(res.file_name)}`);
      window.open(url, "_blank");
      notify(t(lang, `${res.file_name} indiriliyor...`, `Downloading ${res.file_name}...`));
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const quickScrapeUsername = async (username: string, chatType?: string) => {
    const clean = username.replace(/^@/, "");
    if (!clean) return;
    try {
      if (chatType === "supergroup") {
        const resolved = await apiFetch<{ id: number; title?: string }>("/api/chats/resolve", {
          method: "POST",
          body: JSON.stringify({ target: `@${clean}` }),
        });
        await apiFetch(`/api/chats/${resolved.id}/scrape-messages`, {
          method: "POST",
          body: JSON.stringify({ limit: 100, download_media: false }),
        });
      } else {
        await apiFetch("/api/chats/public-scrape", {
          method: "POST",
          body: JSON.stringify({ target: `@${clean}`, limit: 100, download_media: false }),
        });
      }
      notify(t(lang, `@${clean} için kazıma işi başlatıldı!`, `Scrape started for @${clean}!`));
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const runGlobalSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!globalQuery.trim()) return;
    setGlobalBusy(true);
    try {
      const res = await apiFetch<{ results: any[]; count: number }>("/api/discover/global-search", {
        method: "POST",
        body: JSON.stringify({
          query: globalQuery.trim(),
          search_type: searchType,
          limit: 30,
        }),
      });
      setGlobalResults(res.results || []);
      notify(t(lang, `${res.count} sonuç bulundu.`, `Found ${res.count} results.`));
    } catch (err: any) {
      notify(err.message, "err");
    } finally {
      setGlobalBusy(false);
    }
  };

  const fetchChatStories = async () => {
    if (!selectedChatId) {
      notify(t(lang, "Lütfen önce bir kanal veya kullanıcı seçin.", "Please select a target chat first."), "err");
      return;
    }
    setStoriesBusy(true);
    try {
      const res = await apiFetch<{ stories_saved: number; media_downloaded: number }>(
        `/api/chats/${selectedChatId}/scrape-stories`,
        {
          method: "POST",
          body: JSON.stringify({ download_media: true }),
        }
      );
      notify(
        t(
          lang,
          `${res.stories_saved} hikaye arşivlendi (${res.media_downloaded} medya indirildi).`,
          `Archived ${res.stories_saved} stories (${res.media_downloaded} media files).`
        )
      );
      loadStories(selectedChatId);
    } catch (err: any) {
      notify(err.message, "err");
    } finally {
      setStoriesBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setSubTab("similar")}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium border cursor-pointer transition ${
              subTab === "similar"
                ? "bg-sky-500/15 border-sky-500/40 text-sky-300"
                : "bg-slate-900 border-slate-800 text-slate-400 hover:text-white"
            }`}
          >
            <Network className="w-4 h-4" />
            {t(lang, "Benzer Kanallar & Ağ (Snowball)", "Similar Channels & Graph")}
          </button>
          <button
            onClick={() => setSubTab("global")}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium border cursor-pointer transition ${
              subTab === "global"
                ? "bg-sky-500/15 border-sky-500/40 text-sky-300"
                : "bg-slate-900 border-slate-800 text-slate-400 hover:text-white"
            }`}
          >
            <Globe className="w-4 h-4" />
            {t(lang, "Global Telegram Arama", "Global Telegram Search")}
          </button>
          <button
            onClick={() => setSubTab("stories")}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium border cursor-pointer transition ${
              subTab === "stories"
                ? "bg-sky-500/15 border-sky-500/40 text-sky-300"
                : "bg-slate-900 border-slate-800 text-slate-400 hover:text-white"
            }`}
          >
            <Camera className="w-4 h-4" />
            {t(lang, "Hikaye (Story) Arşivi", "Stories Archive")}
          </button>
        </div>

        <button
          onClick={() => onNavigate("accounts")}
          className="text-xs text-slate-400 hover:text-sky-400 cursor-pointer"
        >
          {t(lang, "Not: Keşif ve Story çekimi için bağlı MTProto hesabı gerekir →", "Note: Discovery & Stories require a connected MTProto account →")}
        </button>
      </div>

      {/* 1. SIMILAR CHANNELS */}
      {subTab === "similar" && (
        <div className="space-y-6">
          <form
            onSubmit={runSimilarDiscovery}
            className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4"
          >
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
              <div>
                <h2 className="font-semibold text-white flex items-center gap-2">
                  <Compass className="w-4 h-4 text-sky-400" />
                  {t(lang, "Kartopu (Snowball) Kanal Keşfi", "Snowball Channel Discovery")}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {t(
                    lang,
                    "Bir başlangıç kanalından Telegram'ın 'Benzer Kanallar' API'sini ve iletilen (forward) bağlantıları tarar.",
                    "Discovers related channels from a seed via Telegram recommendations and forward edges."
                  )}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => downloadGephiCsv("edgelist_csv")}
                  className="inline-flex items-center gap-1.5 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-emerald-300 text-xs font-medium px-3 py-2 rounded-xl cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> Gephi edgelist.csv
                </button>
                <button
                  type="button"
                  onClick={() => downloadGephiCsv("graph_json")}
                  className="inline-flex items-center gap-1.5 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-sky-300 text-xs font-medium px-3 py-2 rounded-xl cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> graph.json
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <input
                value={seedTarget}
                onChange={(e) => setSeedTarget(e.target.value)}
                placeholder={t(lang, "Başlangıç kanalı (@durov veya link)", "Seed channel (@durov or link)")}
                className="flex-1 min-w-[240px] bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-sky-500"
              />
              <select
                value={depth}
                onChange={(e) => setDepth(Number(e.target.value) as 1 | 2)}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-white"
              >
                <option value={1}>{t(lang, "Derinlik: 1 Adım (Hızlı)", "Depth: 1 Hop (Fast)")}</option>
                <option value={2}>{t(lang, "Derinlik: 2 Adım (Geniş Ağ)", "Depth: 2 Hops (Deep)")}</option>
              </select>
              <button
                disabled={similarBusy || !seedTarget.trim()}
                className="inline-flex items-center gap-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-5 py-2.5 rounded-xl cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="w-4 h-4" />
                {similarBusy ? t(lang, "Taranıyor...", "Scanning...") : t(lang, "Benzerleri Keşfet", "Discover")}
              </button>
            </div>
          </form>

          {recommendations.length > 0 && (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
              <h3 className="text-sm font-semibold text-white">
                {t(lang, `Keşfedilen Kanallar (${recommendations.length})`, `Discovered Channels (${recommendations.length})`)}
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                {recommendations.map((rec) => (
                  <div
                    key={rec.id}
                    className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-medium text-sm text-white truncate">
                        <span className="truncate">{rec.title}</span>
                        {rec.is_verified && <CheckCircle2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />}
                      </div>
                      <div className="text-xs text-slate-400 truncate">
                        {rec.username ? `@${rec.username}` : `ID ${rec.id}`}
                        {rec.participants_count ? ` · ${rec.participants_count.toLocaleString()} abone` : ""}
                        {rec.hop ? ` · Hop ${rec.hop}` : ""}
                      </div>
                    </div>
                    {rec.username && (
                      <button
                        onClick={() => quickScrapeUsername(rec.username)}
                        className="shrink-0 inline-flex items-center gap-1 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs px-2.5 py-1.5 rounded-lg cursor-pointer"
                      >
                        <Rocket className="w-3 h-3" /> {t(lang, "Çek", "Scrape")}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Recorded Graph Edges */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <h3 className="text-sm font-semibold text-white mb-3">
              {t(lang, `Kayıtlı Kanal Ağı Bağlantıları (${edges.length})`, `Recorded Channel Graph Edges (${edges.length})`)}
            </h3>
            {edges.length === 0 ? (
              <p className="text-sm text-slate-500">
                {t(
                  lang,
                  "Henüz kanal ilişkisi yok. Yukarıdan bir kanal girerek benzer kanalları keşfet.",
                  "No graph edges yet. Run discovery above to map channel networks."
                )}
              </p>
            ) : (
              <div className="overflow-x-auto max-h-96">
                <table className="w-full text-xs text-left">
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-2 pr-3">{t(lang, "Kaynak", "Source")}</th>
                      <th className="py-2 pr-3">{t(lang, "Hedef Kanal", "Target Channel")}</th>
                      <th className="py-2 pr-3">{t(lang, "Tür", "Type")}</th>
                      <th className="py-2 pr-3">{t(lang, "Ağırlık", "Weight")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {edges.slice(0, 80).map((ed) => (
                      <tr key={ed.id} className="hover:bg-slate-950/50">
                        <td className="py-2 pr-3 text-slate-200">{ed.source_name || ed.source_chat_id}</td>
                        <td className="py-2 pr-3 text-sky-300">
                          {ed.target_title || ed.target_username}{" "}
                          {ed.target_username && (
                            <span className="text-slate-500">@{ed.target_username.replace(/^@/, "")}</span>
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300">{ed.edge_type}</span>
                        </td>
                        <td className="py-2 pr-3 text-slate-400">{ed.weight}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 2. GLOBAL SEARCH */}
      {subTab === "global" && (
        <div className="space-y-5">
          <form onSubmit={runGlobalSearch} className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
            <div>
              <h2 className="font-semibold text-white flex items-center gap-2">
                <Globe className="w-4 h-4 text-sky-400" />
                {t(lang, "Tüm Telegram'da Anahtar Kelime Ara", "Global Telegram Search")}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {t(
                  lang,
                  "Henüz abone olmadığın kanal ve açık mesajları Telegram genelinde arar.",
                  "Search across all public channels and messages on Telegram before scraping."
                )}
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <div className="relative flex-1 min-w-[240px]">
                <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  value={globalQuery}
                  onChange={(e) => setGlobalQuery(e.target.value)}
                  placeholder={t(lang, "Anahtar kelime veya konu (ör. bitcoin, yapay zeka)...", "Keyword or topic...")}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-10 pr-4 py-2.5 text-sm text-white focus:outline-none focus:border-sky-500"
                />
              </div>
              <select
                value={searchType}
                onChange={(e) => setSearchType(e.target.value as "channels" | "messages")}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-white"
              >
                <option value="channels">{t(lang, "Kanallar & Gruplar", "Channels & Groups")}</option>
                <option value="messages">{t(lang, "Açık Mesajlar", "Global Messages")}</option>
              </select>
              <button
                disabled={globalBusy || !globalQuery.trim()}
                className="inline-flex items-center gap-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-5 py-2.5 rounded-xl cursor-pointer disabled:opacity-50"
              >
                <Search className="w-4 h-4" />
                {globalBusy ? t(lang, "Aranıyor...", "Searching...") : t(lang, "Ara", "Search")}
              </button>
            </div>
          </form>

          <div className="space-y-2.5">
            {globalResults.map((item, idx) =>
              searchType === "channels" ? (
                <div
                  key={`${item.id}-${idx}`}
                  className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 flex items-center justify-between gap-4"
                >
                  <div>
                    <div className="font-semibold text-white text-sm flex items-center gap-1.5">
                      {item.title}
                      {item.is_verified && <CheckCircle2 className="w-3.5 h-3.5 text-sky-400" />}
                      <span className="text-[11px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded ml-1">
                        {item.chat_type}
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {item.username ? `@${item.username}` : `ID ${item.id}`}
                      {item.participants_count ? ` · ${item.participants_count.toLocaleString()} üye` : ""}
                    </div>
                  </div>
                  {item.username && (
                    <button
                      onClick={() => quickScrapeUsername(item.username, item.chat_type)}
                      className="inline-flex items-center gap-1.5 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-medium px-3 py-1.5 rounded-lg cursor-pointer"
                    >
                      <Rocket className="w-3.5 h-3.5" /> {t(lang, "100 Mesaj Çek", "Scrape 100")}
                    </button>
                  )}
                </div>
              ) : (
                <div key={`${item.msg_id}-${idx}`} className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span className="font-semibold text-sky-300">
                      {item.chat_title} {item.chat_username && `(@${item.chat_username})`}
                    </span>
                    <div className="flex items-center gap-2">
                      <span>{formatDate(item.date)}</span>
                      {item.permalink && (
                        <a href={item.permalink} target="_blank" rel="noreferrer" className="text-sky-400 hover:underline inline-flex items-center gap-0.5">
                          t.me <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                  <p className="text-sm text-slate-200 whitespace-pre-wrap">{item.text}</p>
                </div>
              )
            )}
          </div>
        </div>
      )}

      {/* 3. STORIES ARCHIVE */}
      {subTab === "stories" && (
        <div className="space-y-5">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold text-white flex items-center gap-2">
                <Camera className="w-4 h-4 text-amber-400" />
                {t(lang, "24 Saatlik Hikaye (Story) Arşivi", "Ephemeral Stories Archive")}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {t(
                  lang,
                  "Kayıtlı hedef kanalların aktif hikayelerini silinmeden indir ve sakla.",
                  "Archive active 24h Telegram stories before they expire."
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedChatId}
                onChange={(e) => {
                  const val = e.target.value ? Number(e.target.value) : "";
                  setSelectedChatId(val);
                  loadStories(val);
                }}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
              >
                <option value="">{t(lang, "Hedef seç (Tümü)", "All targets")}</option>
                {chats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title} {c.username ? `(@${c.username})` : ""}
                  </option>
                ))}
              </select>
              <button
                disabled={storiesBusy || !selectedChatId}
                onClick={fetchChatStories}
                className="inline-flex items-center gap-1.5 bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold text-sm px-4 py-2 rounded-xl cursor-pointer disabled:opacity-40"
              >
                <Camera className="w-4 h-4" />
                {storiesBusy ? t(lang, "İndiriliyor...", "Fetching...") : t(lang, "Story'leri Çek", "Fetch Stories")}
              </button>
            </div>
          </div>

          {stories.length === 0 ? (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-8 text-center text-sm text-slate-400">
              {t(
                lang,
                "Arşivlenmiş hikaye bulunmuyor. Bir hedef seçip 'Story'leri Çek' butonuna bas.",
                "No archived stories yet. Pick a target chat and click 'Fetch Stories'."
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {stories.map((st) => {
                const mediaSrc = st.local_path ? authUrl(`/api/stories/media/${st.chat_id}/${st.story_id}`) : "";
                const isVideo = (st.media_type || "").includes("video");
                return (
                  <div
                    key={`${st.chat_id}-${st.story_id}`}
                    className="rounded-2xl border border-slate-800 bg-slate-900/70 overflow-hidden flex flex-col"
                  >
                    {mediaSrc ? (
                      isVideo ? (
                        <video src={mediaSrc} controls className="w-full h-56 object-cover bg-black" />
                      ) : (
                        <img src={mediaSrc} alt={st.caption || "story"} className="w-full h-56 object-cover bg-slate-950" />
                      )
                    ) : (
                      <div className="w-full h-36 bg-slate-950 flex items-center justify-center text-slate-600 text-xs">
                        {st.media_type || "no media"}
                      </div>
                    )}
                    <div className="p-3.5 space-y-1.5 text-xs flex-1 flex flex-col justify-between">
                      <div>
                        <div className="font-semibold text-white truncate">
                          {st.chat_title || st.chat_id}
                        </div>
                        {st.caption && <p className="text-slate-300 mt-1 line-clamp-3">{st.caption}</p>}
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500 pt-2 border-t border-slate-800">
                        <span>{formatDate(st.date)}</span>
                        <span>
                          <Users className="w-3 h-3 inline mr-0.5" /> {st.views ?? 0}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
