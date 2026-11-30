import React, { useEffect, useState } from "react";
import {
  Camera,
  CheckCircle2,
  Download,
  ExternalLink,
  Globe,
  Network,
  Search,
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
          `${res.recommendations?.length || 0} benzer kanal bulundu (${res.edges_saved} bağlantı kaydedildi).`,
          `Found ${res.recommendations?.length || 0} similar channels (${res.edges_saved} links saved).`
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
      notify(t(lang, `${res.file_name} indiriliyor`, `Downloading ${res.file_name}`));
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
      notify(t(lang, `@${clean} için arşivleme başladı.`, `Archiving started for @${clean}.`));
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
      notify(t(lang, "Önce bir kanal seç.", "Pick a channel first."), "err");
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
          `${res.stories_saved} hikaye arşivlendi (${res.media_downloaded} medya dosyası).`,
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

  const subTabs: { id: "similar" | "global" | "stories"; icon: React.ElementType; label: string }[] = [
    { id: "similar", icon: Network, label: t(lang, "Benzer kanallar", "Similar channels") },
    { id: "global", icon: Globe, label: t(lang, "Telegram'da ara", "Search Telegram") },
    { id: "stories", icon: Camera, label: t(lang, "Hikayeler", "Stories") },
  ];

  return (
    <div className="space-y-6">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-slate-800">
        <div className="flex flex-wrap gap-x-5">
          {subTabs.map((st) => {
            const Icon = st.icon;
            return (
              <button
                key={st.id}
                onClick={() => setSubTab(st.id)}
                className={`inline-flex items-center gap-2 py-2.5 -mb-px text-sm font-medium border-b-2 cursor-pointer transition ${
                  subTab === st.id
                    ? "border-sky-500 text-white"
                    : "border-transparent text-slate-400 hover:text-white"
                }`}
              >
                <Icon className="w-4 h-4" />
                {st.label}
              </button>
            );
          })}
        </div>

        <button
          onClick={() => onNavigate("accounts")}
          className="text-sm text-slate-400 hover:text-sky-400 underline decoration-slate-700 underline-offset-4 cursor-pointer text-left pb-2"
        >
          {t(
            lang,
            "Benzer kanallar ve hikayeler için bağlı bir Telegram hesabı gerekir.",
            "Similar channels and stories need a connected Telegram account."
          )}
        </button>
      </div>

      {/* 1. SIMILAR CHANNELS */}
      {subTab === "similar" && (
        <div className="space-y-8">
          <form
            onSubmit={runSimilarDiscovery}
            className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4"
          >
            <div>
              <h2 className="text-lg font-semibold text-white">
                {t(lang, "Benzer kanalları bul", "Find similar channels")}
              </h2>
              <p className="text-sm text-slate-400 mt-1 max-w-2xl">
                {t(
                  lang,
                  "Bir başlangıç kanalından yola çıkar; Telegram'ın önerdiği benzer kanalları ve iletilen mesajların geldiği kanalları listeler.",
                  "Starts from one channel and lists the channels Telegram recommends and the ones its messages are forwarded from."
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <input
                value={seedTarget}
                onChange={(e) => setSeedTarget(e.target.value)}
                placeholder={t(lang, "Başlangıç kanalı (@durov veya link)", "Starting channel (@durov or link)")}
                className="flex-1 min-w-[240px] bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-sky-500"
              />
              <select
                value={depth}
                onChange={(e) => setDepth(Number(e.target.value) as 1 | 2)}
                aria-label={t(lang, "Tarama derinliği", "Search depth")}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-white"
              >
                <option value={1}>{t(lang, "1 adım, hızlı", "1 step, fast")}</option>
                <option value={2}>{t(lang, "2 adım, daha geniş", "2 steps, wider")}</option>
              </select>
              <button
                disabled={similarBusy || !seedTarget.trim()}
                className="inline-flex items-center gap-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-5 py-2.5 rounded-xl cursor-pointer disabled:opacity-50"
              >
                <Search className="w-4 h-4" />
                {similarBusy ? t(lang, "Taranıyor", "Scanning") : t(lang, "Benzer kanalları bul", "Find similar channels")}
              </button>
            </div>
          </form>

          {recommendations.length > 0 && (
            <section>
              <h3 className="text-lg font-semibold text-white mb-3">
                {t(lang, `Bulunan kanallar (${recommendations.length})`, `Channels found (${recommendations.length})`)}
              </h3>
              <ul className="grid grid-cols-1 lg:grid-cols-2 gap-x-10 divide-y divide-slate-800 lg:divide-y-0 border-t border-slate-800 lg:border-t-0">
                {recommendations.map((rec) => (
                  <li
                    key={rec.id}
                    className="py-3 flex items-center justify-between gap-3 lg:border-t lg:border-slate-800"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-medium text-[15px] text-white truncate">
                        <span className="truncate">{rec.title}</span>
                        {rec.is_verified && <CheckCircle2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />}
                      </div>
                      <div className="text-sm text-slate-500 truncate">
                        {rec.username ? `@${rec.username}` : `ID ${rec.id}`}
                        {rec.participants_count
                          ? t(lang, ` · ${rec.participants_count.toLocaleString("tr-TR")} abone`, ` · ${rec.participants_count.toLocaleString()} subscribers`)
                          : ""}
                        {rec.hop ? t(lang, ` · ${rec.hop}. adım`, ` · step ${rec.hop}`) : ""}
                      </div>
                    </div>
                    {rec.username && (
                      <button
                        onClick={() => quickScrapeUsername(rec.username)}
                        className="shrink-0 text-sm font-medium text-sky-400 hover:underline underline-offset-4 cursor-pointer"
                      >
                        {t(lang, "Arşivle", "Archive")}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Recorded graph edges */}
          <section>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 mb-3">
              <h3 className="text-lg font-semibold text-white">
                {t(lang, `Kayıtlı kanal bağlantıları (${edges.length})`, `Recorded channel links (${edges.length})`)}
              </h3>
              <div className="flex items-center gap-4 text-sm">
                <button
                  type="button"
                  onClick={() => downloadGephiCsv("edgelist_csv")}
                  className="inline-flex items-center gap-1.5 text-sky-400 hover:underline underline-offset-4 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> {t(lang, "CSV olarak indir (Gephi)", "Download CSV (Gephi)")}
                </button>
                <button
                  type="button"
                  onClick={() => downloadGephiCsv("graph_json")}
                  className="inline-flex items-center gap-1.5 text-sky-400 hover:underline underline-offset-4 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> {t(lang, "JSON olarak indir", "Download JSON")}
                </button>
              </div>
            </div>
            {edges.length === 0 ? (
              <p className="text-sm text-slate-500">
                {t(
                  lang,
                  "Henüz kanal bağlantısı yok. Yukarıya bir kanal yazıp benzer kanalları bul.",
                  "No channel links yet. Enter a channel above to find similar ones."
                )}
              </p>
            ) : (
              <div className="overflow-x-auto max-h-96 border-t border-slate-800">
                <table className="w-full min-w-[640px] text-sm text-left">
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-2 pr-3 font-medium">{t(lang, "Kaynak", "Source")}</th>
                      <th className="py-2 pr-3 font-medium">{t(lang, "Hedef kanal", "Target channel")}</th>
                      <th className="py-2 pr-3 font-medium">{t(lang, "Tür", "Type")}</th>
                      <th className="py-2 pr-3 font-medium text-right">{t(lang, "Ağırlık", "Weight")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {edges.slice(0, 80).map((ed) => (
                      <tr key={ed.id} className="hover:bg-slate-900">
                        <td className="py-2 pr-3 text-slate-200">{ed.source_name || ed.source_chat_id}</td>
                        <td className="py-2 pr-3 text-sky-300">
                          {ed.target_title || ed.target_username}{" "}
                          {ed.target_username && (
                            <span className="text-slate-500">@{ed.target_username.replace(/^@/, "")}</span>
                          )}
                        </td>
                        <td className="py-2 pr-3 text-slate-400">{ed.edge_type}</td>
                        <td className="py-2 pr-3 text-slate-400 text-right">{ed.weight}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* 2. GLOBAL SEARCH */}
      {subTab === "global" && (
        <div className="space-y-6">
          <form onSubmit={runGlobalSearch} className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-white">
                {t(lang, "Telegram'ın tamamında ara", "Search all of Telegram")}
              </h2>
              <p className="text-sm text-slate-400 mt-1 max-w-2xl">
                {t(
                  lang,
                  "Henüz arşivlemediğin açık kanalları ve mesajları bulur; beğendiğini arşive ekleyebilirsin.",
                  "Finds public channels and messages you have not archived yet, so you can add the ones you want."
                )}
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <div className="relative flex-1 min-w-[240px]">
                <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  value={globalQuery}
                  onChange={(e) => setGlobalQuery(e.target.value)}
                  placeholder={t(lang, "Kelime veya konu, ör. bitcoin", "Word or topic, e.g. bitcoin")}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-10 pr-4 py-2.5 text-sm text-white focus:outline-none focus:border-sky-500"
                />
              </div>
              <select
                value={searchType}
                onChange={(e) => setSearchType(e.target.value as "channels" | "messages")}
                aria-label={t(lang, "Aranacak şey", "What to search")}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-white"
              >
                <option value="channels">{t(lang, "Kanallar ve gruplar", "Channels and groups")}</option>
                <option value="messages">{t(lang, "Açık mesajlar", "Public messages")}</option>
              </select>
              <button
                disabled={globalBusy || !globalQuery.trim()}
                className="inline-flex items-center gap-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-5 py-2.5 rounded-xl cursor-pointer disabled:opacity-50"
              >
                <Search className="w-4 h-4" />
                {globalBusy ? t(lang, "Aranıyor", "Searching") : t(lang, "Ara", "Search")}
              </button>
            </div>
          </form>

          {globalResults.length > 0 && (
            <ul className="divide-y divide-slate-800 border-t border-slate-800">
              {globalResults.map((item, idx) =>
                searchType === "channels" ? (
                  <li
                    key={`${item.id}-${idx}`}
                    className="py-3 flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-[15px] text-white flex items-center gap-1.5">
                        <span className="truncate">{item.title}</span>
                        {item.is_verified && <CheckCircle2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />}
                      </div>
                      <div className="text-sm text-slate-500 mt-0.5">
                        {item.username ? `@${item.username}` : `ID ${item.id}`}
                        {item.chat_type ? ` · ${item.chat_type}` : ""}
                        {item.participants_count
                          ? t(lang, ` · ${item.participants_count.toLocaleString("tr-TR")} üye`, ` · ${item.participants_count.toLocaleString()} members`)
                          : ""}
                      </div>
                    </div>
                    {item.username && (
                      <button
                        onClick={() => quickScrapeUsername(item.username, item.chat_type)}
                        className="shrink-0 text-sm font-medium text-sky-400 hover:underline underline-offset-4 cursor-pointer"
                      >
                        {t(lang, "Son 100 mesajı arşivle", "Archive last 100 messages")}
                      </button>
                    )}
                  </li>
                ) : (
                  <li key={`${item.msg_id}-${idx}`} className="py-3 space-y-1.5">
                    <div className="flex items-baseline justify-between gap-3 text-sm text-slate-500">
                      <span className="font-medium text-sky-400 truncate">
                        {item.chat_title} {item.chat_username && `(@${item.chat_username})`}
                      </span>
                      <div className="flex items-center gap-3 shrink-0">
                        <span>{formatDate(item.date)}</span>
                        {item.permalink && (
                          <a href={item.permalink} target="_blank" rel="noreferrer" className="text-sky-400 hover:underline underline-offset-4 inline-flex items-center gap-0.5">
                            {t(lang, "Telegram'da aç", "Open in Telegram")} <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </div>
                    <p className="archive-text whitespace-pre-wrap">{item.text}</p>
                  </li>
                )
              )}
            </ul>
          )}
        </div>
      )}

      {/* 3. STORIES ARCHIVE */}
      {subTab === "stories" && (
        <div className="space-y-6">
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-white">
                {t(lang, "Hikayeleri arşivle", "Archive stories")}
              </h2>
              <p className="text-sm text-slate-400 mt-1 max-w-xl">
                {t(
                  lang,
                  "Telegram hikayeleri 24 saat sonra kaybolur. Kayıtlı bir kanalın aktif hikayelerini silinmeden önce indir.",
                  "Telegram stories disappear after 24 hours. Download a saved channel's active stories before they expire."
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
                aria-label={t(lang, "Kanal", "Channel")}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
              >
                <option value="">{t(lang, "Tüm kanallar", "All channels")}</option>
                {chats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title} {c.username ? `(@${c.username})` : ""}
                  </option>
                ))}
              </select>
              <button
                disabled={storiesBusy || !selectedChatId}
                onClick={fetchChatStories}
                className="inline-flex items-center gap-1.5 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-4 py-2 rounded-xl cursor-pointer disabled:opacity-40"
              >
                <Camera className="w-4 h-4" />
                {storiesBusy ? t(lang, "İndiriliyor", "Downloading") : t(lang, "Hikayeleri indir", "Download stories")}
              </button>
            </div>
          </div>

          {stories.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-700 p-8 text-center text-sm text-slate-500">
              {t(
                lang,
                "Arşivlenmiş hikaye yok. Bir kanal seçip \"Hikayeleri indir\"e bas.",
                "No archived stories yet. Pick a channel and press \"Download stories\"."
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
              {stories.map((st) => {
                const mediaSrc = st.local_path ? authUrl(`/api/stories/media/${st.chat_id}/${st.story_id}`) : "";
                const isVideo = (st.media_type || "").includes("video");
                return (
                  <figure
                    key={`${st.chat_id}-${st.story_id}`}
                    className="flex flex-col"
                  >
                    {mediaSrc ? (
                      isVideo ? (
                        <video src={mediaSrc} controls className="w-full h-56 object-cover rounded-xl bg-black" />
                      ) : (
                        <img src={mediaSrc} alt={st.caption || t(lang, "hikaye", "story")} className="w-full h-56 object-cover rounded-xl bg-slate-950" />
                      )
                    ) : (
                      <div className="w-full h-36 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-center text-slate-500 text-xs">
                        {st.media_type || t(lang, "medya yok", "no media")}
                      </div>
                    )}
                    <figcaption className="pt-2.5 text-sm flex-1 flex flex-col justify-between gap-2">
                      <div>
                        <div className="font-medium text-white truncate">
                          {st.chat_title || st.chat_id}
                        </div>
                        {st.caption && <p className="archive-text !text-[14px] mt-1 line-clamp-3">{st.caption}</p>}
                      </div>
                      <div className="flex items-center justify-between text-xs text-slate-500">
                        <span>{formatDate(st.date)}</span>
                        <span>
                          <Users className="w-3 h-3 inline mr-0.5" /> {st.views ?? 0}
                        </span>
                      </div>
                    </figcaption>
                  </figure>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
