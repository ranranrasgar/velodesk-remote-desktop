import { useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  Eye,
  EyeOff,
  History,
  Layers,
  Lock,
  MessageSquare,
  Monitor,
  Play,
  RefreshCw,
  Scissors,
  ShieldCheck,
  UserCheck,
  Users,
} from "lucide-react";
import type {
  HostIdentity,
  IncomingHostSession,
  LanPeerInfo,
  NavTab,
  QualityPreset,
} from "../../lib/types";
import {
  formatDeskId,
  formatPlatform,
  formatUnixDate,
} from "../../lib/format";

interface HomePageProps {
  identity: HostIdentity;
  lanPeers: LanPeerInfo[];
  incomingSessions: IncomingHostSession[];
  activeOutgoingCount: number;
  unreadChatCount: number;
  isElevated?: boolean;
  onRelaunchAsAdmin?: () => void;
  onCopy: (label: string, text: string) => void;
  onRefreshPin: () => void;
  onConnect: (opts: {
    targetInput: string;
    mode: "remote" | "files";
    secret?: string;
    preset?: QualityPreset;
    maxFps?: number;
  }) => void;
  onOpenChatWithPeer: (peerId: string) => void;
  onAcceptIncoming: (sessionId: string) => void;
  onRejectIncoming: (sessionId: string) => void;
  onNavigate: (tab: NavTab) => void;
}

export function HomePage({
  identity,
  lanPeers,
  incomingSessions,
  activeOutgoingCount,
  unreadChatCount,
  isElevated = true,
  onRelaunchAsAdmin,
  onCopy,
  onRefreshPin,
  onConnect,
  onOpenChatWithPeer,
  onAcceptIncoming,
  onRejectIncoming,
  onNavigate,
}: HomePageProps) {
  const [showPin, setShowPin] = useState(true);
  const [targetInput, setTargetInput] = useState("");
  const [connectMode, setConnectMode] = useState<"remote" | "files">("remote");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [secretOverride, setSecretOverride] = useState("");
  const [presetOverride, setPresetOverride] = useState<QualityPreset>(
    identity.quality_preset
  );
  const [fpsOverride, setFpsOverride] = useState<number>(identity.max_fps);
  const [kpiRange, setKpiRange] = useState<"7d" | "30d" | "all">("7d");
  const connectInputRef = useRef<HTMLInputElement>(null);

  const pendingIncoming = incomingSessions.filter(
    (s) => s.status === "pending_prompt"
  );

  const recentSessions = identity.session_history.slice(0, 3);

  const kpiStats = useMemo(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    const cutoff =
      kpiRange === "7d"
        ? nowSec - 7 * 86400
        : kpiRange === "30d"
        ? nowSec - 30 * 86400
        : 0;
    const sessionCount = identity.session_history.filter(
      (s) => s.started_at_unix >= cutoff
    ).length;
    const transferCount = identity.transfer_history.filter(
      (t) => t.timestamp_unix >= cutoff
    ).length;
    const onlineSet = new Set(lanPeers.map((p) => p.device_id));
    return {
      sessionCount,
      transferCount,
      activeDevices: onlineSet.size + activeOutgoingCount,
    };
  }, [
    identity.session_history,
    identity.transfer_history,
    lanPeers,
    activeOutgoingCount,
    kpiRange,
  ]);

  const handleStartConnect = (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleaned = targetInput.trim();
    if (!cleaned) return;
    onConnect({
      targetInput: cleaned,
      mode: connectMode,
      secret: secretOverride.trim() || undefined,
      preset: presetOverride,
      maxFps: fpsOverride,
    });
  };

  return (
    <div className="space-y-5">
      {/* Pending Incoming Interactive Prompts Banner */}
      {pendingIncoming.length > 0 && (
        <div className="space-y-2">
          {pendingIncoming.map((req) => (
            <div
              key={req.sessionId}
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-3.5 shadow-xs"
            >
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                  <UserCheck className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-sm font-bold text-amber-950">
                    Permintaan Akses Masuk dari {req.viewerName}
                  </div>
                  <div className="text-xs text-amber-800">
                    ID Pengaju: {formatDeskId(req.viewerId)} · Mode persetujuan
                    interaktif aktif
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => onAcceptIncoming(req.sessionId)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#163A70] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1e4b8f]"
                >
                  <Check className="h-3.5 w-3.5" /> Terima Sesi
                </button>
                <button
                  onClick={() => onRejectIncoming(req.sessionId)}
                  className="rounded-xl border border-amber-300 bg-white px-4 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                >
                  Tolak
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Top 4 Action Shortcut Cards (matching Dashboard thumbnail) */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <button
          onClick={() => {
            setConnectMode("remote");
            connectInputRef.current?.focus();
          }}
          className="flex items-center gap-3.5 rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-xs transition-all hover:border-blue-300 hover:shadow-md"
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#EEF4FF] text-[#163A70]">
            <Monitor className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold text-[#0F274A]">
              Mulai Remote
            </div>
            <div className="truncate text-xs text-slate-500">
              {activeOutgoingCount > 0
                ? `${activeOutgoingCount} sesi aktif berjalan`
                : "Kendalikan perangkat jarak jauh"}
            </div>
          </div>
        </button>

        <button
          onClick={() => onNavigate("files")}
          className="flex items-center gap-3.5 rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-xs transition-all hover:border-blue-300 hover:shadow-md"
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#EEF4FF] text-[#163A70]">
            <ArrowLeftRight className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold text-[#0F274A]">Kirim File</div>
            <div className="truncate text-xs text-slate-500">
              Transfer file dua arah cepat
            </div>
          </div>
        </button>

        <button
          onClick={() => onNavigate("chat")}
          className="flex items-center gap-3.5 rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-xs transition-all hover:border-blue-300 hover:shadow-md"
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#EEF4FF] text-[#163A70]">
            <MessageSquare className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold text-[#0F274A]">Kirim Pesan</div>
            <div className="truncate text-xs text-slate-500">
              {unreadChatCount > 0
                ? `${unreadChatCount} pesan baru belum dibaca`
                : "Chat, gambar & berbagi klip"}
            </div>
          </div>
        </button>

        <button
          onClick={() => onNavigate("snip")}
          className="flex items-center gap-3.5 rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-xs transition-all hover:border-blue-300 hover:shadow-md"
        >
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#EEF4FF] text-[#163A70]">
            <Scissors className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold text-[#0F274A]">
              Ambil Screenshot
            </div>
            <div className="truncate text-xs text-slate-500">
              Snip, anotasi, salin & kirim
            </div>
          </div>
        </button>
      </div>

      {/* Main 3-Card Row: Host Identity | Connect To Other | Recent Sessions */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Perangkat Ini (Host) */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs xl:col-span-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Monitor className="h-4 w-4 text-[#163A70]" />
                <h2 className="text-sm font-bold text-[#0F274A]">
                  Perangkat Ini (Host)
                </h2>
              </div>
              <span className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                {identity.os_label}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Bagikan ID ini kepada rekan untuk mengakses perangkat Anda.
            </p>

            {/* ID Perangkat */}
            <div className="mt-4 flex items-center justify-between rounded-xl border border-slate-200/70 bg-[#F4F7FB] px-3.5 py-2.5">
              <div>
                <div className="text-[11px] font-medium text-slate-500">
                  ID Perangkat
                </div>
                <div className="font-mono text-2xl font-extrabold tracking-wide text-[#0F274A]">
                  {identity.formatted_id}
                </div>
              </div>
              <button
                onClick={() => onCopy("ID Perangkat", identity.formatted_id)}
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 shadow-2xs hover:bg-slate-50 hover:text-[#0F274A]"
                title="Salin ID Perangkat"
              >
                <Copy className="h-4 w-4" />
              </button>
            </div>

            {/* PIN Sesi */}
            <div className="mt-2.5 flex items-center justify-between rounded-xl border border-slate-200/70 bg-[#F4F7FB] px-3.5 py-2.5">
              <div>
                <div className="text-[11px] font-medium text-slate-500">
                  PIN Sesi
                </div>
                <div className="font-mono text-xl font-bold tracking-widest text-[#0F274A]">
                  {showPin ? identity.pin : "••••••"}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setShowPin((v) => !v)}
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  title={showPin ? "Sembunyikan PIN" : "Tampilkan PIN"}
                >
                  {showPin ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
                <button
                  onClick={onRefreshPin}
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  title="Buat ulang PIN sesi acak"
                >
                  <RefreshCw className="h-4 w-4" />
                </button>
                <button
                  onClick={() => onCopy("PIN Sesi", identity.pin)}
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  title="Salin PIN Sesi"
                >
                  <Copy className="h-4 w-4" />
                </button>
              </div>
            </div>

            {identity.platform === "windows" && !isElevated && onRelaunchAsAdmin && (
              <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2 text-[11px] text-amber-900">
                <span className="leading-snug">
                  <strong>Mode Standar:</strong> aktifkan Admin agar Task Manager & aplikasi sistem bisa diklik remote tanpa macet.
                </span>
                <button
                  type="button"
                  onClick={onRelaunchAsAdmin}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#163A70] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1e4b8f]"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Mode Admin
                </button>
              </div>
            )}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
              <Lock className="h-3.5 w-3.5" />
              Koneksi aman (AES-256)
            </span>
            {identity.platform === "windows" && isElevated && (
              <>
                <span className="text-slate-300">|</span>
                <span className="inline-flex items-center gap-1 font-semibold text-[#163A70]">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Admin Aktif
                </span>
              </>
            )}
            <span className="text-slate-300">|</span>
            <span>
              LAN: {identity.local_ips[0] ?? "127.0.0.1"}:{identity.direct_port}
            </span>
          </div>
        </section>

        {/* Hubungkan ke Perangkat Lain */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs xl:col-span-4">
          <form onSubmit={handleStartConnect}>
            <div className="flex items-center gap-2">
              <Monitor className="h-4 w-4 text-[#163A70]" />
              <h2 className="text-sm font-bold text-[#0F274A]">
                Hubungkan ke Perangkat Lain
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Masukkan ID perangkat tujuan (9 digit) atau alamat IP LAN.
            </p>

            <div className="mt-4 flex gap-2">
              <input
                ref={connectInputRef}
                value={targetInput}
                onChange={(e) => setTargetInput(e.target.value)}
                placeholder="Masukkan ID (9 digit) atau IP..."
                className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-[#F8FAFD] px-3.5 py-2.5 text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
              />
              <button
                type="submit"
                disabled={!targetInput.trim()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#163A70] px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#1e4b8f] disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Hubungkan
              </button>
            </div>

            {/* Mode Radios */}
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConnectMode("remote")}
                className={`flex items-start gap-2 rounded-xl border p-2.5 text-left transition-colors ${
                  connectMode === "remote"
                    ? "border-[#163A70] bg-[#EEF4FF]/60"
                    : "border-slate-200 bg-white hover:bg-slate-50"
                }`}
              >
                <span
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                    connectMode === "remote"
                      ? "border-[#163A70]"
                      : "border-slate-300"
                  }`}
                >
                  {connectMode === "remote" && (
                    <span className="h-2 w-2 rounded-full bg-[#163A70]" />
                  )}
                </span>
                <div>
                  <div className="text-xs font-bold text-[#0F274A]">
                    Remote Control
                  </div>
                  <div className="text-[10px] text-slate-500">
                    Kendalikan perangkat
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setConnectMode("files")}
                className={`flex items-start gap-2 rounded-xl border p-2.5 text-left transition-colors ${
                  connectMode === "files"
                    ? "border-[#163A70] bg-[#EEF4FF]/60"
                    : "border-slate-200 bg-white hover:bg-slate-50"
                }`}
              >
                <span
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                    connectMode === "files"
                      ? "border-[#163A70]"
                      : "border-slate-300"
                  }`}
                >
                  {connectMode === "files" && (
                    <span className="h-2 w-2 rounded-full bg-[#163A70]" />
                  )}
                </span>
                <div>
                  <div className="text-xs font-bold text-[#0F274A]">
                    Transfer File
                  </div>
                  <div className="text-[10px] text-slate-500">
                    Kirim atau ambil file
                  </div>
                </div>
              </button>
            </div>
          </form>

          {/* Opsi Lanjutan */}
          <div className="mt-3 border-t border-slate-100 pt-2.5">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex w-full items-center justify-between rounded-xl px-2 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <span>Opsi Lanjutan</span>
              {showAdvanced ? (
                <ChevronUp className="h-4 w-4 text-slate-400" />
              ) : (
                <ChevronDown className="h-4 w-4 text-slate-400" />
              )}
            </button>

            {showAdvanced && (
              <div className="mt-2 grid grid-cols-1 gap-2 rounded-xl bg-[#F8FAFD] p-2.5 text-xs sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">
                    PIN / Kata Sandi Tetap (Opsional)
                  </label>
                  <input
                    type="password"
                    value={secretOverride}
                    onChange={(e) => setSecretOverride(e.target.value)}
                    placeholder="Kosongkan untuk diminta saat terhubung"
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-[#1D4ED8] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">
                    Preset Tampilan
                  </label>
                  <select
                    value={presetOverride}
                    onChange={(e) =>
                      setPresetOverride(e.target.value as QualityPreset)
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs"
                  >
                    <option value="performance">Hemat Bandwidth</option>
                    <option value="balanced">Seimbang</option>
                    <option value="ultra">Kualitas Tinggi</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600">
                    Maks FPS
                  </label>
                  <select
                    value={fpsOverride}
                    onChange={(e) => setFpsOverride(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs"
                  >
                    <option value={15}>15 FPS</option>
                    <option value={30}>30 FPS</option>
                    <option value={60}>60 FPS</option>
                  </select>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Sesi Terakhir */}
        <section className="flex flex-col rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs xl:col-span-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-[#163A70]" />
              <h2 className="text-sm font-bold text-[#0F274A]">Sesi Terakhir</h2>
            </div>
            <button
              onClick={() => onNavigate("sessions")}
              className="inline-flex items-center gap-0.5 text-xs font-semibold text-[#1D4ED8] hover:underline"
            >
              Lihat Semua <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mt-3 flex-1 space-y-2">
            {recentSessions.length === 0 ? (
              <div className="flex h-full min-h-36 flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-[#F8FAFD] p-4 text-center text-xs text-slate-400">
                <Clock className="mb-1.5 h-5 w-5 text-slate-300" />
                Belum ada riwayat sesi. Sesi yang Anda mulai akan muncul di sini.
              </div>
            ) : (
              recentSessions.map((log) => (
                <div
                  key={log.id}
                  onClick={() =>
                    onConnect({
                      targetInput: log.device_id,
                      mode:
                        log.mode === "file_transfer" ? "files" : "remote",
                    })
                  }
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-[#F8FAFD] px-3 py-2.5 transition-colors hover:border-blue-300 hover:bg-blue-50/40"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Monitor className="h-4 w-4 shrink-0 text-slate-600" />
                    <div className="min-w-0">
                      <div className="truncate text-xs font-bold text-[#0F274A]">
                        {log.device_name}
                      </div>
                      <div className="truncate text-[11px] text-slate-500">
                        {log.peer_ip} · {formatUnixDate(log.started_at_unix)}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      log.status === "aktif"
                        ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                        : log.status === "ditolak"
                        ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
                        : "bg-slate-100 text-slate-700 ring-1 ring-slate-200"
                    }`}
                  >
                    {log.status === "aktif"
                      ? "Aktif"
                      : log.status === "ditolak"
                      ? "Ditolak"
                      : "Selesai"}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Bottom Row: Perangkat Daring (LAN) | Ringkasan Aktivitas */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Perangkat Daring (LAN) */}
        <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-[#163A70]" />
              <h2 className="text-sm font-bold text-[#0F274A]">
                Perangkat Daring (LAN)
              </h2>
            </div>
            <span className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700">
              {lanPeers.length} Perangkat
            </span>
          </div>

          <div className="mt-3 overflow-x-auto">
            {lanPeers.length === 0 ? (
              <div className="flex items-center justify-between rounded-xl border border-dashed border-slate-200 bg-[#F8FAFD] px-4 py-6 text-xs text-slate-500">
                <span>
                  Menunggu perangkat lain yang menjalankan VeloDesk di subnet
                  LAN yang sama (UDP Port 21119)...
                </span>
                <button
                  onClick={() => onNavigate("devices")}
                  className="shrink-0 font-semibold text-[#1D4ED8] hover:underline"
                >
                  Buka Perangkat Saya →
                </button>
              </div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-[11px] font-semibold text-slate-500">
                    <th className="py-2 pr-3">Nama Perangkat</th>
                    <th className="py-2 pr-3">Alamat</th>
                    <th className="py-2 pr-3">Sistem</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lanPeers.map((peer) => (
                    <tr
                      key={peer.device_id}
                      className="transition-colors hover:bg-[#F8FAFD]"
                    >
                      <td className="py-2.5 pr-3 font-bold text-[#0F274A]">
                        <div className="flex items-center gap-2">
                          <Monitor className="h-4 w-4 text-slate-500" />
                          <div>
                            <div>{peer.device_name}</div>
                            <div className="font-mono text-[10px] font-normal text-slate-400">
                              {peer.formatted_id}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-slate-600">
                        {peer.ip}:{peer.ws_port}
                      </td>
                      <td className="py-2.5 pr-3 text-slate-700">
                        {formatPlatform(peer.platform)}
                      </td>
                      <td className="py-2.5 pr-3">
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200/80">
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                          Online
                        </span>
                      </td>
                      <td className="py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() =>
                              onConnect({
                                targetInput: peer.device_id,
                                mode: "remote",
                              })
                            }
                            className="rounded-lg bg-[#163A70] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1e4b8f]"
                          >
                            Kendali
                          </button>
                          <button
                            onClick={() =>
                              onConnect({
                                targetInput: peer.device_id,
                                mode: "files",
                              })
                            }
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            File
                          </button>
                          <button
                            onClick={() => onOpenChatWithPeer(peer.device_id)}
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            Chat
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>

        {/* Ringkasan Aktivitas */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs xl:col-span-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[#163A70]" />
              <h2 className="text-sm font-bold text-[#0F274A]">
                Ringkasan Aktivitas
              </h2>
            </div>
            <select
              value={kpiRange}
              onChange={(e) =>
                setKpiRange(e.target.value as "7d" | "30d" | "all")
              }
              className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 focus:outline-none"
            >
              <option value="7d">7 Hari Terakhir</option>
              <option value="30d">30 Hari Terakhir</option>
              <option value="all">Semua Waktu</option>
            </select>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2.5">
            <div className="rounded-xl border border-slate-200/70 bg-[#F8FAFD] p-3 text-center">
              <Monitor className="mx-auto h-4 w-4 text-[#163A70]" />
              <div className="mt-1 text-xl font-extrabold text-[#0F274A]">
                {kpiStats.sessionCount}
              </div>
              <div className="mt-0.5 text-[11px] font-medium text-slate-500">
                Sesi Koneksi
              </div>
            </div>

            <div className="rounded-xl border border-slate-200/70 bg-[#F8FAFD] p-3 text-center">
              <ArrowLeftRight className="mx-auto h-4 w-4 text-[#163A70]" />
              <div className="mt-1 text-xl font-extrabold text-[#0F274A]">
                {kpiStats.transferCount}
              </div>
              <div className="mt-0.5 text-[11px] font-medium text-slate-500">
                Transfer File
              </div>
            </div>

            <div className="rounded-xl border border-slate-200/70 bg-[#F8FAFD] p-3 text-center">
              <Users className="mx-auto h-4 w-4 text-[#163A70]" />
              <div className="mt-1 text-xl font-extrabold text-[#0F274A]">
                {kpiStats.activeDevices}
              </div>
              <div className="mt-0.5 text-[11px] font-medium text-slate-500">
                Perangkat Online
              </div>
            </div>

            <button
              onClick={() => onNavigate("chat")}
              className="rounded-xl border border-slate-200/70 bg-[#F8FAFD] p-3 text-center transition-colors hover:border-blue-300 hover:bg-blue-50/40"
            >
              <MessageSquare className="mx-auto h-4 w-4 text-[#163A70]" />
              <div className="mt-1 text-xl font-extrabold text-[#0F274A]">
                {unreadChatCount}
              </div>
              <div className="mt-0.5 text-[11px] font-medium text-slate-500">
                Pesan Baru
              </div>
            </button>
          </div>

          <div className="mt-3 flex items-center gap-2 rounded-xl bg-blue-50/70 px-3 py-2 text-[11px] text-blue-900">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[#1D4ED8]" />
            <span>
              Semua izin remote & keamanan dapat diatur di menu{" "}
              <button
                onClick={() => onNavigate("settings")}
                className="font-bold underline"
              >
                Pengaturan
              </button>
              .
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}
