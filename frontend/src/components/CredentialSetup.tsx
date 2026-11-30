import React, { useEffect, useState } from "react";
import { CheckCircle2, Circle, ExternalLink, X } from "lucide-react";
import { ApiError, apiFetch } from "../api";
import { Lang, t } from "../i18n";

/** Localized text for the machine-readable codes sent by /api/setup/*. */
function messageFor(lang: Lang, err: unknown): string {
  const code = err instanceof ApiError ? err.code : undefined;
  const fallback = err instanceof Error ? err.message : String(err);
  switch (code) {
    case "empty":
      return t(lang, "Kutu boş. my.telegram.org sayfasındaki bilgileri yapıştır.", "The box is empty. Paste the details from my.telegram.org.");
    case "no_hash":
      return t(lang, "api_hash bulunamadı. 'App api_hash' yanındaki 32 karakterlik kodu da kopyala.", "No api_hash found. Also copy the 32-character code next to 'App api_hash'.");
    case "no_id":
      return t(lang, "api_id bulunamadı. 'App api_id' yanındaki sayıyı da kopyala.", "No api_id found. Also copy the number next to 'App api_id'.");
    case "ambiguous_id":
      return t(lang, "Birden fazla sayı var. api_id'yi etiketiyle yapıştır, örneğin 'api_id: 1234567'.", "Several numbers found. Paste the api_id with its label, e.g. 'api_id: 1234567'.");
    case "tg_rejected":
      return t(lang, "Telegram bu api_id ve api_hash çiftini kabul etmedi. İkisini de sayfadan yeniden kopyala.", "Telegram rejected this api_id and api_hash. Copy both again from the page.");
    case "tg_published":
      return t(lang, "Bu api_id herkese açık olduğu için Telegram tarafından engellenmiş. my.telegram.org'da kendi uygulamanı oluştur.", "This api_id is public and blocked by Telegram. Create your own app on my.telegram.org.");
    case "no_key":
      return t(lang, "Anahtar bulunamadı. AI Studio'daki anahtar 'AIza' ile başlar.", "No key found. AI Studio keys start with 'AIza'.");
    case "unknown_key":
      return t(lang, "Anahtar tanınmadı. Gemini (AIza / AQ.), Groq (gsk_), OpenRouter (sk-or-), Cloudflare (hesap ID + token) ya da OpenAI (sk-) anahtarı yapıştır.", "Key not recognised. Paste a Gemini (AIza / AQ.), Groq (gsk_), OpenRouter (sk-or-), Cloudflare (account ID + token) or OpenAI (sk-) key.");
    case "cf_no_token":
      return t(lang, "Cloudflare hesap ID'si var ama token yok. İkisini birlikte yapıştır.", "Found the Cloudflare account ID but no token. Paste both together.");
    case "key_rejected":
      return t(lang, "Servis bu anahtarı kabul etmedi. Yeni bir anahtar oluşturup yapıştır.", "The service rejected this key. Create a new one and paste it.");
    case "google_rejected":
      return t(lang, "Google bu anahtarı kabul etmedi. AI Studio'da yeni bir anahtar oluşturup yapıştır.", "Google rejected this key. Create a new key in AI Studio and paste it.");
    default:
      return fallback;
  }
}

interface SetupBoxProps {
  lang?: Lang;
  configured: boolean;
  summary: string;
  steps: React.ReactNode[];
  linkHref: string;
  linkLabel: string;
  placeholder: string;
  endpoint: string;
  successText: (res: any) => string;
  onSaved?: () => void;
  notify?: (msg: string, tone?: "ok" | "err") => void;
  inputId: string;
  label: string;
}

function SetupBox(p: SetupBoxProps) {
  const lang = p.lang ?? "tr";
  const [editing, setEditing] = useState(!p.configured);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  // Status often arrives after the first render (async load): follow it.
  useEffect(() => {
    if (p.configured) setEditing(false);
  }, [p.configured]);

  const save = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError("");
    setNote("");
    try {
      const res = await apiFetch<any>(p.endpoint, { method: "POST", body: JSON.stringify({ text }) });
      setText("");
      setEditing(false);
      const msg = p.successText(res);
      setNote(
        res.warning
          ? `${msg} ${t(lang, "Bağlantı kurulamadığı için kontrol edilemedi; kaydedildi.", "Could not connect to check it; saved anyway.")}`
          : msg
      );
      p.notify?.(msg);
      p.onSaved?.();
    } catch (err) {
      setError(messageFor(lang, err));
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="inline-flex items-center gap-1.5 text-emerald-400">
          <CheckCircle2 className="w-4 h-4" />
          {p.summary}
        </span>
        <button onClick={() => setEditing(true)} className="text-sky-400 hover:underline underline-offset-4 cursor-pointer">
          {t(lang, "Değiştir", "Change")}
        </button>
        {note && <span className="w-full text-slate-500">{note}</span>}
      </div>
    );
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <ol className="space-y-1.5 text-sm text-slate-300">
        {p.steps.map((step, i) => (
          <li key={i} className="flex gap-2.5">
            <span className="shrink-0 inline-flex items-center justify-center w-5 h-5 rounded-full border border-slate-600 text-[11px] font-semibold text-slate-400">
              {i + 1}
            </span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      <a
        href={p.linkHref}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-400 hover:underline underline-offset-4"
      >
        {p.linkLabel}
        <ExternalLink className="w-3.5 h-3.5" />
      </a>
      <div>
        <label htmlFor={p.inputId} className="block text-sm text-slate-400 mb-1">
          {p.label}
        </label>
        <textarea
          id={p.inputId}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            // Paste-and-go: most people paste and expect it to just work.
            const pasted = e.clipboardData.getData("text");
            if (pasted.trim()) {
              e.preventDefault();
              setText(pasted);
              setTimeout(() => (document.getElementById(`${p.inputId}-save`) as HTMLButtonElement | null)?.click(), 0);
            }
          }}
          rows={3}
          spellCheck={false}
          autoComplete="off"
          placeholder={p.placeholder}
          className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-white focus:outline-none focus:border-sky-500 resize-y"
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-rose-400">
          {error}
        </p>
      )}
      <div className="flex items-center gap-3">
        <button
          id={`${p.inputId}-save`}
          type="submit"
          disabled={busy || !text.trim()}
          className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-4 py-2 rounded-lg cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {busy ? t(lang, "Kontrol ediliyor", "Checking") : t(lang, "Kontrol et ve kaydet", "Check and save")}
        </button>
        {p.configured && (
          <button type="button" onClick={() => setEditing(false)} className="text-sm text-slate-400 hover:text-white cursor-pointer">
            {t(lang, "Vazgeç", "Cancel")}
          </button>
        )}
      </div>
    </form>
  );
}

export function TelegramAppSetup({
  lang = "tr",
  configured,
  apiId,
  onSaved,
  notify,
}: {
  lang?: Lang;
  configured: boolean;
  apiId?: number | null;
  onSaved?: () => void;
  notify?: (msg: string, tone?: "ok" | "err") => void;
}) {
  return (
    <SetupBox
      lang={lang}
      configured={configured}
      summary={t(lang, `Telegram uygulaması kayıtlı (api_id ${apiId ?? ""})`, `Telegram app saved (api_id ${apiId ?? ""})`)}
      steps={[
        t(lang, "Aşağıdaki bağlantıyı aç ve Telegram numaranla giriş yap.", "Open the link below and sign in with your Telegram number."),
        t(
          lang,
          "Uygulama yoksa formu doldur: başlık ve kısa ad için herhangi bir isim yeterli, platform 'Desktop'.",
          "If you have no app yet, fill in the form: any title and short name will do, platform 'Desktop'."
        ),
        t(
          lang,
          "Sayfadaki her şeyi seçip kopyala (Ctrl+A, Ctrl+C) ve buraya yapıştır. api_id ve api_hash otomatik bulunur.",
          "Select everything on the page (Ctrl+A, Ctrl+C) and paste it here. api_id and api_hash are found automatically."
        ),
      ]}
      linkHref="https://my.telegram.org/apps"
      linkLabel={t(lang, "my.telegram.org/apps sayfasını aç", "Open my.telegram.org/apps")}
      label={t(lang, "Sayfadan kopyaladığın metin", "Text copied from the page")}
      placeholder={"App api_id: 1234567\nApp api_hash: 0123456789abcdef0123456789abcdef"}
      endpoint="/api/setup/telegram-app"
      inputId="tg-app-paste"
      successText={(res) =>
        t(
          lang,
          `Kaydedildi: api_id ${res.api_id}. Artık hesap eklerken yalnız telefon ya da QR kod gerekecek.`,
          `Saved: api_id ${res.api_id}. Adding accounts now only needs a phone number or QR code.`
        )
      }
      onSaved={onSaved}
      notify={notify}
    />
  );
}

export function GeminiKeySetup({
  lang = "tr",
  configured,
  onSaved,
  notify,
}: {
  lang?: Lang;
  configured: boolean;
  onSaved?: () => void;
  notify?: (msg: string, tone?: "ok" | "err") => void;
}) {
  return (
    <SetupBox
      lang={lang}
      configured={configured}
      summary={t(lang, "Gemini anahtarı kayıtlı", "Gemini key saved")}
      steps={[
        t(lang, "Aşağıdaki bağlantıyı aç ve Google hesabınla giriş yap.", "Open the link below and sign in with your Google account."),
        t(lang, "'Create API key' düğmesine bas ve oluşan anahtarı kopyala.", "Press 'Create API key' and copy the new key."),
        t(lang, "Buraya yapıştır; anahtar kontrol edilip kaydedilir.", "Paste it here; the key is checked and saved."),
      ]}
      linkHref="https://aistudio.google.com/apikey"
      linkLabel={t(lang, "Google AI Studio'yu aç", "Open Google AI Studio")}
      label={t(lang, "Gemini API anahtarı", "Gemini API key")}
      placeholder="AIza..."
      endpoint="/api/setup/gemini-key"
      inputId="gemini-key-paste"
      successText={() => t(lang, "Gemini anahtarı kaydedildi. AI araçları kullanıma hazır.", "Gemini key saved. AI tools are ready.")}
      onSaved={onSaved}
      notify={notify}
    />
  );
}

export interface AiStatus {
  mode: string;
  providers: Record<string, boolean>;
  local: { transcribe: boolean; embeddings: boolean; ocr: boolean };
  prefer_local: boolean;
}

const PROVIDERS: { id: string; name: string; href: string; tr: string; en: string }[] = [
  { id: "gemini", name: "Google Gemini", href: "https://aistudio.google.com/apikey", tr: "ücretsiz, Google hesabıyla", en: "free, with a Google account" },
  { id: "groq", name: "Groq", href: "https://console.groq.com/keys", tr: "ücretsiz, çok hızlı; ses dökümü de yapar", en: "free and very fast; also transcribes audio" },
  { id: "openrouter", name: "OpenRouter", href: "https://openrouter.ai/settings/keys", tr: "ücretsiz modeller, günde 50 istek", en: "free models, 50 requests a day" },
  { id: "cloudflare", name: "Cloudflare Workers AI", href: "https://dash.cloudflare.com/profile/api-tokens", tr: "günlük ücretsiz kota; hesap ID + token", en: "daily free quota; account ID + token" },
  { id: "openai", name: "OpenAI", href: "https://platform.openai.com/api-keys", tr: "ücretli", en: "paid" },
];

/** One paste box for every AI service, plus what is ready now (cloud keys and the offline pack). */
export function AiKeySetup({
  lang = "tr",
  onSaved,
  notify,
}: {
  lang?: Lang;
  onSaved?: (status: AiStatus) => void;
  notify?: (msg: string, tone?: "ok" | "err") => void;
}) {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  const refresh = async () => {
    try {
      setStatus(await apiFetch<AiStatus>("/api/setup/ai"));
    } catch {
      /* status is optional decoration */
    }
  };
  useEffect(() => {
    refresh();
  }, []);

  const save = async (value: string) => {
    if (!value.trim()) return;
    setBusy(true);
    setError("");
    setNote("");
    try {
      const res = await apiFetch<any>("/api/setup/ai-key", { method: "POST", body: JSON.stringify({ text: value }) });
      const name = PROVIDERS.find((p) => p.id === res.provider)?.name ?? res.provider;
      const msg = t(lang, `${name} anahtarı kaydedildi.`, `${name} key saved.`);
      setText("");
      setStatus(res.ai);
      setNote(res.warning ? `${msg} ${t(lang, "Bağlantı kurulamadığı için kontrol edilemedi.", "It could not be checked (no connection).")}` : msg);
      notify?.(msg);
      onSaved?.(res.ai);
    } catch (err) {
      setError(messageFor(lang, err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string, name: string) => {
    if (!confirm(t(lang, `${name} anahtarı silinsin mi?`, `Remove the ${name} key?`))) return;
    try {
      const res = await apiFetch<any>(`/api/setup/ai-key/${id}`, { method: "DELETE" });
      setStatus(res.ai);
      onSaved?.(res.ai);
    } catch (err) {
      setError(messageFor(lang, err));
    }
  };

  const local = status?.local;
  const localAll = local && local.transcribe && local.embeddings && local.ocr;
  const localItems = [
    { on: local?.transcribe, tr: "ses dökümü", en: "voice transcription" },
    { on: local?.embeddings, tr: "anlamsal arama", en: "semantic search" },
    { on: local?.ocr, tr: "görsel okuma", en: "photo text" },
  ];

  return (
    <div className="space-y-5">
      <div className="text-sm space-y-1.5">
        <div className="font-medium text-white">{t(lang, "Bilgisayarında, anahtarsız", "On your computer, no key")}</div>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {localItems.map((it) => (
            <span key={it.en} className={`inline-flex items-center gap-1.5 ${it.on ? "text-emerald-400" : "text-slate-500"}`}>
              {it.on ? <CheckCircle2 className="w-4 h-4" /> : <Circle className="w-4 h-4" />}
              {t(lang, it.tr, it.en)}
            </span>
          ))}
        </div>
        {local && !localAll && (
          <p className="text-slate-500">
            {t(lang, "Eksikleri ücretsiz kurmak için:", "To add the missing ones for free:")}{" "}
            <code className="text-slate-300">uv sync --extra local</code>
          </p>
        )}
      </div>

      <div className="text-sm space-y-2">
        <div className="font-medium text-white">{t(lang, "Bulut anahtarları", "Cloud keys")}</div>
        <p className="text-slate-400">
          {t(
            lang,
            "Özet, etiketleme, çeviri ve soru-cevap için. Bir tanesi yeter; birden fazla eklersen biri dolunca sıradaki kullanılır.",
            "For digests, labels, translation and Q&A. One is enough; add more and the next one takes over when one runs out."
          )}
        </p>
        <ul className="divide-y divide-slate-800 border-y border-slate-800">
          {PROVIDERS.map((p) => {
            const on = !!status?.providers?.[p.id];
            return (
              <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span className={`inline-flex items-center gap-1.5 min-w-[11rem] ${on ? "text-emerald-400" : "text-slate-300"}`}>
                  {on ? <CheckCircle2 className="w-4 h-4" /> : <Circle className="w-4 h-4 text-slate-600" />}
                  {p.name}
                </span>
                <span className="text-slate-500 flex-1 min-w-[10rem]">{t(lang, p.tr, p.en)}</span>
                {on ? (
                  <button
                    type="button"
                    onClick={() => remove(p.id, p.name)}
                    className="inline-flex items-center gap-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    {t(lang, "Sil", "Remove")}
                  </button>
                ) : (
                  <a href={p.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sky-400 hover:underline underline-offset-4">
                    {t(lang, "Anahtar al", "Get a key")}
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      {/* Not a <form>: this box is also placed inside the Settings form, and forms cannot nest. */}
      <div className="space-y-2">
        <label htmlFor="ai-key-paste" className="block text-sm text-slate-400">
          {t(lang, "Anahtarı buraya yapıştır; hangi servise ait olduğu otomatik anlaşılır", "Paste a key here; the service is detected automatically")}
        </label>
        <textarea
          id="ai-key-paste"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              save(text);
            }
          }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text");
            if (pasted.trim()) {
              e.preventDefault();
              setText(pasted);
              save(pasted);
            }
          }}
          rows={2}
          spellCheck={false}
          autoComplete="off"
          placeholder={"AIza… · gsk_… · sk-or-… · <cloudflare account id> <token>"}
          className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-white focus:outline-none focus:border-sky-500 resize-y"
        />
        {error && (
          <p role="alert" className="text-sm text-rose-400">
            {error}
          </p>
        )}
        {note && <p className="text-sm text-emerald-400">{note}</p>}
        <button
          type="button"
          onClick={() => save(text)}
          disabled={busy || !text.trim()}
          className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-4 py-2 rounded-lg cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {busy ? t(lang, "Kontrol ediliyor", "Checking") : t(lang, "Kontrol et ve kaydet", "Check and save")}
        </button>
      </div>
    </div>
  );
}
