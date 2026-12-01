import { useEffect, useRef, useState } from "react";
import {
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Phone,
  PhoneIncoming,
  PhoneOff,
  Video,
  VideoOff,
} from "lucide-react";
import type { CallUiState } from "../lib/callManager";
import { formatDuration } from "../lib/format";

interface CallOverlayProps {
  call: CallUiState | null;
  onAcceptVoice: () => void;
  onAcceptVideo: () => void;
  onReject: () => void;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onEnd: () => void;
}

export function CallOverlay({
  call,
  onAcceptVoice,
  onAcceptVideo,
  onReject,
  onToggleMic,
  onToggleCam,
  onEnd,
}: CallOverlayProps) {
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);
  const [minimized, setMinimized] = useState(false);
  const [elapsedSecs, setElapsedSecs] = useState(0);

  useEffect(() => {
    if (!call || call.status !== "active" || !call.startedAt) {
      setElapsedSecs(0);
      return;
    }
    const tick = () => {
      setElapsedSecs(
        Math.max(0, Math.floor((Date.now() - (call.startedAt ?? Date.now())) / 1000))
      );
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [call?.callId, call?.status, call?.startedAt]);

  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = call?.localStream ?? null;
    }
  }, [call?.localStream, call?.camEnabled, minimized]);

  useEffect(() => {
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = call?.remoteStream ?? null;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = call?.remoteStream ?? null;
    }
  }, [call?.remoteStream, call?.remoteCamEnabled, minimized]);

  if (!call) return null;

  if (call.status === "incoming") {
    return (
      <div className="fixed top-4 right-4 z-50 w-80 rounded-2xl border border-blue-200 bg-white p-4 shadow-2xl">
        <div className="flex items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#EEF4FF] text-[#1D4ED8]">
            {call.withVideo ? (
              <Video className="h-5 w-5 animate-pulse" />
            ) : (
              <PhoneIncoming className="h-5 w-5 animate-pulse" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-bold uppercase tracking-wide text-[#1D4ED8]">
              {call.withVideo ? "Video Call Masuk" : "Panggilan Suara Masuk"}
            </div>
            <div className="truncate text-sm font-bold text-[#0F274A]">
              {call.peerName}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              Opsional — sesi remote desktop tetap berjalan normal
            </div>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <button
            onClick={onAcceptVoice}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            <Phone className="h-3.5 w-3.5" />
            Terima Suara
          </button>
          {call.withVideo && (
            <button
              onClick={onAcceptVideo}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#163A70] px-3 py-2 text-xs font-semibold text-white hover:bg-[#1D4ED8]"
            >
              <Video className="h-3.5 w-3.5" />
              Video
            </button>
          )}
          <button
            onClick={onReject}
            className="inline-flex items-center justify-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
          >
            <PhoneOff className="h-3.5 w-3.5" />
            Tolak
          </button>
        </div>
      </div>
    );
  }

  const showVideoBox =
    !minimized &&
    (call.withVideo ||
      call.camEnabled ||
      call.remoteCamEnabled ||
      (call.remoteStream?.getVideoTracks().length ?? 0) > 0);

  return (
    <div className="fixed right-4 bottom-4 z-50 w-72 overflow-hidden rounded-2xl border border-slate-700/80 bg-slate-900/95 text-white shadow-2xl backdrop-blur-md">
      {/* Hidden audio sink ensures voice always plays even when minimized or audio-only */}
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              call.status === "active"
                ? "bg-emerald-400"
                : "animate-pulse bg-amber-400"
            }`}
          />
          <span className="truncate font-semibold">{call.peerName}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[11px] text-slate-300">
            {call.status === "active"
              ? formatDuration(elapsedSecs)
              : call.status === "outgoing"
              ? "Memanggil..."
              : "Menghubungkan..."}
          </span>
          <button
            onClick={() => setMinimized((v) => !v)}
            className="rounded-lg p-1 text-slate-300 hover:bg-white/10 hover:text-white"
            title={minimized ? "Perbesar panel panggilan" : "Perkecil"}
          >
            {minimized ? (
              <Maximize2 className="h-3.5 w-3.5" />
            ) : (
              <Minimize2 className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {showVideoBox && (
        <div className="relative h-40 w-full bg-black">
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            muted
            className={`h-full w-full object-cover ${
              call.remoteCamEnabled ? "opacity-100" : "opacity-25"
            }`}
          />
          {!call.remoteCamEnabled && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-[11px] text-slate-300">
              <VideoOff className="mb-1 h-5 w-5 text-slate-400" />
              Kamera lawan dimatikan
            </div>
          )}
          {call.localStream && call.localStream.getVideoTracks().length > 0 && (
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className={`absolute right-2 bottom-2 h-14 w-20 rounded-lg border border-white/25 bg-slate-800 object-cover ${
                call.camEnabled ? "opacity-100" : "opacity-30"
              }`}
            />
          )}
        </div>
      )}

      {!minimized && (
        <div className="flex items-center justify-center gap-2 px-3 py-2.5">
          <button
            onClick={onToggleMic}
            className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold ${
              call.micEnabled
                ? "bg-white/15 text-white hover:bg-white/25"
                : "bg-amber-500/25 text-amber-200 hover:bg-amber-500/35"
            }`}
            title={call.micEnabled ? "Bisukan Mikrofon" : "Nyalakan Mikrofon"}
          >
            {call.micEnabled ? (
              <Mic className="h-3.5 w-3.5" />
            ) : (
              <MicOff className="h-3.5 w-3.5" />
            )}
            {call.micEnabled ? "Mic" : "Bisukan"}
          </button>

          {call.withVideo && (
            <button
              onClick={onToggleCam}
              className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold ${
                call.camEnabled
                  ? "bg-white/15 text-white hover:bg-white/25"
                  : "bg-slate-700 text-slate-300 hover:bg-slate-600"
              }`}
              title={call.camEnabled ? "Matikan Kamera" : "Nyalakan Kamera"}
            >
              {call.camEnabled ? (
                <Video className="h-3.5 w-3.5" />
              ) : (
                <VideoOff className="h-3.5 w-3.5" />
              )}
              Cam
            </button>
          )}

          <button
            onClick={onEnd}
            className="inline-flex items-center gap-1 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
            title="Akhiri Panggilan"
          >
            <PhoneOff className="h-3.5 w-3.5" />
            Akhiri
          </button>
        </div>
      )}
    </div>
  );
}
