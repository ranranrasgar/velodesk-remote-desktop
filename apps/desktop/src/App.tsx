import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { CallOverlay } from "./components/CallOverlay";
import { PinPromptModal } from "./components/DeviceModal";
import { HomePage } from "./components/pages/HomePage";
import { clearSessionCanvasCache } from "./components/RemoteSessionView";
import { Sidebar } from "./components/Sidebar";
import { TopHeader } from "./components/TopHeader";
import { WindowResizeHandles } from "./components/WindowResizeHandles";
import { RemoteAudioPlayer } from "./lib/audioPlayer";
import { CallSessionManager, type CallUiState } from "./lib/callManager";

const ChatPage = lazy(() =>
  import("./components/pages/ChatPage").then((m) => ({ default: m.ChatPage }))
);
const ContactsPage = lazy(() =>
  import("./components/pages/ContactsPage").then((m) => ({
    default: m.ContactsPage,
  }))
);
const DevicesPage = lazy(() =>
  import("./components/pages/DevicesPage").then((m) => ({
    default: m.DevicesPage,
  }))
);
const FileTransferPage = lazy(() =>
  import("./components/pages/FileTransferPage").then((m) => ({
    default: m.FileTransferPage,
  }))
);
const RemoteWorkspacePage = lazy(() =>
  import("./components/pages/RemoteWorkspacePage").then((m) => ({
    default: m.RemoteWorkspacePage,
  }))
);
const SessionsPage = lazy(() =>
  import("./components/pages/SessionsPage").then((m) => ({
    default: m.SessionsPage,
  }))
);
const SettingsPage = lazy(() =>
  import("./components/pages/SettingsPage").then((m) => ({
    default: m.SettingsPage,
  }))
);
const SnipPage = lazy(() =>
  import("./components/pages/SnipPage").then((m) => ({ default: m.SnipPage }))
);
import {
  encodeFileChunk,
  uuidToBytes16,
  type AssembledFrame,
} from "./lib/packetCodec";
import { formatDeskId } from "./lib/format";
import { SignalingClient } from "./lib/signaling";
import { PeerTransport } from "./lib/transport";
import type {
  ChatMessageRecord,
  ClipboardSnippet,
  ControlMessage,
  DeviceRecord,
  HostFsActionResult,
  HostFsDownloadPayload,
  HostIdentity,
  IncomingHostSession,
  LanPeerInfo,
  LanStatusSnapshot,
  LocalFsListResult,
  NavTab,
  NotificationItem,
  OutgoingViewerSession,
  Platform,
  QualityPreset,
  SessionLogEntry,
  SignalingMessage,
  TagDef,
  TransferLogEntry,
  TransferQueueItem,
} from "./lib/types";

interface PendingPinPrompt {
  sessionId: string;
  targetId: string;
  hostLabel: string;
  salt: string;
  nonce: string;
  unattendedAvailable: boolean;
}

interface IncomingHostUpload {
  destDir: string | null;
  fileName: string;
  size: number;
  chunks: Uint8Array[];
  received: number;
}

interface PendingViewerDownload {
  transferId: string;
  fileId: string;
  fileName: string;
  size: number;
  localDestDir: string;
  peerId: string;
  peerName: string;
  chunks: Uint8Array[];
  received: number;
  startedAt: number;
  resolve: () => void;
  reject: (err: Error) => void;
}

interface PendingChatAttachment {
  msgId: string;
  peerId: string;
  peerName: string;
  senderId: string;
  senderName: string;
  fileName: string;
  mime: string;
  size: number;
  isImage: boolean;
  caption: string;
  tsMs: number;
  chunks: Uint8Array[];
  received: number;
}

function toHex16Key(id: string): string {
  return id.replace(/-/g, "").slice(0, 32).padEnd(32, "0");
}

function bytesToDataUrl(u8: Uint8Array, mime: string): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    binary += String.fromCharCode(...u8.subarray(i, i + chunk));
  }
  return `data:${mime || "application/octet-stream"};base64,${btoa(binary)}`;
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const idx = dataUrl.indexOf(",");
  const b64 = idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function playIncomingPingSound() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(740, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(980, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
    window.setTimeout(() => void ctx.close().catch(() => {}), 450);
  } catch {
    // Ignore audio context restriction
  }
}

export function App() {
  const [identity, setIdentity] = useState<HostIdentity | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  const [lanPeers, setLanPeers] = useState<LanPeerInfo[]>([]);
  const [signalingStatus, setSignalingStatus] = useState<
    "connecting" | "online" | "offline"
  >("offline");
  const [localHubReady, setLocalHubReady] = useState(false);
  const [isElevated, setIsElevated] = useState(true);

  const [navTab, setNavTab] = useState<NavTab>("home");
  const [incomingSessions, setIncomingSessions] = useState<
    IncomingHostSession[]
  >([]);
  const [outgoingSessions, setOutgoingSessions] = useState<
    OutgoingViewerSession[]
  >([]);
  const [activeOutgoingId, setActiveOutgoingId] = useState<string | null>(null);

  const [pinPrompt, setPinPrompt] = useState<PendingPinPrompt | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [toast, setToast] = useState<{
    id: string;
    message: string;
    kind: "info" | "success" | "warning" | "error";
  } | null>(null);
  const [queue, setQueue] = useState<TransferQueueItem[]>([]);
  const [fileProgress, setFileProgress] = useState<string | null>(null);

  const [chatMessages, setChatMessages] = useState<ChatMessageRecord[]>([]);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [selectedChatPeerId, setSelectedChatPeerId] = useState<string | null>(
    null
  );
  const [snipDraftImageUrl, setSnipDraftImageUrl] = useState<string | null>(
    null
  );
  const [snipTargetPeerId, setSnipTargetPeerId] = useState<string | null>(null);
  const [clipboardBySession, setClipboardBySession] = useState<
    Map<string, ClipboardSnippet[]>
  >(() => new Map());
  const [cursorBySession, setCursorBySession] = useState<
    Record<string, string>
  >({});
  const [audioMutedBySession, setAudioMutedBySession] = useState<
    Record<string, boolean>
  >({});
  const [activeCall, setActiveCall] = useState<CallUiState | null>(null);

  const cloudSignalingRef = useRef<SignalingClient | null>(null);
  const localHostHubRef = useRef<SignalingClient | null>(null);
  const audioPlayersRef = useRef<Map<string, RemoteAudioPlayer>>(new Map());
  const callManagerRef = useRef<CallSessionManager | null>(null);
  const identityRef = useRef<HostIdentity | null>(null);
  const navTabRef = useRef<NavTab>("home");
  const outgoingSessionsRef = useRef<OutgoingViewerSession[]>([]);
  const incomingSessionsRef = useRef<IncomingHostSession[]>([]);

  // Per-session transport & signaling maps (supports Multi-Sesi cleanly)
  const viewerTransportsRef = useRef<Map<string, PeerTransport>>(new Map());
  const viewerSigsRef = useRef<
    Map<string, { sig: SignalingClient; ownsSocket: boolean }>
  >(new Map());
  const frameListenersBySessionRef = useRef<
    Map<string, Set<(frame: AssembledFrame) => void>>
  >(new Map());
  const fpsCountersRef = useRef<
    Map<string, { count: number; windowStart: number }>
  >(new Map());
  const pendingSecretsRef = useRef<Map<string, string>>(new Map());
  const connectTimersRef = useRef<Map<string, number>>(new Map());

  // Host per-session maps
  const hostTransportsRef = useRef<Map<string, PeerTransport>>(new Map());
  const hostStreamSocketsRef = useRef<Map<string, WebSocket>>(new Map());
  const hostControlSocketsRef = useRef<Map<string, WebSocket>>(new Map());
  const hostSessionMetaRef = useRef<
    Map<
      string,
      {
        viewerId: string;
        viewerName: string;
        mode: "pin_or_password" | "interactive_prompt";
        sig: SignalingClient;
        startedAt: number;
      }
    >
  >(new Map());

  // File Transfer & FS RPC maps
  const incomingHostDestDirsRef = useRef<
    Map<string, { destDir: string | null; fileName: string; size: number }>
  >(new Map());
  const incomingHostUploadsRef = useRef<Map<string, IncomingHostUpload>>(
    new Map()
  );
  const pendingFsListResolversRef = useRef<
    Map<string, (res: LocalFsListResult) => void>
  >(new Map());
  const pendingFsOpResolversRef = useRef<
    Map<string, (res: { ok: boolean; message: string }) => void>
  >(new Map());
  const pendingViewerDownloadsRef = useRef<Map<string, PendingViewerDownload>>(
    new Map()
  );
  const transferControlRef = useRef<
    Map<string, { paused: boolean; cancelled: boolean }>
  >(new Map());
  const pendingClipboardReqsRef = useRef<
    Map<string, { sessionId: string; mode: "pull" | "copy_text" }>
  >(new Map());
  const pendingChatAttachHostRef = useRef<Map<string, PendingChatAttachment>>(
    new Map()
  );
  const pendingChatAttachViewerRef = useRef<Map<string, PendingChatAttachment>>(
    new Map()
  );

  identityRef.current = identity;
  navTabRef.current = navTab;
  outgoingSessionsRef.current = outgoingSessions;
  incomingSessionsRef.current = incomingSessions;

  const clearConnectTimer = useCallback((sessionId: string) => {
    const t = connectTimersRef.current.get(sessionId);
    if (t !== undefined) {
      window.clearTimeout(t);
      connectTimersRef.current.delete(sessionId);
    }
  }, []);

  const armConnectTimeout = useCallback(
    (sessionId: string, errorMessage: string, delayMs = 12000) => {
      clearConnectTimer(sessionId);
      const timer = window.setTimeout(() => {
        connectTimersRef.current.delete(sessionId);
        setOutgoingSessions((prev) =>
          prev.map((s) =>
            s.sessionId === sessionId && s.status !== "connected" && !s.error
              ? { ...s, error: errorMessage }
              : s
          )
        );
      }, delayMs);
      connectTimersRef.current.set(sessionId, timer);
    },
    [clearConnectTimer]
  );

  const appendChatRecordLocal = useCallback(
    async (rec: ChatMessageRecord) => {
      const updated = await invoke<ChatMessageRecord[]>(
        "append_chat_message",
        { message: rec }
      ).catch(() => null);
      if (updated) {
        setChatMessages(updated);
      } else {
        setChatMessages((prev) =>
          prev.some((m) => m.id === rec.id) ? prev : [...prev, rec]
        );
      }
      if (!rec.is_self && navTabRef.current !== "chat") {
        setUnreadChatCount((n) => n + 1);
      }
    },
    []
  );

  const pushClipboardSnippet = useCallback(
    (
      sessionId: string,
      direction: ClipboardSnippet["direction"],
      text: string
    ) => {
      if (!text) return;
      const snip: ClipboardSnippet = {
        id: crypto.randomUUID(),
        direction,
        text,
        ts: Date.now(),
      };
      setClipboardBySession((prev) => {
        const next = new Map(prev);
        const cur = next.get(sessionId) ?? [];
        next.set(sessionId, [snip, ...cur].slice(0, 30));
        return next;
      });
    },
    []
  );

  const pushNotification = useCallback(
    (
      title: string,
      detail: string,
      kind: NotificationItem["kind"] = "info",
      showToast = true
    ) => {
      const id = crypto.randomUUID();
      setNotifications((prev) => [
        { id, title, detail, ts: Date.now(), kind, read: false },
        ...prev.slice(0, 49),
      ]);
      if (showToast) {
        setToast({ id, message: `${title}: ${detail}`, kind });
        window.setTimeout(() => {
          setToast((cur) => (cur?.id === id ? null : cur));
        }, 3800);
      }
    },
    []
  );

  const showQuickToast = useCallback(
    (message: string, kind: "info" | "success" | "warning" | "error" = "info") => {
      const id = crypto.randomUUID();
      setToast({ id, message, kind });
      window.setTimeout(() => {
        setToast((cur) => (cur?.id === id ? null : cur));
      }, 3200);
    },
    []
  );

  useEffect(() => {
    const mgr = new CallSessionManager({
      sendControl: (sid, msg) => {
        const vt = viewerTransportsRef.current.get(sid);
        if (vt) return vt.sendControl(msg);
        const ht = hostTransportsRef.current.get(sid);
        if (ht) return ht.sendControl(msg);
        return false;
      },
      onStateChange: setActiveCall,
      onNotify: (text, tone) =>
        showQuickToast(text, tone === "warn" ? "warning" : tone),
    });
    callManagerRef.current = mgr;
    return () => {
      mgr.dispose();
      callManagerRef.current = null;
    };
  }, [showQuickToast]);

  const handleToggleHostAudio = useCallback((sessionId: string) => {
    setAudioMutedBySession((prev) => {
      const nextMuted = !prev[sessionId];
      const player = audioPlayersRef.current.get(sessionId);
      if (player) {
        player.setMuted(nextMuted);
      }
      viewerTransportsRef.current
        .get(sessionId)
        ?.sendControl({ type: "audio_toggle", enabled: !nextMuted });
      return { ...prev, [sessionId]: nextMuted };
    });
  }, []);

  const handleStartCall = useCallback(
    (sessionId: string, withVideo: boolean) => {
      const vs = outgoingSessionsRef.current.find(
        (s) => s.sessionId === sessionId
      );
      const sigEntry = viewerSigsRef.current.get(sessionId);
      const curId = identityRef.current;
      if (!vs || !sigEntry || !curId) {
        showQuickToast("Sesi remote belum siap untuk panggilan.", "warning");
        return;
      }
      void callManagerRef.current?.startCall({
        sessionId,
        peerName: vs.hostName,
        localName: curId.device_name,
        withVideo,
        iceServers: sigEntry.sig.iceServers,
      });
    },
    [showQuickToast]
  );

  const persistSessionStart = useCallback(
    async (entry: SessionLogEntry) => {
      const history = await invoke<SessionLogEntry[]>("record_session_start", {
        entry,
      }).catch(() => null);
      if (history) {
        setIdentity((prev) =>
          prev ? { ...prev, session_history: history } : null
        );
      }
    },
    []
  );

  const persistSessionEnd = useCallback(
    async (sessionId: string, status: string, startedAtMs: number) => {
      const durationSecs = Math.max(
        0,
        Math.floor((Date.now() - startedAtMs) / 1000)
      );
      const history = await invoke<SessionLogEntry[]>("record_session_end", {
        sessionId,
        status,
        durationSecs,
      }).catch(() => null);
      if (history) {
        setIdentity((prev) =>
          prev ? { ...prev, session_history: history } : null
        );
      }
    },
    []
  );

  const persistTransferLog = useCallback(async (entry: TransferLogEntry) => {
    const history = await invoke<TransferLogEntry[]>("record_transfer_log", {
      entry,
    }).catch(() => null);
    if (history) {
      setIdentity((prev) =>
        prev ? { ...prev, transfer_history: history } : null
      );
    }
  }, []);

  const stopHostSession = useCallback(
    async (sessionId: string, notifyPeer: boolean) => {
      const ws = hostStreamSocketsRef.current.get(sessionId);
      if (ws) {
        ws.close();
        hostStreamSocketsRef.current.delete(sessionId);
      }
      const ctrlWs = hostControlSocketsRef.current.get(sessionId);
      if (ctrlWs) {
        ctrlWs.close();
        hostControlSocketsRef.current.delete(sessionId);
      }
      await invoke("stop_host_stream", { sessionId }).catch(() => {});
      callManagerRef.current?.endCallsForSession(sessionId);
      const transport = hostTransportsRef.current.get(sessionId);
      const meta = hostSessionMetaRef.current.get(sessionId);

      if (transport) {
        if (notifyPeer && meta) {
          meta.sig.send({
            type: "disconnect",
            session_id: sessionId,
            target_id: transport.targetId,
            reason: "Host mengakhiri sesi",
          });
        }
        transport.close();
        hostTransportsRef.current.delete(sessionId);
      }

      if (meta) {
        await persistSessionEnd(sessionId, "selesai", meta.startedAt);
        hostSessionMetaRef.current.delete(sessionId);
      }
      setIncomingSessions((prev) =>
        prev.filter((s) => s.sessionId !== sessionId)
      );

      // Sync potential auto-refreshed PIN after host session ends
      if (identityRef.current?.settings.security.auto_refresh_pin_after_session) {
        const refreshed = await invoke<HostIdentity>("get_host_identity").catch(
          () => null
        );
        if (refreshed) {
          setIdentity(refreshed);
        }
      }
    },
    [persistSessionEnd]
  );

  // Send chunks reliably over host PeerTransport for FsDownloadRequest
  const sendHostDownloadPayload = useCallback(
    async (
      transport: PeerTransport,
      payload: HostFsDownloadPayload
    ): Promise<void> => {
      const fileIdBytes = uuidToBytes16(payload.file_id);
      transport.sendControl({
        type: "file_offer",
        file_id: payload.file_id,
        name: payload.file_name,
        size: payload.size,
      });

      const raw = new Uint8Array(payload.bytes);
      const chunkSize = 16 * 1024;
      let offset = 0;
      let sentSinceYield = 0;

      while (offset < raw.length) {
        await transport.waitForBulkBuffer();
        const end = Math.min(raw.length, offset + chunkSize);
        const slice = raw.subarray(offset, end);
        transport.sendBinaryPacket(encodeFileChunk(fileIdBytes, offset, slice));
        offset = end;
        sentSinceYield += chunkSize;
        if (sentSinceYield >= 128 * 1024) {
          sentSinceYield = 0;
          await new Promise((r) => window.setTimeout(r, 2));
        }
      }

      transport.sendControl({
        type: "file_complete",
        file_id: payload.file_id,
        sha256: payload.sha256,
      });
    },
    []
  );

  const beginHostStream = useCallback(
    async (sessionId: string, viewerId: string, sig: SignalingClient) => {
      const id = identityRef.current;
      const meta = hostSessionMetaRef.current.get(sessionId);
      if (!id) return;

      let streamStarted = false;
      let controlSocket: WebSocket | null = null;
      let controlSocketFailed = false;
      const inputQueue: ControlMessage[] = [];
      let drainingInputQueue = false;
      const drainInputQueue = async () => {
        if (drainingInputQueue) return;
        drainingInputQueue = true;
        try {
          while (inputQueue.length > 0 && hostTransportsRef.current.has(sessionId)) {
            if (controlSocket && controlSocket.readyState === WebSocket.OPEN) {
              const nextCtrl = inputQueue.shift()!;
              controlSocket.send(JSON.stringify(nextCtrl));
              continue;
            }
            if (
              controlSocket &&
              controlSocket.readyState === WebSocket.CONNECTING &&
              !controlSocketFailed
            ) {
              break; // Will flush immediately inside controlSocket.onopen
            }
            const nextCtrl = inputQueue.shift()!;
            await invoke("inject_remote_control", {
              sessionId,
              message: nextCtrl,
            }).catch(() => {});
          }
        } finally {
          drainingInputQueue = false;
        }
      };
      const enqueueControlInput = (ctrl: ControlMessage) => {
        if (
          controlSocket &&
          controlSocket.readyState === WebSocket.OPEN &&
          inputQueue.length === 0
        ) {
          // Fast path: send directly over local WebSocket completely off Tauri's UI thread!
          controlSocket.send(JSON.stringify(ctrl));
          return;
        }
        if (
          ctrl.type === "mouse_move" &&
          inputQueue.length > 0 &&
          inputQueue[inputQueue.length - 1].type === "mouse_move"
        ) {
          inputQueue[inputQueue.length - 1] = ctrl;
        } else {
          inputQueue.push(ctrl);
        }
        void drainInputQueue();
      };

      const startStreamWhenReady = async () => {
        if (streamStarted || !hostTransportsRef.current.has(sessionId)) return;
        streamStarted = true;
        const streamWsUrl = await invoke<string>("start_host_stream", {
          sessionId,
          monitorIndex: 0,
          preset: id.quality_preset,
          maxFps: id.max_fps,
        }).catch((err) => {
          console.error("start_host_stream error:", err);
          return "";
        });

        // Open off-UI-thread control socket so clicking Minimize/Maximize/Close or dragging
        // the Host VeloDesk window never stalls input behind a Win32 modal loop.
        const controlWsUrl = await invoke<string>("get_host_control_url", {
          sessionId,
        }).catch(() => "");
        if (controlWsUrl && hostTransportsRef.current.has(sessionId)) {
          const cws = new WebSocket(controlWsUrl);
          controlSocket = cws;
          hostControlSocketsRef.current.set(sessionId, cws);
          cws.onopen = () => {
            while (
              inputQueue.length > 0 &&
              cws.readyState === WebSocket.OPEN &&
              hostTransportsRef.current.has(sessionId)
            ) {
              cws.send(JSON.stringify(inputQueue.shift()!));
            }
          };
          cws.onerror = () => {
            controlSocketFailed = true;
            void drainInputQueue();
          };
          cws.onclose = () => {
            controlSocketFailed = true;
            void drainInputQueue();
          };
        }

        if (streamWsUrl && hostTransportsRef.current.has(sessionId)) {
          const ws = new WebSocket(streamWsUrl);
          ws.binaryType = "arraybuffer";
          ws.onopen = () => {
            void invoke("request_host_keyframe", { sessionId }).catch(() => {});
          };
          ws.onmessage = (ev) => {
            if (ev.data instanceof ArrayBuffer) {
              const t = hostTransportsRef.current.get(sessionId);
              if (t) {
                t.sendBinaryPacket(new Uint8Array(ev.data));
              }
            }
          };
          hostStreamSocketsRef.current.set(sessionId, ws);
        }
      };

      const transport = new PeerTransport({
        sessionId,
        targetId: viewerId,
        role: "host",
        iceServers: sig.iceServers,
        signaling: sig,
        preferRelayOnly: id.settings.connection.transport_protocol === "ws",
        callbacks: {
          onReady: () => {
            void startStreamWhenReady();
          },
          onControl: async (ctrl) => {
            if (ctrl.type === "select_monitor") {
              await invoke("set_host_stream_options", {
                sessionId,
                monitorIndex: ctrl.monitor_index,
                preset: null,
                maxFps: null,
              }).catch(() => {});
              return;
            }
            if (ctrl.type === "set_quality") {
              await invoke("set_host_stream_options", {
                sessionId,
                monitorIndex: null,
                preset: ctrl.preset,
                maxFps: ctrl.max_fps,
              }).catch(() => {});
              return;
            }
            if (ctrl.type === "request_keyframe") {
              await invoke("request_host_keyframe", { sessionId }).catch(
                () => {}
              );
              return;
            }
            if (ctrl.type === "audio_toggle") {
              await invoke("set_host_audio_enabled", {
                sessionId,
                enabled: ctrl.enabled,
              }).catch(() => {});
              return;
            }
            if (ctrl.type.startsWith("call_")) {
              await callManagerRef.current?.handleControl({
                sessionId,
                peerName: meta?.viewerName || formatDeskId(viewerId),
                localName: identityRef.current?.device_name || "Host",
                iceServers: sig.iceServers,
                msg: ctrl,
              });
              return;
            }
            if (
              ctrl.type === "fs_list_request" ||
              ctrl.type === "fs_mkdir_request" ||
              ctrl.type === "fs_delete_request" ||
              ctrl.type === "fs_download_request" ||
              ctrl.type === "clipboard_pull_request" ||
              ctrl.type === "copy_selection_request"
            ) {
              const res = await invoke<HostFsActionResult>(
                "handle_host_fs_control",
                { message: ctrl }
              ).catch(() => null);
              if (!res) return;
              if (res.response_control) {
                transport.sendControl(res.response_control);
              }
              if (res.download_payload) {
                await sendHostDownloadPayload(transport, res.download_payload);
              }
              return;
            }
            if (ctrl.type === "chat_text") {
              await appendChatRecordLocal({
                id: ctrl.msg_id,
                peer_id: viewerId,
                peer_name: meta?.viewerName || ctrl.sender_name,
                sender_id: ctrl.sender_id,
                sender_name: ctrl.sender_name,
                is_self: false,
                kind: "text",
                text: ctrl.text,
                ts_ms: ctrl.ts_ms,
                delivered: true,
              });
              showQuickToast(
                `Pesan dari ${ctrl.sender_name}: ${ctrl.text.slice(0, 48)}`,
                "info"
              );
              return;
            }
            if (ctrl.type === "chat_attachment_meta") {
              const hexKey = toHex16Key(ctrl.file_id);
              pendingChatAttachHostRef.current.set(hexKey, {
                msgId: ctrl.msg_id,
                peerId: viewerId,
                peerName: meta?.viewerName || ctrl.sender_name,
                senderId: ctrl.sender_id,
                senderName: ctrl.sender_name,
                fileName: ctrl.file_name,
                mime: ctrl.mime,
                size: ctrl.size,
                isImage: ctrl.is_image,
                caption: ctrl.caption,
                tsMs: ctrl.ts_ms,
                chunks: [],
                received: 0,
              });
              return;
            }
            if (ctrl.type === "fs_upload_init") {
              incomingHostDestDirsRef.current.set(toHex16Key(ctrl.file_id), {
                destDir: ctrl.dest_dir || null,
                fileName: ctrl.file_name,
                size: ctrl.size,
              });
              return;
            }
            if (ctrl.type === "file_offer") {
              const hexKey = toHex16Key(ctrl.file_id);
              if (!pendingChatAttachHostRef.current.has(hexKey)) {
                const initMeta = incomingHostDestDirsRef.current.get(hexKey);
                incomingHostDestDirsRef.current.delete(hexKey);
                incomingHostUploadsRef.current.set(hexKey, {
                  destDir: initMeta?.destDir ?? null,
                  fileName: ctrl.name,
                  size: ctrl.size,
                  chunks: [],
                  received: 0,
                });
              }
              transport.sendControl({
                type: "file_ack",
                file_id: ctrl.file_id,
                accepted: true,
                reason: null,
              });
              return;
            }
            if (ctrl.type === "file_complete") {
              const hexKey = toHex16Key(ctrl.file_id);
              const chatAtt = pendingChatAttachHostRef.current.get(hexKey);
              if (chatAtt) {
                pendingChatAttachHostRef.current.delete(hexKey);
                const merged = new Uint8Array(chatAtt.received);
                let off = 0;
                for (const c of chatAtt.chunks) {
                  merged.set(c, off);
                  off += c.length;
                }
                const dataUrl = bytesToDataUrl(merged, chatAtt.mime);
                await appendChatRecordLocal({
                  id: chatAtt.msgId,
                  peer_id: chatAtt.peerId,
                  peer_name: chatAtt.peerName,
                  sender_id: chatAtt.senderId,
                  sender_name: chatAtt.senderName,
                  is_self: false,
                  kind: chatAtt.isImage ? "image" : "file",
                  text: chatAtt.caption,
                  file_name: chatAtt.fileName,
                  file_size: chatAtt.received,
                  mime: chatAtt.mime,
                  data_url: dataUrl,
                  ts_ms: chatAtt.tsMs,
                  delivered: true,
                });
                showQuickToast(
                  `${chatAtt.senderName} mengirim ${chatAtt.fileName}`,
                  "info"
                );
                return;
              }
              const entry = incomingHostUploadsRef.current.get(hexKey);
              if (entry) {
                incomingHostUploadsRef.current.delete(hexKey);
                const merged = new Uint8Array(entry.received);
                let off = 0;
                for (const c of entry.chunks) {
                  merged.set(c, off);
                  off += c.length;
                }
                try {
                  const saved = await invoke<{
                    saved_path: string;
                    sha256: string;
                  }>("fs_save_file_to_dir", {
                    destDir: entry.destDir,
                    fileName: entry.fileName,
                    bytes: Array.from(merged),
                  });
                  await persistTransferLog({
                    id: crypto.randomUUID(),
                    file_name: entry.fileName,
                    direction: "download",
                    peer_id: viewerId,
                    peer_name: meta?.viewerName || formatDeskId(viewerId),
                    size_bytes: entry.received,
                    status: "selesai",
                    timestamp_unix: Math.floor(Date.now() / 1000),
                    local_path: saved.saved_path,
                    remote_path: "",
                  });
                  if (
                    identityRef.current?.settings.notifications
                      .toast_on_transfer_done
                  ) {
                    pushNotification(
                      "File Masuk Diterima",
                      `${entry.fileName} disimpan ke ${saved.saved_path}`,
                      "success"
                    );
                  }
                } catch (err) {
                  pushNotification(
                    "Gagal Menyimpan File Masuk",
                    String(err),
                    "error"
                  );
                }
              }
              return;
            }
            enqueueControlInput(ctrl);
          },
          onFileChunk: (chunk) => {
            const chatAtt = pendingChatAttachHostRef.current.get(
              chunk.fileIdHex
            );
            if (chatAtt) {
              chatAtt.chunks.push(chunk.payload);
              chatAtt.received += chunk.payload.length;
              return;
            }
            const entry = incomingHostUploadsRef.current.get(chunk.fileIdHex);
            if (!entry) return;
            entry.chunks.push(chunk.payload);
            entry.received += chunk.payload.length;
          },
          onRouteChange: (route) => {
            setIncomingSessions((prev) =>
              prev.map((s) =>
                s.sessionId === sessionId ? { ...s, transportRoute: route } : s
              )
            );
          },
        },
      });

      hostTransportsRef.current.set(sessionId, transport);
      setIncomingSessions((prev) =>
        prev.map((s) =>
          s.sessionId === sessionId ? { ...s, status: "active" } : s
        )
      );

      await persistSessionStart({
        id: sessionId,
        device_id: viewerId,
        device_name: meta?.viewerName || formatDeskId(viewerId),
        peer_ip: "Masuk (Host)",
        peer_os: "Desktop",
        operator: meta?.viewerName || "remote",
        direction: "incoming",
        mode: "remote_control",
        started_at_unix: Math.floor(Date.now() / 1000),
        duration_secs: 0,
        status: "aktif",
      });

      sig.send({
        type: "connect_accepted",
        session_id: sessionId,
        target_id: viewerId,
        host_name: id.device_name,
        host_platform: id.platform,
        monitors: id.monitors,
      });
    },
    [
      persistSessionStart,
      persistTransferLog,
      pushNotification,
      sendHostDownloadPayload,
    ]
  );

  const cleanupViewerSession = useCallback(
    async (
      sessionId: string,
      notifyPeer: boolean,
      reason: string,
      endStatus: "selesai" | "ditolak" = "selesai"
    ) => {
      const vs = outgoingSessionsRef.current.find(
        (s) => s.sessionId === sessionId
      );
      const transport = viewerTransportsRef.current.get(sessionId);
      const sigEntry = viewerSigsRef.current.get(sessionId);

      if (notifyPeer && vs && sigEntry) {
        sigEntry.sig.send({
          type: "disconnect",
          session_id: sessionId,
          target_id: vs.targetId,
          reason,
        });
      }

      if (transport) {
        transport.close();
        viewerTransportsRef.current.delete(sessionId);
      }
      if (sigEntry) {
        if (sigEntry.ownsSocket) {
          sigEntry.sig.dispose();
        }
        viewerSigsRef.current.delete(sessionId);
      }
      pendingSecretsRef.current.delete(sessionId);
      clearConnectTimer(sessionId);
      fpsCountersRef.current.delete(sessionId);
      clearSessionCanvasCache(sessionId);
      callManagerRef.current?.endCallsForSession(sessionId);
      const audioPlayer = audioPlayersRef.current.get(sessionId);
      if (audioPlayer) {
        audioPlayer.dispose();
        audioPlayersRef.current.delete(sessionId);
      }
      setCursorBySession((prev) => {
        if (!(sessionId in prev)) return prev;
        const { [sessionId]: _, ...rest } = prev;
        return rest;
      });
      setAudioMutedBySession((prev) => {
        if (!(sessionId in prev)) return prev;
        const { [sessionId]: _, ...rest } = prev;
        return rest;
      });

      if (vs) {
        await persistSessionEnd(sessionId, endStatus, vs.startedAt);
      }

      setOutgoingSessions((prev) =>
        prev.filter((s) => s.sessionId !== sessionId)
      );
      setActiveOutgoingId((prevId) => {
        if (prevId !== sessionId) return prevId;
        const remaining = outgoingSessionsRef.current.filter(
          (s) => s.sessionId !== sessionId && s.status !== "closed"
        );
        return remaining[0]?.sessionId ?? null;
      });
      setPinPrompt((prev) => (prev?.sessionId === sessionId ? null : prev));
    },
    [persistSessionEnd]
  );

  const handleSignalingEvent = useCallback(
    async (sig: SignalingClient, msg: SignalingMessage) => {
      const curIdentity = identityRef.current;

      if (
        msg.type === "rtc_offer" ||
        msg.type === "rtc_answer" ||
        msg.type === "rtc_ice_candidate"
      ) {
        const hostT = hostTransportsRef.current.get(msg.session_id);
        if (hostT) {
          await hostT.handleSignaling(msg);
          return;
        }
        const viewerT = viewerTransportsRef.current.get(msg.session_id);
        if (viewerT) {
          await viewerT.handleSignaling(msg);
          return;
        }
      }

      switch (msg.type) {
        case "connect_request": {
          const isKnown = curIdentity?.devices.some(
            (d) => d.id === msg.viewer_id
          );
          const forcePrompt =
            (curIdentity?.settings.security.require_prompt_for_unknown &&
              !isKnown) ||
            msg.mode === "interactive_prompt";

          hostSessionMetaRef.current.set(msg.session_id, {
            viewerId: msg.viewer_id,
            viewerName: msg.viewer_name,
            mode: forcePrompt ? "interactive_prompt" : "pin_or_password",
            sig,
            startedAt: Date.now(),
          });

          if (curIdentity?.settings.notifications.sound_on_incoming) {
            playIncomingPingSound();
          }
          if (curIdentity?.settings.notifications.toast_on_incoming) {
            pushNotification(
              "Koneksi Masuk",
              `${msg.viewer_name} (${formatDeskId(msg.viewer_id)}) meminta akses.`,
              "info"
            );
          }

          if (forcePrompt) {
            setIncomingSessions((prev) => [
              ...prev.filter((s) => s.sessionId !== msg.session_id),
              {
                sessionId: msg.session_id,
                viewerId: msg.viewer_id,
                viewerName: msg.viewer_name,
                authMode: "interactive_prompt",
                status: "pending_prompt",
                transportRoute: "connecting",
                startedAt: Date.now(),
              },
            ]);
          } else {
            const challenge = await invoke<{
              salt: string;
              nonce: string;
              unattended_available: boolean;
            }>("create_auth_challenge", {
              sessionId: msg.session_id,
              useUnattended: curIdentity?.unattended_enabled ?? false,
            });
            setIncomingSessions((prev) => [
              ...prev.filter((s) => s.sessionId !== msg.session_id),
              {
                sessionId: msg.session_id,
                viewerId: msg.viewer_id,
                viewerName: msg.viewer_name,
                authMode: "pin_or_password",
                status: "authenticating",
                transportRoute: "connecting",
                startedAt: Date.now(),
              },
            ]);
            sig.send({
              type: "connect_challenge",
              session_id: msg.session_id,
              target_id: msg.viewer_id,
              salt: challenge.salt,
              nonce: challenge.nonce,
              unattended_available: challenge.unattended_available,
            });
          }
          break;
        }

        case "connect_auth": {
          const meta = hostSessionMetaRef.current.get(msg.session_id);
          if (!meta) return;
          const ok = await invoke<boolean>("verify_viewer_proof", {
            sessionId: msg.session_id,
            proof: msg.proof,
          });
          if (ok) {
            await beginHostStream(msg.session_id, meta.viewerId, meta.sig);
          } else {
            meta.sig.send({
              type: "connect_rejected",
              session_id: msg.session_id,
              target_id: meta.viewerId,
              reason: "PIN atau kata sandi tidak cocok",
            });
            await persistSessionStart({
              id: msg.session_id,
              device_id: meta.viewerId,
              device_name: meta.viewerName,
              peer_ip: "Masuk (Host)",
              peer_os: "Desktop",
              operator: meta.viewerName,
              direction: "incoming",
              mode: "remote_control",
              started_at_unix: Math.floor(Date.now() / 1000),
              duration_secs: 0,
              status: "ditolak",
            });
            hostSessionMetaRef.current.delete(msg.session_id);
            setIncomingSessions((prev) =>
              prev.filter((s) => s.sessionId !== msg.session_id)
            );
          }
          break;
        }

        case "connect_challenge": {
          clearConnectTimer(msg.session_id);
          const vs = outgoingSessionsRef.current.find(
            (s) => s.sessionId === msg.session_id
          );
          if (!vs) return;

          const presetSecret = pendingSecretsRef.current.get(msg.session_id);
          const sigEntry = viewerSigsRef.current.get(msg.session_id);
          if (presetSecret && sigEntry) {
            pendingSecretsRef.current.delete(msg.session_id);
            const proof = await invoke<string>("compute_viewer_proof", {
              secret: presetSecret,
              salt: msg.salt,
              sessionId: msg.session_id,
              nonce: msg.nonce,
            });
            sigEntry.sig.send({
              type: "connect_auth",
              session_id: msg.session_id,
              target_id: vs.targetId,
              proof,
            });
            return;
          }

          setOutgoingSessions((prev) =>
            prev.map((s) =>
              s.sessionId === msg.session_id
                ? { ...s, status: "awaiting_pin" }
                : s
            )
          );
          setPinPrompt({
            sessionId: msg.session_id,
            targetId: vs.targetId,
            hostLabel: vs.hostName,
            salt: msg.salt,
            nonce: msg.nonce,
            unattendedAvailable: msg.unattended_available,
          });
          break;
        }

        case "connect_accepted": {
          clearConnectTimer(msg.session_id);
          const vs = outgoingSessionsRef.current.find(
            (s) => s.sessionId === msg.session_id
          );
          const sigEntry = viewerSigsRef.current.get(msg.session_id);
          if (!vs || !sigEntry) return;

          setPinPrompt((prev) =>
            prev?.sessionId === msg.session_id ? null : prev
          );

          // Auto-record in session log & update/save device alias
          await persistSessionStart({
            id: msg.session_id,
            device_id: vs.targetId,
            device_name: msg.host_name,
            peer_ip: vs.hostIp || formatDeskId(vs.targetId),
            peer_os: msg.host_platform,
            operator:
              curIdentity?.settings.account.operator_name || "Administrator",
            direction: "outgoing",
            mode:
              vs.desiredTab === "files" ? "file_transfer" : "remote_control",
            started_at_unix: Math.floor(vs.startedAt / 1000),
            duration_secs: 0,
            status: "aktif",
          });

          const existingDev = curIdentity?.devices.find(
            (d) => d.id === vs.targetId
          );
          const updatedDevices = await invoke<DeviceRecord[]>(
            "upsert_device",
            {
              record: existingDev
                ? {
                    ...existingDev,
                    alias: msg.host_name,
                    platform: msg.host_platform,
                    last_ip: vs.hostIp || existingDev.last_ip,
                    last_connected_at: "Baru saja",
                  }
                : {
                    id: vs.targetId,
                    alias: msg.host_name,
                    group: "Perangkat Lain",
                    tags: [],
                    notes: "",
                    favorite: false,
                    platform: msg.host_platform,
                    os_label: msg.host_platform,
                    last_ip: vs.hostIp || null,
                    agent_version: "v2.9.0",
                    last_connected_at: "Baru saja",
                  },
            }
          ).catch(() => null);
          if (updatedDevices) {
            setIdentity((prev) =>
              prev ? { ...prev, devices: updatedDevices } : null
            );
          }

          fpsCountersRef.current.set(msg.session_id, {
            count: 0,
            windowStart: performance.now(),
          });

          const transport = new PeerTransport({
            sessionId: msg.session_id,
            targetId: vs.targetId,
            role: "viewer",
            iceServers: sigEntry.sig.iceServers,
            signaling: sigEntry.sig,
            preferRelayOnly:
              curIdentity?.settings.connection.transport_protocol === "ws",
            callbacks: {
              onReady: () => {
                transport.sendControl({ type: "request_keyframe" });
              },
              onAudioFrame: (audio) => {
                let player = audioPlayersRef.current.get(msg.session_id);
                if (!player) {
                  player = new RemoteAudioPlayer();
                  audioPlayersRef.current.set(msg.session_id, player);
                }
                player.pushFrame(audio);
              },
              onFrame: (frame) => {
                frameListenersBySessionRef.current
                  .get(msg.session_id)
                  ?.forEach((cb) => cb(frame));
                const counter = fpsCountersRef.current.get(msg.session_id);
                if (counter) {
                  counter.count += 1;
                  const now = performance.now();
                  if (now - counter.windowStart >= 1000) {
                    const computedFps = counter.count;
                    counter.count = 0;
                    counter.windowStart = now;
                    setOutgoingSessions((prev) => {
                      let changed = false;
                      const next = prev.map((s) => {
                        if (s.sessionId === msg.session_id && s.fps !== computedFps) {
                          changed = true;
                          return { ...s, fps: computedFps };
                        }
                        return s;
                      });
                      return changed ? next : prev;
                    });
                  }
                }
              },
              onRouteChange: (route) => {
                setOutgoingSessions((prev) => {
                  let changed = false;
                  const next = prev.map((s) => {
                    if (s.sessionId === msg.session_id && s.transportRoute !== route) {
                      changed = true;
                      return { ...s, transportRoute: route };
                    }
                    return s;
                  });
                  return changed ? next : prev;
                });
              },
              onStats: (st) => {
                setOutgoingSessions((prev) => {
                  let changed = false;
                  const next = prev.map((s) => {
                    if (
                      s.sessionId === msg.session_id &&
                      (s.rttMs !== st.rttMs || s.transportRoute !== st.route)
                    ) {
                      changed = true;
                      return { ...s, rttMs: st.rttMs, transportRoute: st.route };
                    }
                    return s;
                  });
                  return changed ? next : prev;
                });
              },
              onFileChunk: (chunk) => {
                const chatAtt = pendingChatAttachViewerRef.current.get(
                  chunk.fileIdHex
                );
                if (chatAtt) {
                  chatAtt.chunks.push(chunk.payload);
                  chatAtt.received += chunk.payload.length;
                  return;
                }
                const dl = pendingViewerDownloadsRef.current.get(
                  chunk.fileIdHex
                );
                if (!dl) return;
                dl.chunks.push(chunk.payload);
                dl.received += chunk.payload.length;
                const elapsedSec = Math.max(
                  0.1,
                  (Date.now() - dl.startedAt) / 1000
                );
                const speedBps = Math.round(dl.received / elapsedSec);
                setQueue((prev) =>
                  prev.map((q) =>
                    q.id === dl.transferId
                      ? { ...q, transferredBytes: dl.received, speedBps }
                      : q
                  )
                );
              },
              onControl: async (ctrl) => {
                if (ctrl.type === "cursor_shape") {
                  setCursorBySession((prev) =>
                    prev[msg.session_id] === ctrl.shape
                      ? prev
                      : { ...prev, [msg.session_id]: ctrl.shape }
                  );
                  return;
                }
                if (ctrl.type.startsWith("call_")) {
                  await callManagerRef.current?.handleControl({
                    sessionId: msg.session_id,
                    peerName: msg.host_name,
                    localName: identityRef.current?.device_name || "Viewer",
                    iceServers: sigEntry.sig.iceServers,
                    msg: ctrl,
                  });
                  return;
                }
                if (ctrl.type === "clipboard_update") {
                  await invoke("set_local_clipboard_text", {
                    text: ctrl.text,
                  }).catch(() =>
                    navigator.clipboard.writeText(ctrl.text).catch(() => {})
                  );
                  pushClipboardSnippet(msg.session_id, "from_remote", ctrl.text);
                  return;
                }
                if (ctrl.type === "clipboard_pull_response") {
                  const reqMeta = pendingClipboardReqsRef.current.get(
                    ctrl.req_id
                  );
                  pendingClipboardReqsRef.current.delete(ctrl.req_id);
                  if (ctrl.text) {
                    await invoke("set_local_clipboard_text", {
                      text: ctrl.text,
                    }).catch(() =>
                      navigator.clipboard.writeText(ctrl.text).catch(() => {})
                    );
                    pushClipboardSnippet(
                      msg.session_id,
                      reqMeta?.mode === "copy_text"
                        ? "copy_text"
                        : "from_remote",
                      ctrl.text
                    );
                    const preview =
                      ctrl.text.length > 48
                        ? `${ctrl.text.slice(0, 48)}...`
                        : ctrl.text;
                    showQuickToast(
                      `Disalin ke clipboard lokal: "${preview}"`,
                      "success"
                    );
                  } else {
                    showQuickToast(
                      "Clipboard remote kosong atau tidak ada teks terseleksi.",
                      "warning"
                    );
                  }
                  return;
                }
                if (ctrl.type === "chat_text") {
                  await appendChatRecordLocal({
                    id: ctrl.msg_id,
                    peer_id: vs.targetId,
                    peer_name: msg.host_name,
                    sender_id: ctrl.sender_id,
                    sender_name: ctrl.sender_name,
                    is_self: false,
                    kind: "text",
                    text: ctrl.text,
                    ts_ms: ctrl.ts_ms,
                    delivered: true,
                  });
                  return;
                }
                if (ctrl.type === "chat_attachment_meta") {
                  const hexKey = toHex16Key(ctrl.file_id);
                  pendingChatAttachViewerRef.current.set(hexKey, {
                    msgId: ctrl.msg_id,
                    peerId: vs.targetId,
                    peerName: msg.host_name,
                    senderId: ctrl.sender_id,
                    senderName: ctrl.sender_name,
                    fileName: ctrl.file_name,
                    mime: ctrl.mime,
                    size: ctrl.size,
                    isImage: ctrl.is_image,
                    caption: ctrl.caption,
                    tsMs: ctrl.ts_ms,
                    chunks: [],
                    received: 0,
                  });
                  return;
                }
                if (ctrl.type === "monitors_updated") {
                  setOutgoingSessions((prev) =>
                    prev.map((s) =>
                      s.sessionId === msg.session_id
                        ? { ...s, monitors: ctrl.monitors }
                        : s
                    )
                  );
                  return;
                }
                if (ctrl.type === "fs_list_response") {
                  const resolver = pendingFsListResolversRef.current.get(
                    ctrl.req_id
                  );
                  if (resolver) {
                    pendingFsListResolversRef.current.delete(ctrl.req_id);
                    resolver({
                      current_path: ctrl.current_path,
                      parent_path: ctrl.parent_path,
                      entries: ctrl.entries,
                      drives: ctrl.drives,
                      error: ctrl.error,
                    });
                  }
                  return;
                }
                if (ctrl.type === "fs_op_response") {
                  const resolver = pendingFsOpResolversRef.current.get(
                    ctrl.req_id
                  );
                  if (resolver) {
                    pendingFsOpResolversRef.current.delete(ctrl.req_id);
                    resolver({ ok: ctrl.ok, message: ctrl.message });
                  }
                  return;
                }
                if (ctrl.type === "file_offer") {
                  const hexKey = toHex16Key(ctrl.file_id);
                  const dl = pendingViewerDownloadsRef.current.get(hexKey);
                  if (dl) {
                    dl.size = ctrl.size;
                  }
                  if (dl || pendingChatAttachViewerRef.current.has(hexKey)) {
                    transport.sendControl({
                      type: "file_ack",
                      file_id: ctrl.file_id,
                      accepted: true,
                      reason: null,
                    });
                  }
                  return;
                }
                if (ctrl.type === "file_complete") {
                  const hexKey = toHex16Key(ctrl.file_id);
                  const chatAtt =
                    pendingChatAttachViewerRef.current.get(hexKey);
                  if (chatAtt) {
                    pendingChatAttachViewerRef.current.delete(hexKey);
                    const merged = new Uint8Array(chatAtt.received);
                    let off = 0;
                    for (const c of chatAtt.chunks) {
                      merged.set(c, off);
                      off += c.length;
                    }
                    const dataUrl = bytesToDataUrl(merged, chatAtt.mime);
                    await appendChatRecordLocal({
                      id: chatAtt.msgId,
                      peer_id: chatAtt.peerId,
                      peer_name: chatAtt.peerName,
                      sender_id: chatAtt.senderId,
                      sender_name: chatAtt.senderName,
                      is_self: false,
                      kind: chatAtt.isImage ? "image" : "file",
                      text: chatAtt.caption,
                      file_name: chatAtt.fileName,
                      file_size: chatAtt.received,
                      mime: chatAtt.mime,
                      data_url: dataUrl,
                      ts_ms: chatAtt.tsMs,
                      delivered: true,
                    });
                    return;
                  }
                  const dl = pendingViewerDownloadsRef.current.get(hexKey);
                  if (dl) {
                    pendingViewerDownloadsRef.current.delete(hexKey);
                    const merged = new Uint8Array(dl.received);
                    let off = 0;
                    for (const c of dl.chunks) {
                      merged.set(c, off);
                      off += c.length;
                    }
                    try {
                      const saved = await invoke<{
                        saved_path: string;
                        sha256: string;
                      }>("fs_save_file_to_dir", {
                        destDir: dl.localDestDir || null,
                        fileName: dl.fileName,
                        bytes: Array.from(merged),
                      });
                      setQueue((prev) =>
                        prev.map((q) =>
                          q.id === dl.transferId
                            ? {
                                ...q,
                                transferredBytes: dl.received,
                                totalBytes: dl.received,
                                status: "selesai",
                                localPath: saved.saved_path,
                              }
                            : q
                        )
                      );
                      await persistTransferLog({
                        id: crypto.randomUUID(),
                        file_name: dl.fileName,
                        direction: "download",
                        peer_id: dl.peerId,
                        peer_name: dl.peerName,
                        size_bytes: dl.received,
                        status: "selesai",
                        timestamp_unix: Math.floor(Date.now() / 1000),
                        local_path: saved.saved_path,
                        remote_path: "",
                      });
                      dl.resolve();
                    } catch (err) {
                      setQueue((prev) =>
                        prev.map((q) =>
                          q.id === dl.transferId
                            ? { ...q, status: "gagal", error: String(err) }
                            : q
                        )
                      );
                      dl.reject(new Error(String(err)));
                    }
                  }
                }
              },
            },
          });

          viewerTransportsRef.current.set(msg.session_id, transport);
          setOutgoingSessions((prev) =>
            prev.map((s) =>
              s.sessionId === msg.session_id
                ? {
                    ...s,
                    hostName: msg.host_name,
                    hostPlatform: msg.host_platform,
                    monitors: msg.monitors,
                    status: "connected",
                  }
                : s
            )
          );
          setActiveOutgoingId(msg.session_id);
          setNavTab(vs.desiredTab === "files" ? "files" : "remote");
          await transport.startAsViewer();
          break;
        }

        case "connect_rejected": {
          clearConnectTimer(msg.session_id);
          pushNotification(
            "Koneksi Ditolak",
            msg.reason || "Host menolak permintaan koneksi.",
            "error"
          );
          await cleanupViewerSession(
            msg.session_id,
            false,
            msg.reason,
            "ditolak"
          );
          break;
        }

        case "disconnect": {
          clearConnectTimer(msg.session_id);
          if (hostTransportsRef.current.has(msg.session_id)) {
            await stopHostSession(msg.session_id, false);
          }
          if (
            outgoingSessionsRef.current.some(
              (s) => s.sessionId === msg.session_id
            )
          ) {
            pushNotification(
              "Sesi Berakhir",
              msg.reason || "Perangkat tujuan mengakhiri sesi.",
              "info"
            );
            await cleanupViewerSession(
              msg.session_id,
              false,
              msg.reason || "Ended"
            );
          }
          break;
        }

        case "error": {
          showQuickToast(msg.message, "error");
          setOutgoingSessions((prev) =>
            prev.map((s) =>
              s.status !== "connected" && !s.error
                ? { ...s, error: msg.message }
                : s
            )
          );
          break;
        }
      }
    },
    [
      appendChatRecordLocal,
      beginHostStream,
      cleanupViewerSession,
      clearConnectTimer,
      persistSessionStart,
      persistTransferLog,
      pushClipboardSnippet,
      pushNotification,
      showQuickToast,
      stopHostSession,
    ]
  );

  useEffect(() => {
    if (navTab === "chat") {
      setUnreadChatCount(0);
    }
  }, [navTab]);

  // Initialize Host identity, chat history, LAN event listener, LAN direct hub, and peer polling
  useEffect(() => {
    let mounted = true;
    const cloudSig = new SignalingClient();
    const localHub = new SignalingClient();
    cloudSignalingRef.current = cloudSig;
    localHostHubRef.current = localHub;

    const unsubCloudStatus = cloudSig.onStatus((st) => {
      if (mounted) setSignalingStatus(st);
    });
    const unsubLocalStatus = localHub.onStatus((st) => {
      if (mounted) setLocalHubReady(st === "online");
    });
    const unsubCloudMsg = cloudSig.onMessage((msg) => {
      if (mounted) void handleSignalingEvent(cloudSig, msg);
    });
    const unsubLocalMsg = localHub.onMessage((msg) => {
      if (mounted) void handleSignalingEvent(localHub, msg);
    });

    invoke<boolean>("is_process_elevated")
      .then((elevated) => {
        if (mounted) setIsElevated(elevated);
      })
      .catch(() => {});

    const unlistenHostCloseBlockedPromise = listen("host-close-blocked", () => {
      if (!mounted) return;
      showQuickToast(
        "Sesi remote sedang aktif — jendela VeloDesk diminimalkan agar koneksi tidak terputus.",
        "info"
      );
    });

    invoke<ChatMessageRecord[]>("get_chat_history")
      .then((hist) => {
        if (mounted) setChatMessages(hist);
      })
      .catch(() => {});

    const unlistenLanChatPromise = listen<ChatMessageRecord>(
      "lan-chat-message",
      (ev) => {
        if (!mounted) return;
        const incoming = ev.payload;
        setChatMessages((prev) =>
          prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]
        );
        if (navTabRef.current !== "chat") {
          setUnreadChatCount((n) => n + 1);
        }
        showQuickToast(
          `Pesan dari ${incoming.sender_name}: ${
            incoming.text || incoming.file_name || "Lampiran baru"
          }`,
          "info"
        );
      }
    );

    invoke<HostIdentity>("get_host_identity")
      .then((id) => {
        if (!mounted) return;
        setIdentity(id);
        const regPayload = {
          device_id: id.device_id,
          device_name: id.device_name,
          platform: id.platform,
          unattended_enabled: id.unattended_enabled,
        };
        localHub.connect(id.local_ws_url, regPayload);
        if (id.signaling_url.trim()) {
          cloudSig.connect(id.signaling_url, regPayload);
        } else {
          setSignalingStatus("offline");
        }
      })
      .catch((err) => {
        if (mounted) setInitError(String(err));
      });

    const refreshLanStatus = () => {
      invoke<LanStatusSnapshot>("get_lan_status")
        .then((snap) => {
          if (mounted) setLanPeers(snap.peers);
        })
        .catch(() => {});
    };
    refreshLanStatus();
    const lanPoll = window.setInterval(refreshLanStatus, 1500);

    return () => {
      mounted = false;
      window.clearInterval(lanPoll);
      unsubCloudStatus();
      unsubLocalStatus();
      unsubCloudMsg();
      unsubLocalMsg();
      void unlistenLanChatPromise.then((u) => u()).catch(() => {});
      void unlistenHostCloseBlockedPromise.then((u) => u()).catch(() => {});
      viewerTransportsRef.current.forEach((t) => t.close());
      viewerSigsRef.current.forEach((s) => {
        if (s.ownsSocket) s.sig.dispose();
      });
      hostStreamSocketsRef.current.forEach((ws) => ws.close());
      hostControlSocketsRef.current.forEach((ws) => ws.close());
      connectTimersRef.current.forEach((t) => window.clearTimeout(t));
      connectTimersRef.current.clear();
      hostTransportsRef.current.forEach((t) => t.close());
      cloudSig.dispose();
      localHub.dispose();
    };
  }, [handleSignalingEvent]);

  const handleCopy = (label: string, text: string) => {
    void navigator.clipboard
      .writeText(text)
      .then(() => showQuickToast(`${label} disalin ke clipboard.`, "success"))
      .catch(() => {});
  };

  const handleRefreshPin = async () => {
    const newPin = await invoke<string>("refresh_pin");
    setIdentity((prev) => (prev ? { ...prev, pin: newPin } : null));
    showQuickToast("PIN sesi baru telah dibuat.", "success");
  };

  const handleRelaunchAsAdmin = async () => {
    try {
      await invoke("relaunch_as_admin");
    } catch (err) {
      showQuickToast(String(err), "warning");
    }
  };

  const handleConnect = async (opts: {
    targetInput: string;
    mode: "remote" | "files";
    secret?: string;
    preset?: QualityPreset;
    maxFps?: number;
  }) => {
    const id = identityRef.current;
    const cloudSig = cloudSignalingRef.current;
    if (!id || !cloudSig) return;

    const cleanInput = opts.targetInput.trim();
    const digitsOnly = cleanInput.replace(/\s+/g, "");
    const knownLanPeer = lanPeers.find(
      (p) =>
        p.device_id === digitsOnly ||
        p.formatted_id === cleanInput ||
        p.ip === cleanInput
    );

    let resolvedPeer: LanPeerInfo | undefined = knownLanPeer;
    let targetId = digitsOnly;
    const savedDevByDigits = id.devices.find((d) => d.id === targetId);

    if (!resolvedPeer && !/^\d{9}$/.test(digitsOnly)) {
      try {
        resolvedPeer = await invoke<LanPeerInfo>("resolve_direct_ip_peer", {
          address: cleanInput,
        });
        targetId = resolvedPeer.device_id;
      } catch (err) {
        showQuickToast(`Gagal menghubungi alamat: ${String(err)}`, "error");
        return;
      }
    } else if (
      !resolvedPeer &&
      /^\d{9}$/.test(digitsOnly) &&
      savedDevByDigits?.last_ip &&
      !cloudSig.isOpen()
    ) {
      // Routed subnet / VPN fallback: probe previously known IP if UDP discovery cannot cross routers.
      try {
        const probed = await invoke<LanPeerInfo>("resolve_direct_ip_peer", {
          address: savedDevByDigits.last_ip,
        });
        if (probed.device_id === targetId) {
          resolvedPeer = probed;
        }
      } catch {
        // Fallback cleanly to Signaling / Relay check below
      }
    }

    const sessionId = crypto.randomUUID();
    if (opts.secret) {
      pendingSecretsRef.current.set(sessionId, opts.secret);
    }

    const savedDev = id.devices.find((d) => d.id === targetId);
    const sigUrlTrimmed = id.signaling_url.trim();
    const isLocalhostSig =
      !sigUrlTrimmed ||
      /^wss?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0)(:|\/|$)/i.test(sigUrlTrimmed);
    const offlineRelayError =
      !resolvedPeer && !cloudSig.isOpen()
        ? isLocalhostSig
          ? "Perangkat tidak berada di LAN yang sama dan layanan Server Relay internet belum aktif. Pastikan koneksi internet tersedia atau sambungkan langsung lewat LAN / VPN."
          : "Tidak dapat terhubung ke Server Relay VeloDesk. Pastikan koneksi internet tersedia lalu coba lagi."
        : undefined;

    const newSession: OutgoingViewerSession = {
      sessionId,
      targetId,
      hostName:
        resolvedPeer?.device_name ||
        savedDev?.alias ||
        formatDeskId(targetId),
      hostPlatform: (resolvedPeer?.platform ||
        savedDev?.platform ||
        "unknown") as Platform,
      hostIp: resolvedPeer?.ip || savedDev?.last_ip || "",
      monitors: [],
      activeMonitor: 0,
      preset: opts.preset ?? id.quality_preset,
      maxFps: opts.maxFps ?? id.max_fps,
      desiredTab: opts.mode,
      status: "requesting",
      transportRoute: "connecting",
      rttMs: null,
      fps: 0,
      startedAt: Date.now(),
      error: offlineRelayError,
    };

    setOutgoingSessions((prev) => [...prev, newSession]);
    setActiveOutgoingId(sessionId);
    setNavTab(opts.mode === "files" ? "files" : "remote");

    if (resolvedPeer) {
      const directSig = new SignalingClient();
      viewerSigsRef.current.set(sessionId, { sig: directSig, ownsSocket: true });
      let requestSent = false;

      directSig.onMessage((msg) => {
        void handleSignalingEvent(directSig, msg);
      });
      directSig.onStatus((st) => {
        if (st === "online" && !requestSent) {
          requestSent = true;
          directSig.send({
            type: "connect_request",
            session_id: sessionId,
            target_id: targetId,
            viewer_id: id.device_id,
            viewer_name: id.device_name,
            mode: "pin_or_password",
          });
          armConnectTimeout(
            sessionId,
            `Host LAN/IP (${resolvedPeer?.ip}) tidak merespons permintaan koneksi dalam 12 detik.`
          );
        } else if (st === "offline" && !requestSent) {
          clearConnectTimer(sessionId);
          const errMsg = `Tidak dapat menghubungi peer langsung di ${resolvedPeer?.ws_url}. Pastikan VeloDesk aktif di perangkat tujuan dan port ${resolvedPeer?.ws_port ?? 21118} tidak diblokir firewall.`;
          showQuickToast(errMsg, "error");
          setOutgoingSessions((prev) =>
            prev.map((s) =>
              s.sessionId === sessionId ? { ...s, error: errMsg } : s
            )
          );
        }
      });

      directSig.connect(resolvedPeer.ws_url, {
        device_id: id.device_id,
        device_name: id.device_name,
        platform: id.platform,
        unattended_enabled: id.unattended_enabled,
      });
      return;
    }

    if (offlineRelayError) {
      showQuickToast(
        "Server Signaling/Relay beda jaringan belum terhubung.",
        "warning"
      );
      return;
    }

    viewerSigsRef.current.set(sessionId, { sig: cloudSig, ownsSocket: false });
    const sent = cloudSig.send({
      type: "connect_request",
      session_id: sessionId,
      target_id: targetId,
      viewer_id: id.device_id,
      viewer_name: id.device_name,
      mode: "pin_or_password",
    });
    if (!sent) {
      setOutgoingSessions((prev) =>
        prev.map((s) =>
          s.sessionId === sessionId
            ? {
                ...s,
                error: `Gagal mengirim permintaan ke Server Signaling (${sigUrlTrimmed}).`,
              }
            : s
        )
      );
      return;
    }
    armConnectTimeout(
      sessionId,
      `Perangkat tujuan (${formatDeskId(targetId)}) tidak merespons atau tidak terhubung ke Server Signaling (${sigUrlTrimmed}).`
    );
  };

  const handleSubmitPin = async (secret: string) => {
    if (!pinPrompt) return;
    const sigEntry = viewerSigsRef.current.get(pinPrompt.sessionId);
    if (!sigEntry) return;
    const proof = await invoke<string>("compute_viewer_proof", {
      secret,
      salt: pinPrompt.salt,
      sessionId: pinPrompt.sessionId,
      nonce: pinPrompt.nonce,
    });
    sigEntry.sig.send({
      type: "connect_auth",
      session_id: pinPrompt.sessionId,
      target_id: pinPrompt.targetId,
      proof,
    });
  };

  const handleAcceptIncoming = async (sessionId: string) => {
    const meta = hostSessionMetaRef.current.get(sessionId);
    if (!meta) return;
    await beginHostStream(sessionId, meta.viewerId, meta.sig);
  };

  const handleRejectIncoming = async (sessionId: string) => {
    const meta = hostSessionMetaRef.current.get(sessionId);
    if (meta) {
      meta.sig.send({
        type: "connect_rejected",
        session_id: sessionId,
        target_id: meta.viewerId,
        reason: "Ditolak oleh operator Host",
      });
      await persistSessionStart({
        id: sessionId,
        device_id: meta.viewerId,
        device_name: meta.viewerName,
        peer_ip: "Masuk (Host)",
        peer_os: "Desktop",
        operator: meta.viewerName,
        direction: "incoming",
        mode: "remote_control",
        started_at_unix: Math.floor(Date.now() / 1000),
        duration_secs: 0,
        status: "ditolak",
      });
      hostSessionMetaRef.current.delete(sessionId);
    }
    setIncomingSessions((prev) =>
      prev.filter((s) => s.sessionId !== sessionId)
    );
  };

  // Frame subscription per outgoing session
  const subscribeFrames = useCallback(
    (sessionId: string, cb: (frame: AssembledFrame) => void) => {
      let set = frameListenersBySessionRef.current.get(sessionId);
      if (!set) {
        set = new Set();
        frameListenersBySessionRef.current.set(sessionId, set);
      }
      set.add(cb);
      return () => {
        set?.delete(cb);
      };
    },
    []
  );

  // Remote FS Explorer RPC calls
  const handleListRemoteDir = useCallback(
    (sessionId: string, path: string | null): Promise<LocalFsListResult> => {
      const transport = viewerTransportsRef.current.get(sessionId);
      if (!transport) {
        return Promise.reject(new Error("Sesi tidak terhubung"));
      }
      const reqId = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        const timer = window.setTimeout(() => {
          pendingFsListResolversRef.current.delete(reqId);
          reject(new Error("Waktu permintaan daftar file remote habis"));
        }, 12000);
        pendingFsListResolversRef.current.set(reqId, (res) => {
          window.clearTimeout(timer);
          resolve(res);
        });
        const sent = transport.sendControl({
          type: "fs_list_request",
          req_id: reqId,
          path,
        });
        if (!sent) {
          window.clearTimeout(timer);
          pendingFsListResolversRef.current.delete(reqId);
          reject(new Error("Saluran kontrol belum siap"));
        }
      });
    },
    []
  );

  const handleRemoteOp = useCallback(
    (
      sessionId: string,
      buildMsg: (reqId: string) => ControlMessage
    ): Promise<{ ok: boolean; message: string }> => {
      const transport = viewerTransportsRef.current.get(sessionId);
      if (!transport) {
        return Promise.resolve({ ok: false, message: "Sesi tidak terhubung" });
      }
      const reqId = crypto.randomUUID();
      return new Promise((resolve) => {
        const timer = window.setTimeout(() => {
          pendingFsOpResolversRef.current.delete(reqId);
          resolve({ ok: false, message: "Timeout operasi FS remote" });
        }, 12000);
        pendingFsOpResolversRef.current.set(reqId, (res) => {
          window.clearTimeout(timer);
          resolve(res);
        });
        transport.sendControl(buildMsg(reqId));
      });
    },
    []
  );

  const handleUploadLocalFileToRemote = useCallback(
    async (
      sessionId: string,
      localPath: string,
      remoteDir: string,
      fileName: string,
      _size: number
    ) => {
      const transport = viewerTransportsRef.current.get(sessionId);
      const vs = outgoingSessionsRef.current.find(
        (s) => s.sessionId === sessionId
      );
      if (!transport || !vs) return;

      const transferId = crypto.randomUUID();
      transferControlRef.current.set(transferId, {
        paused: false,
        cancelled: false,
      });

      const payload = await invoke<HostFsDownloadPayload>(
        "fs_read_local_file",
        { path: localPath }
      );
      const raw = new Uint8Array(payload.bytes);
      const fileId = payload.file_id;
      const fileIdBytes = uuidToBytes16(fileId);

      setQueue((prev) => [
        {
          id: transferId,
          fileName,
          direction: "upload",
          peerId: vs.targetId,
          peerName: vs.hostName,
          totalBytes: raw.length,
          transferredBytes: 0,
          speedBps: 0,
          status: "berjalan",
          localPath,
          remotePath: remoteDir,
        },
        ...prev,
      ]);

      transport.sendControl({
        type: "fs_upload_init",
        file_id: fileId,
        dest_dir: remoteDir,
        file_name: fileName,
        size: raw.length,
      });
      transport.sendControl({
        type: "file_offer",
        file_id: fileId,
        name: fileName,
        size: raw.length,
      });

      const chunkSize = 32 * 1024;
      let offset = 0;
      const startedAt = Date.now();
      let sentSinceUpdate = 0;

      while (offset < raw.length) {
        const ctrl = transferControlRef.current.get(transferId);
        if (ctrl?.cancelled) {
          setQueue((prev) =>
            prev.map((q) =>
              q.id === transferId ? { ...q, status: "dibatalkan" } : q
            )
          );
          transferControlRef.current.delete(transferId);
          return;
        }
        if (ctrl?.paused) {
          await new Promise((r) => window.setTimeout(r, 150));
          continue;
        }

        await transport.waitForBulkBuffer();
        const end = Math.min(raw.length, offset + chunkSize);
        transport.sendBinaryPacket(
          encodeFileChunk(fileIdBytes, offset, raw.subarray(offset, end))
        );
        offset = end;
        sentSinceUpdate += chunkSize;

        if (sentSinceUpdate >= 128 * 1024 || offset >= raw.length) {
          sentSinceUpdate = 0;
          const elapsed = Math.max(0.1, (Date.now() - startedAt) / 1000);
          const speedBps = Math.round(offset / elapsed);
          setQueue((prev) =>
            prev.map((q) =>
              q.id === transferId
                ? { ...q, transferredBytes: offset, speedBps }
                : q
            )
          );
          await new Promise((r) => window.setTimeout(r, 2));
        }
      }

      transport.sendControl({
        type: "file_complete",
        file_id: fileId,
        sha256: payload.sha256,
      });

      setQueue((prev) =>
        prev.map((q) =>
          q.id === transferId
            ? { ...q, transferredBytes: raw.length, status: "selesai" }
            : q
        )
      );
      transferControlRef.current.delete(transferId);

      await persistTransferLog({
        id: crypto.randomUUID(),
        file_name: fileName,
        direction: "upload",
        peer_id: vs.targetId,
        peer_name: vs.hostName,
        size_bytes: raw.length,
        status: "selesai",
        timestamp_unix: Math.floor(Date.now() / 1000),
        local_path: localPath,
        remote_path: remoteDir,
      });

      if (identityRef.current?.settings.notifications.toast_on_transfer_done) {
        showQuickToast(`Berhasil mengirim ${fileName} ke ${vs.hostName}.`, "success");
      }
    },
    [persistTransferLog, showQuickToast]
  );

  const handleDownloadRemoteFileToLocal = useCallback(
    (
      sessionId: string,
      remotePath: string,
      fileName: string,
      size: number,
      localDir: string
    ): Promise<void> => {
      const transport = viewerTransportsRef.current.get(sessionId);
      const vs = outgoingSessionsRef.current.find(
        (s) => s.sessionId === sessionId
      );
      if (!transport || !vs) {
        return Promise.reject(new Error("Sesi tidak terhubung"));
      }

      const fileId = crypto.randomUUID();
      const hexKey = toHex16Key(fileId);
      const reqId = crypto.randomUUID();
      const transferId = crypto.randomUUID();

      setQueue((prev) => [
        {
          id: transferId,
          fileName,
          direction: "download",
          peerId: vs.targetId,
          peerName: vs.hostName,
          totalBytes: size,
          transferredBytes: 0,
          speedBps: 0,
          status: "berjalan",
          localPath: localDir,
          remotePath,
        },
        ...prev,
      ]);

      return new Promise((resolve, reject) => {
        pendingViewerDownloadsRef.current.set(hexKey, {
          transferId,
          fileId,
          fileName,
          size,
          localDestDir: localDir,
          peerId: vs.targetId,
          peerName: vs.hostName,
          chunks: [],
          received: 0,
          startedAt: Date.now(),
          resolve,
          reject,
        });
        transport.sendControl({
          type: "fs_download_request",
          req_id: reqId,
          remote_path: remotePath,
          file_id: fileId,
        });
      });
    },
    []
  );

  // Quick single-file send directly from RemoteSessionView toolbar
  const handleQuickSendFile = async (sessionId: string, file: File) => {
    const transport = viewerTransportsRef.current.get(sessionId);
    if (!transport) return;
    const fileId = crypto.randomUUID();
    const idBytes = uuidToBytes16(fileId);
    const buffer = new Uint8Array(await file.arrayBuffer());

    setFileProgress(`Mengirim ${file.name} (0%)...`);
    transport.sendControl({
      type: "file_offer",
      file_id: fileId,
      name: file.name,
      size: buffer.length,
    });

    const chunkSize = 16 * 1024;
    let lastPct = -1;
    for (let offset = 0; offset < buffer.length; offset += chunkSize) {
      await transport.waitForBulkBuffer();
      const slice = buffer.subarray(
        offset,
        Math.min(buffer.length, offset + chunkSize)
      );
      transport.sendBinaryPacket(encodeFileChunk(idBytes, offset, slice));
      const pct = Math.min(
        100,
        Math.round(((offset + slice.length) / buffer.length) * 100)
      );
      if (pct !== lastPct && (pct === 100 || pct - lastPct >= 2)) {
        lastPct = pct;
        setFileProgress(`Mengirim ${file.name} (${pct}%)...`);
      }
      if (offset % (chunkSize * 8) === 0) {
        await new Promise((r) => window.setTimeout(r, 2));
      }
    }
    transport.sendControl({ type: "file_complete", file_id: fileId, sha256: "" });
    setFileProgress(`Terkirim: ${file.name}`);
    window.setTimeout(() => setFileProgress(null), 2500);
  };

  // Helper: find active P2P PeerTransport (either Viewer or Host side) for a peer device_id
  const findActiveTransportForPeer = (peerId: string): PeerTransport | null => {
    const activeOut = outgoingSessionsRef.current.find(
      (s) => s.targetId === peerId && s.status === "connected"
    );
    if (activeOut) {
      const vt = viewerTransportsRef.current.get(activeOut.sessionId);
      if (vt) return vt;
    }
    for (const [sid, meta] of hostSessionMetaRef.current.entries()) {
      if (meta.viewerId === peerId) {
        const ht = hostTransportsRef.current.get(sid);
        if (ht) return ht;
      }
    }
    return null;
  };

  const sendChatTextToPeer = async (
    peerId: string,
    peerName: string,
    text: string
  ) => {
    const id = identityRef.current;
    if (!id) return;
    const msgId = crypto.randomUUID();
    const tsMs = Date.now();
    const p2p = findActiveTransportForPeer(peerId);

    if (p2p) {
      p2p.sendControl({
        type: "chat_text",
        msg_id: msgId,
        sender_id: id.device_id,
        sender_name: id.device_name,
        text,
        ts_ms: tsMs,
      });
      await appendChatRecordLocal({
        id: msgId,
        peer_id: peerId,
        peer_name: peerName,
        sender_id: id.device_id,
        sender_name: id.device_name,
        is_self: true,
        kind: "text",
        text,
        ts_ms: tsMs,
        delivered: true,
      });
      return;
    }

    const peer = lanPeers.find((p) => p.device_id === peerId);
    const saved = id.devices.find((d) => d.id === peerId);
    const targetIp = peer?.ip || saved?.last_ip;
    if (!targetIp) {
      showQuickToast(
        "Perangkat tujuan tidak online di LAN dan tidak sedang tersambung.",
        "warning"
      );
      return;
    }

    try {
      const savedRec = await invoke<ChatMessageRecord>("send_lan_chat_message", {
        targetIp,
        targetPort: peer?.ws_port ?? id.direct_port,
        targetName: peerName,
        packet: {
          msg_id: msgId,
          sender_id: id.device_id,
          sender_name: id.device_name,
          target_id: peerId,
          kind: "text",
          text,
          file_name: null,
          file_size: null,
          mime: null,
          data_url: null,
          ts_ms: tsMs,
        },
      });
      setChatMessages((prev) => [...prev, savedRec]);
    } catch (err) {
      showQuickToast(`Gagal mengirim pesan: ${String(err)}`, "error");
    }
  };

  const sendChatAttachmentBytesToPeer = async (opts: {
    peerId: string;
    peerName: string;
    fileName: string;
    mime: string;
    bytes: Uint8Array;
    dataUrl: string;
    caption: string;
  }) => {
    const id = identityRef.current;
    if (!id) return;
    const isImage = opts.mime.startsWith("image/");
    const msgId = crypto.randomUUID();
    const tsMs = Date.now();
    const p2p = findActiveTransportForPeer(opts.peerId);

    if (p2p) {
      const fileId = crypto.randomUUID();
      const idBytes = uuidToBytes16(fileId);
      p2p.sendControl({
        type: "chat_attachment_meta",
        msg_id: msgId,
        sender_id: id.device_id,
        sender_name: id.device_name,
        file_id: fileId,
        file_name: opts.fileName,
        mime: opts.mime,
        size: opts.bytes.length,
        is_image: isImage,
        caption: opts.caption,
        ts_ms: tsMs,
      });
      p2p.sendControl({
        type: "file_offer",
        file_id: fileId,
        name: opts.fileName,
        size: opts.bytes.length,
      });
      const chunkSize = 16 * 1024;
      for (let off = 0; off < opts.bytes.length; off += chunkSize) {
        await p2p.waitForBulkBuffer();
        const end = Math.min(opts.bytes.length, off + chunkSize);
        p2p.sendBinaryPacket(
          encodeFileChunk(idBytes, off, opts.bytes.subarray(off, end))
        );
        if (off % (chunkSize * 8) === 0) {
          await new Promise((r) => window.setTimeout(r, 2));
        }
      }
      p2p.sendControl({ type: "file_complete", file_id: fileId, sha256: "" });

      await appendChatRecordLocal({
        id: msgId,
        peer_id: opts.peerId,
        peer_name: opts.peerName,
        sender_id: id.device_id,
        sender_name: id.device_name,
        is_self: true,
        kind: isImage ? "image" : "file",
        text: opts.caption,
        file_name: opts.fileName,
        file_size: opts.bytes.length,
        mime: opts.mime,
        data_url: opts.dataUrl,
        ts_ms: tsMs,
        delivered: true,
      });
      showQuickToast(`${opts.fileName} terkirim ke ${opts.peerName}.`, "success");
      return;
    }

    const peer = lanPeers.find((p) => p.device_id === opts.peerId);
    const saved = id.devices.find((d) => d.id === opts.peerId);
    const targetIp = peer?.ip || saved?.last_ip;
    if (!targetIp) {
      showQuickToast(
        "Perangkat tujuan harus online di LAN atau tersambung untuk menerima lampiran.",
        "warning"
      );
      return;
    }

    try {
      const savedRec = await invoke<ChatMessageRecord>("send_lan_chat_message", {
        targetIp,
        targetPort: peer?.ws_port ?? id.direct_port,
        targetName: opts.peerName,
        packet: {
          msg_id: msgId,
          sender_id: id.device_id,
          sender_name: id.device_name,
          target_id: opts.peerId,
          kind: isImage ? "image" : "file",
          text: opts.caption,
          file_name: opts.fileName,
          file_size: opts.bytes.length,
          mime: opts.mime,
          data_url: opts.dataUrl,
          ts_ms: tsMs,
        },
      });
      setChatMessages((prev) => [...prev, savedRec]);
      showQuickToast(`${opts.fileName} terkirim ke ${opts.peerName}.`, "success");
    } catch (err) {
      showQuickToast(`Gagal mengirim lampiran: ${String(err)}`, "error");
    }
  };

  const sendChatFileToPeer = async (
    peerId: string,
    peerName: string,
    file: File
  ) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = file.type || "application/octet-stream";
    const dataUrl = bytesToDataUrl(bytes, mime);
    await sendChatAttachmentBytesToPeer({
      peerId,
      peerName,
      fileName: file.name,
      mime,
      bytes,
      dataUrl,
      caption: "",
    });
  };

  const handleSaveChatAttachment = async (msg: ChatMessageRecord) => {
    if (!msg.data_url) return;
    try {
      const bytes = dataUrlToBytes(msg.data_url);
      const saved = await invoke<{ saved_path: string }>("fs_save_file_to_dir", {
        destDir: null,
        fileName: msg.file_name || "attachment.bin",
        bytes: Array.from(bytes),
      });
      showQuickToast(`Disimpan ke ${saved.saved_path}`, "success");
    } catch (err) {
      showQuickToast(`Gagal menyimpan: ${String(err)}`, "error");
    }
  };

  const handlePullRemoteClipboard = (sessionId: string) => {
    const t = viewerTransportsRef.current.get(sessionId);
    if (!t) return;
    const reqId = crypto.randomUUID();
    pendingClipboardReqsRef.current.set(reqId, { sessionId, mode: "pull" });
    t.sendControl({ type: "clipboard_pull_request", req_id: reqId });
  };

  const handleCopyRemoteText = (sessionId: string) => {
    const t = viewerTransportsRef.current.get(sessionId);
    if (!t) return;
    const reqId = crypto.randomUUID();
    pendingClipboardReqsRef.current.set(reqId, { sessionId, mode: "copy_text" });
    t.sendControl({ type: "copy_selection_request", req_id: reqId });
  };

  const handlePushLocalClipboard = async (sessionId: string) => {
    const text = await invoke<string>("get_local_clipboard_text").catch(() =>
      navigator.clipboard.readText().catch(() => "")
    );
    if (!text) {
      showQuickToast("Clipboard lokal kosong.", "warning");
      return;
    }
    viewerTransportsRef.current
      .get(sessionId)
      ?.sendControl({ type: "clipboard_update", text });
    pushClipboardSnippet(sessionId, "to_remote", text);
    showQuickToast("Clipboard lokal dikirim ke komputer remote.", "success");
  };

  const [isRemoteFullscreen, setIsRemoteFullscreen] = useState(false);

  const toggleRemoteFullscreen = useCallback(async () => {
    const next = !isRemoteFullscreen;
    setIsRemoteFullscreen(next);
    try {
      await getCurrentWindow().setFullscreen(next);
    } catch {
      try {
        if (next && !document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
        } else if (!next && document.fullscreenElement) {
          await document.exitFullscreen();
        }
      } catch {
        // React fullscreen layout already updated cleanly
      }
    }
  }, [isRemoteFullscreen]);

  useEffect(() => {
    const hasConnectedRemote = outgoingSessions.some(
      (s) => s.status === "connected"
    );
    if (isRemoteFullscreen && (navTab !== "remote" || !hasConnectedRemote)) {
      setIsRemoteFullscreen(false);
      void getCurrentWindow().setFullscreen(false).catch(() => {});
    }
  }, [isRemoteFullscreen, navTab, outgoingSessions]);

  if (initError) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#F4F7FB] p-6 text-slate-800">
        <div className="max-w-lg rounded-2xl border border-rose-200 bg-white p-6 shadow-md">
          <h1 className="text-lg font-bold text-rose-700">
            Gagal Menyiapkan VeloDesk
          </h1>
          <pre className="mt-2 whitespace-pre-wrap text-xs text-rose-900">
            {initError}
          </pre>
        </div>
      </div>
    );
  }

  if (!identity) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#F4F7FB] text-slate-600">
        <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-3 shadow-xs">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-[#163A70] border-t-transparent" />
          <span className="text-xs font-semibold">
            Memuat VeloDesk Remote Access Suite...
          </span>
        </div>
      </div>
    );
  }

  const activeSessionCount = outgoingSessions.filter(
    (s) => s.status !== "closed"
  ).length;
  const activeTransferCount = queue.filter(
    (q) => q.status === "berjalan" || q.status === "jeda"
  ).length;
  const hideChromeFullscreen =
    isRemoteFullscreen &&
    navTab === "remote" &&
    outgoingSessions.some((s) => s.status === "connected");

  return (
    <div
      className={`relative flex h-screen w-screen overflow-hidden ${
        hideChromeFullscreen ? "bg-black" : "bg-[#F4F7FB]"
      } text-slate-800 select-none ${
        identity.settings.connection.reduce_animations ? "reduce-motion" : ""
      }`}
    >
      {/* 8-Directional Side & Corner Window Resize Handles */}
      <WindowResizeHandles disabled={hideChromeFullscreen} />

      {/* Persistent Left Enterprise Sidebar (hidden in zero-frame Fullscreen) */}
      {!hideChromeFullscreen && (
        <Sidebar
          activeTab={navTab}
          onSelectTab={setNavTab}
          activeSessionCount={activeSessionCount}
          activeTransferCount={activeTransferCount}
          unreadChatCount={unreadChatCount}
          onlineLanCount={lanPeers.length}
          signalingConnected={signalingStatus === "online"}
          localHubReady={localHubReady}
          settings={identity.settings}
        />
      )}

      {/* Right Workspace Column */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {!hideChromeFullscreen && (
          <TopHeader
            activeTab={navTab}
            operatorName={identity.settings.account.operator_name}
            outgoingSessions={outgoingSessions}
            incomingSessions={incomingSessions}
            notifications={notifications}
            onMarkAllRead={() =>
              setNotifications((prev) => prev.map((n) => ({ ...n, read: true })))
            }
            onClearNotifications={() => setNotifications([])}
            onAcceptIncoming={(sid) => void handleAcceptIncoming(sid)}
            onRejectIncoming={(sid) => void handleRejectIncoming(sid)}
            onSelectSessionTab={(sid, mode) => {
              setActiveOutgoingId(sid);
              setNavTab(mode === "files" ? "files" : "remote");
            }}
            onNavigate={setNavTab}
          />
        )}

        <main
          className={
            hideChromeFullscreen
              ? "min-h-0 flex-1 overflow-hidden p-0"
              : "min-h-0 flex-1 overflow-y-auto px-3 py-3 md:px-6 md:py-5"
          }
        >
          <Suspense
            fallback={
              <div className="flex h-full min-h-48 items-center justify-center text-xs font-medium text-slate-500">
                <div className="h-5 w-5 animate-spin rounded-full border-2 border-[#163A70] border-t-transparent mr-2.5" />
                Memuat modul...
              </div>
            }
          >
            {navTab === "home" && (
            <HomePage
              identity={identity}
              lanPeers={lanPeers}
              incomingSessions={incomingSessions}
              activeOutgoingCount={activeSessionCount}
              unreadChatCount={unreadChatCount}
              isElevated={isElevated}
              onRelaunchAsAdmin={() => void handleRelaunchAsAdmin()}
              onCopy={handleCopy}
              onRefreshPin={() => void handleRefreshPin()}
              onConnect={(opts) => void handleConnect(opts)}
              onOpenChatWithPeer={(peerId) => {
                setSelectedChatPeerId(peerId);
                setNavTab("chat");
              }}
              onAcceptIncoming={(sid) => void handleAcceptIncoming(sid)}
              onRejectIncoming={(sid) => void handleRejectIncoming(sid)}
              onNavigate={setNavTab}
            />
          )}

          {navTab === "remote" && (
            <RemoteWorkspacePage
              identity={identity}
              lanPeers={lanPeers}
              sessions={outgoingSessions}
              activeSessionId={activeOutgoingId}
              fileProgress={fileProgress}
              cursorBySession={cursorBySession}
              audioMutedBySession={audioMutedBySession}
              hasActiveCall={activeCall !== null}
              chatMessages={chatMessages}
              clipboardBySession={clipboardBySession}
              transferHistory={identity.transfer_history}
              subscribeFrames={subscribeFrames}
              isFullscreen={hideChromeFullscreen}
              onToggleFullscreen={() => void toggleRemoteFullscreen()}
              onSelectSession={setActiveOutgoingId}
              onCloseSession={(sid) =>
                void cleanupViewerSession(sid, true, "Viewer memutuskan")
              }
              onToggleHostAudio={handleToggleHostAudio}
              onStartCall={handleStartCall}
              onConnect={(opts) => void handleConnect(opts)}
              onSwitchToFiles={(sid) => {
                setActiveOutgoingId(sid);
                setNavTab("files");
              }}
              onSendControl={(sid, msg) => {
                if (msg.type === "mouse_button" || msg.type === "key_event") {
                  audioPlayersRef.current.get(sid)?.unlock();
                }
                viewerTransportsRef.current.get(sid)?.sendControl(msg);
              }}
              onSendFile={(sid, f) => void handleQuickSendFile(sid, f)}
              onSendChatText={(sid, txt) => {
                const s = outgoingSessionsRef.current.find(
                  (x) => x.sessionId === sid
                );
                if (s) void sendChatTextToPeer(s.targetId, s.hostName, txt);
              }}
              onSendChatFile={(sid, f) => {
                const s = outgoingSessionsRef.current.find(
                  (x) => x.sessionId === sid
                );
                if (s) void sendChatFileToPeer(s.targetId, s.hostName, f);
              }}
              onSaveChatAttachment={(m) => void handleSaveChatAttachment(m)}
              onPullRemoteClipboard={handlePullRemoteClipboard}
              onPushLocalClipboard={(sid) => void handlePushLocalClipboard(sid)}
              onCopyRemoteText={handleCopyRemoteText}
              onCopySnippetText={(txt) =>
                void invoke("set_local_clipboard_text", { text: txt })
                  .then(() =>
                    showQuickToast("Teks disalin ulang ke clipboard.", "success")
                  )
                  .catch(() => {})
              }
              onCaptureSnip={(sid, url) => {
                const s = outgoingSessionsRef.current.find(
                  (x) => x.sessionId === sid
                );
                setSnipDraftImageUrl(url);
                setSnipTargetPeerId(s?.targetId ?? null);
                setNavTab("snip");
              }}
              onSelectMonitor={(sid, index) => {
                viewerTransportsRef.current
                  .get(sid)
                  ?.sendControl({ type: "select_monitor", monitor_index: index });
                setOutgoingSessions((prev) =>
                  prev.map((s) =>
                    s.sessionId === sid ? { ...s, activeMonitor: index } : s
                  )
                );
              }}
              onChangeQuality={(sid, preset, maxFps) => {
                viewerTransportsRef.current.get(sid)?.sendControl({
                  type: "set_quality",
                  preset,
                  max_fps: maxFps,
                });
                setOutgoingSessions((prev) =>
                  prev.map((s) =>
                    s.sessionId === sid ? { ...s, preset, maxFps } : s
                  )
                );
              }}
              onNavigate={setNavTab}
            />
          )}

          {navTab === "chat" && (
            <ChatPage
              identity={identity}
              lanPeers={lanPeers}
              outgoingSessions={outgoingSessions}
              incomingSessions={incomingSessions}
              chatMessages={chatMessages}
              selectedPeerId={selectedChatPeerId}
              onSelectPeer={setSelectedChatPeerId}
              onSendChatText={sendChatTextToPeer}
              onSendChatFile={sendChatFileToPeer}
              onSaveAttachment={handleSaveChatAttachment}
              onClearPeerChat={async (pid) => {
                const next = await invoke<ChatMessageRecord[]>(
                  "clear_chat_history",
                  { peerId: pid }
                );
                setChatMessages(next);
              }}
              onOpenSnipForPeer={(pid) => {
                setSnipTargetPeerId(pid);
                setNavTab("snip");
              }}
              onConnectRemote={(pid) =>
                void handleConnect({ targetInput: pid, mode: "remote" })
              }
            />
          )}

          {navTab === "snip" && (
            <SnipPage
              identity={identity}
              lanPeers={lanPeers}
              outgoingSessions={outgoingSessions}
              initialImageUrl={snipDraftImageUrl}
              defaultTargetPeerId={snipTargetPeerId}
              onConsumeInitialImage={() => setSnipDraftImageUrl(null)}
              onSendSnipToPeer={async (opts) => {
                const bytes = dataUrlToBytes(opts.dataUrl);
                await sendChatAttachmentBytesToPeer({
                  peerId: opts.peerId,
                  peerName: opts.peerName,
                  fileName: opts.fileName,
                  mime: "image/png",
                  bytes,
                  dataUrl: opts.dataUrl,
                  caption: opts.caption,
                });
                setSelectedChatPeerId(opts.peerId);
                setNavTab("chat");
              }}
              onNotify={showQuickToast}
            />
          )}

          {navTab === "files" && (
            <FileTransferPage
              identity={identity}
              lanPeers={lanPeers}
              outgoingSessions={outgoingSessions}
              activeOutgoingId={activeOutgoingId}
              queue={queue}
              onSelectSession={setActiveOutgoingId}
              onSwitchToRemote={(sid) => {
                setActiveOutgoingId(sid);
                setNavTab("remote");
              }}
              onDisconnect={(sid) =>
                void cleanupViewerSession(sid, true, "Viewer memutuskan")
              }
              onLockRemote={(sid) =>
                viewerTransportsRef.current.get(sid)?.sendControl({
                  type: "remote_action_request",
                  action: "lock_screen",
                })
              }
              onConnect={(opts) => void handleConnect(opts)}
              onListRemoteDir={handleListRemoteDir}
              onRemoteMkdir={(sid, parentDir, folderName) =>
                handleRemoteOp(sid, (reqId) => ({
                  type: "fs_mkdir_request",
                  req_id: reqId,
                  parent_dir: parentDir,
                  folder_name: folderName,
                }))
              }
              onRemoteDelete={(sid, path) =>
                handleRemoteOp(sid, (reqId) => ({
                  type: "fs_delete_request",
                  req_id: reqId,
                  path,
                }))
              }
              onUploadFile={handleUploadLocalFileToRemote}
              onDownloadFile={handleDownloadRemoteFileToLocal}
              onTogglePauseTransfer={(tid) => {
                const cur = transferControlRef.current.get(tid);
                if (cur) {
                  cur.paused = !cur.paused;
                  setQueue((prev) =>
                    prev.map((q) =>
                      q.id === tid
                        ? { ...q, status: cur.paused ? "jeda" : "berjalan" }
                        : q
                    )
                  );
                }
              }}
              onCancelTransfer={(tid) => {
                const cur = transferControlRef.current.get(tid);
                if (cur) cur.cancelled = true;
              }}
              onClearFinishedTransfers={() =>
                setQueue((prev) =>
                  prev.filter(
                    (q) => q.status === "berjalan" || q.status === "jeda"
                  )
                )
              }
              onClearTransferHistory={async () => {
                const hist = await invoke<TransferLogEntry[]>(
                  "clear_transfer_history"
                );
                setIdentity((prev) =>
                  prev ? { ...prev, transfer_history: hist } : null
                );
              }}
            />
          )}

          {navTab === "devices" && (
            <DevicesPage
              identity={identity}
              lanPeers={lanPeers}
              onUpsertDevice={async (record) => {
                const devices = await invoke<DeviceRecord[]>("upsert_device", {
                  record,
                });
                setIdentity((prev) => (prev ? { ...prev, devices } : null));
              }}
              onDeleteDevice={async (id) => {
                const devices = await invoke<DeviceRecord[]>("delete_device", {
                  id,
                });
                setIdentity((prev) => (prev ? { ...prev, devices } : null));
              }}
              onConnect={(opts) => void handleConnect(opts)}
              onCopy={handleCopy}
              onNavigate={setNavTab}
            />
          )}

          {navTab === "sessions" && (
            <SessionsPage
              identity={identity}
              outgoingSessions={outgoingSessions}
              incomingSessions={incomingSessions}
              onSwitchToSession={(sid, mode) => {
                setActiveOutgoingId(sid);
                setNavTab(mode === "files" ? "files" : "remote");
              }}
              onDisconnectOutgoing={(sid) =>
                void cleanupViewerSession(sid, true, "Viewer memutuskan")
              }
              onDisconnectIncoming={(sid) =>
                void stopHostSession(sid, true)
              }
              onReconnect={(deviceId, mode) =>
                void handleConnect({ targetInput: deviceId, mode })
              }
              onDeleteSessionLog={async (sid) => {
                const session_history = await invoke<SessionLogEntry[]>(
                  "delete_session_log",
                  { sessionId: sid }
                );
                setIdentity((prev) =>
                  prev ? { ...prev, session_history } : null
                );
              }}
              onClearSessionHistory={async () => {
                const session_history = await invoke<SessionLogEntry[]>(
                  "clear_session_history"
                );
                setIdentity((prev) =>
                  prev ? { ...prev, session_history } : null
                );
              }}
            />
          )}

          {navTab === "contacts" && (
            <ContactsPage
              identity={identity}
              lanPeers={lanPeers}
              onUpsertDevice={async (record) => {
                const devices = await invoke<DeviceRecord[]>("upsert_device", {
                  record,
                });
                setIdentity((prev) => (prev ? { ...prev, devices } : null));
              }}
              onDeleteDevice={async (id) => {
                const devices = await invoke<DeviceRecord[]>("delete_device", {
                  id,
                });
                setIdentity((prev) => (prev ? { ...prev, devices } : null));
              }}
              onAddGroup={async (name) => {
                const groups = await invoke<string[]>("add_group", { name });
                setIdentity((prev) => (prev ? { ...prev, groups } : null));
              }}
              onDeleteGroup={async (name) => {
                const groups = await invoke<string[]>("delete_group", { name });
                setIdentity((prev) => (prev ? { ...prev, groups } : null));
              }}
              onAddTag={async (tag) => {
                const tags = await invoke<TagDef[]>("add_tag", { tag });
                setIdentity((prev) => (prev ? { ...prev, tags } : null));
              }}
              onDeleteTag={async (name) => {
                const tags = await invoke<TagDef[]>("delete_tag", { name });
                setIdentity((prev) => (prev ? { ...prev, tags } : null));
              }}
              onConnect={(opts) => void handleConnect(opts)}
              onCopy={handleCopy}
              onNavigate={setNavTab}
            />
          )}

          {navTab === "settings" && (
            <SettingsPage
              identity={identity}
              signalingStatus={signalingStatus}
              onSaveSettings={async (opts) => {
                const updated = await invoke<HostIdentity>(
                  "update_full_settings",
                  {
                    deviceName: opts.deviceName,
                    signalingUrl: opts.signalingUrl,
                    qualityPreset: opts.qualityPreset,
                    maxFps: opts.maxFps,
                    settings: opts.settings,
                  }
                );
                const prevUrl = identity.signaling_url;
                setIdentity(updated);
                const regPayload = {
                  device_id: updated.device_id,
                  device_name: updated.device_name,
                  platform: updated.platform,
                  unattended_enabled: updated.unattended_enabled,
                };
                localHostHubRef.current?.updateIdentity(regPayload);
                if (updated.signaling_url !== prevUrl) {
                  if (updated.signaling_url.trim()) {
                    cloudSignalingRef.current?.connect(
                      updated.signaling_url,
                      regPayload
                    );
                  } else {
                    cloudSignalingRef.current?.dispose();
                    setSignalingStatus("offline");
                  }
                } else {
                  cloudSignalingRef.current?.updateIdentity(regPayload);
                }
                showQuickToast("Pengaturan berhasil diterapkan.", "success");
              }}
              onResetSettings={async () => {
                const updated = await invoke<HostIdentity>(
                  "reset_full_settings"
                );
                setIdentity(updated);
                if (updated.signaling_url.trim()) {
                  cloudSignalingRef.current?.connect(updated.signaling_url, {
                    device_id: updated.device_id,
                    device_name: updated.device_name,
                    platform: updated.platform,
                    unattended_enabled: updated.unattended_enabled,
                  });
                } else {
                  cloudSignalingRef.current?.dispose();
                  setSignalingStatus("offline");
                }
                showQuickToast(
                  "Pengaturan dikembalikan ke standar awal.",
                  "info"
                );
              }}
              onSetUnattendedPassword={async (password) => {
                const enabled = await invoke<boolean>(
                  "set_unattended_password",
                  { password }
                );
                setIdentity((prev) =>
                  prev ? { ...prev, unattended_enabled: enabled } : null
                );
              }}
              onRefreshPin={() => void handleRefreshPin()}
              onNavigate={setNavTab}
            />
          )}
          </Suspense>
        </main>
      </div>

      {/* Optional Voice / Video Call Overlay */}
      <CallOverlay
        call={activeCall}
        onAcceptVoice={() => void callManagerRef.current?.acceptIncomingCall(false)}
        onAcceptVideo={() => void callManagerRef.current?.acceptIncomingCall(true)}
        onReject={() => callManagerRef.current?.rejectIncomingCall()}
        onToggleMic={() => callManagerRef.current?.toggleMic()}
        onToggleCam={() => void callManagerRef.current?.toggleCam()}
        onEnd={() => callManagerRef.current?.endCall(true)}
      />

      {/* PIN / Unattended Password Modal */}
      {pinPrompt && (
        <PinPromptModal
          hostLabel={pinPrompt.hostLabel}
          unattendedAvailable={pinPrompt.unattendedAvailable}
          onSubmit={(secret) => void handleSubmitPin(secret)}
          onCancel={() =>
            void cleanupViewerSession(
              pinPrompt.sessionId,
              true,
              "Dibatalkan saat autentikasi",
              "ditolak"
            )
          }
        />
      )}

      {/* Floating Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 rounded-xl px-4 py-2.5 text-xs font-semibold shadow-lg ${
            toast.kind === "success"
              ? "bg-emerald-600 text-white"
              : toast.kind === "error"
              ? "bg-rose-600 text-white"
              : toast.kind === "warning"
              ? "bg-amber-500 text-white"
              : "bg-[#163A70] text-white"
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
export default App;
