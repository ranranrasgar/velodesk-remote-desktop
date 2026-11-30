import { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  FolderOpen,
  History,
  Layers,
  LayoutGrid,
  List,
  Monitor,
  MoreVertical,
  Play,
  Plus,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react";
import type {
  DeviceRecord,
  HostIdentity,
  LanPeerInfo,
  NavTab,
} from "../../lib/types";
import {
  formatBytes,
  formatDeskId,
  formatDuration,
  formatPlatform,
  formatUnixDate,
  tagBadgeClasses,
} from "../../lib/format";
import { DeviceModal } from "../DeviceModal";

interface DevicesPageProps {
  identity: HostIdentity;
  lanPeers: LanPeerInfo[];
  onUpsertDevice: (record: DeviceRecord) => Promise<void>;
  onDeleteDevice: (id: string) => Promise<void>;
  onConnect: (opts: { targetInput: string; mode: "remote" | "files" }) => void;
  onCopy: (label: string, text: string) => void;
  onNavigate: (tab: NavTab) => void;
}

interface UnifiedDevice {
  record: DeviceRecord;
  online: boolean;
  lanPeer?: LanPeerInfo;
  isUnsavedLan: boolean;
}

export function DevicesPage({
  identity,
  lanPeers,
  onUpsertDevice,
  onDeleteDevice,
  onConnect,
  onCopy,
  onNavigate,
}: DevicesPageProps) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "online" | "offline">(
    "all"
  );
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");
  const [favOpen, setFavOpen] = useState(true);
  const [otherOpen, setOtherOpen] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<"detail" | "file" | "sesi">(
    "detail"
  );
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [modalDevice, setModalDevice] = useState<DeviceRecord | null | "new">(
    null
  );

  // Merge persisted device records + auto-discovered LAN peers
  const unifiedDevices = useMemo<UnifiedDevice[]>(() => {
    const lanMap = new Map(lanPeers.map((p) => [p.device_id, p]));
    const savedIds = new Set<string>();

    const savedRows: UnifiedDevice[] = identity.devices.map((rec) => {
      savedIds.add(rec.id);
      const lp = lanMap.get(rec.id);
      return {
        record: {
          ...rec,
          last_ip: lp?.ip ?? rec.last_ip,
          os_label: lp ? formatPlatform(lp.platform) : rec.os_label,
        },
        online: Boolean(lp),
        lanPeer: lp,
        isUnsavedLan: false,
      };
    });

    const unsavedLanRows: UnifiedDevice[] = lanPeers
      .filter((lp) => !savedIds.has(lp.device_id))
      .map((lp) => ({
        record: {
          id: lp.device_id,
          alias: lp.device_name,
          group: "Perangkat LAN",
          tags: [],
          notes: "Terdeteksi otomatis di jaringan LAN",
          favorite: false,
          platform: lp.platform,
          os_label: formatPlatform(lp.platform),
          last_ip: lp.ip,
          agent_version: "v2.9.0",
          last_connected_at: "Baru saja",
        },
        online: true,
        lanPeer: lp,
        isUnsavedLan: true,
      }));

    return [...savedRows, ...unsavedLanRows];
  }, [identity.devices, lanPeers]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return unifiedDevices.filter((item) => {
      if (statusFilter === "online" && !item.online) return false;
      if (statusFilter === "offline" && item.online) return false;
      if (groupFilter !== "all" && item.record.group !== groupFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.record.alias.toLowerCase().includes(q) ||
        item.record.id.toLowerCase().includes(q) ||
        formatDeskId(item.record.id).toLowerCase().includes(q) ||
        (item.record.last_ip ?? "").toLowerCase().includes(q) ||
        item.record.group.toLowerCase().includes(q)
      );
    });
  }, [unifiedDevices, search, statusFilter, groupFilter]);

  const favoriteRows = filtered.filter((d) => d.record.favorite);
  const otherRows = filtered.filter((d) => !d.record.favorite);

  const selectedItem =
    unifiedDevices.find((d) => d.record.id === selectedId) ??
    filtered[0] ??
    null;

  const selectedTransfers = useMemo(() => {
    if (!selectedItem) return [];
    return identity.transfer_history.filter(
      (t) => t.peer_id === selectedItem.record.id
    );
  }, [identity.transfer_history, selectedItem]);

  const selectedSessions = useMemo(() => {
    if (!selectedItem) return [];
    return identity.session_history.filter(
      (s) => s.device_id === selectedItem.record.id
    );
  }, [identity.session_history, selectedItem]);

  const toggleFavorite = async (item: UnifiedDevice) => {
    await onUpsertDevice({
      ...item.record,
      favorite: !item.record.favorite,
    });
  };

  const tagColorByName = useMemo(
    () => new Map(identity.tags.map((t) => [t.name, t.color])),
    [identity.tags]
  );

  const renderDeviceRow = (item: UnifiedDevice) => {
    const isSel = selectedItem?.record.id === item.record.id;
    return (
      <div
        key={item.record.id}
        onClick={() => setSelectedId(item.record.id)}
        className={`relative flex cursor-pointer items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
          isSel
            ? "border-[#163A70]/40 bg-[#EEF4FF]"
            : "border-slate-200/80 bg-white hover:bg-[#F8FAFD]"
        }`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-[#163A70]">
            <Monitor className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-xs font-bold text-[#0F274A]">
                {item.record.alias}
              </span>
              {item.isUnsavedLan && (
                <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                  LAN Auto
                </span>
              )}
            </div>
            <div className="truncate text-[11px] text-slate-500">
              {item.record.group} ·{" "}
              <span className="font-mono">{formatDeskId(item.record.id)}</span>
              {item.record.last_ip ? ` · ${item.record.last_ip}` : ""}
            </div>
          </div>
        </div>

        <div className="hidden items-center gap-3 md:flex">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
              item.online
                ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                : "bg-slate-100 text-slate-600 ring-1 ring-slate-200"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                item.online ? "bg-emerald-500" : "bg-slate-400"
              }`}
            />
            {item.online ? "Online" : "Offline"}
          </span>
          <span className="w-24 truncate text-xs text-slate-600">
            {item.record.os_label}
          </span>
        </div>

        <div
          className="flex items-center gap-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => toggleFavorite(item)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
            title="Favoritkan"
          >
            <Star
              className={`h-4 w-4 ${
                item.record.favorite
                  ? "fill-amber-400 text-amber-400"
                  : "text-slate-300"
              }`}
            />
          </button>

          <button
            onClick={() =>
              onConnect({
                targetInput: item.record.id,
                mode: "remote",
              })
            }
            className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors ${
              isSel
                ? "bg-[#163A70] text-white hover:bg-[#1e4b8f]"
                : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            <Play className="h-3 w-3 fill-current" />
            Hubungkan
          </button>

          <div className="relative">
            <button
              onClick={() =>
                setMenuOpenId((prev) =>
                  prev === item.record.id ? null : item.record.id
                )
              }
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
            >
              <MoreVertical className="h-4 w-4" />
            </button>

            {menuOpenId === item.record.id && (
              <div className="absolute right-0 z-20 mt-1 w-44 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
                <button
                  onClick={() => {
                    setMenuOpenId(null);
                    onConnect({
                      targetInput: item.record.id,
                      mode: "files",
                    });
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-50"
                >
                  <FolderOpen className="h-3.5 w-3.5" /> Transfer File
                </button>
                <button
                  onClick={() => {
                    setMenuOpenId(null);
                    setModalDevice(item.record);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-50"
                >
                  <Edit3 className="h-3.5 w-3.5" />{" "}
                  {item.isUnsavedLan ? "Simpan ke Daftar" : "Edit Perangkat"}
                </button>
                {!item.isUnsavedLan && (
                  <button
                    onClick={async () => {
                      setMenuOpenId(null);
                      await onDeleteDevice(item.record.id);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-600 hover:bg-rose-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Hapus
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-4 xl:flex-row">
      {/* Main Device List Area */}
      <div className="min-w-0 flex-1 space-y-4">
        {/* Top Action & Filters Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
          <div className="flex flex-1 flex-wrap items-center gap-2.5">
            <div className="relative min-w-52 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari perangkat (nama, ID, atau IP)..."
                className="w-full rounded-xl border border-slate-200 bg-[#F8FAFD] py-2 pl-9 pr-3 text-xs text-slate-800 focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as "all" | "online" | "offline")
              }
              className="rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="all">Semua Status</option>
              <option value="online">Online Saja</option>
              <option value="offline">Offline</option>
            </select>

            <select
              value={groupFilter}
              onChange={(e) => setGroupFilter(e.target.value)}
              className="rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="all">Semua Grup</option>
              {Array.from(
                new Set([
                  ...identity.groups,
                  ...unifiedDevices.map((d) => d.record.group),
                ])
              ).map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>

            <div className="flex rounded-xl border border-slate-200 bg-slate-50 p-0.5">
              <button
                onClick={() => setViewMode("grid")}
                className={`rounded-lg p-1.5 ${
                  viewMode === "grid"
                    ? "bg-[#163A70] text-white"
                    : "text-slate-500 hover:text-slate-700"
                }`}
                title="Tampilan Kotak"
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setViewMode("list")}
                className={`rounded-lg p-1.5 ${
                  viewMode === "list"
                    ? "bg-[#163A70] text-white"
                    : "text-slate-500 hover:text-slate-700"
                }`}
                title="Tampilan Daftar"
              >
                <List className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <button
            onClick={() => setModalDevice("new")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#163A70] px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#1e4b8f]"
          >
            <Plus className="h-4 w-4" />
            Tambah Perangkat
          </button>
        </div>

        {/* Grouped List */}
        <div className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
          {/* Favorit */}
          <div>
            <button
              onClick={() => setFavOpen((v) => !v)}
              className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[#0F274A]"
            >
              {favOpen ? (
                <ChevronDown className="h-4 w-4 text-slate-400" />
              ) : (
                <ChevronRight className="h-4 w-4 text-slate-400" />
              )}
              <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
              Favorit ({favoriteRows.length})
            </button>
            {favOpen && (
              <div
                className={
                  viewMode === "grid"
                    ? "grid grid-cols-1 gap-2.5 md:grid-cols-2"
                    : "space-y-2"
                }
              >
                {favoriteRows.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 bg-[#F8FAFD] px-3 py-4 text-center text-xs text-slate-400">
                    Klik ikon bintang pada perangkat mana saja untuk menyematkannya ke Favorit.
                  </div>
                ) : (
                  favoriteRows.map(renderDeviceRow)
                )}
              </div>
            )}
          </div>

          {/* Perangkat Lain */}
          <div>
            <button
              onClick={() => setOtherOpen((v) => !v)}
              className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[#0F274A]"
            >
              {otherOpen ? (
                <ChevronDown className="h-4 w-4 text-slate-400" />
              ) : (
                <ChevronRight className="h-4 w-4 text-slate-400" />
              )}
              <Layers className="h-3.5 w-3.5 text-slate-500" />
              Perangkat Lain ({otherRows.length})
            </button>
            {otherOpen && (
              <div
                className={
                  viewMode === "grid"
                    ? "grid grid-cols-1 gap-2.5 md:grid-cols-2"
                    : "space-y-2"
                }
              >
                {otherRows.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 bg-[#F8FAFD] px-3 py-6 text-center text-xs text-slate-400">
                    Belum ada perangkat terdaftar atau terdeteksi di filter ini.
                  </div>
                ) : (
                  otherRows.map(renderDeviceRow)
                )}
              </div>
            )}
          </div>

          <div className="border-t border-slate-100 pt-2 text-[11px] text-slate-500">
            Menampilkan {filtered.length} dari {unifiedDevices.length} perangkat
          </div>
        </div>
      </div>

      {/* Right Device Inspector */}
      {selectedItem && (
        <aside className="w-full shrink-0 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs xl:w-80">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EEF4FF] text-[#163A70]">
                <Monitor className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h3 className="truncate text-sm font-bold text-[#0F274A]">
                    {selectedItem.record.alias}
                  </h3>
                  <button onClick={() => toggleFavorite(selectedItem)}>
                    <Star
                      className={`h-3.5 w-3.5 ${
                        selectedItem.record.favorite
                          ? "fill-amber-400 text-amber-400"
                          : "text-slate-300"
                      }`}
                    />
                  </button>
                </div>
                <div className="truncate text-[11px] text-slate-500">
                  {selectedItem.record.group}
                </div>
                <span
                  className={`mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    selectedItem.online
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-slate-100 text-slate-600"
                  }`}
                >
                  ● {selectedItem.online ? "Online" : "Offline"}
                </span>
              </div>
            </div>

            <button
              onClick={() => setSelectedId(null)}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              title="Tutup panel"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Inspector Sub-Tabs */}
          <div className="mt-4 grid grid-cols-3 border-b border-slate-200 text-xs font-semibold">
            {(["detail", "file", "sesi"] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => setInspectorTab(tab)}
                className={`border-b-2 py-2 capitalize transition-colors ${
                  inspectorTab === tab
                    ? "border-[#163A70] text-[#0F274A]"
                    : "border-transparent text-slate-500 hover:text-slate-700"
                }`}
              >
                {tab === "detail"
                  ? "Detail"
                  : tab === "file"
                  ? `File (${selectedTransfers.length})`
                  : `Sesi (${selectedSessions.length})`}
              </button>
            ))}
          </div>

          {inspectorTab === "detail" && (
            <div className="mt-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">ID Perangkat</span>
                <button
                  onClick={() =>
                    onCopy(
                      "ID Perangkat",
                      formatDeskId(selectedItem.record.id)
                    )
                  }
                  className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-800 hover:text-[#1D4ED8]"
                >
                  {formatDeskId(selectedItem.record.id)}
                  <Copy className="h-3 w-3 text-slate-400" />
                </button>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Alamat (IP)</span>
                <button
                  onClick={() =>
                    selectedItem.record.last_ip &&
                    onCopy("Alamat IP", selectedItem.record.last_ip)
                  }
                  className="inline-flex items-center gap-1.5 font-mono font-medium text-slate-800"
                >
                  {selectedItem.record.last_ip || "—"}
                  {selectedItem.record.last_ip && (
                    <Copy className="h-3 w-3 text-slate-400" />
                  )}
                </button>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Sistem Operasi</span>
                <span className="font-medium text-slate-800">
                  {selectedItem.record.os_label}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Versi Agen</span>
                <span className="font-mono text-slate-700">
                  {selectedItem.record.agent_version}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Terakhir Aktif</span>
                <span className="text-slate-700">
                  {selectedItem.online
                    ? "Aktif Sekarang"
                    : selectedItem.record.last_connected_at}
                </span>
              </div>

              {selectedItem.record.tags.length > 0 && (
                <div className="pt-1">
                  <div className="mb-1 text-slate-500">Tag</div>
                  <div className="flex flex-wrap gap-1">
                    {selectedItem.record.tags.map((tg) => (
                      <span
                        key={tg}
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${tagBadgeClasses(
                          tagColorByName.get(tg) || "slate"
                        )}`}
                      >
                        {tg}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {inspectorTab === "file" && (
            <div className="mt-4 space-y-2 text-xs">
              {selectedTransfers.length === 0 ? (
                <div className="rounded-xl bg-[#F8FAFD] p-3 text-center text-slate-400">
                  Belum ada log transfer file dengan perangkat ini.
                </div>
              ) : (
                selectedTransfers.slice(0, 5).map((t) => (
                  <div
                    key={t.id}
                    className="rounded-xl border border-slate-100 bg-[#F8FAFD] p-2.5"
                  >
                    <div className="truncate font-semibold text-slate-800">
                      {t.file_name}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {t.direction === "upload" ? "Terkirim" : "Diambil"} ·{" "}
                      {formatBytes(t.size_bytes)} ·{" "}
                      {formatUnixDate(t.timestamp_unix)}
                    </div>
                  </div>
                ))
              )}
              <button
                onClick={() =>
                  onConnect({
                    targetInput: selectedItem.record.id,
                    mode: "files",
                  })
                }
                className="w-full rounded-xl border border-slate-200 py-2 text-xs font-semibold text-[#163A70] hover:bg-slate-50"
              >
                Buka Explorer File Jarak Jauh
              </button>
            </div>
          )}

          {inspectorTab === "sesi" && (
            <div className="mt-4 space-y-2 text-xs">
              {selectedSessions.length === 0 ? (
                <div className="rounded-xl bg-[#F8FAFD] p-3 text-center text-slate-400">
                  Belum ada riwayat sesi dengan perangkat ini.
                </div>
              ) : (
                selectedSessions.slice(0, 5).map((s) => (
                  <div
                    key={s.id}
                    className="rounded-xl border border-slate-100 bg-[#F8FAFD] p-2.5"
                  >
                    <div className="flex justify-between font-semibold text-slate-800">
                      <span>{s.operator}</span>
                      <span>{formatDuration(s.duration_secs)}</span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {formatUnixDate(s.started_at_unix)} · {s.status}
                    </div>
                  </div>
                ))
              )}
              <button
                onClick={() => onNavigate("sessions")}
                className="inline-flex w-full items-center justify-center gap-1 rounded-xl border border-slate-200 py-2 text-xs font-semibold text-[#163A70] hover:bg-slate-50"
              >
                <History className="h-3.5 w-3.5" /> Lihat Semua Riwayat
              </button>
            </div>
          )}

          {/* Aksi Cepat */}
          <div className="mt-5 border-t border-slate-100 pt-4">
            <div className="mb-2.5 text-xs font-bold text-[#0F274A]">
              Aksi Cepat
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() =>
                  onConnect({
                    targetInput: selectedItem.record.id,
                    mode: "remote",
                  })
                }
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#163A70] px-3 py-2 text-xs font-semibold text-white hover:bg-[#1e4b8f]"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Remote Control
              </button>
              <button
                onClick={() =>
                  onConnect({
                    targetInput: selectedItem.record.id,
                    mode: "files",
                  })
                }
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                Transfer File
              </button>
              <button
                onClick={() => onNavigate("remote")}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Layers className="h-3.5 w-3.5" />
                Multi-Sesi
              </button>
              <button
                onClick={() => setModalDevice(selectedItem.record)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Edit3 className="h-3.5 w-3.5" />
                Edit Info
              </button>
            </div>
          </div>
        </aside>
      )}

      {modalDevice && (
        <DeviceModal
          initial={modalDevice === "new" ? null : modalDevice}
          groups={identity.groups}
          tags={identity.tags}
          onSave={onUpsertDevice}
          onClose={() => setModalDevice(null)}
        />
      )}
    </div>
  );
}
