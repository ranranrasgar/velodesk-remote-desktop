import { useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  Check,
  CheckCheck,
  Download,
  FileText,
  MessageSquare,
  Monitor,
  Paperclip,
  Scissors,
  Search,
  Send,
  Trash2,
} from "lucide-react";
import type {
  ChatMessageRecord,
  HostIdentity,
  IncomingHostSession,
  LanPeerInfo,
  OutgoingViewerSession,
} from "../../lib/types";
import { formatBytes, formatDeskId } from "../../lib/format";

interface ChatPageProps {
  identity: HostIdentity;
  lanPeers: LanPeerInfo[];
  outgoingSessions: OutgoingViewerSession[];
  incomingSessions: IncomingHostSession[];
  chatMessages: ChatMessageRecord[];
  selectedPeerId: string | null;
  onSelectPeer: (peerId: string) => void;
  onSendChatText: (peerId: string, peerName: string, text: string) => Promise<void>;
  onSendChatFile: (peerId: string, peerName: string, file: File) => Promise<void>;
  onSaveAttachment: (msg: ChatMessageRecord) => Promise<void>;
  onClearPeerChat: (peerId: string) => Promise<void>;
  onOpenSnipForPeer: (peerId: string) => void;
  onConnectRemote: (peerId: string) => void;
}

interface ChatContactRow {
  peerId: string;
  name: string;
  online: boolean;
  viaSession: boolean;
  lastIp?: string | null;
  lastMsg?: ChatMessageRecord;
}

export function ChatPage({
  identity,
  lanPeers,
  outgoingSessions,
  incomingSessions,
  chatMessages,
  selectedPeerId,
  onSelectPeer,
  onSendChatText,
  onSendChatFile,
  onSaveAttachment,
  onClearPeerChat,
  onOpenSnipForPeer,
  onConnectRemote,
}: ChatPageProps) {
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [previewImg, setPreviewImg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const contacts = useMemo<ChatContactRow[]>(() => {
    const map = new Map<string, ChatContactRow>();
    const lanMap = new Map(lanPeers.map((p) => [p.device_id, p]));
    const activeOut = new Set(
      outgoingSessions.filter((s) => s.status === "connected").map((s) => s.targetId)
    );
    const activeIn = new Set(
      incomingSessions.filter((s) => s.status === "active").map((s) => s.viewerId)
    );

    for (const lp of lanPeers) {
      map.set(lp.device_id, {
        peerId: lp.device_id,
        name: lp.device_name,
        online: true,
        viaSession: activeOut.has(lp.device_id) || activeIn.has(lp.device_id),
        lastIp: lp.ip,
      });
    }

    for (const s of outgoingSessions) {
      if (s.status !== "closed") {
        map.set(s.targetId, {
          peerId: s.targetId,
          name: s.hostName,
          online: true,
          viaSession: s.status === "connected",
          lastIp: s.hostIp,
        });
      }
    }

    for (const d of identity.devices) {
      const lp = lanMap.get(d.id);
      if (!map.has(d.id)) {
        map.set(d.id, {
          peerId: d.id,
          name: d.alias,
          online: Boolean(lp) || activeOut.has(d.id) || activeIn.has(d.id),
          viaSession: activeOut.has(d.id) || activeIn.has(d.id),
          lastIp: lp?.ip ?? d.last_ip,
        });
      }
    }

    for (const m of chatMessages) {
      const pid = m.peer_id;
      const existing = map.get(pid);
      if (existing) {
        if (!existing.lastMsg || m.ts_ms > existing.lastMsg.ts_ms) {
          existing.lastMsg = m;
        }
      } else {
        map.set(pid, {
          peerId: pid,
          name: m.peer_name || formatDeskId(pid),
          online: lanMap.has(pid) || activeOut.has(pid) || activeIn.has(pid),
          viaSession: activeOut.has(pid) || activeIn.has(pid),
          lastMsg: m,
        });
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return (b.lastMsg?.ts_ms ?? 0) - (a.lastMsg?.ts_ms ?? 0);
    });
  }, [lanPeers, outgoingSessions, incomingSessions, identity.devices, chatMessages]);

  const filteredContacts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.peerId.toLowerCase().includes(q)
    );
  }, [contacts, search]);

  const activeContact =
    contacts.find((c) => c.peerId === selectedPeerId) ??
    filteredContacts[0] ??
    null;

  const thread = useMemo(() => {
    if (!activeContact) return [];
    return chatMessages.filter((m) => m.peer_id === activeContact.peerId);
  }, [chatMessages, activeContact]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeContact || !draft.trim() || sending) return;
    const text = draft.trim();
    setDraft("");
    setSending(true);
    try {
      await onSendChatText(activeContact.peerId, activeContact.name, text);
    } finally {
      setSending(false);
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !activeContact) return;
    setSending(true);
    try {
      await onSendChatFile(activeContact.peerId, activeContact.name, file);
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <div className="grid h-[calc(100vh-124px)] grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Left Conversation Sidebar */}
        <aside className="flex flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs xl:col-span-4">
          <div className="border-b border-slate-100 p-3.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari perangkat atau percakapan..."
                className="w-full rounded-xl border border-slate-200 bg-[#F8FAFD] py-2 pl-9 pr-3 text-xs focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
            {filteredContacts.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                Belum ada perangkat online atau kontak tersimpan untuk diajak
                chat. Pastikan perangkat lain menjalankan VeloDesk di LAN yang
                sama.
              </div>
            ) : (
              filteredContacts.map((c) => {
                const isActive = activeContact?.peerId === c.peerId;
                return (
                  <button
                    key={c.peerId}
                    onClick={() => onSelectPeer(c.peerId)}
                    className={`flex w-full items-center gap-3 px-4 py-3 text-left transition-colors ${
                      isActive ? "bg-[#EEF4FF]" : "hover:bg-[#F8FAFD]"
                    }`}
                  >
                    <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-[#163A70]">
                      <Monitor className="h-5 w-5" />
                      <span
                        className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white ${
                          c.online ? "bg-emerald-500" : "bg-slate-300"
                        }`}
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-bold text-[#0F274A]">
                          {c.name}
                        </span>
                        {c.lastMsg && (
                          <span className="text-[10px] text-slate-400">
                            {new Date(c.lastMsg.ts_ms).toLocaleTimeString(
                              "id-ID",
                              { hour: "2-digit", minute: "2-digit" }
                            )}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-slate-500">
                        {c.lastMsg
                          ? c.lastMsg.kind === "image"
                            ? "📷 Screenshot / Gambar"
                            : c.lastMsg.kind === "file"
                            ? `📎 ${c.lastMsg.file_name}`
                            : c.lastMsg.text
                          : c.online
                          ? `Online · ${c.lastIp || formatDeskId(c.peerId)}`
                          : `Offline · ${formatDeskId(c.peerId)}`}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Live Chat Thread */}
        <section className="flex flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs xl:col-span-8">
          {!activeContact ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-xs text-slate-400">
              <MessageSquare className="mb-2 h-8 w-8 text-slate-300" />
              Pilih perangkat di panel sebelah kiri untuk mulai berkirim pesan,
              gambar Snip Tool, atau dokumen.
            </div>
          ) : (
            <>
              {/* Thread Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#EEF4FF] text-[#163A70]">
                    <Monitor className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-[#0F274A]">
                        {activeContact.name}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          activeContact.online
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-slate-100 text-slate-500"
                        }`}
                      >
                        ●{" "}
                        {activeContact.viaSession
                          ? "Sesi Remote Aktif"
                          : activeContact.online
                          ? "Online LAN"
                          : "Offline"}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {formatDeskId(activeContact.peerId)}
                      {activeContact.lastIp
                        ? ` · ${activeContact.lastIp}`
                        : ""}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => onOpenSnipForPeer(activeContact.peerId)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Scissors className="h-3.5 w-3.5 text-[#163A70]" />
                    Kirim Snip
                  </button>
                  <button
                    onClick={() => onConnectRemote(activeContact.peerId)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#163A70] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1e4b8f]"
                  >
                    <Monitor className="h-3.5 w-3.5" />
                    Remote Layar
                  </button>
                  {thread.length > 0 && (
                    <button
                      onClick={() => void onClearPeerChat(activeContact.peerId)}
                      className="rounded-xl border border-slate-200 p-1.5 text-rose-600 hover:bg-rose-50"
                      title="Hapus riwayat chat perangkat ini"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>

              {/* Message Feed */}
              <div className="flex-1 space-y-3 overflow-y-auto bg-[#F8FAFD] p-5">
                {thread.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center text-center text-xs text-slate-400">
                    <MessageSquare className="mb-2 h-6 w-6 text-slate-300" />
                    Belum ada pesan dengan {activeContact.name}. Pesan dan
                    hasil Snip dapat dikirim langsung ke perangkat LAN yang
                    sedang aktif.
                  </div>
                ) : (
                  thread.map((m) => (
                    <div
                      key={m.id}
                      className={`flex flex-col ${
                        m.is_self ? "items-end" : "items-start"
                      }`}
                    >
                      <div className="mb-1 flex items-center gap-1.5 text-[10px] text-slate-400">
                        <span className="font-semibold text-slate-600">
                          {m.is_self ? "Anda" : m.sender_name}
                        </span>
                        <span>
                          {new Date(m.ts_ms).toLocaleTimeString("id-ID", {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </div>
                      <div
                        className={`max-w-lg rounded-2xl px-4 py-2.5 text-xs shadow-2xs ${
                          m.is_self
                            ? "bg-[#E2EEFF] text-[#0F274A]"
                            : "border border-slate-200 bg-white text-slate-800"
                        }`}
                      >
                        {m.kind === "image" && m.data_url && (
                          <div className="mb-2 overflow-hidden rounded-xl border border-slate-200/70 bg-white">
                            <img
                              src={m.data_url}
                              alt={m.file_name || "Gambar"}
                              onClick={() => setPreviewImg(m.data_url || null)}
                              className="max-h-64 w-full cursor-pointer object-contain bg-slate-50"
                            />
                            <div className="flex items-center justify-between px-3 py-1.5 text-[11px] text-slate-500">
                              <span>{m.file_name || "screenshot.png"}</span>
                              <button
                                onClick={() => void onSaveAttachment(m)}
                                className="inline-flex items-center gap-1 font-semibold text-[#1D4ED8] hover:underline"
                              >
                                <Download className="h-3.5 w-3.5" /> Simpan
                              </button>
                            </div>
                          </div>
                        )}

                        {m.kind === "file" && (
                          <div className="mb-1.5 flex items-center justify-between gap-3 rounded-xl border border-blue-200 bg-white p-2.5">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <FileText className="h-5 w-5 shrink-0 text-blue-600" />
                              <div className="min-w-0">
                                <div className="truncate font-bold text-[#0F274A]">
                                  {m.file_name}
                                </div>
                                <div className="text-[10px] text-emerald-700">
                                  {m.file_size ? formatBytes(m.file_size) : ""}{" "}
                                  · Berhasil dikirim
                                </div>
                              </div>
                            </div>
                            {m.data_url && (
                              <button
                                onClick={() => void onSaveAttachment(m)}
                                className="rounded-lg p-1.5 text-[#163A70] hover:bg-blue-50"
                                title="Unduh / Simpan File"
                              >
                                <Download className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        )}

                        {m.text && (
                          <div className="whitespace-pre-wrap break-words leading-relaxed">
                            {m.text}
                          </div>
                        )}

                        {m.is_self && (
                          <div className="mt-1 flex justify-end text-[#1D4ED8]">
                            {m.delivered ? (
                              <CheckCheck className="h-3.5 w-3.5" />
                            ) : (
                              <Check className="h-3.5 w-3.5 opacity-50" />
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Message Composer */}
              <form
                onSubmit={handleSend}
                className="flex items-center gap-2 border-t border-slate-200 bg-white px-4 py-3"
              >
                <input
                  ref={fileRef}
                  type="file"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-50"
                  title="Lampirkan file atau gambar"
                >
                  <Paperclip className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onOpenSnipForPeer(activeContact.peerId)}
                  className="rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-50"
                  title="Ambil Screenshot & Kirim"
                >
                  <Scissors className="h-4 w-4" />
                </button>
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={`Kirim pesan ke ${activeContact.name}...`}
                  className="flex-1 rounded-xl border border-slate-200 bg-[#F8FAFD] px-3.5 py-2 text-xs focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!draft.trim() || sending}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#163A70] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1e4b8f] disabled:opacity-40"
                >
                  <Send className="h-3.5 w-3.5" />
                  Kirim
                </button>
              </form>
            </>
          )}
        </section>
      </div>

      {previewImg && (
        <div
          onClick={() => setPreviewImg(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-6 backdrop-blur-xs"
        >
          <img
            src={previewImg}
            alt="Preview"
            className="max-h-full max-w-full rounded-xl shadow-2xl"
          />
        </div>
      )}
    </>
  );
}
