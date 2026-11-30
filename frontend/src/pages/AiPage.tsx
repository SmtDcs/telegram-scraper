import React, { useEffect, useState } from "react";
import { AlertTriangle, Bot, Languages, Mic, ScanText, Sparkles, Tags } from "lucide-react";
import { AiReportItem, apiFetch, ChatItem, formatDate } from "../api";
import { Lang, t } from "../i18n";
import { GeminiKeySetup } from "../components/CredentialSetup";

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
        <code key={`c-${key++}`} className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 font-mono text-xs">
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
          className="rounded-xl bg-slate-950 border border-slate-800 p-3 text-xs font-mono text-slate-200 overflow-x-auto"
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
          <h2 key={`h-${key++}`} className="text-lg font-semibold text-white pt-2">
            {body}
          </h2>
        );
      } else if (level === 2) {
        blocks.push(
          <h3 key={`h-${key++}`} className="text-base font-semibold text-white pt-2">
            {body}
          </h3>
        );
      } else {
        blocks.push(
          <h4 key={`h-${key++}`} className="text-sm font-semibold text-slate-300 pt-1.5">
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
      <p key={`p-${key++}`} className="archive-text leading-relaxed">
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
          ? t(lang, `Görsel okuma bitti: ${res.extracted ?? 0} görselden metin çıkarıldı (${res.processed ?? 0} görsel işlendi).`, `Image text extraction finished: text found in ${res.extracted ?? 0} images (${res.processed ?? 0} processed).`)
          : kind === "transcribe"
          ? t(lang, `Ses yazıya çevrildi: ${res.transcribed ?? 0} kayıt (${res.processed ?? 0} kayıt işlendi).`, `Voice transcription finished: ${res.transcribed ?? 0} recordings (${res.processed ?? 0} processed).`)
          : kind === "translate"
          ? t(lang, `Çeviri (${res.target_lang}): ${res.translated ?? 0} mesaj çevrildi.`, `Translation (${res.target_lang}): ${res.translated ?? 0} messages translated.`)
          : t(lang, `Anlamsal indeks: ${res.indexed ?? 0} mesaj indekslendi (${res.dims ?? 768} boyut, ${res.model ?? "gemini-embedding-001"}).`, `Semantic index: ${res.indexed ?? 0} messages indexed (${res.dims ?? 768} dimensions, ${res.model ?? "gemini-embedding-001"}).`);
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
      notify(t(lang, "Özet hazır.", "Digest ready."));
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
      notify(t(lang, `${res.classified} mesaj etiketlendi.`, `${res.classified} messages labelled.`));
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
      notify(t(lang, "Yanıt hazır.", "Answer ready."));
      load();
    } catch (err: any) {
      notify(err.message, "err");
    } finally {
      setBusy(false);
    }
  };

  const field = "bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-sky-500";
  const primaryBtn =
    "inline-flex items-center gap-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-5 py-2 rounded-xl cursor-pointer disabled:opacity-50";
  const enrichBtn =
    "flex items-center justify-center gap-2 border border-slate-700 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium py-2.5 px-3 rounded-xl cursor-pointer disabled:opacity-50";

  const modes = [
    { id: "digest", label: t(lang, "Kanal özeti", "Channel digest") },
    { id: "classify", label: t(lang, "Otomatik etiketleme", "Auto labelling") },
    { id: "ask", label: t(lang, "Arşive soru sor", "Ask the archive") },
  ];

  return (
    <div className="space-y-10">
      {missingKeyForProvider && effectiveProvider === "gemini" && (
        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5 max-w-3xl">
          <h3 className="text-lg font-semibold text-white">{t(lang, "Gemini anahtarını ekle", "Add your Gemini key")}</h3>
          <p className="mt-1 mb-4 text-sm text-slate-400">
            {t(
              lang,
              "Özet, etiketleme, çeviri ve görsel/ses okuma için gerekir. Ücretsiz alınır, bir dakika sürer. Anahtar istemeyen yerel Ollama'yı da aşağıdan seçebilirsin.",
              "Needed for digests, labelling, translation and reading images or audio. It's free and takes a minute. You can also pick local Ollama below, which needs no key."
            )}
          </p>
          <GeminiKeySetup lang={lang} configured={false} onSaved={() => load().catch(() => {})} />
        </section>
      )}
      {missingKeyForProvider && effectiveProvider === "openai" && (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-300 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            {t(
              lang,
              "OpenAI uyumlu servis için anahtar yok. Ayarlar sayfasından ekle ya da anahtarsız çalışan yerel Ollama'yı seç.",
              "No key for the OpenAI-compatible service. Add one in Settings, or pick local Ollama, which needs no key."
            )}
          </div>
        </div>
      )}

      {/* Tool: mode + scope */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-slate-800">
          <div className="flex flex-wrap gap-x-6" role="tablist">
            {modes.map((m) => (
              <button
                key={m.id}
                role="tab"
                aria-selected={mode === m.id}
                onClick={() => setMode(m.id as any)}
                className={`pb-2.5 -mb-px text-[15px] font-medium border-b-2 cursor-pointer ${
                  mode === m.id
                    ? "border-sky-500 text-white"
                    : "border-transparent text-slate-400 hover:text-white"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2 pb-2">
            <select
              value={chatId}
              onChange={(e) => setChatId(e.target.value)}
              aria-label={t(lang, "Kanal", "Channel")}
              className={`${field} max-w-full`}
            >
              <option value="">{t(lang, "Tüm kanallar", "All channels")}</option>
              {chats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              aria-label={t(lang, "Yapay zekâ sağlayıcısı", "AI provider")}
              className={`${field} max-w-full`}
            >
              <option value="">
                {t(lang, "Varsayılan sağlayıcı", "Default provider")} ({aiSettings?.ai_provider || "gemini"})
              </option>
              <option value="gemini">Google Gemini</option>
              <option value="openai">{t(lang, "OpenAI veya uyumlu API", "OpenAI or compatible API")}</option>
              <option value="ollama">{t(lang, "Ollama (yerel, ücretsiz)", "Ollama (local, free)")}</option>
            </select>
          </div>
        </div>

        {mode === "digest" && (
          <div className="flex flex-wrap gap-3 items-center">
            <input
              value={focus}
              onChange={(e) => setFocus(e.target.value)}
              placeholder={t(
                lang,
                "Neye odaklanılsın? (isteğe bağlı, ör. fiyat hedefleri ve duyurular)",
                "What to focus on? (optional, e.g. price targets and announcements)"
              )}
              aria-label={t(lang, "Odak", "Focus")}
              className={`flex-1 min-w-64 ${field}`}
            />
            <input
              type="number"
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className={`w-24 ${field}`}
              title={t(lang, "Analiz edilecek mesaj sayısı", "Number of messages to analyse")}
              aria-label={t(lang, "Mesaj sayısı", "Message count")}
            />
            <button disabled={busy} onClick={runDigest} className={primaryBtn}>
              <Sparkles className="w-4 h-4" /> {busy ? t(lang, "Özetleniyor", "Summarising") : t(lang, "Özet oluştur", "Create digest")}
            </button>
          </div>
        )}

        {mode === "classify" && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-3 items-center">
              <input
                value={categories}
                onChange={(e) => setCategories(e.target.value)}
                placeholder={t(lang, "Kategoriler, virgülle ayır", "Categories, comma separated")}
                aria-label={t(lang, "Kategoriler", "Categories")}
                className={`flex-1 min-w-64 ${field}`}
              />
              <input
                type="number"
                value={limit}
                onChange={(e) => setLimit(Number(e.target.value))}
                className={`w-24 ${field}`}
                title={t(lang, "Etiketlenecek mesaj sayısı", "Number of messages to label")}
                aria-label={t(lang, "Mesaj sayısı", "Message count")}
              />
              <button disabled={busy} onClick={runClassify} className={primaryBtn}>
                <Tags className="w-4 h-4" /> {busy ? t(lang, "Etiketleniyor", "Labelling") : t(lang, "Mesajları etiketle", "Label messages")}
              </button>
            </div>
            {classifyResult && (
              <p className="text-sm text-emerald-400">
                {lang === "en" ? (
                  <>
                    <strong className="">{classifyResult.classified}</strong> messages labelled ({classifyResult.provider}/
                    {classifyResult.model}). You can see the labels on the Messages page.
                  </>
                ) : (
                  <>
                    <strong className="">{classifyResult.classified}</strong> mesaj etiketlendi ({classifyResult.provider}/
                    {classifyResult.model}). Etiketleri Mesajlar sayfasında görebilirsin.
                  </>
                )}
              </p>
            )}
          </div>
        )}

        {mode === "ask" && (
          <form onSubmit={runAsk} className="flex flex-wrap gap-3">
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={t(
                lang,
                "Arşivdeki mesajlar hakkında bir soru sor (ör. Bu hafta en çok hangi konular konuşuldu?)",
                "Ask about the archived messages (e.g. Which topics came up most this week?)"
              )}
              aria-label={t(lang, "Soru", "Question")}
              className={`flex-1 min-w-64 ${field}`}
            />
            <button disabled={busy} className={primaryBtn}>
              <Bot className="w-4 h-4" /> {busy ? t(lang, "Yanıtlanıyor", "Answering") : t(lang, "Soruyu sor", "Ask")}
            </button>
          </form>
        )}
      </section>

      {/* Enrichment and indexing */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div className="max-w-xl">
            <h3 className="text-lg font-semibold text-white">
              {t(lang, "Görsel ve sesten metin çıkar", "Get text from images and audio")}
            </h3>
            <p className="mt-1 text-sm text-slate-400">
              {t(
                lang,
                "Fotoğraflardaki yazıyı ve sesli mesajları metne çevirir, böylece arşiv aramasında bulunurlar.",
                "Turns text in photos and voice messages into searchable text so they show up in archive search."
              )}
            </p>
          </div>
          <select
            value={translateLang}
            onChange={(e) => setTranslateLang(e.target.value as "Turkish" | "English")}
            aria-label={t(lang, "Çeviri dili", "Translation language")}
            className={field}
          >
            <option value="Turkish">{t(lang, "Çeviri dili: Türkçe", "Translate to: Turkish")}</option>
            <option value="English">{t(lang, "Çeviri dili: İngilizce", "Translate to: English")}</option>
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <button disabled={enrichBusy !== null} onClick={() => runEnrich("ocr")} className={enrichBtn}>
            <ScanText className="w-4 h-4 text-slate-400" />
            {enrichBusy === "ocr" ? t(lang, "Okunuyor", "Reading") : t(lang, "Görsellerdeki yazıyı oku", "Read text in images")}
          </button>
          <button disabled={enrichBusy !== null} onClick={() => runEnrich("transcribe")} className={enrichBtn}>
            <Mic className="w-4 h-4 text-slate-400" />
            {enrichBusy === "transcribe" ? t(lang, "Yazıya çevriliyor", "Transcribing") : t(lang, "Sesli mesajları yazıya çevir", "Transcribe voice messages")}
          </button>
          <button disabled={enrichBusy !== null} onClick={() => runEnrich("translate")} className={enrichBtn}>
            <Languages className="w-4 h-4 text-slate-400" />
            {enrichBusy === "translate"
              ? t(lang, "Çevriliyor", "Translating")
              : t(lang, `Mesajları çevir (${translateLang === "Turkish" ? "TR" : "EN"})`, `Translate messages (${translateLang === "Turkish" ? "TR" : "EN"})`)}
          </button>
          <button disabled={enrichBusy !== null} onClick={() => runEnrich("embed")} className={enrichBtn}>
            <Sparkles className="w-4 h-4 text-slate-400" />
            {enrichBusy === "embed" ? t(lang, "İndeksleniyor", "Indexing") : t(lang, "Anlamsal indeks oluştur", "Build semantic index")}
          </button>
        </div>

        {enrichSummary && <p className="text-sm text-emerald-400">{enrichSummary}</p>}
      </section>

      {/* Reports */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-x-10 gap-y-8 pb-6">
        <section>
          <h3 className="text-lg font-semibold text-white mb-3">
            {t(lang, "Geçmiş raporlar", "Past reports")}{" "}
            <span className="text-sm font-normal text-slate-500">{reports.length}</span>
          </h3>
          {reports.length === 0 ? (
            <p className="text-sm text-slate-500">
              {t(
                lang,
                "Henüz rapor yok. Ayarlar sayfasında bir API anahtarı ekle (ya da Ollama seç), sonra yukarıdan bir özet oluştur.",
                "No reports yet. Add an API key in Settings (or pick Ollama), then create a digest above."
              )}
            </p>
          ) : (
            <ul className="divide-y divide-slate-800 border-t border-slate-800 max-h-[560px] overflow-y-auto">
              {reports.map((r) => (
                <li key={r.id}>
                  <button
                    onClick={() => setSelectedReport(r)}
                    className={`w-full text-left py-3 pl-3 border-l-2 cursor-pointer ${
                      selectedReport?.id === r.id ? "border-sky-500 bg-slate-900" : "border-transparent hover:bg-slate-900"
                    }`}
                  >
                    <div className="text-sm font-medium text-white line-clamp-1">{r.title}</div>
                    <div className="text-xs text-slate-500 mt-1 flex justify-between gap-3">
                      <span className="truncate">
                        {r.provider}/{r.model}
                      </span>
                      <span className="shrink-0">{formatDate(r.created_at)}</span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="lg:col-span-2 min-h-[320px]">
          {selectedReport ? (
            <div className="space-y-4">
              <div className="border-b border-slate-800 pb-3">
                <h3 className="text-xl font-semibold text-white">{selectedReport.title}</h3>
                <div className="text-xs text-slate-500 mt-1">
                  {selectedReport.provider} / {selectedReport.model} · {formatDate(selectedReport.created_at)}
                </div>
              </div>
              <SafeMarkdownView content={selectedReport.content} />
            </div>
          ) : (
            <div className="h-full min-h-[320px] flex items-center justify-center text-center text-sm text-slate-500 border border-dashed border-slate-700 rounded-2xl p-6">
              {t(lang, "Soldan bir rapor seç ya da yukarıdan yeni bir özet oluştur.", "Pick a report on the left or create a new digest above.")}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
