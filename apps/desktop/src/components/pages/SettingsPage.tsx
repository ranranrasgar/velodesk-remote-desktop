import { useState } from "react";
import {
  Bell,
  FolderOpen,
  KeyRound,
  Lock,
  Monitor,
  MousePointerClick,
  Network,
  RotateCcw,
  Save,
  Shield,
  ShieldCheck,
  Sliders,
  User,
  Users,
  Wifi,
} from "lucide-react";
import type {
  FullSettings,
  HostIdentity,
  NavTab,
  QualityPreset,
} from "../../lib/types";

interface SettingsPageProps {
  identity: HostIdentity;
  signalingStatus?: "connecting" | "online" | "offline";
  onSaveSettings: (opts: {
    deviceName: string;
    signalingUrl: string;
    qualityPreset: QualityPreset;
    maxFps: number;
    settings: FullSettings;
  }) => Promise<void>;
  onResetSettings: () => Promise<void>;
  onSetUnattendedPassword: (password: string | null) => Promise<void>;
  onRefreshPin: () => void;
  onNavigate: (tab: NavTab) => void;
}

type SettingsSection =
  | "account"
  | "security"
  | "notifications"
  | "connection"
  | "file_transfer"
  | "permissions"
  | "team";

function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-xs font-medium text-slate-700">{label}</span>
      <button
        type="button"
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-5 w-10 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
          checked ? "bg-[#163A70]" : "bg-slate-300"
        }`}
      >
        <span
          className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
            checked ? "translate-x-5" : "translate-x-0.5"
          }`}
        />
      </button>
    </div>
  );
}

export function SettingsPage({
  identity,
  signalingStatus = "offline",
  onSaveSettings,
  onResetSettings,
  onSetUnattendedPassword,
  onRefreshPin,
  onNavigate,
}: SettingsPageProps) {
  const [section, setSection] = useState<SettingsSection>("connection");
  const [deviceName, setDeviceName] = useState(identity.device_name);
  const [signalingUrl, setSignalingUrl] = useState(identity.signaling_url);
  const [preset, setPreset] = useState<QualityPreset>(identity.quality_preset);
  const [maxFps, setMaxFps] = useState<number>(identity.max_fps);
  const [draft, setDraft] = useState<FullSettings>(() =>
    structuredClone(identity.settings)
  );
  const [unattendedInput, setUnattendedInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const subMenu: {
    id: SettingsSection;
    title: string;
    subtitle: string;
    icon: typeof User;
  }[] = [
    {
      id: "account",
      title: "Akun",
      subtitle: "Profil, identitas, dan lisensi",
      icon: User,
    },
    {
      id: "security",
      title: "Keamanan",
      subtitle: "PIN, kata sandi, & sesi",
      icon: Shield,
    },
    {
      id: "notifications",
      title: "Notifikasi",
      subtitle: "Pemberitahuan sistem & aktivitas",
      icon: Bell,
    },
    {
      id: "connection",
      title: "Preferensi Koneksi",
      subtitle: "Kualitas, performa, dan jaringan",
      icon: Wifi,
    },
    {
      id: "file_transfer",
      title: "Preferensi Transfer File",
      subtitle: "Lokasi, batas ukuran, & izin",
      icon: FolderOpen,
    },
    {
      id: "permissions",
      title: "Izin Akses",
      subtitle: "Atur hak akses perangkat & file",
      icon: Lock,
    },
    {
      id: "team",
      title: "Manajemen Tim",
      subtitle: "Anggota, peran, dan grup",
      icon: Users,
    },
  ];

  const handleSave = async () => {
    setSaving(true);
    setSavedMsg(null);
    try {
      await onSaveSettings({
        deviceName: deviceName.trim() || identity.device_name,
        signalingUrl: signalingUrl.trim(),
        qualityPreset: preset,
        maxFps,
        settings: draft,
      });
      setSavedMsg("Pengaturan berhasil disimpan.");
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    setSavedMsg(null);
    try {
      await onResetSettings();
      setSavedMsg("Pengaturan dikembalikan ke bawaan.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
      {/* Left Settings Menu */}
      <aside className="rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-xs xl:col-span-3">
        <div className="mb-2.5 px-2 text-xs font-bold text-[#0F274A]">
          Pengaturan & Administrasi
        </div>
        <div className="space-y-1">
          {subMenu.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setSection(item.id)}
                className={`flex w-full items-start gap-2.5 rounded-xl px-3 py-2.5 text-left transition-colors ${
                  active
                    ? "bg-[#EEF4FF] text-[#0F274A] ring-1 ring-blue-200"
                    : "text-slate-600 hover:bg-slate-50"
                }`}
              >
                <Icon
                  className={`mt-0.5 h-4 w-4 shrink-0 ${
                    active ? "text-[#163A70]" : "text-slate-400"
                  }`}
                />
                <div className="min-w-0">
                  <div className="text-xs font-bold">{item.title}</div>
                  <div className="truncate text-[10px] text-slate-500">
                    {item.subtitle}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Right Settings Content */}
      <section className="space-y-4 xl:col-span-9">
        {/* Top Save / Reset Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white px-5 py-4 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#EEF4FF] text-[#163A70]">
              {(() => {
                const Found =
                  subMenu.find((m) => m.id === section)?.icon ?? Sliders;
                return <Found className="h-5 w-5" />;
              })()}
            </div>
            <div>
              <h2 className="text-sm font-bold text-[#0F274A]">
                {subMenu.find((m) => m.id === section)?.title}
              </h2>
              <p className="text-[11px] text-slate-500">
                {subMenu.find((m) => m.id === section)?.subtitle}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {savedMsg && (
              <span className="rounded-lg bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
                {savedMsg}
              </span>
            )}
            <button
              onClick={() => void handleReset()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset ke Default
            </button>
            <button
              onClick={() => void handleSave()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#163A70] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1e4b8f] disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? "Menyimpan..." : "Simpan Perubahan"}
            </button>
          </div>
        </div>

        {/* SECTION: KONEKSI (Screenshot Image 6 exact match) */}
        {section === "connection" && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Mode Koneksi */}
            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
              <div className="flex items-center gap-2 text-xs font-bold text-[#0F274A]">
                <Sliders className="h-4 w-4 text-[#163A70]" />
                Mode Koneksi
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Pilih mode koneksi yang sesuai dengan kebutuhan Anda.
              </p>
              <div className="mt-3 space-y-2">
                {(
                  [
                    {
                      id: "balanced",
                      title: "Seimbang (Disarankan)",
                      desc: "Kualitas tampilan baik dengan penggunaan bandwidth optimal.",
                    },
                    {
                      id: "ultra",
                      title: "Kualitas Tinggi",
                      desc: "Tampilan lebih tajam, membutuhkan bandwidth lebih besar.",
                    },
                    {
                      id: "performance",
                      title: "Hemat Bandwidth",
                      desc: "Performa ringan untuk jaringan lambat.",
                    },
                  ] as const
                ).map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => setPreset(mode.id)}
                    className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors ${
                      preset === mode.id
                        ? "border-[#163A70] bg-[#EEF4FF]/60"
                        : "border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                        preset === mode.id
                          ? "border-[#163A70]"
                          : "border-slate-300"
                      }`}
                    >
                      {preset === mode.id && (
                        <span className="h-2 w-2 rounded-full bg-[#163A70]" />
                      )}
                    </span>
                    <div>
                      <div className="text-xs font-bold text-[#0F274A]">
                        {mode.title}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {mode.desc}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* Kualitas Tampilan */}
            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
              <div className="flex items-center gap-2 text-xs font-bold text-[#0F274A]">
                <Monitor className="h-4 w-4 text-[#163A70]" />
                Kualitas Tampilan
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Atur resolusi, frame rate, dan kualitas warna saat remote.
              </p>

              <div className="mt-3 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-600">Resolusi Remote</span>
                  <select
                    value={draft.connection.remote_resolution}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        connection: {
                          ...d.connection,
                          remote_resolution: e.target.value,
                        },
                      }))
                    }
                    className="w-52 rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-xs"
                  >
                    <option value="auto">Sesuai Layar (Otomatis)</option>
                    <option value="1080p">Full HD (1920x1080)</option>
                    <option value="720p">HD (1280x720)</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-600">Frame Rate (FPS)</span>
                  <select
                    value={maxFps}
                    onChange={(e) => setMaxFps(Number(e.target.value))}
                    className="w-52 rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-xs"
                  >
                    <option value={15}>15 FPS</option>
                    <option value={30}>30 FPS</option>
                    <option value={60}>60 FPS</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-600">Kualitas Warna</span>
                  <select
                    value={draft.connection.color_depth}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        connection: {
                          ...d.connection,
                          color_depth: e.target.value,
                        },
                      }))
                    }
                    className="w-52 rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-xs"
                  >
                    <option value="24-bit">24-bit (True Color)</option>
                    <option value="16-bit">16-bit (High Color)</option>
                  </select>
                </div>

                <label className="flex cursor-pointer items-center gap-2 pt-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={draft.connection.low_bw_compression}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        connection: {
                          ...d.connection,
                          low_bw_compression: e.target.checked,
                        },
                      }))
                    }
                    className="h-4 w-4 rounded border-slate-300 text-[#163A70]"
                  />
                  Aktifkan kompresi gambar untuk koneksi lambat
                </label>
              </div>
            </div>

            {/* Kontrol & Akses */}
            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
              <div className="flex items-center gap-2 text-xs font-bold text-[#0F274A]">
                <MousePointerClick className="h-4 w-4 text-[#163A70]" />
                Kontrol & Akses
              </div>
              <p className="mt-1 mb-3 text-[11px] text-slate-500">
                Atur perilaku kontrol dan sesi remote pada perangkat ini.
              </p>

              <div className="divide-y divide-slate-100">
                <ToggleSwitch
                  label="Izinkan kontrol penuh (keyboard & mouse)"
                  checked={draft.permissions.allow_control}
                  onChange={(v) =>
                    setDraft((d) => ({
                      ...d,
                      permissions: { ...d.permissions, allow_control: v },
                    }))
                  }
                />
                <ToggleSwitch
                  label="Sinkronisasi clipboard (salin & tempel)"
                  checked={draft.permissions.allow_clipboard}
                  onChange={(v) =>
                    setDraft((d) => ({
                      ...d,
                      permissions: { ...d.permissions, allow_clipboard: v },
                    }))
                  }
                />
                <ToggleSwitch
                  label="Reduksi animasi tampilan"
                  checked={draft.connection.reduce_animations}
                  onChange={(v) =>
                    setDraft((d) => ({
                      ...d,
                      connection: { ...d.connection, reduce_animations: v },
                    }))
                  }
                />
                <ToggleSwitch
                  label="Matikan layar perangkat jarak jauh saat terhubung"
                  checked={draft.connection.dim_remote_screen}
                  onChange={(v) =>
                    setDraft((d) => ({
                      ...d,
                      connection: { ...d.connection, dim_remote_screen: v },
                    }))
                  }
                />
                <ToggleSwitch
                  label="Kunci perangkat otomatis setelah sesi berakhir"
                  checked={draft.security.lock_on_session_end}
                  onChange={(v) =>
                    setDraft((d) => ({
                      ...d,
                      security: { ...d.security, lock_on_session_end: v },
                    }))
                  }
                />
              </div>
            </div>

            {/* Jaringan & Lanjutan */}
            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
              <div className="flex items-center gap-2 text-xs font-bold text-[#0F274A]">
                <Network className="h-4 w-4 text-[#163A70]" />
                Jaringan & Lanjutan
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Pengaturan lanjutan untuk koneksi P2P LAN & relay yang lebih
                stabil.
              </p>

              <div className="mt-3 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-600">Port Koneksi LAN</span>
                  <input
                    type="number"
                    min={1024}
                    max={65535}
                    value={draft.connection.connection_port}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        connection: {
                          ...d.connection,
                          connection_port: Number(e.target.value) || 21118,
                        },
                      }))
                    }
                    className="w-52 rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 font-mono text-xs"
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-600">Protokol Transport</span>
                  <select
                    value={draft.connection.transport_protocol}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        connection: {
                          ...d.connection,
                          transport_protocol: e.target.value,
                        },
                      }))
                    }
                    className="w-52 rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-xs"
                  >
                    <option value="auto">Otomatis (TCP/UDP)</option>
                    <option value="webrtc">Prioritas WebRTC P2P</option>
                    <option value="ws">Direct WebSocket LAN</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-600">Timeout Koneksi</span>
                  <select
                    value={draft.connection.timeout_minutes}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        connection: {
                          ...d.connection,
                          timeout_minutes: Number(e.target.value),
                        },
                      }))
                    }
                    className="w-52 rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-xs"
                  >
                    <option value={5}>5 menit</option>
                    <option value={15}>15 menit</option>
                    <option value={30}>30 menit</option>
                    <option value={0}>Tanpa Batas</option>
                  </select>
                </div>

                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <span className="text-slate-600">
                        URL Server Signaling / Relay
                      </span>
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          signalingStatus === "online"
                            ? "bg-emerald-50 text-emerald-700"
                            : signalingStatus === "connecting"
                            ? "bg-amber-50 text-amber-700"
                            : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {signalingStatus === "online"
                          ? "Online"
                          : signalingStatus === "connecting"
                          ? "Menghubungkan..."
                          : "Offline"}
                      </span>
                    </div>
                    <input
                      value={signalingUrl}
                      onChange={(e) => setSignalingUrl(e.target.value)}
                      placeholder="wss://domain-anda/ws atau ws://IP-VPS:8787/ws"
                      className="w-64 rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 font-mono text-[11px]"
                    />
                  </div>
                  <p className="text-[11px] leading-relaxed text-slate-500">
                    Untuk beda jaringan internet, kedua perangkat wajib
                    terhubung ke server signaling/relay publik yang sama (atau
                    gunakan IP VPN seperti Tailscale/ZeroTier di kotak
                    hubungan). LAN lokal otomatis berjalan tanpa server relay.
                  </p>
                </div>

                <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={draft.security.encrypt_connection}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        security: {
                          ...d.security,
                          encrypt_connection: e.target.checked,
                        },
                      }))
                    }
                    className="h-4 w-4 rounded border-slate-300 text-[#163A70]"
                  />
                  Gunakan koneksi terenkripsi (AES-256)
                </label>
              </div>
            </div>
          </div>
        )}

        {/* SECTION: AKUN */}
        {section === "account" && (
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs space-y-4 text-xs">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Nama Perangkat Ini (Host)
                </label>
                <input
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-slate-800"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Nama Operator / Pengguna
                </label>
                <input
                  value={draft.account.operator_name}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      account: { ...d.account, operator_name: e.target.value },
                    }))
                  }
                  className="w-full rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-slate-800"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Instansi / Organisasi
                </label>
                <input
                  value={draft.account.organization_name}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      account: {
                        ...d.account,
                        organization_name: e.target.value,
                      },
                    }))
                  }
                  className="w-full rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-slate-800"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Label Peran / Paket
                </label>
                <input
                  value={draft.account.role_label}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      account: { ...d.account, role_label: e.target.value },
                    }))
                  }
                  className="w-full rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-slate-800"
                />
              </div>
            </div>
            <div className="rounded-xl border border-slate-100 bg-[#F8FAFD] p-3 text-[11px] text-slate-600">
              ID Tetap Perangkat: <b>{identity.formatted_id}</b> · Sistem:{" "}
              <b>{identity.os_label}</b> · Monitor Aktif:{" "}
              <b>{identity.monitors.length} layar</b>
            </div>
          </div>
        )}

        {/* SECTION: KEAMANAN */}
        {section === "security" && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs space-y-3 text-xs">
              <div className="flex items-center gap-2 font-bold text-[#0F274A]">
                <KeyRound className="h-4 w-4 text-[#163A70]" />
                PIN Sesi & Akses Tanpa Pengawasan (Unattended Access)
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#F8FAFD] p-3">
                <div>
                  <div className="text-slate-500">PIN Sesi Dinamis Saat Ini</div>
                  <div className="font-mono text-lg font-extrabold text-[#0F274A]">
                    {identity.pin}
                  </div>
                </div>
                <button
                  onClick={onRefreshPin}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Acak Ulang PIN
                </button>
              </div>

              <div className="pt-2">
                <label className="mb-1 block font-semibold text-slate-700">
                  Kata Sandi Akses Tetap (Status:{" "}
                  {identity.unattended_enabled ? "Aktif" : "Nonaktif"})
                </label>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={unattendedInput}
                    onChange={(e) => setUnattendedInput(e.target.value)}
                    placeholder="Isi kata sandi baru minimal 4 karakter..."
                    className="flex-1 rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-xs"
                  />
                  <button
                    onClick={async () => {
                      if (!unattendedInput.trim()) return;
                      await onSetUnattendedPassword(unattendedInput.trim());
                      setUnattendedInput("");
                      setSavedMsg("Kata sandi akses tetap diperbarui.");
                    }}
                    className="rounded-xl bg-[#163A70] px-4 py-2 font-semibold text-white hover:bg-[#1e4b8f]"
                  >
                    Terapkan
                  </button>
                  {identity.unattended_enabled && (
                    <button
                      onClick={() => void onSetUnattendedPassword(null)}
                      className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 font-semibold text-rose-700 hover:bg-rose-100"
                    >
                      Nonaktifkan
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
              <div className="mb-2 flex items-center gap-2 text-xs font-bold text-[#0F274A]">
                <ShieldCheck className="h-4 w-4 text-[#163A70]" />
                Kebijakan Verifikasi Sesi
              </div>
              <div className="divide-y divide-slate-100">
                <ToggleSwitch
                  label="Minta persetujuan manual untuk perangkat tidak dikenal"
                  checked={draft.security.require_prompt_for_unknown}
                  onChange={(v) =>
                    setDraft((d) => ({
                      ...d,
                      security: {
                        ...d.security,
                        require_prompt_for_unknown: v,
                      },
                    }))
                  }
                />
                <ToggleSwitch
                  label="Acak ulang PIN otomatis setelah setiap sesi masuk berakhir"
                  checked={draft.security.auto_refresh_pin_after_session}
                  onChange={(v) =>
                    setDraft((d) => ({
                      ...d,
                      security: {
                        ...d.security,
                        auto_refresh_pin_after_session: v,
                      },
                    }))
                  }
                />
                <ToggleSwitch
                  label="Kunci layar otomatis (Lock Screen) saat sesi berakhir"
                  checked={draft.security.lock_on_session_end}
                  onChange={(v) =>
                    setDraft((d) => ({
                      ...d,
                      security: { ...d.security, lock_on_session_end: v },
                    }))
                  }
                />
              </div>
            </div>
          </div>
        )}

        {/* SECTION: NOTIFIKASI */}
        {section === "notifications" && (
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
            <div className="divide-y divide-slate-100">
              <ToggleSwitch
                label="Bunyikan peringatan audio saat ada permintaan koneksi masuk"
                checked={draft.notifications.sound_on_incoming}
                onChange={(v) =>
                  setDraft((d) => ({
                    ...d,
                    notifications: {
                      ...d.notifications,
                      sound_on_incoming: v,
                    },
                  }))
                }
              />
              <ToggleSwitch
                label="Tampilkan notifikasi untuk koneksi masuk"
                checked={draft.notifications.toast_on_incoming}
                onChange={(v) =>
                  setDraft((d) => ({
                    ...d,
                    notifications: {
                      ...d.notifications,
                      toast_on_incoming: v,
                    },
                  }))
                }
              />
              <ToggleSwitch
                label="Tampilkan notifikasi saat transfer file selesai"
                checked={draft.notifications.toast_on_transfer_done}
                onChange={(v) =>
                  setDraft((d) => ({
                    ...d,
                    notifications: {
                      ...d.notifications,
                      toast_on_transfer_done: v,
                    },
                  }))
                }
              />
            </div>
          </div>
        )}

        {/* SECTION: TRANSFER FILE */}
        {section === "file_transfer" && (
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs space-y-3 text-xs">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Folder Default Penyimpanan File Masuk
              </label>
              <input
                value={draft.file_transfer.default_download_dir}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    file_transfer: {
                      ...d.file_transfer,
                      default_download_dir: e.target.value,
                    },
                  }))
                }
                placeholder="Kosongkan untuk menggunakan Downloads/VeloDesk"
                className="w-full rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Batas Ukuran Maksimal File per Transfer (MB)
              </label>
              <input
                type="number"
                min={1}
                max={4096}
                value={draft.file_transfer.max_file_size_mb}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    file_transfer: {
                      ...d.file_transfer,
                      max_file_size_mb: Number(e.target.value) || 512,
                    },
                  }))
                }
                className="w-40 rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-xs"
              />
            </div>
            <div className="divide-y divide-slate-100 pt-1">
              <ToggleSwitch
                label="Timpa otomatis file jika nama sudah ada"
                checked={draft.file_transfer.overwrite_existing}
                onChange={(v) =>
                  setDraft((d) => ({
                    ...d,
                    file_transfer: {
                      ...d.file_transfer,
                      overwrite_existing: v,
                    },
                  }))
                }
              />
              <ToggleSwitch
                label="Tampilkan pemberitahuan konfirmasi file masuk"
                checked={draft.file_transfer.confirm_incoming_files}
                onChange={(v) =>
                  setDraft((d) => ({
                    ...d,
                    file_transfer: {
                      ...d.file_transfer,
                      confirm_incoming_files: v,
                    },
                  }))
                }
              />
            </div>
          </div>
        )}

        {/* SECTION: IZIN AKSES */}
        {section === "permissions" && (
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
            <p className="mb-3 text-xs text-slate-500">
              Semua aturan di bawah ini langsung ditegakkan di backend host saat
              perangkat lain terhubung ke komputer ini.
            </p>
            <div className="divide-y divide-slate-100">
              <ToggleSwitch
                label="Izinkan pengendalian Mouse & Keyboard jarak jauh"
                checked={draft.permissions.allow_control}
                onChange={(v) =>
                  setDraft((d) => ({
                    ...d,
                    permissions: { ...d.permissions, allow_control: v },
                  }))
                }
              />
              <ToggleSwitch
                label="Izinkan sinkronisasi Clipboard"
                checked={draft.permissions.allow_clipboard}
                onChange={(v) =>
                  setDraft((d) => ({
                    ...d,
                    permissions: { ...d.permissions, allow_clipboard: v },
                  }))
                }
              />
              <ToggleSwitch
                label="Izinkan penjelajahan & transfer file dua arah"
                checked={draft.permissions.allow_file_transfer}
                onChange={(v) =>
                  setDraft((d) => ({
                    ...d,
                    permissions: { ...d.permissions, allow_file_transfer: v },
                  }))
                }
              />
              <ToggleSwitch
                label="Izinkan aksi sistem (Ctrl+Shift+Esc / Kunci Layar)"
                checked={draft.permissions.allow_system_actions}
                onChange={(v) =>
                  setDraft((d) => ({
                    ...d,
                    permissions: {
                      ...d.permissions,
                      allow_system_actions: v,
                    },
                  }))
                }
              />
            </div>
          </div>
        )}

        {/* SECTION: MANAJEMEN TIM */}
        {section === "team" && (
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-bold text-[#0F274A]">
                  Ringkasan Tim, Grup & Perangkat Terdaftar
                </div>
                <div className="text-[11px] text-slate-500">
                  Instansi: {draft.account.organization_name} · Operator Utama:{" "}
                  {draft.account.operator_name} ({draft.account.role_label})
                </div>
              </div>
              <button
                onClick={() => onNavigate("contacts")}
                className="rounded-xl bg-[#163A70] px-3.5 py-2 font-semibold text-white hover:bg-[#1e4b8f]"
              >
                Kelola Buku Kontak & Grup
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-xl bg-[#F8FAFD] p-3">
                <div className="text-slate-500">Total Grup</div>
                <div className="mt-1 text-xl font-extrabold text-[#0F274A]">
                  {identity.groups.length}
                </div>
              </div>
              <div className="rounded-xl bg-[#F8FAFD] p-3">
                <div className="text-slate-500">Total Kontak / Perangkat</div>
                <div className="mt-1 text-xl font-extrabold text-[#0F274A]">
                  {identity.devices.length}
                </div>
              </div>
              <div className="rounded-xl bg-[#F8FAFD] p-3">
                <div className="text-slate-500">Tag Aktif</div>
                <div className="mt-1 text-xl font-extrabold text-[#0F274A]">
                  {identity.tags.length}
                </div>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
