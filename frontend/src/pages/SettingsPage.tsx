import React, { useEffect, useState } from "react";
import { Lock, Save, Trash2 } from "lucide-react";
import { apiFetch, formatBytes } from "../api";
import { AiKeySetup } from "../components/CredentialSetup";

interface Props {
  notify: (msg: string, tone?: "ok" | "err") => void;
}

const SAFETY_PRESET_DELAYS: Record<string, [number, number]> = {
  safe: [1.5, 3.5],
  balanced: [0.8, 2.0],
  fast: [0.4, 1.2],
};

export default function SettingsPage({ notify }: Props) {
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
    if (!confirm(`${label} temizlensin mi?`)) return;
    try {
      await apiFetch("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ updates: { [flagKey]: true } }),
      });
      notify(`${label} temizlendi.`);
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
      notify("Ayarlar kaydedildi.");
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
          <h3 className="text-lg font-semibold text-white">Yapay zekâ</h3>
        </div>
        <AiKeySetup onSaved={load} notify={notify} />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
          <div>
            <label className={label}>Hangi servis kullanılsın</label>
            <select
              value={form.ai_provider}
              onChange={(e) => setForm({ ...form, ai_provider: e.target.value })}
              className={field}
            >
              <option value="auto">Otomatik: hazır olanı kullan, biri dolunca sıradakine geç</option>
              <option value="gemini">Önce Google Gemini</option>
              <option value="groq">Önce Groq</option>
              <option value="openrouter">Önce OpenRouter</option>
              <option value="cloudflare">Önce Cloudflare Workers AI</option>
              <option value="openai">Önce OpenAI veya uyumlu servis</option>
              <option value="ollama">Önce Ollama (yerel)</option>
            </select>
          </div>
          <div>
            <label className={label}>Yerel ses dökümü modeli</label>
            <select
              value={form.local_whisper_model}
              onChange={(e) => setForm({ ...form, local_whisper_model: e.target.value })}
              className={field}
            >
              <option value="base">base: hızlı, Türkçede zayıf</option>
              <option value="small">small: dengeli (önerilen)</option>
              <option value="medium">medium: daha doğru, yavaş</option>
              <option value="large-v3-turbo">large-v3-turbo: en doğru, en yavaş</option>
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
              Yerel motorları önce kullan
              <span className="block text-slate-500">Kapalıysa ses, görsel ve arama için önce bulut anahtarı denenir.</span>
            </span>
          </label>
          <div>
            <label className={label}>Gemini modeli</label>
            <input value={form.gemini_model} onChange={(e) => setForm({ ...form, gemini_model: e.target.value })} className={field} />
          </div>
          <div>
            <label className={label}>Groq modeli</label>
            <input value={form.groq_model} onChange={(e) => setForm({ ...form, groq_model: e.target.value })} className={field} />
          </div>
          <div>
            <label className={label}>OpenRouter modeli</label>
            <input value={form.openrouter_model} onChange={(e) => setForm({ ...form, openrouter_model: e.target.value })} className={field} />
          </div>
          <div>
            <label className={label}>Cloudflare modeli</label>
            <input value={form.cloudflare_model} onChange={(e) => setForm({ ...form, cloudflare_model: e.target.value })} className={field} />
          </div>
          <div>
            <label className={label}>OpenAI uyumlu servis adresi</label>
            <input
              value={form.openai_base_url}
              onChange={(e) => setForm({ ...form, openai_base_url: e.target.value })}
              className={field}
            />
          </div>
          <div>
            <label className={label}>OpenAI modeli</label>
            <input
              value={form.openai_model}
              onChange={(e) => setForm({ ...form, openai_model: e.target.value })}
              className={field}
            />
          </div>
          <div className="md:col-span-2">
            <label className={label}>
              OpenAI API anahtarı{" "}
              <span className={info?.openai_api_key_set ? "text-emerald-400" : "text-slate-500"}>
                {info?.openai_api_key_set
                  ? `(kayıtlı${info.openai_api_key_masked ? `: ${info.openai_api_key_masked}` : ""})`
                  : "(girilmedi)"}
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
                  onClick={() => clearSecret("clear_openai_api_key", "OpenAI API anahtarı")}
                  className={clearBtn}
                >
                  <Trash2 className="w-3.5 h-3.5" /> Anahtarı sil
                </button>
              )}
            </div>
          </div>
          <div>
            <label className={label}>Ollama adresi</label>
            <input
              value={form.ollama_base_url}
              onChange={(e) => setForm({ ...form, ollama_base_url: e.target.value })}
              className={field}
            />
          </div>
          <div>
            <label className={label}>Ollama modeli</label>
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
          <h3 className="text-lg font-semibold text-white">Hız, medya ve webhook güvenliği</h3>
          <p className="mt-1 text-sm text-slate-400">Telegram'dan mesaj çekerken ne kadar beklenileceğini ve hangi medyanın indirileceğini belirler.</p>
        </div>

        {/* Safety preset selector */}
        <div className="text-sm">
          <label className={label}>Hız ön ayarı</label>
          <select
            value={form.safety_preset}
            onChange={(e) => handlePresetChange(e.target.value)}
            className={field}
          >
            <option value="safe">Güvenli: istekler arası 1,5 – 3,5 sn (önerilen, hesap kısıtlanma riski düşük)</option>
            <option value="balanced">Dengeli: istekler arası 0,8 – 2,0 sn</option>
            <option value="fast">Hızlı: istekler arası 0,4 – 1,2 sn (Telegram bekletme riski yüksek)</option>
          </select>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
          <div>
            <label className={label}>En kısa bekleme (sn)</label>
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
            <label className={label}>En uzun bekleme (sn)</label>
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
            <label className={label}>En büyük medya (MB)</label>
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
            <label className={label}>Telegram bekletmesinde üst sınır (sn)</label>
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
            Webhook imza anahtarı{" "}
            <span className={info?.webhook_secret_set ? "text-emerald-400" : "text-slate-500"}>
              {info?.webhook_secret_set ? "(kayıtlı)" : "(isteğe bağlı)"}
            </span>
          </label>
          <div className="flex gap-2">
            <input
              type="password"
              value={form.webhook_secret}
              onChange={(e) => setForm({ ...form, webhook_secret: e.target.value })}
              placeholder="Webhook isteklerini imzalamak için gizli anahtar (X-TGScrape-Signature)"
              className={`flex-1 min-w-0 ${field}`}
            />
            {info?.webhook_secret_set && (
              <button
                type="button"
                onClick={() => clearSecret("clear_webhook_secret", "Webhook imza anahtarı")}
                className={clearBtn}
              >
                <Trash2 className="w-3.5 h-3.5" /> Anahtarı sil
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
            Yerel ağdaki ve localhost webhook adreslerine izin ver. Yerel n8n veya ev ağındaki servisler için gerekir; açınca özel IP adreslerine
            istek gönderilebilir.
          </span>
        </label>

        {info && (
          <div className="text-sm text-slate-500 pt-4 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <span>
              Veritabanı: <code className="text-slate-300 break-all">{info.db_path}</code>{" "}
              <span className="">({formatBytes(info.db_size_bytes)})</span>
            </span>
            <span className={`inline-flex items-center gap-1.5 ${info.auth_required ? "text-emerald-400" : "text-slate-400"}`}>
              <Lock className="w-3.5 h-3.5" /> API erişim koruması: {info.auth_required ? "açık" : "kapalı"}
            </span>
          </div>
        )}
      </section>

      <button className="inline-flex items-center gap-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-6 py-2.5 rounded-xl cursor-pointer">
        <Save className="w-4 h-4" /> Ayarları kaydet
      </button>
    </form>
  );
}
