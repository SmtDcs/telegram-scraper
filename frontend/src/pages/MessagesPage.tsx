import React, { useEffect, useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Forward,
  History,
  MapPin,
  MessageCircle,
  Pin,
  Search,
  Trash2,
  UserRound,
} from "lucide-react";
import { apiFetch, authUrl, ChatItem, formatBytes, formatDate, MessageItem } from "../api";
import { Lang, t } from "../i18n";

interface Props {
  initialFilters?: { chatId?: number; senderId?: number; entity?: string };
  notify: (msg: string, tone?: "ok" | "err") => void;
  lang?: Lang;
}

const COMMON_AI_CATEGORIES = [
  "haber",
  "sinyal",
  "kripto",
  "borsa",
  "duyuru",
  "teknik",
  "sohbet",
  "reklam",
];

/** Plain search words from an FTS query (operators, quotes and prefixes stripped). */
function hitTermsFrom(query: string): string[] {
  return query
    .replace(/["()*^]/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^[-+]/, "").trim())
    .filter((w) => w.length >= 2 && !/^(AND|OR|NOT|NEAR)$/.test(w));
}

/** Wrap occurrences of the searched words in <mark> so hits read like highlighter passes. */
function Highlighted({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return <>{text}</>;
  const escaped = terms.map((tm) => tm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(${escaped.join("|")})`, "giu");
  const parts = text.split(re);
  return (
    <>
      {parts.map((part, i) => (i % 2 === 1 ? <mark key={i}>{part}</mark> : <React.Fragment key={i}>{part}</React.Fragment>))}
    </>
  );
}

function renderInlineMedia(m: MessageItem, lang: Lang) {
  if (!m.media_id || !m.media_local_path) return null;
  const url = authUrl(`/api/media/${m.media_id}/file`);
  const mt = m.media_type;

  if (mt === "photo" || mt === "sticker") {
    return (
      <img
        src={url}
        alt={m.media_file_name || mt}
        className={`${mt === "sticker" ? "max-h-40" : "max-h-72"} rounded-xl border border-slate-800 object-contain`}
        loading="lazy"
      />
    );
  }
  if (mt === "video" || mt === "animation") {
    return (
      <video
        src={url}
        controls
        playsInline
        loop={mt === "animation"}
        className="max-h-80 max-w-full rounded-xl border border-slate-800 bg-black"
      />
    );
  }
  if (mt === "video_note") {
    return (
      <video
        src={url}
        controls
        playsInline
        className="w-56 h-56 rounded-full border border-slate-700 object-cover bg-black"
      />
    );
  }
  if (mt === "voice" || mt === "audio") {
    return (
      <div className="max-w-md space-y-1">
        {m.media_file_name && <div className="text-xs text-slate-500 truncate">{m.media_file_name}</div>}
        <audio src={url} controls className="w-full h-9" />
      </div>
    );
  }
  return (
    <a
      href={url}
      download={m.media_file_name || `media_${m.media_id}`}
      className="inline-flex items-center gap-2 text-sm border border-slate-700 bg-slate-900 hover:bg-slate-800 text-sky-400 px-3 py-2 rounded-xl transition"
    >
      <FileText className="w-4 h-4 shrink-0" />
      <span className="truncate max-w-xs">{m.media_file_name || t(lang, "Dosyayı indir", "Download file")}</span>
      {m.media_file_size ? <span className="text-slate-500">({formatBytes(m.media_file_size)})</span> : null}
      <Download className="w-3.5 h-3.5 shrink-0" />
    </a>
  );
}

export default function MessagesPage({ initialFilters, notify, lang = "tr" }: Props) {
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [topics, setTopics] = useState<{ topic_id: number; title: string }[]>([]);
  const [items, setItems] = useState<MessageItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  const [q, setQ] = useState("");
  const [hitTerms, setHitTerms] = useState<string[]>([]);
  const [smartSearch, setSmartSearch] = useState(false);
  const [searchMode, setSearchMode] = useState<string>("fts");
  const [chatId, setChatId] = useState<string>(initialFilters?.chatId ? String(initialFilters.chatId) : "");
  const [senderId, setSenderId] = useState<string>(initialFilters?.senderId ? String(initialFilters.senderId) : "");
  const [entity, setEntity] = useState(initialFilters?.entity || "");
  const [mediaType, setMediaType] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [aiCategory, setAiCategory] = useState("");
  const [minViews, setMinViews] = useState("");
  const [topicId, setTopicId] = useState("");
  const [sortBy, setSortBy] = useState("date_desc");
  const [onlyDeleted, setOnlyDeleted] = useState(false);
  const [onlyEdited, setOnlyEdited] = useState(false);
  const [page, setPage] = useState(0);
  const limit = 30;

  const [editModal, setEditModal] = useState<{ msg: MessageItem; edits: any[] } | null>(null);
  const [threadModal, setThreadModal] = useState<{ anchor: MessageItem; messages: MessageItem[]; loading: boolean } | null>(
    null
  );

  useEffect(() => {
    apiFetch<ChatItem[]>("/api/chats").then(setChats).catch(() => {});
  }, []);

  const selectedChat = useMemo(
    () => (chatId ? chats.find((c) => String(c.id) === String(chatId)) || null : null),
    [chats, chatId]
  );

  // Load forum topics whenever a forum chat is selected
  useEffect(() => {
    setTopics([]);
    if (!selectedChat?.is_forum) {
      setTopicId("");
      return;
    }
    apiFetch<{ topic_id: number; title: string }[]>(`/api/chats/${selectedChat.id}/topics`)
      .then(setTopics)
      .catch(() => setTopics([]));
  }, [selectedChat?.id, selectedChat?.is_forum]);

  useEffect(() => {
    if (initialFilters?.chatId !== undefined) setChatId(String(initialFilters.chatId));
    if (initialFilters?.senderId !== undefined) setSenderId(String(initialFilters.senderId));
    if (initialFilters?.entity !== undefined) setEntity(initialFilters.entity);
    setPage(0);
  }, [initialFilters]);

  const load = async (pageOverride?: number) => {
    const activePage = pageOverride !== undefined ? pageOverride : page;
    setLoading(true);
    setHitTerms(hitTermsFrom(q.trim()));
    try {
      if (smartSearch && q.trim()) {
        const res = await apiFetch<{ mode: string; count: number; items: MessageItem[] }>(
          "/api/ai/semantic-search",
          {
            method: "POST",
            body: JSON.stringify({
              query: q.trim(),
              chat_id: chatId ? Number(chatId) : null,
              limit,
            }),
          }
        );
        setItems(res.items || []);
        setTotal(res.count || 0);
        setSearchMode(res.mode || "hybrid");
        return;
      }

      setSearchMode("fts");
      const p = new URLSearchParams();
      if (q.trim()) p.set("q", q.trim());
      if (chatId) p.set("chat_id", chatId);
      if (senderId) p.set("sender_id", senderId);
      if (entity.trim()) p.set("entity_value", entity.trim());
      if (mediaType) p.set("media_type", mediaType);
      if (dateFrom) p.set("date_from", dateFrom);
      if (dateTo) p.set("date_to", dateTo);
      if (aiCategory.trim()) p.set("ai_category", aiCategory.trim());
      if (minViews.trim() && Number(minViews) > 0) p.set("min_views", String(Number(minViews)));
      if (topicId) p.set("topic_id", topicId);
      if (onlyDeleted) p.set("only_deleted", "true");
      if (onlyEdited) p.set("only_edited", "true");
      p.set("sort_by", sortBy);
      p.set("limit", String(limit));
      p.set("offset", String(activePage * limit));

      const res = await apiFetch<{ items: MessageItem[]; total: number }>(`/api/messages?${p.toString()}`);
      setItems(res.items);
      setTotal(res.total);
    } catch (e: any) {
      notify(e.message, "err");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [
    chatId,
    senderId,
    mediaType,
    sortBy,
    onlyDeleted,
    onlyEdited,
    page,
    entity,
    dateFrom,
    dateTo,
    aiCategory,
    minViews,
    topicId,
    smartSearch,
  ]);

  const openEdits = async (msg: MessageItem) => {
    try {
      const edits = await apiFetch<any[]>(`/api/messages/${msg.chat_id}/${msg.msg_id}/edits`);
      setEditModal({ msg, edits });
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  const openThread = async (msg: MessageItem) => {
    const rootId = msg.replies_count > 0 ? msg.msg_id : msg.reply_to_top_id || msg.reply_to_msg_id || msg.msg_id;
    setThreadModal({ anchor: msg, messages: [], loading: true });
    try {
      const threadMsgs = await apiFetch<MessageItem[]>(`/api/messages/${msg.chat_id}/${rootId}/thread`);
      setThreadModal({ anchor: msg, messages: threadMsgs, loading: false });
    } catch (e: any) {
      notify(e.message, "err");
      setThreadModal(null);
    }
  };

  const hasActiveFilters = Boolean(
    senderId || entity || q || chatId || mediaType || dateFrom || dateTo || aiCategory || minViews || topicId || onlyDeleted || onlyEdited
  );

  return (
    <div className="space-y-5">
      {/* Filter bar */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (page !== 0) {
              setPage(0);
            } else {
              load(0);
            }
          }}
          className="flex flex-wrap gap-2"
        >
          <div className="relative flex-1 min-w-60">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={
                smartSearch
                  ? t(lang, "Konuyu anlatarak ara, ör. kripto düşüş sinyali", "Describe what you are looking for, e.g. crypto drop signal")
                  : t(lang, 'Kelime ara, ör. bitcoin OR eth veya "tam ifade"', 'Search words, e.g. bitcoin OR eth or "exact phrase"')
              }
              className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-9 pr-3 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
            />
          </div>
          <button
            type="button"
            onClick={() => setSmartSearch((v) => !v)}
            title={t(lang, "Kelimeler birebir geçmese de anlamca yakın mesajları bulur (Gemini gerekir)", "Finds messages with a similar meaning even when the words differ (needs Gemini)")}
            aria-pressed={smartSearch}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium border cursor-pointer transition ${
              smartSearch
                ? "bg-sky-500/15 border-sky-500/50 text-sky-300"
                : "bg-slate-950 border-slate-700 text-slate-400 hover:text-white"
            }`}
          >
            {t(lang, "Anlama göre ara", "Search by meaning")}
            {smartSearch && q.trim() && (
              <span className="text-xs text-slate-400">{searchMode}</span>
            )}
          </button>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-4 py-2 rounded-xl cursor-pointer"
          >
            <Search className="w-4 h-4" />
            {t(lang, "Ara", "Search")}
          </button>
          <select
            value={chatId}
            onChange={(e) => {
              setChatId(e.target.value);
              setTopicId("");
              setPage(0);
            }}
            aria-label={t(lang, "Kanal veya grup", "Channel or group")}
            className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white max-w-56"
          >
            <option value="">{t(lang, "Tüm kanallar ve gruplar", "All channels and groups")}</option>
            {chats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          {selectedChat?.is_forum && topics.length > 0 ? (
            <select
              value={topicId}
              onChange={(e) => {
                setTopicId(e.target.value);
                setPage(0);
              }}
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white max-w-52"
              title={t(lang, "Forum konusu", "Forum topic")}
              aria-label={t(lang, "Forum konusu", "Forum topic")}
            >
              <option value="">{t(lang, "Tüm konular", "All topics")}</option>
              {topics.map((t) => (
                <option key={t.topic_id} value={t.topic_id}>
                  #{t.topic_id} · {t.title}
                </option>
              ))}
            </select>
          ) : null}
          <select
            value={mediaType}
            onChange={(e) => {
              setMediaType(e.target.value);
              setPage(0);
            }}
            aria-label={t(lang, "Medya türü", "Media type")}
            className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
          >
            <option value="">{t(lang, "Tüm türler", "All types")}</option>
            <option value="photo">{t(lang, "Fotoğraf", "Photo")}</option>
            <option value="video">Video</option>
            <option value="video_note">{t(lang, "Video mesajı", "Video message")}</option>
            <option value="animation">GIF</option>
            <option value="sticker">{t(lang, "Çıkartma", "Sticker")}</option>
            <option value="document">{t(lang, "Belge", "Document")}</option>
            <option value="voice">{t(lang, "Ses kaydı", "Voice message")}</option>
            <option value="audio">{t(lang, "Müzik", "Audio")}</option>
            <option value="poll">{t(lang, "Anket", "Poll")}</option>
          </select>
          <select
            value={sortBy}
            onChange={(e) => {
              setSortBy(e.target.value);
              setPage(0);
            }}
            aria-label={t(lang, "Sıralama", "Sort order")}
            className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
          >
            <option value="date_desc">{t(lang, "En yeni", "Newest")}</option>
            <option value="date_asc">{t(lang, "En eski", "Oldest")}</option>
            <option value="views_desc">{t(lang, "En çok görüntülenen", "Most viewed")}</option>
            <option value="forwards_desc">{t(lang, "En çok iletilen", "Most forwarded")}</option>
            <option value="replies_desc">{t(lang, "En çok yanıtlanan", "Most replied")}</option>
          </select>
        </form>

        <div className="flex flex-wrap items-center gap-2.5 text-sm text-slate-400">
          <input
            value={entity}
            onChange={(e) => {
              setEntity(e.target.value);
              setPage(0);
            }}
            placeholder={t(lang, "#etiket, $BTC, @hesap veya alan adı", "#hashtag, $BTC, @account or domain")}
            className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-sm text-white w-56 max-w-full"
          />
          <input
            list="ai-categories-list"
            value={aiCategory}
            onChange={(e) => {
              setAiCategory(e.target.value);
              setPage(0);
            }}
            placeholder={t(lang, "Yapay zekâ kategorisi, ör. haber", "AI category, e.g. news")}
            className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-sm text-white w-52 max-w-full"
          />
          <datalist id="ai-categories-list">
            {COMMON_AI_CATEGORIES.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          <input
            type="number"
            min={0}
            value={minViews}
            onChange={(e) => {
              setMinViews(e.target.value);
              setPage(0);
            }}
            placeholder={t(lang, "En az görüntülenme", "Min views")}
            aria-label={t(lang, "En az görüntülenme", "Min views")}
            className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-sm text-white w-40"
          />
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setPage(0);
            }}
            className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-sm text-white"
          />
          <span>—</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(0);
            }}
            className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-sm text-white"
          />
          <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={onlyEdited}
              onChange={(e) => {
                setOnlyEdited(e.target.checked);
                setPage(0);
              }}
              className="accent-amber-500"
            />
            {t(lang, "Düzenlenenler", "Edited")}
          </label>
          <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={onlyDeleted}
              onChange={(e) => {
                setOnlyDeleted(e.target.checked);
                setPage(0);
              }}
              className="accent-rose-500"
            />
            {t(lang, "Silinenler", "Deleted")}
          </label>
          {hasActiveFilters && (
            <button
              onClick={() => {
                setQ("");
                setChatId("");
                setSenderId("");
                setEntity("");
                setMediaType("");
                setDateFrom("");
                setDateTo("");
                setAiCategory("");
                setMinViews("");
                setTopicId("");
                setOnlyDeleted(false);
                setOnlyEdited(false);
                setPage(0);
              }}
              className="text-sky-400 hover:underline underline-offset-4 cursor-pointer"
            >
              {t(lang, "Filtreleri temizle", "Clear filters")}
            </button>
          )}
          <span className="ml-auto text-slate-400">
            <strong className="text-white font-semibold">{total.toLocaleString("tr-TR")}</strong> {t(lang, "mesaj", "messages")}
          </span>
        </div>
      </div>

      {/* Messages feed */}
      <div className="divide-y divide-slate-800 border-t border-slate-800">
        {loading ? (
          <div className="text-center py-12 text-slate-400 text-sm">{t(lang, "Mesajlar yükleniyor", "Loading messages")}</div>
        ) : items.length === 0 ? (
          <div className="py-12 text-center text-slate-500 text-sm">
            {hasActiveFilters
              ? t(lang, "Bu filtrelerle mesaj bulunamadı. Filtreleri gevşet ya da temizle.", "No messages match these filters. Loosen or clear them.")
              : t(lang, "Henüz arşivlenmiş mesaj yok. Genel bakıştan bir Telegram linki yapıştır.", "No archived messages yet. Paste a Telegram link on the overview page.")}
          </div>
        ) : (
          items.map((m) => {
            let reactions: { emoji: string; count: number }[] = [];
            let poll: any = null;
            let geo: any = null;
            let contact: any = null;
            let aiTags: string[] = [];
            try {
              reactions = JSON.parse(m.reactions_json || "[]");
            } catch {}
            try {
              if (m.poll_json) poll = JSON.parse(m.poll_json);
            } catch {}
            try {
              if (m.geo_json) geo = JSON.parse(m.geo_json);
            } catch {}
            try {
              if (m.contact_json) contact = JSON.parse(m.contact_json);
            } catch {}
            try {
              aiTags = JSON.parse(m.ai_tags_json || "[]");
            } catch {}

            const canOpenThread = (m.replies_count || 0) > 0 || Boolean(m.reply_to_msg_id);

            return (
              <article
                key={`${m.chat_id}-${m.msg_id}`}
                className={`py-4 space-y-2.5 ${
                  m.is_deleted ? "border-l-2 border-l-rose-500 pl-4 bg-rose-500/5" : ""
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-sky-400">{m.chat_title || m.chat_id}</span>
                  <span className="text-slate-600">·</span>
                  <span className="text-white font-medium">
                    {m.sender_name || (m.sender_username ? `@${m.sender_username}` : t(lang, "Kanal", "Channel"))}
                  </span>
                  {m.post_author && (
                    <span className="text-slate-400">
                      {t(lang, "Yazar", "Author")}: {m.post_author}
                    </span>
                  )}
                  <span className="text-slate-500">#{m.msg_id}</span>
                  <span className="text-slate-500">{formatDate(m.date)}</span>
                  {m.is_pinned ? (
                    <span className="text-amber-400 font-medium inline-flex items-center gap-1">
                      <Pin className="w-3 h-3" /> {t(lang, "Sabitli", "Pinned")}
                    </span>
                  ) : null}
                  {m.fwd_from_name && (
                    <span className="text-slate-400">
                      {t(lang, "İletildi", "Forwarded from")}: {m.fwd_from_name}
                    </span>
                  )}
                  {m.media_type && (
                    <span className="text-slate-400">{m.media_type}</span>
                  )}
                  {m.is_deleted ? (
                    <span className="text-rose-400 font-medium inline-flex items-center gap-1">
                      <Trash2 className="w-3 h-3" /> {t(lang, "Silindi", "Deleted")}
                    </span>
                  ) : null}
                  {(m.edits_count || 0) > 0 && (
                    <button
                      onClick={() => openEdits(m)}
                      className="text-amber-400 font-medium hover:underline underline-offset-4 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <History className="w-3 h-3" /> {t(lang, `${m.edits_count} düzenleme`, `${m.edits_count} edits`)}
                    </button>
                  )}
                  <div className="ml-auto flex items-center gap-3 text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <Eye className="w-3.5 h-3.5" /> {m.views.toLocaleString("tr-TR")}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Forward className="w-3.5 h-3.5" /> {m.forwards.toLocaleString("tr-TR")}
                    </span>
                    {canOpenThread ? (
                      <button
                        onClick={() => openThread(m)}
                        className="inline-flex items-center gap-1 text-sky-400 hover:underline underline-offset-4 cursor-pointer"
                        title={t(lang, "Yorum ve yanıt zincirini göster", "Show the comment and reply thread")}
                      >
                        <MessageCircle className="w-3.5 h-3.5" />{" "}
                        {m.replies_count > 0
                          ? t(lang, `${m.replies_count} yanıtı göster`, `Show ${m.replies_count} replies`)
                          : t(lang, "Yanıtları göster", "Show replies")}
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1">
                        <MessageCircle className="w-3.5 h-3.5" /> {m.replies_count}
                      </span>
                    )}
                    {m.permalink && (
                      <a
                        href={m.permalink}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={t(lang, "Telegram'da aç", "Open in Telegram")}
                        title={t(lang, "Telegram'da aç", "Open in Telegram")}
                        className="text-sky-400 hover:text-sky-300 inline-flex items-center gap-0.5"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                </div>

                {m.text && (
                  <div className="archive-text whitespace-pre-wrap break-words max-w-[72ch]">
                    <Highlighted text={m.text} terms={hitTerms} />
                  </div>
                )}

                {/* Inline Media Previews (Photo, Video, Video Note, Animation, Voice/Audio, Document) */}
                {renderInlineMedia(m, lang)}

                {/* Geo / Venue Card */}
                {geo && (geo.lat != null || geo.long != null) && (
                  <a
                    href={`https://www.openstreetmap.org/?mlat=${encodeURIComponent(geo.lat)}&mlon=${encodeURIComponent(
                      geo.long
                    )}#map=15/${encodeURIComponent(geo.lat)}/${encodeURIComponent(geo.long)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 text-sm border border-slate-700 bg-slate-900 hover:bg-slate-800 text-sky-400 px-3 py-2 rounded-xl transition"
                  >
                    <MapPin className="w-4 h-4 shrink-0" />
                    <div>
                      <div className="font-medium">
                        {geo.title || t(lang, "Konum", "Location")} ({Number(geo.lat).toFixed(5)}, {Number(geo.long).toFixed(5)})
                      </div>
                      {geo.address && <div className="text-xs text-slate-500">{geo.address}</div>}
                    </div>
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  </a>
                )}

                {/* Contact Card */}
                {contact && (
                  <div className="inline-flex items-center gap-2.5 text-sm border border-slate-700 bg-slate-900 text-slate-200 px-3 py-2 rounded-xl">
                    <UserRound className="w-4 h-4 text-sky-400 shrink-0" />
                    <div>
                      <div className="font-semibold text-white">
                        {[contact.first_name, contact.last_name].filter(Boolean).join(" ") || t(lang, "Paylaşılan kişi", "Shared contact")}
                      </div>
                      <div className="text-slate-500 text-xs">
                        {contact.phone || "—"}
                        {contact.user_id ? ` · ID ${contact.user_id}` : ""}
                      </div>
                    </div>
                  </div>
                )}

                {/* Poll Display */}
                {poll && (
                  <div className="rounded-xl border border-slate-800 bg-slate-900 p-3 space-y-2 max-w-md">
                    <div className="text-sm font-semibold text-white">{t(lang, "Anket", "Poll")}: {poll.question}</div>
                    {(poll.options || []).map((opt: any, idx: number) => {
                      const pct = poll.total_voters ? Math.round((opt.votes / poll.total_voters) * 100) : 0;
                      return (
                        <div key={idx} className="text-sm">
                          <div className="flex justify-between gap-3 text-slate-300">
                            <span>{opt.text}</span>
                            <span>
                              {opt.votes} ({pct}%)
                            </span>
                          </div>
                          <div className="h-1 bg-slate-800 rounded-full mt-1 overflow-hidden">
                            <div className="h-full bg-sky-500 rounded-full" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Reactions */}
                {reactions.length > 0 && (
                  <div className="flex flex-wrap gap-x-3 gap-y-1">
                    {reactions.map((r, i) => (
                      <span key={i} className="text-sm text-slate-300">
                        {r.emoji} {r.count}
                      </span>
                    ))}
                  </div>
                )}

                {/* Multimodal OCR / Transcript / Translation */}
                {(m.ocr_text || m.transcript_text || m.translated_text) && (
                  <div className="space-y-2 pt-1 text-sm">
                    {m.ocr_text && (
                      <div className="border-l-2 border-slate-700 pl-3 text-slate-300">
                        <span className="font-medium text-slate-400 mr-1.5">
                          {t(lang, "Görseldeki yazı", "Text in image")}:
                        </span>
                        <span className="archive-text !text-[14px] whitespace-pre-wrap">{m.ocr_text}</span>
                      </div>
                    )}
                    {m.transcript_text && (
                      <div className="border-l-2 border-slate-700 pl-3 text-slate-300">
                        <span className="font-medium text-slate-400 mr-1.5">
                          {t(lang, "Ses yazıya döküldü", "Transcript")}:
                        </span>
                        <span className="archive-text !text-[14px] whitespace-pre-wrap">{m.transcript_text}</span>
                      </div>
                    )}
                    {m.translated_text && (
                      <div className="border-l-2 border-slate-700 pl-3 text-slate-300">
                        <span className="font-medium text-slate-400 mr-1.5">
                          {t(lang, `Çeviri (${m.translated_lang || "TR"})`, `Translation (${m.translated_lang || "EN"})`)}:
                        </span>
                        <span className="archive-text !text-[14px] whitespace-pre-wrap">{m.translated_text}</span>
                      </div>
                    )}
                  </div>
                )}

                {/* AI Tagging Strip */}
                {(m.ai_category || m.hybrid_score != null) && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs">
                    {m.hybrid_score != null && (
                      <span className="text-sky-400 font-medium">
                        {m.match_mode || "hybrid"} · {Number(m.hybrid_score).toFixed(3)}
                      </span>
                    )}
                    {m.ai_category && (
                      <span className="text-fuchsia-400 font-medium">
                        {m.ai_category}
                      </span>
                    )}
                    {m.ai_sentiment && (
                      <span className="text-slate-400">{m.ai_sentiment}</span>
                    )}
                    {m.ai_importance && <span className="text-amber-400">{t(lang, "Önem", "Importance")}: {m.ai_importance}/5</span>}
                    {aiTags.map((t) => (
                      <span key={t} className="text-slate-400">
                        #{t}
                      </span>
                    ))}
                    {m.ai_summary && <span className="text-slate-400">{m.ai_summary}</span>}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>

      {/* Pagination */}
      {total > limit && (
        <div className="flex items-center justify-between pt-2">
          <span className="text-sm text-slate-400">
            {t(lang, "Sayfa", "Page")} {page + 1} / {Math.ceil(total / limit)}
          </span>
          <div className="flex gap-2">
            <button
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-sm text-white disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" /> {t(lang, "Önceki", "Previous")}
            </button>
            <button
              disabled={(page + 1) * limit >= total}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-sm text-white disabled:opacity-40 cursor-pointer"
            >
              {t(lang, "Sonraki", "Next")} <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Thread modal */}
      {threadModal && (
        <div
          onClick={() => setThreadModal(null)}
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl max-w-2xl w-full p-6 space-y-4 max-h-[85vh] flex flex-col"
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-semibold text-white">
                  {t(lang, "Yorumlar ve yanıtlar", "Comments and replies")} · {threadModal.anchor.chat_title || threadModal.anchor.chat_id} #
                  {threadModal.anchor.msg_id}
                </h3>
                <p className="text-xs text-slate-400">
                  {threadModal.loading ? t(lang, "Yükleniyor", "Loading") : t(lang, `${threadModal.messages.length} mesaj`, `${threadModal.messages.length} messages`)}
                </p>
              </div>
              <button
                onClick={() => setThreadModal(null)}
                className="text-sm text-slate-400 hover:text-white cursor-pointer"
              >
                {t(lang, "Kapat", "Close")}
              </button>
            </div>

            <div className="overflow-y-auto divide-y divide-slate-800 pr-1 flex-1">
              {threadModal.loading ? (
                <div className="py-10 text-center text-sm text-slate-400">{t(lang, "Yanıtlar yükleniyor", "Loading replies")}</div>
              ) : threadModal.messages.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  {t(
                    lang,
                    "Bu gönderi için kayıtlı yorum yok. Arşivlerken kanal yorumlarını da çekmeyi seçebilirsin.",
                    "No comments are saved for this post. When archiving, you can choose to include channel comments."
                  )}
                </div>
              ) : (
                threadModal.messages.map((tm) => {
                  const isAnchor =
                    tm.chat_id === threadModal.anchor.chat_id && tm.msg_id === threadModal.anchor.msg_id;
                  return (
                    <div
                      key={`${tm.chat_id}-${tm.msg_id}`}
                      className={`py-3 space-y-2 text-xs ${
                        isAnchor ? "border-l-2 border-l-sky-500 pl-3 bg-sky-500/5" : ""
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-white">
                          {tm.sender_name || (tm.sender_username ? `@${tm.sender_username}` : t(lang, "Kanal", "Channel"))}
                        </span>
                        <span className="text-slate-500">#{tm.msg_id}</span>
                        {tm.chat_title && tm.chat_id !== threadModal.anchor.chat_id && (
                          <span className="text-slate-400">
                            {tm.chat_title}
                          </span>
                        )}
                        <span className="text-slate-500 ml-auto">{formatDate(tm.date)}</span>
                      </div>
                      {tm.text && (
                        <div className="archive-text whitespace-pre-wrap break-words">
                          {tm.text}
                        </div>
                      )}
                      {renderInlineMedia(tm, lang)}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Edit History Modal */}
      {editModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl max-w-xl w-full p-6 space-y-4 max-h-[80vh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-white">{t(lang, "Düzenleme geçmişi", "Edit history")} · #{editModal.msg.msg_id}</h3>
            {editModal.edits.map((ed) => (
              <div key={ed.id} className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-sm space-y-2">
                <div className="text-xs text-slate-500">{formatDate(ed.edited_at || ed.captured_at)}</div>
                <div className="archive-text !text-[14px] text-rose-400 bg-rose-500/10 p-2 rounded">− {ed.old_text}</div>
                <div className="archive-text !text-[14px] text-emerald-400 bg-emerald-500/10 p-2 rounded">+ {ed.new_text}</div>
              </div>
            ))}
            <div className="text-right">
              <button onClick={() => setEditModal(null)} className="px-4 py-2 text-sm text-slate-400 hover:text-white cursor-pointer">
                {t(lang, "Kapat", "Close")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
