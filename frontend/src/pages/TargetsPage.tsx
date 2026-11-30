import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Download,
  FileDown,
  FolderSearch,
  Globe,
  MessageSquare,
  Plus,
  Radio,
  Trash2,
  Users,
} from "lucide-react";
import { AccountItem, apiFetch, ChatItem, DialogItem, formatDate } from "../api";

interface Props {
  notify: (msg: string, tone?: "ok" | "err") => void;
  onNavigate: (tab: string, extra?: Record<string, any>) => void;
}

const MEDIA_TYPE_OPTIONS = ["photo", "video", "video_note", "document", "voice", "audio", "animation", "sticker"];

export default function TargetsPage({ notify, onNavigate }: Props) {
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [targetInput, setTargetInput] = useState("");
  const [resolveAccountId, setResolveAccountId] = useState("");
  const [publicInput, setPublicInput] = useState("");
  const [publicLimit, setPublicLimit] = useState(200);
  const [publicMedia, setPublicMedia] = useState(false);

  // Dialog browser
  const [dialogAccountId, setDialogAccountId] = useState("");
  const [dialogs, setDialogs] = useState<DialogItem[]>([]);
  const [dialogSearch, setDialogSearch] = useState("");
  const [loadingDialogs, setLoadingDialogs] = useState(false);
  const [showDialogs, setShowDialogs] = useState(false);

  // Scrape messages modal
  const [scrapeModal, setScrapeModal] = useState<ChatItem | null>(null);
  const [topics, setTopics] = useState<{ topic_id: number; title: string }[]>([]);
  const [msgOpts, setMsgOpts] = useState({
    account_id: "",
    limit: 500,
    incremental: false,
    resume_backfill: false,
    date_from: "",
    date_to: "",
    topic_id: "",
    include_comments: false,
    download_media: false,
    max_media_mb: 50,
    harvest_senders: true,
    media_types: [] as string[],
  });

  // Scrape members modal
  const [memModal, setMemModal] = useState<ChatItem | null>(null);
  const [memOpts, setMemOpts] = useState({
    account_id: "",
    limit: 5000,
    aggressive: false,
    confirm_danger: false,
    fetch_bio: false,
    download_avatars: false,
  });

  // Public web chat update modal
  const [publicModal, setPublicModal] = useState<ChatItem | null>(null);
  const [publicModalOpts, setPublicModalOpts] = useState({
    limit: 200,
    download_media: false,
    resume_backfill: false,
    proxy_url: "",
  });

  const load = async () => {
    try {
      const [c, a] = await Promise.all([
        apiFetch<ChatItem[]>("/api/chats"),
        apiFetch<AccountItem[]>("/api/accounts"),
      ]);
      setChats(c);
      setAccounts(a);
      if (!dialogAccountId && a.length > 0) {
        const preferred = a.find((x) => x.status === "connected") || a.find((x) => x.is_default) || a[0];
        if (preferred) setDialogAccountId(String(preferred.id));
      }
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  useEffect(() => {
    load();
  }, []);

  const resolveTarget = async (t: string, accIdOverride?: string) => {
    try {
      const chosenAcc = accIdOverride !== undefined ? accIdOverride : resolveAccountId;
      const chat = await apiFetch<ChatItem>("/api/chats/resolve", {
        method: "POST",
        body: JSON.stringify({
          target: t,
          account_id: chosenAcc ? Number(chosenAcc) : null,
        }),
      });
      notify(`Hedef eklendi: ${chat.title}`);
      setTargetInput("");
      load();
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  const runPublic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!publicInput.trim()) return;
    try {
      await apiFetch("/api/chats/public-scrape", {
        method: "POST",
        body: JSON.stringify({ target: publicInput.trim(), limit: publicLimit, download_media: publicMedia }),
      });
      notify("API anahtarsız herkese açık kanal kazıma işi başlatıldı!");
      setPublicInput("");
      setTimeout(load, 1500);
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const submitPublicUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!publicModal) return;
    try {
      await apiFetch("/api/chats/public-scrape", {
        method: "POST",
        body: JSON.stringify({
          target: publicModal.username || publicModal.title,
          limit: publicModalOpts.limit,
          download_media: publicModalOpts.download_media,
          resume_backfill: publicModalOpts.resume_backfill,
          proxy_url: publicModalOpts.proxy_url.trim(),
        }),
      });
      notify(`@${publicModal.username || publicModal.title} güncelleme işi kuyruğa alındı!`);
      setPublicModal(null);
      setTimeout(load, 1500);
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const browseDialogs = async (accountIdStr?: string) => {
    const selectedId =
      accountIdStr ||
      dialogAccountId ||
      String((accounts.find((a) => a.status === "connected") || accounts[0])?.id || "");
    if (!selectedId) {
      notify("Önce Hesaplar sekmesinden bir MTProto hesabı bağla.", "err");
      return;
    }
    setDialogAccountId(selectedId);
    setLoadingDialogs(true);
    setShowDialogs(true);
    try {
      setDialogs(await apiFetch<DialogItem[]>(`/api/accounts/${selectedId}/dialogs?limit=250`));
    } catch (err: any) {
      notify(err.message, "err");
    } finally {
      setLoadingDialogs(false);
    }
  };

  const openScrapeModal = async (c: ChatItem) => {
    setScrapeModal(c);
    setTopics([]);
    // Reset stale topic_id and prefill chat's account_id cleanly
    setMsgOpts((prev) => ({
      ...prev,
      topic_id: "",
      account_id: c.account_id ? String(c.account_id) : "",
      resume_backfill: false,
    }));
    if (c.is_forum) {
      try {
        setTopics(await apiFetch(`/api/chats/${c.id}/topics`));
      } catch {
        // ignore
      }
    }
  };

  const openMemModal = (c: ChatItem) => {
    setMemModal(c);
    setMemOpts((prev) => ({
      ...prev,
      account_id: c.account_id ? String(c.account_id) : "",
      confirm_danger: false,
    }));
  };

  const submitScrapeMessages = async () => {
    if (!scrapeModal) return;
    try {
      await apiFetch(`/api/chats/${scrapeModal.id}/scrape-messages`, {
        method: "POST",
        body: JSON.stringify({
          account_id: msgOpts.account_id ? Number(msgOpts.account_id) : null,
          limit: msgOpts.limit,
          incremental: msgOpts.incremental,
          resume_backfill: msgOpts.resume_backfill,
          date_from: msgOpts.date_from || null,
          date_to: msgOpts.date_to || null,
          topic_id: msgOpts.topic_id ? Number(msgOpts.topic_id) : null,
          include_comments: msgOpts.include_comments,
          download_media: msgOpts.download_media,
          media_types: msgOpts.media_types.length ? msgOpts.media_types : null,
          max_media_mb: msgOpts.max_media_mb,
          harvest_senders: msgOpts.harvest_senders,
        }),
      });
      notify(`${scrapeModal.title} için mesaj kazıma işi kuyruğa alındı!`);
      setScrapeModal(null);
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  const submitScrapeMembers = async () => {
    if (!memModal) return;
    if (memOpts.aggressive && !memOpts.confirm_danger) {
      notify("Agresif tarama için risk onay kutusunu işaretlemelisin.", "err");
      return;
    }
    try {
      await apiFetch(`/api/chats/${memModal.id}/scrape-members`, {
        method: "POST",
        body: JSON.stringify({
          account_id: memOpts.account_id ? Number(memOpts.account_id) : null,
          limit: memOpts.limit,
          aggressive: memOpts.aggressive,
          confirm_danger: memOpts.confirm_danger,
          fetch_bio: memOpts.fetch_bio,
          download_avatars: memOpts.download_avatars,
        }),
      });
      notify(`${memModal.title} için üye/admin kazıma işi başlatıldı!`);
      setMemModal(null);
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  const triggerDownloadMissingMedia = async (c: ChatItem) => {
    try {
      await apiFetch(`/api/chats/${c.id}/download-media`, {
        method: "POST",
        body: JSON.stringify({
          account_id: c.account_id || null,
          limit: 200,
        }),
      });
      notify(`${c.title} için eksik medyaları indirme işi başlatıldı!`);
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  const toggleLive = async (c: ChatItem) => {
    if (c.chat_type === "public_web") return;
    try {
      await apiFetch(`/api/chats/${c.id}`, {
        method: "PATCH",
        body: JSON.stringify({ monitor_live: !c.monitor_live }),
      });
      load();
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  const toggleMediaType = (t: string) => {
    setMsgOpts((prev) => ({
      ...prev,
      media_types: prev.media_types.includes(t)
        ? prev.media_types.filter((x) => x !== t)
        : [...prev.media_types, t],
    }));
  };

  const accountLabel = (a: AccountItem) =>
    `${a.name}${a.username ? ` (@${a.username})` : ""} · ${a.status}`;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* MTProto Target Add */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-white flex items-center gap-2">
              <Plus className="w-4 h-4 text-sky-400" /> MTProto Hedef Ekle (Özel & Açık)
            </h3>
            <button
              onClick={() => browseDialogs()}
              className="inline-flex items-center gap-1.5 text-xs bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 px-3 py-1.5 rounded-lg cursor-pointer"
            >
              <FolderSearch className="w-3.5 h-3.5" /> Katıldığım Sohbetleri Tara
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {accounts.length > 0 && (
              <select
                value={resolveAccountId}
                onChange={(e) => setResolveAccountId(e.target.value)}
                title="Hedef çözecek MTProto hesabı"
                className="bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-2 text-xs text-white max-w-44"
              >
                <option value="">Varsayılan Hesap</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountLabel(a)}
                  </option>
                ))}
              </select>
            )}
            <input
              value={targetInput}
              onChange={(e) => setTargetInput(e.target.value)}
              placeholder="@kullanici, t.me/+davet, veya -100123456789"
              className="flex-1 min-w-44 bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2 text-sm text-white"
            />
            <button
              onClick={() => targetInput.trim() && resolveTarget(targetInput.trim())}
              className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-4 py-2 rounded-xl cursor-pointer"
            >
              Çöz & Ekle
            </button>
          </div>
        </div>

        {/* Zero-auth Public Channel Scraper */}
        <form onSubmit={runPublic} className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <h3 className="font-semibold text-white flex items-center gap-2">
            <Globe className="w-4 h-4 text-emerald-400" /> API Anahtarsız Herkese Açık Kanal Kazı (t.me/s)
          </h3>
          <div className="flex flex-wrap gap-2">
            <input
              value={publicInput}
              onChange={(e) => setPublicInput(e.target.value)}
              placeholder="@telegram veya t.me/kanal"
              className="flex-1 min-w-44 bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2 text-sm text-white"
            />
            <input
              type="number"
              value={publicLimit}
              onChange={(e) => setPublicLimit(Number(e.target.value))}
              className="w-24 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
              title="Mesaj limiti"
            />
            <label className="flex items-center gap-1.5 text-xs text-slate-300 px-1">
              <input
                type="checkbox"
                checked={publicMedia}
                onChange={(e) => setPublicMedia(e.target.checked)}
                className="accent-emerald-500"
              />
              Medya
            </label>
            <button className="bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm px-4 py-2 rounded-xl cursor-pointer">
              Başlat
            </button>
          </div>
        </form>
      </div>

      {/* Dialog Browser Drawer */}
      {showDialogs && (
        <div className="rounded-2xl border border-sky-500/30 bg-slate-900 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-semibold text-white">Katıldığın Telegram Kanalları ve Grupları ({dialogs.length})</h3>
            <div className="flex flex-wrap items-center gap-2">
              {accounts.length > 0 && (
                <select
                  value={dialogAccountId}
                  onChange={(e) => browseDialogs(e.target.value)}
                  className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {accountLabel(a)}
                    </option>
                  ))}
                </select>
              )}
              <input
                value={dialogSearch}
                onChange={(e) => setDialogSearch(e.target.value)}
                placeholder="Sohbet ara..."
                className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-white"
              />
              <button onClick={() => setShowDialogs(false)} className="text-xs text-slate-400 hover:text-white cursor-pointer">
                Kapat
              </button>
            </div>
          </div>
          {loadingDialogs ? (
            <p className="text-sm text-slate-400">Telegram dialogları yükleniyor...</p>
          ) : (
            <div className="max-h-72 overflow-y-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {dialogs
                .filter(
                  (d) =>
                    !dialogSearch.trim() ||
                    d.title.toLowerCase().includes(dialogSearch.toLowerCase()) ||
                    d.username.toLowerCase().includes(dialogSearch.toLowerCase())
                )
                .map((d) => (
                  <div key={d.id} className="flex items-center justify-between p-2.5 rounded-xl bg-slate-950/70 border border-slate-800">
                    <div className="min-w-0 pr-2">
                      <div className="text-xs font-medium text-white truncate">{d.title}</div>
                      <div className="text-[11px] text-slate-400">
                        {d.chat_type} {d.username ? `· @${d.username}` : ""} {d.participants_count ? `· ${d.participants_count} üye` : ""}
                      </div>
                    </div>
                    <button
                      onClick={() => resolveTarget(String(d.id), dialogAccountId)}
                      className="shrink-0 text-xs bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 px-2.5 py-1 rounded-lg cursor-pointer"
                    >
                      Ekle
                    </button>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}

      {/* Targets Table */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-950/80 text-xs uppercase text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-4 py-3">Hedef</th>
                <th className="px-4 py-3">Tür</th>
                <th className="px-4 py-3">İstatistik</th>
                <th className="px-4 py-3">Canlı</th>
                <th className="px-4 py-3">Son Kazıma</th>
                <th className="px-4 py-3 text-right">İşlemler</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {chats.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                    Henüz kayıtlı hedef yok. Yukarıdan bir kanal ekle veya herkese açık kazıma başlat.
                  </td>
                </tr>
              ) : (
                chats.map((c) => {
                  const isPublicWeb = c.chat_type === "public_web";
                  return (
                    <tr key={c.id} className="hover:bg-slate-800/30">
                      <td className="px-4 py-3">
                        <button
                          onClick={() => onNavigate("messages", { chatId: c.id })}
                          className="text-left group cursor-pointer"
                        >
                          <div className="font-semibold text-white group-hover:text-sky-400 flex items-center gap-1.5">
                            {c.title}
                            {c.is_forum ? (
                              <span className="text-[10px] bg-violet-500/20 text-violet-300 px-1.5 py-0.5 rounded">FORUM</span>
                            ) : null}
                          </div>
                          <div className="text-xs text-slate-400">
                            {c.username ? `@${c.username}` : `ID: ${c.id}`}
                            {c.participants_count ? ` · ${c.participants_count.toLocaleString("tr-TR")} abone/üye` : ""}
                          </div>
                        </button>
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-xs bg-slate-800 text-slate-300 px-2 py-0.5 rounded-md">{c.chat_type}</span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-300">
                        <div>{c.message_count.toLocaleString("tr-TR")} mesaj</div>
                        <div className="text-slate-500">
                          {c.scraped_members_count} üye · {c.media_count} medya
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <button
                          disabled={isPublicWeb}
                          title={isPublicWeb ? "Sadece MTProto" : c.monitor_live ? "Canlı izlemeyi kapat" : "Canlı izlemeyi aç"}
                          onClick={() => toggleLive(c)}
                          className={`inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full ${
                            isPublicWeb
                              ? "bg-slate-900 text-slate-600 cursor-not-allowed opacity-60"
                              : c.monitor_live
                              ? "bg-emerald-500/20 text-emerald-300 cursor-pointer"
                              : "bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
                          }`}
                        >
                          <Radio className="w-3 h-3" /> {isPublicWeb ? "MTProto" : c.monitor_live ? "Açık" : "Kapalı"}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-400">{formatDate(c.last_scraped_at)}</td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {isPublicWeb ? (
                            <button
                              onClick={() => {
                                setPublicModal(c);
                                setPublicModalOpts({
                                  limit: 200,
                                  download_media: false,
                                  resume_backfill: false,
                                  proxy_url: "",
                                });
                              }}
                              className="text-xs bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Download className="w-3.5 h-3.5" /> Güncelle
                            </button>
                          ) : (
                            <>
                              <button
                                onClick={() => openScrapeModal(c)}
                                className="text-xs bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                              >
                                <MessageSquare className="w-3.5 h-3.5" /> Mesaj Kazı
                              </button>
                              <button
                                onClick={() => openMemModal(c)}
                                className="text-xs bg-violet-500/15 hover:bg-violet-500/25 text-violet-300 px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Users className="w-3.5 h-3.5" /> Üye Kazı
                              </button>
                              <button
                                onClick={() => triggerDownloadMissingMedia(c)}
                                className="text-xs bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                                title="Daha önce indirilmemiş medyaları indir"
                              >
                                <FileDown className="w-3.5 h-3.5" /> Eksik Medyaları İndir
                              </button>
                            </>
                          )}
                          <button
                            onClick={async () => {
                              if (!confirm(`'${c.title}' ve tüm verileri silinsin mi?`)) return;
                              await apiFetch(`/api/chats/${c.id}`, { method: "DELETE" });
                              notify("Hedef silindi.");
                              load();
                            }}
                            className="text-rose-400 hover:bg-rose-500/10 p-1.5 rounded-lg cursor-pointer"
                            title="Hedefi Sil"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Public Web Update Modal */}
      {publicModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <form onSubmit={submitPublicUpdate} className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-lg font-semibold text-white">
              Açık Kanal Güncelle · @{publicModal.username || publicModal.title}
            </h3>
            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Mesaj Limiti</label>
                <input
                  type="number"
                  min={1}
                  max={50000}
                  value={publicModalOpts.limit}
                  onChange={(e) => setPublicModalOpts({ ...publicModalOpts, limit: Number(e.target.value) })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Proxy URL (opsiyonel)</label>
                <input
                  value={publicModalOpts.proxy_url}
                  onChange={(e) => setPublicModalOpts({ ...publicModalOpts, proxy_url: e.target.value })}
                  placeholder="http://user:pass@host:8080 veya socks5://..."
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white text-xs"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={publicModalOpts.download_media}
                  onChange={(e) => setPublicModalOpts({ ...publicModalOpts, download_media: e.target.checked })}
                  className="accent-emerald-500"
                />
                Medya dosyalarını indir
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={publicModalOpts.resume_backfill}
                  onChange={(e) => setPublicModalOpts({ ...publicModalOpts, resume_backfill: e.target.checked })}
                  className="accent-emerald-500"
                />
                Kaldığı yerden geçmişe devam et (backfill)
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPublicModal(null)}
                className="px-4 py-2 text-sm text-slate-400 hover:text-white cursor-pointer"
              >
                İptal
              </button>
              <button className="bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold px-5 py-2 rounded-xl text-sm cursor-pointer">
                Kazımayı Başlat
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Scrape Messages Modal */}
      {scrapeModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-white">Mesaj Kazı · {scrapeModal.title}</h3>
            {accounts.length > 0 && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">MTProto Hesabı</label>
                <select
                  value={msgOpts.account_id}
                  onChange={(e) => setMsgOpts({ ...msgOpts, account_id: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
                >
                  <option value="">Otomatik (Sağlıklı / Varsayılan)</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {accountLabel(a)}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Mesaj Limiti</label>
                <input
                  type="number"
                  value={msgOpts.limit}
                  onChange={(e) => setMsgOpts({ ...msgOpts, limit: Number(e.target.value) })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Max Medya (MB)</label>
                <input
                  type="number"
                  value={msgOpts.max_media_mb}
                  onChange={(e) => setMsgOpts({ ...msgOpts, max_media_mb: Number(e.target.value) })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Başlangıç Tarihi</label>
                <input
                  type="date"
                  value={msgOpts.date_from}
                  onChange={(e) => setMsgOpts({ ...msgOpts, date_from: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Bitiş Tarihi</label>
                <input
                  type="date"
                  value={msgOpts.date_to}
                  onChange={(e) => setMsgOpts({ ...msgOpts, date_to: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
            </div>

            {topics.length > 0 && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">Forum Başlığı (opsiyonel)</label>
                <select
                  value={msgOpts.topic_id}
                  onChange={(e) => setMsgOpts({ ...msgOpts, topic_id: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
                >
                  <option value="">Tüm Başlıklar</option>
                  {topics.map((t) => (
                    <option key={t.topic_id} value={t.topic_id}>
                      #{t.topic_id} · {t.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-300">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={msgOpts.incremental}
                  onChange={(e) =>
                    setMsgOpts({
                      ...msgOpts,
                      incremental: e.target.checked,
                      resume_backfill: e.target.checked ? false : msgOpts.resume_backfill,
                    })
                  }
                  className="accent-sky-500"
                />
                Artımlı (sadece yeni mesajlar)
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={msgOpts.resume_backfill}
                  onChange={(e) =>
                    setMsgOpts({
                      ...msgOpts,
                      resume_backfill: e.target.checked,
                      incremental: e.target.checked ? false : msgOpts.incremental,
                    })
                  }
                  className="accent-sky-500"
                />
                Kaldığı yerden geçmişe devam et
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={msgOpts.include_comments}
                  onChange={(e) => setMsgOpts({ ...msgOpts, include_comments: e.target.checked })}
                  className="accent-sky-500"
                />
                Kanal yorumlarını da çek
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={msgOpts.download_media}
                  onChange={(e) => setMsgOpts({ ...msgOpts, download_media: e.target.checked })}
                  className="accent-sky-500"
                />
                Medya dosyalarını indir
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={msgOpts.harvest_senders}
                  onChange={(e) => setMsgOpts({ ...msgOpts, harvest_senders: e.target.checked })}
                  className="accent-sky-500"
                />
                Gönderen profillerini topla
              </label>
            </div>

            {msgOpts.download_media && (
              <div>
                <div className="text-xs text-slate-400 mb-1.5">Medya Türü Filtresi (boş = hepsi)</div>
                <div className="flex flex-wrap gap-1.5">
                  {MEDIA_TYPE_OPTIONS.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => toggleMediaType(t)}
                      className={`text-xs px-2.5 py-1 rounded-lg border cursor-pointer ${
                        msgOpts.media_types.includes(t)
                          ? "bg-sky-500/20 border-sky-500 text-sky-300"
                          : "bg-slate-950 border-slate-700 text-slate-400"
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setScrapeModal(null)} className="px-4 py-2 text-sm text-slate-400 cursor-pointer">
                İptal
              </button>
              <button onClick={submitScrapeMessages} className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold px-5 py-2 rounded-xl text-sm cursor-pointer">
                Kazımayı Başlat
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Scrape Members Modal */}
      {memModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-lg font-semibold text-white">Üye & Admin Kazı · {memModal.title}</h3>
            {accounts.length > 0 && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">MTProto Hesabı</label>
                <select
                  value={memOpts.account_id}
                  onChange={(e) => setMemOpts({ ...memOpts, account_id: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
                >
                  <option value="">Otomatik (Sağlıklı / Varsayılan)</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {accountLabel(a)}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="block text-xs text-slate-400 mb-1">Maksimum Üye</label>
              <input
                type="number"
                value={memOpts.limit}
                onChange={(e) => setMemOpts({ ...memOpts, limit: Number(e.target.value) })}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
              />
            </div>
            <div className="space-y-2 text-xs text-slate-300">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={memOpts.aggressive}
                  onChange={(e) =>
                    setMemOpts({
                      ...memOpts,
                      aggressive: e.target.checked,
                      confirm_danger: e.target.checked ? memOpts.confirm_danger : false,
                    })
                  }
                  className="accent-rose-500"
                />
                Agresif a-z / 0-9 tarama (10.000+ büyük gruplar için)
              </label>

              {memOpts.aggressive && (
                <div className="rounded-xl border border-rose-500/50 bg-rose-950/60 p-3 space-y-2 text-rose-200">
                  <div className="flex items-center gap-2 font-semibold text-rose-300">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
                    Telegram Ban / Dondurma Riski Uyarısı
                  </div>
                  <p className="text-[11px] leading-relaxed text-rose-200/90">
                    Agresif <code className="text-rose-100">a-z / 0-9</code> üye taraması Telegram anti-spam sistemini
                    tetikleyebilir; hesabın <code className="text-rose-100">FloodWait</code>,{" "}
                    <code className="text-rose-100">PeerFlood</code> veya kalıcı hesap dondurma/ban riski taşır. Ana
                    hesabında kullanma!
                  </p>
                  <label className="flex items-center gap-2 pt-1 font-medium text-rose-100 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={memOpts.confirm_danger}
                      onChange={(e) => setMemOpts({ ...memOpts, confirm_danger: e.target.checked })}
                      className="accent-rose-500"
                    />
                    Ban/dondurma riskini anlıyorum, onaylıyorum
                  </label>
                </div>
              )}

              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={memOpts.fetch_bio}
                  onChange={(e) => setMemOpts({ ...memOpts, fetch_bio: e.target.checked })}
                  className="accent-violet-500"
                />
                Kullanıcı biyografilerini (bio) çek (yavaş, güvenli hızda)
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={memOpts.download_avatars}
                  onChange={(e) => setMemOpts({ ...memOpts, download_avatars: e.target.checked })}
                  className="accent-violet-500"
                />
                Profil fotoğraflarını indir
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setMemModal(null)} className="px-4 py-2 text-sm text-slate-400 cursor-pointer">
                İptal
              </button>
              <button
                disabled={memOpts.aggressive && !memOpts.confirm_danger}
                onClick={submitScrapeMembers}
                className="bg-violet-500 hover:bg-violet-400 text-white font-semibold px-5 py-2 rounded-xl text-sm cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Üyeleri Çek
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
