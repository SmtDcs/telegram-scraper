import React, { useEffect, useState } from "react";
import { Lock, Save, Shield, Trash2 } from "lucide-react";
import { apiFetch, formatBytes } from "../api";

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
  const [form, setForm] = useState<any>({
    ai_provider: "gemini",
    gemini_api_key: "",
    gemini_model: "gemini-4-hydrogen",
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
      setForm((prev: any) => ({
        ...prev,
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
      await apiFetch("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ updates: form }),
      });
      notify("Ayarlar kaydedildi!");
      setForm((p: any) => ({ ...p, gemini_api_key: "", openai_api_key: "", webhook_secret: "" }));
      load();
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  return (
    <form onSubmit={save} className="max-w-3xl space-y-6">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <h3 className="font-semibold text-white">Yapay Zekâ Sağlayıcı Ayarları</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Varsayılan Sağlayıcı</label>
            <select
              value={form.ai_provider}
              onChange={(e) => setForm({ ...form, ai_provider: e.target.value })}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            >
              <option value="gemini">Google Gemini (Interactions API)</option>
              <option value="openai">OpenAI / Uyumlu (DeepSeek, OpenRouter...)</option>
              <option value="ollama">Ollama (Yerel / Ücretsiz)</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Gemini Modeli</label>
            <input
              value={form.gemini_model}
              onChange={(e) => setForm({ ...form, gemini_model: e.target.value })}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs text-slate-400 mb-1">
              Gemini API Key {info?.gemini_api_key_set ? `(kayıtlı: ${info.gemini_api_key_masked})` : "(ayarlanmadı)"}
            </label>
            <div className="flex gap-2">
              <input
                type="password"
                value={form.gemini_api_key}
                onChange={(e) => setForm({ ...form, gemini_api_key: e.target.value })}
                placeholder="Değiştirmek için yeni anahtar gir (boş bırakırsan mevcut korunur)"
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
              />
              {info?.gemini_api_key_set && (
                <button
                  type="button"
                  onClick={() => clearSecret("clear_gemini_api_key", "Gemini API Key")}
                  className="inline-flex items-center gap-1 text-xs bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 px-3 py-2 rounded-xl cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Temizle
                </button>
              )}
            </div>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">OpenAI-Uyumlu Base URL</label>
            <input
              value={form.openai_base_url}
              onChange={(e) => setForm({ ...form, openai_base_url: e.target.value })}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">OpenAI Modeli</label>
            <input
              value={form.openai_model}
              onChange={(e) => setForm({ ...form, openai_model: e.target.value })}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs text-slate-400 mb-1">
              OpenAI API Key{" "}
              {info?.openai_api_key_set
                ? `(kayıtlı${info.openai_api_key_masked ? `: ${info.openai_api_key_masked}` : ""})`
                : "(ayarlanmadı)"}
            </label>
            <div className="flex gap-2">
              <input
                type="password"
                value={form.openai_api_key}
                onChange={(e) => setForm({ ...form, openai_api_key: e.target.value })}
                placeholder="sk-..."
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
              />
              {info?.openai_api_key_set && (
                <button
                  type="button"
                  onClick={() => clearSecret("clear_openai_api_key", "OpenAI API Key")}
                  className="inline-flex items-center gap-1 text-xs bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 px-3 py-2 rounded-xl cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Temizle
                </button>
              )}
            </div>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Ollama URL</label>
            <input
              value={form.ollama_base_url}
              onChange={(e) => setForm({ ...form, ollama_base_url: e.target.value })}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Ollama Model</label>
            <input
              value={form.ollama_model}
              onChange={(e) => setForm({ ...form, ollama_model: e.target.value })}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <h3 className="font-semibold text-white flex items-center gap-2">
          <Shield className="w-4 h-4 text-emerald-400" /> Hız Sınırı, Medya & Güvenlik
        </h3>

        {/* Safety Preset Selector */}
        <div>
          <label className="block text-xs text-slate-400 mb-1">Güvenlik / Hız Ön Ayarı</label>
          <select
            value={form.safety_preset}
            onChange={(e) => handlePresetChange(e.target.value)}
            className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
          >
            <option value="safe">Güvenli (safe) — 1.5 – 3.5 sn gecikme (Önerilen, düşük ban riski)</option>
            <option value="balanced">Dengeli (balanced) — 0.8 – 2.0 sn gecikme</option>
            <option value="fast">Hızlı (fast) — 0.4 – 1.2 sn gecikme (Daha yüksek FloodWait riski)</option>
          </select>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Min Gecikme (sn)</label>
            <input
              type="number"
              min={0}
              step="0.1"
              value={form.default_min_delay}
              onChange={(e) => setForm({ ...form, default_min_delay: Number(e.target.value) })}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Max Gecikme (sn)</label>
            <input
              type="number"
              min={0}
              step="0.1"
              value={form.default_max_delay}
              onChange={(e) => setForm({ ...form, default_max_delay: Number(e.target.value) })}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Max Medya (MB)</label>
            <input
              type="number"
              min={1}
              max={2000}
              value={form.max_media_size_mb}
              onChange={(e) => setForm({ ...form, max_media_size_mb: Number(e.target.value) })}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">FloodWait Tavan (sn)</label>
            <input
              type="number"
              min={10}
              max={86400}
              value={form.flood_wait_max_sleep}
              onChange={(e) => setForm({ ...form, flood_wait_max_sleep: Number(e.target.value) })}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs text-slate-400 mb-1">
            Webhook HMAC İmza Anahtarı {info?.webhook_secret_set ? "(kayıtlı)" : "(opsiyonel)"}
          </label>
          <div className="flex gap-2">
            <input
              type="password"
              value={form.webhook_secret}
              onChange={(e) => setForm({ ...form, webhook_secret: e.target.value })}
              placeholder="X-TGScrape-Signature başlığı için gizli anahtar"
              className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
            />
            {info?.webhook_secret_set && (
              <button
                type="button"
                onClick={() => clearSecret("clear_webhook_secret", "Webhook Secret")}
                className="inline-flex items-center gap-1 text-xs bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 px-3 py-2 rounded-xl cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" /> Temizle
              </button>
            )}
          </div>
        </div>

        <label className="flex items-start gap-2.5 text-xs text-slate-300 pt-1 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(form.allow_private_webhooks)}
            onChange={(e) => setForm({ ...form, allow_private_webhooks: e.target.checked })}
            className="accent-amber-500 mt-0.5"
          />
          <span>
            Özel ağ / localhost webhook adreslerine izin ver (<code className="text-amber-300">allow_private_webhooks</code>
            ) — yerel n8n veya LAN servisleri için SSRF korumasını özel IP'lerde gevşetir.
          </span>
        </label>

        {info && (
          <div className="text-xs text-slate-500 pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <span>
              SQLite Veritabanı: <code className="text-slate-300">{info.db_path}</code> ({formatBytes(info.db_size_bytes)})
            </span>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full ${
                info.auth_required ? "bg-emerald-500/15 text-emerald-300" : "bg-slate-800 text-slate-400"
              }`}
            >
              <Lock className="w-3 h-3" /> API Token Koruması: {info.auth_required ? "Aktif" : "Kapalı"}
            </span>
          </div>
        )}
      </div>

      <button className="inline-flex items-center gap-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-6 py-2.5 rounded-xl cursor-pointer">
        <Save className="w-4 h-4" /> Ayarları Kaydet
      </button>
    </form>
  );
}
