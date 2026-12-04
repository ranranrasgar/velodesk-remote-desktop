import {
  decodePacket,
  encodeJsonControl,
  FrameAssembler,
  MAGIC_AUDIO_FRAME,
  MAGIC_FILE_CHUNK,
  MAGIC_VIDEO_CHUNK,
  type AssembledFrame,
  type AudioFramePacket,
  type DecodedFileChunk,
} from "./packetCodec";
import type { SignalingClient } from "./signaling";
import type {
  ControlMessage,
  IceServerConfig,
  SignalingMessage,
  TransportRoute,
} from "./types";

export interface TransportCallbacks {
  onReady?: () => void;
  onFrame?: (frame: AssembledFrame) => void;
  onAudioFrame?: (audio: AudioFramePacket) => void;
  onControl?: (msg: ControlMessage) => void;
  onFileChunk?: (chunk: DecodedFileChunk) => void;
  onRouteChange?: (route: TransportRoute) => void;
  onStats?: (stats: { rttMs: number | null; route: TransportRoute }) => void;
}

const VIDEO_BUFFER_HIGH_WATER = 96 * 1024;
const AUDIO_BUFFER_HIGH_WATER = 64 * 1024;

/**
 * Manages P2P WebRTC DataChannels (`velodesk-ctrl` and `velodesk-video`) with
 * seamless WebSocket binary relay fallback if ICE fails or has no TURN server.
 */
export class PeerTransport {
  readonly sessionId: string;
  readonly targetId: string;
  readonly role: "viewer" | "host";

  private pc: RTCPeerConnection;
  private ctrlDc: RTCDataChannel | null = null;
  private bulkDc: RTCDataChannel | null = null;
  private videoDc: RTCDataChannel | null = null;
  private signaling: SignalingClient;
  private callbacks: TransportCallbacks;
  private assembler = new FrameAssembler();

  private route: TransportRoute = "connecting";
  private relayEnabled = false;
  private fallbackTimer: number | null = null;
  private statsTimer: number | null = null;
  private recoverTimer: number | null = null;
  private droppedVideoFrameId: number | null = null;
  private pendingRemoteCandidates: RTCIceCandidateInit[] = [];
  private hasRemoteDescription = false;
  private readyNotified = false;
  private unsubRelay: () => void;
  private closed = false;

  constructor(opts: {
    sessionId: string;
    targetId: string;
    role: "viewer" | "host";
    iceServers: IceServerConfig[];
    signaling: SignalingClient;
    preferRelayOnly?: boolean;
    callbacks: TransportCallbacks;
  }) {
    this.sessionId = opts.sessionId;
    this.targetId = opts.targetId;
    this.role = opts.role;
    this.signaling = opts.signaling;
    this.callbacks = opts.callbacks;

    this.pc = new RTCPeerConnection({
      iceServers: opts.iceServers.map((s) => ({
        urls: s.urls,
        username: s.username,
        credential: s.credential,
      })),
    });

    this.unsubRelay = this.signaling.onRelayPacket((sid, packet) => {
      if (sid !== this.sessionId || this.closed) return;
      this.handleIncomingBinary(packet);
    });

    this.setupPeerConnection(Boolean(opts.preferRelayOnly));
  }

  private setRoute(route: TransportRoute) {
    if (this.route === route) return;
    this.route = route;
    this.callbacks.onRouteChange?.(route);
  }

  private setupPeerConnection(preferRelayOnly = false) {
    this.pc.onicecandidate = (ev) => {
      if (ev.candidate && !this.closed) {
        this.signaling.send({
          type: "rtc_ice_candidate",
          session_id: this.sessionId,
          target_id: this.targetId,
          candidate: ev.candidate.candidate,
          sdp_mid: ev.candidate.sdpMid,
          sdp_m_line_index: ev.candidate.sdpMLineIndex,
        });
      }
    };

    this.pc.onconnectionstatechange = () => {
      if (this.closed) return;
      const st = this.pc.connectionState;
      if (st === "failed" || st === "disconnected") {
        this.activateRelayFallback();
      }
    };

    if (this.role === "viewer") {
      // Dedicated control channel for instant mouse/keyboard/chat/clipboard (never blocked by keyframes or files).
      this.ctrlDc = this.pc.createDataChannel("velodesk-ctrl", { ordered: true });
      // Dedicated reliable bulk channel for multi-chunk keyframes and file transfers.
      this.bulkDc = this.pc.createDataChannel("velodesk-bulk", { ordered: true });
      // Ordered, reliable video channel prevents out-of-order or dropped delta tiles
      // (which otherwise cause permanent window-drag ghosting/tearing on stateful tile-diff).
      // Control input and bulk file transfers stay isolated on separate DataChannels.
      this.videoDc = this.pc.createDataChannel("velodesk-video", {
        ordered: true,
      });
      this.wireCtrlChannel(this.ctrlDc);
      this.wireBulkChannel(this.bulkDc);
      this.wireVideoChannel(this.videoDc);
    } else {
      this.pc.ondatachannel = (ev) => {
        if (ev.channel.label === "velodesk-ctrl") {
          this.ctrlDc = ev.channel;
          this.wireCtrlChannel(ev.channel);
        } else if (ev.channel.label === "velodesk-bulk") {
          this.bulkDc = ev.channel;
          this.wireBulkChannel(ev.channel);
        } else if (ev.channel.label === "velodesk-video") {
          this.videoDc = ev.channel;
          this.wireVideoChannel(ev.channel);
        }
      };
    }

    // Activate binary WS relay quickly if P2P ICE takes > 850ms (or immediately if "ws" mode).
    if (preferRelayOnly) {
      window.setTimeout(() => {
        if (!this.closed) {
          this.activateRelayFallback();
        }
      }, 0);
    } else {
      this.fallbackTimer = window.setTimeout(() => {
        if (!this.isDataChannelReady() && !this.closed) {
          this.activateRelayFallback();
        }
      }, 850);
    }

    this.statsTimer = window.setInterval(() => this.pollStats(), 2000);
    if (this.role === "viewer") {
      let lastRecoverKfAt = 0;
      this.recoverTimer = window.setInterval(() => {
        if (!this.closed && this.assembler.pruneExpiredIncomplete(1200)) {
          const now = Date.now();
          if (now - lastRecoverKfAt >= 3000) {
            lastRecoverKfAt = now;
            this.sendControl({ type: "request_keyframe" });
          }
        }
      }, 900);
    }
  }

  private notifyReadyOnce() {
    if (this.readyNotified || this.closed) return;
    this.readyNotified = true;
    this.callbacks.onReady?.();
  }

  private activateRelayFallback() {
    this.relayEnabled = true;
    if (!this.isDataChannelReady()) {
      this.setRoute("ws_relay");
      this.notifyReadyOnce();
    }
  }

  private wireCtrlChannel(dc: RTCDataChannel) {
    dc.binaryType = "arraybuffer";
    dc.onopen = () => {
      if (this.isDataChannelReady()) {
        this.relayEnabled = false;
        this.updateRouteFromIce();
        this.notifyReadyOnce();
      }
    };
    dc.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        this.handleIncomingBinary(new Uint8Array(ev.data));
      }
    };
    dc.onclose = () => {
      if (!this.closed) this.activateRelayFallback();
    };
  }

  private wireBulkChannel(dc: RTCDataChannel) {
    dc.binaryType = "arraybuffer";
    dc.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        this.handleIncomingBinary(new Uint8Array(ev.data));
      }
    };
  }

  private wireVideoChannel(dc: RTCDataChannel) {
    dc.binaryType = "arraybuffer";
    dc.onopen = () => {
      if (this.isDataChannelReady()) {
        this.relayEnabled = false;
        this.updateRouteFromIce();
        this.notifyReadyOnce();
      }
    };
    dc.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        this.handleIncomingBinary(new Uint8Array(ev.data));
      }
    };
  }

  private handleIncomingBinary(bytes: Uint8Array) {
    const pkt = decodePacket(bytes);
    if (!pkt) return;
    if (pkt.kind === "video_chunk") {
      const assembled = this.assembler.pushChunk(pkt);
      if (assembled) {
        this.callbacks.onFrame?.(assembled);
      }
    } else if (pkt.kind === "audio_frame") {
      this.callbacks.onAudioFrame?.(pkt.audio);
    } else if (pkt.kind === "control") {
      this.callbacks.onControl?.(pkt.message);
    } else if (pkt.kind === "file_chunk") {
      this.callbacks.onFileChunk?.(pkt.chunk);
    }
  }

  async startAsViewer() {
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    if (offer.sdp) {
      this.signaling.send({
        type: "rtc_offer",
        session_id: this.sessionId,
        target_id: this.targetId,
        sdp: offer.sdp,
      });
    }
  }

  async handleSignaling(msg: SignalingMessage) {
    if (this.closed) return;
    if (msg.type === "rtc_offer" && this.role === "host") {
      await this.pc.setRemoteDescription({ type: "offer", sdp: msg.sdp });
      this.hasRemoteDescription = true;
      await this.flushCandidates();
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      if (answer.sdp) {
        this.signaling.send({
          type: "rtc_answer",
          session_id: this.sessionId,
          target_id: this.targetId,
          sdp: answer.sdp,
        });
      }
    } else if (msg.type === "rtc_answer" && this.role === "viewer") {
      await this.pc.setRemoteDescription({ type: "answer", sdp: msg.sdp });
      this.hasRemoteDescription = true;
      await this.flushCandidates();
    } else if (msg.type === "rtc_ice_candidate") {
      const candidate: RTCIceCandidateInit = {
        candidate: msg.candidate,
        sdpMid: msg.sdp_mid ?? undefined,
        sdpMLineIndex: msg.sdp_m_line_index ?? undefined,
      };
      if (this.hasRemoteDescription) {
        await this.pc.addIceCandidate(candidate).catch(() => {});
      } else {
        this.pendingRemoteCandidates.push(candidate);
      }
    }
  }

  private async flushCandidates() {
    while (this.pendingRemoteCandidates.length > 0) {
      const c = this.pendingRemoteCandidates.shift()!;
      await this.pc.addIceCandidate(c).catch(() => {});
    }
  }

  private isDataChannelReady(): boolean {
    return (
      this.ctrlDc?.readyState === "open" &&
      this.videoDc?.readyState === "open"
    );
  }

  sendControl(msg: ControlMessage): boolean {
    const bytes = encodeJsonControl(msg);
    if (this.ctrlDc?.readyState === "open") {
      this.ctrlDc.send(bytes as Uint8Array<ArrayBuffer>);
      return true;
    }
    if (this.relayEnabled) {
      return this.signaling.sendRelayPacket(this.sessionId, bytes);
    }
    return false;
  }

  /** Backpressure helper for file transfers so large uploads never saturate SCTP/WS buffers or stall input. */
  async waitForBulkBuffer(maxBuffered = 512 * 1024): Promise<void> {
    if (this.closed) return;
    const getBuffered = () => {
      const dc =
        this.bulkDc?.readyState === "open"
          ? this.bulkDc
          : this.ctrlDc?.readyState === "open"
          ? this.ctrlDc
          : null;
      if (dc) return dc.bufferedAmount;
      if (this.relayEnabled) return this.signaling.getBufferedAmount();
      return 0;
    };
    let spins = 0;
    while (!this.closed && getBuffered() > maxBuffered && spins < 250) {
      spins += 1;
      await new Promise((r) => window.setTimeout(r, 12));
    }
  }

  sendBinaryPacket(packet: Uint8Array): boolean {
    const isVideo = packet.length > 0 && packet[0] === MAGIC_VIDEO_CHUNK;
    const isFile = packet.length > 0 && packet[0] === MAGIC_FILE_CHUNK;
    const isAudio = packet.length > 0 && packet[0] === MAGIC_AUDIO_FRAME;
    let videoMeta: { frameId: number; chunkIdx: number; encoding: number } | null =
      null;
    if (isVideo && packet.length >= 11) {
      const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
      videoMeta = {
        frameId: view.getUint32(1, false),
        chunkIdx: view.getUint16(5, false),
        encoding: packet[10],
      };
    }
    // Route full keyframes (encoding === 0) and file chunks over the dedicated reliable bulk channel
    // (falling back to ctrlDc for older peers), keeping ctrlDc instant for mouse/keyboard and
    // videoDc low-latency for dirty tiles & live audio.
    const isKeyframe = videoMeta !== null && videoMeta.encoding === 0;
    const reliableBulkDc =
      this.bulkDc?.readyState === "open" ? this.bulkDc : this.ctrlDc;
    const dc =
      isKeyframe || isFile
        ? reliableBulkDc
        : isVideo || isAudio
        ? this.videoDc
        : this.ctrlDc;

    const shouldBackpressureDrop = (bufferedAmount: number): boolean => {
      if (isAudio) {
        return bufferedAmount > AUDIO_BUFFER_HIGH_WATER;
      }
      if (!videoMeta) return false;
      if (this.droppedVideoFrameId === videoMeta.frameId) {
        return true;
      }
      // Only drop on frame boundary (chunkIdx === 0) so multi-chunk frames are never torn mid-frame.
      const highWater =
        videoMeta.encoding === 0
          ? VIDEO_BUFFER_HIGH_WATER * 2
          : VIDEO_BUFFER_HIGH_WATER;
      if (videoMeta.chunkIdx === 0 && bufferedAmount > highWater) {
        this.droppedVideoFrameId = videoMeta.frameId;
        return true;
      }
      if (videoMeta.chunkIdx === 0) {
        this.droppedVideoFrameId = null;
      }
      return false;
    };

    if (dc?.readyState === "open") {
      if (shouldBackpressureDrop(dc.bufferedAmount)) {
        return false;
      }
      dc.send(packet as Uint8Array<ArrayBuffer>);
      return true;
    }
    if (this.relayEnabled) {
      if (shouldBackpressureDrop(this.signaling.getBufferedAmount())) {
        return false;
      }
      return this.signaling.sendRelayPacket(this.sessionId, packet);
    }
    return false;
  }

  private async updateRouteFromIce() {
    await this.pollStats();
  }

  private async pollStats() {
    if (this.closed) return;
    if (!this.isDataChannelReady()) {
      if (this.relayEnabled) {
        this.callbacks.onStats?.({ rttMs: null, route: "ws_relay" });
      }
      return;
    }
    try {
      const stats = await this.pc.getStats();
      let selectedPairId: string | null = null;
      let selectedPair: any = null;
      const pairs = new Map<string, any>();
      const candidates = new Map<string, any>();
      stats.forEach((report: any) => {
        if (report.type === "transport" && report.selectedCandidatePairId) {
          selectedPairId = report.selectedCandidatePairId;
        }
        if (report.type === "local-candidate" || report.type === "remote-candidate") {
          candidates.set(report.id, report);
        }
        if (report.type === "candidate-pair") {
          pairs.set(report.id, report);
          if (report.selected || (report.nominated && report.state === "succeeded")) {
            selectedPair = report;
          }
        }
      });
      if (!selectedPair && selectedPairId) {
        selectedPair = pairs.get(selectedPairId) ?? null;
      }
      if (!selectedPair) {
        for (const p of pairs.values()) {
          if (p.state === "succeeded") {
            selectedPair = p;
            break;
          }
        }
      }
      if (selectedPair) {
        const local = candidates.get(selectedPair.localCandidateId);
        const remote = candidates.get(selectedPair.remoteCandidateId);
        const isTurn =
          local?.candidateType === "relay" || remote?.candidateType === "relay";
        const route: TransportRoute = isTurn ? "webrtc_turn" : "webrtc_p2p";
        this.setRoute(route);
        const rttMs =
          typeof selectedPair.currentRoundTripTime === "number"
            ? Math.round(selectedPair.currentRoundTripTime * 1000)
            : null;
        this.callbacks.onStats?.({ rttMs, route });
      } else if (this.isDataChannelReady()) {
        this.setRoute("webrtc_p2p");
        this.callbacks.onStats?.({ rttMs: null, route: "webrtc_p2p" });
      }
    } catch {
      if (this.isDataChannelReady()) {
        this.setRoute("webrtc_p2p");
      }
    }
  }

  close() {
    this.closed = true;
    if (this.fallbackTimer !== null) window.clearTimeout(this.fallbackTimer);
    if (this.statsTimer !== null) window.clearInterval(this.statsTimer);
    if (this.recoverTimer !== null) window.clearInterval(this.recoverTimer);
    this.unsubRelay();
    this.assembler.reset();
    this.ctrlDc?.close();
    this.bulkDc?.close();
    this.videoDc?.close();
    this.pc.close();
  }
}
