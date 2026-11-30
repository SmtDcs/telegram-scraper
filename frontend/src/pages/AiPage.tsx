import React, { useEffect, useState } from "react";
import { AlertTriangle, Bot, Cpu, FileText, HelpCircle, Languages, Mic, ScanText, Sparkles, Tags } from "lucide-react";
import { AiReportItem, apiFetch, ChatItem, formatDate } from "../api";
import { Lang, t } from "../i18n";

interface Props {
  notify: (msg: string, tone?: "ok" | "err") => void;
  lang?: Lang;
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={`b-${key++}`} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code key={`c-${key++}`} className="px-1.5 py-0.5 rounded bg-slate-950 text-sky-300 font-mono text-xs">
          {token.slice(1, -1)}
        </code>
      );
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function SafeMarkdownView({ content }: { content: string }) {
  const lines = (content || "").replace(/\r\n/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <pre
          key={`code-${key++}`}
          className="rounded-xl bg-slate-950 border border-slate-800 p-3 text-xs font-mono text-sky-200 overflow-x-auto"
        >
          {codeLines.join("\n")}
        </pre>
      );
      continue;
    }

    // Horizontal rule
    if (/^[-*_]{3,}$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${key++}`} className="border-slate-800 my-2" />);
      i++;
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const body = renderInlineMarkdown(headingMatch[2]);
      if (level === 1) {
        blocks.push(
          <h2 key={`h-${key++}`} className="text-lg font-bold text-white pt-2">
            {body}
          </h2>
        );
      } else if (level === 2) {
        blocks.push(
          <h3 key={`h-${key++}`} className="text-base font-bold text-sky-300 pt-2">
            {body}
          </h3>
        );
      } else {
        blocks.push(
          <h4 key={`h-${key++}`} className="text-sm font-semibold text-fuchsia-300 pt-1.5">
            {body}
          </h4>
        );
      }
      i++;
      continue;
    }

    // Unordered bullet list
    if (/^[-*•]\s+/.test(trimmed)) {
      const listItems: React.ReactNode[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        const itemText = lines[i].trim().replace(/^[-*•]\s+/, "");
        listItems.push(
          <li key={`li-${key++}`} className="leading-relaxed">
            {renderInlineMarkdown(itemText)}
          </li>
        );
        i++;
      }
      blocks.push(
        <ul key={`ul-${key++}`} className="list-disc pl-5 space-y-1 text-sm text-slate-200">
          {listItems}
        </ul>
      );
      continue;
    }

    // Ordered numbered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const listItems: React.ReactNode[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        const itemText = lines[i].trim().replace(/^\d+[.)]\s+/, "");
        listItems.push(
          <li key={`oli-${key++}`} className="leading-relaxed">
            {renderInlineMarkdown(itemText)}
          </li>
        );
        i++;
      }
      blocks.push(
        <ol key={`ol-${key++}`} className="list-decimal pl-5 space-y-1 text-sm text-slate-200">
          {listItems}
        </ol>
      );
      continue;
    }

    // Paragraph (collect contiguous plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].trim().startsWith("```") &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+[.)]\s+/.test(lines[i].trim()) &&
      !/^[-*_]{3,}$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    blocks.push(
      <p key={`p-${key++}`} className="text-sm text-slate-200 leading-relaxed">
        {renderInlineMarkdown(paraLines.join(" "))}
      </p>
    );
  }

  return <div className="space-y-3">{blocks}</div>;
}

export default function AiPage({ notify, lang = "tr" }: Props) {
  const [mode, setMode] = useState<"digest" | "classify" | "ask">("digest");
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [reports, setReports] = useState<AiReportItem[]>([]);
  const [selectedReport, setSelectedReport] = useState<AiReportItem | null>(null);
  const [aiSettings, setAiSettings] = useState<{
    ai_provider: string;
    gemini_api_key_set: boolean;
    openai_api_key_set: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const [chatId, setChatId] = useState("");
  const [provider, setProvider] = useState("");
  const [limit, setLimit] = useState(120);
  const [focus, setFocus] = useState("");
  const [categories, setCategories] = useState("haber, sinyal, kripto, borsa, duyuru, teknik, sohbet, reklam");
  const [question, setQuestion] = useState("");
  const [classifyResult, setClassifyResult] = useState<any>(null);
  const [translateLang, setTranslateLang] = useState<"Turkish" | "English">("Turkish");
  const [enrichBusy, setEnrichBusy] = useState<string | null>(null);
  const [enrichSummary, setEnrichSummary] = useState<string | null>(null);

  const runEnrich = async (kind: "ocr" | "transcribe" | "translate" | "embed") => {
    setEnrichBusy(kind);
    setEnrichSummary(null);
    try {
      const payload: Record<string, any> = {
        chat_id: chatId ? Number(chatId) : null,
      };
      if (kind === "ocr") {
        payload.limit = 25;
        payload.only_missing = true;
      } else if (kind === "transcribe") {
        payload.limit = 20;
        payload.only_missing = true;
      } else if (kind === "translate") {
        payload.target_lang = translateLang;
        payload.limit = 40;
        payload.only_untranslated = true;
        payload.provider = provider || null;
      } else if (kind === "embed") {
        payload.limit = 200;
      }
      const res = await apiFetch<any>(`/api/ai/${kind}`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      const summary =
        kind === "ocr"
          ? `OCR tamamlandı: ${res.extracted ?? 0} görsel metni çıkarıldı (işlenen: ${res.processed ?? 0}).`
          : kind === "transcribe"
          ? `Ses dökümü: ${res.transcribed ?? 0} kayıt yazıya çevrildi (işlenen: ${res.processed ?? 0}).`
          : kind === "translate"
          ? `Çeviri (${res.target_lang}): ${res.translated ?? 0} mesaj çevrildi.`
          : `Vektör İndeks: ${res.indexed ?? 0} mesaj indekslendi (${res.dims ?? 768} boyut, ${res.model ?? "gemini-embedding-001"}).`;
      setEnrichSummary(res.message || summary);
      notify(res.message || summary);
    } catch (e: any) {
      notify(e.message, "err");
    } finally {
      setEnrichBusy(null);
    }
  };

  const load = async () => {
    const [c, r, s] = await Promise.all([
      apiFetch<ChatItem[]>("/api/chats"),
      apiFetch<AiReportItem[]>("/api/ai/reports"),
      apiFetch<any>("/api/settings").catch(() => null),
    ]);
    setChats(c);
    setReports(r);
    if (s) setAiSettings(s);
    if (!selectedReport && r.length > 0) setSelectedReport(r[0]);
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const effectiveProvider = provider || aiSettings?.ai_provider || "gemini";
  const missingKeyForProvider =
    aiSettings !== null &&
    ((effectiveProvider === "gemini" && !aiSettings.gemini_api_key_set) ||
      (effectiveProvider === "openai" && !aiSettings.openai_api_key_set));

  const runDigest = async () => {
    setBusy(true);
    try {
      const rep = await apiFetch<AiReportItem>("/api/ai/digest", {
        method: "POST",
        body: JSON.stringify({
          chat_id: chatId ? Number(chatId) : null,
          limit,
          language: "Turkish",
          custom_focus: focus,
          provider: provider || null,
        }),
      });
      setSelectedReport(rep);
      notify("AI özeti oluşturuldu!");
      load();
    } catch (e: any) {
      notify(e.message, "err");
    } finally {
      setBusy(false);
    }
  };

  const runClassify = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<any>("/api/ai/classify", {
        method: "POST",
        body: JSON.stringify({
          chat_id: chatId ? Number(chatId) : null,
          limit: Math.min(limit, 200),
          only_unclassified: true,
          custom_categories: categories,
          provider: provider || null,
        }),
      });
      setClassifyResult(res);
      notify(`${res.classified} mesaj AI ile etiketlendi!`);
    } catch (e: any) {
      notify(e.message, "err");
    } finally {
      setBusy(false);
    }
  };

  const runAsk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!question.trim()) return;
    setBusy(true);
    try {
      const rep = await apiFetch<AiReportItem>("/api/ai/ask", {
        method: "POST",
        body: JSON.stringify({
          question,
          chat_id: chatId ? Number(chatId) : null,
          limit: 80,
          language: "Turkish",
          provider: provider || null,
        }),
      });
      setSelectedReport(rep);
      setQuestion("");
      notify("Soru yanıtlandı!");
      load();
    } catch (err: any) {
      notify(err.message, "err");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {missingKeyForProvider && (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-950/35 px-4 py-3 text-xs text-amber-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            Seçili yapay zekâ sağlayıcısı (<strong>{effectiveProvider}</strong>) için API anahtarı ayarlanmamış.{" "}
            <strong>Ayarlar</strong> sekmesinden API anahtarını ekleyebilir veya ücretsiz/yerel kullanım için{" "}
            <strong>Ollama</strong> sağlayıcısını seçebilirsin.
          </div>
        </div>
      )}

      {/* Mode Switcher + Shared Scope */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-2">
            {[
              { id: "digest", label: "Kanal Özeti (Digest)", icon: FileText },
              { id: "classify", label: "Otomatik Etiketleme", icon: Tags },
              { id: "ask", label: "Veriye Soru Sor (Q&A)", icon: HelpCircle },
            ].map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  onClick={() => setMode(t.id as any)}
                  className={`inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-xl cursor-pointer ${
                    mode === t.id
                      ? "bg-fuchsia-500/20 text-fuchsia-300 border border-fuchsia-500/40"
                      : "bg-slate-950 text-slate-400 border border-slate-800 hover:text-white"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" /> {t.label}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap gap-2">
            <select
              value={chatId}
              onChange={(e) => setChatId(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
            >
              <option value="">Tüm Kanallar</option>
              {chats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
            >
              <option value="">Varsayılan Sağlayıcı ({aiSettings?.ai_provider || "gemini"})</option>
              <option value="gemini">Google Gemini (gemini-4-hydrogen)</option>
              <option value="openai">OpenAI / Uyumlu API</option>
              <option value="ollama">Yerel Ollama (Ücretsiz / Offline)</option>
            </select>
          </div>
        </div>

        {mode === "digest" && (
          <div className="flex flex-wrap gap-3 items-center">
            <input
              value={focus}
              onChange={(e) => setFocus(e.target.value)}
              placeholder="Özel odak (opsiyonel, ör. sadece fiyat hedefleri ve önemli duyurular)"
              className="flex-1 min-w-64 bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2 text-sm text-white"
            />
            <input
              type="number"
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="w-24 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
              title="Analiz edilecek mesaj sayısı"
            />
            <button
              disabled={busy}
              onClick={runDigest}
              className="inline-flex items-center gap-2 bg-fuchsia-500 hover:bg-fuchsia-400 text-slate-950 font-semibold text-sm px-5 py-2 rounded-xl cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4" /> {busy ? "Analiz ediliyor..." : "Özet Üret"}
            </button>
          </div>
        )}

        {mode === "classify" && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-3 items-center">
              <input
                value={categories}
                onChange={(e) => setCategories(e.target.value)}
                placeholder="Kategoriler (virgülle)"
                className="flex-1 min-w-64 bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2 text-sm text-white"
              />
              <input
                type="number"
                value={limit}
                onChange={(e) => setLimit(Number(e.target.value))}
                className="w-24 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
              />
              <button
                disabled={busy}
                onClick={runClassify}
                className="inline-flex items-center gap-2 bg-fuchsia-500 hover:bg-fuchsia-400 text-slate-950 font-semibold text-sm px-5 py-2 rounded-xl cursor-pointer disabled:opacity-50"
              >
                <Tags className="w-4 h-4" /> {busy ? "Etiketleniyor..." : "Toplu Etiketle"}
              </button>
            </div>
            {classifyResult && (
              <div className="text-xs bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 rounded-xl p-3">
                Tamamlandı: <strong>{classifyResult.classified}</strong> mesaj sınıflandırıldı ({classifyResult.provider}/
                {classifyResult.model}). Mesajlar sekmesinde AI etiketlerini görebilirsin.
              </div>
            )}
          </div>
        )}

        {mode === "ask" && (
          <form onSubmit={runAsk} className="flex flex-wrap gap-3">
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Kazınan mesajlara dair herhangi bir soru sor (ör. Bu hafta en çok konuşulan coinler ve gerekçeleri neler?)..."
              className="flex-1 min-w-64 bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2 text-sm text-white"
            />
            <button
              disabled={busy}
              className="inline-flex items-center gap-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-5 py-2 rounded-xl cursor-pointer disabled:opacity-50"
            >
              <Bot className="w-4 h-4" /> {busy ? "Yanıtlanıyor..." : "Sor"}
            </button>
          </form>
        )}
      </div>

      {/* Multimodal Enrichment & Vector Indexing */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <Cpu className="w-4 h-4 text-sky-400" />
              {t(lang ?? "tr", "Multimodal Zenginleştirme (OCR · Ses · Çeviri · Vektör)", "Multimodal Enrichment (OCR · Voice · Translate · Embeddings)")}
            </h3>
            <p className="text-xs text-slate-400">
              {t(
                lang ?? "tr",
                "Fotoğraflardaki yazıları (OCR) ve sesli mesajları yazıya çevirip tam metin (FTS5) aramaya ekler.",
                "Extracts text from photos (OCR) and voice notes into FTS5 + semantic vector search."
              )}
            </p>
          </div>
          <select
            value={translateLang}
            onChange={(e) => setTranslateLang(e.target.value as "Turkish" | "English")}
            className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-1.5 text-xs text-white"
          >
            <option value="Turkish">Çeviri Hedefi: Türkçe</option>
            <option value="English">Translate Target: English</option>
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <button
            disabled={enrichBusy !== null}
            onClick={() => runEnrich("ocr")}
            className="flex items-center justify-center gap-2 bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-sky-200 text-xs font-semibold py-2.5 px-3 rounded-xl cursor-pointer disabled:opacity-50"
          >
            <ScanText className="w-4 h-4 text-sky-400" />
            {enrichBusy === "ocr" ? "OCR Çalışıyor..." : "Görsel OCR (Fotoğraf → Metin)"}
          </button>
          <button
            disabled={enrichBusy !== null}
            onClick={() => runEnrich("transcribe")}
            className="flex items-center justify-center gap-2 bg-violet-500/15 hover:bg-violet-500/25 border border-violet-500/30 text-violet-200 text-xs font-semibold py-2.5 px-3 rounded-xl cursor-pointer disabled:opacity-50"
          >
            <Mic className="w-4 h-4 text-violet-400" />
            {enrichBusy === "transcribe" ? "Dinleniyor..." : "Sesli Mesaj → Yazı"}
          </button>
          <button
            disabled={enrichBusy !== null}
            onClick={() => runEnrich("translate")}
            className="flex items-center justify-center gap-2 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-200 text-xs font-semibold py-2.5 px-3 rounded-xl cursor-pointer disabled:opacity-50"
          >
            <Languages className="w-4 h-4 text-emerald-400" />
            {enrichBusy === "translate" ? "Çevriliyor..." : `Otomatik Çevir (${translateLang === "Turkish" ? "TR" : "EN"})`}
          </button>
          <button
            disabled={enrichBusy !== null}
            onClick={() => runEnrich("embed")}
            className="flex items-center justify-center gap-2 bg-fuchsia-500/15 hover:bg-fuchsia-500/25 border border-fuchsia-500/30 text-fuchsia-200 text-xs font-semibold py-2.5 px-3 rounded-xl cursor-pointer disabled:opacity-50"
          >
            <Sparkles className="w-4 h-4 text-fuchsia-400" />
            {enrichBusy === "embed" ? "İndeksleniyor..." : "Anlamsal İndeks (Embeddings)"}
          </button>
        </div>

        {enrichSummary && (
          <div className="text-xs bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 rounded-xl px-3.5 py-2.5">
            {enrichSummary}
          </div>
        )}
      </div>

      {/* Reports Split View */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-2 max-h-[560px] overflow-y-auto">
          <h3 className="text-sm font-semibold text-white px-1 mb-2">Geçmiş AI Raporları ({reports.length})</h3>
          {reports.length === 0 ? (
            <p className="text-xs text-slate-500 px-1">
              Henüz rapor üretilmedi. Ayarlar'dan API anahtarını (veya Ollama'yı) yapılandırıp başlat.
            </p>
          ) : (
            reports.map((r) => (
              <button
                key={r.id}
                onClick={() => setSelectedReport(r)}
                className={`w-full text-left p-3 rounded-xl border transition cursor-pointer ${
                  selectedReport?.id === r.id
                    ? "bg-fuchsia-500/15 border-fuchsia-500/40"
                    : "bg-slate-950/60 border-slate-800 hover:border-slate-700"
                }`}
              >
                <div className="text-xs font-semibold text-white line-clamp-1">{r.title}</div>
                <div className="text-[11px] text-slate-400 mt-1 flex justify-between">
                  <span>
                    {r.provider}/{r.model}
                  </span>
                  <span>{formatDate(r.created_at)}</span>
                </div>
              </button>
            ))
          )}
        </div>

        <div className="lg:col-span-2 rounded-2xl border border-slate-800 bg-slate-900/70 p-6 min-h-[420px]">
          {selectedReport ? (
            <div className="space-y-4">
              <div className="border-b border-slate-800 pb-3">
                <h3 className="text-lg font-bold text-white">{selectedReport.title}</h3>
                <div className="text-xs text-slate-400 mt-1">
                  {selectedReport.provider} / {selectedReport.model} · {formatDate(selectedReport.created_at)}
                </div>
              </div>
              <SafeMarkdownView content={selectedReport.content} />
            </div>
          ) : (
            <div className="h-full flex items-center justify-center text-sm text-slate-500">
              Görüntülemek için soldan bir rapor seç veya yeni analiz başlat.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
