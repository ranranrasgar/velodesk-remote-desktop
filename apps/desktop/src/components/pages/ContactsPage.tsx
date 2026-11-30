import { useMemo, useState } from "react";
import {
  Copy,
  FileText,
  Folder,
  FolderOpen,
  Monitor,
  Plus,
  Search,
  Share2,
  Star,
  Tag,
  Trash2,
  UserPlus,
} from "lucide-react";
import type {
  DeviceRecord,
  HostIdentity,
  LanPeerInfo,
  NavTab,
  TagDef,
} from "../../lib/types";
import { formatDeskId, tagBadgeClasses } from "../../lib/format";
import { DeviceModal, InviteModal } from "../DeviceModal";

interface ContactsPageProps {
  identity: HostIdentity;
  lanPeers: LanPeerInfo[];
  onUpsertDevice: (record: DeviceRecord) => Promise<void>;
  onDeleteDevice: (id: string) => Promise<void>;
  onAddGroup: (name: string) => Promise<void>;
  onDeleteGroup: (name: string) => Promise<void>;
  onAddTag: (tag: TagDef) => Promise<void>;
  onDeleteTag: (name: string) => Promise<void>;
  onConnect: (opts: { targetInput: string; mode: "remote" | "files" }) => void;
  onCopy: (label: string, text: string) => void;
  onNavigate: (tab: NavTab) => void;
}

export function ContactsPage({
  identity,
  lanPeers,
  onUpsertDevice,
  onDeleteDevice,
  onAddGroup,
  onDeleteGroup,
  onAddTag,
  onDeleteTag,
  onConnect,
  onCopy,
  onNavigate,
}: ContactsPageProps) {
  const [selectedGroup, setSelectedGroup] = useState<string>("all");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<"name" | "online">("name");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newGroupName, setNewGroupName] = useState("");
  const [showAddGroup, setShowAddGroup] = useState(false);
  const [newTagName, setNewTagName] = useState("");
  const [newTagColor, setNewTagColor] = useState("blue");
  const [showAddTag, setShowAddTag] = useState(false);
  const [modalDevice, setModalDevice] = useState<DeviceRecord | null | "new">(
    null
  );
  const [showInvite, setShowInvite] = useState(false);
  const [editingNotes, setEditingNotes] = useState<string | null>(null);

  const onlineSet = useMemo(
    () => new Map(lanPeers.map((p) => [p.device_id, p])),
    [lanPeers]
  );

  const tagColorMap = useMemo(
    () => new Map(identity.tags.map((t) => [t.name, t.color])),
    [identity.tags]
  );

  const favorites = useMemo(
    () => identity.devices.filter((d) => d.favorite),
    [identity.devices]
  );

  const filteredContacts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = identity.devices.filter((d) => {
      if (selectedGroup === "__favorites__" && !d.favorite) return false;
      if (
        selectedGroup !== "all" &&
        selectedGroup !== "__favorites__" &&
        d.group !== selectedGroup
      ) {
        return false;
      }
      if (selectedTag && !d.tags.includes(selectedTag)) return false;
      if (!q) return true;
      return (
        d.alias.toLowerCase().includes(q) ||
        d.id.toLowerCase().includes(q) ||
        formatDeskId(d.id).toLowerCase().includes(q) ||
        d.group.toLowerCase().includes(q)
      );
    });

    list.sort((a, b) => {
      if (sortBy === "online") {
        const ao = onlineSet.has(a.id) ? 1 : 0;
        const bo = onlineSet.has(b.id) ? 1 : 0;
        if (ao !== bo) return bo - ao;
      }
      return a.alias.localeCompare(b.alias);
    });
    return list;
  }, [identity.devices, selectedGroup, selectedTag, search, sortBy, onlineSet]);

  const selectedContact =
    identity.devices.find((d) => d.id === selectedId) ??
    filteredContacts[0] ??
    null;

  const handleSaveNotes = async (contact: DeviceRecord, notes: string) => {
    await onUpsertDevice({ ...contact, notes });
    setEditingNotes(null);
  };

  const handleToggleContactTag = async (contact: DeviceRecord, tag: string) => {
    const exists = contact.tags.includes(tag);
    await onUpsertDevice({
      ...contact,
      tags: exists
        ? contact.tags.filter((t) => t !== tag)
        : [...contact.tags, tag],
    });
  };

  return (
    <div className="space-y-4">
      {/* Top Action Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white px-5 py-3.5 shadow-xs">
        <div className="text-xs text-slate-500">
          Simpan kontak perangkat rekan tim, kelompokkan berdasarkan lokasi,
          dan akses dalam satu klik.
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setModalDevice("new")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#163A70] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1e4b8f]"
          >
            <Plus className="h-4 w-4" />
            Tambah Kontak
          </button>
          <button
            onClick={() => setShowInvite(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Share2 className="h-3.5 w-3.5" />
            Bagikan Undangan
          </button>
        </div>
      </div>

      {/* 3-Column Enterprise Contact Manager */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Left Column: Grup Perangkat & Tag */}
        <aside className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs xl:col-span-3">
          {/* Grup Perangkat */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-bold text-[#0F274A]">
                Grup Perangkat
              </span>
              <button
                onClick={() => setShowAddGroup((v) => !v)}
                className="rounded-lg border border-slate-200 p-1 text-slate-600 hover:bg-slate-50"
                title="Tambah Grup Baru"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>

            {showAddGroup && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newGroupName.trim()) return;
                  await onAddGroup(newGroupName.trim());
                  setNewGroupName("");
                  setShowAddGroup(false);
                }}
                className="mb-2 flex gap-1.5"
              >
                <input
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  placeholder="Nama grup..."
                  className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-[#163A70] px-2.5 py-1 text-[11px] font-semibold text-white"
                >
                  Simpan
                </button>
              </form>
            )}

            <div className="space-y-1 text-xs">
              <button
                onClick={() => setSelectedGroup("all")}
                className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 font-medium ${
                  selectedGroup === "all"
                    ? "bg-[#EEF4FF] font-bold text-[#163A70]"
                    : "text-slate-600 hover:bg-slate-50"
                }`}
              >
                <span className="flex items-center gap-2">
                  <Folder className="h-3.5 w-3.5" />
                  Semua Kontak
                </span>
                <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px]">
                  {identity.devices.length}
                </span>
              </button>

              <button
                onClick={() => setSelectedGroup("__favorites__")}
                className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 font-medium ${
                  selectedGroup === "__favorites__"
                    ? "bg-[#EEF4FF] font-bold text-[#163A70]"
                    : "text-slate-600 hover:bg-slate-50"
                }`}
              >
                <span className="flex items-center gap-2">
                  <Star className="h-3.5 w-3.5 text-amber-400" />
                  Favorit
                </span>
                <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px]">
                  {favorites.length}
                </span>
              </button>

              {identity.groups.map((grp) => {
                const count = identity.devices.filter(
                  (d) => d.group === grp
                ).length;
                return (
                  <div
                    key={grp}
                    className={`group flex items-center justify-between rounded-xl px-2.5 py-2 font-medium ${
                      selectedGroup === grp
                        ? "bg-[#EEF4FF] font-bold text-[#163A70]"
                        : "text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    <button
                      onClick={() => setSelectedGroup(grp)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{grp}</span>
                    </button>
                    <div className="flex items-center gap-1">
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px]">
                        {count}
                      </span>
                      {identity.groups.length > 1 && (
                        <button
                          onClick={() => onDeleteGroup(grp)}
                          className="hidden rounded p-0.5 text-rose-500 hover:bg-rose-50 group-hover:inline-flex"
                          title="Hapus Grup"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Tag */}
          <div className="border-t border-slate-100 pt-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-bold text-[#0F274A]">
                <Tag className="h-3.5 w-3.5" /> Tag
              </span>
              <button
                onClick={() => setShowAddTag((v) => !v)}
                className="rounded-lg border border-slate-200 p-1 text-slate-600 hover:bg-slate-50"
                title="Tambah Tag Baru"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>

            {showAddTag && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newTagName.trim()) return;
                  await onAddTag({
                    name: newTagName.trim(),
                    color: newTagColor,
                  });
                  setNewTagName("");
                  setShowAddTag(false);
                }}
                className="mb-2 space-y-1.5 rounded-xl bg-slate-50 p-2"
              >
                <input
                  value={newTagName}
                  onChange={(e) => setNewTagName(e.target.value)}
                  placeholder="Nama tag..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs"
                />
                <div className="flex items-center justify-between">
                  <select
                    value={newTagColor}
                    onChange={(e) => setNewTagColor(e.target.value)}
                    className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px]"
                  >
                    <option value="blue">Biru</option>
                    <option value="rose">Merah</option>
                    <option value="emerald">Hijau</option>
                    <option value="amber">Kuning</option>
                    <option value="slate">Abu-abu</option>
                  </select>
                  <button
                    type="submit"
                    className="rounded-lg bg-[#163A70] px-2.5 py-1 text-[11px] font-semibold text-white"
                  >
                    Tambah
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-1 text-xs">
              {identity.tags.map((tag) => {
                const cnt = identity.devices.filter((d) =>
                  d.tags.includes(tag.name)
                ).length;
                const active = selectedTag === tag.name;
                return (
                  <div
                    key={tag.name}
                    className={`group flex items-center justify-between rounded-xl px-2.5 py-1.5 ${
                      active
                        ? "bg-[#EEF4FF] font-semibold text-[#163A70]"
                        : "text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    <button
                      onClick={() =>
                        setSelectedTag((prev) =>
                          prev === tag.name ? null : tag.name
                        )
                      }
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span
                        className={`h-2.5 w-2.5 rounded-full ${
                          tag.color === "rose"
                            ? "bg-rose-400"
                            : tag.color === "blue"
                            ? "bg-blue-400"
                            : tag.color === "emerald"
                            ? "bg-emerald-400"
                            : tag.color === "amber"
                            ? "bg-amber-400"
                            : "bg-slate-400"
                        }`}
                      />
                      <span className="truncate">{tag.name}</span>
                    </button>
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] text-slate-400">{cnt}</span>
                      <button
                        onClick={() => onDeleteTag(tag.name)}
                        className="hidden rounded p-0.5 text-rose-500 hover:bg-rose-50 group-hover:inline-flex"
                        title="Hapus Tag"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </aside>

        {/* Center Column: Favorit Strip + Contact Table */}
        <section className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs xl:col-span-5">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari perangkat atau kontak..."
                className="w-full rounded-xl border border-slate-200 bg-[#F8FAFD] py-2 pl-9 pr-3 text-xs focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
              />
            </div>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as "name" | "online")}
              className="rounded-xl border border-slate-200 bg-[#F8FAFD] px-2.5 py-2 text-xs text-slate-700"
            >
              <option value="name">Urutkan: Nama (A-Z)</option>
              <option value="online">Urutkan: Online Dulu</option>
            </select>
          </div>

          {/* Favorit Horizontal Strip */}
          {favorites.length > 0 && (
            <div>
              <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[#0F274A]">
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                Favorit ({favorites.length})
              </div>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {favorites.map((fav) => {
                  const isOn = onlineSet.has(fav.id);
                  return (
                    <button
                      key={fav.id}
                      onClick={() => setSelectedId(fav.id)}
                      className={`min-w-28 shrink-0 rounded-xl border p-2.5 text-left transition-colors ${
                        selectedContact?.id === fav.id
                          ? "border-[#163A70] bg-[#EEF4FF]"
                          : "border-slate-200 bg-[#F8FAFD] hover:bg-slate-100"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <Monitor className="h-4 w-4 text-[#163A70]" />
                        <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                      </div>
                      <div className="mt-1.5 truncate text-xs font-bold text-[#0F274A]">
                        {fav.alias}
                      </div>
                      <div
                        className={`text-[10px] font-semibold ${
                          isOn ? "text-emerald-600" : "text-slate-400"
                        }`}
                      >
                        ● {isOn ? "Online" : "Offline"}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Contact Table */}
          <div>
            <div className="mb-2 text-xs font-bold text-[#0F274A]">
              Daftar Kontak ({filteredContacts.length})
            </div>

            {filteredContacts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-[#F8FAFD] p-8 text-center text-xs text-slate-400">
                Belum ada kontak di kategori ini. Klik <b>+ Tambah Kontak</b>{" "}
                untuk menambahkan perangkat rekan Anda.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200/80">
                {filteredContacts.map((c) => {
                  const isOnline = onlineSet.has(c.id);
                  const isSel = selectedContact?.id === c.id;
                  return (
                    <div
                      key={c.id}
                      onClick={() => setSelectedId(c.id)}
                      className={`flex cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-xs ${
                        isSel ? "bg-[#EEF4FF]" : "bg-white hover:bg-[#F8FAFD]"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Monitor className="h-4 w-4 shrink-0 text-slate-500" />
                        <div className="min-w-0">
                          <div className="truncate font-bold text-[#0F274A]">
                            {c.alias}
                          </div>
                          <div className="truncate text-[10px] text-slate-500">
                            {c.group} ·{" "}
                            <span className="font-mono">
                              {formatDeskId(c.id)}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <div className="hidden gap-1 sm:flex">
                          {c.tags.slice(0, 2).map((tg) => (
                            <span
                              key={tg}
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${tagBadgeClasses(
                                tagColorMap.get(tg) || "slate"
                              )}`}
                            >
                              {tg}
                            </span>
                          ))}
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            isOnline
                              ? "bg-emerald-50 text-emerald-700"
                              : "bg-slate-100 text-slate-500"
                          }`}
                        >
                          ● {isOnline ? "Online" : "Offline"}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Right Column: Contact Inspector */}
        <aside className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs xl:col-span-4">
          {!selectedContact ? (
            <div className="flex h-full min-h-64 items-center justify-center text-center text-xs text-slate-400">
              Pilih kontak di sebelah kiri untuk melihat detail & catatan.
            </div>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-3">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EEF4FF] text-[#163A70]">
                    <Monitor className="h-6 w-6" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-[#0F274A]">
                      {selectedContact.alias}
                    </h3>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        onlineSet.has(selectedContact.id)
                          ? "bg-emerald-50 text-emerald-700"
                          : "bg-slate-100 text-slate-500"
                      }`}
                    >
                      ●{" "}
                      {onlineSet.has(selectedContact.id)
                        ? "Online"
                        : "Offline"}
                    </span>
                  </div>
                </div>
                <button
                  onClick={() =>
                    onUpsertDevice({
                      ...selectedContact,
                      favorite: !selectedContact.favorite,
                    })
                  }
                  className="rounded-lg p-1.5 hover:bg-slate-100"
                >
                  <Star
                    className={`h-4 w-4 ${
                      selectedContact.favorite
                        ? "fill-amber-400 text-amber-400"
                        : "text-slate-300"
                    }`}
                  />
                </button>
              </div>

              <div>
                <div className="mb-1 text-[11px] font-medium text-slate-500">
                  ID Perangkat
                </div>
                <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2">
                  <span className="font-mono text-sm font-bold text-[#0F274A]">
                    {formatDeskId(selectedContact.id)}
                  </span>
                  <button
                    onClick={() =>
                      onCopy("ID Kontak", formatDeskId(selectedContact.id))
                    }
                    className="text-slate-400 hover:text-slate-700"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div>
                <div className="mb-1 text-[11px] font-medium text-slate-500">
                  Alamat LAN / VPN
                </div>
                <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2">
                  <span className="font-mono text-slate-700">
                    {onlineSet.get(selectedContact.id)?.ws_url ??
                      selectedContact.last_ip ??
                      "—"}
                  </span>
                  {selectedContact.last_ip && (
                    <button
                      onClick={() =>
                        onCopy("Alamat LAN", selectedContact.last_ip || "")
                      }
                      className="text-slate-400 hover:text-slate-700"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div>
                <div className="mb-1 text-[11px] font-medium text-slate-500">
                  Grup
                </div>
                <select
                  value={selectedContact.group}
                  onChange={(e) =>
                    onUpsertDevice({
                      ...selectedContact,
                      group: e.target.value,
                    })
                  }
                  className="w-full rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-xs text-slate-800"
                >
                  {Array.from(
                    new Set([...identity.groups, selectedContact.group])
                  ).map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="mb-1 text-[11px] font-medium text-slate-500">
                  Tag (klik untuk pasang / lepas)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {identity.tags.map((t) => {
                    const active = selectedContact.tags.includes(t.name);
                    return (
                      <button
                        key={t.name}
                        onClick={() =>
                          handleToggleContactTag(selectedContact, t.name)
                        }
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition-all ${
                          active
                            ? tagBadgeClasses(t.color) +
                              " ring-2 ring-[#163A70]"
                            : "bg-slate-100 text-slate-400 hover:bg-slate-200"
                        }`}
                      >
                        {t.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-slate-500">
                  <span>Keterangan</span>
                  {editingNotes !== null && (
                    <button
                      onClick={() =>
                        handleSaveNotes(selectedContact, editingNotes)
                      }
                      className="font-bold text-[#1D4ED8]"
                    >
                      Simpan
                    </button>
                  )}
                </div>
                <textarea
                  rows={2}
                  value={
                    editingNotes !== null
                      ? editingNotes
                      : selectedContact.notes
                  }
                  onChange={(e) => setEditingNotes(e.target.value)}
                  onBlur={() => {
                    if (editingNotes !== null) {
                      handleSaveNotes(selectedContact, editingNotes);
                    }
                  }}
                  placeholder="Tambahkan keterangan lokasi atau peran perangkat..."
                  className="w-full rounded-xl border border-slate-200 bg-[#F8FAFD] p-2.5 text-xs text-slate-700 focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
                />
              </div>

              {/* Aksi Cepat */}
              <div className="border-t border-slate-100 pt-3">
                <div className="mb-2 font-bold text-[#0F274A]">Aksi Cepat</div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() =>
                      onConnect({
                        targetInput: selectedContact.id,
                        mode: "remote",
                      })
                    }
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#163A70] px-3 py-2 font-semibold text-white hover:bg-[#1e4b8f]"
                  >
                    <Monitor className="h-3.5 w-3.5" />
                    Remote Control
                  </button>
                  <button
                    onClick={() =>
                      onConnect({
                        targetInput: selectedContact.id,
                        mode: "files",
                      })
                    }
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    Transfer File
                  </button>
                  <button
                    onClick={() => setShowInvite(true)}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    Berbagi Akses
                  </button>
                  <button
                    onClick={() => onNavigate("sessions")}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    Detail & Log
                  </button>
                </div>

                <div className="mt-2 flex justify-between">
                  <button
                    onClick={() => setModalDevice(selectedContact)}
                    className="text-[11px] font-semibold text-[#1D4ED8] hover:underline"
                  >
                    Edit Detail Lengkap
                  </button>
                  <button
                    onClick={() => onDeleteDevice(selectedContact.id)}
                    className="text-[11px] font-semibold text-rose-600 hover:underline"
                  >
                    Hapus Kontak
                  </button>
                </div>
              </div>
            </div>
          )}
        </aside>
      </div>

      {modalDevice && (
        <DeviceModal
          initial={modalDevice === "new" ? null : modalDevice}
          groups={identity.groups}
          tags={identity.tags}
          onSave={onUpsertDevice}
          onClose={() => setModalDevice(null)}
        />
      )}

      {showInvite && (
        <InviteModal
          formattedId={identity.formatted_id}
          localWsUrl={identity.local_ws_url}
          pin={identity.pin}
          onCopy={onCopy}
          onClose={() => setShowInvite(false)}
        />
      )}
    </div>
  );
}
