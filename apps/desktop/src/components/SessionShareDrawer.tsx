import { useRef, useState, type ChangeEvent } from "react";
import {
  Check,
  CheckCheck,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Download,
  FileText,
  FolderOpen,
  MessageSquare,
  Paperclip,
  Pin,
  Scissors,
  Send,
  X,
} from "lucide-react";
import type {
  ChatMessageRecord,
  ClipboardSnippet,
  OutgoingViewerSession,
  TransferLogEntry,
} from "../lib/types";
import { formatBytes, formatUnixDate } from "../lib/format";

interface SessionShareDrawerProps {
  session: OutgoingViewerSession;
  messages: ChatMessageRecord[];
  clipboardSnippets: ClipboardSnippet[];
  transferHistory: TransferLogEntry[];
  pinned: boolean;
  onTogglePin: () => void;
  onClose: () => void;
  onSendChatText: (text: string) => void;
  onSendChatFile: (file: File, caption?: string) => void;
  onTriggerSnipToChat: () => void;
  onPullRemoteClipboard: () => void;
  onPushLocalClipboard: () => void;
  onCopyRemoteSelection: () => void;
  onSaveAttachment: (msg: ChatMessageRecord) => void;
  onCopySnippetText: (text: string) => void;
  onOpenDualPane: () => void;
}

export function SessionShareDrawer({
  session,
  messages,
  clipboardSnippets,
  transferHistory,
  pinned,
  onTogglePin,
  onClose,
  onSendChatText,
  onSendChatFile,
  onTriggerSnipToChat,
  onPullRemoteClipboard,
  onPushLocalClipboard,
  onCopyRemoteSelection,
  onSaveAttachment,
  onCopySnippetText,
  onOpenDualPane,
}: SessionShareDrawerProps) {
  const [drawerTab, setDrawerTab] = useState<"chat" | "file" | "clipboard">(
    "chat"
  );
  const [draftText, setDraftText] = useState("");
  const [previewImg, setPreviewImg] = useState<string | null>(null);
  const attachRef = useRef<HTMLInputElement>(null);

  const sessionTransfers = transferHistory.filter(
    (t) => t.peer_id === session.targetId
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const t = draftText.trim();
    if (!t) return;
    onSendChatText(t);
    setDraftText("");
  };

  const handleAttach = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) {
      onSendChatFile(f);
      e.target.value = "";
    }
  };

  return (
    <>
      <aside className="flex h-full w-80 shrink-0 flex-col border-l border-slate-200 bg-white">
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2 text-xs font-bold text-[#0F274A]">
            <MessageSquare className="h-4 w-4 text-[#1D4ED8]" />
            Chat & Berbagi
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={onTogglePin}
              className={`rounded-lg p-1.5 transition-colors ${
                pinned
                  ? "bg-blue-50 text-[#1D4ED8]"
                  : "text-slate-400 hover:bg-slate-100"
              }`}
              title={pinned ? "Lepas pin panel" : "Sematkan panel"}
            >
              <Pin className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              title="Tutup panel"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* 3 Drawer Tabs: Chat | File | Clipboard */}
        <div className="grid grid-cols-3 border-b border-slate-200 text-xs font-semibold">
          <button
            onClick={() => setDrawerTab("chat")}
            className={`border-b-2 py-2.5 transition-colors ${
              drawerTab === "chat"
                ? "border-[#163A70] text-[#163A70]"
                : "border-transparent text-slate-500 hover:text-slate-700"
            }`}
          >
            Chat ({messages.length})
          </button>
          <button
            onClick={() => setDrawerTab("file")}
            className={`border-b-2 py-2.5 transition-colors ${
              drawerTab === "file"
                ? "border-[#163A70] text-[#163A70]"
                : "border-transparent text-slate-500 hover:text-slate-700"
            }`}
          >
            File ({sessionTransfers.length})
          </button>
          <button
            onClick={() => setDrawerTab("clipboard")}
            className={`border-b-2 py-2.5 transition-colors ${
              drawerTab === "clipboard"
                ? "border-[#163A70] text-[#163A70]"
                : "border-transparent text-slate-500 hover:text-slate-700"
            }`}
          >
            Clipboard
          </button>
        </div>

        {/* TAB 1: CHAT */}
        {drawerTab === "chat" && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex-1 space-y-3 overflow-y-auto bg-[#F8FAFD] p-3">
              {messages.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center p-4 text-center text-xs text-slate-400">
                  <MessageSquare className="mb-2 h-6 w-6 text-slate-300" />
                  Kirim pesan teks, lampiran dokumen, atau hasil Snip langsung ke{" "}
                  <b className="text-slate-600">{session.hostName}</b>.
                </div>
              ) : (
                messages.map((m) => {
                  const timeStr = new Date(m.ts_ms).toLocaleTimeString("id-ID", {
                    hour: "2-digit",
                    minute: "2-digit",
                  });
                  return (
                    <div
                      key={m.id}
                      className={`flex flex-col ${
                        m.is_self ? "items-end" : "items-start"
                      }`}
                    >
                      <div className="mb-0.5 flex items-center gap-1.5 text-[10px] text-slate-400">
                        <span className="font-semibold text-slate-600">
                          {m.is_self ? "Anda" : m.sender_name}
                        </span>
                        <span>{timeStr}</span>
                      </div>

                      <div
                        className={`max-w-[92%] rounded-2xl px-3 py-2 text-xs shadow-2xs ${
                          m.is_self
                            ? "bg-[#E2EEFF] text-[#0F274A]"
                            : "border border-slate-200 bg-white text-slate-800"
                        }`}
                      >
                        {m.kind === "image" && m.data_url && (
                          <div className="mb-1.5 overflow-hidden rounded-xl border border-slate-200/70 bg-white">
                            <img
                              src={m.data_url}
                              alt={m.file_name || "Screenshot"}
                              onClick={() => setPreviewImg(m.data_url || null)}
                              className="max-h-40 w-full cursor-pointer object-cover hover:opacity-95"
                            />
                            <div className="flex items-center justify-between px-2 py-1 text-[10px] text-slate-500">
                              <span className="truncate">
                                {m.file_name || "screenshot.png"}
                              </span>
                              <button
                                onClick={() => onSaveAttachment(m)}
                                className="inline-flex items-center gap-0.5 font-semibold text-[#1D4ED8] hover:underline"
                              >
                                <Download className="h-3 w-3" /> Simpan
                              </button>
                            </div>
                          </div>
                        )}

                        {m.kind === "file" && (
                          <div className="mb-1 flex items-center justify-between gap-2 rounded-xl border border-blue-200 bg-white p-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <FileText className="h-5 w-5 shrink-0 text-blue-600" />
                              <div className="min-w-0">
                                <div className="truncate font-bold text-[#0F274A]">
                                  {m.file_name || "Lampiran"}
                                </div>
                                <div className="text-[10px] text-emerald-700">
                                  {m.file_size
                                    ? `${formatBytes(m.file_size)} · `
                                    : ""}
                                  Berhasil dikirim
                                </div>
                              </div>
                            </div>
                            {m.data_url && (
                              <button
                                onClick={() => onSaveAttachment(m)}
                                className="rounded-lg p-1 text-[#163A70] hover:bg-blue-50"
                                title="Simpan File"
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
                              <CheckCheck className="h-3 w-3" />
                            ) : (
                              <Check className="h-3 w-3 opacity-50" />
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Composer */}
            <form
              onSubmit={handleSubmit}
              className="flex items-center gap-1.5 border-t border-slate-200 bg-white p-2.5"
            >
              <input
                ref={attachRef}
                type="file"
                onChange={handleAttach}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => attachRef.current?.click()}
                className="rounded-xl p-2 text-slate-500 hover:bg-slate-100 hover:text-[#163A70]"
                title="Lampirkan file atau gambar"
              >
                <Paperclip className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={onTriggerSnipToChat}
                className="rounded-xl p-2 text-slate-500 hover:bg-slate-100 hover:text-[#163A70]"
                title="Potong layar & kirim screenshot ke chat"
              >
                <Scissors className="h-4 w-4" />
              </button>
              <input
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                placeholder="Ketik pesan..."
                className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-xs focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
              />
              <button
                type="submit"
                disabled={!draftText.trim()}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#163A70] text-white hover:bg-[#1e4b8f] disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </form>
          </div>
        )}

        {/* TAB 2: FILE */}
        {drawerTab === "file" && (
          <div className="flex flex-1 flex-col justify-between p-3 text-xs">
            <div className="space-y-2 overflow-y-auto">
              {sessionTransfers.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 bg-[#F8FAFD] p-5 text-center text-slate-400">
                  Belum ada file ditransfer dengan {session.hostName}.
                </div>
              ) : (
                sessionTransfers.slice(0, 12).map((f) => (
                  <div
                    key={f.id}
                    className="rounded-xl border border-slate-100 bg-[#F8FAFD] p-2.5"
                  >
                    <div className="truncate font-bold text-[#0F274A]">
                      {f.file_name}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {f.direction === "upload" ? "Terkirim" : "Diambil"} ·{" "}
                      {formatBytes(f.size_bytes)} ·{" "}
                      {formatUnixDate(f.timestamp_unix)}
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="space-y-2 border-t border-slate-100 pt-3">
              <button
                onClick={() => attachRef.current?.click()}
                className="w-full rounded-xl border border-slate-200 py-2 font-semibold text-slate-700 hover:bg-slate-50"
              >
                Kirim File ke {session.hostName}
              </button>
              <button
                onClick={onOpenDualPane}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#163A70] py-2 font-semibold text-white hover:bg-[#1e4b8f]"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                Buka Explorer Dual-Pane
              </button>
            </div>
          </div>
        )}

        {/* TAB 3: CLIPBOARD */}
        {drawerTab === "clipboard" && (
          <div className="flex flex-1 flex-col p-3 text-xs">
            <div className="space-y-2">
              <button
                onClick={onCopyRemoteSelection}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#163A70] px-3 py-2 font-semibold text-white hover:bg-[#1e4b8f]"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy Text Terpilih Remote (Ctrl+C)
              </button>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={onPullRemoteClipboard}
                  className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 px-2 py-2 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <ClipboardCopy className="h-3.5 w-3.5" />
                  Ambil Remote
                </button>
                <button
                  onClick={onPushLocalClipboard}
                  className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 px-2 py-2 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <ClipboardPaste className="h-3.5 w-3.5" />
                  Kirim Lokal
                </button>
              </div>
            </div>

            <div className="mt-4 flex-1 space-y-2 overflow-y-auto">
              <div className="text-[11px] font-bold text-slate-500">
                Riwayat Clipboard Sesi ({clipboardSnippets.length})
              </div>
              {clipboardSnippets.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 bg-[#F8FAFD] p-4 text-center text-slate-400">
                  Klik <b>Copy Text</b> atau sinkronkan clipboard untuk melihat
                  teks yang disalin.
                </div>
              ) : (
                clipboardSnippets.map((clip) => (
                  <div
                    key={clip.id}
                    className="rounded-xl border border-slate-200/80 bg-[#F8FAFD] p-2.5"
                  >
                    <div className="mb-1 flex items-center justify-between text-[10px] text-slate-500">
                      <span className="font-semibold text-[#163A70]">
                        {clip.direction === "to_remote"
                          ? "Dikirim ke Remote"
                          : clip.direction === "copy_text"
                          ? "Salin Teks Remote"
                          : "Diambil dari Remote"}
                      </span>
                      <button
                        onClick={() => onCopySnippetText(clip.text)}
                        className="font-semibold text-[#1D4ED8] hover:underline"
                      >
                        Salin
                      </button>
                    </div>
                    <div className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] text-slate-800">
                      {clip.text}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </aside>

      {/* Lightbox Image Preview */}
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
