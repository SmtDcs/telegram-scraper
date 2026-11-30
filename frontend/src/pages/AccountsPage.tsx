import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Copy,
  Download,
  Phone,
  Plug,
  Plus,
  QrCode,
  Settings2,
  ShieldCheck,
  Trash2,
  Unplug,
  Upload,
  Wifi,
} from "lucide-react";
import { AccountItem, apiFetch, SetupInfo } from "../api";
import { TelegramAppSetup } from "../components/CredentialSetup";

interface Props {
  notify: (msg: string, tone?: "ok" | "err") => void;
}

function formatCountdown(iso?: string | null, nowMs?: number): string | null {
  if (!iso) return null;
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return null;
  const diffSec = Math.ceil((target - (nowMs ?? Date.now())) / 1000);
  if (diffSec <= 0) return null;
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = diffSec % 60;
  if (h > 0) return `${h}sa ${m}dk ${s}sn`;
  if (m > 0) return `${m}dk ${s}sn`;
  return `${s}sn`;
}

export default function AccountsPage({ notify }: Props) {
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [tgApp, setTgApp] = useState<SetupInfo["telegram_app"] | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ name: "", api_id: "", api_hash: "", phone: "", proxy_url: "", is_default: true });

  // StringSession Import modal
  const [showImport, setShowImport] = useState(false);
  const [importForm, setImportForm] = useState({
    name: "",
    api_id: "",
    api_hash: "",
    session_string: "",
    proxy_url: "",
    is_default: false,
  });

  // StringSession Export modal
  const [exportModal, setExportModal] = useState<{ acc: AccountItem; value: string } | null>(null);

  // Edit Proxy / Default modal
  const [editModal, setEditModal] = useState<AccountItem | null>(null);
  const [editProxy, setEditProxy] = useState("");
  const [editDefault, setEditDefault] = useState(false);
  const [proxyTestRes, setProxyTestRes] = useState<{ ok: boolean; latency_ms?: number | null; detail?: string } | null>(
    null
  );
  const [testingProxy, setTestingProxy] = useState(false);

  // Phone Auth modal
  const [phoneModal, setPhoneModal] = useState<AccountItem | null>(null);
  const [phoneInput, setPhoneInput] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [codeInput, setCodeInput] = useState("");
  const [needs2fa, setNeeds2fa] = useState(false);
  const [passwordInput, setPasswordInput] = useState("");

  // QR Auth modal
  const [qrModal, setQrModal] = useState<{
    acc: AccountItem;
    img: string;
    status: string;
    needs2fa: boolean;
    error?: string;
  } | null>(null);
  const [qrPass, setQrPass] = useState("");

  const load = async () => {
    try {
      const [accs, setup] = await Promise.all([
        apiFetch<AccountItem[]>("/api/accounts"),
        apiFetch<SetupInfo>("/api/setup/info").catch(() => null),
      ]);
      setAccounts(accs);
      setTgApp(setup?.telegram_app ?? null);
    } catch (e: any) {
      notify(e.message, "err");
    }
  };

  useEffect(() => {
    load();
  }, []);

  // Tick countdown every second while any account has an active future flood_wait_until
  useEffect(() => {
    const hasActiveWait = accounts.some(
      (a) => a.flood_wait_until && !Number.isNaN(Date.parse(a.flood_wait_until)) && Date.parse(a.flood_wait_until) > Date.now()
    );
    if (!hasActiveWait) return;
    const iv = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(iv);
  }, [accounts]);

  // Poll QR status while modal open (stop on authorized, expired, OR error!)
  useEffect(() => {
    if (!qrModal || qrModal.status === "authorized" || qrModal.status === "expired" || qrModal.status === "error") {
      return;
    }
    const iv = window.setInterval(async () => {
      try {
        const st = await apiFetch<any>(`/api/accounts/${qrModal.acc.id}/auth/qr/status`);
        setQrModal((prev) =>
          prev
            ? {
                ...prev,
                status: st.status,
                needs2fa: !!st.needs_password,
                error: st.error || prev.error,
              }
            : null
        );
        if (st.status === "authorized") {
          notify(`${qrModal.acc.name} QR kodla bağlandı.`);
          load();
        } else if (st.status === "error" && st.error) {
          notify(`QR kodla giriş başarısız: ${st.error}`, "err");
        }
      } catch {
        // ignore transient
      }
    }, 2000);
    return () => window.clearInterval(iv);
  }, [qrModal?.acc.id, qrModal?.status]);

  const testProxyUrl = async (url: string) => {
    if (!url.trim()) {
      notify("Test etmek için önce bir proxy adresi gir.", "err");
      return;
    }
    setTestingProxy(true);
    setProxyTestRes(null);
    try {
      const res = await apiFetch<{ ok: boolean; latency_ms?: number | null; detail?: string }>(
        "/api/accounts/test-proxy",
        {
          method: "POST",
          body: JSON.stringify({ proxy_url: url.trim() }),
        }
      );
      setProxyTestRes(res);
      notify(
        res.ok
          ? `Proxy çalışıyor${res.latency_ms != null ? ` (${res.latency_ms} ms)` : ""}`
          : `Proxy çalışmıyor: ${res.detail || "bağlanılamadı"}`,
        res.ok ? "ok" : "err"
      );
    } catch (e: any) {
      setProxyTestRes({ ok: false, detail: e.message });
      notify(e.message, "err");
    } finally {
      setTestingProxy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch("/api/accounts", {
        method: "POST",
        body: JSON.stringify({
          name: form.name.trim() || `hesap-${accounts.length + 1}`,
          phone: form.phone,
          proxy_url: form.proxy_url,
          is_default: form.is_default || accounts.length === 0,
        }),
      });
      notify("Hesap eklendi. Şimdi telefonla veya QR kodla giriş yap.");
      setShowAdd(false);
      setForm({ name: "", api_id: "", api_hash: "", phone: "", proxy_url: "", is_default: false });
      setProxyTestRes(null);
      load();
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const handleImportString = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch("/api/accounts/import-string", {
        method: "POST",
        body: JSON.stringify({
          name: importForm.name.trim() || `hesap-${accounts.length + 1}`,
          session_string: importForm.session_string.trim(),
          proxy_url: importForm.proxy_url.trim(),
          is_default: importForm.is_default,
        }),
      });
      notify("StringSession içe aktarıldı. Hesabı kullanmak için Bağlan'a bas.");
      setShowImport(false);
      setImportForm({ name: "", api_id: "", api_hash: "", session_string: "", proxy_url: "", is_default: false });
      load();
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const handleExportString = async (acc: AccountItem) => {
    try {
      const res = await apiFetch<{ session_string: string }>(`/api/accounts/${acc.id}/string-session`);
      setExportModal({ acc, value: res.session_string });
      try {
        await navigator.clipboard.writeText(res.session_string);
        notify("StringSession panoya kopyalandı.");
      } catch {
        notify("StringSession hazır. Aşağıdan kopyalayabilirsin.");
      }
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const openEditModal = (acc: AccountItem) => {
    setEditModal(acc);
    setEditProxy(acc.proxy_url || "");
    setEditDefault(Boolean(acc.is_default));
    setProxyTestRes(null);
  };

  const saveEditModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editModal) return;
    try {
      await apiFetch(`/api/accounts/${editModal.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          proxy_url: editProxy.trim(),
          is_default: editDefault,
        }),
      });
      notify("Hesap ayarları güncellendi.");
      setEditModal(null);
      setProxyTestRes(null);
      load();
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const clearQuarantine = async (acc: AccountItem) => {
    try {
      await apiFetch(`/api/accounts/${acc.id}`, {
        method: "PATCH",
        body: JSON.stringify({ clear_quarantine: true }),
      });
      notify(`${acc.name} için karantina ve bekleme durumu kaldırıldı.`);
      load();
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const startPhone = async () => {
    if (!phoneModal) return;
    try {
      const res = await apiFetch<any>(`/api/accounts/${phoneModal.id}/auth/phone/start`, {
        method: "POST",
        body: JSON.stringify({ phone: phoneInput }),
      });
      if (res.status === "authorized") {
        notify("Hesap zaten giriş yapmış.");
        setPhoneModal(null);
        load();
      } else {
        setCodeSent(true);
        notify(res.message);
      }
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const verifyPhone = async () => {
    if (!phoneModal) return;
    try {
      const res = await apiFetch<any>(`/api/accounts/${phoneModal.id}/auth/phone/verify`, {
        method: "POST",
        body: JSON.stringify({ code: codeInput, password: passwordInput }),
      });
      if (res.status === "needs_password") {
        setNeeds2fa(true);
        notify("İki adımlı doğrulama parolası gerekli.");
      } else if (res.status === "authorized") {
        notify(res.message);
        setPhoneModal(null);
        setCodeSent(false);
        setNeeds2fa(false);
        setCodeInput("");
        setPasswordInput("");
        load();
      } else {
        notify(res.message || "Kod doğrulanamadı. Kodu kontrol edip tekrar dene.", "err");
      }
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const startQr = async (acc: AccountItem) => {
    try {
      const res = await apiFetch<any>(`/api/accounts/${acc.id}/auth/qr/start`, { method: "POST" });
      if (res.status === "authorized") {
        notify("Hesap zaten bağlı.");
        load();
        return;
      }
      setQrModal({ acc, img: res.qr_image, status: "pending", needs2fa: false, error: undefined });
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  const submitQr2fa = async () => {
    if (!qrModal) return;
    try {
      const res = await apiFetch<any>(`/api/accounts/${qrModal.acc.id}/auth/qr/2fa`, {
        method: "POST",
        body: JSON.stringify({ password: qrPass }),
      });
      if (res.status === "authorized") {
        notify("Doğrulama tamamlandı, hesap bağlandı.");
        setQrModal(null);
        setQrPass("");
        load();
      } else {
        notify(res.message, "err");
      }
    } catch (err: any) {
      notify(err.message, "err");
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl">
          <p className="text-[15px] text-slate-400 leading-relaxed">
            Gruplar, gizli kanallar ve üye listeleri için bir Telegram hesabı bağla. Açık kanallar hesapsız da arşivlenir.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => {
              setShowImport(true);
              setProxyTestRes(null);
            }}
            className="inline-flex items-center gap-2 border border-slate-700 hover:bg-slate-800 text-slate-200 font-medium text-sm px-4 py-2.5 rounded-xl cursor-pointer"
          >
            <Upload className="w-4 h-4" /> StringSession içe aktar
          </button>
          <button
            onClick={() => {
              setShowAdd(!showAdd);
              setProxyTestRes(null);
            }}
            className="inline-flex items-center gap-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-4 py-2.5 rounded-xl cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Hesap ekle
          </button>
        </div>
      </div>

      {tgApp?.configured && !showAdd && (
        <TelegramAppSetup configured apiId={tgApp.api_id} onSaved={load} notify={notify} />
      )}

      {(showAdd || showImport) && !tgApp?.configured && (
        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5 max-w-3xl">
          <h3 className="text-lg font-semibold text-white">Önce Telegram uygulamanı kaydet</h3>
          <p className="mt-1 mb-4 text-sm text-slate-400">
            Telegram, hesap bağlayan her araçtan bir uygulama kimliği ister. Bunu bir kez yaparsın; sonraki hesaplarda sorulmaz.
          </p>
          <TelegramAppSetup configured={false} onSaved={load} notify={notify} />
        </section>
      )}

      {showAdd && tgApp?.configured && (
        <form onSubmit={handleCreate} className="rounded-2xl border border-slate-800 bg-slate-900 p-5 grid grid-cols-1 md:grid-cols-2 gap-4 max-w-3xl">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Hesap adı (isteğe bağlı)</label>
            <input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="ana-hesap"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Telefon (isteğe bağlı; QR kodla girecekseniz boş bırak)</label>
            <input
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              placeholder="+905xxxxxxxxx"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs text-slate-400 mb-1">Proxy adresi (isteğe bağlı)</label>
            <div className="flex gap-2">
              <input
                value={form.proxy_url}
                onChange={(e) => setForm({ ...form, proxy_url: e.target.value })}
                placeholder="socks5://kullanici:parola@sunucu:1080 veya mtproto://sunucu:443?secret=..."
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
              />
              <button
                type="button"
                disabled={testingProxy || !form.proxy_url.trim()}
                onClick={() => testProxyUrl(form.proxy_url)}
                className="inline-flex items-center gap-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 px-3 py-2 rounded-xl cursor-pointer disabled:opacity-40"
              >
                <Wifi className="w-3.5 h-3.5 text-emerald-400" /> {testingProxy ? "Test ediliyor" : "Proxy’yi test et"}
              </button>
            </div>
            {proxyTestRes && (
              <div className={`text-xs mt-1.5 ${proxyTestRes.ok ? "text-emerald-400" : "text-rose-400"}`}>
                {proxyTestRes.ok
                  ? `Bağlantı çalışıyor${proxyTestRes.latency_ms != null ? ` · ${proxyTestRes.latency_ms} ms` : ""}`
                  : `Bağlanılamadı: ${proxyTestRes.detail || "nedeni bilinmiyor"}`}
              </div>
            )}
          </div>
          <div className="md:col-span-2 flex items-center justify-between">
            <label className="flex items-center gap-2 text-sm text-slate-300">
              <input
                type="checkbox"
                checked={form.is_default}
                onChange={(e) => setForm({ ...form, is_default: e.target.checked })}
                className="accent-sky-500"
              />
              Varsayılan hesap yap
            </label>
            <div className="flex gap-2">
              <button type="button" onClick={() => setShowAdd(false)} className="px-4 py-2 text-sm text-slate-400 hover:text-white cursor-pointer">
                Vazgeç
              </button>
              <button className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm px-5 py-2 rounded-xl cursor-pointer">
                Hesabı kaydet
              </button>
            </div>
          </div>
        </form>
      )}

      <section>
        {accounts.length > 0 && (
          <h3 className="text-lg font-semibold text-white mb-1">
            Bağlı hesaplar <span className="text-slate-500 font-normal">({accounts.length})</span>
          </h3>
        )}
        {accounts.length === 0 ? (
          <div className="border-y border-slate-800 py-10 max-w-2xl">
            <p className="text-[15px] text-slate-200">Henüz Telegram hesabı eklenmedi.</p>
            <p className="text-sm text-slate-500 mt-1">
              Gizli kanallar, grup üyeleri ve canlı izleme için “Hesap ekle” ile başla. Yalnız açık kanalları arşivleyeceksen hesap gerekmez.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-800 border-t border-slate-800">
            {accounts.map((acc) => {
              const countdown = formatCountdown(acc.flood_wait_until, nowMs);
              const isQuarantined = acc.status === "quarantined";
              const isFloodWait = acc.status === "flood_wait" || Boolean(countdown);

              return (
                <li key={acc.id} className="py-5 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <span className="font-semibold text-white text-lg">{acc.name}</span>
                        {acc.is_default ? <span className="text-sm text-sky-400">Varsayılan</span> : null}
                        {isQuarantined && (
                          <span className="inline-flex items-center gap-1 text-sm text-rose-400">
                            <AlertTriangle className="w-3.5 h-3.5 self-center" /> Karantinada
                          </span>
                        )}
                      </div>
                      <div className="text-sm text-slate-400 mt-0.5 break-words">
                        {acc.username ? `@${acc.username}` : acc.first_name || "Giriş bekleniyor"} · api_id {acc.api_id} · api_hash{" "}
                        {acc.api_hash_masked}
                      </div>
                      {acc.proxy_url && <div className="text-sm text-slate-400 mt-1 break-all">Proxy: {acc.proxy_url}</div>}
                      {countdown && (
                        <div className="text-sm text-amber-400 mt-1.5">
                          Telegram bu hesabı bekletiyor, kalan süre: <strong className="font-semibold">{countdown}</strong>
                        </div>
                      )}
                      {acc.last_error && (
                        <p className="text-sm text-rose-400 mt-1.5 break-words">Son hata: {acc.last_error}</p>
                      )}
                    </div>
                    <span
                      className={`shrink-0 text-sm font-medium ${
                        acc.status === "connected"
                          ? "text-emerald-400"
                          : isQuarantined
                          ? "text-rose-400"
                          : acc.status === "flood_wait"
                          ? "text-amber-400"
                          : "text-slate-500"
                      }`}
                    >
                      {acc.status}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {(isQuarantined || isFloodWait) && (
                      <button
                        onClick={() => clearQuarantine(acc)}
                        className="inline-flex items-center gap-1.5 text-sm border border-rose-500/40 hover:bg-rose-500/10 text-rose-400 px-3 py-1.5 rounded-lg cursor-pointer font-medium"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" /> Karantinayı kaldır
                      </button>
                    )}
                    {acc.status === "connected" ? (
                      <button
                        onClick={async () => {
                          await apiFetch(`/api/accounts/${acc.id}/disconnect`, { method: "POST" });
                          notify("Bağlantı kesildi.");
                          load();
                        }}
                        className="inline-flex items-center gap-1.5 text-sm border border-slate-700 hover:bg-slate-800 text-slate-200 px-3 py-1.5 rounded-lg cursor-pointer"
                      >
                        <Unplug className="w-3.5 h-3.5" /> Bağlantıyı kes
                      </button>
                    ) : (
                      <button
                        onClick={async () => {
                          try {
                            await apiFetch(`/api/accounts/${acc.id}/connect`, { method: "POST" });
                            notify("Hesap bağlandı.");
                            load();
                          } catch (e: any) {
                            notify(e.message, "err");
                          }
                        }}
                        className="inline-flex items-center gap-1.5 text-sm bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold px-3 py-1.5 rounded-lg cursor-pointer"
                      >
                        <Plug className="w-3.5 h-3.5" /> Bağlan
                      </button>
                    )}
                    <button
                      onClick={() => {
                        setPhoneModal(acc);
                        setPhoneInput(acc.phone || "");
                        setCodeSent(false);
                        setNeeds2fa(false);
                      }}
                      className="inline-flex items-center gap-1.5 text-sm border border-slate-700 hover:bg-slate-800 text-slate-200 px-3 py-1.5 rounded-lg cursor-pointer"
                    >
                      <Phone className="w-3.5 h-3.5" /> Telefonla giriş
                    </button>
                    <button
                      onClick={() => startQr(acc)}
                      className="inline-flex items-center gap-1.5 text-sm border border-slate-700 hover:bg-slate-800 text-slate-200 px-3 py-1.5 rounded-lg cursor-pointer"
                    >
                      <QrCode className="w-3.5 h-3.5" /> QR kodla giriş
                    </button>
                    <button
                      onClick={() => openEditModal(acc)}
                      className="inline-flex items-center gap-1.5 text-sm border border-slate-700 hover:bg-slate-800 text-slate-200 px-3 py-1.5 rounded-lg cursor-pointer"
                    >
                      <Settings2 className="w-3.5 h-3.5" /> Proxy ve ayarlar
                    </button>
                    <button
                      onClick={() => handleExportString(acc)}
                      className="inline-flex items-center gap-1.5 text-sm border border-slate-700 hover:bg-slate-800 text-slate-200 px-3 py-1.5 rounded-lg cursor-pointer"
                      title="Telethon StringSession’ı dışa aktar"
                    >
                      <Download className="w-3.5 h-3.5" /> StringSession dışa aktar
                    </button>
                    <button
                      onClick={async () => {
                        if (!confirm(`'${acc.name}' hesabını ve oturum dosyasını silmek istiyor musun?`)) return;
                        await apiFetch(`/api/accounts/${acc.id}`, { method: "DELETE" });
                        notify("Hesap silindi.");
                        load();
                      }}
                      className="ml-auto inline-flex items-center gap-1 text-sm text-rose-400 hover:bg-rose-500/10 px-2.5 py-1.5 rounded-lg cursor-pointer"
                      title="Hesabı sil"
                      aria-label="Hesabı sil"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Edit Proxy / Default Modal */}
      {editModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <form onSubmit={saveEditModal} className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-lg font-semibold text-white">Proxy ve ayarlar · {editModal.name}</h3>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Proxy adresi (silmek için boş bırak)</label>
              <div className="flex gap-2">
                <input
                  value={editProxy}
                  onChange={(e) => setEditProxy(e.target.value)}
                  placeholder="socks5://user:pass@host:1080"
                  className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
                />
                <button
                  type="button"
                  disabled={testingProxy || !editProxy.trim()}
                  onClick={() => testProxyUrl(editProxy)}
                  className="inline-flex items-center gap-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 px-3 py-2 rounded-xl cursor-pointer disabled:opacity-40"
                >
                  <Wifi className="w-3.5 h-3.5 text-emerald-400" /> {testingProxy ? "Test ediliyor" : "Proxy’yi test et"}
                </button>
              </div>
              {proxyTestRes && (
                <div className={`text-xs mt-1.5 ${proxyTestRes.ok ? "text-emerald-400" : "text-rose-400"}`}>
                  {proxyTestRes.ok
                    ? `Proxy çalışıyor${proxyTestRes.latency_ms != null ? ` (${proxyTestRes.latency_ms} ms)` : ""}`
                    : `Bağlanılamadı: ${proxyTestRes.detail || "nedeni bilinmiyor"}`}
                </div>
              )}
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-300">
              <input
                type="checkbox"
                checked={editDefault}
                onChange={(e) => setEditDefault(e.target.checked)}
                className="accent-sky-500"
              />
              Varsayılan hesap yap
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditModal(null)}
                className="px-4 py-2 text-sm text-slate-400 hover:text-white cursor-pointer"
              >
                Vazgeç
              </button>
              <button className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold px-5 py-2 rounded-xl text-sm cursor-pointer">
                Kaydet
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Import StringSession Modal */}
      {showImport && tgApp?.configured && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <form onSubmit={handleImportString} className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-6 space-y-4">
            <h3 className="text-lg font-semibold text-white">Telethon StringSession içe aktar</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Hesap adı (isteğe bağlı)</label>
                <input
                  value={importForm.name}
                  onChange={(e) => setImportForm({ ...importForm, name: e.target.value })}
                  placeholder="yedek-hesap"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs text-slate-400 mb-1">StringSession</label>
                <textarea
                  required
                  rows={3}
                  value={importForm.session_string}
                  onChange={(e) => setImportForm({ ...importForm, session_string: e.target.value })}
                  placeholder="1BVtsOH..."
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs text-slate-400 mb-1">Proxy adresi (isteğe bağlı)</label>
                <div className="flex gap-2">
                  <input
                    value={importForm.proxy_url}
                    onChange={(e) => setImportForm({ ...importForm, proxy_url: e.target.value })}
                    placeholder="socks5://user:pass@host:1080"
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
                  />
                  <button
                    type="button"
                    disabled={testingProxy || !importForm.proxy_url.trim()}
                    onClick={() => testProxyUrl(importForm.proxy_url)}
                    className="inline-flex items-center gap-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 px-3 py-2 rounded-xl cursor-pointer disabled:opacity-40"
                  >
                    <Wifi className="w-3.5 h-3.5 text-emerald-400" /> Test et
                  </button>
                </div>
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={importForm.is_default}
                onChange={(e) => setImportForm({ ...importForm, is_default: e.target.checked })}
                className="accent-sky-500"
              />
              Varsayılan hesap yap
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowImport(false)}
                className="px-4 py-2 text-sm text-slate-400 hover:text-white cursor-pointer"
              >
                Vazgeç
              </button>
              <button className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold px-5 py-2 rounded-xl text-sm cursor-pointer">
                İçe aktar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Export StringSession Modal */}
      {exportModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-6 space-y-4">
            <h3 className="text-lg font-semibold text-white">StringSession · {exportModal.acc.name}</h3>
            <div className="flex items-start gap-2 text-xs bg-amber-950/50 border border-amber-500/30 text-amber-200 rounded-xl p-3">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <span>
                Bu oturum anahtarı hesabına tam erişim verir. Kimseyle paylaşma ve aynı anda iki yerde kullanma; aksi halde Telegram oturumu
                kapatabilir (<code className="text-amber-300">AuthKeyDuplicatedError</code>).
              </span>
            </div>
            <textarea
              readOnly
              rows={4}
              value={exportModal.value}
              onFocus={(e) => e.currentTarget.select()}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-sky-300"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(exportModal.value);
                    notify("Panoya kopyalandı.");
                  } catch {
                    notify("Kopyalanamadı. Metni seçip Ctrl+C ile kopyala.", "err");
                  }
                }}
                className="inline-flex items-center gap-1.5 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold px-4 py-2 rounded-xl text-sm cursor-pointer"
              >
                <Copy className="w-4 h-4" /> Kopyala
              </button>
              <button
                onClick={() => setExportModal(null)}
                className="px-4 py-2 text-sm text-slate-400 hover:text-white cursor-pointer"
              >
                Kapat
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Phone Auth Modal */}
      {phoneModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-lg font-semibold text-white">Telefonla giriş · {phoneModal.name}</h3>
            {!codeSent ? (
              <>
                <input
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="+905xxxxxxxxx"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white"
                />
                <div className="flex justify-end gap-2">
                  <button onClick={() => setPhoneModal(null)} className="px-4 py-2 text-sm text-slate-400 cursor-pointer">
                    Kapat
                  </button>
                  <button onClick={startPhone} className="bg-sky-500 text-slate-950 font-semibold px-4 py-2 rounded-xl text-sm cursor-pointer">
                    Kodu gönder
                  </button>
                </div>
              </>
            ) : (
              <>
                {!needs2fa && (
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Telegram’dan gelen kod</label>
                    <input
                      value={codeInput}
                      onChange={(e) => setCodeInput(e.target.value)}
                      placeholder="12345"
                      className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white"
                    />
                  </div>
                )}
                {needs2fa && (
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">İki adımlı doğrulama parolası</label>
                    <input
                      type="password"
                      value={passwordInput}
                      onChange={(e) => setPasswordInput(e.target.value)}
                      placeholder="Bulut parolan"
                      className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-white"
                    />
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <button onClick={() => setPhoneModal(null)} className="px-4 py-2 text-sm text-slate-400 cursor-pointer">
                    Kapat
                  </button>
                  <button onClick={verifyPhone} className="bg-emerald-500 text-slate-950 font-semibold px-4 py-2 rounded-xl text-sm cursor-pointer">
                    Doğrula
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* QR Auth Modal */}
      {qrModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-sm w-full p-6 text-center space-y-4">
            <h3 className="text-lg font-semibold text-white">QR kodla giriş · {qrModal.acc.name}</h3>
            <p className="text-xs text-slate-400">
              Telefonda Telegram’ı aç, Ayarlar, Cihazlar, Masaüstü cihaz bağla yolunu izleyip bu kodu okut.
            </p>
            {qrModal.status === "authorized" ? (
              <div className="py-6 text-emerald-400 flex flex-col items-center gap-2">
                <ShieldCheck className="w-12 h-12" />
                <span className="font-semibold">Hesap bağlandı</span>
              </div>
            ) : qrModal.status === "error" ? (
              <div className="py-4 px-3 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs space-y-2">
                <AlertTriangle className="w-8 h-8 mx-auto text-rose-400" />
                <div className="font-semibold">QR kodla giriş başarısız</div>
                <div className="break-words">{qrModal.error || "Bilinmeyen bir hata oluştu. Tekrar dene."}</div>
                <button
                  onClick={() => startQr(qrModal.acc)}
                  className="mt-2 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold px-4 py-1.5 rounded-lg text-xs cursor-pointer"
                >
                  Tekrar dene
                </button>
              </div>
            ) : qrModal.status === "expired" ? (
              <div className="py-4 px-3 rounded-xl bg-amber-950/40 border border-amber-500/30 text-amber-200 text-xs space-y-2">
                <div>QR kodun süresi doldu.</div>
                <button
                  onClick={() => startQr(qrModal.acc)}
                  className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold px-4 py-1.5 rounded-lg text-xs cursor-pointer"
                >
                  Yeni QR kod al
                </button>
              </div>
            ) : qrModal.needs2fa ? (
              <div className="space-y-3 text-left">
                <label className="block text-xs text-slate-400">İki adımlı doğrulama parolası</label>
                <input
                  type="password"
                  value={qrPass}
                  onChange={(e) => setQrPass(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white"
                />
                <button onClick={submitQr2fa} className="w-full bg-emerald-500 text-slate-950 font-semibold py-2 rounded-xl text-sm cursor-pointer">
                  Doğrulamayı tamamla
                </button>
              </div>
            ) : (
              <div className="bg-white p-3 rounded-xl inline-block">
                <img src={qrModal.img} alt="Telegram QR" className="w-56 h-56" />
              </div>
            )}
            <div className="text-xs text-slate-400">Durum: {qrModal.status}</div>
            <button onClick={() => setQrModal(null)} className="text-sm text-slate-400 hover:text-white cursor-pointer">
              Kapat
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
