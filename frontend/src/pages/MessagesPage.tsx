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
  Sparkles,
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

function renderInlineMedia(m: MessageItem) {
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
      <div className="max-w-md rounded-xl bg-slate-950/70 border border-slate-800 p-2.5 space-y-1">
        {m.media_file_name && <div className="text-[11px] text-slate-400 truncate">{m.media_file_name}</div>}
        <audio src={url} controls className="w-full h-9" />
      </div>
    );
  }
  return (
    <a
      href={url}
      download={m.media_file_name || `media_${m.media_id}`}
      className="inline-flex items-center gap-2 text-xs bg-slate-950/80 hover:bg-slate-800 border border-slate-700 text-sky-300 px-3 py-2 rounded-xl transition"
    >
      <FileText className="w-4 h-4 text-violet-400 shrink-0" />
      <span className="truncate max-w-xs">{m.media_file_name || "Belgeyi indir"}</span>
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
    <div className="space-y-4">
      {/* Filter Bar */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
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
                  ? t(lang, "Anlamsal + Kelime ara (ör. kripto düşüş sinyali)...", "Hybrid semantic search...")
                  : t(lang, 'Tam metin FTS5 ara (ör. bitcoin OR eth, "tam ifade")...', 'Full-text FTS5 search...')
              }
              className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-9 pr-3 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
            />
          </div>
          <button
            type="button"
            onClick={() => setSmartSearch((v) => !v)}
            title={t(lang, "Gemini vektör + FTS5 hibrit arama", "Hybrid vector + FTS5 semantic search")}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border cursor-pointer transition ${
              smartSearch
                ? "bg-fuchsia-500/20 border-fuchsia-500/40 text-fuchsia-300"
                : "bg-slate-950 border-slate-700 text-slate-400 hover:text-white"
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            {t(lang, "Akıllı Arama", "Smart Search")}
            {smartSearch && q.trim() && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-900 text-fuchsia-200">{searchMode}</span>
            )}
          </button>
          <button
            type="submit"
            className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs px-3.5 py-2 rounded-xl cursor-pointer"
          >
            {t(lang, "Ara", "Search")}
          </button>
          <select
            value={chatId}
            onChange={(e) => {
              setChatId(e.target.value);
              setTopicId("");
              setPage(0);
            }}
            className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white max-w-56"
          >
            <option value="">Tüm Kanallar / Gruplar</option>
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
              className="bg-slate-950 border border-violet-500/40 rounded-xl px-3 py-2 text-sm text-white max-w-52"
              title="Forum Başlığı"
            >
              <option value="">Tüm Başlıklar</option>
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
            className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
          >
            <option value="">Tüm Medya</option>
            <option value="photo">Fotoğraf</option>
            <option value="video">Video</option>
            <option value="video_note">Video Notu</option>
            <option value="animation">GIF / Animasyon</option>
            <option value="sticker">Çıkartma</option>
            <option value="document">Belge</option>
            <option value="voice">Sesli Mesaj</option>
            <option value="audio">Ses</option>
            <option value="poll">Anket</option>
          </select>
          <select
            value={sortBy}
            onChange={(e) => {
              setSortBy(e.target.value);
              setPage(0);
            }}
            className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
          >
            <option value="date_desc">En Yeni</option>
            <option value="date_asc">En Eski</option>
            <option value="views_desc">En Çok Görüntülenen</option>
            <option value="forwards_desc">En Çok İletilen</option>
            <option value="replies_desc">En Çok Yorumlanan</option>
          </select>
          <button className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-4 py-2 rounded-xl cursor-pointer">
            Ara
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-400">
          <input
            value={entity}
            onChange={(e) => {
              setEntity(e.target.value);
              setPage(0);
            }}
            placeholder="#hashtag, $BTC, @mention veya domain"
            className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white w-52"
          />
          <input
            list="ai-categories-list"
            value={aiCategory}
            onChange={(e) => {
              setAiCategory(e.target.value);
              setPage(0);
            }}
            placeholder="AI Kategorisi (ör. haber)"
            className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white w-40"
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
            placeholder="Min görüntülenme"
            className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white w-32"
          />
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setPage(0);
            }}
            className="bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-xs text-white"
          />
          <span>—</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(0);
            }}
            className="bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-xs text-white"
          />
          <label className="flex items-center gap-1.5 text-slate-300">
            <input
              type="checkbox"
              checked={onlyEdited}
              onChange={(e) => {
                setOnlyEdited(e.target.checked);
                setPage(0);
              }}
              className="accent-amber-500"
            />
            Düzenlenenler
          </label>
          <label className="flex items-center gap-1.5 text-slate-300">
            <input
              type="checkbox"
              checked={onlyDeleted}
              onChange={(e) => {
                setOnlyDeleted(e.target.checked);
                setPage(0);
              }}
              className="accent-rose-500"
            />
            Silinenler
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
              className="text-sky-400 hover:underline cursor-pointer"
            >
              Filtreleri Temizle
            </button>
          )}
          <span className="ml-auto text-slate-400">
            Toplam <strong className="text-white">{total.toLocaleString("tr-TR")}</strong> mesaj
          </span>
        </div>
      </div>

      {/* Messages Feed */}
      <div className="space-y-3">
        {loading ? (
          <div className="text-center py-12 text-slate-400 text-sm">Mesajlar yükleniyor...</div>
        ) : items.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 p-12 text-center text-slate-500 text-sm">
            Eşleşen mesaj bulunamadı.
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
                className={`rounded-2xl border p-4 space-y-2.5 ${
                  m.is_deleted
                    ? "border-rose-500/30 bg-rose-950/10"
                    : "border-slate-800 bg-slate-900/70"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-sky-400">{m.chat_title || m.chat_id}</span>
                  <span className="text-slate-600">·</span>
                  <span className="text-white font-medium">
                    {m.sender_name || (m.sender_username ? `@${m.sender_username}` : "Kanal")}
                  </span>
                  {m.post_author && (
                    <span className="text-[11px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded-full">
                      Yazar: {m.post_author}
                    </span>
                  )}
                  <span className="text-slate-500">#{m.msg_id}</span>
                  <span className="text-slate-500">{formatDate(m.date)}</span>
                  {m.is_pinned ? (
                    <span className="bg-amber-500/15 text-amber-300 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                      <Pin className="w-3 h-3" /> Sabitli
                    </span>
                  ) : null}
                  {m.fwd_from_name && (
                    <span className="bg-slate-800 text-slate-300 px-2 py-0.5 rounded-full">
                      İletildi: {m.fwd_from_name}
                    </span>
                  )}
                  {m.media_type && (
                    <span className="bg-sky-500/15 text-sky-300 px-2 py-0.5 rounded-full">{m.media_type}</span>
                  )}
                  {m.is_deleted ? (
                    <span className="bg-rose-500/20 text-rose-300 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                      <Trash2 className="w-3 h-3" /> SİLİNDİ
                    </span>
                  ) : null}
                  {(m.edits_count || 0) > 0 && (
                    <button
                      onClick={() => openEdits(m)}
                      className="bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 px-2 py-0.5 rounded-full inline-flex items-center gap-1 cursor-pointer"
                    >
                      <History className="w-3 h-3" /> {m.edits_count} düzenleme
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
                        className="inline-flex items-center gap-1 text-sky-300 hover:text-sky-200 bg-sky-500/10 hover:bg-sky-500/20 px-2 py-0.5 rounded-full cursor-pointer"
                        title="Yorum / yanıt zincirini görüntüle"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />{" "}
                        {m.replies_count > 0 ? `${m.replies_count} · Yanıtları Gör` : "Yanıtları Gör"}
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
                        className="text-sky-400 hover:text-sky-300 inline-flex items-center gap-0.5"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                </div>

                {m.text && (
                  <div className="text-sm text-slate-200 whitespace-pre-wrap break-words leading-relaxed">
                    {m.text}
                  </div>
                )}

                {/* Inline Media Previews (Photo, Video, Video Note, Animation, Voice/Audio, Document) */}
                {renderInlineMedia(m)}

                {/* Geo / Venue Card */}
                {geo && (geo.lat != null || geo.long != null) && (
                  <a
                    href={`https://www.openstreetmap.org/?mlat=${encodeURIComponent(geo.lat)}&mlon=${encodeURIComponent(
                      geo.long
                    )}#map=15/${encodeURIComponent(geo.lat)}/${encodeURIComponent(geo.long)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 text-xs bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 px-3 py-2 rounded-xl transition"
                  >
                    <MapPin className="w-4 h-4 shrink-0" />
                    <div>
                      <div className="font-medium">
                        {geo.title || "Konum"} ({Number(geo.lat).toFixed(5)}, {Number(geo.long).toFixed(5)})
                      </div>
                      {geo.address && <div className="text-[11px] text-emerald-200/70">{geo.address}</div>}
                    </div>
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  </a>
                )}

                {/* Contact Card */}
                {contact && (
                  <div className="inline-flex items-center gap-2.5 text-xs bg-slate-950/80 border border-slate-700 text-slate-200 px-3 py-2 rounded-xl">
                    <UserRound className="w-4 h-4 text-sky-400 shrink-0" />
                    <div>
                      <div className="font-semibold text-white">
                        {[contact.first_name, contact.last_name].filter(Boolean).join(" ") || "Paylaşılan Kişi"}
                      </div>
                      <div className="text-slate-400">
                        {contact.phone || "—"}
                        {contact.user_id ? ` · ID: ${contact.user_id}` : ""}
                      </div>
                    </div>
                  </div>
                )}

                {/* Poll Display */}
                {poll && (
                  <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3 space-y-2">
                    <div className="text-xs font-semibold text-white">📊 {poll.question}</div>
                    {(poll.options || []).map((opt: any, idx: number) => {
                      const pct = poll.total_voters ? Math.round((opt.votes / poll.total_voters) * 100) : 0;
                      return (
                        <div key={idx} className="text-xs">
                          <div className="flex justify-between text-slate-300">
                            <span>{opt.text}</span>
                            <span>
                              {opt.votes} ({pct}%)
                            </span>
                          </div>
                          <div className="h-1.5 bg-slate-800 rounded-full mt-1 overflow-hidden">
                            <div className="h-full bg-sky-500 rounded-full" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Reactions */}
                {reactions.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {reactions.map((r, i) => (
                      <span key={i} className="text-xs bg-slate-800/80 border border-slate-700/60 px-2 py-0.5 rounded-full text-slate-200">
                        {r.emoji} {r.count}
                      </span>
                    ))}
                  </div>
                )}

                {/* Multimodal OCR / Transcript / Translation */}
                {(m.ocr_text || m.transcript_text || m.translated_text) && (
                  <div className="space-y-1.5 pt-1">
                    {m.ocr_text && (
                      <div className="rounded-xl bg-sky-950/30 border border-sky-500/25 px-3 py-2 text-xs text-sky-100">
                        <span className="font-semibold text-sky-300 mr-1.5">
                          [{t(lang, "Görsel OCR", "Image OCR")}]
                        </span>
                        <span className="whitespace-pre-wrap">{m.ocr_text}</span>
                      </div>
                    )}
                    {m.transcript_text && (
                      <div className="rounded-xl bg-violet-950/30 border border-violet-500/25 px-3 py-2 text-xs text-violet-100">
                        <span className="font-semibold text-violet-300 mr-1.5">
                          [{t(lang, "Ses Dökümü", "Voice Transcript")}]
                        </span>
                        <span className="whitespace-pre-wrap">{m.transcript_text}</span>
                      </div>
                    )}
                    {m.translated_text && (
                      <div className="rounded-xl bg-emerald-950/30 border border-emerald-500/25 px-3 py-2 text-xs text-emerald-100">
                        <span className="font-semibold text-emerald-300 mr-1.5">
                          [{t(lang, `Çeviri (${m.translated_lang || "TR"})`, `Translation (${m.translated_lang || "EN"})`)}]
                        </span>
                        <span className="whitespace-pre-wrap">{m.translated_text}</span>
                      </div>
                    )}
                  </div>
                )}

                {/* AI Tagging Strip */}
                {(m.ai_category || m.hybrid_score != null) && (
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800/70 text-xs">
                    <Sparkles className="w-3.5 h-3.5 text-fuchsia-400" />
                    {m.hybrid_score != null && (
                      <span className="bg-sky-500/15 text-sky-300 px-2 py-0.5 rounded-full font-medium">
                        {m.match_mode || "hybrid"} · {Number(m.hybrid_score).toFixed(3)}
                      </span>
                    )}
                    {m.ai_category && (
                      <span className="bg-fuchsia-500/15 text-fuchsia-300 px-2 py-0.5 rounded-full font-medium">
                        {m.ai_category}
                      </span>
                    )}
                    {m.ai_sentiment && (
                      <span className="bg-slate-800 text-slate-300 px-2 py-0.5 rounded-full">{m.ai_sentiment}</span>
                    )}
                    {m.ai_importance && <span className="text-amber-300">Önem: {m.ai_importance}/5</span>}
                    {aiTags.map((t) => (
                      <span key={t} className="text-slate-400">
                        #{t}
                      </span>
                    ))}
                    {m.ai_summary && <span className="text-slate-400 italic">— {m.ai_summary}</span>}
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
          <span className="text-xs text-slate-400">
            Sayfa {page + 1} / {Math.ceil(total / limit)}
          </span>
          <div className="flex gap-2">
            <button
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" /> Önceki
            </button>
            <button
              disabled={(page + 1) * limit >= total}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs disabled:opacity-40 cursor-pointer"
            >
              Sonraki <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Thread / Yorum Zinciri Modal */}
      {threadModal && (
        <div
          onClick={() => setThreadModal(null)}
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-slate-900 border border-slate-700 rounded-2xl max-w-2xl w-full p-6 space-y-4 max-h-[85vh] flex flex-col"
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-semibold text-white">
                  Yorum & Yanıt Zinciri · {threadModal.anchor.chat_title || threadModal.anchor.chat_id} #
                  {threadModal.anchor.msg_id}
                </h3>
                <p className="text-xs text-slate-400">
                  {threadModal.loading ? "Yükleniyor..." : `${threadModal.messages.length} mesaj`}
                </p>
              </div>
              <button
                onClick={() => setThreadModal(null)}
                className="text-xs text-slate-400 hover:text-white cursor-pointer"
              >
                Kapat
              </button>
            </div>

            <div className="overflow-y-auto space-y-2.5 pr-1 flex-1">
              {threadModal.loading ? (
                <div className="py-10 text-center text-sm text-slate-400">Yanıt zinciri yükleniyor...</div>
              ) : threadModal.messages.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  Bu gönderi için veritabanında kayıtlı yorum bulunamadı. Kazırken "Kanal yorumlarını da çek" seçeneğini
                  etkinleştirebilirsin.
                </div>
              ) : (
                threadModal.messages.map((tm) => {
                  const isAnchor =
                    tm.chat_id === threadModal.anchor.chat_id && tm.msg_id === threadModal.anchor.msg_id;
                  return (
                    <div
                      key={`${tm.chat_id}-${tm.msg_id}`}
                      className={`rounded-xl border p-3.5 space-y-2 text-xs ${
                        isAnchor
                          ? "border-sky-500/50 bg-sky-950/25"
                          : "border-slate-800 bg-slate-950/70"
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-white">
                          {tm.sender_name || (tm.sender_username ? `@${tm.sender_username}` : "Kanal")}
                        </span>
                        <span className="text-slate-500">#{tm.msg_id}</span>
                        {tm.chat_title && tm.chat_id !== threadModal.anchor.chat_id && (
                          <span className="text-[10px] bg-violet-500/15 text-violet-300 px-1.5 py-0.5 rounded">
                            {tm.chat_title}
                          </span>
                        )}
                        <span className="text-slate-500 ml-auto">{formatDate(tm.date)}</span>
                      </div>
                      {tm.text && (
                        <div className="text-sm text-slate-200 whitespace-pre-wrap break-words leading-relaxed">
                          {tm.text}
                        </div>
                      )}
                      {renderInlineMedia(tm)}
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
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-xl w-full p-6 space-y-4 max-h-[80vh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-white">Düzenleme Geçmişi · #{editModal.msg.msg_id}</h3>
            {editModal.edits.map((ed) => (
              <div key={ed.id} className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs space-y-2">
                <div className="text-slate-400">{formatDate(ed.edited_at || ed.captured_at)}</div>
                <div className="text-rose-300 bg-rose-950/30 p-2 rounded">− {ed.old_text}</div>
                <div className="text-emerald-300 bg-emerald-950/30 p-2 rounded">+ {ed.new_text}</div>
              </div>
            ))}
            <div className="text-right">
              <button onClick={() => setEditModal(null)} className="px-4 py-2 text-sm text-slate-400 hover:text-white cursor-pointer">
                Kapat
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
