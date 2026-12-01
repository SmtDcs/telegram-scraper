import React, { useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileAudio,
  FileText,
  Film,
  Sticker,
  Video,
} from "lucide-react";
import { apiFetch, authUrl, ChatItem, formatBytes, formatDate, MediaItem } from "../api";
import { Lang, t } from "../i18n";

interface Props {
  notify: (msg: string, tone?: "ok" | "err") => void;
  lang?: Lang;
}

const MEDIA_TABS: [string, string, string][] = [
  ["", "Tümü", "All"],
  ["photo", "Fotoğraf", "Photos"],
  ["video", "Video", "Videos"],
  ["video_note", "Video mesajı", "Video notes"],
  ["animation", "GIF", "GIFs"],
  ["sticker", "Çıkartma", "Stickers"],
  ["document", "Belge", "Documents"],
  ["voice", "Ses kaydı", "Voice"],
  ["audio", "Müzik", "Audio"],
];

export default function MediaPage({ notify, lang = "tr" }: Props) {
  const [items, setItems] = useState<MediaItem[]>([]);
  const [total, setTotal] = useState(0);
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [chatId, setChatId] = useState("");
  const [mediaType, setMediaType] = useState("");
  const [showUndownloaded, setShowUndownloaded] = useState(false);
  const [page, setPage] = useState(0);
  const [lightbox, setLightbox] = useState<MediaItem | null>(null);
  const limit = 60;

  useEffect(() => {
    apiFetch<ChatItem[]>("/api/chats").then(setChats).catch(() => {});
  }, []);

  const load = async () => {
    try {
      const p = new URLSearchParams({
        downloaded_only: showUndownloaded ? "false" : "true",
        limit: String(limit),
        offset: String(page * limit),
      });
      if (chatId) p.set("chat_id", chatId);
      if (mediaType) p.set("media_type", mediaType);
      const res = await apiFetch<{ items: MediaItem[]; total: number }>(`/api/media?${p}`);
      setItems(res.items);
      setTotal(res.total);
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  useEffect(() => {
    load();
  }, [chatId, mediaType, showUndownloaded, page]);

  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={chatId}
          onChange={(e) => {
            setChatId(e.target.value);
            setPage(0);
          }}
          aria-label={t(lang, "Kanal", "Channel")}
          className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
        >
          <option value="">{t(lang, "Tüm kanallar", "All channels")}</option>
          {chats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {MEDIA_TABS.map(([val, lblTr, lblEn]) => (
            <button
              key={val}
              onClick={() => {
                setMediaType(val);
                setPage(0);
              }}
              className={`text-sm px-1 py-1 border-b-2 cursor-pointer ${
                mediaType === val
                  ? "border-sky-500 text-white font-medium"
                  : "border-transparent text-slate-400 hover:text-white"
              }`}
            >
              {t(lang, lblTr, lblEn)}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-1.5 text-sm text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={showUndownloaded}
            onChange={(e) => {
              setShowUndownloaded(e.target.checked);
              setPage(0);
            }}
            className="accent-sky-500"
          />
          {t(lang, "İndirilmemiş dosyaları da göster", "Include files not downloaded")}
        </label>
        <span className="ml-auto text-sm text-slate-400">
          {total.toLocaleString("tr-TR")} {showUndownloaded ? t(lang, "medya dosyası", "media files") : t(lang, "indirilmiş dosya", "downloaded files")}
        </span>
      </div>

      {items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-700 p-12 text-center text-slate-500 text-sm">
          {showUndownloaded
            ? t(lang, "Bu filtreyle eşleşen medya yok. Başka bir kanal veya tür seç.", "No media matches this filter. Try another channel or type.")
            : t(
                lang,
                "İndirilmiş medya yok. Arşivlerken medyayı da indir ya da \"İndirilmemiş dosyaları da göster\" kutusunu işaretle.",
                "Nothing downloaded yet. Turn on media download when archiving, or tick \"Include files not downloaded\"."
              )}
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-5">
          {items.map((m) => {
            const isDownloaded = Boolean(m.downloaded && m.local_path);
            const fileUrl = authUrl(`/api/media/${m.id}/file`);
            return (
              <div key={m.id} className="flex flex-col">
                <div
                  onClick={() => isDownloaded && setLightbox(m)}
                  className={`h-44 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-center overflow-hidden relative group ${
                    isDownloaded ? "cursor-pointer" : "opacity-70"
                  }`}
                >
                  {isDownloaded && (m.media_type === "photo" || m.media_type === "sticker") ? (
                    <img
                      src={fileUrl}
                      alt={m.file_name}
                      className={`w-full h-full ${
                        m.media_type === "sticker" ? "object-contain p-3" : "object-cover"
                      } group-hover:scale-105 transition`}
                      loading="lazy"
                    />
                  ) : m.media_type === "video_note" ? (
                    <Video className="w-10 h-10 text-sky-400" />
                  ) : m.media_type === "video" || m.media_type === "animation" ? (
                    <Film className="w-10 h-10 text-sky-400" />
                  ) : m.media_type === "sticker" ? (
                    <Sticker className="w-10 h-10 text-fuchsia-400" />
                  ) : m.media_type === "voice" || m.media_type === "audio" ? (
                    <FileAudio className="w-10 h-10 text-amber-400" />
                  ) : (
                    <FileText className="w-10 h-10 text-violet-400" />
                  )}
                  <span className="absolute top-2 left-2 text-[11px] font-medium bg-slate-950/80 text-slate-200 px-2 py-0.5 rounded">
                    {m.media_type}
                  </span>
                  {!isDownloaded && (
                    <span className="absolute top-2 right-2 text-[11px] font-medium bg-slate-950/80 text-amber-400 px-2 py-0.5 rounded">
                      {t(lang, "İndirilmedi", "Not downloaded")}
                    </span>
                  )}
                </div>
                <div className="pt-2.5 text-sm space-y-1 flex-1 flex flex-col justify-between">
                  <div>
                    <div className="font-medium text-white truncate" title={m.file_name}>
                      {m.file_name || `${m.media_type}_${m.msg_id}`}
                    </div>
                    <div className="text-xs text-slate-500 truncate">{m.chat_title || m.chat_id}</div>
                  </div>
                  <div className="flex items-center justify-between pt-1 text-xs text-slate-500">
                    <span>{formatBytes(m.file_size)}</span>
                    {isDownloaded ? (
                      <a
                        href={fileUrl}
                        download={m.file_name}
                        className="text-sky-400 hover:text-sky-300 inline-flex items-center gap-1"
                      >
                        <Download className="w-3.5 h-3.5" /> {t(lang, "İndir", "Download")}
                      </a>
                    ) : (
                      <span className="text-slate-500">{t(lang, "İndirilmedi", "Not downloaded")}</span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {total > limit && (
        <div className="flex items-center justify-between pt-2">
          <span className="text-sm text-slate-400">
            {t(lang, "Sayfa", "Page")} {page + 1} / {totalPages}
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

      {/* Lightbox */}
      {lightbox && (
        <div
          onClick={() => setLightbox(null)}
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-slate-900 border border-slate-700 rounded-2xl max-w-3xl w-full p-5 space-y-4"
          >
            <div className="flex items-center justify-between text-sm">
              <div className="font-semibold text-white truncate flex items-center gap-2">
                {lightbox.file_name}
              </div>
              <button onClick={() => setLightbox(null)} className="text-slate-400 hover:text-white text-sm cursor-pointer">
                {t(lang, "Kapat", "Close")}
              </button>
            </div>
            <div className="bg-slate-950 rounded-xl p-2 flex items-center justify-center max-h-[65vh] overflow-auto">
              {lightbox.media_type === "photo" || lightbox.media_type === "sticker" ? (
                <img
                  src={authUrl(`/api/media/${lightbox.id}/file`)}
                  alt={lightbox.file_name}
                  className="max-h-[60vh] object-contain"
                />
              ) : lightbox.media_type === "video" ||
                lightbox.media_type === "animation" ||
                lightbox.media_type === "video_note" ? (
                <video
                  src={authUrl(`/api/media/${lightbox.id}/file`)}
                  controls
                  autoPlay={lightbox.media_type === "animation"}
                  loop={lightbox.media_type === "animation"}
                  className={
                    lightbox.media_type === "video_note"
                      ? "w-80 h-80 rounded-full object-cover"
                      : "max-h-[60vh]"
                  }
                />
              ) : lightbox.media_type === "voice" || lightbox.media_type === "audio" ? (
                <audio src={authUrl(`/api/media/${lightbox.id}/file`)} controls className="w-full" />
              ) : (
                <a
                  href={authUrl(`/api/media/${lightbox.id}/file`)}
                  download={lightbox.file_name}
                  className="bg-sky-500 text-slate-950 font-semibold px-4 py-2 rounded-xl text-sm"
                >
                  {t(lang, "Dosyayı indir", "Download file")} ({formatBytes(lightbox.file_size)})
                </a>
              )}
            </div>
            {lightbox.msg_text && <p className="archive-text !text-[14px] line-clamp-4">{lightbox.msg_text}</p>}
            <div className="text-xs text-slate-500 flex justify-between gap-3">
              <span>
                {lightbox.chat_title} · #{lightbox.msg_id} · {formatDate(lightbox.msg_date)}
              </span>
              <a
                href={authUrl(`/api/media/${lightbox.id}/file`)}
                download={lightbox.file_name}
                className="text-sky-400 hover:underline"
              >
                {t(lang, "İndir", "Download")}
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
