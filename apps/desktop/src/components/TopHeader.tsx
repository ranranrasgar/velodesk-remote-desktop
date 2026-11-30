import { useState } from "react";
import {
  Bell,
  Check,
  CheckCheck,
  HelpCircle,
  LayoutGrid,
  Monitor,
  ShieldCheck,
  X,
} from "lucide-react";
import type {
  IncomingHostSession,
  NavTab,
  NotificationItem,
  OutgoingViewerSession,
} from "../lib/types";
import { formatDeskId } from "../lib/format";

interface TopHeaderProps {
  activeTab: NavTab;
  operatorName: string;
  outgoingSessions: OutgoingViewerSession[];
  incomingSessions: IncomingHostSession[];
  notifications: NotificationItem[];
  onMarkAllRead: () => void;
  onClearNotifications: () => void;
  onAcceptIncoming: (sessionId: string) => void;
  onRejectIncoming: (sessionId: string) => void;
  onSelectSessionTab: (sessionId: string, mode: "remote" | "files") => void;
  onNavigate: (tab: NavTab) => void;
}

const TAB_TITLES: Record<NavTab, { title: string; subtitle: string }> = {
  home: {
    title: "Selamat Datang di VeloDesk",
    subtitle:
      "Kendalikan, dukung, dan kelola perangkat Anda dari mana saja.",
  },
  remote: {
    title: "Remote Desktop",
    subtitle:
      "Kendalikan komputer lain secara aman, cepat, dilengkapi Chat, Snip & Salin Teks.",
  },
  files: {
    title: "Transfer File",
    subtitle:
      "Kelola, kirim, dan ambil file antara perangkat lokal dan perangkat jarak jauh secara aman.",
  },
  chat: {
    title: "Pesan & Chat",
    subtitle:
      "Kirim pesan, file, gambar, hasil screenshot Snip Tool, dan clipboard antar perangkat.",
  },
  snip: {
    title: "Snip Tool",
    subtitle:
      "Ambil screenshot layar lokal atau remote, potong, anotasi, lalu salin atau kirim langsung.",
  },
  devices: {
    title: "Perangkat Saya",
    subtitle:
      "Kelola daftar perangkat yang terhubung dan tepercaya dalam grup atau LAN Anda.",
  },
  sessions: {
    title: "Riwayat Sesi",
    subtitle:
      "Catatan koneksi, transfer file, screenshot, dan aktivitas penting.",
  },
  contacts: {
    title: "Kontak & Tim",
    subtitle:
      "Kelola daftar perangkat, grup lokasi, tag, dan kontak remote tim Anda.",
  },
  settings: {
    title: "Administrasi & Pengaturan",
    subtitle: "Kelola akun, keamanan, koneksi, transfer file, dan izin akses.",
  },
};

export function TopHeader({
  activeTab,
  operatorName,
  outgoingSessions,
  incomingSessions,
  notifications,
  onMarkAllRead,
  onClearNotifications,
  onAcceptIncoming,
  onRejectIncoming,
  onSelectSessionTab,
  onNavigate,
}: TopHeaderProps) {
  const [notifOpen, setNotifOpen] = useState(false);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  const pendingIncoming = incomingSessions.filter(
    (s) => s.status === "pending_prompt"
  );
  const unreadCount =
    notifications.filter((n) => !n.read).length + pendingIncoming.length;
  const liveOutgoing = outgoingSessions.filter((s) => s.status !== "closed");
  const headerInfo = TAB_TITLES[activeTab];

  return (
    <>
      <header className="relative z-20 flex shrink-0 items-center justify-between gap-3 border-b border-slate-200/80 bg-white/85 px-3.5 py-2.5 backdrop-blur-sm md:gap-4 md:px-6 md:py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 md:gap-3">
            <span className="h-5 w-1 rounded-full bg-[#163A70] md:h-6" />
            <h1 className="truncate text-base font-bold tracking-tight text-[#0F274A] md:text-xl">
              {activeTab === "home" ? (
                <>
                  Selamat Datang di{" "}
                  <span className="text-[#1D4ED8]">VeloDesk</span>
                </>
              ) : (
                headerInfo.title
              )}
            </h1>
          </div>
          <p className="mt-0.5 hidden truncate pl-4 text-xs text-slate-500 sm:block">
            {headerInfo.subtitle}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {/* Notification Bell + Incoming Session Popover */}
          <div className="relative">
            <button
              onClick={() => {
                setNotifOpen((v) => !v);
                setSessionsOpen(false);
              }}
              className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-[#0F274A]"
              title="Notifikasi & Permintaan Koneksi Masuk"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">
                  {unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 mt-2 w-80 rounded-2xl border border-slate-200 bg-white p-3 shadow-xl">
                <div className="mb-2 flex items-center justify-between border-b border-slate-100 pb-2">
                  <span className="text-xs font-bold text-slate-800">
                    Notifikasi ({unreadCount} baru)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={onMarkAllRead}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] hover:underline"
                    >
                      <CheckCheck className="h-3 w-3" />
                      Tandai dibaca
                    </button>
                    {notifications.length > 0 && (
                      <button
                        onClick={onClearNotifications}
                        className="text-[11px] text-slate-400 hover:text-slate-600"
                      >
                        Hapus
                      </button>
                    )}
                  </div>
                </div>

                {pendingIncoming.length > 0 && (
                  <div className="mb-2 space-y-2">
                    {pendingIncoming.map((req) => (
                      <div
                        key={req.sessionId}
                        className="rounded-xl border border-amber-200 bg-amber-50 p-2.5"
                      >
                        <div className="text-xs font-semibold text-amber-900">
                          Permintaan Kontrol Masuk
                        </div>
                        <div className="mt-0.5 text-[11px] text-amber-800">
                          {req.viewerName} ({formatDeskId(req.viewerId)}) ingin
                          mengakses komputer ini.
                        </div>
                        <div className="mt-2 flex gap-2">
                          <button
                            onClick={() => onAcceptIncoming(req.sessionId)}
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-[#163A70] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#1e4b8f]"
                          >
                            <Check className="h-3 w-3" /> Terima
                          </button>
                          <button
                            onClick={() => onRejectIncoming(req.sessionId)}
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <X className="h-3 w-3" /> Tolak
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="max-h-60 space-y-1.5 overflow-y-auto">
                  {notifications.length === 0 && pendingIncoming.length === 0 ? (
                    <div className="py-6 text-center text-xs text-slate-400">
                      Belum ada notifikasi aktivitas.
                    </div>
                  ) : (
                    notifications.slice(0, 12).map((n) => (
                      <div
                        key={n.id}
                        className={`rounded-xl px-2.5 py-2 text-xs ${
                          n.read ? "bg-slate-50/70" : "bg-blue-50/60"
                        }`}
                      >
                        <div className="font-semibold text-slate-800">
                          {n.title}
                        </div>
                        <div className="text-[11px] text-slate-600">
                          {n.detail}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Help / Shortcuts */}
          <button
            onClick={() => {
              setHelpOpen(true);
              setNotifOpen(false);
              setSessionsOpen(false);
            }}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-[#0F274A]"
            title="Panduan Singkat & Keamanan"
          >
            <HelpCircle className="h-4 w-4" />
          </button>

          {/* Multi-Session Quick Switcher */}
          <div className="relative">
            <button
              onClick={() => {
                setSessionsOpen((v) => !v);
                setNotifOpen(false);
              }}
              className="relative flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 hover:text-[#0F274A]"
              title="Pengalih Multi-Sesi Aktif"
            >
              <LayoutGrid className="h-4 w-4" />
              {liveOutgoing.length > 0 && (
                <span className="rounded-full bg-[#163A70] px-1.5 py-0.5 text-[10px] font-bold text-white">
                  {liveOutgoing.length}
                </span>
              )}
            </button>

            {sessionsOpen && (
              <div className="absolute right-0 mt-2 w-72 rounded-2xl border border-slate-200 bg-white p-3 shadow-xl">
                <div className="mb-2 text-xs font-bold text-slate-800">
                  Sesi Keluar Aktif ({liveOutgoing.length})
                </div>
                {liveOutgoing.length === 0 ? (
                  <div className="py-4 text-center text-xs text-slate-400">
                    Belum ada sesi aktif. Mulai koneksi dari Beranda atau Perangkat.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {liveOutgoing.map((s) => (
                      <div
                        key={s.sessionId}
                        className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-2.5 py-2"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-slate-800">
                            {s.hostName}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {formatDeskId(s.targetId)}
                          </div>
                        </div>
                        <div className="flex gap-1">
                          <button
                            onClick={() => {
                              onSelectSessionTab(s.sessionId, "remote");
                              setSessionsOpen(false);
                            }}
                            className="rounded-lg bg-[#163A70] px-2 py-1 text-[10px] font-semibold text-white"
                          >
                            Layar
                          </button>
                          <button
                            onClick={() => {
                              onSelectSessionTab(s.sessionId, "files");
                              setSessionsOpen(false);
                            }}
                            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700"
                          >
                            File
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            onClick={() => onNavigate("settings")}
            className="hidden items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 sm:inline-flex"
          >
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#163A70] text-[10px] font-bold text-white">
              {(operatorName || "A").slice(0, 1).toUpperCase()}
            </span>
            <span className="max-w-28 truncate">{operatorName}</span>
          </button>
        </div>
      </header>

      {/* Help Modal */}
      {helpOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-base font-bold text-[#0F274A]">
                <ShieldCheck className="h-5 w-5 text-[#1D4ED8]" />
                Panduan Cepat VeloDesk
              </div>
              <button
                onClick={() => setHelpOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs leading-relaxed text-slate-600">
              <div className="rounded-xl bg-[#F4F7FB] p-3">
                <div className="font-semibold text-slate-800">
                  1. Koneksi LAN Otomatis & ID Perangkat
                </div>
                <p className="mt-1">
                  Setiap desktop yang menjalankan VeloDesk otomatis menyiarkan
                  kehadirannya di jaringan LAN (port UDP 21119 & WebSocket
                  langsung). Masukkan ID 9-digit atau alamat IP tujuan untuk
                  mulai kendali maupun transfer file.
                </p>
              </div>
              <div className="rounded-xl bg-[#F4F7FB] p-3">
                <div className="font-semibold text-slate-800">
                  2. Pintasan Layar Remote
                </div>
                <ul className="mt-1 list-disc space-y-1 pl-4">
                  <li>
                    <code className="rounded bg-slate-200 px-1">F11</code> —
                    Masuk / keluar mode Layar Penuh
                  </li>
                  <li>
                    Klik tombol <b>TaskMgr</b> di toolbar — Kirim Ctrl+Shift+Esc
                    ke host
                  </li>
                  <li>
                    Beralih antara <b>Kontrol Layar</b> dan <b>Transfer File</b>{" "}
                    kapan saja tanpa memutus koneksi
                  </li>
                </ul>
              </div>
              <div className="rounded-xl bg-emerald-50 p-3 text-emerald-900">
                <div className="flex items-center gap-1.5 font-semibold">
                  <Monitor className="h-3.5 w-3.5" />
                  Keamanan Challenge-Response & DTLS
                </div>
                <p className="mt-1 text-[11px]">
                  PIN dan kata sandi akses tanpa pengawasan diverifikasi
                  menggunakan HMAC-SHA256 salt/nonce dan enkripsi end-to-end.
                </p>
              </div>
            </div>

            <div className="mt-5 flex justify-end">
              <button
                onClick={() => setHelpOpen(false)}
                className="rounded-xl bg-[#163A70] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1e4b8f]"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
