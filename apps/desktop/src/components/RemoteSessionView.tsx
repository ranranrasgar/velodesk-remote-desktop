import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Copy,
  FolderSync,
  Keyboard,
  Lock,
  LogOut,
  Maximize2,
  MessageSquare,
  Minimize2,
  Monitor,
  MoreHorizontal,
  MousePointer2,
  Phone,
  Scissors,
  Settings,
  Shield,
  Video,
  Volume2,
  VolumeX,
  Wifi,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { AssembledFrame } from "../lib/packetCodec";
import { formatDuration, formatPlatform } from "../lib/format";
import type {
  ChatMessageRecord,
  ClipboardSnippet,
  ControlMessage,
  MouseButtonKind,
  OutgoingViewerSession,
  QualityPreset,
  TransferLogEntry,
  TransportRoute,
} from "../lib/types";
import { SessionShareDrawer } from "./SessionShareDrawer";

interface RemoteSessionViewProps {
  session: OutgoingViewerSession;
  subscribeFrames: (cb: (frame: AssembledFrame) => void) => () => void;
  rttMs: number | null;
  transportRoute: TransportRoute;
  fps: number;
  remoteCursor?: string;
  hostAudioMuted?: boolean;
  hasActiveCall?: boolean;
  fileProgress: string | null;
  chatMessages: ChatMessageRecord[];
  clipboardSnippets: ClipboardSnippet[];
  transferHistory: TransferLogEntry[];
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onToggleHostAudio?: () => void;
  onStartVoiceCall?: () => void;
  onStartVideoCall?: () => void;
  onSendControl: (msg: ControlMessage) => void;
  onSendFile: (file: File) => void;
  onSendChatText: (text: string) => void;
  onSendChatFile: (file: File) => void;
  onSaveChatAttachment: (msg: ChatMessageRecord) => void;
  onPullRemoteClipboard: () => void;
  onPushLocalClipboard: () => void;
  onCopyRemoteText: () => void;
  onCopySnippetText: (text: string) => void;
  onCaptureSnip: (dataUrl: string) => void;
  onSelectMonitor: (index: number) => void;
  onChangeQuality: (preset: QualityPreset, maxFps: number) => void;
  onSwitchToFiles?: () => void;
  onDisconnect: () => void;
}

function mapMouseButton(btn: number): MouseButtonKind {
  switch (btn) {
    case 0:
      return "left";
    case 1:
      return "middle";
    case 2:
      return "right";
    case 3:
      return "back";
    case 4:
      return "forward";
    default:
      return "left";
  }
}

type ZoomSetting = "fit" | 75 | 100 | 125 | 150;
const ZOOM_STEPS: ZoomSetting[] = [75, 100, 125, 150];

// Instant in-memory canvas snapshots per active session so switching tabs has zero spinner delay.
const sessionCanvasCache = new Map<string, HTMLCanvasElement>();

export function clearSessionCanvasCache(sessionId: string) {
  sessionCanvasCache.delete(sessionId);
}

export function RemoteSessionView({
  session,
  subscribeFrames,
  rttMs,
  transportRoute,
  fps,
  remoteCursor = "default",
  hostAudioMuted = false,
  hasActiveCall = false,
  fileProgress,
  chatMessages,
  clipboardSnippets,
  transferHistory,
  isFullscreen,
  onToggleFullscreen,
  onToggleHostAudio,
  onStartVoiceCall,
  onStartVideoCall,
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
  onSwitchToFiles,
  onDisconnect,
}: RemoteSessionViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const subscribeFramesRef = useRef(subscribeFrames);
  subscribeFramesRef.current = subscribeFrames;

  const pendingQueueRef = useRef<AssembledFrame[]>([]);
  const decodingRef = useRef(false);
  const disposedRef = useRef(false);
  const hasPaintedRef = useRef(false);

  const pendingMouseRef = useRef<{ x: number; y: number } | null>(null);
  const mouseRafRef = useRef<number | null>(null);

  const [hasFirstFrame, setHasFirstFrame] = useState(false);
  const [resolution, setResolution] = useState<{ w: number; h: number } | null>(
    null
  );

  // Module toolbar states
  const [controlEnabled, setControlEnabled] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerPinned, setDrawerPinned] = useState(true);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [zoom, setZoom] = useState<ZoomSetting>("fit");
  const [fsBarCollapsed, setFsBarCollapsed] = useState(false);
  const [fsMenu, setFsMenu] = useState<"actions" | "options" | "screen" | null>(null);
  const [fsChatOpen, setFsChatOpen] = useState(false);
  const [elapsedSecs, setElapsedSecs] = useState(() =>
    Math.max(0, Math.floor((Date.now() - session.startedAt) / 1000))
  );

  useEffect(() => {
    const t = window.setInterval(() => {
      setElapsedSecs(
        Math.max(0, Math.floor((Date.now() - session.startedAt) / 1000))
      );
    }, 1000);
    return () => window.clearInterval(t);
  }, [session.startedAt]);

  const onSendControlRef = useRef(onSendControl);
  onSendControlRef.current = onSendControl;
  const onToggleFullscreenRef = useRef(onToggleFullscreen);
  onToggleFullscreenRef.current = onToggleFullscreen;
  const activeMonitorRef = useRef(session.activeMonitor);
  activeMonitorRef.current = session.activeMonitor;
  const pressedButtonsRef = useRef<Set<number>>(new Set());
  const lastClientPosRef = useRef<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const lastSentMoveRef = useRef<{ x: number; y: number } | null>(null);
  const lastMoveSentAtRef = useRef<number>(0);

  // Zero-rerender GPU-accelerated canvas pipeline (keyed strictly by session.sessionId so parent updates never reset the canvas!)
  useEffect(() => {
    disposedRef.current = false;
    hasPaintedRef.current = false;
    pendingQueueRef.current = [];
    decodingRef.current = false;
    let lastKfReqMs = 0;

    const reqKfThrottled = () => {
      const now = Date.now();
      if (now - lastKfReqMs >= 500) {
        lastKfReqMs = now;
        onSendControlRef.current({ type: "request_keyframe" });
      }
    };

    // Blit cached desktop frame immediately if re-opening this session after switching tabs
    const cached = sessionCanvasCache.get(session.sessionId);
    const initCanvas = canvasRef.current;
    if (cached && cached.width > 0 && cached.height > 0 && initCanvas) {
      if (!ctxRef.current) {
        ctxRef.current = initCanvas.getContext("2d", { alpha: false });
      }
      initCanvas.width = cached.width;
      initCanvas.height = cached.height;
      ctxRef.current?.drawImage(cached, 0, 0);
      hasPaintedRef.current = true;
      setHasFirstFrame(true);
      setResolution({ w: cached.width, h: cached.height });
    } else {
      setHasFirstFrame(false);
    }

    // Request an immediate full keyframe so first paint happens in milliseconds
    reqKfThrottled();
    const retryKfTimer = window.setInterval(() => {
      if (!hasPaintedRef.current && !disposedRef.current) {
        reqKfThrottled();
      } else {
        window.clearInterval(retryKfTimer);
      }
    }, 650);

    const pumpDecode = () => {
      if (disposedRef.current || decodingRef.current) return;
      if (pendingQueueRef.current.length === 0) return;

      // Drop leading incremental dirty tiles until at least one full base frame is painted
      while (
        pendingQueueRef.current.length > 0 &&
        pendingQueueRef.current[0].encoding !== 0 &&
        !hasPaintedRef.current
      ) {
        pendingQueueRef.current.shift();
        reqKfThrottled();
      }
      if (pendingQueueRef.current.length === 0) return;

      const canvas = canvasRef.current;
      if (!canvas) return;
      if (!ctxRef.current) {
        ctxRef.current = canvas.getContext("2d", { alpha: false });
      }
      const ctx = ctxRef.current;
      if (!ctx) return;

      // Batch up to 8 queued dirty tiles in parallel (or decode a single keyframe cleanly)
      const batch: AssembledFrame[] = [];
      const first = pendingQueueRef.current.shift()!;
      batch.push(first);
      if (first.encoding !== 0) {
        while (
          batch.length < 8 &&
          pendingQueueRef.current.length > 0 &&
          pendingQueueRef.current[0].encoding !== 0
        ) {
          batch.push(pendingQueueRef.current.shift()!);
        }
      }

      decodingRef.current = true;
      Promise.all(
        batch.map((frame) => {
          const blob = new Blob([frame.bytes as Uint8Array<ArrayBuffer>], {
            type: "image/jpeg",
          });
          return createImageBitmap(blob)
            .then((bitmap) => ({ frame, bitmap }))
            .catch(() => null);
        })
      )
        .then((decoded) => {
          if (disposedRef.current || !canvasRef.current) {
            for (const item of decoded) item?.bitmap.close();
            return;
          }
          let paintedAny = false;
          for (const item of decoded) {
            if (!item) continue;
            const { frame, bitmap } = item;
            if (frame.encoding === 0) {
              if (
                canvas.width !== bitmap.width ||
                canvas.height !== bitmap.height
              ) {
                canvas.width = bitmap.width;
                canvas.height = bitmap.height;
                setResolution({ w: bitmap.width, h: bitmap.height });
              }
              ctx.drawImage(bitmap, 0, 0);
            } else {
              ctx.drawImage(bitmap, frame.x, frame.y);
            }
            bitmap.close();
            paintedAny = true;
          }
          if (paintedAny && !hasPaintedRef.current) {
            hasPaintedRef.current = true;
            setHasFirstFrame(true);
            window.clearInterval(retryKfTimer);
          }
        })
        .finally(() => {
          decodingRef.current = false;
          if (!disposedRef.current && pendingQueueRef.current.length > 0) {
            pumpDecode();
          }
        });
    };

    const unsub = subscribeFramesRef.current((frame) => {
      if (frame.encoding === 0) {
        pendingQueueRef.current = [frame];
      } else {
        if (pendingQueueRef.current.length >= 32) {
          // If dirty tile queue builds up (e.g. slow link), drop backlog & request fresh keyframe
          pendingQueueRef.current = [];
          reqKfThrottled();
          return;
        }
        pendingQueueRef.current.push(frame);
      }
      pumpDecode();
    });

    return () => {
      window.clearInterval(retryKfTimer);
      const curCanvas = canvasRef.current;
      if (hasPaintedRef.current && curCanvas && curCanvas.width > 0 && curCanvas.height > 0) {
        const snap = document.createElement("canvas");
        snap.width = curCanvas.width;
        snap.height = curCanvas.height;
        snap.getContext("2d", { alpha: false })?.drawImage(curCanvas, 0, 0);
        sessionCanvasCache.set(session.sessionId, snap);
      }
      disposedRef.current = true;
      unsub();
      pendingQueueRef.current = [];
      ctxRef.current = null;
    };
  }, [session.sessionId]);

  useEffect(() => {
    if (isFullscreen) {
      canvasRef.current?.focus();
    }
  }, [isFullscreen]);

  const toNormalizedClientCoords = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const canvas = canvasRef.current;
      if (!canvas) return { x: 0, y: 0 };
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };

      let contentLeft = rect.left;
      let contentTop = rect.top;
      let contentW = rect.width;
      let contentH = rect.height;

      // Match CSS `object-contain` scaling so clicks map 1:1 to painted remote pixels
      // even when local viewport and remote monitor aspect ratios differ.
      if (canvas.width > 0 && canvas.height > 0) {
        const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height);
        contentW = canvas.width * scale;
        contentH = canvas.height * scale;
        contentLeft = rect.left + (rect.width - contentW) / 2;
        contentTop = rect.top + (rect.height - contentH) / 2;
      }

      const x = Math.min(Math.max((clientX - contentLeft) / Math.max(contentW, 1), 0), 1);
      const y = Math.min(Math.max((clientY - contentTop) / Math.max(contentH, 1), 0), 1);
      return { x, y };
    },
    []
  );

  const releaseAllRemoteInputs = useCallback(() => {
    if (mouseRafRef.current !== null) {
      window.cancelAnimationFrame(mouseRafRef.current);
      mouseRafRef.current = null;
    }
    pendingMouseRef.current = null;

    if (pressedButtonsRef.current.size > 0) {
      const pt = lastClientPosRef.current;
      for (const btn of pressedButtonsRef.current) {
        onSendControlRef.current({
          type: "mouse_button",
          button: mapMouseButton(btn),
          pressed: false,
          x_norm: pt.x,
          y_norm: pt.y,
          monitor_index: activeMonitorRef.current,
        });
      }
      pressedButtonsRef.current.clear();
    }
    onSendControlRef.current({ type: "release_all_keys" });
  }, []);

  useEffect(() => {
    const win = getCurrentWindow();
    const onKeyGlobal = (ev: KeyboardEvent) => {
      if (ev.key === "F11") {
        ev.preventDefault();
        onToggleFullscreenRef.current();
      }
    };
    const onWindowMouseUp = (ev: MouseEvent) => {
      if (!pressedButtonsRef.current.has(ev.button)) return;
      pressedButtonsRef.current.delete(ev.button);
      if (mouseRafRef.current !== null) {
        window.cancelAnimationFrame(mouseRafRef.current);
        mouseRafRef.current = null;
      }
      pendingMouseRef.current = null;
      const pt = toNormalizedClientCoords(ev.clientX, ev.clientY);
      lastClientPosRef.current = pt;
      onSendControlRef.current({
        type: "mouse_button",
        button: mapMouseButton(ev.button),
        pressed: false,
        x_norm: pt.x,
        y_norm: pt.y,
        monitor_index: activeMonitorRef.current,
      });
    };
    window.addEventListener("keydown", onKeyGlobal);
    window.addEventListener("mouseup", onWindowMouseUp);
    window.addEventListener("blur", releaseAllRemoteInputs);
    return () => {
      window.removeEventListener("keydown", onKeyGlobal);
      window.removeEventListener("mouseup", onWindowMouseUp);
      window.removeEventListener("blur", releaseAllRemoteInputs);
      releaseAllRemoteInputs();
      win.setFullscreen(false).catch(() => {});
    };
  }, [releaseAllRemoteInputs, toNormalizedClientCoords]);

  const toNormalizedCoords = useCallback(
    (e: ReactMouseEvent<HTMLCanvasElement>): { x: number; y: number } =>
      toNormalizedClientCoords(e.clientX, e.clientY),
    [toNormalizedClientCoords]
  );

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!controlEnabled) return;
    const pt = toNormalizedCoords(e);
    const prev = lastSentMoveRef.current;
    if (
      prev &&
      Math.abs(prev.x - pt.x) < 0.0005 &&
      Math.abs(prev.y - pt.y) < 0.0005
    ) {
      return;
    }
    lastClientPosRef.current = pt;
    pendingMouseRef.current = pt;
    if (mouseRafRef.current !== null) return;
    mouseRafRef.current = window.requestAnimationFrame(() => {
      mouseRafRef.current = null;
      const nextPt = pendingMouseRef.current;
      if (!nextPt) return;
      const now = performance.now();
      if (now - lastMoveSentAtRef.current < 18) {
        // Reschedule once to cap mouse_move stream at ~55Hz without losing final resting position
        mouseRafRef.current = window.requestAnimationFrame(() => {
          mouseRafRef.current = null;
          const finalPt = pendingMouseRef.current;
          if (!finalPt) return;
          pendingMouseRef.current = null;
          lastMoveSentAtRef.current = performance.now();
          lastSentMoveRef.current = finalPt;
          onSendControl({
            type: "mouse_move",
            x_norm: finalPt.x,
            y_norm: finalPt.y,
            monitor_index: session.activeMonitor,
          });
        });
        return;
      }
      pendingMouseRef.current = null;
      lastMoveSentAtRef.current = now;
      lastSentMoveRef.current = nextPt;
      onSendControl({
        type: "mouse_move",
        x_norm: nextPt.x,
        y_norm: nextPt.y,
        monitor_index: session.activeMonitor,
      });
    });
  };

  const handlePointerButton = (
    e: ReactPointerEvent<HTMLCanvasElement>,
    pressed: boolean
  ) => {
    if (!controlEnabled) return;
    e.preventDefault();
    canvasRef.current?.focus();

    // Flush/cancel any queued rAF mouse_move so stale coordinates cannot jump after click.
    if (mouseRafRef.current !== null) {
      window.cancelAnimationFrame(mouseRafRef.current);
      mouseRafRef.current = null;
    }
    pendingMouseRef.current = null;

    const pt = toNormalizedCoords(e);
    lastClientPosRef.current = pt;

    if (pressed) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failure on synthetic pointers
      }
      pressedButtonsRef.current.add(e.button);
      const last = lastSentMoveRef.current;
      if (!last || last.x !== pt.x || last.y !== pt.y) {
        lastSentMoveRef.current = pt;
        onSendControl({
          type: "mouse_move",
          x_norm: pt.x,
          y_norm: pt.y,
          monitor_index: session.activeMonitor,
        });
      }
    } else {
      pressedButtonsRef.current.delete(e.button);
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore capture release errors
      }
    }

    onSendControl({
      type: "mouse_button",
      button: mapMouseButton(e.button),
      pressed,
      x_norm: pt.x,
      y_norm: pt.y,
      monitor_index: session.activeMonitor,
    });
  };

  const handleWheel = (e: ReactWheelEvent<HTMLCanvasElement>) => {
    if (!controlEnabled) return;
    e.preventDefault();
    const dy = e.deltaY === 0 ? 0 : e.deltaY > 0 ? -1 : 1;
    const dx = e.deltaX === 0 ? 0 : e.deltaX > 0 ? 1 : -1;
    if (dx !== 0 || dy !== 0) {
      onSendControl({ type: "mouse_wheel", delta_x: dx, delta_y: dy });
    }
  };

  const handleKey = (
    e: ReactKeyboardEvent<HTMLCanvasElement>,
    pressed: boolean
  ) => {
    if (e.key === "F11") {
      e.preventDefault();
      if (pressed) onToggleFullscreen();
      return;
    }
    if (!controlEnabled) return;
    e.preventDefault();
    e.stopPropagation();
    onSendControl({
      type: "key_event",
      code: e.code,
      key: e.key,
      pressed,
      ctrl: e.ctrlKey,
      alt: e.altKey,
      shift: e.shiftKey,
      meta: e.metaKey,
    });
  };

  const handleFilePicked = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) {
      onSendFile(f);
      e.target.value = "";
    }
  };

  const handleSnipCurrentFrame = () => {
    const canvas = canvasRef.current;
    if (!canvas || canvas.width === 0 || canvas.height === 0) return;
    const dataUrl = canvas.toDataURL("image/png");
    onCaptureSnip(dataUrl);
  };

  const stepZoom = (delta: number) => {
    const idx =
      zoom === "fit" ? 1 : ZOOM_STEPS.indexOf(zoom as 75 | 100 | 125 | 150);
    const nextIdx = Math.min(Math.max(idx + delta, 0), ZOOM_STEPS.length - 1);
    setZoom(ZOOM_STEPS[nextIdx]);
  };

  const routeLabel =
    transportRoute === "webrtc_p2p"
      ? "P2P"
      : transportRoute === "webrtc_turn"
      ? "TURN"
      : transportRoute === "ws_relay"
      ? "Relay"
      : "Init";

  const zoomedStyle =
    zoom !== "fit" && resolution
      ? {
          width: `${Math.round((resolution.w * zoom) / 100)}px`,
          height: `${Math.round((resolution.h * zoom) / 100)}px`,
        }
      : undefined;

  return (
    <div
      ref={containerRef}
      className={
        isFullscreen
          ? "flex h-full w-full flex-col bg-black"
          : "flex h-full flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
      }
    >
      <input
        ref={fileInputRef}
        type="file"
        onChange={handleFilePicked}
        className="hidden"
      />
      {/* Top Module Session Toolbar — completely hidden in zero-frame Fullscreen */}
      {!isFullscreen && (
        <div className="relative z-20 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2 text-xs">
          {/* Peer Identity & Connection Telemetry */}
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#EEF4FF] text-[#163A70]">
              <Monitor className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-[#0F274A]">
                  {session.hostName}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                  ● Tersambung
                </span>
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600"
                  title="Rute Transport"
                >
                  <Wifi className="h-3 w-3 text-[#1D4ED8]" />
                  {routeLabel}
                  {rttMs !== null ? ` · ${rttMs}ms` : ""} · {fps} FPS
                </span>
              </div>
              <div className="text-[11px] text-slate-500">
                {formatPlatform(session.hostPlatform)} ·{" "}
                {session.hostIp || session.targetId} · Durasi:{" "}
                <span className="font-mono font-semibold text-slate-700">
                  {formatDuration(elapsedSecs)}
                </span>
                {fileProgress ? ` · ${fileProgress}` : ""}
              </div>
            </div>
          </div>

          {/* Core Action Modules */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              onClick={() => {
                const next = !controlEnabled;
                setControlEnabled(next);
                if (!next) releaseAllRemoteInputs();
              }}
              className={`inline-flex flex-col items-center gap-0.5 rounded-xl px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                controlEnabled
                  ? "bg-[#163A70] text-white shadow-2xs"
                  : "border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
              }`}
              title={
                controlEnabled
                  ? "Kendali Keyboard & Mouse aktif (klik untuk mode lihat saja)"
                  : "Mode lihat saja aktif (klik untuk mengambil kendali)"
              }
            >
              <MousePointer2 className="h-3.5 w-3.5" />
              <span>{controlEnabled ? "Kontrol" : "Lihat Saja"}</span>
            </button>

            {onSwitchToFiles && (
              <button
                onClick={onSwitchToFiles}
                className="inline-flex flex-col items-center gap-0.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                title="Buka Explorer Transfer File Dual-Pane"
              >
                <FolderSync className="h-3.5 w-3.5 text-[#163A70]" />
                <span>Transfer File</span>
              </button>
            )}

            <button
              onClick={() => setDrawerOpen((v) => !v)}
              className={`relative inline-flex flex-col items-center gap-0.5 rounded-xl border px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                drawerOpen
                  ? "border-[#163A70]/40 bg-[#EEF4FF] text-[#163A70]"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
              title="Buka / Tutup Panel Chat & Berbagi"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>Chat</span>
              {chatMessages.length > 0 && !drawerOpen && (
                <span className="absolute right-1.5 top-1 h-2 w-2 rounded-full bg-rose-500" />
              )}
            </button>

            <button
              onClick={handleSnipCurrentFrame}
              disabled={!hasFirstFrame}
              className="inline-flex flex-col items-center gap-0.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              title="Ambil screenshot layar remote & buka editor Snip Tool"
            >
              <Scissors className="h-3.5 w-3.5 text-[#163A70]" />
              <span>Snip</span>
            </button>

            <button
              onClick={onCopyRemoteText}
              className="inline-flex flex-col items-center gap-0.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
              title="Salin teks terpilih / clipboard dari komputer remote ke lokal"
            >
              <Copy className="h-3.5 w-3.5 text-[#163A70]" />
              <span>Copy Text</span>
            </button>

            {onToggleHostAudio && (
              <button
                onClick={onToggleHostAudio}
                className={`inline-flex flex-col items-center gap-0.5 rounded-xl border px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                  !hostAudioMuted
                    ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
                title={
                  hostAudioMuted
                    ? "Suara perangkat remote dibisukan (klik untuk dengar)"
                    : "Suara dari perangkat remote aktif (klik untuk bisukan)"
                }
              >
                {hostAudioMuted ? (
                  <VolumeX className="h-3.5 w-3.5" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5" />
                )}
                <span>{hostAudioMuted ? "Suara Off" : "Suara"}</span>
              </button>
            )}

            {onStartVoiceCall && (
              <button
                onClick={onStartVoiceCall}
                disabled={hasActiveCall}
                className="inline-flex flex-col items-center gap-0.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                title="Mulai Panggilan Suara (Opsional)"
              >
                <Phone className="h-3.5 w-3.5 text-[#163A70]" />
                <span>Telepon</span>
              </button>
            )}

            {onStartVideoCall && (
              <button
                onClick={onStartVideoCall}
                disabled={hasActiveCall}
                className="inline-flex flex-col items-center gap-0.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                title="Mulai Video Call (Opsional)"
              >
                <Video className="h-3.5 w-3.5 text-[#163A70]" />
                <span>Video Call</span>
              </button>
            )}

            <button
              onClick={onToggleFullscreen}
              className="inline-flex flex-col items-center gap-0.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
              title="Layar Penuh tanpa bingkai/menu apapun (F11)"
            >
              <Maximize2 className="h-3.5 w-3.5 text-[#163A70]" />
              <span>Fullscreen</span>
            </button>

            {/* More Popover */}
            <div className="relative">
              <button
                onClick={() => setMoreMenuOpen((v) => !v)}
                className="flex h-11 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                title="Pengaturan & Aksi Lanjutan"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>

              {moreMenuOpen && (
                <div className="absolute right-0 z-30 mt-2 w-60 rounded-2xl border border-slate-200 bg-white p-3 text-xs shadow-xl">
                  <div className="mb-2 font-bold text-[#0F274A]">
                    Opsi Layar & Sistem
                  </div>

                  {session.monitors.length > 1 && (
                    <div className="mb-2">
                      <label className="mb-1 block text-[11px] text-slate-500">
                        Pilih Monitor
                      </label>
                      <select
                        value={session.activeMonitor}
                        onChange={(e) => onSelectMonitor(Number(e.target.value))}
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs"
                      >
                        {session.monitors.map((m) => (
                          <option key={m.index} value={m.index}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="mb-2 grid grid-cols-2 gap-1.5">
                    <select
                      value={session.preset}
                      onChange={(e) =>
                        onChangeQuality(
                          e.target.value as QualityPreset,
                          session.maxFps
                        )
                      }
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px]"
                    >
                      <option value="performance">Hemat</option>
                      <option value="balanced">Seimbang</option>
                      <option value="ultra">Ultra</option>
                    </select>
                    <select
                      value={session.maxFps}
                      onChange={(e) =>
                        onChangeQuality(session.preset, Number(e.target.value))
                      }
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px]"
                    >
                      <option value={15}>15 FPS</option>
                      <option value={30}>30 FPS</option>
                      <option value={60}>60 FPS</option>
                    </select>
                  </div>

                  <div className="space-y-1 border-t border-slate-100 pt-2">
                    <button
                      onClick={() => {
                        onSendControl({ type: "send_sas" });
                        setMoreMenuOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-50"
                    >
                      <Shield className="h-3.5 w-3.5 text-slate-500" />
                      Kirim Ctrl+Shift+Esc (TaskMgr)
                    </button>
                    <button
                      onClick={() => {
                        onSendControl({
                          type: "remote_action_request",
                          action: "lock_screen",
                        });
                        setMoreMenuOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-50"
                    >
                      <Lock className="h-3.5 w-3.5 text-slate-500" />
                      Kunci Layar Remote
                    </button>
                    <button
                      onClick={() => {
                        fileInputRef.current?.click();
                        setMoreMenuOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-50"
                    >
                      <Zap className="h-3.5 w-3.5 text-slate-500" />
                      Kirim File Cepat ke Host
                    </button>
                  </div>
                </div>
              )}
            </div>

            <button
              onClick={onDisconnect}
              className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 text-xs font-bold text-rose-700 hover:bg-rose-600 hover:text-white"
            >
              <LogOut className="h-3.5 w-3.5" />
              Akhiri Sesi
            </button>
          </div>
        </div>
      )}

      {/* Main Split Workspace: Viewport + Collapsible Chat & Berbagi Drawer */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Remote Screen Column: Slim non-overlapping control bar + Full unobstructed canvas */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-black">
          {!isFullscreen && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-[#0B1220] px-3 py-1.5 text-[11px] text-slate-200">
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => onSendControl({ type: "send_sas" })}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-white/10"
                  title="Kirim Ctrl+Shift+Esc (Task Manager)"
                >
                  <Keyboard className="h-3.5 w-3.5 text-slate-300" />
                  <span className="hidden sm:inline">Ctrl+Shift+Esc</span>
                </button>
                {session.monitors.length > 1 && (
                  <button
                    onClick={() =>
                      onSelectMonitor(
                        (session.activeMonitor + 1) % session.monitors.length
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-white/10"
                    title="Ganti Monitor Aktif"
                  >
                    <Monitor className="h-3.5 w-3.5 text-slate-300" />
                    <span className="hidden md:inline">
                      Monitor {session.activeMonitor + 1}/{session.monitors.length}
                    </span>
                  </button>
                )}
                <button
                  onClick={() =>
                    onSendControl({
                      type: "remote_action_request",
                      action: "lock_screen",
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-white/10"
                  title="Kunci Layar Remote"
                >
                  <Lock className="h-3.5 w-3.5 text-slate-300" />
                  <span className="hidden lg:inline">Kunci Layar</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                {resolution && (
                  <span className="hidden rounded bg-white/5 px-2 py-0.5 font-mono text-[10px] text-slate-400 md:inline">
                    {resolution.w}×{resolution.h}
                  </span>
                )}
                <button
                  onClick={handleSnipCurrentFrame}
                  disabled={!hasFirstFrame}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-white/10 disabled:opacity-40"
                  title="Ambil Screenshot (Snip)"
                >
                  <Camera className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Snip</span>
                </button>
                <span className="mx-0.5 h-3.5 w-px bg-white/15" />
                <select
                  value={zoom}
                  onChange={(e) => {
                    const v = e.target.value;
                    setZoom(
                      v === "fit" ? "fit" : (Number(v) as 75 | 100 | 125 | 150)
                    );
                  }}
                  className="rounded bg-slate-900 px-1.5 py-0.5 text-[11px] font-semibold text-white focus:outline-none"
                >
                  <option value="fit">Fit</option>
                  <option value={75}>75%</option>
                  <option value={100}>100%</option>
                  <option value={125}>125%</option>
                  <option value={150}>150%</option>
                </select>
                <button
                  onClick={() => stepZoom(-1)}
                  className="rounded-lg p-1 hover:bg-white/10"
                  title="Perkecil"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => stepZoom(1)}
                  className="rounded-lg p-1 hover:bg-white/10"
                  title="Perbesar"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <span className="mx-0.5 h-3.5 w-px bg-white/15" />
                <button
                  onClick={onToggleFullscreen}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#1D4ED8]/80 px-2 py-1 font-semibold text-white hover:bg-[#1D4ED8]"
                  title="Layar Penuh Tanpa Menu (F11)"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">F11</span>
                </button>
              </div>
            </div>
          )}

          {/* Remote Screen Viewport (100% unobstructed corners so Minimize/Maximize/Close never collide) */}
          <div
            className={`relative flex min-h-0 flex-1 overflow-auto bg-black ${
              isFullscreen ? "p-0" : "p-1"
            } ${
              zoom === "fit"
                ? "items-center justify-center"
                : "items-start justify-center"
            }`}
          >
            {!hasFirstFrame && (
              <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 text-sm text-slate-300">
                <div className="h-7 w-7 animate-spin rounded-full border-2 border-blue-400 border-t-transparent" />
                Menunggu aliran layar jarak jauh...
              </div>
            )}

            {/* Compact UltraViewer-style Fullscreen Top-Center Floating Menu */}
            {isFullscreen && (
              <div className="pointer-events-none fixed inset-x-0 top-0 z-50 flex flex-col items-center">
                {fsBarCollapsed ? (
                  <button
                    type="button"
                    onClick={() => setFsBarCollapsed(false)}
                    className="pointer-events-auto inline-flex items-center gap-1.5 rounded-b-lg border border-t-0 border-slate-300 bg-white/95 px-3 py-0.5 text-[10px] font-semibold text-[#0F274A] shadow-md hover:bg-slate-50"
                    title="Tampilkan Menu Fullscreen"
                  >
                    <ChevronDown className="h-3 w-3 text-[#163A70]" />
                    <span>{session.hostName}</span>
                    <span className="text-slate-400">· {fps} FPS</span>
                  </button>
                ) : (
                  <div className="pointer-events-auto relative flex items-center divide-x divide-slate-200 rounded-b-xl border border-t-0 border-slate-300/90 bg-white text-xs text-slate-800 shadow-lg">
                    {/* Actions Dropdown */}
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() =>
                          setFsMenu((m) => (m === "actions" ? null : "actions"))
                        }
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                          fsMenu === "actions"
                            ? "bg-[#EEF4FF] text-[#163A70]"
                            : "hover:bg-slate-100"
                        }`}
                      >
                        <Zap className="h-3.5 w-3.5 text-amber-500" />
                        <span>Aksi</span>
                        <ChevronDown className="h-3 w-3 text-slate-400" />
                      </button>
                      {fsMenu === "actions" && (
                        <div className="absolute left-0 top-full z-50 mt-1 w-56 rounded-xl border border-slate-200 bg-white p-1.5 text-[11px] shadow-xl">
                          <button
                            type="button"
                            onClick={() => {
                              const next = !controlEnabled;
                              setControlEnabled(next);
                              if (!next) releaseAllRemoteInputs();
                              setFsMenu(null);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100"
                          >
                            <MousePointer2 className="h-3.5 w-3.5 text-[#163A70]" />
                            {controlEnabled
                              ? "Ubah ke Mode Lihat Saja"
                              : "Aktifkan Kendali Remote"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onSendControl({ type: "send_sas" });
                              setFsMenu(null);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100"
                          >
                            <Shield className="h-3.5 w-3.5 text-slate-500" />
                            Kirim Ctrl+Shift+Esc (TaskMgr)
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onSendControl({
                                type: "remote_action_request",
                                action: "lock_screen",
                              });
                              setFsMenu(null);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100"
                          >
                            <Lock className="h-3.5 w-3.5 text-slate-500" />
                            Kunci Layar Remote
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onCopyRemoteText();
                              setFsMenu(null);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100"
                          >
                            <Copy className="h-3.5 w-3.5 text-slate-500" />
                            Salin Teks Remote
                          </button>
                          <button
                            type="button"
                            disabled={!hasFirstFrame}
                            onClick={() => {
                              handleSnipCurrentFrame();
                              setFsMenu(null);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100 disabled:opacity-40"
                          >
                            <Scissors className="h-3.5 w-3.5 text-slate-500" />
                            Ambil Screenshot (Snip)
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              fileInputRef.current?.click();
                              setFsMenu(null);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-slate-100"
                          >
                            <FolderSync className="h-3.5 w-3.5 text-slate-500" />
                            Kirim File Cepat ke Host
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Options Dropdown */}
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() =>
                          setFsMenu((m) => (m === "options" ? null : "options"))
                        }
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                          fsMenu === "options"
                            ? "bg-[#EEF4FF] text-[#163A70]"
                            : "hover:bg-slate-100"
                        }`}
                      >
                        <Settings className="h-3.5 w-3.5 text-slate-500" />
                        <span>Opsi</span>
                        <ChevronDown className="h-3 w-3 text-slate-400" />
                      </button>
                      {fsMenu === "options" && (
                        <div className="absolute left-0 top-full z-50 mt-1 w-60 space-y-2 rounded-xl border border-slate-200 bg-white p-2.5 text-[11px] shadow-xl">
                          <div className="grid grid-cols-2 gap-1.5">
                            <div>
                              <div className="mb-1 text-[10px] font-semibold text-slate-500">
                                Kualitas
                              </div>
                              <select
                                value={session.preset}
                                onChange={(e) =>
                                  onChangeQuality(
                                    e.target.value as QualityPreset,
                                    session.maxFps
                                  )
                                }
                                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px]"
                              >
                                <option value="performance">Hemat</option>
                                <option value="balanced">Seimbang</option>
                                <option value="ultra">Ultra</option>
                              </select>
                            </div>
                            <div>
                              <div className="mb-1 text-[10px] font-semibold text-slate-500">
                                Frame Rate
                              </div>
                              <select
                                value={session.maxFps}
                                onChange={(e) =>
                                  onChangeQuality(
                                    session.preset,
                                    Number(e.target.value)
                                  )
                                }
                                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px]"
                              >
                                <option value={15}>15 FPS</option>
                                <option value={30}>30 FPS</option>
                                <option value={60}>60 FPS</option>
                              </select>
                            </div>
                          </div>
                          <div className="space-y-1 border-t border-slate-100 pt-1.5">
                            {onToggleHostAudio && (
                              <button
                                type="button"
                                onClick={onToggleHostAudio}
                                className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left hover:bg-slate-100"
                              >
                                <span className="inline-flex items-center gap-2">
                                  {hostAudioMuted ? (
                                    <VolumeX className="h-3.5 w-3.5 text-slate-400" />
                                  ) : (
                                    <Volume2 className="h-3.5 w-3.5 text-emerald-600" />
                                  )}
                                  Suara Perangkat Remote
                                </span>
                                <span className="text-[10px] font-bold text-slate-500">
                                  {hostAudioMuted ? "Off" : "On"}
                                </span>
                              </button>
                            )}
                            {onStartVoiceCall && (
                              <button
                                type="button"
                                disabled={hasActiveCall}
                                onClick={() => {
                                  onStartVoiceCall();
                                  setFsMenu(null);
                                }}
                                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-100 disabled:opacity-40"
                              >
                                <Phone className="h-3.5 w-3.5 text-[#163A70]" />
                                Panggilan Suara
                              </button>
                            )}
                            {onStartVideoCall && (
                              <button
                                type="button"
                                disabled={hasActiveCall}
                                onClick={() => {
                                  onStartVideoCall();
                                  setFsMenu(null);
                                }}
                                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-100 disabled:opacity-40"
                              >
                                <Video className="h-3.5 w-3.5 text-[#163A70]" />
                                Video Call
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Screen Dropdown */}
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() =>
                          setFsMenu((m) => (m === "screen" ? null : "screen"))
                        }
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                          fsMenu === "screen"
                            ? "bg-[#EEF4FF] text-[#163A70]"
                            : "hover:bg-slate-100"
                        }`}
                      >
                        <Monitor className="h-3.5 w-3.5 text-[#163A70]" />
                        <span>Layar</span>
                        <ChevronDown className="h-3 w-3 text-slate-400" />
                      </button>
                      {fsMenu === "screen" && (
                        <div className="absolute left-0 top-full z-50 mt-1 w-52 space-y-2 rounded-xl border border-slate-200 bg-white p-2.5 text-[11px] shadow-xl">
                          <div>
                            <div className="mb-1 text-[10px] font-semibold text-slate-500">
                              Skala Tampilan
                            </div>
                            <div className="grid grid-cols-3 gap-1">
                              {(["fit", 75, 100, 125, 150] as const).map((z) => (
                                <button
                                  key={String(z)}
                                  type="button"
                                  onClick={() => {
                                    setZoom(z);
                                    setFsMenu(null);
                                  }}
                                  className={`rounded-lg px-2 py-1 text-[10px] font-semibold ${
                                    zoom === z
                                      ? "bg-[#163A70] text-white"
                                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                                  }`}
                                >
                                  {z === "fit" ? "Fit" : `${z}%`}
                                </button>
                              ))}
                            </div>
                          </div>
                          {session.monitors.length > 1 && (
                            <div className="border-t border-slate-100 pt-1.5">
                              <div className="mb-1 text-[10px] font-semibold text-slate-500">
                                Pilih Monitor
                              </div>
                              <select
                                value={session.activeMonitor}
                                onChange={(e) => {
                                  onSelectMonitor(Number(e.target.value));
                                  setFsMenu(null);
                                }}
                                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px]"
                              >
                                {session.monitors.map((m) => (
                                  <option key={m.index} value={m.index}>
                                    {m.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setFsMenu(null);
                              onToggleFullscreen();
                            }}
                            className="flex w-full items-center gap-2 rounded-lg border-t border-slate-100 px-2 pt-2 pb-1 text-left font-semibold text-[#163A70] hover:bg-slate-50"
                          >
                            <Minimize2 className="h-3.5 w-3.5" />
                            Keluar Fullscreen (F11)
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Chat Toggle */}
                    <button
                      type="button"
                      onClick={() => {
                        setFsMenu(null);
                        setFsChatOpen((v) => !v);
                      }}
                      className={`relative inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                        fsChatOpen
                          ? "bg-[#EEF4FF] text-[#163A70]"
                          : "hover:bg-slate-100"
                      }`}
                    >
                      <MessageSquare className="h-3.5 w-3.5 text-[#1D4ED8]" />
                      <span>Chat</span>
                      {chatMessages.length > 0 && !fsChatOpen && (
                        <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
                      )}
                    </button>

                    {/* Compact Route & FPS + Window Controls */}
                    <div className="flex items-center gap-1 px-2 py-1 text-[10px] text-slate-500">
                      <span className="hidden font-mono sm:inline">
                        {routeLabel}
                        {rttMs !== null ? ` ${rttMs}ms` : ""} · {fps} FPS
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setFsMenu(null);
                          setFsBarCollapsed(true);
                        }}
                        className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                        title="Sembunyikan Menu ke Atas"
                      >
                        <ChevronUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setFsMenu(null);
                          onToggleFullscreen();
                        }}
                        className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-[#163A70]"
                        title="Keluar Fullscreen (F11)"
                      >
                        <Minimize2 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={onDisconnect}
                        className="rounded p-1 text-rose-600 hover:bg-rose-50"
                        title="Akhiri Sesi Remote"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <canvas
              ref={canvasRef}
              tabIndex={0}
              style={{
                ...zoomedStyle,
                touchAction: "none",
                cursor: controlEnabled ? remoteCursor : "default",
              }}
              onContextMenu={(e) => e.preventDefault()}
              onPointerMove={handlePointerMove}
              onPointerDown={(e) => {
                if (fsMenu) setFsMenu(null);
                handlePointerButton(e, true);
              }}
              onPointerUp={(e) => handlePointerButton(e, false)}
              onPointerCancel={releaseAllRemoteInputs}
              onLostPointerCapture={() => {
                if (pressedButtonsRef.current.size > 0) {
                  releaseAllRemoteInputs();
                }
              }}
              onWheel={handleWheel}
              onKeyDown={(e) => handleKey(e, true)}
              onKeyUp={(e) => handleKey(e, false)}
              onBlur={releaseAllRemoteInputs}
              className={`${
                zoom === "fit"
                  ? isFullscreen
                    ? "h-full w-full object-contain"
                    : "max-h-full max-w-full object-contain"
                  : "shrink-0"
              } outline-none`}
            />
          </div>
        </div>

        {/* Right Side Panel: Chat & Berbagi — docked in normal mode, floating in Fullscreen when toggled */}
        {((!isFullscreen && (drawerOpen || drawerPinned)) ||
          (isFullscreen && fsChatOpen)) && (
          <div
            className={
              isFullscreen
                ? "fixed right-2 top-11 bottom-2 z-40 flex shadow-2xl"
                : "flex"
            }
          >
            <SessionShareDrawer
              session={session}
              messages={chatMessages}
              clipboardSnippets={clipboardSnippets}
              transferHistory={transferHistory}
              pinned={isFullscreen ? false : drawerPinned}
              onTogglePin={() => {
                if (!isFullscreen) setDrawerPinned((v) => !v);
              }}
              onClose={() => {
                if (isFullscreen) {
                  setFsChatOpen(false);
                } else {
                  setDrawerPinned(false);
                  setDrawerOpen(false);
                }
              }}
              onSendChatText={onSendChatText}
              onSendChatFile={onSendChatFile}
              onTriggerSnipToChat={handleSnipCurrentFrame}
              onPullRemoteClipboard={onPullRemoteClipboard}
              onPushLocalClipboard={onPushLocalClipboard}
              onCopyRemoteSelection={onCopyRemoteText}
              onSaveAttachment={onSaveChatAttachment}
              onCopySnippetText={onCopySnippetText}
              onOpenDualPane={() => onSwitchToFiles?.()}
            />
          </div>
        )}
      </div>
    </div>
  );
}
