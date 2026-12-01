import React, { useEffect, useState } from "react";
import { CheckCheck, Play, Power, Send, Square, Trash2 } from "lucide-react";
import { AlertItem, AlertRuleItem, apiFetch, ChatItem, formatDate } from "../api";
import { Lang, t } from "../i18n";

interface Props {
  liveEvents: any[];
  alertEventCounter: number;
  notify: (msg: string, tone?: "ok" | "err") => void;
  lang?: Lang;
}

/** Highlight the rule's matched word inside the alert excerpt. */
function markTerm(text: string, term?: string | null): React.ReactNode {
  const clean = (term || "").replace(/^(keyword|regex|rule):/, "").trim();
  if (!clean || !text) return text;
  const idx = text.toLocaleLowerCase("tr").indexOf(clean.toLocaleLowerCase("tr"));
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark>{text.slice(idx, idx + clean.length)}</mark>
      {text.slice(idx + clean.length)}
    </>
  );
}

export default function LiveAlertsPage({ liveEvents, alertEventCounter, notify, lang = "tr" }: Props) {
  const [liveStatus, setLiveStatus] = useState<{ active: boolean; attached_accounts: number; listen_all_chats: boolean }>({
    active: false,
    attached_accounts: 0,
    listen_all_chats: false,
  });
  const [listenAll, setListenAll] = useState(false);
  const [rules, setRules] = useState<AlertRuleItem[]>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [chats, setChats] = useState<ChatItem[]>([]);

  const [ruleForm, setRuleForm] = useState({
    name: "",
    keywords: "",
    regex_pattern: "",
    sender_filter: "",
    media_only: false,
    min_views: 0,
    chat_ids: [] as number[],
    webhook_url: "",
    webhook_format: "discord",
    forward_to_chat: "",
  });

  const load = async () => {
    try {
      const [st, rl, al, ch] = await Promise.all([
        apiFetch<any>("/api/live/status"),
        apiFetch<AlertRuleItem[]>("/api/rules"),
        apiFetch<AlertItem[]>("/api/alerts?limit=80"),
        apiFetch<ChatItem[]>("/api/chats"),
      ]);
      setLiveStatus(st);
      setListenAll(!!st.listen_all_chats);
      setRules(rl);
      setAlerts(al);
      setChats(ch);
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  useEffect(() => {
    load();
  }, [alertEventCounter]);

  const toggleLive = async () => {
    try {
      if (liveStatus.active) {
        setLiveStatus(await apiFetch("/api/live/stop", { method: "POST" }));
        notify(t(lang, "Canlı izleme durduruldu.", "Live monitor stopped."));
      } else {
        const res = await apiFetch<any>("/api/live/start", {
          method: "POST",
          body: JSON.stringify({ listen_all_chats: listenAll }),
        });
        setLiveStatus(res);
        notify(t(lang, `Canlı izleme başlatıldı, ${res.attached_accounts} hesap dinliyor.`, `Live monitor started on ${res.attached_accounts} account(s).`));
      }
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  const toggleChatScope = (cid: number) => {
    setRuleForm((prev) => ({
      ...prev,
      chat_ids: prev.chat_ids.includes(cid) ? prev.chat_ids.filter((id) => id !== cid) : [...prev.chat_ids, cid],
    }));
  };

  const createRule = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch("/api/rules", {
        method: "POST",
        body: JSON.stringify({
          name: ruleForm.name,
          chat_ids: ruleForm.chat_ids,
          keywords: ruleForm.keywords
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          regex_pattern: ruleForm.regex_pattern,
          sender_filter: ruleForm.sender_filter,
          media_only: ruleForm.media_only,
          min_views: Number(ruleForm.min_views) || 0,
          webhook_url: ruleForm.webhook_url,
          webhook_format: ruleForm.webhook_format,
          forward_to_chat: ruleForm.forward_to_chat,
        }),
      });
      notify(t(lang, "Alarm kuralı eklendi.", "Alert rule added."));
      setRuleForm({
        name: "",
        keywords: "",
        regex_pattern: "",
        sender_filter: "",
        media_only: false,
        min_views: 0,
        chat_ids: [],
        webhook_url: "",
        webhook_format: "discord",
        forward_to_chat: "",
      });
      load();
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const toggleRuleEnabled = async (r: AlertRuleItem) => {
    try {
      await apiFetch(`/api/rules/${r.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !r.enabled }),
      });
      notify(`${r.enabled ? t(lang, "Kural kapatıldı", "Rule off") : t(lang, "Kural açıldı", "Rule on")}: ${r.name}`);
      load();
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  const testWebhook = async () => {
    if (!ruleForm.webhook_url.trim()) return notify(t(lang, "Önce webhook adresini gir.", "Enter a webhook URL first."), "err");
    try {
      const res = await apiFetch<{ status: string }>("/api/rules/test-webhook", {
        method: "POST",
        body: JSON.stringify({ webhook_url: ruleForm.webhook_url, webhook_format: ruleForm.webhook_format }),
      });
      notify(`${t(lang, "Webhook testi", "Webhook test")}: ${res.status}`, res.status.startsWith("HTTP 2") ? "ok" : "err");
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  const eventLabel = (type: string) =>
    type === "message_deleted"
      ? { text: t(lang, "Silindi", "Deleted"), cls: "text-rose-400" }
      : type === "message_edited"
      ? { text: t(lang, "Düzenlendi", "Edited"), cls: "text-amber-400" }
      : type === "alert_triggered"
      ? { text: t(lang, "Alarm", "Alert"), cls: "text-fuchsia-400" }
      : { text: t(lang, "Yeni", "New"), cls: "text-emerald-400" };

  const INPUT = "bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-sky-500";

  return (
    <div className="space-y-10">
      {/* Live monitor control */}
      <section className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 border-b border-slate-800 pb-6">
        <div className="min-w-0 max-w-xl">
          <h2 className="text-lg font-semibold text-white">
            {t(lang, "Canlı izleme", "Live monitor")}{" "}
            <span className={`text-sm font-medium ${liveStatus.active ? "text-emerald-400" : "text-slate-500"}`}>
              {liveStatus.active ? t(lang, "açık", "on") : t(lang, "kapalı", "off")}
            </span>
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            {liveStatus.active
              ? t(
                  lang,
                  `${liveStatus.attached_accounts} bağlı hesap dinliyor. Yeni, düzenlenen ve silinen mesajlar kurallarla eşleştirilir.`,
                  `Listening on ${liveStatus.attached_accounts} connected account(s). New, edited and deleted messages are checked against your rules.`
                )
              : t(
                  lang,
                  "Başlatınca yeni, düzenlenen ve silinen mesajlar yakalanır ve kurallarla eşleştirilir.",
                  "Once started, it captures new, edited and deleted messages and runs them through your rules."
                )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <label className="flex items-center gap-2 text-sm text-slate-300">
            <input
              type="checkbox"
              checked={listenAll}
              onChange={(e) => setListenAll(e.target.checked)}
              disabled={liveStatus.active}
              className="accent-emerald-500"
            />
            {t(lang, "Katıldığım tüm sohbetleri dinle", "Listen to every chat I joined")}
          </label>
          <button
            onClick={toggleLive}
            className={`inline-flex items-center gap-2 font-semibold text-sm px-4 py-2.5 rounded-xl cursor-pointer ${
              liveStatus.active
                ? "bg-rose-500 hover:bg-rose-400 text-slate-950"
                : "bg-sky-500 hover:bg-sky-400 text-slate-950"
            }`}
          >
            {liveStatus.active ? (
              <>
                <Square className="w-4 h-4" /> {t(lang, "Durdur", "Stop")}
              </>
            ) : (
              <>
                <Play className="w-4 h-4" /> {t(lang, "Canlı izlemeyi başlat", "Start live monitor")}
              </>
            )}
          </button>
        </div>
      </section>

      {/* Live stream + alerts */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-x-10 gap-y-10">
        <section>
          <h3 className="text-lg font-semibold text-white mb-3">
            {t(lang, "Canlı akış", "Live feed")}{" "}
            <span className="text-sm font-normal text-slate-500">
              {liveEvents.length}
              {alertEventCounter > liveEvents.length ? ` · ${t(lang, "toplam", "total")} ${alertEventCounter}` : ""}
            </span>
          </h3>
          <div className="h-72 overflow-y-auto border-t border-slate-800">
            {liveEvents.length === 0 ? (
              <p className="pt-4 text-sm text-slate-500">
                {t(lang, "Canlı izlemeyi başlat; yeni, düzenlenen ve silinen mesajlar burada görünür.", "Start the live monitor to see new, edited and deleted messages here.")}
              </p>
            ) : (
              <ul className="divide-y divide-slate-800">
                {liveEvents.map((ev, idx) => {
                  const lbl = eventLabel(ev.type);
                  const body = ev.message?.text || ev.alert?.excerpt || (ev.msg_ids ? `${t(lang, "Silinen ID'ler", "Deleted IDs")}: ${ev.msg_ids.join(", ")}` : "");
                  return (
                    <li key={idx} className="py-2.5">
                      <div className="flex items-baseline gap-2 text-sm">
                        <span className={`shrink-0 text-xs font-medium ${lbl.cls}`}>{lbl.text}</span>
                        <span className="font-medium text-white truncate">{ev.chat_title || ev.alert?.chat_title || ev.chat_id}</span>
                      </div>
                      {body && <p className="archive-text !text-[14px] mt-1 line-clamp-2">{body}</p>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>

        <section>
          <div className="flex items-baseline justify-between gap-3 mb-3">
            <h3 className="text-lg font-semibold text-white">
              {t(lang, "Tetiklenen alarmlar", "Triggered alerts")}{" "}
              <span className="text-sm font-normal text-slate-500">{alerts.length}</span>
            </h3>
            <button
              onClick={async () => {
                await apiFetch("/api/alerts/mark-read", { method: "POST" });
                load();
              }}
              className="text-sm text-sky-400 hover:underline underline-offset-4 inline-flex items-center gap-1 cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5" /> {t(lang, "Hepsini okundu yap", "Mark all read")}
            </button>
          </div>
          <div className="h-72 overflow-y-auto border-t border-slate-800">
            {alerts.length === 0 ? (
              <p className="pt-4 text-sm text-slate-500">{t(lang, "Henüz alarm tetiklenmedi. Aşağıdan bir kural ekleyebilirsin.", "No alerts yet. Add a rule below.")}</p>
            ) : (
              <ul className="divide-y divide-slate-800">
                {alerts.map((a) => (
                  <li key={a.id} className={`py-3 ${a.is_read ? "opacity-70" : ""}`}>
                    <div className="flex items-baseline justify-between gap-3 text-sm">
                      <span className="font-medium text-rose-400 truncate">
                        {a.is_read ? "" : "● "}
                        {a.rule_name}
                      </span>
                      <span className="text-xs text-slate-500 shrink-0">{formatDate(a.created_at)}</span>
                    </div>
                    <p className="archive-text !text-[14px] mt-1">{markTerm(a.excerpt, a.matched_term)}</p>
                    <div className="text-xs text-slate-500 mt-1 flex justify-between gap-3">
                      <span className="truncate">
                        {a.chat_title} #{a.msg_id}
                      </span>
                      {a.webhook_status && <span className="shrink-0">Webhook: {a.webhook_status}</span>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      {/* Rule builder + rule list */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-x-10 gap-y-10 pb-6">
        <section>
          <h3 className="text-lg font-semibold text-white mb-3">{t(lang, "Yeni kural", "New rule")}</h3>
          <form onSubmit={createRule} className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
              <input
                required
                value={ruleForm.name}
                onChange={(e) => setRuleForm({ ...ruleForm, name: e.target.value })}
                placeholder={t(lang, "Kural adı (ör. BTC sinyali)", "Rule name (e.g. BTC signal)")}
                aria-label={t(lang, "Kural adı", "Rule name")}
                className={INPUT}
              />
              <input
                value={ruleForm.keywords}
                onChange={(e) => setRuleForm({ ...ruleForm, keywords: e.target.value })}
                placeholder={t(lang, "Anahtar kelimeler, virgülle (btc, listing, airdrop)", "Keywords, comma-separated (btc, listing, airdrop)")}
                aria-label={t(lang, "Anahtar kelimeler", "Keywords")}
                className={INPUT}
              />
              <input
                value={ruleForm.regex_pattern}
                onChange={(e) => setRuleForm({ ...ruleForm, regex_pattern: e.target.value })}
                placeholder={t(lang, "Regex (ör. \\$(BTC|ETH|SOL)\\b)", "Regex (e.g. \\$(BTC|ETH|SOL)\\b)")}
                aria-label="Regex"
                className={INPUT}
              />
              <input
                value={ruleForm.sender_filter}
                onChange={(e) => setRuleForm({ ...ruleForm, sender_filter: e.target.value })}
                placeholder={t(lang, "Gönderen (@kullanici veya isim)", "Sender (@username or name)")}
                aria-label={t(lang, "Gönderen", "Sender")}
                className={INPUT}
              />
              <input
                type="number"
                min={0}
                value={ruleForm.min_views || ""}
                onChange={(e) => setRuleForm({ ...ruleForm, min_views: Number(e.target.value) || 0 })}
                placeholder={t(lang, "En az görüntülenme (ör. 500)", "Minimum views (e.g. 500)")}
                aria-label={t(lang, "En az görüntülenme", "Minimum views")}
                className={`${INPUT}`}
              />
              <input
                value={ruleForm.forward_to_chat}
                onChange={(e) => setRuleForm({ ...ruleForm, forward_to_chat: e.target.value })}
                placeholder={t(lang, "Telegram'da ilet (me, @kanal veya ID)", "Forward on Telegram (me, @channel or ID)")}
                aria-label={t(lang, "Telegram'da ilet", "Forward on Telegram")}
                className={INPUT}
              />
              <input
                value={ruleForm.webhook_url}
                onChange={(e) => setRuleForm({ ...ruleForm, webhook_url: e.target.value })}
                placeholder={t(lang, "Webhook adresi (Discord, Slack, n8n)", "Webhook URL (Discord, Slack, n8n)")}
                aria-label={t(lang, "Webhook adresi", "Webhook URL")}
                className={INPUT}
              />
              <div className="flex gap-2">
                <select
                  value={ruleForm.webhook_format}
                  onChange={(e) => setRuleForm({ ...ruleForm, webhook_format: e.target.value })}
                  aria-label={t(lang, "Webhook biçimi", "Webhook format")}
                  className={`flex-1 min-w-0 ${INPUT}`}
                >
                  <option value="discord">Discord</option>
                  <option value="slack">Slack</option>
                  <option value="generic">JSON</option>
                </select>
                <button
                  type="button"
                  onClick={testWebhook}
                  className="px-3 py-2 text-sm border border-slate-700 hover:bg-slate-800 text-slate-200 rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" /> {t(lang, "Webhook'u dene", "Test webhook")}
                </button>
              </div>
            </div>

            {/* Chat scope multi-select */}
            {chats.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-sm text-slate-400">
                  <span>
                    {t(lang, "Hangi sohbetlerde çalışsın", "Chats to watch")}{" "}
                    <span className="text-slate-500">
                      {ruleForm.chat_ids.length > 0
                        ? `(${ruleForm.chat_ids.length} ${t(lang, "seçili", "selected")})`
                        : t(lang, "(boşsa izlenen tüm sohbetler)", "(empty means every monitored chat)")}
                    </span>
                  </span>
                  {ruleForm.chat_ids.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setRuleForm({ ...ruleForm, chat_ids: [] })}
                      className="text-sky-400 hover:underline underline-offset-4 cursor-pointer"
                    >
                      {t(lang, "Seçimi temizle", "Clear selection")}
                    </button>
                  )}
                </div>
                <div className="max-h-28 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950 p-2 flex flex-wrap gap-1.5">
                  {chats.map((c) => {
                    const active = ruleForm.chat_ids.includes(c.id);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => toggleChatScope(c.id)}
                        className={`text-xs px-2.5 py-1 rounded-lg border transition cursor-pointer ${
                          active
                            ? "bg-sky-500/20 border-sky-500 text-sky-300"
                            : "bg-slate-900 border-slate-800 text-slate-400 hover:text-white"
                        }`}
                      >
                        {c.title}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={ruleForm.media_only}
                  onChange={(e) => setRuleForm({ ...ruleForm, media_only: e.target.checked })}
                  className="accent-sky-500"
                />
                {t(lang, "Yalnız medyalı mesajlarda tetikle", "Only messages with media")}
              </label>
              <button className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-5 py-2 rounded-xl cursor-pointer">
                {t(lang, "Kuralı kaydet", "Save rule")}
              </button>
            </div>
          </form>
        </section>

        <section>
          <h3 className="text-lg font-semibold text-white mb-3">
            {t(lang, "Kayıtlı kurallar", "Saved rules")}{" "}
            <span className="text-sm font-normal text-slate-500">{rules.length}</span>
          </h3>
          <div className="max-h-96 overflow-y-auto border-t border-slate-800">
            {rules.length === 0 ? (
              <p className="pt-4 text-sm text-slate-500">{t(lang, "Henüz kural yok. Soldaki formdan ilk kuralını ekle.", "No rules yet. Create one with the form.")}</p>
            ) : (
              <ul className="divide-y divide-slate-800">
                {rules.map((r) => {
                  let kws: string[] = [];
                  let scopedIds: number[] = [];
                  try {
                    kws = JSON.parse(r.keywords_json || "[]");
                  } catch {}
                  try {
                    scopedIds = JSON.parse(r.chat_ids_json || "[]");
                  } catch {}
                  const enabled = Boolean(r.enabled);
                  return (
                    <li key={r.id} className={`py-3 flex items-start justify-between gap-3 ${enabled ? "" : "opacity-60"}`}>
                      <div className="min-w-0">
                        <div className="flex items-baseline gap-2">
                          <span className="font-medium text-white truncate">{r.name}</span>
                          <span className={`text-xs font-medium ${enabled ? "text-emerald-400" : "text-slate-500"}`}>
                            {enabled ? t(lang, "açık", "on") : t(lang, "kapalı", "off")}
                          </span>
                        </div>
                        <div className="text-sm text-slate-400 mt-1 break-words">
                          {kws.length ? `${t(lang, "Kelimeler", "Keywords")}: ${kws.join(", ")}` : ""}
                          {r.regex_pattern ? `${kws.length ? " · " : ""}Regex: /${r.regex_pattern}/` : ""}
                          {r.min_views > 0 ? ` · ${t(lang, `En az ${r.min_views} görüntülenme`, `${r.min_views}+ views`)}` : ""}
                          {scopedIds.length > 0 ? ` · ${scopedIds.length} ${t(lang, "sohbet", "chats")}` : ` · ${t(lang, "Tüm sohbetler", "All chats")}`}
                          {r.webhook_url ? ` · Webhook (${r.webhook_format})` : ""}
                          {r.forward_to_chat ? ` · ${t(lang, "Telegram'da ilet", "Forward to")}: ${r.forward_to_chat}` : ""}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => toggleRuleEnabled(r)}
                          title={enabled ? t(lang, "Kuralı kapat", "Turn rule off") : t(lang, "Kuralı aç", "Turn rule on")}
                          aria-label={enabled ? t(lang, "Kuralı kapat", "Turn rule off") : t(lang, "Kuralı aç", "Turn rule on")}
                          className={`p-1.5 rounded-lg cursor-pointer ${
                            enabled
                              ? "text-emerald-400 hover:bg-emerald-500/10"
                              : "text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                          }`}
                        >
                          <Power className="w-4 h-4" />
                        </button>
                        <button
                          onClick={async () => {
                            await apiFetch(`/api/rules/${r.id}`, { method: "DELETE" });
                            load();
                          }}
                          title={t(lang, "Kuralı sil", "Delete rule")}
                          aria-label={t(lang, "Kuralı sil", "Delete rule")}
                          className="text-rose-400 hover:bg-rose-500/10 p-1.5 rounded-lg cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
