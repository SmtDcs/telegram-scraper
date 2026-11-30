import React, { useEffect, useState } from "react";
import { CheckCircle2, ExternalLink } from "lucide-react";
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
