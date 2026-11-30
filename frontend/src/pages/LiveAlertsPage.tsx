import React, { useEffect, useState } from "react";
import { Bell, CheckCheck, Play, Plus, Power, Radio, Send, Square, Trash2 } from "lucide-react";
import { AlertItem, AlertRuleItem, apiFetch, ChatItem, formatDate } from "../api";

interface Props {
  liveEvents: any[];
  alertEventCounter: number;
  notify: (msg: string, tone?: "ok" | "err") => void;
}

export default function LiveAlertsPage({ liveEvents, alertEventCounter, notify }: Props) {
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
        notify("Canlı izleme durduruldu.");
      } else {
        const res = await apiFetch<any>("/api/live/start", {
          method: "POST",
          body: JSON.stringify({ listen_all_chats: listenAll }),
        });
        setLiveStatus(res);
        notify(`Canlı izleme başlatıldı (${res.attached_accounts} hesap bağlı).`);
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
      notify("Alarm kuralı eklendi!");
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
      notify(`Kural ${r.enabled ? "devre dışı bırakıldı" : "etkinleştirildi"}: ${r.name}`);
      load();
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  const testWebhook = async () => {
    if (!ruleForm.webhook_url.trim()) return notify("Önce bir Webhook URL gir.", "err");
    try {
      const res = await apiFetch<{ status: string }>("/api/rules/test-webhook", {
        method: "POST",
        body: JSON.stringify({ webhook_url: ruleForm.webhook_url, webhook_format: ruleForm.webhook_format }),
      });
      notify(`Webhook test sonucu: ${res.status}`, res.status.startsWith("HTTP 2") ? "ok" : "err");
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  return (
    <div className="space-y-6">
      {/* Live Monitor Control Bar */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center ${
              liveStatus.active ? "bg-emerald-500/20 text-emerald-400 animate-pulse" : "bg-slate-800 text-slate-400"
            }`}
          >
            <Radio className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-semibold text-white">Gerçek Zamanlı Canlı İzleyici (New / Edit / Delete)</h2>
            <p className="text-xs text-slate-400">
              {liveStatus.active
                ? `Aktif · ${liveStatus.attached_accounts} MTProto hesap dinliyor`
                : "Kapalı · Başlattığında yeni, düzenlenen ve silinen tüm mesajları yakalar ve kuralları çalıştırır."}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={listenAll}
              onChange={(e) => setListenAll(e.target.checked)}
              disabled={liveStatus.active}
              className="accent-emerald-500"
            />
            Tüm katıldığım sohbetleri dinle
          </label>
          <button
            onClick={toggleLive}
            className={`inline-flex items-center gap-2 font-semibold text-sm px-4 py-2.5 rounded-xl cursor-pointer ${
              liveStatus.active
                ? "bg-rose-500 hover:bg-rose-400 text-white"
                : "bg-emerald-500 hover:bg-emerald-400 text-slate-950"
            }`}
          >
            {liveStatus.active ? (
              <>
                <Square className="w-4 h-4" /> Durdur
              </>
            ) : (
              <>
                <Play className="w-4 h-4" /> Canlı İzlemeyi Başlat
              </>
            )}
          </button>
        </div>
      </div>

      {/* Live Stream + Alerts */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <h3 className="font-semibold text-white">
            Canlı Olay Akışı ({liveEvents.length}
            {alertEventCounter > liveEvents.length ? ` · toplam ${alertEventCounter}` : ""})
          </h3>
          <div className="h-72 overflow-y-auto space-y-2 pr-1">
            {liveEvents.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-500">
                Canlı izleme başladığında gelen/düzenlenen/silinen mesajlar anlık buraya akacak.
              </div>
            ) : (
              liveEvents.map((ev, idx) => (
                <div key={idx} className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800 text-xs">
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-1.5 py-0.5 rounded font-bold uppercase text-[10px] ${
                        ev.type === "message_deleted"
                          ? "bg-rose-500/20 text-rose-300"
                          : ev.type === "message_edited"
                          ? "bg-amber-500/20 text-amber-300"
                          : ev.type === "alert_triggered"
                          ? "bg-fuchsia-500/20 text-fuchsia-300"
                          : "bg-emerald-500/20 text-emerald-300"
                      }`}
                    >
                      {ev.type}
                    </span>
                    <span className="font-medium text-white">{ev.chat_title || ev.alert?.chat_title || ev.chat_id}</span>
                  </div>
                  <div className="text-slate-300 mt-1 line-clamp-2">
                    {ev.message?.text || ev.alert?.excerpt || (ev.msg_ids ? `Silinen ID'ler: ${ev.msg_ids.join(", ")}` : "")}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-white flex items-center gap-2">
              <Bell className="w-4 h-4 text-rose-400" /> Tetiklenen Alarmlar ({alerts.length})
            </h3>
            <button
              onClick={async () => {
                await apiFetch("/api/alerts/mark-read", { method: "POST" });
                load();
              }}
              className="text-xs text-sky-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5" /> Tümünü Okundu İşaretle
            </button>
          </div>
          <div className="h-72 overflow-y-auto space-y-2 pr-1">
            {alerts.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-500">
                Henüz tetiklenen alarm yok.
              </div>
            ) : (
              alerts.map((a) => (
                <div
                  key={a.id}
                  className={`p-3 rounded-xl border text-xs ${
                    a.is_read ? "bg-slate-950/50 border-slate-800" : "bg-rose-950/20 border-rose-500/30"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-rose-300">
                      {a.rule_name} · <code className="text-sky-300">{a.matched_term}</code>
                    </span>
                    <span className="text-slate-500">{formatDate(a.created_at)}</span>
                  </div>
                  <div className="text-slate-300 mt-1">{a.excerpt}</div>
                  <div className="text-[11px] text-slate-500 mt-1 flex justify-between">
                    <span>
                      {a.chat_title} #{a.msg_id}
                    </span>
                    {a.webhook_status && <span>Webhook: {a.webhook_status}</span>}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Rule Builder + Rule List */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <form onSubmit={createRule} className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <h3 className="font-semibold text-white flex items-center gap-2">
            <Plus className="w-4 h-4 text-sky-400" /> Yeni Alarm / Webhook Kuralı
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
            <input
              required
              value={ruleForm.name}
              onChange={(e) => setRuleForm({ ...ruleForm, name: e.target.value })}
              placeholder="Kural adı (ör. BTC Sinyal Yakala)"
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
            <input
              value={ruleForm.keywords}
              onChange={(e) => setRuleForm({ ...ruleForm, keywords: e.target.value })}
              placeholder="Anahtar kelimeler (virgülle: btc, listing, airdrop)"
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
            <input
              value={ruleForm.regex_pattern}
              onChange={(e) => setRuleForm({ ...ruleForm, regex_pattern: e.target.value })}
              placeholder="Regex (ör. \$(BTC|ETH|SOL)\b)"
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
            <input
              value={ruleForm.sender_filter}
              onChange={(e) => setRuleForm({ ...ruleForm, sender_filter: e.target.value })}
              placeholder="Gönderen filtresi (@kullanici veya isim)"
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
            <input
              type="number"
              min={0}
              value={ruleForm.min_views || ""}
              onChange={(e) => setRuleForm({ ...ruleForm, min_views: Number(e.target.value) || 0 })}
              placeholder="Min görüntülenme (opsiyonel, ör. 500)"
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
            <input
              value={ruleForm.forward_to_chat}
              onChange={(e) => setRuleForm({ ...ruleForm, forward_to_chat: e.target.value })}
              placeholder="Telegram'a oto-ilet (me / @kanal / ID)"
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
            <input
              value={ruleForm.webhook_url}
              onChange={(e) => setRuleForm({ ...ruleForm, webhook_url: e.target.value })}
              placeholder="Webhook URL (Discord / Slack / n8n)"
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
            <div className="flex gap-2">
              <select
                value={ruleForm.webhook_format}
                onChange={(e) => setRuleForm({ ...ruleForm, webhook_format: e.target.value })}
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
              >
                <option value="discord">Discord Embed</option>
                <option value="slack">Slack</option>
                <option value="generic">Generic JSON</option>
              </select>
              <button
                type="button"
                onClick={testWebhook}
                className="px-3 py-2 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl inline-flex items-center gap-1 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" /> Test
              </button>
            </div>
          </div>

          {/* Target Chat Scope Multi-select */}
          {chats.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>
                  Hedef Sohbet Kapsamı{" "}
                  {ruleForm.chat_ids.length > 0
                    ? `(${ruleForm.chat_ids.length} seçili)`
                    : "(boş = tüm izlenen sohbetler)"}
                </span>
                {ruleForm.chat_ids.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setRuleForm({ ...ruleForm, chat_ids: [] })}
                    className="text-sky-400 hover:underline cursor-pointer"
                  >
                    Temizle
                  </button>
                )}
              </div>
              <div className="max-h-28 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/70 p-2 flex flex-wrap gap-1.5">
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
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={ruleForm.media_only}
                onChange={(e) => setRuleForm({ ...ruleForm, media_only: e.target.checked })}
                className="accent-sky-500"
              />
              Sadece medyası olan mesajlarda tetikle
            </label>
            <button className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-5 py-2 rounded-xl cursor-pointer">
              Kuralı Kaydet
            </button>
          </div>
        </form>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <h3 className="font-semibold text-white">Kayıtlı Kurallar ({rules.length})</h3>
          <div className="space-y-2 max-h-96 overflow-y-auto">
            {rules.length === 0 ? (
              <p className="text-xs text-slate-500">Henüz alarm kuralı eklenmedi.</p>
            ) : (
              rules.map((r) => {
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
                  <div
                    key={r.id}
                    className={`p-3 rounded-xl border text-xs flex items-start justify-between gap-2 transition ${
                      enabled
                        ? "bg-slate-950/70 border-slate-800"
                        : "bg-slate-950/30 border-slate-800/50 opacity-60"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-white truncate">{r.name}</span>
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                            enabled ? "bg-emerald-500/15 text-emerald-300" : "bg-slate-800 text-slate-400"
                          }`}
                        >
                          {enabled ? "Aktif" : "Pasif"}
                        </span>
                      </div>
                      <div className="text-slate-400 mt-1 break-words">
                        {kws.length ? `Kelimeler: ${kws.join(", ")}` : ""}
                        {r.regex_pattern ? `${kws.length ? " · " : ""}Regex: /${r.regex_pattern}/` : ""}
                        {r.min_views > 0 ? ` · Min görüntülenme: ${r.min_views}` : ""}
                        {scopedIds.length > 0 ? ` · ${scopedIds.length} sohbet` : " · Tüm sohbetler"}
                        {r.webhook_url ? ` · Webhook (${r.webhook_format})` : ""}
                        {r.forward_to_chat ? ` · İlet -> ${r.forward_to_chat}` : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={() => toggleRuleEnabled(r)}
                        title={enabled ? "Kuralı Devre Dışı Bırak" : "Kuralı Etkinleştir"}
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
                        title="Kuralı Sil"
                        className="text-rose-400 hover:bg-rose-500/10 p-1.5 rounded-lg cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
