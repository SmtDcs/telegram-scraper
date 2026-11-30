import React, { useEffect, useState } from "react";
import { Activity, BarChart3, ExternalLink, Flame, Heart, Share2, TrendingUp } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { apiFetch, BiMetricItem, BroadcastStatsResult, ChatItem } from "../api";
import { Lang, t } from "../i18n";

interface Props {
  notify: (msg: string, tone?: "ok" | "err") => void;
  onNavigate: (tab: string, extra?: Record<string, any>) => void;
  lang?: Lang;
}

export default function AnalyticsPage({ notify, onNavigate, lang = "tr" }: Props) {
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [chatId, setChatId] = useState("");
  const [days, setDays] = useState(30);
  const [data, setData] = useState<any>(null);
  const [biItems, setBiItems] = useState<BiMetricItem[]>([]);
  const [nativeStats, setNativeStats] = useState<BroadcastStatsResult | null>(null);
  const [nativeBusyId, setNativeBusyId] = useState<number | null>(null);

  useEffect(() => {
    apiFetch<ChatItem[]>("/api/chats").then(setChats).catch(() => {});
  }, []);

  useEffect(() => {
    const p = new URLSearchParams({ days: String(days) });
    if (chatId) p.set("chat_id", chatId);
    apiFetch(`/api/analytics?${p}`)
      .then(setData)
      .catch((e) => notify(e.message, "err"));
    apiFetch<{ items: BiMetricItem[] }>(`/api/analytics/bi?${p}`)
      .then((res) => setBiItems(res.items || []))
      .catch(() => setBiItems([]));
  }, [chatId, days]);

  const inspectNativeStats = async (cid: number) => {
    setNativeBusyId(cid);
    try {
      const res = await apiFetch<BroadcastStatsResult>(`/api/chats/${cid}/bi-stats`);
      setNativeStats(res);
    } catch (e: any) {
      notify(e.message, "err");
    } finally {
      setNativeBusyId(null);
    }
  };

  const topReactions: { emoji: string; count: number }[] = data?.top_reactions || [];
  const maxReactionCount = topReactions.length > 0 ? Math.max(...topReactions.map((r) => r.count), 1) : 1;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={chatId}
          onChange={(e) => setChatId(e.target.value)}
          className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
        >
          <option value="">Tüm Kanallar / Gruplar</option>
          {chats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        <select
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
        >
          <option value={7}>Son 7 Gün</option>
          <option value={30}>Son 30 Gün</option>
          <option value={90}>Son 90 Gün</option>
          <option value={365}>Son 1 Yıl</option>
        </select>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <h3 className="font-semibold text-white mb-4 flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-sky-400" /> Günlük Mesaj Dağılımı
          </h3>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data?.volume_by_day || []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="day" stroke="#64748b" fontSize={11} />
                <YAxis stroke="#64748b" fontSize={11} />
                <Tooltip contentStyle={{ background: "#0f172a", border: "1px solid #334155", borderRadius: 10 }} />
                <Bar dataKey="count" fill="#38bdf8" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <h3 className="font-semibold text-white mb-4">Saatlik Aktivite (UTC 00-23)</h3>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data?.volume_by_hour || []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis dataKey="hour" stroke="#64748b" fontSize={11} />
                <YAxis stroke="#64748b" fontSize={11} />
                <Tooltip contentStyle={{ background: "#0f172a", border: "1px solid #334155", borderRadius: 10 }} />
                <Bar dataKey="count" fill="#a78bfa" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Entities Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {[
          { title: "En Çok Kullanılan #Hashtag", rows: data?.top_hashtags || [], color: "text-sky-300" },
          { title: "En Çok Geçen $Cashtag", rows: data?.top_cashtags || [], color: "text-emerald-300" },
          { title: "En Çok Paylaşılan Domain", rows: data?.top_domains || [], color: "text-amber-300" },
          { title: "En Çok Bahsedilen @Mention", rows: data?.top_mentions || [], color: "text-fuchsia-300" },
        ].map((box) => (
          <div key={box.title} className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-2.5">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">{box.title}</h4>
            {box.rows.length === 0 ? (
              <p className="text-xs text-slate-600">Veri yok</p>
            ) : (
              box.rows.slice(0, 10).map((r: any) => (
                <button
                  key={r.value}
                  onClick={() => onNavigate("messages", { entity: r.value })}
                  className="w-full flex items-center justify-between text-xs hover:bg-slate-800/60 px-2 py-1 rounded-lg cursor-pointer"
                >
                  <span className={`${box.color} truncate`}>{r.value}</span>
                  <span className="text-slate-500">{r.count}</span>
                </button>
              ))
            )}
          </div>
        ))}
      </div>

      {/* Viral Posts + Forward Network + Top Reactions + Top Senders */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="xl:col-span-2 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <h3 className="font-semibold text-white flex items-center gap-2">
            <Flame className="w-4 h-4 text-amber-400" /> En Viral / En Çok İletilen Gönderiler
          </h3>
          <div className="space-y-2">
            {(data?.viral_posts || []).length === 0 ? (
              <p className="text-xs text-slate-500">Veri yok.</p>
            ) : (
              data.viral_posts.map((p: any) => (
                <div key={`${p.chat_id}-${p.msg_id}`} className="p-3 rounded-xl bg-slate-950/60 border border-slate-800 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-sky-400">
                      {p.chat_title || p.chat_id} #{p.msg_id}
                    </span>
                    <div className="flex items-center gap-3 text-slate-400">
                      <span>👁 {p.views.toLocaleString("tr-TR")}</span>
                      <span>↗ {p.forwards.toLocaleString("tr-TR")}</span>
                      {p.permalink && (
                        <a href={p.permalink} target="_blank" rel="noreferrer" className="text-sky-400">
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                  <p className="text-slate-300 line-clamp-2">{p.excerpt || "(metinsiz)"}</p>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="space-y-6">
          {/* Top Reactions Card */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
            <h3 className="font-semibold text-white flex items-center gap-2">
              <Heart className="w-4 h-4 text-rose-400" /> En Çok Alınan Tepkiler (Reactions)
            </h3>
            {topReactions.length === 0 ? (
              <p className="text-xs text-slate-500">Tepki verisi yok.</p>
            ) : (
              <div className="space-y-2">
                {topReactions.slice(0, 10).map((r, idx) => {
                  const pct = Math.max(4, Math.round((r.count / maxReactionCount) * 100));
                  return (
                    <div key={`${r.emoji}-${idx}`} className="text-xs space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-sm">{r.emoji}</span>
                        <span className="text-rose-300 font-semibold">{r.count.toLocaleString("tr-TR")}</span>
                      </div>
                      <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                        <div className="h-full bg-rose-400/80 rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-2.5">
            <h3 className="font-semibold text-white flex items-center gap-2">
              <Share2 className="w-4 h-4 text-emerald-400" /> İletim Kaynak Ağı (Forwards)
            </h3>
            {(data?.forward_sources || []).length === 0 ? (
              <p className="text-xs text-slate-500">İletilmiş gönderi kaydı yok.</p>
            ) : (
              data.forward_sources.map((f: any, idx: number) => (
                <div key={idx} className="flex items-center justify-between text-xs">
                  <span className="text-slate-300 truncate">{f.source_name}</span>
                  <span className="text-emerald-400 font-semibold">{f.count}</span>
                </div>
              ))
            )}
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-2.5">
            <h3 className="font-semibold text-white">En Aktif Gönderenler</h3>
            {(data?.top_senders || []).slice(0, 10).map((s: any, idx: number) => (
              <div key={idx} className="flex items-center justify-between text-xs">
                <span className="text-slate-300 truncate">{s.name}</span>
                <span className="text-sky-400 font-semibold">{s.count}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Channel BI Performance Table */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold text-white flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-emerald-400" />
              {t(lang, "Kanal BI Performans Metrikleri (ER% / ERR%)", "Channel BI Performance Metrics (ER% / ERR%)")}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {t(
                lang,
                "ER%: Gönderi başına etkileşim / abone · ERR%: Görüntülenme başına etkileşim · Resmi Telegram istatistikleri desteklenir.",
                "ER%: Engagement per post / subscribers · ERR%: Engagement per views · Supports native BroadcastStats."
              )}
            </p>
          </div>
        </div>

        {biItems.length === 0 ? (
          <p className="text-xs text-slate-500">
            {t(lang, "Seçili aralıkta BI metriği hesaplanacak veri bulunamadı.", "No BI data in selected range.")}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2 pr-3">{t(lang, "Kanal / Grup", "Channel")}</th>
                  <th className="py-2 pr-3">{t(lang, "Gönderi", "Posts")}</th>
                  <th className="py-2 pr-3">{t(lang, "Günlük Ort.", "Posts/Day")}</th>
                  <th className="py-2 pr-3">{t(lang, "Ort. Gör.", "Avg Views")}</th>
                  <th className="py-2 pr-3">{t(lang, "Ort. Tepki", "Avg React")}</th>
                  <th className="py-2 pr-3">ER %</th>
                  <th className="py-2 pr-3">ERR %</th>
                  <th className="py-2 text-right">{t(lang, "Resmi İstatistik", "Native Stats")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {biItems.map((row) => (
                  <tr key={row.chat_id} className="hover:bg-slate-950/50">
                    <td className="py-2.5 pr-3 font-medium text-white">
                      {row.title}{" "}
                      {row.username && <span className="text-slate-500 font-normal">@{row.username}</span>}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-300">{row.total_posts}</td>
                    <td className="py-2.5 pr-3 text-slate-300">{row.posts_per_day.toFixed(1)}</td>
                    <td className="py-2.5 pr-3 text-sky-300">{Math.round(row.avg_views).toLocaleString("tr-TR")}</td>
                    <td className="py-2.5 pr-3 text-rose-300">{row.avg_reactions.toFixed(1)}</td>
                    <td className="py-2.5 pr-3 font-semibold text-emerald-400">
                      {row.er_percent != null ? `${row.er_percent.toFixed(2)}%` : "—"}
                    </td>
                    <td className="py-2.5 pr-3 font-semibold text-amber-300">
                      {row.err_percent != null ? `${row.err_percent.toFixed(2)}%` : "—"}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        disabled={nativeBusyId === row.chat_id}
                        onClick={() => inspectNativeStats(row.chat_id)}
                        className="inline-flex items-center gap-1 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-sky-300 px-2.5 py-1 rounded-lg cursor-pointer disabled:opacity-50"
                      >
                        <Activity className="w-3 h-3" />
                        {nativeBusyId === row.chat_id ? "..." : t(lang, "Resmi Çek", "Inspect")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {nativeStats && (
          <div className="rounded-xl bg-slate-950/80 border border-sky-500/30 p-4 text-xs space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-sky-300">
                {t(lang, `Kanal #${nativeStats.chat_id} Resmi İstatistik Raporu`, `Native Stats for #${nativeStats.chat_id}`)}
              </span>
              <button onClick={() => setNativeStats(null)} className="text-slate-400 hover:text-white cursor-pointer">
                ✕
              </button>
            </div>
            {nativeStats.native_stats_available ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <span className="text-slate-400">{t(lang, "Takipçi", "Followers")}:</span>{" "}
                  <strong className="text-white">{nativeStats.followers?.current ?? "—"}</strong>
                </div>
                <div>
                  <span className="text-slate-400">{t(lang, "Görüntüleme/Gönderi", "Views/Post")}:</span>{" "}
                  <strong className="text-white">{nativeStats.views_per_post?.current ?? "—"}</strong>
                </div>
                <div>
                  <span className="text-slate-400">{t(lang, "Paylaşım/Gönderi", "Shares/Post")}:</span>{" "}
                  <strong className="text-white">{nativeStats.shares_per_post?.current ?? "—"}</strong>
                </div>
                <div>
                  <span className="text-slate-400">{t(lang, "Tepki/Gönderi", "Reactions/Post")}:</span>{" "}
                  <strong className="text-white">{nativeStats.reactions_per_post?.current ?? "—"}</strong>
                </div>
              </div>
            ) : (
              <p className="text-amber-300">
                {nativeStats.reason || t(lang, "Telegram resmi stats için yönetici yetkisi veya +500 abone gerekir; yerel BI metrikleri hesaplandı.", "Native stats unavailable; local BI metrics shown above.")}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
