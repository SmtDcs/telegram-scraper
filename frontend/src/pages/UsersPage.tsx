import React, { useEffect, useState } from "react";
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  Crown,
  Download,
  MessageSquare,
  Search,
  ShieldAlert,
} from "lucide-react";
import { apiFetch, authUrl, ChatItem, formatBytes, UserItem } from "../api";
import { Lang, t } from "../i18n";

interface Props {
  notify: (msg: string, tone?: "ok" | "err") => void;
  onNavigate: (tab: string, extra?: Record<string, any>) => void;
  lang?: Lang;
}

export default function UsersPage({ notify, onNavigate, lang = "tr" }: Props) {
  const [users, setUsers] = useState<UserItem[]>([]);
  const [total, setTotal] = useState(0);
  const [chats, setChats] = useState<ChatItem[]>([]);
  const [q, setQ] = useState("");
  const [chatId, setChatId] = useState("");
  const [role, setRole] = useState("");
  const [multiOnly, setMultiOnly] = useState(false);
  const [premiumOnly, setPremiumOnly] = useState(false);
  const [botsOnly, setBotsOnly] = useState(false);
  const [page, setPage] = useState(0);
  const [exportBusy, setExportBusy] = useState<string | null>(null);
  const limit = 100;

  useEffect(() => {
    apiFetch<ChatItem[]>("/api/chats").then(setChats).catch(() => {});
  }, []);

  const load = async (pageOverride?: number) => {
    const activePage = pageOverride !== undefined ? pageOverride : page;
    try {
      const p = new URLSearchParams({
        limit: String(limit),
        offset: String(activePage * limit),
      });
      if (q.trim()) p.set("q", q.trim());
      if (chatId) p.set("chat_id", chatId);
      if (role) p.set("role", role);
      if (multiOnly) p.set("multi_chat_only", "true");
      if (premiumOnly) p.set("only_premium", "true");
      if (botsOnly) p.set("only_bots", "true");
      const res = await apiFetch<{ items: UserItem[]; total: number }>(`/api/users?${p}`);
      setUsers(res.items);
      setTotal(res.total);
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  useEffect(() => {
    load();
  }, [chatId, role, multiOnly, premiumOnly, botsOnly, page]);

  const exportMembers = async (fmt: "members_csv" | "members_json") => {
    setExportBusy(fmt);
    try {
      const res = await apiFetch<{ file_name: string; size_bytes: number }>("/api/exports", {
        method: "POST",
        body: JSON.stringify({
          format: fmt,
          chat_id: chatId ? Number(chatId) : null,
          q: q.trim(),
          include_members: true,
        }),
      });
      notify(t(lang, "Üye listesi indirildi", "Member list downloaded") + `: ${res.file_name} (${formatBytes(res.size_bytes)})`);
      const a = document.createElement("a");
      a.href = authUrl(`/api/exports/${encodeURIComponent(res.file_name)}`);
      a.download = res.file_name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e: any) {
      notify(e.message, "err");
    } finally {
      setExportBusy(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 flex flex-wrap items-center gap-x-4 gap-y-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (page !== 0) {
              setPage(0);
            } else {
              load(0);
            }
          }}
          className="relative flex-1 min-w-56"
        >
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t(lang, "Kullanıcı adı, isim, telefon, bio veya ID ara", "Search username, name, phone, bio or ID")}
            className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-9 pr-3 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
          />
        </form>
        <select
          value={chatId}
          aria-label={t(lang, "Grup", "Group")}
          onChange={(e) => {
            setChatId(e.target.value);
            setPage(0);
          }}
          className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
        >
          <option value="">{t(lang, "Tüm gruplar", "All groups")}</option>
          {chats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        <select
          value={role}
          aria-label={t(lang, "Rol", "Role")}
          onChange={(e) => {
            setRole(e.target.value);
            setPage(0);
          }}
          className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
        >
          <option value="">{t(lang, "Tüm roller", "All roles")}</option>
          <option value="creator">{t(lang, "Kurucu", "Owner")}</option>
          <option value="admin">{t(lang, "Yönetici", "Admin")}</option>
          <option value="member">{t(lang, "Üye", "Member")}</option>
          <option value="sender">{t(lang, "Mesaj yazan", "Has posted")}</option>
        </select>
        <label className="flex items-center gap-1.5 text-sm text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={multiOnly}
            onChange={(e) => {
              setMultiOnly(e.target.checked);
              setPage(0);
            }}
            className="accent-sky-500"
          />
          {t(lang, "Birden çok grupta olanlar", "In more than one group")}
        </label>
        <label className="flex items-center gap-1.5 text-sm text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={premiumOnly}
            onChange={(e) => {
              setPremiumOnly(e.target.checked);
              setPage(0);
            }}
            className="accent-amber-500"
          />
          Premium
        </label>
        <label className="flex items-center gap-1.5 text-sm text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={botsOnly}
            onChange={(e) => {
              setBotsOnly(e.target.checked);
              setPage(0);
            }}
            className="accent-violet-500"
          />
          Bot
        </label>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            disabled={exportBusy !== null}
            onClick={() => exportMembers("members_csv")}
            className="inline-flex items-center gap-1.5 text-sm border border-slate-700 bg-slate-900 hover:bg-slate-800 text-white font-medium px-3 py-1.5 rounded-xl cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" /> {exportBusy === "members_csv" ? t(lang, "Hazırlanıyor", "Preparing") : t(lang, "Üyeleri CSV olarak dışa aktar", "Export members as CSV")}
          </button>
          <button
            disabled={exportBusy !== null}
            onClick={() => exportMembers("members_json")}
            className="inline-flex items-center gap-1.5 text-sm border border-slate-700 bg-slate-900 hover:bg-slate-800 text-white font-medium px-3 py-1.5 rounded-xl cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" /> {exportBusy === "members_json" ? t(lang, "Hazırlanıyor", "Preparing") : t(lang, "Üyeleri JSON olarak dışa aktar", "Export members as JSON")}
          </button>
          <span className="text-sm text-slate-400">
            <strong className="text-white font-semibold">{total.toLocaleString("tr-TR")}</strong> {t(lang, "kullanıcı", "users")}
          </span>
        </div>
      </div>

      <div className="border-t border-slate-800">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="text-sm text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-4 py-3 font-medium">{t(lang, "Kullanıcı", "User")}</th>
                <th className="px-4 py-3 font-medium">{t(lang, "Rol ve rozetler", "Roles and badges")}</th>
                <th className="px-4 py-3 font-medium">{t(lang, "Telefon ve durum", "Phone and status")}</th>
                <th className="px-4 py-3 font-medium">{t(lang, "Gruplar", "Groups")}</th>
                <th className="px-4 py-3 font-medium text-right">{t(lang, "Mesaj", "Messages")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {users.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-12 text-center text-sm text-slate-500">
                    {t(lang, "Henüz kişi yok. Kanallar sayfasından bir grubun üyelerini çek ya da mesajlarını arşivle.", "No people yet. On the Channels page, fetch a group’s members or archive its messages.")}
                  </td>
                </tr>
              ) : (
                users.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-900">
                    <td className="px-4 py-3">
                      <div className="font-medium text-white">
                        {[u.first_name, u.last_name].filter(Boolean).join(" ") || `${t(lang, "Kullanıcı", "User")} #${u.id}`}
                      </div>
                      <div className="text-xs text-slate-500">
                        {u.username ? `@${u.username}` : `ID: ${u.id}`}
                        {u.bio ? ` · ${u.bio.slice(0, 60)}` : ""}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-x-2.5 gap-y-1 text-xs">
                        {(u.roles || "")
                          .split(",")
                          .filter(Boolean)
                          .map((r) => (
                            <span
                              key={r}
                              className={`font-medium ${
                                r === "creator" || r === "admin" ? "text-amber-400" : "text-slate-400"
                              }`}
                            >
                              {r}
                            </span>
                          ))}
                        {u.is_premium ? (
                          <span className="text-fuchsia-400 font-medium inline-flex items-center gap-0.5">
                            <Crown className="w-3 h-3" /> Premium
                          </span>
                        ) : null}
                        {u.is_bot ? (
                          <span className="text-sky-400 font-medium inline-flex items-center gap-0.5">
                            <Bot className="w-3 h-3" /> Bot
                          </span>
                        ) : null}
                        {u.is_scam ? (
                          <span className="text-rose-400 font-medium inline-flex items-center gap-0.5">
                            <ShieldAlert className="w-3 h-3" /> {t(lang, "Dolandırıcı olarak işaretli", "Flagged as scam")}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-300">
                      <div>{u.phone || "—"}</div>
                      <div className="text-slate-500">{u.status_type || "unknown"}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-300 max-w-xs truncate" title={u.chat_titles || ""}>
                      <span className="font-semibold text-sky-400">{u.chats_count}</span> · {u.chat_titles || "—"}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() => onNavigate("messages", { senderId: u.id })}
                        className="inline-flex items-center gap-1 text-sm text-sky-400 hover:underline underline-offset-4 cursor-pointer"
                      >
                        <MessageSquare className="w-3.5 h-3.5" /> {u.message_count}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pagination */}
      {total > limit && (
        <div className="flex items-center justify-between pt-2">
          <span className="text-sm text-slate-400">
            {t(lang, "Sayfa", "Page")} {page + 1} / {totalPages}
          </span>
          <div className="flex gap-2">
            <button
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-sm text-white disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" /> {t(lang, "Önceki", "Previous")}
            </button>
            <button
              disabled={(page + 1) * limit >= total}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-sm text-white disabled:opacity-40 cursor-pointer"
            >
              {t(lang, "Sonraki", "Next")} <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
