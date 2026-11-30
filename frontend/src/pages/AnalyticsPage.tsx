import React, { useEffect, useState } from "react";
import { Activity, ExternalLink } from "lucide-react";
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
    <div className="space-y-10">
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={chatId}
          onChange={(e) => setChatId(e.target.value)}
          aria-label={t(lang, "Kanal veya grup", "Channel or group")}
          className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
        >
          <option value="">{t(lang, "Tüm kanallar ve gruplar", "All channels and groups")}</option>
          {chats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        <select
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          aria-label={t(lang, "Zaman aralığı", "Time range")}
          className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
        >
          <option value={7}>{t(lang, "Son 7 gün", "Last 7 days")}</option>
          <option value={30}>{t(lang, "Son 30 gün", "Last 30 days")}</option>
          <option value={90}>{t(lang, "Son 90 gün", "Last 90 days")}</option>
          <option value={365}>{t(lang, "Son 1 yıl", "Last year")}</option>
        </select>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-x-10 gap-y-10">
        <section>
          <h3 className="text-lg font-semibold text-white mb-4">{t(lang, "Günlük mesaj sayısı", "Messages per day")}</h3>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data?.volume_by_day || []}>
                <CartesianGrid vertical={false} stroke="#d9e0da" />
                <XAxis dataKey="day" stroke="#8a948c" fontSize={11} tickLine={false} />
                <YAxis stroke="#8a948c" fontSize={11} tickLine={false} />
                <Tooltip cursor={{ fill: "#d9e0da", opacity: 0.5 }} contentStyle={{ background: "#f6f8f5", border: "1px solid #c3ccc4", borderRadius: 7, fontSize: 12 }} />
                <Bar dataKey="count" fill="#0e5e52" radius={[2, 2, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section>
          <h3 className="text-lg font-semibold text-white mb-4">{t(lang, "Saate göre mesaj sayısı (UTC)", "Messages by hour (UTC)")}</h3>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data?.volume_by_hour || []}>
                <CartesianGrid vertical={false} stroke="#d9e0da" />
                <XAxis dataKey="hour" stroke="#8a948c" fontSize={11} tickLine={false} />
                <YAxis stroke="#8a948c" fontSize={11} tickLine={false} />
                <Tooltip cursor={{ fill: "#d9e0da", opacity: 0.5 }} contentStyle={{ background: "#f6f8f5", border: "1px solid #c3ccc4", borderRadius: 7, fontSize: 12 }} />
                <Bar dataKey="count" fill="#6fa99d" radius={[2, 2, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>

      {/* Entities */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-x-10 gap-y-8">
        {[
          { title: t(lang, "Sık geçen #etiketler", "Frequent #hashtags"), rows: data?.top_hashtags || [], color: "text-sky-400" },
          { title: t(lang, "Sık geçen $kodlar", "Frequent $cashtags"), rows: data?.top_cashtags || [], color: "text-emerald-400" },
          { title: t(lang, "Çok paylaşılan alan adları", "Most shared domains"), rows: data?.top_domains || [], color: "text-amber-400" },
          { title: t(lang, "Çok anılan @hesaplar", "Most mentioned @accounts"), rows: data?.top_mentions || [], color: "text-fuchsia-400" },
        ].map((box) => (
          <section key={box.title}>
            <h4 className="text-lg font-semibold text-white mb-3">{box.title}</h4>
            {box.rows.length === 0 ? (
              <p className="text-sm text-slate-500">{t(lang, "Bu aralıkta veri yok.", "No data in this range.")}</p>
            ) : (
              <ul className="divide-y divide-slate-800 border-t border-slate-800">
                {box.rows.slice(0, 10).map((r: any) => (
                  <li key={r.value}>
                    <button
                      onClick={() => onNavigate("messages", { entity: r.value })}
                      className="w-full flex items-baseline justify-between gap-3 text-sm py-2 hover:underline underline-offset-4 cursor-pointer"
                    >
                      <span className={`${box.color} truncate`}>{r.value}</span>
                      <span className="text-slate-500 shrink-0">{r.count}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>

      {/* Popular posts, reactions, forwards, senders */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-x-10 gap-y-10">
        <section className="xl:col-span-2">
          <h3 className="text-lg font-semibold text-white mb-3">{t(lang, "En çok izlenen ve iletilen gönderiler", "Most viewed and forwarded posts")}</h3>
          {(data?.viral_posts || []).length === 0 ? (
            <p className="text-sm text-slate-500">{t(lang, "Bu aralıkta veri yok.", "No data in this range.")}</p>
          ) : (
            <ul className="divide-y divide-slate-800 border-t border-slate-800">
              {data.viral_posts.map((p: any) => (
                <li key={`${p.chat_id}-${p.msg_id}`} className="py-3 space-y-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm">
                    <span className="font-medium text-sky-400">
                      {p.chat_title || p.chat_id} #{p.msg_id}
                    </span>
                    <div className="flex items-center gap-4 text-slate-500">
                      <span>{p.views.toLocaleString("tr-TR")} {t(lang, "görüntülenme", "views")}</span>
                      <span>{p.forwards.toLocaleString("tr-TR")} {t(lang, "iletim", "forwards")}</span>
                      {p.permalink && (
                        <a
                          href={p.permalink}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={t(lang, "Telegram'da aç", "Open in Telegram")}
                          className="text-sky-400"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                  <p className="archive-text !text-[14px] line-clamp-2">{p.excerpt || t(lang, "(metin yok)", "(no text)")}</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="space-y-10">
          <section>
            <h3 className="text-lg font-semibold text-white mb-3">{t(lang, "En çok alınan tepkiler", "Most received reactions")}</h3>
            {topReactions.length === 0 ? (
              <p className="text-sm text-slate-500">{t(lang, "Tepki verisi yok.", "No reaction data.")}</p>
            ) : (
              <div className="space-y-2.5">
                {topReactions.slice(0, 10).map((r, idx) => {
                  const pct = Math.max(4, Math.round((r.count / maxReactionCount) * 100));
                  return (
                    <div key={`${r.emoji}-${idx}`} className="space-y-1">
                      <div className="flex items-baseline justify-between">
                        <span className="text-sm">{r.emoji}</span>
                        <span className="text-sm text-slate-400">{r.count.toLocaleString("tr-TR")}</span>
                      </div>
                      <div className="h-1 bg-slate-800 rounded-full overflow-hidden">
                        <div className="h-full bg-rose-400/80 rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section>
            <h3 className="text-lg font-semibold text-white mb-3">{t(lang, "İletilen mesajların kaynağı", "Where forwards come from")}</h3>
            {(data?.forward_sources || []).length === 0 ? (
              <p className="text-sm text-slate-500">{t(lang, "İletilmiş mesaj kaydı yok.", "No forwarded messages on record.")}</p>
            ) : (
              <ul className="divide-y divide-slate-800 border-t border-slate-800">
                {data.forward_sources.map((f: any, idx: number) => (
                  <li key={idx} className="flex items-baseline justify-between gap-3 text-sm py-2">
                    <span className="text-slate-300 truncate">{f.source_name}</span>
                    <span className="text-slate-500 shrink-0">{f.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h3 className="text-lg font-semibold text-white mb-3">{t(lang, "En çok yazanlar", "Most active senders")}</h3>
            {(data?.top_senders || []).length === 0 ? (
              <p className="text-sm text-slate-500">{t(lang, "Bu aralıkta veri yok.", "No data in this range.")}</p>
            ) : (
              <ul className="divide-y divide-slate-800 border-t border-slate-800">
                {(data?.top_senders || []).slice(0, 10).map((s: any, idx: number) => (
                  <li key={idx} className="flex items-baseline justify-between gap-3 text-sm py-2">
                    <span className="text-slate-300 truncate">{s.name}</span>
                    <span className="text-slate-500 shrink-0">{s.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      {/* Channel engagement table */}
      <section className="pb-6">
        <h3 className="text-lg font-semibold text-white">
          {t(lang, "Kanal etkileşimi", "Channel engagement")}
        </h3>
        <p className="text-sm text-slate-400 mt-1 mb-4 max-w-3xl">
          {t(
            lang,
            "ER %: gönderi başına etkileşimin abone sayısına oranı. ERR %: etkileşimin görüntülenmeye oranı. \"Telegram istatistiği\" yönetici yetkisi ve en az 500 abone gerektirir.",
            "ER %: engagement per post relative to subscribers. ERR %: engagement relative to views. \"Telegram stats\" needs admin rights and at least 500 subscribers."
          )}
        </p>

        {biItems.length === 0 ? (
          <p className="text-sm text-slate-500">
            {t(lang, "Seçili aralıkta hesaplanacak veri yok. Daha uzun bir aralık seç.", "No data to calculate in this range. Pick a longer range.")}
          </p>
        ) : (
          <div className="overflow-x-auto border-t border-slate-800">
            <table className="w-full min-w-[720px] text-sm text-left">
              <thead className="text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2 pr-3 font-medium">{t(lang, "Kanal veya grup", "Channel or group")}</th>
                  <th className="py-2 pr-3 font-medium text-right">{t(lang, "Gönderi", "Posts")}</th>
                  <th className="py-2 pr-3 font-medium text-right">{t(lang, "Günlük gönderi", "Posts per day")}</th>
                  <th className="py-2 pr-3 font-medium text-right">{t(lang, "Ort. görüntülenme", "Avg views")}</th>
                  <th className="py-2 pr-3 font-medium text-right">{t(lang, "Ort. tepki", "Avg reactions")}</th>
                  <th className="py-2 pr-3 font-medium text-right">ER %</th>
                  <th className="py-2 pr-3 font-medium text-right">ERR %</th>
                  <th className="py-2 font-medium text-right">{t(lang, "Telegram istatistiği", "Telegram stats")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {biItems.map((row) => (
                  <tr key={row.chat_id} className="hover:bg-slate-900">
                    <td className="py-2.5 pr-3 font-medium text-white">
                      {row.title}{" "}
                      {row.username && <span className="text-slate-500 font-normal">@{row.username}</span>}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-300 text-right">{row.total_posts}</td>
                    <td className="py-2.5 pr-3 text-slate-300 text-right">{row.posts_per_day.toFixed(1)}</td>
                    <td className="py-2.5 pr-3 text-slate-300 text-right">{Math.round(row.avg_views).toLocaleString("tr-TR")}</td>
                    <td className="py-2.5 pr-3 text-slate-300 text-right">{row.avg_reactions.toFixed(1)}</td>
                    <td className="py-2.5 pr-3 font-semibold text-emerald-400 text-right">
                      {row.er_percent != null ? `${row.er_percent.toFixed(2)}%` : "—"}
                    </td>
                    <td className="py-2.5 pr-3 font-semibold text-amber-400 text-right">
                      {row.err_percent != null ? `${row.err_percent.toFixed(2)}%` : "—"}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        disabled={nativeBusyId === row.chat_id}
                        onClick={() => inspectNativeStats(row.chat_id)}
                        className="inline-flex items-center gap-1 text-sky-400 hover:underline underline-offset-4 cursor-pointer disabled:opacity-50"
                      >
                        <Activity className="w-3 h-3" />
                        {nativeBusyId === row.chat_id ? t(lang, "Alınıyor", "Loading") : t(lang, "Göster", "Show")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {nativeStats && (
          <div className="mt-6 rounded-2xl border border-slate-800 bg-slate-900 p-5 text-sm space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span className="font-semibold text-white">
                {t(lang, `Kanal #${nativeStats.chat_id} Telegram istatistiği`, `Telegram stats for #${nativeStats.chat_id}`)}
              </span>
              <button
                onClick={() => setNativeStats(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                {t(lang, "Kapat", "Close")}
              </button>
            </div>
            {nativeStats.native_stats_available ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <span className="text-slate-400">{t(lang, "Takipçi", "Followers")}:</span>{" "}
                  <strong className="text-white">{nativeStats.followers?.current ?? "—"}</strong>
                </div>
                <div>
                  <span className="text-slate-400">{t(lang, "Görüntülenme/gönderi", "Views/post")}:</span>{" "}
                  <strong className="text-white">{nativeStats.views_per_post?.current ?? "—"}</strong>
                </div>
                <div>
                  <span className="text-slate-400">{t(lang, "Paylaşım/gönderi", "Shares/post")}:</span>{" "}
                  <strong className="text-white">{nativeStats.shares_per_post?.current ?? "—"}</strong>
                </div>
                <div>
                  <span className="text-slate-400">{t(lang, "Tepki/gönderi", "Reactions/post")}:</span>{" "}
                  <strong className="text-white">{nativeStats.reactions_per_post?.current ?? "—"}</strong>
                </div>
              </div>
            ) : (
              <p className="text-amber-400">
                {nativeStats.reason || t(lang, "Telegram istatistiği için yönetici yetkisi ve en az 500 abone gerekir. Yukarıdaki değerler arşivden hesaplandı.", "Telegram stats need admin rights and at least 500 subscribers. The values above are calculated from your archive.")}
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
