import React, { useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileAudio,
  FileText,
  Film,
  Image as ImageIcon,
  Sticker,
  Video,
} from "lucide-react";
import { apiFetch, authUrl, ChatItem, formatBytes, formatDate, MediaItem } from "../api";

interface Props {
  notify: (msg: string, tone?: "ok" | "err") => void;
}

const MEDIA_TABS: [string, string][] = [
  ["", "Tümü"],
  ["photo", "Fotoğraf"],
  ["video", "Video"],
  ["video_note", "Video Notu"],
  ["animation", "GIF / Animasyon"],
  ["sticker", "Çıkartma"],
  ["document", "Belge"],
  ["voice", "Sesli"],
  ["audio", "Müzik"],
];

export default function MediaPage({ notify }: Props) {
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
          className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
        >
          <option value="">Tüm Kanallar</option>
          {chats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        <div className="flex flex-wrap gap-1.5">
          {MEDIA_TABS.map(([val, lbl]) => (
            <button
              key={val}
              onClick={() => {
                setMediaType(val);
                setPage(0);
              }}
              className={`text-xs px-3 py-1.5 rounded-xl border cursor-pointer ${
                mediaType === val
                  ? "bg-sky-500/20 border-sky-500 text-sky-300"
                  : "bg-slate-900 border-slate-800 text-slate-400 hover:text-white"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={showUndownloaded}
            onChange={(e) => {
              setShowUndownloaded(e.target.checked);
              setPage(0);
            }}
            className="accent-sky-500"
          />
          İndirilmemiş medyaları da göster
        </label>
        <span className="ml-auto text-xs text-slate-400">
          {total.toLocaleString("tr-TR")} {showUndownloaded ? "toplam medya" : "indirilen medya"}
        </span>
      </div>

      {items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 p-12 text-center text-slate-500 text-sm">
          {showUndownloaded
            ? "Eşleşen medya kaydı bulunamadı."
            : 'Henüz indirilmiş medya dosyası yok. Hedef kazırken "Medya indir" seçeneğini aktif et veya "İndirilmemiş medyaları da göster" kutusunu işaretle.'}
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
          {items.map((m) => {
            const isDownloaded = Boolean(m.downloaded && m.local_path);
            const fileUrl = authUrl(`/api/media/${m.id}/file`);
            return (
              <div key={m.id} className="rounded-2xl border border-slate-800 bg-slate-900/70 overflow-hidden flex flex-col">
                <div
                  onClick={() => isDownloaded && setLightbox(m)}
                  className={`h-44 bg-slate-950 flex items-center justify-center overflow-hidden relative group ${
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
                    <Video className="w-10 h-10 text-cyan-400" />
                  ) : m.media_type === "video" || m.media_type === "animation" ? (
                    <Film className="w-10 h-10 text-sky-400" />
                  ) : m.media_type === "sticker" ? (
                    <Sticker className="w-10 h-10 text-fuchsia-400" />
                  ) : m.media_type === "voice" || m.media_type === "audio" ? (
                    <FileAudio className="w-10 h-10 text-amber-400" />
                  ) : (
                    <FileText className="w-10 h-10 text-violet-400" />
                  )}
                  <span className="absolute top-2 left-2 text-[10px] uppercase font-bold bg-black/70 text-slate-200 px-2 py-0.5 rounded">
                    {m.media_type}
                  </span>
                  {!isDownloaded && (
                    <span className="absolute top-2 right-2 text-[10px] font-semibold bg-amber-500/20 border border-amber-500/40 text-amber-300 px-2 py-0.5 rounded">
                      İndirilmedi
                    </span>
                  )}
                </div>
                <div className="p-3 text-xs space-y-1 flex-1 flex flex-col justify-between">
                  <div>
                    <div className="font-medium text-white truncate" title={m.file_name}>
                      {m.file_name || `${m.media_type}_${m.msg_id}`}
                    </div>
                    <div className="text-slate-400 truncate">{m.chat_title || m.chat_id}</div>
                  </div>
                  <div className="flex items-center justify-between pt-2 text-slate-500">
                    <span>{formatBytes(m.file_size)}</span>
                    {isDownloaded ? (
                      <a
                        href={fileUrl}
                        download={m.file_name}
                        className="text-sky-400 hover:text-sky-300 inline-flex items-center gap-1"
                      >
                        <Download className="w-3.5 h-3.5" /> İndir
                      </a>
                    ) : (
                      <span className="text-slate-600">Bekliyor</span>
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
          <span className="text-xs text-slate-400">
            Sayfa {page + 1} / {totalPages}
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
                <ImageIcon className="w-4 h-4 text-sky-400" /> {lightbox.file_name}
              </div>
              <button onClick={() => setLightbox(null)} className="text-slate-400 hover:text-white text-xs cursor-pointer">
                Kapat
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
                  Dosyayı İndir ({formatBytes(lightbox.file_size)})
                </a>
              )}
            </div>
            {lightbox.msg_text && <p className="text-xs text-slate-300 line-clamp-4">{lightbox.msg_text}</p>}
            <div className="text-xs text-slate-500 flex justify-between">
              <span>
                {lightbox.chat_title} · #{lightbox.msg_id} · {formatDate(lightbox.msg_date)}
              </span>
              <a
                href={authUrl(`/api/media/${lightbox.id}/file`)}
                download={lightbox.file_name}
                className="text-sky-400 hover:underline"
              >
                İndir ↗
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
