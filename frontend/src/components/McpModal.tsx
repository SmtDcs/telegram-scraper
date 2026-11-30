import React, { useEffect, useState } from "react";
import { Check, Copy, X } from "lucide-react";
import { apiFetch, SetupInfo } from "../api";
import { Lang, t } from "../i18n";

interface Props {
  open: boolean;
  onClose: () => void;
  lang: Lang;
  notify: (msg: string, tone?: "ok" | "err") => void;
}

export default function McpModal({ open, onClose, lang, notify }: Props) {
  const [info, setInfo] = useState<SetupInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<"claude" | "cursor" | "uvx">("claude");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    apiFetch<SetupInfo>("/api/setup/info")
      .then((res) => setInfo(res))
      .catch((err) => notify(err.message, "err"))
      .finally(() => setLoading(false));
  }, [open, notify]);

  if (!open) return null;

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      notify(t(lang, "Kopyalandı.", "Copied to clipboard."));
      setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 2000);
    } catch {
      notify(t(lang, "Kopyalanamadı. Metni elle seçip kopyala.", "Copy failed. Select the text and copy it by hand."), "err");
    }
  };

  const claudeCmd = info?.mcp_configs?.claude_code_cli || "";
  const mcpJson = info?.mcp_configs?.mcp_json
    ? JSON.stringify(info.mcp_configs.mcp_json, null, 2)
    : "";
  const uvxJson = info?.mcp_configs?.uvx_zero_clone
    ? JSON.stringify(info.mcp_configs.uvx_zero_clone, null, 2)
    : "";

  const currentText = tab === "claude" ? claudeCmd : tab === "cursor" ? mcpJson : uvxJson;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-2xl w-full p-6 space-y-4 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div>
              <h3 className="text-lg font-semibold text-white">
                {t(lang, "Yapay zekâ ajanına bağla (MCP)", "Connect an AI agent (MCP)")}
              </h3>
              <p className="mt-1 text-sm text-slate-400">
                {t(
                  lang,
                  "Aşağıdakini kopyalayıp Claude Code, Cursor, Codex veya Antigravity'ye yapıştır. Ajanın 25 aracı kullanarak Telegram kanallarını arşivleyebilir; AI işlerini de anahtar olmadan kendisi yapabilir.",
                  "Copy the snippet below into Claude Code, Cursor, Codex or Antigravity. Your agent can then archive Telegram channels using 25 tools, and do the AI work itself with no key."
                )}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 rounded-lg cursor-pointer"
            aria-label={t(lang, "Kapat", "Close")}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Selector Tabs */}
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setTab("claude")}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer border transition ${
              tab === "claude"
                ? "bg-sky-500/15 border-sky-500/40 text-sky-300"
                : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
            }`}
          >
            {t(lang, "Claude Code (tek komut)", "Claude Code (one command)")}
          </button>
          <button
            onClick={() => setTab("cursor")}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer border transition ${
              tab === "cursor"
                ? "bg-sky-500/15 border-sky-500/40 text-sky-300"
                : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
            }`}
          >
            Cursor, Windsurf, Antigravity (.mcp.json)
          </button>
          <button
            onClick={() => setTab("uvx")}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer border transition ${
              tab === "uvx"
                ? "bg-sky-500/15 border-sky-500/40 text-sky-300"
                : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
            }`}
          >
            {t(lang, "uvx (kurulumsuz)", "uvx (no install)")}
          </button>
        </div>

        {/* Snippet Box */}
        <div className="relative bg-slate-950 border border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm text-slate-400">
              {tab === "claude"
                ? t(lang, "Terminal komutu", "Terminal command")
                : t(lang, "MCP ayar dosyası (JSON)", "MCP config file (JSON)")}
            </span>
            <button
              disabled={loading || !currentText}
              onClick={() => copyText(tab, currentText)}
              className="inline-flex items-center gap-1.5 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs px-3 py-1.5 rounded-lg cursor-pointer disabled:opacity-40"
            >
              {copiedKey === tab ? (
                <>
                  <Check className="w-3.5 h-3.5" /> {t(lang, "Kopyalandı", "Copied")}
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" /> {t(lang, "Kopyala", "Copy")}
                </>
              )}
            </button>
          </div>
          <pre className="text-xs text-emerald-300 font-mono overflow-x-auto whitespace-pre-wrap break-all leading-relaxed">
            {loading ? t(lang, "Hazırlanıyor", "Loading") : currentText}
          </pre>
        </div>

        <div className="text-sm text-slate-400 border-t border-slate-800 pt-3">
          <div className="font-medium text-slate-200">
            {t(lang, "Bağlandıktan sonra ajana şunları sorabilirsin:", "After connecting, you can ask your agent:")}
          </div>
          <ul className="mt-1.5 space-y-1">
            <li>{t(lang, "\"@durov kanalının son 100 mesajını arşivle ve özetle\"", "\"Archive the last 100 messages from @durov and summarise them\"")}</li>
            <li>{t(lang, "\"Benzer Telegram kanallarını bul ve etkileşim oranlarını göster\"", "\"Find similar Telegram channels and show their engagement rates\"")}</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
