import { useState } from "react";
import { Check, Copy, Laptop, Link2, Monitor, Share2, X } from "lucide-react";
import type { DeviceRecord, Platform, TagDef } from "../lib/types";
import { formatDeskId, tagBadgeClasses } from "../lib/format";

interface DeviceModalProps {
  initial?: DeviceRecord | null;
  groups: string[];
  tags: TagDef[];
  title?: string;
  onSave: (record: DeviceRecord) => Promise<void> | void;
  onClose: () => void;
}

export function DeviceModal({
  initial,
  groups,
  tags,
  title,
  onSave,
  onClose,
}: DeviceModalProps) {
  const [id, setId] = useState(initial?.id ?? "");
  const [alias, setAlias] = useState(initial?.alias ?? "");
  const [group, setGroup] = useState(
    initial?.group ?? groups[0] ?? "Perangkat Lain"
  );
  const [selectedTags, setSelectedTags] = useState<string[]>(
    initial?.tags ?? []
  );
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [favorite, setFavorite] = useState(initial?.favorite ?? false);
  const [platform, setPlatform] = useState<Platform>(
    initial?.platform ?? "windows"
  );
  const [osLabel, setOsLabel] = useState(initial?.os_label ?? "Windows 11");
  const [lastIp, setLastIp] = useState(initial?.last_ip ?? "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const toggleTag = (name: string) => {
    setSelectedTags((prev) =>
      prev.includes(name) ? prev.filter((t) => t !== name) : [...prev, name]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanId = id.trim();
    if (!cleanId) {
      setErr("ID perangkat atau alamat IP wajib diisi.");
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      await onSave({
        id: cleanId,
        alias: alias.trim() || formatDeskId(cleanId),
        group: group.trim() || "Perangkat Lain",
        tags: selectedTags,
        notes: notes.trim(),
        favorite,
        platform,
        os_label: osLabel.trim() || "Windows",
        last_ip: lastIp.trim() || null,
        agent_version: initial?.agent_version || "v2.9.0",
        last_connected_at:
          initial?.last_connected_at || new Date().toISOString(),
      });
      onClose();
    } catch (e) {
      setErr(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2 text-base font-bold text-[#0F274A]">
            <Laptop className="h-5 w-5 text-[#1D4ED8]" />
            {title ?? (initial ? "Edit Perangkat" : "Tambah Perangkat / Kontak")}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3.5 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                ID Perangkat (9-digit) / IP *
              </label>
              <input
                value={id}
                disabled={Boolean(initial)}
                onChange={(e) => setId(e.target.value)}
                placeholder="Contoh: 606 776 243"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-slate-800 focus:border-[#1D4ED8] focus:bg-white focus:outline-none disabled:opacity-60"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Nama / Alias Perangkat
              </label>
              <input
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
                placeholder="Contoh: LAB-SMK-01"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-slate-800 focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Alamat LAN / VPN (Opsional)
              </label>
              <input
                value={lastIp}
                onChange={(e) => setLastIp(e.target.value)}
                placeholder="Contoh: 192.168.10.15"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-slate-800 focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Grup Lokasi
              </label>
              <select
                value={group}
                onChange={(e) => setGroup(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-slate-800 focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
              >
                {Array.from(
                  new Set([...groups, group || "Perangkat Lain"])
                ).map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Platform
              </label>
              <select
                value={platform}
                onChange={(e) => {
                  const p = e.target.value as Platform;
                  setPlatform(p);
                  if (p === "windows") setOsLabel("Windows 11");
                  else if (p === "macos") setOsLabel("macOS");
                  else if (p === "linux") setOsLabel("Linux");
                }}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-slate-800 focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
              >
                <option value="windows">Windows</option>
                <option value="macos">macOS</option>
                <option value="linux">Linux</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Label Sistem Operasi
              </label>
              <input
                value={osLabel}
                onChange={(e) => setOsLabel(e.target.value)}
                placeholder="Windows 11 Pro / macOS Sequoia"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-slate-800 focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          {tags.length > 0 && (
            <div>
              <label className="mb-1.5 block font-semibold text-slate-700">
                Tag Label
              </label>
              <div className="flex flex-wrap gap-1.5">
                {tags.map((t) => {
                  const selected = selectedTags.includes(t.name);
                  return (
                    <button
                      key={t.name}
                      type="button"
                      onClick={() => toggleTag(t.name)}
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-all ${
                        selected
                          ? tagBadgeClasses(t.color) + " ring-2 ring-[#163A70]"
                          : "bg-slate-100 text-slate-500 hover:bg-slate-200"
                      }`}
                    >
                      {selected && <Check className="h-3 w-3" />}
                      {t.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              Keterangan / Catatan
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Catatan ruang, penanggung jawab, atau layanan pada perangkat ini..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-slate-800 focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2 font-medium text-slate-700">
            <input
              type="checkbox"
              checked={favorite}
              onChange={(e) => setFavorite(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-[#163A70]"
            />
            Tandai sebagai perangkat Favorit
          </label>

          {err && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
              {err}
            </div>
          )}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
          >
            Batal
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-xl bg-[#163A70] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1e4b8f] disabled:opacity-50"
          >
            {saving ? "Menyimpan..." : "Simpan Perangkat"}
          </button>
        </div>
      </form>
    </div>
  );
}

interface InviteModalProps {
  formattedId: string;
  localWsUrl: string;
  pin: string;
  onCopy: (label: string, text: string) => void;
  onClose: () => void;
}

export function InviteModal({
  formattedId,
  localWsUrl,
  pin,
  onCopy,
  onClose,
}: InviteModalProps) {
  const inviteText = `Akses VeloDesk ke perangkat ini:\nID Perangkat: ${formattedId}\nPIN Sesi: ${pin}\nAlamat LAN Direct: ${localWsUrl}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2 text-base font-bold text-[#0F274A]">
            <Share2 className="h-5 w-5 text-[#1D4ED8]" />
            Bagikan Undangan Akses
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs">
          <p className="text-slate-600">
            Bagikan detail di bawah kepada rekan tim yang sudah membuka VeloDesk
            di komputer mereka:
          </p>
          <div className="space-y-2 rounded-xl border border-slate-200 bg-[#F8FAFD] p-3">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">ID Perangkat</span>
              <span className="font-mono text-sm font-bold text-[#0F274A]">
                {formattedId}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-500">PIN Sesi</span>
              <span className="font-mono text-sm font-bold text-[#0F274A]">
                {pin}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-500">LAN Hub</span>
              <span className="truncate font-mono text-[11px] text-slate-700">
                {localWsUrl}
              </span>
            </div>
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
          >
            Tutup
          </button>
          <button
            onClick={() => {
              onCopy("Undangan akses", inviteText);
              onClose();
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#163A70] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1e4b8f]"
          >
            <Copy className="h-3.5 w-3.5" />
            Salin Undangan
          </button>
        </div>
      </div>
    </div>
  );
}

interface PinPromptModalProps {
  hostLabel: string;
  unattendedAvailable: boolean;
  onSubmit: (secret: string) => void;
  onCancel: () => void;
}

export function PinPromptModal({
  hostLabel,
  unattendedAvailable,
  onSubmit,
  onCancel,
}: PinPromptModalProps) {
  const [secret, setSecret] = useState("");

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (secret.trim()) onSubmit(secret.trim());
        }}
        className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
      >
        <div className="flex items-center gap-2 text-base font-bold text-[#0F274A]">
          <Link2 className="h-5 w-5 text-[#1D4ED8]" />
          Autentikasi Perangkat Tujuan
        </div>
        <p className="mt-2 text-xs text-slate-600">
          Masukkan <b>PIN Sesi</b>{" "}
          {unattendedAvailable ? "atau Kata Sandi Akses Tetap " : ""}untuk
          mengakses <span className="font-semibold text-slate-800">{hostLabel}</span>.
        </p>

        <input
          type="password"
          autoFocus
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          placeholder={
            unattendedAvailable
              ? "PIN 6 digit atau kata sandi tetap..."
              : "Masukkan PIN 6 digit..."
          }
          className="mt-4 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 font-mono text-sm text-slate-800 focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
        />

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
          >
            Batal
          </button>
          <button
            type="submit"
            disabled={!secret.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#163A70] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1e4b8f] disabled:opacity-50"
          >
            <Monitor className="h-3.5 w-3.5" />
            Hubungkan
          </button>
        </div>
      </form>
    </div>
  );
}
