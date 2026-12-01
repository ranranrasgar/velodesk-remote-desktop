import { useCallback, useState } from "react";
import {
  AlertCircle,
  Loader2,
  Monitor,
  Play,
  Plus,
  RotateCcw,
  Settings,
  X,
} from "lucide-react";
import type { AssembledFrame } from "../../lib/packetCodec";
import type {
  ChatMessageRecord,
  ClipboardSnippet,
  ControlMessage,
  HostIdentity,
  LanPeerInfo,
  NavTab,
  OutgoingViewerSession,
  QualityPreset,
  TransferLogEntry,
} from "../../lib/types";
import { formatDeskId } from "../../lib/format";
import { RemoteSessionView } from "../RemoteSessionView";

interface RemoteWorkspacePageProps {
  identity: HostIdentity;
  lanPeers: LanPeerInfo[];
  sessions: OutgoingViewerSession[];
  activeSessionId: string | null;
  fileProgress: string | null;
  cursorBySession: Record<string, string>;
  audioMutedBySession: Record<string, boolean>;
  hasActiveCall: boolean;
  chatMessages: ChatMessageRecord[];
  clipboardBySession: Map<string, ClipboardSnippet[]>;
  transferHistory: TransferLogEntry[];
  subscribeFrames: (
    sessionId: string,
    cb: (frame: AssembledFrame) => void
  ) => () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onSelectSession: (sessionId: string) => void;
  onCloseSession: (sessionId: string) => void;
  onToggleHostAudio: (sessionId: string) => void;
  onStartCall: (sessionId: string, withVideo: boolean) => void;
  onConnect: (opts: { targetInput: string; mode: "remote" | "files" }) => void;
  onSwitchToFiles: (sessionId: string) => void;
  onSendControl: (sessionId: string, msg: ControlMessage) => void;
  onSendFile: (sessionId: string, file: File) => void;
  onSendChatText: (sessionId: string, text: string) => void;
  onSendChatFile: (sessionId: string, file: File) => void;
  onSaveChatAttachment: (msg: ChatMessageRecord) => void;
  onPullRemoteClipboard: (sessionId: string) => void;
  onPushLocalClipboard: (sessionId: string) => void;
  onCopyRemoteText: (sessionId: string) => void;
  onCopySnippetText: (text: string) => void;
  onCaptureSnip: (sessionId: string, dataUrl: string) => void;
  onSelectMonitor: (sessionId: string, index: number) => void;
  onChangeQuality: (
    sessionId: string,
    preset: QualityPreset,
    maxFps: number
  ) => void;
  onNavigate: (tab: NavTab) => void;
}

export function RemoteWorkspacePage({
  identity,
  lanPeers,
  sessions,
  activeSessionId,
  fileProgress,
  cursorBySession,
  audioMutedBySession,
  hasActiveCall,
  chatMessages,
  clipboardBySession,
  transferHistory,
  subscribeFrames,
  isFullscreen,
  onToggleFullscreen,
  onSelectSession,
  onCloseSession,
  onToggleHostAudio,
  onStartCall,
  onConnect,
  onSwitchToFiles,
  onSendControl,
  onSendFile,
  onSendChatText,
  onSendChatFile,
  onSaveChatAttachment,
  onPullRemoteClipboard,
  onPushLocalClipboard,
  onCopyRemoteText,
  onCopySnippetText,
  onCaptureSnip,
  onSelectMonitor,
  onChangeQuality,
  onNavigate,
}: RemoteWorkspacePageProps) {
  const [quickId, setQuickId] = useState("");
  const openSessions = sessions.filter((s) => s.status !== "closed");
  const activeSession =
    openSessions.find((s) => s.sessionId === activeSessionId) ??
    openSessions[0] ??
    null;

  const activeSid = activeSession?.sessionId ?? null;
  const subscribeActiveFrames = useCallback(
    (cb: (frame: AssembledFrame) => void) =>
      activeSid ? subscribeFrames(activeSid, cb) : () => {},
    [subscribeFrames, activeSid]
  );

  if (!activeSession) {
    return (
      <div className="mx-auto max-w-3xl space-y-5 pt-4">
        {/* Quick Connect Banner (matches screenshot thumbnail #2) */}
        <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#EEF4FF] text-[#163A70]">
              <Monitor className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-base font-bold text-[#0F274A]">
                Remote Desktop
              </h2>
              <p className="text-xs text-slate-500">
                Kendalikan komputer lain secara aman, cepat, dilengkapi Chat,
                Snip & Copy Text.
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (quickId.trim()) {
                onConnect({ targetInput: quickId.trim(), mode: "remote" });
              }
            }}
            className="mt-4 flex gap-2"
          >
            <input
              value={quickId}
              onChange={(e) => setQuickId(e.target.value)}
              placeholder="Masukkan ID Desk, IP LAN, atau nama perangkat..."
              className="flex-1 rounded-xl border border-slate-200 bg-[#F8FAFD] px-4 py-2.5 text-xs focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
            />
            <button
              type="submit"
              disabled={!quickId.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#163A70] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#1e4b8f] disabled:opacity-40"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              Hubungkan
            </button>
          </form>
        </div>

        {/* Saved & LAN Online Devices Quick List */}
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-bold text-[#0F274A]">
              Perangkat Online & Tersimpan
            </span>
            <button
              onClick={() => onNavigate("devices")}
              className="text-xs font-semibold text-[#1D4ED8] hover:underline"
            >
              Kelola Semua Perangkat →
            </button>
          </div>

          {lanPeers.length === 0 && identity.devices.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 bg-[#F8FAFD] p-6 text-center text-xs text-slate-400">
              Belum ada peer terdeteksi di LAN atau tersimpan. Buka VeloDesk di
              komputer kedua pada jaringan yang sama atau masukkan IP tujuan di
              atas.
            </div>
          ) : (
            <div className="space-y-2">
              {lanPeers.map((p) => (
                <div
                  key={p.device_id}
                  className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-[#F8FAFD] px-3.5 py-2.5 text-xs"
                >
                  <div className="flex items-center gap-2.5">
                    <Monitor className="h-4 w-4 text-[#163A70]" />
                    <div>
                      <div className="font-bold text-[#0F274A]">
                        {p.device_name}{" "}
                        <span className="ml-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                          ● Online LAN
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {p.formatted_id} · {p.ip}
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() =>
                      onConnect({ targetInput: p.device_id, mode: "remote" })
                    }
                    className="rounded-xl bg-[#163A70] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1e4b8f]"
                  >
                    Hubungkan
                  </button>
                </div>
              ))}

              {identity.devices
                .filter((d) => !lanPeers.some((lp) => lp.device_id === d.id))
                .slice(0, 5)
                .map((d) => (
                  <div
                    key={d.id}
                    className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-white px-3.5 py-2.5 text-xs"
                  >
                    <div className="flex items-center gap-2.5">
                      <Monitor className="h-4 w-4 text-slate-400" />
                      <div>
                        <div className="font-bold text-[#0F274A]">
                          {d.alias}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {formatDeskId(d.id)}{" "}
                          {d.last_ip ? `· ${d.last_ip}` : ""}
                        </div>
                      </div>
                    </div>
                    <button
                      onClick={() =>
                        onConnect({ targetInput: d.id, mode: "remote" })
                      }
                      className="rounded-xl border border-slate-200 px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Hubungkan
                    </button>
                  </div>
                ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  const sessionChat = chatMessages.filter(
    (m) => m.peer_id === activeSession.targetId
  );

  return (
    <div
      className={
        isFullscreen
          ? "fixed inset-0 z-40 h-screen w-screen bg-black"
          : "flex h-full min-h-[260px] flex-col gap-2.5"
      }
    >
      {/* Multi-Session Tab Strip — hidden in zero-frame Fullscreen */}
      {!isFullscreen && (
        <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
          {openSessions.map((s) => {
            const isCurrent = s.sessionId === activeSession.sessionId;
            return (
              <div
                key={s.sessionId}
                onClick={() => onSelectSession(s.sessionId)}
                className={`group flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  isCurrent
                    ? "border-[#163A70] bg-[#163A70] text-white shadow-xs"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    s.status === "connected"
                      ? "bg-emerald-400"
                      : "bg-amber-400 animate-pulse"
                  }`}
                />
                <span className="max-w-36 truncate">{s.hostName}</span>
                <span
                  className={`font-mono text-[10px] ${
                    isCurrent ? "text-blue-200" : "text-slate-400"
                  }`}
                >
                  {formatDeskId(s.targetId)}
                </span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseSession(s.sessionId);
                  }}
                  className={`rounded p-0.5 ${
                    isCurrent
                      ? "text-white/80 hover:bg-white/20"
                      : "text-slate-400 hover:bg-slate-200"
                  }`}
                  title="Putuskan & Tutup Tab"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}

          <button
            onClick={() => onNavigate("home")}
            className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-dashed border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-[#163A70] hover:text-[#163A70]"
          >
            <Plus className="h-3.5 w-3.5" />
            Sesi Baru
          </button>
        </div>
      )}

      {/* Active Session Body */}
      <div className="min-h-0 flex-1">
        {activeSession.status !== "connected" ? (
          <div className="flex h-full flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-xs">
            {activeSession.error ? (
              <>
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-50 text-rose-600">
                  <AlertCircle className="h-6 w-6" />
                </div>
                <div className="mt-3 text-sm font-bold text-[#0F274A]">
                  Gagal Menghubungkan ke {activeSession.hostName}
                </div>
                <div className="mt-2 max-w-md rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs leading-relaxed text-rose-700">
                  {activeSession.error}
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <button
                    onClick={() => {
                      const target =
                        activeSession.hostIp || activeSession.targetId;
                      const mode =
                        activeSession.desiredTab === "files"
                          ? "files"
                          : "remote";
                      onCloseSession(activeSession.sessionId);
                      if (target) {
                        onConnect({ targetInput: target, mode });
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#163A70] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Coba Lagi
                  </button>
                  <button
                    onClick={() => onNavigate("settings")}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-[#0F274A] hover:bg-slate-50"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    Pengaturan Relay
                  </button>
                  <button
                    onClick={() => onCloseSession(activeSession.sessionId)}
                    className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                  >
                    Tutup
                  </button>
                </div>
              </>
            ) : (
              <>
                <Loader2 className="h-8 w-8 animate-spin text-[#1D4ED8]" />
                <div className="mt-3 text-sm font-bold text-[#0F274A]">
                  Menghubungkan ke {activeSession.hostName}...
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  {activeSession.status === "awaiting_pin"
                    ? "Menunggu verifikasi PIN atau Kata Sandi Sesi..."
                    : activeSession.status === "connecting"
                    ? "Menyiapkan jalur video & kendali P2P terenkripsi..."
                    : "Mengirim permintaan koneksi ke host..."}
                </div>
                <button
                  onClick={() => onCloseSession(activeSession.sessionId)}
                  className="mt-4 rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Batalkan Koneksi
                </button>
              </>
            )}
          </div>
        ) : (
          <RemoteSessionView
            session={activeSession}
            subscribeFrames={subscribeActiveFrames}
            rttMs={activeSession.rttMs}
            transportRoute={activeSession.transportRoute}
            fps={activeSession.fps}
            remoteCursor={cursorBySession[activeSession.sessionId] || "default"}
            hostAudioMuted={Boolean(audioMutedBySession[activeSession.sessionId])}
            hasActiveCall={hasActiveCall}
            fileProgress={fileProgress}
            chatMessages={sessionChat}
            clipboardSnippets={
              clipboardBySession.get(activeSession.sessionId) ?? []
            }
            transferHistory={transferHistory}
            isFullscreen={isFullscreen}
            onToggleFullscreen={onToggleFullscreen}
            onToggleHostAudio={() => onToggleHostAudio(activeSession.sessionId)}
            onStartVoiceCall={() => onStartCall(activeSession.sessionId, false)}
            onStartVideoCall={() => onStartCall(activeSession.sessionId, true)}
            onSendControl={(msg) => onSendControl(activeSession.sessionId, msg)}
            onSendFile={(file) => onSendFile(activeSession.sessionId, file)}
            onSendChatText={(txt) =>
              onSendChatText(activeSession.sessionId, txt)
            }
            onSendChatFile={(file) =>
              onSendChatFile(activeSession.sessionId, file)
            }
            onSaveChatAttachment={onSaveChatAttachment}
            onPullRemoteClipboard={() =>
              onPullRemoteClipboard(activeSession.sessionId)
            }
            onPushLocalClipboard={() =>
              onPushLocalClipboard(activeSession.sessionId)
            }
            onCopyRemoteText={() => onCopyRemoteText(activeSession.sessionId)}
            onCopySnippetText={onCopySnippetText}
            onCaptureSnip={(url) =>
              onCaptureSnip(activeSession.sessionId, url)
            }
            onSelectMonitor={(idx) =>
              onSelectMonitor(activeSession.sessionId, idx)
            }
            onChangeQuality={(p, fps) =>
              onChangeQuality(activeSession.sessionId, p, fps)
            }
            onSwitchToFiles={() => onSwitchToFiles(activeSession.sessionId)}
            onDisconnect={() => onCloseSession(activeSession.sessionId)}
          />
        )}
      </div>
    </div>
  );
}
