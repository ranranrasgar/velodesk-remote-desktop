import type { ControlMessage, IceServerConfig } from "./types";

export type CallStatus =
  | "idle"
  | "outgoing"
  | "incoming"
  | "connecting"
  | "active";

export interface CallUiState {
  sessionId: string;
  callId: string;
  peerName: string;
  role: "caller" | "callee";
  withVideo: boolean;
  status: CallStatus;
  micEnabled: boolean;
  camEnabled: boolean;
  remoteMicEnabled: boolean;
  remoteCamEnabled: boolean;
  startedAt: number | null;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
}

type SendControlFn = (sessionId: string, msg: ControlMessage) => boolean;

interface InternalCall {
  state: CallUiState;
  pc: RTCPeerConnection | null;
  pendingIce: RTCIceCandidateInit[];
  hasRemoteDesc: boolean;
  iceServers: IceServerConfig[];
  localDisplayName: string;
}

export class CallSessionManager {
  private active: InternalCall | null = null;
  private onStateChange: (state: CallUiState | null) => void;
  private onNotify: (text: string, tone: "info" | "warn" | "error") => void;
  private sendControl: SendControlFn;

  constructor(opts: {
    sendControl: SendControlFn;
    onStateChange: (state: CallUiState | null) => void;
    onNotify: (text: string, tone: "info" | "warn" | "error") => void;
  }) {
    this.sendControl = opts.sendControl;
    this.onStateChange = opts.onStateChange;
    this.onNotify = opts.onNotify;
  }

  getState(): CallUiState | null {
    return this.active ? { ...this.active.state } : null;
  }

  private emit() {
    this.onStateChange(this.active ? { ...this.active.state } : null);
  }

  private async acquireMedia(
    wantVideo: boolean
  ): Promise<{ stream: MediaStream; actualVideo: boolean }> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Perangkat atau WebView tidak mendukung mikrofon/kamera.");
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: wantVideo
          ? {
              width: { ideal: 640 },
              height: { ideal: 360 },
              frameRate: { ideal: 24 },
            }
          : false,
      });
      return {
        stream,
        actualVideo: wantVideo && stream.getVideoTracks().length > 0,
      };
    } catch (err) {
      if (wantVideo) {
        // Fallback smoothly to voice-only if webcam is missing or busy.
        const audioOnly = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
        this.onNotify(
          "Kamera tidak ditemukan/digunakan aplikasi lain — melanjutkan panggilan suara saja.",
          "warn"
        );
        return { stream: audioOnly, actualVideo: false };
      }
      throw err;
    }
  }

  async startCall(opts: {
    sessionId: string;
    peerName: string;
    localName: string;
    withVideo: boolean;
    iceServers: IceServerConfig[];
  }) {
    if (this.active) {
      this.onNotify("Sudah ada panggilan aktif. Akhiri terlebih dahulu.", "warn");
      return;
    }
    const callId = crypto.randomUUID();
    try {
      const { stream, actualVideo } = await this.acquireMedia(opts.withVideo);
      this.active = {
        state: {
          sessionId: opts.sessionId,
          callId,
          peerName: opts.peerName,
          role: "caller",
          withVideo: actualVideo,
          status: "outgoing",
          micEnabled: true,
          camEnabled: actualVideo,
          remoteMicEnabled: true,
          remoteCamEnabled: actualVideo,
          startedAt: null,
          localStream: stream,
          remoteStream: null,
        },
        pc: null,
        pendingIce: [],
        hasRemoteDesc: false,
        iceServers: opts.iceServers,
        localDisplayName: opts.localName,
      };
      this.emit();

      const sent = this.sendControl(opts.sessionId, {
        type: "call_invite",
        call_id: callId,
        with_video: actualVideo,
        caller_name: opts.localName,
      });
      if (!sent) {
        this.cleanup("Jalur kontrol sesi belum siap untuk panggilan.");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.onNotify(
        `Gagal mengakses mikrofon/kamera (panggilan dibatalkan): ${msg}`,
        "error"
      );
    }
  }

  async acceptIncomingCall(withVideo: boolean) {
    const cur = this.active;
    if (!cur || cur.state.status !== "incoming") return;

    try {
      const wantVideo = withVideo && cur.state.withVideo ? true : withVideo;
      const { stream, actualVideo } = await this.acquireMedia(wantVideo);
      if (!this.active || this.active.state.callId !== cur.state.callId) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      cur.state.localStream = stream;
      cur.state.withVideo = cur.state.withVideo || actualVideo;
      cur.state.camEnabled = actualVideo;
      cur.state.micEnabled = true;
      cur.state.status = "connecting";
      this.createPeerConnection(cur);
      this.emit();

      this.sendControl(cur.state.sessionId, {
        type: "call_accept",
        call_id: cur.state.callId,
        with_video: actualVideo,
        callee_name: cur.localDisplayName,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.onNotify(`Tidak bisa menerima panggilan: ${msg}`, "error");
      this.rejectIncomingCall("Mikrofon tidak tersedia");
    }
  }

  rejectIncomingCall(reason?: string) {
    const cur = this.active;
    if (!cur) return;
    this.sendControl(cur.state.sessionId, {
      type: "call_reject",
      call_id: cur.state.callId,
      reason: reason ?? null,
    });
    this.cleanup();
  }

  endCall(notifyPeer = true) {
    const cur = this.active;
    if (!cur) return;
    if (notifyPeer) {
      this.sendControl(cur.state.sessionId, {
        type: "call_end",
        call_id: cur.state.callId,
      });
    }
    this.cleanup();
  }

  endCallsForSession(sessionId: string) {
    if (this.active && this.active.state.sessionId === sessionId) {
      this.cleanup();
    }
  }

  toggleMic() {
    const cur = this.active;
    if (!cur || !cur.state.localStream) return;
    const next = !cur.state.micEnabled;
    cur.state.localStream.getAudioTracks().forEach((t) => {
      t.enabled = next;
    });
    cur.state.micEnabled = next;
    this.sendControl(cur.state.sessionId, {
      type: "call_media_state",
      call_id: cur.state.callId,
      mic_enabled: next,
      cam_enabled: cur.state.camEnabled,
    });
    this.emit();
  }

  async toggleCam() {
    const cur = this.active;
    if (!cur || !cur.state.localStream) return;
    const videoTracks = cur.state.localStream.getVideoTracks();
    if (videoTracks.length > 0) {
      const next = !cur.state.camEnabled;
      videoTracks.forEach((t) => {
        t.enabled = next;
      });
      cur.state.camEnabled = next;
      this.sendControl(cur.state.sessionId, {
        type: "call_media_state",
        call_id: cur.state.callId,
        mic_enabled: cur.state.micEnabled,
        cam_enabled: next,
      });
      this.emit();
      return;
    }
    this.onNotify(
      "Kamera tidak aktif sejak awal panggilan; mulai Video Call baru untuk menyalakan kamera.",
      "info"
    );
  }

  async handleControl(opts: {
    sessionId: string;
    peerName: string;
    localName: string;
    iceServers: IceServerConfig[];
    msg: ControlMessage;
  }): Promise<boolean> {
    const { msg, sessionId, peerName, localName, iceServers } = opts;
    switch (msg.type) {
      case "call_invite": {
        if (this.active) {
          this.sendControl(sessionId, {
            type: "call_reject",
            call_id: msg.call_id,
            reason: "Perangkat sedang dalam panggilan lain",
          });
          return true;
        }
        this.active = {
          state: {
            sessionId,
            callId: msg.call_id,
            peerName: msg.caller_name || peerName,
            role: "callee",
            withVideo: msg.with_video,
            status: "incoming",
            micEnabled: true,
            camEnabled: msg.with_video,
            remoteMicEnabled: true,
            remoteCamEnabled: msg.with_video,
            startedAt: null,
            localStream: null,
            remoteStream: null,
          },
          pc: null,
          pendingIce: [],
          hasRemoteDesc: false,
          iceServers,
          localDisplayName: localName,
        };
        this.emit();
        return true;
      }

      case "call_accept": {
        const cur = this.active;
        if (!cur || cur.state.callId !== msg.call_id) return true;
        cur.state.status = "connecting";
        cur.state.remoteCamEnabled = msg.with_video;
        cur.state.withVideo = cur.state.withVideo || msg.with_video;
        const pc = this.createPeerConnection(cur);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        if (offer.sdp) {
          this.sendControl(cur.state.sessionId, {
            type: "call_rtc_offer",
            call_id: cur.state.callId,
            sdp: offer.sdp,
          });
        }
        this.emit();
        return true;
      }

      case "call_reject": {
        const cur = this.active;
        if (!cur || cur.state.callId !== msg.call_id) return true;
        this.cleanup(msg.reason || "Panggilan ditolak oleh lawan bicara.");
        return true;
      }

      case "call_end": {
        const cur = this.active;
        if (!cur || cur.state.callId !== msg.call_id) return true;
        this.cleanup("Panggilan selesai.");
        return true;
      }

      case "call_rtc_offer": {
        const cur = this.active;
        if (!cur || cur.state.callId !== msg.call_id) return true;
        const pc = cur.pc || this.createPeerConnection(cur);
        await pc.setRemoteDescription({ type: "offer", sdp: msg.sdp });
        cur.hasRemoteDesc = true;
        await this.flushPendingIce(cur);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (answer.sdp) {
          this.sendControl(cur.state.sessionId, {
            type: "call_rtc_answer",
            call_id: cur.state.callId,
            sdp: answer.sdp,
          });
        }
        this.emit();
        return true;
      }

      case "call_rtc_answer": {
        const cur = this.active;
        if (!cur || !cur.pc || cur.state.callId !== msg.call_id) return true;
        await cur.pc.setRemoteDescription({ type: "answer", sdp: msg.sdp });
        cur.hasRemoteDesc = true;
        await this.flushPendingIce(cur);
        this.emit();
        return true;
      }

      case "call_rtc_ice": {
        const cur = this.active;
        if (!cur || cur.state.callId !== msg.call_id) return true;
        const cand: RTCIceCandidateInit = {
          candidate: msg.candidate,
          sdpMid: msg.sdp_mid ?? undefined,
          sdpMLineIndex: msg.sdp_m_line_index ?? undefined,
        };
        if (cur.pc && cur.hasRemoteDesc) {
          await cur.pc.addIceCandidate(cand).catch(() => {});
        } else {
          cur.pendingIce.push(cand);
        }
        return true;
      }

      case "call_media_state": {
        const cur = this.active;
        if (!cur || cur.state.callId !== msg.call_id) return true;
        cur.state.remoteMicEnabled = msg.mic_enabled;
        cur.state.remoteCamEnabled = msg.cam_enabled;
        this.emit();
        return true;
      }

      default:
        return false;
    }
  }

  private createPeerConnection(call: InternalCall): RTCPeerConnection {
    if (call.pc) return call.pc;
    const pc = new RTCPeerConnection({ iceServers: call.iceServers });
    call.pc = pc;

    const remoteStream = new MediaStream();
    call.state.remoteStream = remoteStream;

    if (call.state.localStream) {
      for (const track of call.state.localStream.getTracks()) {
        pc.addTrack(track, call.state.localStream);
      }
    }

    pc.ontrack = (ev) => {
      if (ev.streams && ev.streams[0]) {
        ev.streams[0].getTracks().forEach((t) => {
          if (!remoteStream.getTracks().some((x) => x.id === t.id)) {
            remoteStream.addTrack(t);
          }
        });
      } else if (ev.track) {
        if (!remoteStream.getTracks().some((x) => x.id === ev.track.id)) {
          remoteStream.addTrack(ev.track);
        }
      }
      if (call.state.status !== "active") {
        call.state.status = "active";
        call.state.startedAt = Date.now();
      }
      this.emit();
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate && this.active === call) {
        this.sendControl(call.state.sessionId, {
          type: "call_rtc_ice",
          call_id: call.state.callId,
          candidate: ev.candidate.candidate,
          sdp_mid: ev.candidate.sdpMid,
          sdp_m_line_index: ev.candidate.sdpMLineIndex,
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.active !== call) return;
      if (pc.connectionState === "connected") {
        if (call.state.status !== "active") {
          call.state.status = "active";
          call.state.startedAt = call.state.startedAt ?? Date.now();
          this.emit();
        }
      } else if (pc.connectionState === "failed") {
        this.cleanup(
          "Koneksi panggilan suara/video terputus (periksa TURN/firewall)."
        );
      }
    };

    return pc;
  }

  private async flushPendingIce(call: InternalCall) {
    if (!call.pc) return;
    while (call.pendingIce.length > 0) {
      const c = call.pendingIce.shift()!;
      await call.pc.addIceCandidate(c).catch(() => {});
    }
  }

  private cleanup(toastMessage?: string) {
    const cur = this.active;
    this.active = null;
    if (cur) {
      if (cur.state.localStream) {
        cur.state.localStream.getTracks().forEach((t) => t.stop());
      }
      if (cur.pc) {
        try {
          cur.pc.close();
        } catch {
          // Ignore close errors
        }
      }
    }
    this.emit();
    if (toastMessage) {
      this.onNotify(toastMessage, "info");
    }
  }

  dispose() {
    this.cleanup();
  }
}
