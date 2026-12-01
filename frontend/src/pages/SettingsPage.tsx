import React, { useEffect, useState } from "react";
import { Lock, Save, Trash2 } from "lucide-react";
import { apiFetch, formatBytes } from "../api";
import { AiKeySetup } from "../components/CredentialSetup";
import { Lang, t } from "../i18n";

interface Props {
  notify: (msg: string, tone?: "ok" | "err") => void;
  lang?: Lang;
}

const SAFETY_PRESET_DELAYS: Record<string, [number, number]> = {
  safe: [1.5, 3.5],
  balanced: [0.8, 2.0],
  fast: [0.4, 1.2],
};

export default function SettingsPage({ notify, lang = "tr" }: Props) {
  const [info, setInfo] = useState<any>(null);
  const [loaded, setLoaded] = useState<any>({});
  const [form, setForm] = useState<any>({
    ai_provider: "auto",
    groq_model: "openai/gpt-oss-120b",
    openrouter_model: "openrouter/free",
    cloudflare_model: "@cf/openai/gpt-oss-20b",
    prefer_local_ai: true,
    local_whisper_model: "small",
    gemini_api_key: "",
    gemini_model: "gemini-flash-lite-latest",
    openai_api_key: "",
    openai_base_url: "https://api.openai.com/v1",
    openai_model: "gpt-4o-mini",
    ollama_base_url: "http://127.0.0.1:11434",
    ollama_model: "llama3.2",
    safety_preset: "safe",
    default_min_delay: 1.5,
    default_max_delay: 3.5,
    max_media_size_mb: 50,
    flood_wait_max_sleep: 300,
    webhook_secret: "",
    allow_private_webhooks: false,
  });

  const load = async () => {
    try {
      const s = await apiFetch<any>("/api/settings");
      setInfo(s);
      const snapshot = {
        ai_provider: s.ai_provider,
        gemini_model: s.gemini_model,
        groq_model: s.groq_model,
        openrouter_model: s.openrouter_model,
        cloudflare_model: s.cloudflare_model,
        prefer_local_ai: Boolean(s.prefer_local_ai),
        local_whisper_model: s.local_whisper_model || "small",
        openai_base_url: s.openai_base_url,
        openai_model: s.openai_model,
        ollama_base_url: s.ollama_base_url,
        ollama_model: s.ollama_model,
        safety_preset: s.safety_preset || "safe",
        default_min_delay: s.default_min_delay,
        default_max_delay: s.default_max_delay,
        max_media_size_mb: s.max_media_size_mb,
        flood_wait_max_sleep: s.flood_wait_max_sleep,
        allow_private_webhooks: Boolean(s.allow_private_webhooks),
      };
      setLoaded(snapshot);
      setForm((prev: any) => ({
        ...prev,
        ...snapshot,
        ai_provider: s.ai_provider,
        gemini_model: s.gemini_model,
        openai_base_url: s.openai_base_url,
        openai_model: s.openai_model,
        ollama_base_url: s.ollama_base_url,
        ollama_model: s.ollama_model,
        safety_preset: s.safety_preset || "safe",
        default_min_delay: s.default_min_delay,
        default_max_delay: s.default_max_delay,
        max_media_size_mb: s.max_media_size_mb,
        flood_wait_max_sleep: s.flood_wait_max_sleep,
        allow_private_webhooks: Boolean(s.allow_private_webhooks),
      }));
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handlePresetChange = (preset: string) => {
    const delays = SAFETY_PRESET_DELAYS[preset];
    setForm((prev: any) => ({
      ...prev,
      safety_preset: preset,
      ...(delays ? { default_min_delay: delays[0], default_max_delay: delays[1] } : {}),
    }));
  };

  const clearSecret = async (
    flagKey: "clear_gemini_api_key" | "clear_openai_api_key" | "clear_webhook_secret",
    label: string
  ) => {
    if (!confirm(t(lang, `${label} temizlensin mi?`, `Remove ${label}?`))) return;
    try {
      await apiFetch("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ updates: { [flagKey]: true } }),
      });
      notify(t(lang, `${label} temizlendi.`, `${label} removed.`));
      load();
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      // Send only what changed, so untouched defaults never get pinned in the database.
      const updates: Record<string, any> = {};
      for (const [k, v] of Object.entries(form)) {
        const isSecret = k.endsWith("_api_key") || k === "webhook_secret";
        if (isSecret ? String(v ?? "").trim() !== "" : loaded[k] !== v) updates[k] = v;
      }
      await apiFetch("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ updates }),
      });
      notify(t(lang, "Ayarlar kaydedildi.", "Settings saved."));
      setForm((p: any) => ({ ...p, gemini_api_key: "", openai_api_key: "", webhook_secret: "" }));
      load();
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const field = "w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-sky-500";
  const label = "block text-sm text-slate-400 mb-1";
  const clearBtn =
    "inline-flex items-center gap-1.5 text-sm border border-slate-700 hover:bg-slate-800 text-rose-400 px-3 py-2 rounded-xl cursor-pointer shrink-0";

  return (
    <form onSubmit={save} className="max-w-3xl space-y-10 pb-6">
      <section className="space-y-4">
        <div>
          <h3 className="text-lg font-semibold text-white">{t(lang, "Yapay zekâ", "AI")}</h3>
        </div>
        <AiKeySetup lang={lang} onSaved={load} notify={notify} />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
          <div>
            <label className={label}>{t(lang, "Hangi servis kullanılsın", "Provider")}</label>
            <select
              value={form.ai_provider}
              onChange={(e) => setForm({ ...form, ai_provider: e.target.value })}
              className={field}
            >
              <option value="auto">{t(lang, "Otomatik: hazır olanı kullan, biri dolunca sıradakine geç", "Automatic: use whichever is set up, move on when one hits its limit")}</option>
              <option value="gemini">{t(lang, "Önce Google Gemini", "Google Gemini first")}</option>
              <option value="groq">{t(lang, "Önce Groq", "Groq first")}</option>
              <option value="openrouter">{t(lang, "Önce OpenRouter", "OpenRouter first")}</option>
              <option value="cloudflare">{t(lang, "Önce Cloudflare Workers AI", "Cloudflare Workers AI first")}</option>
              <option value="openai">{t(lang, "Önce OpenAI veya uyumlu servis", "OpenAI or a compatible service first")}</option>
              <option value="ollama">{t(lang, "Önce Ollama (yerel)", "Ollama (local) first")}</option>
            </select>
          </div>
          <div>
            <label className={label}>{t(lang, "Yerel ses dökümü modeli", "Local transcription model")}</label>
            <select
              value={form.local_whisper_model}
              onChange={(e) => setForm({ ...form, local_whisper_model: e.target.value })}
              className={field}
            >
              <option value="base">{t(lang, "base: hızlı, Türkçede zayıf", "base: fast, weak on Turkish")}</option>
              <option value="small">{t(lang, "small: dengeli (önerilen)", "small: balanced (recommended)")}</option>
              <option value="medium">{t(lang, "medium: daha doğru, yavaş", "medium: more accurate, slower")}</option>
              <option value="large-v3-turbo">{t(lang, "large-v3-turbo: en doğru, en yavaş", "large-v3-turbo: most accurate, slowest")}</option>
            </select>
          </div>
          <label className="md:col-span-2 flex items-start gap-2.5 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={!!form.prefer_local_ai}
              onChange={(e) => setForm({ ...form, prefer_local_ai: e.target.checked })}
              className="mt-1"
            />
            <span>
              {t(lang, "Yerel motorları önce kullan", "Prefer local engines")}
              <span className="block text-slate-500">{t(lang, "Kapalıysa ses, görsel ve arama için önce bulut anahtarı denenir.", "When off, audio, image and search tasks try a cloud key first.")}</span>
            </span>
          </label>
          <div>
            <label className={label}>{t(lang, "Gemini modeli", "Gemini model")}</label>
            <input value={form.gemini_model} onChange={(e) => setForm({ ...form, gemini_model: e.target.value })} className={field} />
          </div>
          <div>
            <label className={label}>{t(lang, "Groq modeli", "Groq model")}</label>
            <input value={form.groq_model} onChange={(e) => setForm({ ...form, groq_model: e.target.value })} className={field} />
          </div>
          <div>
            <label className={label}>{t(lang, "OpenRouter modeli", "OpenRouter model")}</label>
            <input value={form.openrouter_model} onChange={(e) => setForm({ ...form, openrouter_model: e.target.value })} className={field} />
          </div>
          <div>
            <label className={label}>{t(lang, "Cloudflare modeli", "Cloudflare model")}</label>
            <input value={form.cloudflare_model} onChange={(e) => setForm({ ...form, cloudflare_model: e.target.value })} className={field} />
          </div>
          <div>
            <label className={label}>{t(lang, "OpenAI uyumlu servis adresi", "OpenAI-compatible base URL")}</label>
            <input
              value={form.openai_base_url}
              onChange={(e) => setForm({ ...form, openai_base_url: e.target.value })}
              className={field}
            />
          </div>
          <div>
            <label className={label}>{t(lang, "OpenAI modeli", "OpenAI model")}</label>
            <input
              value={form.openai_model}
              onChange={(e) => setForm({ ...form, openai_model: e.target.value })}
              className={field}
            />
          </div>
          <div className="md:col-span-2">
            <label className={label}>
              {t(lang, "OpenAI API anahtarı", "OpenAI API key")}{" "}
              <span className={info?.openai_api_key_set ? "text-emerald-400" : "text-slate-500"}>
                {info?.openai_api_key_set
                  ? `(${t(lang, "kayıtlı", "saved")}${info.openai_api_key_masked ? `: ${info.openai_api_key_masked}` : ""})`
                  : t(lang, "(girilmedi)", "(not set)")}
              </span>
            </label>
            <div className="flex gap-2">
              <input
                type="password"
                value={form.openai_api_key}
                onChange={(e) => setForm({ ...form, openai_api_key: e.target.value })}
                placeholder="sk-..."
                className={`flex-1 min-w-0 ${field}`}
              />
              {info?.openai_api_key_set && (
                <button
                  type="button"
                  onClick={() => clearSecret("clear_openai_api_key", t(lang, "OpenAI API anahtarı", "OpenAI API key"))}
                  className={clearBtn}
                >
                  <Trash2 className="w-3.5 h-3.5" /> {t(lang, "Anahtarı sil", "Remove key")}
                </button>
              )}
            </div>
          </div>
          <div>
            <label className={label}>{t(lang, "Ollama adresi", "Ollama URL")}</label>
            <input
              value={form.ollama_base_url}
              onChange={(e) => setForm({ ...form, ollama_base_url: e.target.value })}
              className={field}
            />
          </div>
          <div>
            <label className={label}>{t(lang, "Ollama modeli", "Ollama model")}</label>
            <input
              value={form.ollama_model}
              onChange={(e) => setForm({ ...form, ollama_model: e.target.value })}
              className={field}
            />
          </div>
        </div>
      </section>

      <section className="space-y-4 border-t border-slate-800 pt-8">
        <div>
          <h3 className="text-lg font-semibold text-white">{t(lang, "Hız, medya ve webhook güvenliği", "Speed, media and webhook security")}</h3>
          <p className="mt-1 text-sm text-slate-400">{t(lang, "Telegram'dan mesaj çekerken ne kadar beklenileceğini ve hangi medyanın indirileceğini belirler.", "Controls the delay between Telegram requests and which media gets downloaded.")}</p>
        </div>

        {/* Safety preset selector */}
        <div className="text-sm">
          <label className={label}>{t(lang, "Hız ön ayarı", "Speed preset")}</label>
          <select
            value={form.safety_preset}
            onChange={(e) => handlePresetChange(e.target.value)}
            className={field}
          >
            <option value="safe">{t(lang, "Güvenli: istekler arası 1,5 – 3,5 sn (önerilen, hesap kısıtlanma riski düşük)", "Safe: 1.5–3.5 s between requests (recommended, low risk of limits)")}</option>
            <option value="balanced">{t(lang, "Dengeli: istekler arası 0,8 – 2,0 sn", "Balanced: 0.8–2.0 s between requests")}</option>
            <option value="fast">{t(lang, "Hızlı: istekler arası 0,4 – 1,2 sn (Telegram bekletme riski yüksek)", "Fast: 0.4–1.2 s between requests (high FloodWait risk)")}</option>
          </select>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
          <div>
            <label className={label}>{t(lang, "En kısa bekleme (sn)", "Min delay (s)")}</label>
            <input
              type="number"
              min={0}
              step="0.1"
              value={form.default_min_delay}
              onChange={(e) => setForm({ ...form, default_min_delay: Number(e.target.value) })}
              className={`${field}`}
            />
          </div>
          <div>
            <label className={label}>{t(lang, "En uzun bekleme (sn)", "Max delay (s)")}</label>
            <input
              type="number"
              min={0}
              step="0.1"
              value={form.default_max_delay}
              onChange={(e) => setForm({ ...form, default_max_delay: Number(e.target.value) })}
              className={`${field}`}
            />
          </div>
          <div>
            <label className={label}>{t(lang, "En büyük medya (MB)", "Max media size (MB)")}</label>
            <input
              type="number"
              min={1}
              max={2000}
              value={form.max_media_size_mb}
              onChange={(e) => setForm({ ...form, max_media_size_mb: Number(e.target.value) })}
              className={`${field}`}
            />
          </div>
          <div>
            <label className={label}>{t(lang, "Telegram bekletmesinde üst sınır (sn)", "Longest FloodWait to sleep through (s)")}</label>
            <input
              type="number"
              min={10}
              max={86400}
              value={form.flood_wait_max_sleep}
              onChange={(e) => setForm({ ...form, flood_wait_max_sleep: Number(e.target.value) })}
              className={`${field}`}
            />
          </div>
        </div>

        <div className="text-sm">
          <label className={label}>
            {t(lang, "Webhook imza anahtarı", "Webhook signing secret")}{" "}
            <span className={info?.webhook_secret_set ? "text-emerald-400" : "text-slate-500"}>
              {info?.webhook_secret_set ? t(lang, "(kayıtlı)", "(saved)") : t(lang, "(isteğe bağlı)", "(optional)")}
            </span>
          </label>
          <div className="flex gap-2">
            <input
              type="password"
              value={form.webhook_secret}
              onChange={(e) => setForm({ ...form, webhook_secret: e.target.value })}
              placeholder={t(lang, "Webhook isteklerini imzalamak için gizli anahtar (X-TGScrape-Signature)", "Secret used to sign webhook requests (X-TGScrape-Signature)")}
              className={`flex-1 min-w-0 ${field}`}
            />
            {info?.webhook_secret_set && (
              <button
                type="button"
                onClick={() => clearSecret("clear_webhook_secret", t(lang, "Webhook imza anahtarı", "Webhook signing secret"))}
                className={clearBtn}
              >
                <Trash2 className="w-3.5 h-3.5" /> {t(lang, "Anahtarı sil", "Remove key")}
              </button>
            )}
          </div>
        </div>

        <label className="flex items-start gap-2.5 text-sm text-slate-300 pt-1 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(form.allow_private_webhooks)}
            onChange={(e) => setForm({ ...form, allow_private_webhooks: e.target.checked })}
            className="accent-amber-500 mt-1"
          />
          <span>
            {t(
              lang,
              "Yerel ağdaki ve localhost webhook adreslerine izin ver. Yerel n8n veya ev ağındaki servisler için gerekir; açınca özel IP adreslerine istek gönderilebilir.",
              "Allow webhook URLs on localhost and the local network. Needed for a local n8n or home-network services; when on, requests can go to private IP addresses."
            )}
          </span>
        </label>

        {info && (
          <div className="text-sm text-slate-500 pt-4 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <span>
              {t(lang, "Veritabanı", "Database")}: <code className="text-slate-300 break-all">{info.db_path}</code>{" "}
              <span className="">({formatBytes(info.db_size_bytes)})</span>
            </span>
            <span className={`inline-flex items-center gap-1.5 ${info.auth_required ? "text-emerald-400" : "text-slate-400"}`}>
              <Lock className="w-3.5 h-3.5" /> {t(lang, "API erişim koruması", "API token protection")}: {info.auth_required ? t(lang, "açık", "on") : t(lang, "kapalı", "off")}
            </span>
          </div>
        )}
      </section>

      <button className="inline-flex items-center gap-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-6 py-2.5 rounded-xl cursor-pointer">
        <Save className="w-4 h-4" /> {t(lang, "Ayarları kaydet", "Save settings")}
      </button>
    </form>
  );
}
