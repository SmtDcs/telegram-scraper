import React, { useEffect, useState } from "react";
import { AlertTriangle, FolderSearch, Radio, Trash2 } from "lucide-react";
import { AccountItem, apiFetch, ChatItem, DialogItem, formatDate } from "../api";
import { Lang, t } from "../i18n";

interface Props {
  notify: (msg: string, tone?: "ok" | "err") => void;
  onNavigate: (tab: string, extra?: Record<string, any>) => void;
  lang?: Lang;
}

const MEDIA_TYPE_OPTIONS = ["photo", "video", "video_note", "document", "voice", "audio", "animation", "sticker"];

export default function TargetsPage({ notify, onNavigate, lang = "tr" }: Props) {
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

  const resolveTarget = async (target: string, accIdOverride?: string) => {
    try {
      const chosenAcc = accIdOverride !== undefined ? accIdOverride : resolveAccountId;
      const chat = await apiFetch<ChatItem>("/api/chats/resolve", {
        method: "POST",
        body: JSON.stringify({
          target,
          account_id: chosenAcc ? Number(chosenAcc) : null,
        }),
      });
      notify(t(lang, `Eklendi: ${chat.title}`, `Added: ${chat.title}`));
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
      notify(t(lang, "Açık kanalı arşivleme işi başladı. İlerlemeyi İşler sayfasından izleyebilirsin.", "Public channel archive started. Progress is on the Jobs page."));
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
      notify(t(lang, `@${publicModal.username || publicModal.title} güncelleme işi başladı.`, `Update started for @${publicModal.username || publicModal.title}.`));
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
      notify(t(lang, "Önce Hesaplar sayfasından bir Telegram hesabı bağla.", "Connect a Telegram account on the Accounts page first."), "err");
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
      notify(t(lang, `${scrapeModal.title} için mesajları arşivleme işi başladı.`, `Message archive started for ${scrapeModal.title}.`));
      setScrapeModal(null);
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  const submitScrapeMembers = async () => {
    if (!memModal) return;
    if (memOpts.aggressive && !memOpts.confirm_danger) {
      notify(t(lang, "Agresif tarama için risk onayını işaretlemen gerekiyor.", "Tick the risk box to run an aggressive scan."), "err");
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
      notify(t(lang, `${memModal.title} için üye ve yönetici listesini çekme işi başladı.`, `Fetching members and admins of ${memModal.title}.`));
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
      notify(t(lang, `${c.title} için eksik medyayı indirme işi başladı.`, `Downloading missing media for ${c.title}.`));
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

  const toggleMediaType = (mt: string) => {
    setMsgOpts((prev) => ({
      ...prev,
      media_types: prev.media_types.includes(mt)
        ? prev.media_types.filter((x) => x !== mt)
        : [...prev.media_types, mt],
    }));
  };

  const accountLabel = (a: AccountItem) =>
    `${a.name}${a.username ? ` (@${a.username})` : ""} · ${a.status}`;

  const inputCls =
    "bg-slate-950 border border-slate-700 rounded-xl text-white focus:outline-none focus:border-sky-500";
  const rowBtn =
    "text-sm text-sky-400 hover:underline underline-offset-4 inline-flex items-center gap-1 cursor-pointer";

  return (
    <div className="space-y-10">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Add with a connected account */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-lg font-semibold text-white">{t(lang, "Kanal veya grup ekle", "Add a channel or group")}</h3>
            <button
              onClick={() => browseDialogs()}
              className="inline-flex items-center gap-1.5 text-sm text-sky-400 hover:underline underline-offset-4 cursor-pointer"
            >
              <FolderSearch className="w-3.5 h-3.5" /> {t(lang, "Katıldığım sohbetlerden seç", "Pick from my chats")}
            </button>
          </div>
          <p className="text-sm text-slate-400">
            {t(lang, "Gizli kanallar ve gruplar için. Bağlı bir Telegram hesabı kullanılır.", "For private channels and groups. Uses a connected Telegram account.")}
          </p>
          <div className="flex flex-wrap gap-2">
            {accounts.length > 0 && (
              <select
                value={resolveAccountId}
                onChange={(e) => setResolveAccountId(e.target.value)}
                title={t(lang, "Hangi hesapla eklensin", "Account to add it with")}
                aria-label={t(lang, "Hesap", "Account")}
                className={`${inputCls} px-2.5 py-2 text-sm max-w-full sm:max-w-48`}
              >
                <option value="">{t(lang, "Varsayılan hesap", "Default account")}</option>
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
              placeholder={t(lang, "@kullanici, t.me/+davet veya -100123456789", "@username, t.me/+invite or -100123456789")}
              aria-label={t(lang, "Kanal veya grup", "Channel or group")}
              className={`${inputCls} flex-1 min-w-44 px-3.5 py-2 text-sm`}
            />
            <button
              onClick={() => targetInput.trim() && resolveTarget(targetInput.trim())}
              className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-4 py-2 rounded-xl cursor-pointer"
            >
              {t(lang, "Ekle", "Add")}
            </button>
          </div>
        </section>

        {/* Public channel, no account */}
        <form onSubmit={runPublic} className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-3">
          <h3 className="text-lg font-semibold text-white">{t(lang, "Açık kanalı arşivle", "Archive a public channel")}</h3>
          <p className="text-sm text-slate-400">{t(lang, "Hesap gerekmez. Yalnız t.me/s ile görünen açık kanallarda çalışır.", "No account needed. Works only for public channels visible at t.me/s.")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={publicInput}
              onChange={(e) => setPublicInput(e.target.value)}
              placeholder={t(lang, "@telegram veya t.me/kanaladi", "@telegram or t.me/channelname")}
              aria-label={t(lang, "Açık kanal", "Public channel")}
              className={`${inputCls} flex-1 min-w-44 px-3.5 py-2 text-sm`}
            />
            <input
              type="number"
              value={publicLimit}
              onChange={(e) => setPublicLimit(Number(e.target.value))}
              className={`${inputCls} w-24 px-3 py-2 text-sm`}
              title={t(lang, "En fazla kaç mesaj", "Maximum messages")}
              aria-label={t(lang, "Mesaj sayısı", "Message count")}
            />
            <label className="flex items-center gap-1.5 text-sm text-slate-300 px-1">
              <input
                type="checkbox"
                checked={publicMedia}
                onChange={(e) => setPublicMedia(e.target.checked)}
                className="accent-sky-500"
              />
              {t(lang, "Medya", "Media")}
            </label>
            <button className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-4 py-2 rounded-xl cursor-pointer">
              {t(lang, "Arşivle", "Archive")}
            </button>
          </div>
        </form>
      </div>

      {/* Dialog browser */}
      {showDialogs && (
        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-lg font-semibold text-white">
              {t(lang, "Katıldığın kanallar ve gruplar", "Channels and groups you joined")} <span className="text-slate-500 font-normal">({dialogs.length})</span>
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              {accounts.length > 0 && (
                <select
                  value={dialogAccountId}
                  onChange={(e) => browseDialogs(e.target.value)}
                  aria-label={t(lang, "Hesap", "Account")}
                  className={`${inputCls} rounded-lg px-2.5 py-1.5 text-sm max-w-full`}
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
                placeholder={t(lang, "Sohbet ara", "Search chats")}
                aria-label={t(lang, "Sohbet ara", "Search chats")}
                className={`${inputCls} rounded-lg px-3 py-1.5 text-sm`}
              />
              <button onClick={() => setShowDialogs(false)} className="text-sm text-slate-400 hover:text-white cursor-pointer">
                {t(lang, "Kapat", "Close")}
              </button>
            </div>
          </div>
          {loadingDialogs ? (
            <p className="text-sm text-slate-400">{t(lang, "Sohbetler Telegram’dan yükleniyor.", "Loading chats from Telegram.")}</p>
          ) : (
            <ul className="max-h-72 overflow-y-auto divide-y divide-slate-800 border-t border-slate-800">
              {dialogs
                .filter(
                  (d) =>
                    !dialogSearch.trim() ||
                    d.title.toLowerCase().includes(dialogSearch.toLowerCase()) ||
                    d.username.toLowerCase().includes(dialogSearch.toLowerCase())
                )
                .map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-white truncate">{d.title}</div>
                      <div className="text-xs text-slate-500">
                        {d.chat_type} {d.username ? `· @${d.username}` : ""}{" "}
                        {d.participants_count ? `· ${d.participants_count} ${t(lang, "üye", "members")}` : ""}
                      </div>
                    </div>
                    <button onClick={() => resolveTarget(String(d.id), dialogAccountId)} className={`${rowBtn} shrink-0`}>
                      {t(lang, "Ekle", "Add")}
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </section>
      )}

      {/* Archived channels and groups */}
      <section>
        <h3 className="text-lg font-semibold text-white mb-3">
          {t(lang, "Eklenen kanallar ve gruplar", "Saved channels and groups")} <span className="text-slate-500 font-normal">({chats.length})</span>
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[920px] text-left text-sm">
            <thead className="text-xs text-slate-500 border-y border-slate-800">
              <tr>
                <th className="px-3 py-2.5 font-medium">{t(lang, "Kanal veya grup", "Channel or group")}</th>
                <th className="px-3 py-2.5 font-medium">{t(lang, "Tür", "Type")}</th>
                <th className="px-3 py-2.5 font-medium">{t(lang, "Arşivde", "Archived")}</th>
                <th className="px-3 py-2.5 font-medium">{t(lang, "Canlı izleme", "Live monitor")}</th>
                <th className="px-3 py-2.5 font-medium">{t(lang, "Son arşivleme", "Last run")}</th>
                <th className="px-3 py-2.5 font-medium text-right">{t(lang, "İşlemler", "Actions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {chats.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-10 text-slate-500">
                    {t(lang, "Henüz kanal veya grup yok. Yukarıdan bir tane ekle ya da açık bir kanalı arşivle.", "Nothing here yet. Add a channel above or archive a public one.")}
                  </td>
                </tr>
              ) : (
                chats.map((c) => {
                  const isPublicWeb = c.chat_type === "public_web";
                  return (
                    <tr key={c.id} className="hover:bg-slate-900">
                      <td className="px-3 py-3">
                        <button
                          onClick={() => onNavigate("messages", { chatId: c.id })}
                          className="text-left group cursor-pointer"
                        >
                          <div className="font-semibold text-white group-hover:underline underline-offset-4 flex items-center gap-2">
                            {c.title}
                            {c.is_forum ? <span className="text-xs font-normal text-violet-400">Forum</span> : null}
                          </div>
                          <div className="text-xs text-slate-500">
                            {c.username ? `@${c.username}` : `ID: ${c.id}`}
                            {c.participants_count ? ` · ${c.participants_count.toLocaleString("tr-TR")} ${t(lang, "abone veya üye", "subscribers or members")}` : ""}
                          </div>
                        </button>
                      </td>
                      <td className="px-3 py-3 text-xs text-slate-400">{c.chat_type}</td>
                      <td className="px-3 py-3 text-sm text-slate-300">
                        <div>{c.message_count.toLocaleString("tr-TR")} {t(lang, "mesaj", "messages")}</div>
                        <div className="text-xs text-slate-500">
                          {c.scraped_members_count} {t(lang, "üye", "members")} · {c.media_count} {t(lang, "medya", "media")}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <button
                          disabled={isPublicWeb}
                          title={isPublicWeb ? t(lang, "Canlı izleme için bağlı hesap gerekir", "Live monitoring needs a connected account") : c.monitor_live ? t(lang, "Canlı izlemeyi kapat", "Turn off live monitoring") : t(lang, "Canlı izlemeyi aç", "Turn on live monitoring")}
                          onClick={() => toggleLive(c)}
                          className={`inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full ${
                            isPublicWeb
                              ? "text-slate-500 cursor-not-allowed"
                              : c.monitor_live
                              ? "bg-emerald-500/20 text-emerald-300 cursor-pointer"
                              : "bg-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
                          }`}
                        >
                          <Radio className="w-3 h-3" /> {isPublicWeb ? t(lang, "Hesap gerekir", "Needs account") : c.monitor_live ? t(lang, "Açık", "On") : t(lang, "Kapalı", "Off")}
                        </button>
                      </td>
                      <td className="px-3 py-3 text-xs text-slate-400">{formatDate(c.last_scraped_at)}</td>
                      <td className="px-3 py-3">
                        <div className="flex items-center justify-end gap-x-4 whitespace-nowrap">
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
                              className={rowBtn}
                            >
                              {t(lang, "Güncelle", "Update")}
                            </button>
                          ) : (
                            <>
                              <button onClick={() => openScrapeModal(c)} className={rowBtn}>
                                {t(lang, "Mesajları arşivle", "Archive messages")}
                              </button>
                              <button onClick={() => openMemModal(c)} className={rowBtn}>
                                {t(lang, "Üyeleri çek", "Fetch members")}
                              </button>
                              <button
                                onClick={() => triggerDownloadMissingMedia(c)}
                                className={rowBtn}
                                title={t(lang, "Daha önce indirilmemiş medyaları indir", "Download media that was skipped before")}
                              >
                                {t(lang, "Eksik medyayı indir", "Get missing media")}
                              </button>
                            </>
                          )}
                          <button
                            onClick={async () => {
                              if (!confirm(t(lang, `'${c.title}' ve tüm verileri silinsin mi?`, `Delete '${c.title}' and all its data?`))) return;
                              await apiFetch(`/api/chats/${c.id}`, { method: "DELETE" });
                              notify(t(lang, "Silindi.", "Deleted."));
                              load();
                            }}
                            className="text-rose-400 hover:bg-rose-500/10 p-1.5 rounded-lg cursor-pointer"
                            title={t(lang, "Sil", "Delete")}
                            aria-label={t(lang, "Sil", "Delete")}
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
      </section>

      {/* Public Web Update Modal */}
      {publicModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <form onSubmit={submitPublicUpdate} className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-lg font-semibold text-white">
              {t(lang, "Açık kanalı güncelle", "Update public channel")} · @{publicModal.username || publicModal.title}
            </h3>
            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-xs text-slate-400 mb-1">{t(lang, "En fazla mesaj", "Maximum messages")}</label>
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
                <label className="block text-xs text-slate-400 mb-1">{t(lang, "Proxy adresi (isteğe bağlı)", "Proxy address (optional)")}</label>
                <input
                  value={publicModalOpts.proxy_url}
                  onChange={(e) => setPublicModalOpts({ ...publicModalOpts, proxy_url: e.target.value })}
                  placeholder={t(lang, "http://kullanici:parola@sunucu:8080 veya socks5://...", "http://user:pass@host:8080 or socks5://...")}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white text-xs"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={publicModalOpts.download_media}
                  onChange={(e) => setPublicModalOpts({ ...publicModalOpts, download_media: e.target.checked })}
                  className="accent-sky-500"
                />
                {t(lang, "Medya dosyalarını indir", "Download media files")}
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={publicModalOpts.resume_backfill}
                  onChange={(e) => setPublicModalOpts({ ...publicModalOpts, resume_backfill: e.target.checked })}
                  className="accent-sky-500"
                />
                {t(lang, "Kaldığı yerden eski mesajlara devam et", "Continue backfill of older messages")}
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPublicModal(null)}
                className="px-4 py-2 text-sm text-slate-400 hover:text-white cursor-pointer"
              >
                {t(lang, "Vazgeç", "Cancel")}
              </button>
              <button className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold px-5 py-2 rounded-xl text-sm cursor-pointer">
                {t(lang, "Güncelle", "Update")}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Scrape Messages Modal */}
      {scrapeModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-white">{t(lang, "Mesajları arşivle", "Archive messages")} · {scrapeModal.title}</h3>
            {accounts.length > 0 && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">{t(lang, "Telegram hesabı", "Telegram account")}</label>
                <select
                  value={msgOpts.account_id}
                  onChange={(e) => setMsgOpts({ ...msgOpts, account_id: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
                >
                  <option value="">{t(lang, "Otomatik (sağlıklı veya varsayılan hesap)", "Automatic (healthy or default account)")}</option>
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
                <label className="block text-xs text-slate-400 mb-1">{t(lang, "En fazla mesaj", "Maximum messages")}</label>
                <input
                  type="number"
                  value={msgOpts.limit}
                  onChange={(e) => setMsgOpts({ ...msgOpts, limit: Number(e.target.value) })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">{t(lang, "En büyük medya (MB)", "Largest media file (MB)")}</label>
                <input
                  type="number"
                  value={msgOpts.max_media_mb}
                  onChange={(e) => setMsgOpts({ ...msgOpts, max_media_mb: Number(e.target.value) })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">{t(lang, "Başlangıç tarihi", "From date")}</label>
                <input
                  type="date"
                  value={msgOpts.date_from}
                  onChange={(e) => setMsgOpts({ ...msgOpts, date_from: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">{t(lang, "Bitiş tarihi", "To date")}</label>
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
                <label className="block text-xs text-slate-400 mb-1">{t(lang, "Forum başlığı (isteğe bağlı)", "Forum topic (optional)")}</label>
                <select
                  value={msgOpts.topic_id}
                  onChange={(e) => setMsgOpts({ ...msgOpts, topic_id: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
                >
                  <option value="">{t(lang, "Tüm başlıklar", "All topics")}</option>
                  {topics.map((tp) => (
                    <option key={tp.topic_id} value={tp.topic_id}>
                      #{tp.topic_id} · {tp.title}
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
                {t(lang, "Yalnız yeni mesajlar", "New messages only")}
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
                {t(lang, "Kaldığı yerden eski mesajlara devam et", "Continue backfill of older messages")}
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={msgOpts.include_comments}
                  onChange={(e) => setMsgOpts({ ...msgOpts, include_comments: e.target.checked })}
                  className="accent-sky-500"
                />
                {t(lang, "Kanal yorumlarını da al", "Include channel comments")}
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={msgOpts.download_media}
                  onChange={(e) => setMsgOpts({ ...msgOpts, download_media: e.target.checked })}
                  className="accent-sky-500"
                />
                {t(lang, "Medya dosyalarını indir", "Download media files")}
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={msgOpts.harvest_senders}
                  onChange={(e) => setMsgOpts({ ...msgOpts, harvest_senders: e.target.checked })}
                  className="accent-sky-500"
                />
                {t(lang, "Gönderen profillerini de kaydet", "Save sender profiles")}
              </label>
            </div>

            {msgOpts.download_media && (
              <div>
                <div className="text-xs text-slate-400 mb-1.5">{t(lang, "Hangi medya türleri (hiçbiri seçilmezse hepsi)", "Media types (none selected means all)")}</div>
                <div className="flex flex-wrap gap-1.5">
                  {MEDIA_TYPE_OPTIONS.map((mt) => (
                    <button
                      key={mt}
                      type="button"
                      onClick={() => toggleMediaType(mt)}
                      className={`text-xs px-2.5 py-1 rounded-lg border cursor-pointer ${
                        msgOpts.media_types.includes(mt)
                          ? "bg-sky-500/20 border-sky-500 text-sky-300"
                          : "bg-slate-950 border-slate-700 text-slate-400"
                      }`}
                    >
                      {mt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setScrapeModal(null)} className="px-4 py-2 text-sm text-slate-400 cursor-pointer">
                {t(lang, "Vazgeç", "Cancel")}
              </button>
              <button onClick={submitScrapeMessages} className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold px-5 py-2 rounded-xl text-sm cursor-pointer">
                {t(lang, "Arşivlemeyi başlat", "Start archive")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Scrape Members Modal */}
      {memModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-lg font-semibold text-white">{t(lang, "Üyeleri çek", "Fetch members")} · {memModal.title}</h3>
            {accounts.length > 0 && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">{t(lang, "Telegram hesabı", "Telegram account")}</label>
                <select
                  value={memOpts.account_id}
                  onChange={(e) => setMemOpts({ ...memOpts, account_id: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
                >
                  <option value="">{t(lang, "Otomatik (sağlıklı veya varsayılan hesap)", "Automatic (healthy or default account)")}</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {accountLabel(a)}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="block text-xs text-slate-400 mb-1">{t(lang, "En fazla üye", "Maximum members")}</label>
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
                {t(lang, "Agresif tarama: a-z ve 0-9 ile ara (10.000+ üyeli büyük gruplar için)", "Aggressive scan: search a-z and 0-9 (for groups over 10,000 members)")}
              </label>

              {memOpts.aggressive && (
                <div className="rounded-xl border border-rose-500/50 bg-rose-950/60 p-3 space-y-2 text-rose-200">
                  <div className="flex items-center gap-2 font-semibold text-rose-300">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
                    {t(lang, "Telegram hesabı engelleyebilir", "Telegram may ban the account")}
                  </div>
                  <p className="text-[11px] leading-relaxed text-rose-200/90">
                    {t(lang, "Bu tarama Telegram’ın spam korumasını tetikleyebilir. Hesabın geçici olarak bekletilebilir", "This scan can trip Telegram’s spam protection. The account may be rate-limited")} (<code className="text-rose-100">FloodWait</code>,{" "}
                    <code className="text-rose-100">PeerFlood</code>){" "}
                    {t(lang, "ya da kalıcı olarak dondurulabilir. Asıl hesabınla kullanma.", "or frozen for good. Do not use your main account.")}
                  </p>
                  <label className="flex items-center gap-2 pt-1 font-medium text-rose-100 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={memOpts.confirm_danger}
                      onChange={(e) => setMemOpts({ ...memOpts, confirm_danger: e.target.checked })}
                      className="accent-rose-500"
                    />
                    {t(lang, "Hesabın engellenebileceğini anlıyorum", "I understand the account can be banned")}
                  </label>
                </div>
              )}

              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={memOpts.fetch_bio}
                  onChange={(e) => setMemOpts({ ...memOpts, fetch_bio: e.target.checked })}
                  className="accent-sky-500"
                />
                {t(lang, "Kişilerin biyografilerini de al (yavaş ama güvenli)", "Fetch bios too (slow but safe)")}
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={memOpts.download_avatars}
                  onChange={(e) => setMemOpts({ ...memOpts, download_avatars: e.target.checked })}
                  className="accent-sky-500"
                />
                {t(lang, "Profil fotoğraflarını indir", "Download profile photos")}
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setMemModal(null)} className="px-4 py-2 text-sm text-slate-400 cursor-pointer">
                {t(lang, "Vazgeç", "Cancel")}
              </button>
              <button
                disabled={memOpts.aggressive && !memOpts.confirm_danger}
                onClick={submitScrapeMembers}
                className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold px-5 py-2 rounded-xl text-sm cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {t(lang, "Üyeleri çek", "Fetch members")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
